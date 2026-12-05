'use strict';
/**
 * The ONLY gate between the browser's operational data and the AI backend.
 * Strict whitelist: patient records, doctor names, driver names, vehicle registrations,
 * free-text notes on stock movements and the actor of log entries are never accepted.
 */
const { scrub, HttpError } = require('./util');

const ENUM = {
  bed: ['Available', 'Occupied', 'Cleaning', 'Maintenance'],
  doc: ['Available', 'On leave', 'In surgery'],
  amb: ['Available', 'On Duty', 'Maintenance'],
  note: ['New', 'Acknowledged', 'Resolved'],
  move: ['Receipt', 'Dispense', 'Adjust'],
  ward: ['Emergency', 'ICU', 'General Ward', 'Maternity'],
};
const LIMITS = { beds: 5000, docs: 200, meds: 200, amb: 200, notes: 500, log: 100, moves: 300 };

const int = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 1e9 ? Math.floor(Number(v)) : null);
const ts = (v, now) => (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= now + 864e5 ? Math.floor(Number(v)) : null);
const text = (v, max) => scrub(v, max);
const id = (v) => String(v == null ? '' : v).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

function sanitizeSnapshot(raw, expectedHid, now = Date.now()) {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'bad_snapshot', 'Snapshot must be an object.');
  if (raw.hospitalId !== expectedHid) throw new HttpError(403, 'hospital_mismatch', 'Snapshot is for a different hospital than your session.');
  const dropped = { beds: 0, docs: 0, meds: 0, amb: 0, notes: 0, log: 0 };
  const upd = {};
  for (const m of ['beds', 'docs', 'meds', 'amb']) upd[m] = ts(raw.upd && raw.upd[m], now);

  const beds = [];
  for (const b of arr(raw.beds, LIMITS.beds)) {
    if (b && ENUM.bed.includes(b.status) && ENUM.ward.includes(b.ward)) beds.push({ id: id(b.id), ward: b.ward, status: b.status }); else dropped.beds++;
  }
  const docs = [];
  for (const d of arr(raw.docs, LIMITS.docs)) {
    if (d && ENUM.doc.includes(d.status)) docs.push({ id: id(d.id), spec: text(d.spec, 60), dept: text(d.dept, 40), status: d.status }); else dropped.docs++;
  }
  const meds = [];
  for (const m of arr(raw.meds, LIMITS.meds)) {
    const qty = int(m && m.qty), min = int(m && m.min), exp = ts(m && m.exp, now + 3650 * 864e5);
    if (!m || qty == null || min == null || !text(m.name, 80)) { dropped.meds++; continue; }
    const moves = [];
    for (const v of arr(m.moves, LIMITS.moves)) {
      const t = ts(v && v.ts, now), q = int(v && v.qty);
      if (t != null && q != null && ENUM.move.includes(v.kind)) moves.push({ ts: t, kind: v.kind, qty: q });
    }
    meds.push({ id: id(m.id), name: text(m.name, 80), qty, min, exp, moves });
  }
  const amb = [];
  for (const a of arr(raw.amb, LIMITS.amb)) {
    if (a && ENUM.amb.includes(a.status)) amb.push({ id: id(a.id), type: text(a.type, 40), status: a.status, upd: ts(a.upd, now) }); else dropped.amb++;
  }
  const notes = [];
  for (const n of arr(raw.notes, LIMITS.notes)) {
    const t = ts(n && n.ts, now);
    if (n && t != null && ENUM.note.includes(n.st)) notes.push({ id: int(n.id), ts: t, type: text(n.type, 20), msg: text(n.msg, 160), st: n.st }); else dropped.notes++;
  }
  const log = [];
  for (const l of arr(raw.log, LIMITS.log)) {
    const t = ts(l && l.ts, now);
    if (t != null) log.push({ ts: t, action: text(l.action, 80), entity: text(l.entity, 100) }); else dropped.log++;
  }
  return {
    hospitalId: expectedHid,
    hospitalName: text(raw.hospitalName, 80),
    mode: 'demo', // every dataset currently produced by MediCareX is simulated; the server never upgrades this label
    upd, beds, docs, meds, amb, notes, log,
    dropped,
  };
}
module.exports = { sanitizeSnapshot, ENUM };
