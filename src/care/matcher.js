'use strict';
/**
 * Deterministic hospital matching and ranking for the Smart Care Finder.
 * No AI is involved here: every status below is derived from directory fields and their timestamps.
 * Status model per resource:  available | unavailable | unverified | not_listed
 *   unverified  = data missing or older than the freshness limit -> we never show a count or claim availability
 *   not_listed  = the directory has no such resource/specialty for this hospital (absence of data, not of capability)
 */
const { BY_KEY, BED, BED_LABEL } = require('./conditions');

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
function distanceKm(a, b) {
  if (!a || !b || ![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(x)) * 10) / 10;
}
const ageMin = (ts, now) => (ts == null ? null : Math.max(0, Math.round((now - ts) / 60000)));
const isStale = (age, limit) => age == null || age > limit;

function bedStatus(h, type, now, lim) {
  const label = BED_LABEL[type], ward = BED[type];
  const m = h.beds;
  if (!m || !m.wards || !m.wards[ward]) return { type, label, status: 'unverified', reason: 'No bed data reported', available: null, total: null, ageMinutes: null, source: m ? m.source : null };
  const age = ageMin(m.updatedAt, now), w = m.wards[ward];
  const base = { type, label, ageMinutes: age, source: m.source, total: w.total };
  if (!w.total) return { ...base, status: 'not_listed', reason: `No ${ward} beds listed`, available: null };
  if (isStale(age, lim.beds)) return { ...base, status: 'unverified', reason: age == null ? 'Bed data has no update time' : `Bed data is ${age} min old`, available: null };
  return { ...base, status: w.available > 0 ? 'available' : 'unavailable', available: w.available, reason: w.available > 0 ? `${w.available} reported available` : 'None reported available' };
}

function specialistStatus(h, group, now, lim) {
  const name = group.join(' / ');
  const m = h.doctors;
  const out = { specialty: name, ageMinutes: null, source: m ? m.source : null };
  if (!m || !Array.isArray(m.list)) return { ...out, status: 'unverified', reason: 'No doctor data reported', available: null };
  const mine = m.list.filter((d) => group.includes(d.specialty));
  const age = ageMin(m.updatedAt, now);
  if (!mine.length) return { ...out, ageMinutes: age, status: 'not_listed', reason: 'Not listed in directory', available: null, listed: 0 };
  if (isStale(age, lim.docs)) return { ...out, ageMinutes: age, status: 'unverified', reason: age == null ? 'Doctor data has no update time' : `Doctor data is ${age} min old`, available: null, listed: mine.length };
  const av = mine.filter((d) => d.status === 'Available').length;
  return { ...out, ageMinutes: age, listed: mine.length, available: av, status: av > 0 ? 'available' : 'unavailable', reason: av > 0 ? `${av} of ${mine.length} listed available` : `${mine.length} listed, none available now` };
}

function facilityStatus(h, name) {
  return { name, status: h.facilities.includes(name) ? 'available' : 'not_listed' };
}

function ambulanceStatus(h, now, lim) {
  const m = h.ambulances;
  const base = { phone: h.ambulancePhone || null };
  if (!m) return { ...base, status: 'unverified', reason: 'No ambulance data reported', available: null, ageMinutes: null };
  const age = ageMin(m.updatedAt, now);
  if (!m.total) return { ...base, status: 'not_listed', reason: 'No ambulances listed', available: null, ageMinutes: age };
  if (isStale(age, lim.amb)) return { ...base, status: 'unverified', reason: age == null ? 'No update time' : `Ambulance data is ${age} min old`, available: null, ageMinutes: age };
  return { ...base, status: m.available > 0 ? 'available' : 'unavailable', available: m.available, ageMinutes: age, reason: m.available > 0 ? `${m.available} reported available` : 'None reported available' };
}

