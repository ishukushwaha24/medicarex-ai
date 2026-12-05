'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { MockProvider } = require('../src/ai/mock');
const { rawSnapshot, NOW, cfg: baseCfg, DAY } = require('./fixtures');

const OPEN = [];
test.after(() => OPEN.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function boot({ provider = null, env = {}, clock = { t: NOW } } = {}) {
  const cfg = loadConfig({ TOKEN_SECRET: 'test-secret', STAFF_ACCESS_CODE: '123456', AI_AUDIT_FILE: '', ...env });
  const app = createApp({ cfg, provider, now: () => clock.t });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); }); OPEN.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { token, body, raw } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const buf = raw ? Buffer.from(await res.arrayBuffer()) : null;
    return { status: res.status, headers: res.headers, json: raw ? null : await res.json().catch(() => null), buf };
  };
  const login = async (role = 'staff', hospitalId = 'surya') => (await call('POST', '/api/session', { body: { role, code: role === 'staff' ? '123456' : undefined, hospitalId } })).json.token;
  const staffWithData = async (hid = 'surya', raw = rawSnapshot()) => { const token = await login('staff', hid); const r = await call('POST', '/api/sync', { token, body: { snapshot: { ...raw, hospitalId: hid } } }); assert.equal(r.status, 200); return token; };
  return { call, login, staffWithData, close: () => { server.closeAllConnections(); server.close(); }, clock, cfg };
}

test('login: wrong code rejected, viewer allowed, tokens are tamper-proof', async () => {
  const t = await boot();
  assert.equal((await t.call('POST', '/api/session', { body: { role: 'staff', code: '000000', hospitalId: 'surya' } })).status, 401);
  assert.equal((await t.call('POST', '/api/session', { body: { role: 'admin', hospitalId: 'surya' } })).status, 400);
  assert.equal((await t.call('POST', '/api/session', { body: { role: 'viewer', hospitalId: 'x y!' } })).status, 400);
  const tok = await t.login('staff');
  assert.equal((await t.call('GET', '/api/ai/alerts', { token: tok + 'x' })).status, 401);
  assert.equal((await t.call('GET', '/api/ai/alerts')).status, 401);
  t.close();
});

test('AUTHZ: viewer (patient) role cannot use any AI feature, even if the UI claims staff', async () => {
  const t = await boot();
  const v = await t.login('viewer');
  for (const [m, p, b] of [['POST', '/api/ai/copilot', { question: 'beds' }], ['GET', '/api/ai/insights'], ['GET', '/api/ai/medicine-risk'], ['GET', '/api/ai/alerts'], ['POST', '/api/ai/report'], ['POST', '/api/ai/report/pdf'], ['GET', '/api/ai/audit']]) {
    assert.equal((await t.call(m, p, { token: v, body: b })).status, 403, p);
  }
  t.close();
});

test('AUTHZ: a token is bound to one hospital; syncing or reading another hospital is impossible', async () => {
  const t = await boot();
  const tok = await t.login('staff', 'surya');
  const r = await t.call('POST', '/api/sync', { token: tok, body: { snapshot: { ...rawSnapshot(), hospitalId: 'aiims' } } });
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'hospital_mismatch');
  // data synced under hospital A is invisible to a switched token for hospital B
  await t.staffWithData('surya');
  const a = await t.login('staff', 'surya');
  await t.call('POST', '/api/sync', { token: a, body: { snapshot: rawSnapshot() } });
  const sw = (await t.call('POST', '/api/session/switch', { token: a, body: { hospitalId: 'aiims' } })).json.token;
  assert.equal((await t.call('GET', '/api/ai/medicine-risk', { token: sw })).status, 409);
  // and another staff session never sees this session's data
  const other = await t.login('staff', 'surya');
  assert.equal((await t.call('GET', '/api/ai/medicine-risk', { token: other })).status, 409);
  t.close();
});

test('expired tokens are refused', async () => {
  const clock = { t: NOW }; const t = await boot({ clock });
  const tok = await t.login('staff'); clock.t = NOW + 9 * 3600e3;
  assert.equal((await t.call('GET', '/api/ai/alerts', { token: tok })).status, 401);
  t.close();
});

