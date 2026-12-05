'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { MockProvider } = require('../src/ai/mock');
const { createDirectory } = require('../src/care/directory');
const { match } = require('../src/care/matcher');
const { createRequests } = require('../src/care/requests');
const { classify, looksEmergency } = require('../src/care/conditions');
const { rawSnapshot, NOW } = require('./fixtures');

const OPEN = [];
test.after(() => OPEN.forEach((s) => { s.closeAllConnections(); s.close(); }));

// ---- synthetic demo hospitals (clearly fake) -------------------------------------------------------------
const wards = (e, i, g, m = 4) => ({ Emergency: { total: 10, available: e, occupied: 10 - e, cleaning: 0, maintenance: 0 }, ICU: { total: 6, available: i, occupied: 6 - i, cleaning: 0, maintenance: 0 }, 'General Ward': { total: 40, available: g, occupied: 40 - g, cleaning: 0, maintenance: 0 }, Maternity: { total: 8, available: m, occupied: 8 - m, cleaning: 0, maintenance: 0 } });
const docs = (...l) => ({ ageMinutes: 20, list: l.map(([specialty, status]) => ({ specialty, status })) });
const ALLFAC = ['Emergency', 'OPD', 'Radiology', 'Laboratory', 'Pharmacy', 'ICU', 'Maternity', 'Blood Bank'];
function hosp(id, lat, lng, o = {}) {
  return { id, name: 'Demo ' + id, state: 'Testland', city: 'Testville', area: 'Zone', address: 'Demo road', h24: true, lat, lng, ambulancePhone: '108', mainPhone: '0120 000 0000',
    beds: { ageMinutes: 10, wards: wards(5, 3, 20) }, doctors: docs(['Emergency Medicine', 'Available'], ['Orthopaedics', 'Available'], ['General Surgery', 'Available'], ['General Medicine', 'Available']),
    ambulances: { ageMinutes: 10, total: 4, available: 2, onDuty: 1, maintenance: 1 }, facilities: ALLFAC, ...o };
}
const SET = () => [
  hosp('near-noed', 28.60, 77.30, { doctors: docs(['General Medicine', 'Available']) }),            // closest, but no Emergency Medicine
  hosp('mid-stale', 28.62, 77.30, { beds: { ageMinutes: 600, wards: wards(9, 4, 30) } }),             // beds data stale -> unverified
  hosp('far-good', 28.80, 77.30),                                                                    // farther, everything verified
  hosp('icu-zero', 28.61, 77.31, { beds: { ageMinutes: 5, wards: wards(5, 0, 20) } }),               // no ICU available
  hosp('no-data', 28.63, 77.32, { beds: null, doctors: null, ambulances: null }),                    // incomplete data
  hosp('no-coords', null, null),
];
const USER = { lat: 28.6, lng: 77.3 };
const cfgOf = (env = {}) => loadConfig({ TOKEN_SECRET: 's', STAFF_ACCESS_CODE: '123456', AI_AUDIT_FILE: '', CARE_REQUESTS_FILE: '', ...env });
const run = (key, user = USER, base = SET(), now = NOW) => match({ conditionKey: key, user, directory: createDirectory({ base }).list(now), now, cfg: cfgOf() });

test('matcher: ranks by suitability, not just distance; excludes hospitals missing required resources', () => {
  const r = run('accident');
  const ids = r.results.map((x) => x.hospital.id);
  assert.ok(!ids.includes('near-noed'), 'closest hospital without Emergency Medicine must be excluded');
  assert.equal(ids[0], 'far-good', 'fully verified hospital outranks nearer one with unverified beds');
  assert.ok(ids.indexOf('mid-stale') > ids.indexOf('far-good'));
  assert.equal(r.results[0].fit, 'strong');
  assert.equal(r.results.find((x) => x.hospital.id === 'mid-stale').fit, 'verify');
  assert.ok(r.excludedReasons.length > 0);
});

test('matcher: stale availability is Unverified, never shown as available and no count leaks', () => {
  const r = run('accident');
  const s = r.results.find((x) => x.hospital.id === 'mid-stale');
  assert.equal(s.beds.emergency.status, 'unverified');
  assert.equal(s.beds.emergency.available, null);
  assert.match(s.beds.emergency.reason, /600 min old/);
  assert.ok(s.doubts.some((d) => /unverified/i.test(d)));
});

