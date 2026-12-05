'use strict';
/**
 * Predefined, read-only data-retrieval tools. The LLM can only ask for a tool BY NAME;
 * it never writes queries and never sees anything beyond what these functions return.
 */
const { pct, ageMinutes, round1 } = require('./util');
const { medicineRisk } = require('./forecast');
const { analyzeAlerts } = require('./alerts');

const WARDS = ['Emergency', 'ICU', 'General Ward', 'Maternity'];
const cnt = (arr, s) => arr.filter((x) => x.status === s).length;

function freshness(snap, mods, now, cfg) {
  return mods.map((m) => {
    const ts = snap.upd[m];
    const age = ageMinutes(ts, now);
    return { module: m, updatedAt: ts == null ? null : new Date(ts).toISOString(), ageMinutes: age, stale: age == null || age > cfg.stale[m] };
  });
}

function bedSummary(s) {
  const total = s.beds.length, occ = cnt(s.beds, 'Occupied');
  return { totalBeds: total, occupiedBeds: occ, availableBeds: cnt(s.beds, 'Available'), cleaningBeds: cnt(s.beds, 'Cleaning'), maintenanceBeds: cnt(s.beds, 'Maintenance'), occupancyPercent: pct(occ, total) };
}
function wardOccupancy(s) {
  const wards = WARDS.map((w) => {
    const b = s.beds.filter((x) => x.ward === w);
    return { ward: w, totalBeds: b.length, occupiedBeds: cnt(b, 'Occupied'), availableBeds: cnt(b, 'Available'), cleaningBeds: cnt(b, 'Cleaning'), maintenanceBeds: cnt(b, 'Maintenance'), occupancyPercent: pct(cnt(b, 'Occupied'), b.length) };
  }).filter((w) => w.totalBeds > 0);
  const top = wards.slice().sort((a, b) => b.occupancyPercent - a.occupancyPercent)[0] || null;
  return { wards, highestOccupancyWard: top ? { ward: top.ward, occupancyPercent: top.occupancyPercent } : null };
}
function doctorAvailability(s) {
  const un = s.docs.filter((d) => d.status !== 'Available');
  return { totalDoctors: s.docs.length, availableDoctors: s.docs.length - un.length, unavailableDoctors: un.length,
    unavailable: un.map((d) => ({ id: d.id, specialty: d.spec, department: d.dept, status: d.status })),
    availableSpecialties: s.docs.filter((d) => d.status === 'Available').map((d) => d.spec) };
}
function ambulanceStatus(s) {
  return { totalAmbulances: s.amb.length, available: cnt(s.amb, 'Available'), onDuty: cnt(s.amb, 'On Duty'), inMaintenance: cnt(s.amb, 'Maintenance'),
    availableUnits: s.amb.filter((a) => a.status === 'Available').map((a) => ({ id: a.id, type: a.type })) };
}
function pendingAlerts(s, now) {
  const open = s.notes.filter((n) => n.st !== 'Resolved').sort((a, b) => b.ts - a.ts);
  return { openAlerts: open.length, newAlerts: open.filter((n) => n.st === 'New').length, acknowledgedAlerts: open.filter((n) => n.st === 'Acknowledged').length,
    alerts: open.slice(0, 15).map((n) => ({ id: n.id, type: n.type, message: n.msg, status: n.st, ageMinutes: ageMinutes(n.ts, now) })) };
}
function lowStock(s, now, cfg) {
  const r = medicineRisk(s, now, cfg);
  const low = r.items.filter((i) => i.stock <= i.minimum);
  return { lowStockCount: low.length, medicines: low.map((i) => ({ name: i.name, stock: i.stock, minimum: i.minimum, riskLevel: i.riskLevel })),
    expired: r.items.filter((i) => i.expiryStatus === 'expired').map((i) => ({ name: i.name, stock: i.stock })),
    nearExpiry: r.items.filter((i) => i.expiryStatus === 'near_expiry').map((i) => ({ name: i.name, daysToExpiry: i.daysToExpiry })) };
}