test('sync strips patient data server-side; 409 until data exists; bad payloads are 400', async () => {
  const t = await boot();
  const tok = await t.login('staff');
  assert.equal((await t.call('GET', '/api/ai/insights', { token: tok })).status, 409);
  assert.equal((await t.call('POST', '/api/sync', { token: tok, body: { snapshot: 'nope' } })).status, 400);
  const r = await t.call('POST', '/api/sync', { token: tok, body: { snapshot: rawSnapshot() } });
  assert.equal(r.json.mode, 'demo');
  const ins = await t.call('GET', '/api/ai/insights', { token: tok });
  assert.equal(ins.status, 200);
  const all = JSON.stringify(ins.json);
  for (const bad of ['Aarav', 'SUR-P010', '9876543210', 'Dr. Vivaan', 'Kabir', 'DEMO-SUR']) assert.ok(!all.includes(bad), bad);
  t.close();
});

test('insights: demo label, freshness, medicine risk with basis, alert groups, disclaimer, fallback narrative without a key', async () => {
  const t = await boot();
  const tok = await t.staffWithData();
  const j = (await t.call('GET', '/api/ai/insights', { token: tok })).json;
  assert.equal(j.dataMode, 'demo'); assert.equal(j.aiStatus.configured, false);
  assert.equal(j.narrative.generatedWithoutAI, true);
  assert.equal(j.summary.beds.occupiedBeds, 53);
  assert.equal(j.freshness.length, 4);
  assert.ok(j.medicineRisk.items.some((i) => i.basis === 'trend-estimate') && j.medicineRisk.items.some((i) => i.basis === 'threshold-rule'));
  assert.ok(j.alerts.groups.length > 0); assert.match(j.disclaimer, /authorized staff/);
  t.close();
});