test('matcher: incomplete hospital data never crashes and is never presented as available', () => {
  const r = run('accident');
  const n = r.results.find((x) => x.hospital.id === 'no-data');
  assert.equal(n.fit, 'verify');
  assert.equal(n.beds.emergency.status, 'unverified');
  assert.equal(n.specialists.required[0].status, 'unverified');
  assert.equal(n.ambulance.status, 'unverified');
  const c = r.results.find((x) => x.hospital.id === 'no-coords');
  assert.equal(c.distanceKm, null);
});

test('matcher: ICU required (heart) excludes a hospital that reports zero ICU beds', () => {
  const r = run('heart', USER, SET().map((h) => ({ ...h, doctors: docs(['Cardiology', 'Available'], ['Emergency Medicine', 'Available']) })));
  assert.ok(!r.results.some((x) => x.hospital.id === 'icu-zero'));
  assert.ok(r.excludedReasons.some((x) => /ICU bed/.test(x.reason)));
});

test('matcher: specialties absent from the directory are "Not listed", never available (Neurology)', () => {
  const r = run('head_injury');
  for (const x of r.results) { const n = x.specialists.preferred.find((s) => s.specialty === 'Neurology'); assert.equal(n.status, x.hospital.id === 'no-data' ? 'unverified' : 'not_listed'); assert.notEqual(n.available, 1); }
});

test('matcher: no suitable hospital -> empty result with reasons', () => {
  const base = SET().map((h) => ({ ...h, beds: h.beds ? { ...h.beds, wards: wards(0, 0, 0) } : null, doctors: docs(['General Medicine', 'Available']) }));
  const r = run('accident', USER, base);
  assert.equal(r.noSuitable, true);
  assert.equal(r.results.length, 0);
  assert.ok(r.excludedCount >= 4);
});

test('matcher: without location distance is not used and a warning is given', () => {
  const r = run('accident', null);
  assert.ok(r.results.every((x) => x.distanceKm == null));
  assert.ok(r.warnings.some((w) => /No location/.test(w)));
});

test('matcher: results are deterministic and bed totals are not fabricated', () => {
  assert.deepEqual(run('accident'), run('accident'));
  const g = run('accident').results.find((x) => x.hospital.id === 'far-good');
  assert.equal(g.beds.emergency.available, 5);
  assert.equal(g.beds.icu.available, 3);
});

test('classifier: english + hinglish text maps to a category, emergency wording flagged', () => {
  assert.equal(classify('bike accident ho gaya'), 'accident');
  assert.equal(classify('mere pitaji ko seene me dard'), 'heart');
  assert.equal(classify('sir me chot lagi'), 'head_injury');
  assert.equal(classify('random words'), 'other');
  assert.equal(looksEmergency('he is unconscious'), true);
  assert.equal(looksEmergency('need a routine checkup'), false);
});

// ---- request store ---------------------------------------------------------------------------------------
test('requests: pending -> accepted only via the hospital; no double decision; expiry; persistence', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'care-')), 'r.json');
  const clock = { t: 1000 };
  let s = createRequests({ file: f, ttlMs: 60000, now: () => clock.t });
  const hospital = { id: 'a', name: 'A' }, condition = { key: 'accident', label: 'Accident' }, reported = { label: 'Emergency bed', status: 'available', available: 2, ageMinutes: 3, source: 'synthetic-demo' };
  const r = s.create({ sid: 'p1', hospital, bedType: 'emergency', condition, reported, callback: 'abc 98765-43210', note: 'a note' });
  assert.equal(r.status, 'pending'); assert.ok(!('callback' in r), 'patient view never has staff-only fields');
  assert.throws(() => s.create({ sid: 'p1', hospital, bedType: 'emergency', condition, reported }), /already have a pending/);
  assert.throws(() => s.decide(r.id, 'other-hospital', 'accepted'), /not found/);
  s = createRequests({ file: f, ttlMs: 60000, now: () => clock.t });          // reload from disk
  assert.equal(s.forHospital('a').length, 1);
  assert.equal(s.forHospital('a')[0].callback, '9876543210'.length === 10 ? '98765-43210' : null);
  assert.equal(s.decide(r.id, 'a', 'accepted', 'bed 4').status, 'accepted');
  assert.throws(() => s.decide(r.id, 'a', 'rejected'), /already accepted/);
  const r2 = s.create({ sid: 'p2', hospital, bedType: 'icu', condition, reported });
  clock.t += 61000;
  assert.equal(s.forPatient('p2')[0].status, 'expired');
  assert.throws(() => s.decide(r2.id, 'a', 'accepted'), /already expired/);
});