function evaluate(h, cond, user, now, lim) {
  const required = cond.beds.required, prefBeds = cond.beds.preferred;
  const beds = {};
  for (const t of new Set([...required, ...prefBeds])) beds[t] = bedStatus(h, t, now, lim);
  const reqSpec = cond.specialists.required.map((g) => specialistStatus(h, g, now, lim));
  const prefSpec = cond.specialists.preferred.map((s) => specialistStatus(h, [s], now, lim));
  const reqFac = cond.facilities.required.map((f) => facilityStatus(h, f));
  const prefFac = cond.facilities.preferred.map((f) => facilityStatus(h, f));
  const amb = ambulanceStatus(h, now, lim);
  const dist = user ? distanceKm(user, h) : null;

  // ---- hard requirements -------------------------------------------------------------------
  const blockers = [], doubts = [];
  for (const f of reqFac) if (f.status !== 'available') blockers.push(`${f.name} facility not listed`);
  for (const s of reqSpec) {
    if (s.status === 'unavailable' || s.status === 'not_listed') blockers.push(`${s.specialty}: ${s.reason.toLowerCase()}`);
    else if (s.status === 'unverified') doubts.push(`${s.specialty} availability unverified`);
  }
  for (const t of required) {
    const b = beds[t];
    if (b.status === 'unavailable' || b.status === 'not_listed') blockers.push(`${b.label}: ${b.reason.toLowerCase()}`);
    else if (b.status === 'unverified') doubts.push(`${b.label} status unverified`);
  }

  // ---- score (0-100): suitability first, distance is one component, never the only one --------------
  const parts = {};
  const reqN = reqSpec.length + required.length;
  const share = reqN ? 60 / reqN : 0;
  parts.requiredSpecialists = reqSpec.reduce((s, x) => s + (x.status === 'available' ? share : x.status === 'unverified' ? share * 0.25 : 0), 0);
  parts.requiredBeds = required.reduce((s, t) => s + (beds[t].status === 'available' ? share : beds[t].status === 'unverified' ? share * 0.25 : 0), 0);
  if (!reqN) parts.requiredSpecialists = 60; // nothing mandatory beyond facilities
  const share01 = (arr) => (arr.length ? arr.filter(Boolean).length / arr.length : 1);
  parts.preferredBeds = 12 * share01(prefBeds.map((t) => beds[t].status === 'available'));   // e.g. ICU for an accident
  parts.preferredOther = 8 * share01([...prefSpec.map((x) => x.status === 'available'), ...prefFac.map((x) => x.status === 'available')]);
  parts.ambulance = cond.ambulance ? (amb.status === 'available' ? 5 : amb.status === 'unverified' ? 1 : 0) : 5;
  parts.distance = dist == null ? 0 : Math.round(15 * Math.exp(-dist / 30) * 10) / 10;
  const maxPossible = user ? 100 : 85;
  const raw = Object.values(parts).reduce((a, b) => a + b, 0);
  const score = Math.round((raw / maxPossible) * 1000) / 10;

  const dataAges = [beds, ...reqSpec, amb].flatMap((x) => (x && x.ageMinutes != null ? [x.ageMinutes] : []));
  const needsUnverified = doubts.length > 0;
  const fit = blockers.length ? 'excluded' : needsUnverified ? 'verify' : 'strong';
  const name = h.name;
  const explain = [];
  if (fit === 'strong') explain.push(`${name} reports every required resource for this condition as available.`);
  else if (fit === 'verify') explain.push(`${name} lists the required resources, but ${doubts.join('; ')}. Please confirm by phone.`);
  else explain.push(`${name} is not a suitable match: ${blockers.join('; ')}.`);
  for (const s of reqSpec) if (s.status === 'available') explain.push(`${s.specialty} ${s.reason}.`);
  for (const t of required) if (beds[t].status === 'available') explain.push(`${beds[t].label}: ${beds[t].reason}.`);
  if (dist != null) explain.push(`${dist} km from the chosen location.`);

  const lastUpdated = [h.beds && h.beds.updatedAt, h.doctors && h.doctors.updatedAt, h.ambulances && h.ambulances.updatedAt].filter((x) => x != null);
  return {
    hospital: { id: h.id, name: h.name, city: h.city, state: h.state, area: h.area, address: h.address, h24: h.h24, lat: h.lat, lng: h.lng, mainPhone: h.mainPhone, ambulancePhone: h.ambulancePhone },
    distanceKm: dist, fit, score, scoreParts: parts,
    specialists: { required: reqSpec, preferred: prefSpec },
    facilities: { required: reqFac, preferred: prefFac },
    beds, ambulance: amb, blockers, doubts, explanation: explain,
    source: h.publishedAt ? 'hospital-published' : 'synthetic-demo',
    lastUpdated: lastUpdated.length ? new Date(Math.min(...lastUpdated)).toISOString() : null,
    oldestDataMinutes: dataAges.length ? Math.max(...dataAges) : null,
    ambulanceSupported: !!h.ambulancePhone || amb.status === 'available',
  };
}

/**
 * @param {object} p {conditionKey, user:{lat,lng}|null, directory:[...], now, cfg, limit}
 */
function match({ conditionKey, user, directory, now, cfg, limit }) {
  const cond = BY_KEY[conditionKey];
  if (!cond) throw new Error('unknown condition');
  const lim = cfg.care.stale;
  const max = limit || cfg.care.maxResults;
  const all = directory.map((h) => evaluate(h, cond, user, now, lim));
  const ok = all.filter((r) => r.fit !== 'excluded');
  const cmp = (a, b) => (b.score - a.score) || ((a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9)) || a.hospital.name.localeCompare(b.hospital.name);
  ok.sort(cmp);
  const results = ok.slice(0, max).map((r, i) => ({ ...r, rank: i + 1 }));
  const excluded = all.filter((r) => r.fit === 'excluded');
  const reasonCounts = {};
  for (const r of excluded) for (const b of r.blockers) { const k = b.replace(/\d+/g, 'N'); reasonCounts[k] = (reasonCounts[k] || 0) + 1; }
  const nearest = user ? all.map((r) => r.distanceKm).filter((d) => d != null).sort((a, b) => a - b)[0] : null;
  const warnings = [];
  if (user && results.length && results[0].distanceKm > 50) warnings.push('The best match is more than 50 km away. For an emergency, call an ambulance now instead of travelling.');
  if (user && nearest != null && nearest > 100) warnings.push('No hospital in this directory is within 100 km of the chosen location.');
  if (!user) warnings.push('No location was provided, so distance is not used in ranking.');
  return {
    condition: cond.key, evaluated: all.length, matched: ok.length, excludedCount: excluded.length, noSuitable: results.length === 0,
    excludedReasons: Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, count]) => ({ reason, count })),
    results, warnings, nearestKm: nearest, weights: { requiredSpecialistsAndBeds: 60, preferredBeds: 12, preferredSpecialistsAndFacilities: 8, ambulance: 5, distance: 15 },
  };
}
module.exports = { match, evaluate, distanceKm, bedStatus, specialistStatus, ambulanceStatus };