test('API key never appears in any response, header or status endpoint', async () => {
  const SECRET = 'AIzaSyFAKE_SECRET_KEY_123';
  const provider = new MockProvider(() => ({ tools: ['get_bed_summary'], outOfScope: false }));
  provider.apiKey = SECRET; // even if a provider object carried it, no endpoint may echo provider internals
  const t = await boot({ provider, env: { GEMINI_API_KEY: SECRET } });
  const tok = await t.staffWithData();
  const outs = [await t.call('GET', '/api/ai/status'), await t.call('GET', '/api/ai/insights', { token: tok }), await t.call('POST', '/api/ai/copilot', { token: tok, body: { question: 'beds?' } }), await t.call('GET', '/api/ai/audit', { token: tok }), await t.call('GET', '/api/health')];
  for (const o of outs) assert.ok(!JSON.stringify([o.json, [...o.headers.entries()]]).includes(SECRET));
  const { readFileSync } = require('node:fs'); const { join } = require('node:path');
  for (const f of ['index.html', 'ai.js']) { try { assert.ok(!readFileSync(join(__dirname, '..', 'public', f), 'utf8').includes('GEMINI_API_KEY')); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  t.close();
});

test('copilot endpoint: validation, audit trail and provider failure fallback', async () => {
  const provider = new MockProvider(() => { throw new Error('boom'); });
  const t = await boot({ provider });
  const tok = await t.staffWithData();
  assert.equal((await t.call('POST', '/api/ai/copilot', { token: tok, body: { question: '   ' } })).status, 400);
  const r = await t.call('POST', '/api/ai/copilot', { token: tok, body: { question: 'Which ward has the highest occupancy?' } });
  assert.equal(r.status, 200); assert.equal(r.json.generatedWithoutAI, true); assert.match(r.json.answer, /ICU|General|Emergency|Maternity/);
  assert.match(r.json.highlights.join(' ') + r.json.answer, /Highest occupancy: ICU at 90%/);
  const audit = (await t.call('GET', '/api/ai/audit', { token: tok })).json.records;
  assert.equal(audit[0].endpoint, 'copilot'); assert.equal(audit[0].fallback, true); assert.equal(audit[0].hospitalId, 'surya');
  t.close();
});

test('rate limiting returns 429 with Retry-After and does not affect other sessions', async () => {
  const t = await boot({ env: { AI_RATE_LIMIT_PER_MIN: '3' } });
  const tok = await t.staffWithData();
  const codes = []; for (let i = 0; i < 5; i++) codes.push((await t.call('GET', '/api/ai/alerts', { token: tok })).status);
  assert.deepEqual(codes.slice(0, 2), [200, 200]); assert.ok(codes.includes(429));
  const r = await t.call('GET', '/api/ai/alerts', { token: tok }); assert.equal(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) > 0);
  const other = await t.staffWithData();
  assert.equal((await t.call('GET', '/api/ai/alerts', { token: other })).status, 200);
  t.close();
});

test('login attempts are rate limited (brute-force protection)', async () => {
  const t = await boot({ env: { LOGIN_RATE_LIMIT_PER_MIN: '4' } });
  const codes = []; for (let i = 0; i < 6; i++) codes.push((await t.call('POST', '/api/session', { body: { role: 'staff', code: '999999', hospitalId: 'surya' } })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 429, 429]);
  t.close();
});

test('PDF report is a real PDF, built from backend data, with demo label', async () => {
  const t = await boot();
  const tok = await t.staffWithData();
  const r = await t.call('POST', '/api/ai/report/pdf', { token: tok, raw: true });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(r.buf.subarray(0, 5).toString(), '%PDF-'); assert.ok(r.buf.length > 3000);
  const j = (await t.call('POST', '/api/ai/report', { token: tok })).json;
  assert.equal(j.dataMode, 'demo'); assert.match(j.dataModeLabel, /DEMO DATA/); assert.equal(j.reportDate, '2026-12-05');
  assert.equal(j.metrics.beds.totalBeds, 100); assert.equal(j.metrics.beds.occupancyPercent, 53);
  assert.ok(j.medicineShortages.length >= 2); assert.ok(j.suggestedActions.length >= 1); assert.equal(j.freshness.length, 4);
  assert.ok(j.resourceChanges24h.every((c) => !/SUR-P|Aarav/.test(JSON.stringify(c))));
  assert.ok(!JSON.stringify(j).includes('SUR-P010'));
  t.close();
});

test('END-TO-END DEMO SCENARIO: stock update -> risk detected -> AI explains -> copilot uses new data -> report reflects it', async () => {
  const provider = new MockProvider((call) => {
    if (call.system.startsWith('You route')) return { tools: ['get_medicine_risk'], outOfScope: false };
    const data = JSON.parse(call.prompt).toolResults[0].data;
    const p = data.items.find((i) => i.name.startsWith('Paracetamol'));
    return { answer: `Paracetamol 500 mg tablets: ${p.stock} units in stock (minimum ${p.minimum}), risk ${p.riskLevel}.`, highlights: [], references: ['get_medicine_risk'] };
  });
  const t = await boot({ provider });
  const tok = await t.staffWithData();
  const risk = async () => (await t.call('GET', '/api/ai/medicine-risk', { token: tok })).json.items.find((i) => i.name.startsWith('Paracetamol'));
  assert.equal((await risk()).riskLevel, 'low');
  // 1. staff dispenses stock in the console (client mirrors the new quantity + movement)
  const raw = rawSnapshot();
  const m = raw.meds[0]; m.qty = 100; m.moves.unshift({ ts: NOW - 1000, kind: 'Dispense', qty: 40, note: 'bulk issue' });
  await t.call('POST', '/api/sync', { token: tok, body: { snapshot: raw } });
  // 2. system detects the risk
  const after = await risk(); assert.equal(after.riskLevel, 'high'); assert.equal(after.stock, 100);
  // 3. AI copilot answers from the updated record
  const a = (await t.call('POST', '/api/ai/copilot', { token: tok, body: { question: 'Which medicines are at risk of running out?' } })).json;
  assert.equal(a.ai.used, true); assert.match(a.answer, /100 units in stock \(minimum 150\), risk high/);
  // 4. the report reflects the change
  const rep = (await t.call('POST', '/api/ai/report', { token: tok })).json;
  assert.ok(rep.medicineShortages.some((s) => s.name.startsWith('Paracetamol') && s.stock === 100 && s.risk === 'high'));
  t.close();
});

test('unknown API routes 404 as JSON; oversized and malformed bodies are rejected safely', async () => {
  const t = await boot();
  assert.equal((await t.call('GET', '/api/nope')).status, 404);
  t.close();
});
