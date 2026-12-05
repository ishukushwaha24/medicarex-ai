/* MediCareX AI Smart Care Finder (patient side) + Bed Requests (staff side).
   All matching happens on the MediCareX server from the hospital directory; this file only renders.
   No API keys here. Demo/synthetic data is labelled everywhere. */
(function () {
  'use strict';
  const LS = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } } };
  const CF = (window.CF = { meta: null, tok: LS.get('mc-care-tok'), sel: null, text: '', loc: null, locState: 'idle', manual: { state: '', city: '' }, result: null, picked: null, mine: [], busy: false, err: '', interp: null, prev: 'intro', roots: new Set(), form: null, poll: null });

  function http(path, opt = {}) {
    const headers = { 'content-type': 'application/json' };
    const tok = opt.token === undefined ? CF.tok : opt.token;
    if (tok) headers.authorization = 'Bearer ' + tok;
    return fetch(path, { method: opt.method || 'GET', headers, body: opt.body ? JSON.stringify(opt.body) : undefined }).then(async (res) => {
      const j = await res.json().catch(() => null);
      if (!res.ok) { const e = new Error((j && j.error && j.error.message) || 'Request failed'); e.status = res.status; e.code = j && j.error && j.error.code; throw e; }
      return j;
    });
  }
  const offline = () => location.protocol === 'file:';
  async function session() {
    if (CF.tok) return;
    const r = await http('/api/session', { method: 'POST', token: null, body: { role: 'viewer', hospitalId: 'patient' } });
    CF.tok = r.token; LS.set('mc-care-tok', r.token);
  }
  async function api(path, opt) {
    await session();
    try { return await http(path, opt); } catch (e) {
      if (e.status === 401) { CF.tok = null; LS.set('mc-care-tok', null); await session(); return http(path, opt); }
      throw e;
    }
  }
  const msg = (e) => (e instanceof TypeError ? 'Cannot reach the MediCareX server. Start it with "npm start" and open the app from that address.' : e.message || 'Something went wrong.');
  const el = (tag, a, ...k) => h(tag, a, ...k.flat().filter((x) => x != null && x !== false));
  const ago = (m) => (m == null ? 'no update time' : m < 1 ? 'just now' : m < 90 ? m + ' min ago' : Math.round(m / 60) + ' h ago');
  const STATUS = { available: ['Available', 'b-ok'], unavailable: ['Not available', 'b-bad'], unverified: ['Unverified', 'b-warn'], not_listed: ['Not listed', 'b-mute'] };
  const chip = (label, st, extra) => el('span', { class: 'badge cf-chip ' + STATUS[st][1], title: extra || '' }, label + ': ' + STATUS[st][0] + (extra ? ' · ' + extra : ''));
  const ST_TXT = { pending: 'Waiting for hospital staff', accepted: 'Accepted by hospital staff', rejected: 'Declined by hospital', cancelled: 'Cancelled by you', expired: 'Expired (no response)' };
  const ST_CLS = { pending: 'b-warn', accepted: 'b-ok', rejected: 'b-bad', cancelled: 'b-mute', expired: 'b-mute' };

  /* ---------------- render ---------------- */
  function mount(root) { CF.roots.add(root); paint(root); if (!CF.meta) loadMeta(); refreshMine(); }
  function repaint() { for (const r of [...CF.roots]) { if (!r.isConnected) CF.roots.delete(r); else paint(r); } }
  async function loadMeta() {
    try { CF.meta = await http('/api/care/conditions', { token: null }); } catch (e) { CF.err = offline() ? 'The Care Finder needs the MediCareX server (it does the matching). Run "npm start" and open the app from that address.' : msg(e); }
    repaint();
  }

  function paint(root) {
    const keep = { y: window.scrollY };
    root.innerHTML = '';
    const box = el('div', { class: 'cf' });
    root.append(box);
    box.append(el('div', { class: 'cf-emerg', role: 'alert' }, el('b', {}, '🚨 Life-threatening emergency? '), 'Call ', el('a', { href: 'tel:112', class: 'cf-call' }, '112'), ' now. Do not wait for a search or a bed request.'));
    box.append(el('div', { class: 'cf-demo' }, el('b', {}, 'DEMO DATA · '), 'hospital availability here comes from a synthetic demonstration directory, not live hospital systems. Availability is hospital-reported and is never a confirmed admission.'));
    if (!CF.meta) { box.append(CF.err ? el('div', { class: 'aix-banner b-warn', role: 'status' }, CF.err) : el('p', { class: 'cf-load' }, 'Loading…')); return; }
    box.append(stepConditions(), stepLocation(), searchBar());
    if (CF.busy) box.append(progress());
    if (CF.err) box.append(el('div', { class: 'aix-banner b-bad', role: 'alert' }, CF.err));
    if (CF.result) box.append(results());
    box.append(mineList());
    window.scrollTo(0, keep.y);
  }

  function stepConditions() {
    const s = el('section', { class: 'cf-step' }, el('h3', {}, '1. What kind of help is needed?'));
    const ta = el('input', { type: 'text', class: 'cf-text', maxlength: 300, placeholder: 'Optional: describe in your own words, e.g. "bike accident, leg injured"', 'aria-label': 'Describe the situation', value: CF.text });
    ta.oninput = () => { CF.text = ta.value; };
    const go = el('button', { class: 'btn sm', type: 'button', onclick: async () => {
      if (!CF.text.trim()) return;
      go.disabled = true;
      try { const r = await api('/api/care/interpret', { method: 'POST', body: { text: CF.text } }); CF.interp = r; CF.sel = r.condition; CF.result = null; CF.picked = null; CF.err = ''; } catch (e) { CF.err = msg(e); }
      repaint();
    } }, 'Suggest category');
    s.append(el('div', { class: 'cf-row' }, ta, go));
    s.append(el('p', { class: 'cf-hint' }, 'Do not type your name, phone number or medical history. This text only picks a category; it never diagnoses.'));
    if (CF.interp) s.append(el('p', { class: 'cf-hint', role: 'status' }, 'Suggested category: ', el('b', {}, CF.interp.label), ' — ' + CF.interp.reason + ' ', el('span', { class: 'badge ' + (CF.interp.ai.used ? 'b-ok' : 'b-mute') }, CF.interp.ai.used ? 'AI: ' + CF.interp.ai.provider + ' · validated' : 'rule-based'), ' You can change it below.'));
    const grid = el('div', { class: 'cf-grid', role: 'group', 'aria-label': 'Condition' });
    for (const c of CF.meta.conditions) {
      const b = el('button', { type: 'button', class: 'cf-card' + (c.emergency ? ' em' : ''), 'aria-pressed': String(CF.sel === c.key), 'data-cond': c.key, onclick: () => { CF.sel = c.key; CF.result = null; CF.picked = null; CF.err = ''; repaint(); } },
        el('span', { class: 'cf-ic', 'aria-hidden': 'true' }, c.icon), el('span', { class: 'cf-lb' }, c.label));
      grid.append(b);
    }
    s.append(grid);
    const c = CF.sel && CF.meta.conditions.find((x) => x.key === CF.sel);
    if (c) s.append(el('p', { class: 'cf-hint' }, 'Needs: ', c.requires.facilities.concat(c.requires.specialists, c.requires.beds).join(', ') || 'none specific', c.note ? ' · ' + c.note : '', ' · ', el('i', {}, CF.meta.mappingStatus)));
    return s;
  }

  function stepLocation() {
    const s = el('section', { class: 'cf-step' }, el('h3', {}, '2. Where are you?'));
    const row = el('div', { class: 'cf-row' });
    const gb = el('button', { type: 'button', class: 'btn', id: 'cf-geo', onclick: () => {
      if (!navigator.geolocation) { CF.locState = 'unsupported'; return repaint(); }
      CF.locState = 'asking'; repaint();
      navigator.geolocation.getCurrentPosition(
        (p) => { CF.loc = { lat: p.coords.latitude, lng: p.coords.longitude }; CF.locState = 'ok'; CF.manual = { state: '', city: '' }; repaint(); },
        (err) => { CF.loc = null; CF.locState = err && err.code === 1 ? 'denied' : 'failed'; repaint(); },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
    } }, '📍 Use my current location');
    row.append(gb);
    s.append(row);
    const msgs = { idle: 'Your browser will ask for permission. Your location is used for this search only and is not stored.', asking: 'Waiting for your permission…', ok: 'Using your device location for this search.', denied: 'Location permission was denied. No problem: choose your city below instead.', failed: 'Could not get your location. Choose your city below instead.', unsupported: 'This browser has no location support. Choose your city below instead.' };
    s.append(el('p', { class: 'cf-hint', role: 'status', id: 'cf-locmsg' }, msgs[CF.locState]));
    const states = [...new Set(CF.meta.cities.map((c) => c.state))].sort();
    const st = el('select', { id: 'cf-state', 'aria-label': 'State' }, el('option', { value: '' }, 'State'), states.map((x) => el('option', { value: x, selected: CF.manual.state === x }, x)));
    const cities = CF.meta.cities.filter((c) => c.state === CF.manual.state).map((c) => c.city).sort();
    const ci = el('select', { id: 'cf-city', 'aria-label': 'City', disabled: !CF.manual.state }, el('option', { value: '' }, 'City'), cities.map((x) => el('option', { value: x, selected: CF.manual.city === x }, x)));
    st.onchange = () => { CF.manual = { state: st.value, city: '' }; CF.loc = null; if (CF.locState === 'ok') CF.locState = 'idle'; repaint(); };
    ci.onchange = () => { CF.manual.city = ci.value; CF.loc = null; if (CF.locState === 'ok') CF.locState = 'idle'; repaint(); };
    s.append(el('div', { class: 'cf-row' }, el('span', { class: 'cf-or' }, 'or choose manually:'), st, ci));
    return s;
  }

  function searchBar() {
    const ready = !!CF.sel;
    const b = el('button', { type: 'button', id: 'cf-search', class: 'btn primary', disabled: !ready || CF.busy, onclick: search }, CF.busy ? 'Searching…' : 'Find suitable hospitals');
    const w = el('div', { class: 'cf-actions' }, b);
    if (!ready) w.append(el('span', { class: 'cf-hint' }, 'Choose a category first.'));
    else if (!CF.loc && !(CF.manual.state && CF.manual.city)) w.append(el('span', { class: 'cf-hint' }, 'No location chosen: results will not use distance.'));
    return w;
  }
  const STAGES = ['Reading the condition mapping', 'Checking the hospital directory', 'Comparing specialists, beds and facilities', 'Ranking by suitability'];
  function progress() {
    const p = el('div', { class: 'cf-prog', role: 'status', 'aria-live': 'polite' }, el('div', { class: 'cf-bar' }, el('i', {})), el('p', { id: 'cf-stage' }, STAGES[0]));
    let i = 0; const t = setInterval(() => { const s = document.getElementById('cf-stage'); if (!CF.busy || !s) return clearInterval(t); i = Math.min(i + 1, STAGES.length - 1); s.textContent = STAGES[i]; }, 450);
    return p;
  }
  async function search() {
    CF.busy = true; CF.err = ''; CF.result = null; CF.picked = null; repaint();
    const body = { condition: CF.sel };
    if (CF.loc) Object.assign(body, CF.loc); else if (CF.manual.state && CF.manual.city) Object.assign(body, CF.manual);
    try { CF.result = await api('/api/care/search', { method: 'POST', body }); } catch (e) { CF.err = msg(e); }
    CF.busy = false; repaint();
    const r = document.getElementById('cf-results'); if (r) r.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------------- results ---------------- */
  function results() {
    const R = CF.result;
    const s = el('section', { class: 'cf-step', id: 'cf-results' }, el('h3', {}, '3. Suitable hospitals'));
    if (R.emergency) s.append(el('div', { class: 'cf-emerg' }, 'This category can be life-threatening. If the person is in danger, call ', el('a', { class: 'cf-call', href: 'tel:112' }, '112'), ' first. Hospitals below are hospital-reported options, not a guarantee of treatment.'));
    s.append(el('p', { class: 'cf-sum' }, R.summary, ' ', el('span', { class: 'badge ' + (R.summaryAi.used ? 'b-ok' : 'b-mute') }, R.summaryAi.used ? 'AI wording: ' + R.summaryAi.provider + ' · validated' : 'rule-based wording')));
    s.append(el('p', { class: 'cf-hint' }, `Compared ${R.evaluated} hospitals · ${R.matched} meet the requirements · ${R.excludedCount} excluded. Generated ${new Date(R.generatedAt).toLocaleTimeString()}.`));
    for (const w of R.warnings) s.append(el('div', { class: 'aix-banner b-warn', role: 'status' }, w));
    if (R.noSuitable) {
      s.append(el('div', { class: 'aix-banner b-bad', role: 'alert', id: 'cf-none' }, el('b', {}, 'No suitable hospital found. '), 'No hospital in the directory currently reports all the resources this category needs. Call 112 or contact hospitals directly. Why hospitals were excluded: ' + (R.excludedReasons.map((x) => `${x.reason} (${x.count})`).join('; ') || 'incomplete data') + '.'));
      return s;
    }
    const wrapper = el('div', { class: 'cf-split' });
    const list = el('div', { class: 'cf-list' });
    R.results.forEach((r) => list.append(hospCard(r)));
    wrapper.append(list);
    const side = el('div', { class: 'cf-side' }, mapView());
    wrapper.append(side);
    s.append(wrapper);
    if (CF.picked) s.append(detail(R.results.find((x) => x.hospital.id === CF.picked)));
    return s;
  }

  function bedsChips(r) { return Object.values(r.beds).map((b) => chip(b.label.replace(' bed', ''), b.status, b.status === 'available' ? b.available + ' free' : b.status === 'unverified' ? ago(b.ageMinutes) : '')); }
  function hospCard(r) {
    const sel = CF.picked === r.hospital.id;
    const c = el('article', { class: 'cf-hosp' + (sel ? ' sel' : ''), 'data-hid': r.hospital.id, 'aria-label': r.hospital.name });
    c.append(el('div', { class: 'cf-h1' }, el('span', { class: 'cf-rank' }, '#' + r.rank), el('div', {}, el('h4', {}, r.hospital.name), el('small', {}, [r.hospital.area, r.hospital.city].filter(Boolean).join(', '))),
      el('div', { class: 'cf-dist' }, r.distanceKm != null ? r.distanceKm + ' km' : 'distance n/a')));
    c.append(el('div', { class: 'cf-fit' }, el('span', { class: 'badge ' + (r.fit === 'strong' ? 'b-ok' : 'b-warn') }, r.fit === 'strong' ? 'Strong match' : 'Verify by phone'), ' ', el('span', { class: 'cf-score', title: 'Suitability uses required specialists, beds, facilities and distance together' }, 'Suitability ' + Math.round(r.score) + '/100'), el('i', { class: 'cf-meter' }, el('b', { style: 'width:' + Math.round(r.score) + '%' }))));
    c.append(el('div', { class: 'cf-chips' }, r.specialists.required.map((x) => chip(x.specialty, x.status, x.status === 'available' ? x.available + ' on duty' : '')), r.specialists.preferred.slice(0, 2).map((x) => chip(x.specialty, x.status)), bedsChips(r)));
    c.append(el('div', { class: 'cf-chips' }, r.facilities.required.concat(r.facilities.preferred).map((f) => chip(f.name, f.status))));
    c.append(el('p', { class: 'cf-why' }, r.explanation.join(' ')));
    c.append(el('p', { class: 'cf-upd' }, 'Last updated: ' + (r.oldestDataMinutes == null ? 'unknown' : 'oldest data ' + ago(r.oldestDataMinutes)) + ' · source: ' + (r.source === 'synthetic-demo' ? 'synthetic demo directory' : 'published by hospital staff')));
    c.append(el('button', { type: 'button', class: 'btn' + (sel ? ' primary' : ''), 'data-select': r.hospital.id, onclick: () => { CF.picked = r.hospital.id; CF.form = null; repaint(); const d = document.getElementById('cf-detail'); if (d) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, sel ? 'Selected' : 'Select this hospital'));
    return c;
  }

  /* radar-style map: bearing + distance around the chosen location (no map tiles, no external requests) */
  function mapView() {
    const R = CF.result, box = el('div', { class: 'cf-map' }, el('h4', {}, 'Distance view'));
    const pts = R.results.filter((r) => r.distanceKm != null && r.hospital.lat != null);
    const user = CF.loc || (R.locationSource === 'manual' ? true : null);
    if (!pts.length || !user) { box.append(el('p', { class: 'cf-hint' }, 'The distance view needs a location. Allow location access or choose your city.')); return box; }
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '-110 -110 220 220'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Hospitals around your location by distance');
    const max = Math.max(...pts.map((p) => p.distanceKm), 1) * 1.15;
    const add = (tag, a, txt) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; svg.append(e); return e; };
    [1 / 3, 2 / 3, 1].forEach((f) => { add('circle', { r: 95 * f, class: 'rg' }); add('text', { x: 3, y: -95 * f + 9, class: 'rt' }, Math.round(max * f) + ' km'); });
    add('line', { x1: -95, y1: 0, x2: 95, y2: 0, class: 'rg' }); add('line', { x1: 0, y1: -95, x2: 0, y2: 95, class: 'rg' });
    const centre = R.locationSource === 'device' ? CF.loc : null;
    pts.forEach((p) => {
      let ang;
      if (centre) ang = Math.atan2(p.hospital.lng - centre.lng, p.hospital.lat - centre.lat); else ang = (p.rank * 2.399) % (Math.PI * 2); // manual city: bearing unknown, angle is only for spacing
      const rad = 95 * (p.distanceKm / max), x = rad * Math.sin(ang), y = -rad * Math.cos(ang);
      const g = add('g', { class: 'pt' + (CF.picked === p.hospital.id ? ' sel' : ''), tabindex: 0, role: 'button', 'aria-label': `#${p.rank} ${p.hospital.name}, ${p.distanceKm} km` });
      const c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', 9); g.append(c);
      const t = document.createElementNS(ns, 'text'); t.setAttribute('x', x); t.setAttribute('y', y + 3.5); t.setAttribute('text-anchor', 'middle'); t.textContent = p.rank; g.append(t);
      const open = () => { CF.picked = p.hospital.id; CF.form = null; repaint(); };
      g.onclick = open; g.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
    });
    add('circle', { r: 5, class: 'you' }); add('text', { x: 8, y: 14, class: 'rt you' }, 'You');
    box.append(svg, el('p', { class: 'cf-hint' }, centre ? 'Direction is true (north up).' : 'Your city is the centre. Distance is accurate; direction is not shown for a manually chosen city.'));
    return box;
  }

  /* ---------------- detail + bed request ---------------- */
  function detail(r) {
    const d = el('section', { class: 'cf-detail', id: 'cf-detail' }, el('h3', {}, 'Hospital details: ' + r.hospital.name));
    d.append(el('p', {}, [r.hospital.address, r.hospital.city, r.hospital.state].filter(Boolean).join(', ')));
    const rows = [];
    r.specialists.required.concat(r.specialists.preferred).forEach((x) => rows.push(['Specialist', x.specialty, x.status, x.reason, x.ageMinutes]));
    Object.values(r.beds).forEach((b) => rows.push(['Bed', b.label, b.status, b.reason, b.ageMinutes]));
    r.facilities.required.concat(r.facilities.preferred).forEach((f) => rows.push(['Facility', f.name, f.status, f.status === 'available' ? 'Listed in directory' : 'Not listed in directory', null]));
    rows.push(['Ambulance', 'Ambulance fleet', r.ambulance.status, r.ambulance.reason, r.ambulance.ageMinutes]);
    d.append(el('div', { class: 'tw' }, el('table', { class: 'cf-tbl' }, el('thead', {}, el('tr', {}, ['Type', 'Resource', 'Status', 'Detail', 'Updated'].map((x) => el('th', {}, x)))),
      el('tbody', {}, rows.map((x) => el('tr', {}, el('td', {}, x[0]), el('td', {}, x[1]), el('td', {}, el('span', { class: 'badge ' + STATUS[x[2]][1] }, STATUS[x[2]][0])), el('td', {}, x[3]), el('td', {}, x[4] == null ? '—' : ago(x[4]))))))));
    d.append(el('p', { class: 'cf-hint' }, 'Ranking: ' + Object.entries(r.scoreParts).map(([k, v]) => `${k} ${Math.round(v * 10) / 10}`).join(' · ')));
    d.append(el('h4', {}, 'Would you like to request a bed at this hospital?'));
    const need = new Set(CF.result.condition.bedOptions.map((b) => b.type));
    const types = [['emergency', 'Emergency Bed'], ['icu', 'ICU Bed'], ['general', 'General Bed']].concat(need.has('maternity') ? [['maternity', 'Maternity Bed']] : []);
    const opts = el('div', { class: 'cf-opts' });
    types.forEach(([t, label]) => {
      const bs = r.beds[t]; const st = bs ? bs.status : null;
      const blocked = st === 'unavailable' || st === 'not_listed';
      opts.append(el('button', { type: 'button', class: 'btn', 'data-bed': t, disabled: blocked, title: blocked ? (bs ? bs.reason : 'No data') : '', onclick: () => { CF.form = { type: t, label, hid: r.hospital.id, state: 'edit' }; repaint(); } }, label + (blocked ? ' (not available)' : st === 'unverified' ? ' (unverified)' : '')));
    });
    const tel = r.hospital.mainPhone;
    opts.append(el('a', { class: 'btn', href: tel ? 'tel:' + String(tel).replace(/[^\d+]/g, '') : null, 'aria-disabled': String(!tel), 'data-act': 'contact' }, tel ? 'Contact Hospital: ' + tel : 'Contact Hospital (no number listed)'));
    const ap = r.hospital.ambulancePhone;
    opts.append(el('a', { class: 'btn', href: ap ? 'tel:' + String(ap).replace(/[^\d+]/g, '') : null, 'aria-disabled': String(!ap), 'data-act': 'ambulance' }, ap ? 'Request Ambulance: call ' + ap : 'Request Ambulance (not supported here)'));
    d.append(opts);
    d.append(el('p', { class: 'cf-hint' }, 'A bed request goes to this hospital’s staff. Nothing is reserved or allocated until staff accept it, and an acceptance is still not a confirmed admission.'));
    if (CF.form && CF.form.hid === r.hospital.id) d.append(requestForm(r));
    return d;
  }
  function requestForm(r) {
    const f = CF.form, bs = r.beds[f.type];
    const box = el('form', { class: 'cf-form', id: 'cf-form', onsubmit: async (e) => {
      e.preventDefault(); const sub = box.querySelector('button[type=submit]'); sub.disabled = true;
      try {
        const out = await api('/api/care/requests', { method: 'POST', body: { condition: CF.sel, hospitalId: r.hospital.id, bedType: f.type, callback: box.callback.value, note: box.note.value } });
        CF.form = { ...f, state: 'sent', req: out.request }; await refreshMine(true);
      } catch (er) { CF.form = { ...f, state: 'edit', err: msg(er) }; }
      repaint();
    } });
    if (f.state === 'sent') { box.append(el('div', { class: 'aix-banner b-ok', role: 'status', id: 'cf-sent' }, el('b', {}, 'Request ' + f.req.id + ' sent to ' + r.hospital.name + '. '), 'Status: waiting for hospital staff. This is only a request. Nothing is reserved yet. Keep this page open or check "My bed requests" below; also phone the hospital if urgent.')); return box; }
    box.append(el('h4', {}, 'Send a request for: ' + f.label));
    box.append(el('p', {}, 'Reported by the directory: ', bs ? chip(bs.label, bs.status, bs.status === 'available' ? bs.available + ' free · ' + ago(bs.ageMinutes) : '') : 'no data', bs && bs.status === 'unverified' ? ' The status is unverified, so the hospital may not have a bed.' : ''));
    box.append(el('label', {}, 'Callback number (optional, shown only to hospital staff)', el('input', { name: 'callback', type: 'tel', maxlength: 16, inputmode: 'tel', autocomplete: 'off' })));
    box.append(el('label', {}, 'Short note for staff (optional, no medical history)', el('input', { name: 'note', type: 'text', maxlength: 140, autocomplete: 'off' })));
    if (f.err) box.append(el('div', { class: 'aix-banner b-bad', role: 'alert' }, f.err));
    box.append(el('div', { class: 'cf-row' }, el('button', { type: 'submit', class: 'btn primary', id: 'cf-send' }, 'Send request'), el('button', { type: 'button', class: 'btn', onclick: () => { CF.form = null; repaint(); } }, 'Cancel')));
    return box;
  }

  /* ---------------- my requests (patient) ---------------- */
  async function refreshMine(force) {
    if (offline() || (!CF.tok && !force && !CF.roots.size)) return;
    if (!CF.tok && !force) return;
    try { const r = await http('/api/care/requests'); CF.mine = r.requests; } catch { /* keep last */ }
    schedule(); repaint();
  }
  function schedule() {
    clearTimeout(CF.poll); CF.poll = null;
    if (CF.mine.some((x) => x.status === 'pending') && CF.roots.size) CF.poll = setTimeout(() => refreshMine(), 8000);
  }
  function mineList() {
    const s = el('section', { class: 'cf-step', id: 'cf-mine' }, el('h3', {}, 'My bed requests'));
    if (!CF.mine.length) { s.append(el('p', { class: 'cf-hint' }, 'No requests yet.')); return s; }
    CF.mine.forEach((q) => s.append(el('div', { class: 'cf-req', 'data-req': q.id },
      el('div', {}, el('b', {}, q.hospitalName), ' · ' + q.bedLabel + ' · ', el('span', { class: 'mono' }, q.id)),
      el('div', {}, el('span', { class: 'badge ' + ST_CLS[q.status], 'data-status': q.status }, ST_TXT[q.status]), ' ', el('small', {}, 'updated ' + new Date(q.updatedAt).toLocaleTimeString())),
      q.status === 'accepted' ? el('p', { class: 'cf-hint' }, 'The hospital accepted your request. This is not a confirmed admission: call the hospital to confirm before you travel.' + (q.staffNote ? ' Staff note: ' + q.staffNote : '')) : null,
      q.status === 'rejected' ? el('p', { class: 'cf-hint' }, 'The hospital could not take this request.' + (q.staffNote ? ' Staff note: ' + q.staffNote : '') + ' Try another hospital or call 112.') : null,
      q.status === 'expired' ? el('p', { class: 'cf-hint' }, 'No response in time. Please phone the hospital or try another one.') : null,
      q.status === 'pending' ? el('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await api('/api/care/requests/' + q.id + '/cancel', { method: 'POST' }); } catch (e) { CF.err = msg(e); } refreshMine(true); } }, 'Cancel request') : null)));
    return s;
  }

  /* ---------------- staff: Bed Requests tab ---------------- */
  window.rBreq = function (D_, body) {
    const root = el('div', { class: 'cf' }); body.append(root);
    const state = { data: null, err: '', busy: false };
    let timer = null;
    const draw = () => {
      root.innerHTML = '';
      root.append(el('div', { class: 'cf-demo' }, el('b', {}, 'DEMO · '), 'Bed requests from the AI Smart Care Finder. Accepting means you will try to hold a bed; the system never reserves or admits automatically.'));
      if (!window.AIC || !AIC.tok) { root.append(el('div', { class: 'aix-banner b-warn' }, 'No staff session. Sign out and sign in with a Doctor/Staff access code. The MediCareX server must be running.')); return; }
      if (ltype === 'patient') { root.append(el('div', { class: 'lock' }, el('b', {}, 'Staff only'), el('p', {}, 'Bed requests are visible to hospital staff only.'))); return; }
      if (state.err) root.append(el('div', { class: 'aix-banner b-bad', role: 'alert' }, state.err));
      if (!state.data) { root.append(el('p', { class: 'cf-load' }, 'Loading requests…')); return; }
      const d = state.data;
      const pub = el('div', { class: 'cf-pub' },
        el('b', {}, d.published ? 'Your live availability is published to the Care Finder.' : 'Your hospital uses the synthetic demo availability in the Care Finder.'), ' ',
        d.inDirectory ? el('button', { class: 'btn sm', id: 'cf-pub', type: 'button', onclick: async () => { try { await AIC.staffCall(d.published ? '/api/care/staff/unpublish' : '/api/care/staff/publish', { method: 'POST' }, !d.published); } catch (e) { state.err = AIC.explainError(e); } load(); } }, d.published ? 'Stop publishing' : 'Publish my current beds / doctors / ambulances') : el('small', {}, 'This hospital is not in the Care Finder directory.'));
      root.append(pub);
      if (!d.requests.length) { root.append(el('p', { class: 'cf-hint' }, 'No bed requests for this hospital yet.')); return; }
      const wrap = el('div', {});
      d.requests.forEach((q) => {
        const note = el('input', { type: 'text', maxlength: 160, placeholder: 'Note to patient (optional)', 'aria-label': 'Note', class: 'cf-note' });
        const dec = (decision) => async () => { try { await AIC.staffCall('/api/care/staff/requests/' + q.id + '/decide', { method: 'POST', body: { decision, note: note.value } }); } catch (e) { state.err = AIC.explainError(e); } load(); };
        wrap.append(el('article', { class: 'cf-hosp', 'data-req': q.id }, el('div', { class: 'cf-h1' }, el('div', {}, el('h4', {}, q.bedLabel + ' · ' + q.conditionLabel), el('small', {}, el('span', { class: 'mono' }, q.id) + ' · received ' + new Date(q.createdAt).toLocaleTimeString())), el('span', { class: 'badge ' + ST_CLS[q.status], 'data-status': q.status }, ST_TXT[q.status])),
          el('p', { class: 'cf-why' }, 'Availability shown to the patient: ' + (q.reported.status === 'available' ? q.reported.available + ' free' : q.reported.status) + ' (' + ago(q.reported.ageMinutes) + ', ' + q.reported.source + '). Callback: ' + (q.callback || 'not given') + (q.note ? '. Note: ' + q.note : '')),
          q.status === 'pending' ? el('div', { class: 'cf-row' }, note, el('button', { class: 'btn primary', type: 'button', 'data-decide': 'accepted', onclick: dec('accepted') }, 'Accept'), el('button', { class: 'btn danger', type: 'button', 'data-decide': 'rejected', onclick: dec('rejected') }, 'Reject')) : (q.staffNote ? el('p', { class: 'cf-hint' }, 'Your note: ' + q.staffNote) : null)));
      });
      root.append(wrap);
    };
    async function load() {
      if (!root.isConnected) return clearTimeout(timer);
      if (!window.AIC || !AIC.tok || ltype === 'patient') return draw();
      try { state.data = await AIC.staffCall('/api/care/staff/requests'); state.err = ''; } catch (e) { state.err = AIC.explainError(e); }
      draw(); clearTimeout(timer); timer = setTimeout(load, 6000);
    }
    draw(); load();
  };

  /* ---------------- section + tab wiring ---------------- */
  window.rCare = (D_, body) => { const r = el('div', {}); body.append(r); mount(r); };
  CF.open = function (from) {
    CF.prev = from || (typeof cur !== 'undefined' ? cur : 'intro');
    show('care'); mount(document.getElementById('cf-root'));
  };
  document.addEventListener('click', (ev) => {
    const o = ev.target.closest && ev.target.closest('[data-care-open]');
    if (o) { ev.preventDefault(); CF.open(o.getAttribute('data-care-open')); }
    const b = ev.target.closest && ev.target.closest('#cf-back');
    if (b) { show(CF.prev && CF.prev !== 'care' ? CF.prev : 'intro'); }
  });
})();