/** Derived operational issues, each with the evidence that triggered it. */
function operationalIssues(s, now, cfg) {
  const issues = [];
  const add = (severity, area, text, evidence) => issues.push({ severity, area, text, evidence });
  const w = wardOccupancy(s).wards;
  for (const x of w) {
    if (x.availableBeds === 0 && x.totalBeds > 0) add('high', 'Beds', `${x.ward} has no available beds.`, { ward: x.ward, occupiedBeds: x.occupiedBeds, totalBeds: x.totalBeds });
    else if ((x.ward === 'ICU' || x.ward === 'Emergency') && x.occupancyPercent >= 85) add('high', 'Beds', `${x.ward} occupancy is ${x.occupancyPercent}%.`, { ward: x.ward, occupancyPercent: x.occupancyPercent });
    else if (x.occupancyPercent >= 90) add('medium', 'Beds', `${x.ward} occupancy is ${x.occupancyPercent}%.`, { ward: x.ward, occupancyPercent: x.occupancyPercent });
  }
  const b = bedSummary(s);
  if (b.cleaningBeds >= 3 && b.cleaningBeds / Math.max(1, b.totalBeds) >= 0.1) add('medium', 'Beds', `${b.cleaningBeds} beds are waiting for cleaning (${pct(b.cleaningBeds, b.totalBeds)}% of all beds).`, { cleaningBeds: b.cleaningBeds, totalBeds: b.totalBeds });
  const d = doctorAvailability(s);
  if (d.totalDoctors && d.availableDoctors / d.totalDoctors < 0.5) add('medium', 'Doctors', `Only ${d.availableDoctors} of ${d.totalDoctors} doctors are available.`, { availableDoctors: d.availableDoctors, totalDoctors: d.totalDoctors });
  if (s.docs.some((x) => /emergency/i.test(x.spec)) && !s.docs.some((x) => /emergency/i.test(x.spec) && x.status === 'Available')) add('high', 'Doctors', 'No Emergency Medicine doctor is currently marked available.', {});
  const a = ambulanceStatus(s);
  if (a.totalAmbulances && a.available === 0) add('high', 'Ambulances', 'No ambulance is currently available.', { totalAmbulances: a.totalAmbulances });
  const m = medicineRisk(s, now, cfg);
  if (m.counts.critical + m.counts.high > 0) add('high', 'Medicines', `${m.counts.critical} medicine(s) at critical risk and ${m.counts.high} at high risk.`, { critical: m.counts.critical, high: m.counts.high });
  if (m.counts.expired > 0) add('high', 'Medicines', `${m.counts.expired} medicine(s) are past their expiry date and should be removed from use.`, { expired: m.counts.expired });
  if (m.counts.nearExpiry > 0) add('low', 'Medicines', `${m.counts.nearExpiry} medicine(s) expire within ${cfg.forecast.nearExpiryDays} days.`, { nearExpiry: m.counts.nearExpiry });
  const al = analyzeAlerts(s, now, cfg);
  if (al.totals.new > 0) add(al.totals.highPriorityGroups ? 'medium' : 'low', 'Alerts', `${al.totals.new} new alert(s) are waiting for acknowledgement.`, { newAlerts: al.totals.new });
  for (const f of freshness(s, ['beds', 'docs', 'meds', 'amb'], now, cfg)) {
    if (f.stale) add('medium', 'Data', f.ageMinutes == null ? `${f.module} data has no recorded update time and cannot be verified.` : `${f.module} data was last updated ${f.ageMinutes} minutes ago and may be out of date.`, { module: f.module, ageMinutes: f.ageMinutes });
  }
  const order = { high: 0, medium: 1, low: 2 };
  return issues.sort((x, y) => order[x.severity] - order[y.severity]);
}

function dailySummary(s, now, cfg) {
  const m = medicineRisk(s, now, cfg), al = analyzeAlerts(s, now, cfg);
  return {
    beds: bedSummary(s), highestOccupancyWard: wardOccupancy(s).highestOccupancyWard,
    doctors: { total: s.docs.length, available: s.docs.filter((x) => x.status === 'Available').length },
    ambulances: (({ totalAmbulances, available, onDuty, inMaintenance }) => ({ totalAmbulances, available, onDuty, inMaintenance }))(ambulanceStatus(s)),
    medicines: m.counts, alerts: al.totals, topIssues: operationalIssues(s, now, cfg).slice(0, 6),
  };
}

const TOOLS = {
  get_bed_summary: { label: 'Bed summary', modules: ['beds'], desc: 'Total, occupied, available, cleaning and maintenance beds and overall occupancy percentage.', run: (s) => bedSummary(s) },
  get_ward_occupancy: { label: 'Ward occupancy', modules: ['beds'], desc: 'Per-ward bed counts and occupancy percentage; identifies the ward with the highest occupancy.', run: (s) => wardOccupancy(s) },
  get_doctor_availability: { label: 'Doctor availability', modules: ['docs'], desc: 'How many doctors are available and which specialties are currently unavailable (on leave / in surgery).', run: (s) => doctorAvailability(s) },
  get_ambulance_status: { label: 'Ambulance status', modules: ['amb'], desc: 'Ambulances available, on duty and in maintenance.', run: (s) => ambulanceStatus(s) },
  get_pending_alerts: { label: 'Pending alerts', modules: ['meds', 'beds'], desc: 'Unresolved notifications and alerts.', run: (s, now) => pendingAlerts(s, now) },
  get_alert_analysis: { label: 'Alert analysis', modules: ['meds', 'beds'], desc: 'Grouped, prioritised alerts with reasons and suggested next steps.', run: (s, now, cfg) => analyzeAlerts(s, now, cfg) },
  get_low_stock_medicines: { label: 'Low-stock medicines', modules: ['meds'], desc: 'Medicines at or below minimum stock, plus expired and near-expiry medicines.', run: lowStock },
  get_medicine_risk: { label: 'Medicine stock risk', modules: ['meds'], desc: 'Medicine stock risk with average daily consumption, estimated days remaining (when history allows), risk level and suggested reorder quantity.', run: (s, now, cfg) => medicineRisk(s, now, cfg) },
  get_operational_issues: { label: 'Operational issues', modules: ['beds', 'docs', 'meds', 'amb'], desc: 'The most important operational issues right now, with evidence.', run: (s, now, cfg) => ({ issues: operationalIssues(s, now, cfg) }) },
  get_daily_summary: { label: 'Daily operations summary', modules: ['beds', 'docs', 'meds', 'amb'], desc: 'Overall summary of hospital operations: beds, doctors, ambulances, medicines, alerts and top issues.', run: dailySummary },
};
const TOOL_NAMES = Object.keys(TOOLS);

function runTool(name, snapshot, now, cfg) {
  const t = TOOLS[name];
  if (!t) throw new Error('unknown tool');
  return { tool: name, label: t.label, data: t.run(snapshot, now, cfg), freshness: freshness(snapshot, t.modules, now, cfg), dataMode: snapshot.mode };
}
module.exports = { TOOLS, TOOL_NAMES, runTool, freshness, bedSummary, wardOccupancy, doctorAvailability, ambulanceStatus, operationalIssues, dailySummary };
