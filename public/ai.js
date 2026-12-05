/* MediCareX AI client: session, sanitised snapshot sync, Insights, Medicine risk, Alert intelligence, Copilot, Report.
   No API keys live here: all AI calls go to the MediCareX server, which holds the Gemini key. */
(function () {
  'use strict';
  const API = '';
  const SUGGESTED = ['How many beds are currently available?', 'Which ward has the highest occupancy?', 'Which medicines have low stock?', 'Which medicines are at risk of running out?', 'Which doctors are currently unavailable?', 'Which ambulances are available?', "What are today's most important operational issues?", 'Show me all pending alerts.', 'Give me a summary of hospital operations today.'];
  const REASONS = { not_configured: 'no Gemini key configured on the server', unavailable: 'AI service unavailable', timeout: 'AI service timed out', network: 'AI service unreachable', rate_limited: 'AI service rate limit', auth: 'AI service rejected the server credentials', invalid_output: 'AI answer failed validation', error: 'AI service error', bad_request: 'AI service rejected the request' };
  const ss = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* ignore */ } } };

  const AIC = (window.AIC = { tok: ss.get('mc-ai'), tokHid: ss.get('mc-ai-hid'), hist: {}, insights: null, status: null, draft: '', busy: false });

  function http(path, opt = {}) {
    const headers = { 'content-type': 'application/json' };
    if (opt.auth !== false && AIC.tok) headers.authorization = 'Bearer ' + AIC.tok;
    return fetch(API + path, { method: opt.method || 'GET', headers, body: opt.body ? JSON.stringify(opt.body) : undefined }).then(async (res) => {
      if (opt.blob && res.ok) return res.blob();
      const j = await res.json().catch(() => null);
      if (!res.ok) { const e = new Error((j && j.error && j.error.message) || 'Request failed'); e.status = res.status; e.code = j && j.error && j.error.code; throw e; }
      return j;
    });
  }
  const unavailable = () => location.protocol === 'file:';

  /* ---------- session ---------- */
  AIC.login = async function (type, code) {
    AIC.tok = null; ss.set('mc-ai', null); if (unavailable()) return;
    try {
      const role = type === 'patient' ? 'viewer' : 'staff';
      const r = await http('/api/session', { method: 'POST', auth: false, body: { role, code, hospitalId: hid } });
      AIC.tok = r.token; AIC.tokHid = hid; ss.set('mc-ai', r.token); ss.set('mc-ai-hid', hid);
    } catch { /* server unavailable: AI tab will explain; the rest of MediCareX is unaffected */ }
  };
  AIC.logout = function () { AIC.tok = null; AIC.insights = null; AIC.hist = {}; ss.set('mc-ai', null); };
  async function ensure() {
    if (!AIC.tok) { const e = new Error('Please sign in again to use AI features.'); e.code = 'no_session'; throw e; }
    if (AIC.tokHid !== hid) {
      const r = await http('/api/session/switch', { method: 'POST', body: { hospitalId: hid } });
      AIC.tok = r.token; AIC.tokHid = hid; ss.set('mc-ai', r.token); ss.set('mc-ai-hid', hid);
    }
  }
  /** Only operational fields are ever sent; the server re-sanitises as a second gate. */
  function snapshot() {
    const d = D(), s = HS();
    return {
      hospitalId: hid, hospitalName: s.name, upd: d.upd,
      beds: d.beds.map((b) => ({ id: b.id, ward: b.ward, status: b.status })),
      docs: d.docs.map((x) => ({ id: x.id, spec: x.spec, dept: x.dept, status: x.status })),
      meds: d.meds.map((m) => ({ id: m.id, name: m.name, qty: m.qty, min: m.min, exp: m.exp, moves: m.moves.slice(0, 200).map((v) => ({ ts: v.ts, kind: v.kind, qty: v.qty })) })),
      amb: d.amb.map((a) => ({ id: a.id, type: a.type, status: a.status, upd: a.upd })),
      notes: d.notes.slice(0, 300).map((n) => ({ id: n.id, ts: n.ts, type: n.type, msg: n.msg, st: n.st })),
      log: d.log.slice(0, 60).map((l) => ({ ts: l.ts, action: l.action, entity: l.entity })),
    };
  }
  async function call(path, opt) {
    await ensure();
    await http('/api/sync', { method: 'POST', body: { snapshot: snapshot() } });
    return http(path, opt);
  }
  AIC.staffCall = async function (path, opt, sync) { await ensure(); if (sync) await http('/api/sync', { method: 'POST', body: { snapshot: snapshot() } }); return http(path, opt); };
  AIC.explainError = (e) => explain(e);
  function explain(e) {
    if (e.code === 'no_session' || e.status === 401) { AIC.tok = null; return 'Your AI session has expired or the server was restarted. Please sign out and sign in again.'; }
    if (e.status === 403) return 'AI features need a Doctor/Staff login. Patient (viewer) accounts cannot use them.';
    if (e.status === 429) return 'Too many AI requests. Please wait a moment and try again.';
    if (e instanceof TypeError) return 'Cannot reach the MediCareX server. Start it with "npm start" and open the app from that address.';
    return e.message || 'Something went wrong.';
  }

  /* ---------- small UI helpers ---------- */
  const notice = (txt, cls) => h('div', { class: 'aix-banner ' + (cls || ''), role: 'status' }, txt);
  const sevCls = { high: 'b-bad', medium: 'b-warn', low: 'b-ok', critical: 'b-bad' };
  const ago = (f) => (f.ageMinutes == null ? 'no update time' : f.ageMinutes < 90 ? f.ageMinutes + ' min ago' : Math.round(f.ageMinutes / 60) + ' h ago');
  const NAMES = { beds: 'Beds', docs: 'Doctors', meds: 'Medicines', amb: 'Ambulances' };
  const gotoTab = (k) => { tab = k; renderTabs(); renderTab(); };
  const aiBadge = (ai, generatedWithoutAI) => ai && ai.used
    ? badge('AI: ' + ai.provider + ' · output validated', 'b-ok')
    : badge('Generated by backend rules, not generative AI' + (ai && ai.reason && ai.reason !== 'not_configured' ? ' (' + (REASONS[ai.reason] || ai.reason) + ')' : ''), 'b-mute');

  /* ---------- tab ---------- */
  window.rAI = function rAI(d, b) {
    const root = h('div', { class: 'aix' });
    b.append(root);
    root.append(h('h3', {}, 'AI Insights'), h('p', { class: 'sub' }, 'Operational intelligence for ' + HS().name + '. Built only from this hospital’s resource data; no patient information is sent to the AI service.'));
    if (unavailable()) { root.append(notice('AI features need the MediCareX server. Run “npm start” and open http://localhost:3000. The rest of MediCareX works without it.', 'warn')); return; }
    if (ltype === 'patient' || role === 'viewer') { root.append(notice('AI Operations Intelligence is available to hospital staff (Doctor / Staff login). Patient accounts have read-only access to the standard modules.')); return; }
    if (!AIC.tok) { root.append(notice('No AI session. Sign out and sign in again with your staff access code. If the server is not running, start it with “npm start”.', 'warn')); return; }

    const status = h('div', { class: 'aix-badges' });
    const demoBar = h('div', { class: 'aix-banner warn' }, h('b', {}, 'Demo mode. '), 'All figures come from simulated demo data, not real hospital information. ', h('b', {}, 'Operational recommendations require review by authorized staff before any action. '), 'This is not medical advice and the AI never changes hospital resources on its own.');
    const bar = h('div', { class: 'aix-row' },
      h('button', { class: 'btn sm', type: 'button', onclick: () => load() }, 'Refresh insights'),
      h('button', { class: 'btn sm', type: 'button', onclick: () => { if (confirm('Reset the demo data for all hospitals in this browser? Your local changes will be lost.')) { try { indexedDB.deleteDatabase('medicarex').onsuccess = () => location.reload(); } catch { location.reload(); } } } }, 'Reset demo data'));
    const insightsBox = h('div', {}); const medBox = h('div', {}); const alertBox = h('div', {}); const cpBox = h('div', {}); const repBox = h('div', {});
    root.append(status, demoBar, bar,
      h('div', { class: 'sec' }, h('h3', {}, 'Operational intelligence summary'), insightsBox),
      h('div', { class: 'sec' }, h('h3', {}, 'Medicine stock risk'), medBox),
      h('div', { class: 'sec' }, h('h3', {}, 'Alert intelligence'), alertBox),
      h('div', { class: 'sec' }, h('h3', {}, 'AI Copilot'), cpBox),
      h('div', { class: 'sec' }, h('h3', {}, 'Daily operations report'), repBox),
      walkthrough());
    copilot(cpBox); report(repBox);
    if (AIC.insights && AIC.insights.hospital.id === hid) paint(AIC.insights); else insightsBox.append(notice('Loading insights…'));

    http('/api/ai/status', { auth: false }).then((s) => { AIC.status = s; status.append(badge('DEMO DATA · simulated', 'b-warn'), badge(s.ai.configured ? 'Gemini connected (' + s.ai.model + ')' : 'Rule-based fallback: no Gemini key configured', s.ai.configured ? 'b-ok' : 'b-mute')); }).catch(() => status.append(badge('AI server unreachable', 'b-bad')));

    function paint(j) {
      insightsBox.innerHTML = ''; medBox.innerHTML = ''; alertBox.innerHTML = '';
      const s = j.summary;
      insightsBox.append(
        h('div', { class: 'aix-card' }, h('p', {}, h('b', {}, j.narrative.summary)), h('ul', {}, j.narrative.observations.map((o) => h('li', {}, o))), h('p', { class: 'aix-meta' }, aiBadge(j.narrative.ai, j.narrative.generatedWithoutAI), ' · generated ' + fts(Date.parse(j.generatedAt)) + ' · ' + (j.dataMode === 'demo' ? 'based on demo data' : 'based on verified operational data'))),
        h('div', { class: 'kpis' }, tile('Occupancy', s.beds.occupancyPercent + '%', s.beds.occupiedBeds + '/' + s.beds.totalBeds + ' beds'), tile('Available', s.beds.availableBeds, 'beds'), tile('Doctors available', s.doctors.available + '/' + s.doctors.total),
          tile('Ambulances', s.ambulances.available + '/' + s.ambulances.totalAmbulances, 'available'), tile('High-risk medicines', s.medicines.critical + s.medicines.high, '', s.medicines.critical + s.medicines.high ? 'bad' : ''), tile('Open alerts', s.alerts.open, '', s.alerts.open ? 'warn' : '')),
        h('h4', { style: 'margin:12px 0 4px' }, 'Critical operational issues'),
        j.issues.length ? h('div', {}, j.issues.slice(0, 8).map((i) => h('div', { class: 'aix-row', style: 'margin:3px 0' }, h('span', { class: 'badge sevchip ' + sevCls[i.severity] }, i.severity.toUpperCase()), h('span', {}, h('b', {}, i.area + ': '), i.text)))) : h('p', { class: 'sub' }, 'No operational issues detected by the current rules.'),
        h('p', { class: 'fine' }, 'Data freshness: ' + j.freshness.map((f) => NAMES[f.module] + ' ' + ago(f) + (f.stale ? ' (stale: verify before relying on it)' : '')).join(' · ')));
      const mr = j.medicineRisk;
      medBox.append(h('p', { class: 'aix-meta' }, mr.counts.trendBased + ' medicines assessed from recorded dispensing history (trend-based estimate); ' + mr.counts.ruleBased + ' have too little history and use minimum-stock rules only (rule-based risk indicator, not a prediction). ' + mr.method),
        tbl(['Medicine', 'Stock vs minimum', 'Avg/day', 'Days left', 'Risk', 'Basis', 'Suggested reorder', 'Why'], mr.items.map((i) => {
          const max = Math.max(i.stock, i.minimum * 2, 1), cls = i.riskLevel === 'critical' ? 'crit' : i.riskLevel === 'high' ? 'high' : '';
          return h('tr', {}, td(i.name), td(h('div', { class: 'mrbar', role: 'img', 'aria-label': i.stock + ' in stock, minimum ' + i.minimum }, h('i', { class: cls, style: 'width:' + Math.min(100, i.stock / max * 100) + '%' }), h('u', { style: 'left:' + (i.minimum / max * 100) + '%' })), h('span', { class: 'mono' }, i.stock + ' / ' + i.minimum)),
            td(i.avgDailyConsumption == null ? 'n/a' : i.avgDailyConsumption), td(i.daysRemaining == null ? 'n/a' : i.daysRemaining), td(badge(i.riskLevel, sevCls[i.riskLevel] || 'b-ok'), i.expiryStatus === 'expired' ? badge('Expired', 'b-bad') : i.expiryStatus === 'near_expiry' ? badge('Near expiry', 'b-warn') : null),
            td(badge(i.basis === 'trend-estimate' ? 'Trend estimate' : 'Rule-based', 'b-mute')), td(i.suggestedReorderQty || '-'), td(h('details', {}, h('summary', {}, 'Explain'), h('p', {}, i.explanation, ' ', i.basisLabel + '.'))));
        })));
      alertBox.append(h('div', { class: 'aix-card' }, h('p', {}, j.alerts.summary), h('p', { class: 'aix-meta' }, j.alerts.method)));
      j.alerts.groups.forEach((g) => {
        const acts = h('div', { class: 'aix-row' });
        if (g.suggestedAction.tab) acts.append(h('button', { class: 'btn sm', type: 'button', onclick: () => gotoTab(g.suggestedAction.tab) }, 'Open ' + (g.suggestedAction.tab === 'med' ? 'Medicine Inventory' : 'Beds & Admissions')));
        acts.append(h('button', { class: 'btn sm', type: 'button', disabled: !canW() || g.newCount === 0, title: 'Staff confirmation required', onclick: () => ackGroup(g) }, 'Acknowledge group (' + g.newCount + ' new)'));
        alertBox.append(h('div', { class: 'aix-card' }, h('h4', {}, g.title, ' ', h('span', { class: 'badge ' + sevCls[g.priority] }, g.priority.toUpperCase()), ' ', h('span', { class: 'aix-meta' }, g.count + ' alert(s)' + (g.duplicates ? ', ' + g.duplicates + ' repeated' : ''))), h('p', {}, g.why), h('p', { class: 'aix-meta' }, 'Suggested next step: ' + g.suggestedAction.label + '. Requires confirmation by authorized staff.'), acts));
      });
    }
    function ackGroup(g) {
      if (!guard()) return;
      const dd = D(), items = dd.notes.filter((n) => g.alertIds.includes(n.id) && n.st === 'New');
      if (!items.length) return;
      if (!confirm('Acknowledge ' + items.length + ' alert(s) in “' + g.title + '”? This only changes the alert status; no medicine, bed or patient record is changed.')) return;
      items.forEach((n) => { n.st = 'Acknowledged'; n.ack = Date.now(); });
      logit(dd, 'AI suggestion confirmed by staff: alerts acknowledged', g.title + ' (' + items.length + ')');
      http('/api/ai/audit/accept', { method: 'POST', body: { action: 'Acknowledged ' + items.length + ' alert(s): ' + g.title } }).catch(() => {});
      afterChange();
    }
    function load() {
      insightsBox.prepend(notice('Refreshing…'));
      call('/api/ai/insights').then((j) => { AIC.insights = j; paint(j); }).catch((e) => { insightsBox.innerHTML = ''; insightsBox.append(notice(explain(e), 'warn'), h('button', { class: 'btn sm', type: 'button', onclick: load }, 'Retry')); });
    }
    load();
  };

  /* ---------- guided demo for judges ---------- */
  function walkthrough() {
    return h('details', { class: 'aix-card' }, h('summary', {}, 'Demo walkthrough (about 2 minutes)'),
      h('ol', { style: 'margin:8px 0 0;padding-left:18px;font-size:14px;line-height:1.7' },
        h('li', {}, 'Open ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); gotoTab('med'); } }, 'Medicine Inventory'), ', choose “Stock action” for a medicine, select Dispense, enter a large quantity and Apply.'),
        h('li', {}, 'Come back to this tab and press “Refresh insights”: the medicine moves up in Medicine stock risk and new alert groups appear.'),
        h('li', {}, 'Read the explanation under “Why”. Medicines without enough history are labelled as rule-based indicators.'),
        h('li', {}, 'Ask the Copilot “Which medicines are at risk of running out?”: the answer cites the updated record.'),
        h('li', {}, 'Generate the daily report: the change appears in the shortage table and the PDF.')));
  }

  /* ---------- copilot ---------- */
  function copilot(box) {
    const hist = (AIC.hist[hid] = AIC.hist[hid] || []);
    const log = h('div', { class: 'cp-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Copilot conversation' });
    const input = h('input', { type: 'text', maxlength: '500', placeholder: 'Ask about beds, wards, medicines, doctors, ambulances, alerts…', 'aria-label': 'Question for the copilot', autocomplete: 'off' });
    input.value = AIC.draft || ''; input.oninput = () => { AIC.draft = input.value; };
    const form = h('form', { class: 'cp-form', onsubmit: (e) => { e.preventDefault(); const q = input.value.trim(); if (q) { input.value = ''; AIC.draft = ''; send(q); } } }, input, h('button', { class: 'btn primary', type: 'submit', style: 'padding:0 18px' }, 'Ask'));
    box.append(h('div', { class: 'cp' }, log, h('div', { class: 'cp-chips', role: 'group', 'aria-label': 'Suggested questions' }, SUGGESTED.map((q) => h('button', { type: 'button', onclick: () => send(q) }, q))), form,
      h('div', { class: 'cp-note' }, 'Answers use this hospital’s resource data retrieved by the server. Please do not type patient names or personal details. Operational information only, not medical advice.')));

    function render() {
      log.innerHTML = '';
      if (!hist.length) log.append(h('div', { class: 'cp-msg ai' }, 'Hello! Ask me about hospital operations using the suggested questions below. I can only answer from this hospital’s resource data and I never change anything myself.'));
      hist.forEach((m) => log.append(bubble(m)));
      log.scrollTop = log.scrollHeight;
    }
    function bubble(m) {
      if (m.role === 'me') return h('div', { class: 'cp-msg me' }, m.text);
      if (m.error) return h('div', { class: 'cp-msg ai' }, h('b', {}, 'Could not get an answer. '), m.error, h('div', { class: 'aix-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => { hist.splice(hist.indexOf(m) - 1, 2); send(m.q); } }, 'Retry')));
      const r = m.r;
      return h('div', { class: 'cp-msg ai' }, h('div', {}, r.answer), r.highlights && r.highlights.length ? h('ul', {}, r.highlights.map((x) => h('li', {}, x))) : null,
        (r.notices || []).map((n) => h('div', { class: 'aix-banner warn', style: 'margin:8px 0 0' }, '⚠ ' + n)),
        r.references && r.references.length ? h('div', { class: 'cp-src', 'aria-label': 'Data sources' }, r.references.map((s) => h('span', { class: s.freshness.some((f) => f.stale) ? 'stale' : '' }, 'Source: ' + s.label + ' · ' + s.freshness.map((f) => NAMES[f.module] + ' ' + ago(f)).join(', ')))) : null,
        h('div', { class: 'aix-meta', style: 'margin-top:6px' }, r.dataMode === 'demo' ? 'DEMO DATA · ' : '', aiBadge(r.ai, r.generatedWithoutAI)));
    }
    async function send(q) {
      if (AIC.busy) return;
      hist.push({ role: 'me', text: q }); AIC.busy = true; render();
      const typing = h('div', { class: 'cp-msg ai', role: 'status', 'aria-label': 'Copilot is thinking' }, h('span', { class: 'cp-typing' }, h('i'), h('i'), h('i')), ' Retrieving hospital data…'); log.append(typing); log.scrollTop = log.scrollHeight;
      try { const r = await call('/api/ai/copilot', { method: 'POST', body: { question: q } }); hist.push({ role: 'ai', r, q }); }
      catch (e) { hist.push({ role: 'ai', error: explain(e), q }); }
      AIC.busy = false; if (hist.length > 40) hist.splice(0, hist.length - 40); if (log.isConnected) render();
    }
    render();
  }

  /* ---------- report ---------- */
  function report(box) {
    const out = h('div', {});
    const dl = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      dl.disabled = true; dl.textContent = 'Preparing PDF…';
      try { const blob = await call('/api/ai/report/pdf', { method: 'POST', blob: true }); const a = h('a', { href: URL.createObjectURL(blob), download: 'MediCareX-report-' + hid + '-' + new Date().toISOString().slice(0, 10) + '.pdf' }); document.body.append(a); a.click(); a.remove(); }
      catch (e) { out.prepend(notice(explain(e), 'warn')); }
      dl.disabled = false; dl.textContent = 'Download PDF';
    } }, 'Download PDF');
    const gen = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      gen.disabled = true; out.innerHTML = ''; out.append(notice('Generating report…'));
      try { const r = await call('/api/ai/report', { method: 'POST' }); out.innerHTML = ''; out.append(preview(r)); }
      catch (e) { out.innerHTML = ''; out.append(notice(explain(e), 'warn')); }
      gen.disabled = false;
    } }, 'Generate preview');
    box.append(h('p', { class: 'sub' }, 'Every number in the report is computed by the backend from the hospital’s data; the AI only helps word the summary and is validated against those numbers.'), h('div', { class: 'aix-row' }, gen, dl), out);
  }
  function preview(r) {
    const b = r.metrics.beds;
    return h('div', { class: 'rp' },
      h('b', {}, r.title + ' · ' + r.hospital.name), h('p', {}, 'Reporting date ' + r.reportDate + ' · generated ' + r.generatedAt.slice(0, 16).replace('T', ' ') + ' UTC'), h('div', { class: 'rp-demo' }, r.dataModeLabel),
      h('h4', {}, 'Executive summary'), h('p', {}, r.executiveSummary), h('p', { style: 'color:#4A6B58' }, r.ai.used ? 'Wording by ' + r.ai.provider + '; figures validated against backend data.' : 'Generated by backend rules; no generative AI used.'),
      h('h4', {}, 'Key metrics'), h('table', {}, h('tr', {}, ['Total', 'Occupied', 'Available', 'Cleaning', 'Maintenance', 'Occupancy'].map((x) => h('th', {}, x))), h('tr', {}, [b.totalBeds, b.occupiedBeds, b.availableBeds, b.cleaningBeds, b.maintenanceBeds, b.occupancyPercent + '%'].map((x) => h('td', {}, x)))),
      h('p', {}, 'Doctors available: ' + r.metrics.doctors.available + ' of ' + r.metrics.doctors.total + '. Ambulances available: ' + r.metrics.ambulances.available + ' of ' + r.metrics.ambulances.total + '. Unresolved alerts: ' + r.metrics.alerts.open + '.'),
      h('h4', {}, 'Key observations'), h('ul', {}, r.keyObservations.map((x) => h('li', {}, x))),
      h('h4', {}, 'Important issues'), h('ul', {}, (r.importantIssues.length ? r.importantIssues : ['None detected by the current rules.']).map((x) => h('li', {}, x))),
      h('h4', {}, 'Medicine shortage alerts'), r.medicineShortages.length ? h('table', {}, h('tr', {}, ['Medicine', 'Stock', 'Min', 'Risk', 'Days left', 'Reorder'].map((x) => h('th', {}, x))), r.medicineShortages.map((m) => h('tr', {}, [m.name, m.stock, m.minimum, m.risk, m.daysRemaining == null ? 'n/a (rule-based)' : m.daysRemaining, m.suggestedReorderQty].map((x) => h('td', {}, x))))) : h('p', {}, 'None.'),
      h('h4', {}, 'Suggested actions (for staff review)'), h('ul', {}, r.suggestedActions.map((x) => h('li', {}, x))),
      h('h4', {}, 'Resource changes (last 24 hours)'), r.resourceChanges24h.length ? h('ul', {}, r.resourceChanges24h.map((c) => h('li', {}, c.time.slice(11, 16) + ' UTC · ' + c.action + ': ' + c.record))) : h('p', {}, 'None recorded.'),
      h('h4', {}, 'Data freshness'), h('ul', {}, r.freshness.map((f) => h('li', {}, NAMES[f.module] + ': ' + ago(f) + (f.stale ? ' (stale)' : '')))),
      h('p', { style: 'font-style:italic;color:#4A6B58;margin-top:10px' }, r.disclaimer));
  }
})();
