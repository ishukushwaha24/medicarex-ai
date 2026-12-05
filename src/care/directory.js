'use strict';
/**
 * Hospital directory used by the Smart Care Finder.
 *  - base layer: synthetic demo directory (data/demo-directory.json), generated from the app's own seed.
 *    Its "ages" are re-applied at request time, i.e. a SIMULATED live feed. Always labelled demo.
 *  - override layer: availability that hospital STAFF explicitly published from their console.
 */
const fs = require('fs');
const path = require('path');

const WARDS = ['Emergency', 'ICU', 'General Ward', 'Maternity'];

function loadBase(file = path.join(__dirname, '..', '..', 'data', 'demo-directory.json')) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).hospitals || []; } catch { return []; }
}

function createDirectory({ base = loadBase() } = {}) {
  const published = new Map(); // hospitalId -> { sid, at, beds, doctors, ambulances }

  function normalise(h, now) {
    const stamp = (ageMin) => (ageMin == null ? null : now - ageMin * 60000);
    const pub = published.get(h.id);
    const rec = {
      id: h.id, name: h.name, state: h.state, city: h.city, area: h.area, address: h.address, h24: !!h.h24,
      lat: Number.isFinite(h.lat) ? h.lat : null, lng: Number.isFinite(h.lng) ? h.lng : null,
      ambulancePhone: h.ambulancePhone || null, mainPhone: h.mainPhone || null, publicBeds: h.publicBeds || null,
      facilities: Array.isArray(h.facilities) ? h.facilities : [],
      beds: h.beds ? { updatedAt: stamp(h.beds.ageMinutes), source: 'demo', wards: h.beds.wards } : null,
      doctors: h.doctors ? { updatedAt: stamp(h.doctors.ageMinutes), source: 'demo', list: h.doctors.list } : null,
      ambulances: h.ambulances ? { updatedAt: stamp(h.ambulances.ageMinutes), source: 'demo', ...h.ambulances } : null,
    };
    if (pub) {
      if (pub.beds) rec.beds = pub.beds;
      if (pub.doctors) rec.doctors = pub.doctors;
      if (pub.ambulances) rec.ambulances = pub.ambulances;
      rec.publishedAt = pub.at;
    }
    return rec;
  }
  return {
    list: (now) => base.map((h) => normalise(h, now)),
    get: (id, now) => { const h = base.find((x) => x.id === id); return h ? normalise(h, now) : null; },
    has: (id) => base.some((x) => x.id === id),
    cities: () => [...new Map(base.map((h) => [h.state + '|' + h.city, { state: h.state, city: h.city }])).values()],
    cityCentre(state, city) {
      const hs = base.filter((h) => h.state === state && h.city === city && Number.isFinite(h.lat));
      if (!hs.length) return null;
      return { lat: hs.reduce((s, h) => s + h.lat, 0) / hs.length, lng: hs.reduce((s, h) => s + h.lng, 0) / hs.length };
    },
    /** Derive an availability record from a staff session's SANITISED snapshot and publish it for that hospital. */
    publish(hospitalId, snapshot, sid, receivedAt) {
      if (!this.has(hospitalId)) return false;
      const clamp = (u) => (u == null ? null : Math.min(u, receivedAt));
      const wards = {};
      for (const w of WARDS) {
        const b = snapshot.beds.filter((x) => x.ward === w), c = (s) => b.filter((x) => x.status === s).length;
        wards[w] = { total: b.length, available: c('Available'), occupied: c('Occupied'), cleaning: c('Cleaning'), maintenance: c('Maintenance') };
      }
      const amb = snapshot.amb;
      published.set(hospitalId, {
        sid, at: receivedAt,
        beds: { updatedAt: clamp(snapshot.upd.beds), source: 'hospital', wards },
        doctors: { updatedAt: clamp(snapshot.upd.docs), source: 'hospital', list: snapshot.docs.map((d) => ({ specialty: d.spec, status: d.status })) },
        ambulances: { updatedAt: clamp(snapshot.upd.amb), source: 'hospital', total: amb.length, available: amb.filter((a) => a.status === 'Available').length, onDuty: amb.filter((a) => a.status === 'On Duty').length, maintenance: amb.filter((a) => a.status === 'Maintenance').length },
      });
      return true;
    },
    unpublish(hospitalId, sid) { const p = published.get(hospitalId); if (p && p.sid === sid) { published.delete(hospitalId); return true; } return false; },
    isPublishedBy: (hospitalId, sid) => { const p = published.get(hospitalId); return !!p && p.sid === sid; },
    publishedIds: () => [...published.keys()],
  };
}
module.exports = { createDirectory, WARDS };