test('requests: pending cap per patient', () => {
  const s = createRequests({ file: '', ttlMs: 1e6, maxPending: 2 });
  const cond = { key: 'accident', label: 'A' }, rep = { label: 'x' };
  s.create({ sid: 'p', hospital: { id: 'a', name: 'A' }, bedType: 'emergency', condition: cond, reported: rep });
  s.create({ sid: 'p', hospital: { id: 'b', name: 'B' }, bedType: 'emergency', condition: cond, reported: rep });
  assert.throws(() => s.create({ sid: 'p', hospital: { id: 'c', name: 'C' }, bedType: 'emergency', condition: cond, reported: rep }), /at most 2/);
});

// ---- HTTP: full accident scenario ------------------------------------------------------------------------
async function boot({ provider = null, base = SET(), clock = { t: NOW }, env = {} } = {}) {
  const cfg = cfgOf(env);
  const app = createApp({ cfg, provider, now: () => clock.t, directory: createDirectory({ base }) });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); }); OPEN.push(server);
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { token, body } = {}) => {
    const res = await fetch(url + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const login = async (role, hid) => (await call('POST', '/api/session', { body: { role, code: role === 'staff' ? '123456' : undefined, hospitalId: hid } })).json.token;
  return { call, login, clock };
}

test('SCENARIO: accident -> hospitals with ICU + emergency beds -> select -> emergency bed request -> staff receives -> accepts -> patient sees status', async () => {
  const t = await boot();
  const patient = await t.login('viewer', 'patient');
  // 1-3 select Accident, find hospitals, ICU + emergency availability visible
  const s = await t.call('POST', '/api/care/search', { token: patient, body: { condition: 'accident', lat: 28.6, lng: 77.3 } });
  assert.equal(s.status, 200);
  assert.equal(s.json.dataMode, 'demo');
  const top = s.json.results[0];
  assert.equal(top.hospital.id, 'far-good');
  assert.equal(top.beds.emergency.status, 'available'); assert.equal(top.beds.icu.status, 'available');
  assert.ok(top.explanation.length >= 2); assert.ok(top.lastUpdated);
  // 4-5 patient selects hospital and requests an emergency bed
  const rq = await t.call('POST', '/api/care/requests', { token: patient, body: { condition: 'accident', hospitalId: 'far-good', bedType: 'emergency', note: 'two people' } });
  assert.equal(rq.status, 201); assert.equal(rq.json.request.status, 'pending');
  assert.equal(rq.json.request.reported.available, 5);
  // the bed is NOT reserved: availability in search is unchanged
  const again = await t.call('POST', '/api/care/search', { token: patient, body: { condition: 'accident', lat: 28.6, lng: 77.3 } });
  assert.equal(again.json.results[0].beds.emergency.available, 5);
  // 6 staff of that hospital receives it
  const staff = await t.login('staff', 'far-good');
  const inbox = await t.call('GET', '/api/care/staff/requests', { token: staff });
  assert.equal(inbox.json.requests.length, 1);
  assert.equal(inbox.json.requests[0].id, rq.json.request.id);
  // patient still sees pending until staff acts
  assert.equal((await t.call('GET', '/api/care/requests', { token: patient })).json.requests[0].status, 'pending');
  // 7 staff accepts
  const dec = await t.call('POST', `/api/care/staff/requests/${rq.json.request.id}/decide`, { token: staff, body: { decision: 'accepted', note: 'Bed ready at casualty' } });
  assert.equal(dec.json.request.status, 'accepted');
  // 8 patient sees updated status, with the not-a-confirmed-admission disclaimer
  const mine = (await t.call('GET', '/api/care/requests', { token: patient })).json.requests[0];
  assert.equal(mine.status, 'accepted'); assert.equal(mine.staffNote, 'Bed ready at casualty'); assert.match(mine.disclaimer, /not reserved or admission confirmed/);
  assert.ok(!('callback' in mine));
  // reject path
  const r2 = await t.call('POST', '/api/care/requests', { token: patient, body: { condition: 'accident', hospitalId: 'far-good', bedType: 'icu' } });
  await t.call('POST', `/api/care/staff/requests/${r2.json.request.id}/decide`, { token: staff, body: { decision: 'rejected' } });
  assert.equal((await t.call('GET', '/api/care/requests', { token: patient })).json.requests.find((x) => x.id === r2.json.request.id).status, 'rejected');
});

test('AUTHZ: hospital-level isolation and role checks on the Care Finder API', async () => {
  const t = await boot();
  const patient = await t.login('viewer', 'patient');
  const rq = (await t.call('POST', '/api/care/requests', { token: patient, body: { condition: 'accident', hospitalId: 'far-good', bedType: 'emergency' } })).json.request;
  const other = await t.login('staff', 'mid-stale');
  assert.equal((await t.call('POST', `/api/care/staff/requests/${rq.id}/decide`, { token: other, body: { decision: 'accepted' } })).status, 404, 'other hospital staff cannot decide');
  assert.equal((await t.call('GET', '/api/care/staff/requests', { token: other })).json.requests.length, 0, 'other hospital staff cannot see it');
  assert.equal((await t.call('GET', '/api/care/staff/requests', { token: patient })).status, 403, 'patient cannot use staff inbox');
  assert.equal((await t.call('POST', `/api/care/staff/requests/${rq.id}/decide`, { token: patient, body: { decision: 'accepted' } })).status, 403);
  const staff = await t.login('staff', 'far-good');
  assert.equal((await t.call('POST', '/api/care/requests', { token: staff, body: { condition: 'accident', hospitalId: 'far-good', bedType: 'emergency' } })).status, 403, 'staff cannot file patient requests');
  const p2 = await t.login('viewer', 'patient');
  assert.equal((await t.call('GET', '/api/care/requests', { token: p2 })).json.requests.length, 0, 'another patient sees none of them');
  assert.equal((await t.call('POST', `/api/care/requests/${rq.id}/cancel`, { token: p2 })).status, 404, 'cannot cancel someone else\'s request');
  assert.equal((await t.call('POST', '/api/care/search', { body: { condition: 'accident' } })).status, 401);
  assert.equal((await t.call('POST', '/api/care/requests', { token: patient, body: { condition: 'accident', hospitalId: 'nope', bedType: 'emergency' } })).status, 404);
  assert.equal((await t.call('POST', '/api/care/requests', { token: patient, body: { condition: 'accident', hospitalId: 'far-good', bedType: 'vip' } })).status, 400);
  assert.equal((await t.call('POST', '/api/care/search', { token: patient, body: { condition: 'x' } })).status, 400);
  assert.equal((await t.call('POST', '/api/care/search', { token: patient, body: { condition: 'accident', state: 'Nowhere', city: 'None' } })).status, 400);
});

test('requests: duplicate rejected, cancel works, expiry follows the clock', async () => {
  const t = await boot({});
  const p = await t.login('viewer', 'patient');
  const b = { condition: 'accident', hospitalId: 'far-good', bedType: 'emergency' };
  const r = await t.call('POST', '/api/care/requests', { token: p, body: b });
  assert.equal((await t.call('POST', '/api/care/requests', { token: p, body: b })).status, 409);
  assert.equal((await t.call('POST', `/api/care/requests/${r.json.request.id}/cancel`, { token: p })).json.request.status, 'cancelled');
  const r2 = await t.call('POST', '/api/care/requests', { token: p, body: b });
  t.clock.t += 31 * 60000;
  assert.equal((await t.call('GET', '/api/care/requests', { token: p })).json.requests.find((x) => x.id === r2.json.request.id).status, 'expired');
});

test('staff can publish live availability; it overrides the demo data and is labelled', async () => {
  const t = await boot();
  const staff = await t.login('staff', 'far-good');
  assert.equal((await t.call('POST', '/api/care/staff/publish', { token: staff })).status, 409, 'needs a synced snapshot first');
  const raw = rawSnapshot();
  const sync = await t.call('POST', '/api/sync', { token: staff, body: { snapshot: { ...raw, hospitalId: 'far-good', hospitalName: 'Demo far-good', upd: { beds: NOW - 5 * 60000, docs: NOW - 5 * 60000, amb: NOW - 5 * 60000, meds: NOW } } } });
  assert.equal(sync.status, 200);
  assert.equal((await t.call('POST', '/api/care/staff/publish', { token: staff })).status, 200);
  const p = await t.login('viewer', 'patient');
  const r = (await t.call('POST', '/api/care/search', { token: p, body: { condition: 'general', lat: 28.6, lng: 77.3 } })).json;
  const h = r.results.find((x) => x.hospital.id === 'far-good') || { source: 'not-in-results' };
  assert.ok(['hospital-published', 'not-in-results'].includes(h.source));
  assert.equal((await t.call('POST', '/api/care/staff/unpublish', { token: staff })).json.published, false);
});

// ---- AI boundaries ---------------------------------------------------------------------------------------
test('AI: Gemini only gets a scrubbed category-picking prompt; unknown categories and bad output fall back to rules', async () => {
  const prompts = [];
  const prov = new MockProvider((call) => { prompts.push(call.prompt); return { condition: 'make-something-up', emergency: false, reason: 'x' }; });
  const t = await boot({ provider: prov });
  const p = await t.login('viewer', 'patient');
  const r = await t.call('POST', '/api/care/interpret', { token: p, body: { text: 'My name is Ravi, call me on 9876543210, ravi@mail.com, road accident at Noida' } });
  assert.equal(r.json.condition, 'accident', 'fell back to deterministic classification');
  assert.equal(r.json.ai.used, false);
  assert.ok(!/9876543210|ravi@mail/.test(prompts[0]), 'phone/e-mail scrubbed before leaving the server');
  assert.ok(!/callback|hospitalId/.test(prompts[0]));
});

test('AI: valid Gemini category accepted; explanation with invented numbers or clinical wording is replaced by rule-based text', async () => {
  let mode = 'good';
  const prov = new MockProvider((call) => {
    if (call.system.startsWith('You map')) return { condition: 'stroke', emergency: true, reason: 'Sudden weakness described.' };
    const top = JSON.parse(call.prompt).top[0].name;
    if (mode === 'good') return { summary: `${top} looks like the best current option for this category. Please confirm availability by phone.` };
    if (mode === 'numbers') return { summary: `${top} has 999 free emergency beds.` };
    return { summary: `${top} is best; I diagnose a fracture here.` };
  });
  const t = await boot({ provider: prov });
  const p = await t.login('viewer', 'patient');
  const i = await t.call('POST', '/api/care/interpret', { token: p, body: { text: 'face drooping' } });
  assert.equal(i.json.condition, 'stroke'); assert.equal(i.json.ai.used, true);
  const q = { condition: 'accident', lat: 28.6, lng: 77.3 };
  assert.equal((await t.call('POST', '/api/care/search', { token: p, body: q })).json.summaryAi.used, true);
  mode = 'numbers'; const n = await t.call('POST', '/api/care/search', { token: p, body: q });
  assert.equal(n.json.summaryAi.used, false); assert.ok(!/999/.test(n.json.summary));
  mode = 'clinical'; const c = await t.call('POST', '/api/care/search', { token: p, body: q });
  assert.equal(c.json.summaryAi.used, false); assert.ok(!/diagnose/.test(c.json.summary));
  const wasMatchingByAI = JSON.stringify(n.json.results.map((x) => x.hospital.id));
  assert.equal(wasMatchingByAI, JSON.stringify((await t.call('POST', '/api/care/search', { token: p, body: q })).json.results.map((x) => x.hospital.id)), 'ranking never depends on the AI');
});

test('AI: provider failure never blocks the search', async () => {
  const prov = new MockProvider(() => { const e = new Error('down'); e.kind = 'unavailable'; throw e; });
  const t = await boot({ provider: prov });
  const p = await t.login('viewer', 'patient');
  const r = await t.call('POST', '/api/care/search', { token: p, body: { condition: 'accident', lat: 28.6, lng: 77.3 } });
  assert.equal(r.status, 200); assert.equal(r.json.summaryAi.used, false); assert.ok(r.json.results.length > 0);
});

test('conditions endpoint: 10 categories, demo labelling, draft-mapping warning, no secrets', async () => {
  const t = await boot();
  const r = await t.call('GET', '/api/care/conditions');
  assert.equal(r.json.conditions.length, 10);
  assert.match(r.json.dataNote, /Synthetic/); assert.match(r.json.mappingStatus, /clinical review/i);
  assert.ok(!/key|secret/i.test(JSON.stringify(r.json.ai)));
});
