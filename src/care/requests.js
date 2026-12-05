'use strict';
/**
 * Bed-request workflow. A request is only ever a REQUEST: nothing is reserved or allocated until the
 * hospital's staff accept it, and even then it is "accepted by hospital", not a confirmed admission.
 * States: pending -> accepted | rejected | cancelled | expired
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HttpError, scrub } = require('../util');

const TYPES = ['emergency', 'icu', 'general', 'maternity'];

function createRequests({ file, ttlMs, now = () => Date.now(), maxPending = 3 }) {
  let items = [];
  if (file) { try { items = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(items)) items = []; } catch { items = []; } }
  const save = () => { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(items)); } catch { /* best effort */ } };
  const sweep = () => { const t = now(); let ch = false; for (const r of items) if (r.status === 'pending' && t >= r.expiresAt) { r.status = 'expired'; r.updatedAt = t; ch = true; } if (ch) save(); };
  const view = (r, forStaff) => {
    const o = { id: r.id, hospitalId: r.hospitalId, hospitalName: r.hospitalName, bedType: r.bedType, bedLabel: r.bedLabel, condition: r.condition, conditionLabel: r.conditionLabel, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt, expiresAt: r.expiresAt, staffNote: r.staffNote || null, reported: r.reported, disclaimer: 'Availability shown was hospital-reported when you asked. A bed is not reserved or admission confirmed until the hospital says so.' };
    if (forStaff) { o.callback = r.callback || null; o.note = r.note || null; }
    return o;
  };
  return {
    create({ sid, hospital, bedType, condition, note, callback, reported }) {
      sweep();
      if (!TYPES.includes(bedType)) throw new HttpError(400, 'bad_bed_type', 'Unknown bed type.');
      const mine = items.filter((r) => r.sid === sid && r.status === 'pending');
      if (mine.some((r) => r.hospitalId === hospital.id && r.bedType === bedType)) throw new HttpError(409, 'duplicate_request', 'You already have a pending request for this bed type at this hospital.');
      if (mine.length >= maxPending) throw new HttpError(429, 'too_many_pending', `You can have at most ${maxPending} pending requests. Cancel one first.`);
      const cb = String(callback || '').replace(/[^\d+\s-]/g, '').trim().slice(0, 16);
      const t = now();
      const r = { id: 'REQ-' + crypto.randomBytes(4).toString('hex').toUpperCase(), sid, hospitalId: hospital.id, hospitalName: hospital.name, bedType, bedLabel: reported.label, condition: condition.key, conditionLabel: condition.label, status: 'pending', createdAt: t, updatedAt: t, expiresAt: t + ttlMs, callback: cb || null, note: scrub(note || '', 140) || null, reported };
      items.push(r); if (items.length > 5000) items.shift(); save();
      return view(r, false);
    },
    forPatient(sid) { sweep(); return items.filter((r) => r.sid === sid).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map((r) => view(r, false)); },
    forHospital(hid) { sweep(); return items.filter((r) => r.hospitalId === hid).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100).map((r) => view(r, true)); },
    decide(id, hid, decision, staffNote) {
      sweep();
      const r = items.find((x) => x.id === id);
      if (!r || r.hospitalId !== hid) throw new HttpError(404, 'not_found', 'Request not found for this hospital.');
      if (r.status !== 'pending') throw new HttpError(409, 'not_pending', `This request is already ${r.status}.`);
      if (!['accepted', 'rejected'].includes(decision)) throw new HttpError(400, 'bad_decision', 'Decision must be accepted or rejected.');
      r.status = decision; r.updatedAt = now(); r.staffNote = scrub(staffNote || '', 160) || null; save();
      return view(r, true);
    },
    cancel(id, sid) {
      sweep();
      const r = items.find((x) => x.id === id && x.sid === sid);
      if (!r) throw new HttpError(404, 'not_found', 'Request not found.');
      if (r.status !== 'pending') throw new HttpError(409, 'not_pending', `This request is already ${r.status}.`);
      r.status = 'cancelled'; r.updatedAt = now(); save();
      return view(r, false);
    },
    pendingCount: (hid) => { sweep(); return items.filter((r) => r.hospitalId === hid && r.status === 'pending').length; },
  };
}
module.exports = { createRequests, TYPES };
