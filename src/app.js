'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { createAuth } = require('./auth');
const { sanitizeSnapshot } = require('./sanitize');
const { createStore } = require('./store');
const { createLimiter } = require('./rateLimit');
const { createAudit } = require('./audit');
const { HttpError } = require('./util');
const { medicineRisk } = require('./forecast');
const { analyzeAlerts } = require('./alerts');
const tools = require('./tools');
const copilot = require('./ai/copilot');
const { buildReport, renderPdf } = require('./report');
const { GeminiProvider } = require('./ai/gemini');
const { createDirectory } = require('./care/directory');
const { createRequests } = require('./care/requests');
const { match, bedStatus } = require('./care/matcher');
const careAi = require('./care/ai');
const cond = require('./care/conditions');

function createApp({ cfg, provider, now = () => Date.now(), publicDir = path.join(__dirname, '..', 'public'), directory }) {
  if (provider === undefined) provider = cfg.gemini.apiKey ? new GeminiProvider(cfg.gemini) : null;
  const auth = createAuth(cfg, now);
  const store = createStore(cfg.sessionTtlMs);
  const audit = createAudit(cfg.auditFile);
  const loginLimit = createLimiter({ windowMs: cfg.rate.windowMs, max: cfg.rate.loginMax });
  const aiLimit = createLimiter({ windowMs: cfg.rate.windowMs, max: cfg.rate.aiMax });
  const narrCache = new Map();
  const dir = directory || createDirectory();
  const requests = createRequests({ file: cfg.care.requestsFile, ttlMs: cfg.care.requestTtlMin * 60000, now, maxPending: cfg.care.maxPendingPerPatient });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', req.path.startsWith('/api/') ? 'no-store' : 'no-cache');
    const t0 = Date.now();
    res.on('finish', () => { if (req.path.startsWith('/api/')) console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - t0}ms`); });
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const limit = (limiter, keyFn) => (req, _res, next) => {
    const r = limiter(keyFn(req), now());
    if (!r.ok) { const e = new HttpError(429, 'rate_limited', 'Too many requests. Please wait a moment and try again.'); e.retryAfter = r.retryAfter; return next(e); }
    next();
  };
  const staff = [auth.require(['staff']), limit(aiLimit, (r) => 'sid:' + r.session.sid)];
  const snapOf = (req) => {
    const v = store.get(req.session, now());
    if (!v) throw new HttpError(409, 'no_snapshot', 'No operational data has been synced for this session yet.');
    return v.snapshot;
  };
  const meta = () => ({ configured: !!provider, provider: provider ? provider.name : null, model: provider ? provider.model : null });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/ai/status', (_req, res) => res.json({ ai: meta(), mode: 'demo', note: provider ? 'Generative AI enabled.' : 'No Gemini key configured: deterministic rule-based answers are used.' }));

  // --- sessions -------------------------------------------------------------------------------
  app.post('/api/session', limit(loginLimit, (r) => 'ip:' + r.ip), (req, res) => {
    const { role, code, hospitalId } = req.body || {};
    const token = auth.login({ role, code, hospitalId });
    res.json({ token, role, hospitalId });
  });
  app.post('/api/session/switch', auth.require(), limit(loginLimit, (r) => 'ip:' + r.ip), (req, res) => {
    const token = auth.switchHospital(req.session, (req.body || {}).hospitalId);
    res.json({ token, role: req.session.role, hospitalId: req.body.hospitalId });
  });

  // --- data sync (sanitised, scoped to the session's hospital) -------------------------------------
  app.post('/api/sync', auth.require(), limit(aiLimit, (r) => 'sync:' + r.session.sid), (req, res) => {
    const snapshot = sanitizeSnapshot((req.body || {}).snapshot, req.session.hid, now());
    store.put(req.session, snapshot, now());
    res.json({ ok: true, hospitalId: snapshot.hospitalId, mode: snapshot.mode, counts: { beds: snapshot.beds.length, docs: snapshot.docs.length, meds: snapshot.meds.length, amb: snapshot.amb.length, alerts: snapshot.notes.length }, dropped: snapshot.dropped });
  });

  // --- AI endpoints (staff only) ---------------------------------------------------------------
  app.post('/api/ai/copilot', staff, wrap(async (req, res) => {
    const snapshot = snapOf(req);
    const out = await copilot.ask({ question: (req.body || {}).question, snapshot, provider, cfg, now: now() });
    if (out.status === 400) throw new HttpError(400, 'bad_question', out.error);
    const rec = audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'copilot', question: out.question, tools: out.toolsUsed, aiUsed: out.ai.used, provider: out.ai.provider, fallback: out.ai.fallback || !!out.generatedWithoutAI, reason: out.ai.reason, answer: out.answer, dataMode: out.dataMode });
    res.json({ ...out, requestId: rec.requestId });
  }));

  app.get('/api/ai/insights', staff, wrap(async (req, res) => {
    const snapshot = snapOf(req);
    const t = now();
    const fp = `${req.session.sid}:${req.session.hid}:${crypto.createHash('sha1').update(JSON.stringify(snapshot)).digest('hex')}`;
    let narr = narrCache.get(fp);
    if (!narr || t - narr.at > 60e3) {
      const n = await copilot.narrative({ snapshot, provider, cfg, now: t });
      narr = { at: t, n }; narrCache.set(fp, narr);
      if (narrCache.size > 200) narrCache.delete(narrCache.keys().next().value);
      audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'insights', aiUsed: n.ai.used, provider: n.ai.provider, fallback: !!n.generatedWithoutAI, reason: n.ai.reason, answer: n.summary, dataMode: snapshot.mode });
    }
    const n = narr.n;
    res.json({
      hospital: { id: snapshot.hospitalId, name: snapshot.hospitalName }, dataMode: snapshot.mode, generatedAt: new Date(t).toISOString(),
      narrative: { summary: n.summary, observations: n.observations, ai: n.ai, generatedWithoutAI: !!n.generatedWithoutAI },
      summary: n.data, issues: tools.operationalIssues(snapshot, t, cfg), medicineRisk: medicineRisk(snapshot, t, cfg), alerts: analyzeAlerts(snapshot, t, cfg),
      freshness: tools.freshness(snapshot, ['beds', 'docs', 'meds', 'amb'], t, cfg), disclaimer: copilot.DISCLAIMER, aiStatus: meta(),
    });
  }));

  app.get('/api/ai/medicine-risk', staff, (req, res) => {
    const s = snapOf(req); res.json({ dataMode: s.mode, ...medicineRisk(s, now(), cfg), freshness: tools.freshness(s, ['meds'], now(), cfg), disclaimer: copilot.DISCLAIMER });
  });
  app.get('/api/ai/alerts', staff, (req, res) => {
    const s = snapOf(req); res.json({ dataMode: s.mode, ...analyzeAlerts(s, now(), cfg), disclaimer: copilot.DISCLAIMER });
  });

  app.post('/api/ai/report', staff, wrap(async (req, res) => {
    const s = snapOf(req);
    const r = await buildReport({ snapshot: s, provider, cfg, now: now() });
    audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'report', aiUsed: r.ai.used, provider: r.ai.provider, fallback: !r.ai.used, reason: r.ai.reason, answer: r.executiveSummary, dataMode: s.mode });
    res.json(r);
  }));
  app.post('/api/ai/report/pdf', staff, wrap(async (req, res) => {
    const s = snapOf(req);
    const r = await buildReport({ snapshot: s, provider, cfg, now: now() });
    const pdf = await renderPdf(r);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="MediCareX-report-${r.hospital.id}-${r.reportDate}.pdf"`);
    res.send(pdf);
  }));

  app.get('/api/ai/audit', staff, (req, res) => res.json({ records: audit.list(req.session.hid) }));
  app.post('/api/ai/audit/accept', staff, (req, res) => {
    const b = req.body || {};
    audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'suggestion_confirmed', answer: String(b.action || '').slice(0, 160).replace(/[\u0000-\u001f]/g, ' '), tools: [], aiUsed: false, dataMode: 'demo' });
    res.json({ ok: true });
  });


  // --- Smart Care Finder ---------------------------------------------------------------------------
  // Matching is deterministic. Gemini (if configured) only interprets free text and phrases an explanation.
  const anyone = [auth.require(['viewer', 'staff']), limit(aiLimit, (r) => 'care:' + r.session.sid)];
  const patient = [auth.require(['viewer']), limit(aiLimit, (r) => 'care:' + r.session.sid)];
  const careStaff = [auth.require(['staff']), limit(aiLimit, (r) => 'carestaff:' + r.session.sid)];
  const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

  app.get('/api/care/conditions', (_req, res) => res.json({
    conditions: cond.CONDITIONS.map(cond.publicCondition), cities: dir.cities().sort((a, b) => (a.state + a.city).localeCompare(b.state + b.city)),
    dataMode: 'demo', dataNote: 'Synthetic demonstration directory. Not live hospital data.', mappingStatus: 'Draft mapping. Needs clinical review before real-world use.', ai: meta(),
    emergency: { number: '112', note: 'In a life-threatening emergency call 112 (India) or your local emergency number immediately. Do not wait for a bed request.' },
  }));

  app.post('/api/care/interpret', anyone, wrap(async (req, res) => {
    const out = await careAi.interpret({ text: (req.body || {}).text, provider });
    audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'care_interpret', aiUsed: out.ai.used, provider: out.ai.provider, fallback: !out.ai.used, reason: out.ai.reason, answer: out.condition, tools: [], dataMode: 'demo' });
    res.json({ ...out, label: cond.BY_KEY[out.condition].label });
  }));

  app.post('/api/care/search', anyone, wrap(async (req, res) => {
    const b = req.body || {};
    const c = cond.BY_KEY[b.condition];
    if (!c) throw new HttpError(400, 'bad_condition', 'Choose one of the listed conditions.');
    const t = now();
    let user = null, locationSource = 'none';
    const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
    if (lat != null && lng != null) { user = { lat, lng }; locationSource = 'device'; }
    else if (b.state && b.city) {
      user = dir.cityCentre(String(b.state), String(b.city));
      if (!user) throw new HttpError(400, 'bad_location', 'Unknown city. Choose one from the list.');
      locationSource = 'manual';
    }
    const result = match({ conditionKey: c.key, user, directory: dir.list(t), now: t, cfg });
    const ex = await careAi.explain({ result, provider });
    audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: req.session.role, endpoint: 'care_search', aiUsed: ex.ai.used, provider: ex.ai.provider, fallback: !ex.ai.used, reason: ex.ai.reason, answer: ex.text, tools: [c.key], dataMode: 'demo' });
    res.json({ ...result, generatedAt: new Date(t).toISOString(), locationSource, condition: cond.publicCondition(c), emergency: c.emergency, summary: ex.text, summaryAi: ex.ai,
      dataMode: 'demo', dataNote: 'Synthetic demonstration data, not live hospital information. Availability is hospital-reported and is not a confirmed admission.' });
  }));

  app.post('/api/care/requests', patient, (req, res) => {
    const b = req.body || {};
    const c = cond.BY_KEY[b.condition];
    if (!c) throw new HttpError(400, 'bad_condition', 'Choose one of the listed conditions.');
    const t = now();
    const h = dir.get(String(b.hospitalId || ''), t);
    if (!h) throw new HttpError(404, 'unknown_hospital', 'Hospital not found in the directory.');
    if (!cond.BED[b.bedType]) throw new HttpError(400, 'bad_bed_type', 'Unknown bed type.');
    const rep = bedStatus(h, b.bedType, t, cfg.care.stale);
    const r = requests.create({ sid: req.session.sid, hospital: h, bedType: b.bedType, condition: c, note: b.note, callback: b.callback,
      reported: { label: rep.label, status: rep.status, available: rep.available, ageMinutes: rep.ageMinutes, source: rep.source === 'hospital' ? 'hospital-published' : 'synthetic-demo' } });
    res.status(201).json({ request: r });
  });
  app.get('/api/care/requests', patient, (req, res) => res.json({ requests: requests.forPatient(req.session.sid) }));
  app.post('/api/care/requests/:id/cancel', patient, (req, res) => res.json({ request: requests.cancel(req.params.id, req.session.sid) }));

  app.get('/api/care/staff/requests', careStaff, (req, res) => res.json({ hospitalId: req.session.hid, requests: requests.forHospital(req.session.hid), published: dir.isPublishedBy(req.session.hid, req.session.sid), inDirectory: dir.has(req.session.hid) }));
  app.post('/api/care/staff/requests/:id/decide', careStaff, (req, res) => {
    const b = req.body || {};
    const r = requests.decide(req.params.id, req.session.hid, b.decision, b.note);
    audit.record({ requestId: crypto.randomUUID(), hospitalId: req.session.hid, role: 'staff', endpoint: 'care_decision', answer: `${r.id} ${r.status}`, tools: [], aiUsed: false, dataMode: 'demo' });
    res.json({ request: r });
  });
  app.post('/api/care/staff/publish', careStaff, (req, res) => {
    const v = store.get(req.session, now());
    if (!v) throw new HttpError(409, 'no_snapshot', 'Open your hospital console first so its data can be synced.');
    if (!dir.publish(req.session.hid, v.snapshot, req.session.sid, now())) throw new HttpError(404, 'unknown_hospital', 'This hospital is not in the Care Finder directory.');
    res.json({ ok: true, published: true });
  });
  app.post('/api/care/staff/unpublish', careStaff, (req, res) => res.json({ ok: true, published: !(dir.unpublish(req.session.hid, req.session.sid)) && dir.isPublishedBy(req.session.hid, req.session.sid) }));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'Unknown API endpoint.')));
  app.use(express.static(publicDir, { index: 'index.html', extensions: ['html'] }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) { if (err.retryAfter) res.setHeader('Retry-After', err.retryAfter); return res.status(err.status).json({ error: { code: err.code, message: err.message } }); }
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'Request too large.' } });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'Invalid JSON.' } });
    console.error('Unhandled error:', err && (err.code || err.name)); // message deliberately not logged
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Please try again.' } });
  });
  return app;
}
module.exports = { createApp };
