'use strict';
const PDFDocument = require('pdfkit');
const { DAY } = require('./util');
const tools = require('./tools');
const { medicineRisk } = require('./forecast');
const { analyzeAlerts } = require('./alerts');
const { narrative, DISCLAIMER } = require('./ai/copilot');

const RESOURCE_ACTION = /stock|bed|ambulance|alert|admitted|discharged|cleaned|restock/i;

async function buildReport({ snapshot, provider, cfg, now = Date.now() }) {
  const s = snapshot;
  const beds = tools.bedSummary(s), wards = tools.wardOccupancy(s), docs = tools.doctorAvailability(s), amb = tools.ambulanceStatus(s);
  const meds = medicineRisk(s, now, cfg), alerts = analyzeAlerts(s, now, cfg), issues = tools.operationalIssues(s, now, cfg);
  const fresh = tools.freshness(s, ['beds', 'docs', 'meds', 'amb'], now, cfg);
  const changes = s.log.filter((l) => RESOURCE_ACTION.test(l.action) && now - l.ts <= DAY).slice(0, 12)
    .map((l) => ({ time: new Date(l.ts).toISOString(), action: l.action, record: l.entity }));
  const narr = await narrative({ snapshot: s, provider, cfg, now });

  const observations = [
    `Bed occupancy is ${beds.occupancyPercent}% (${beds.occupiedBeds} of ${beds.totalBeds}).`,
    wards.highestOccupancyWard ? `${wards.highestOccupancyWard.ward} has the highest ward occupancy at ${wards.highestOccupancyWard.occupancyPercent}%.` : 'No ward data available.',
    `${docs.availableDoctors} of ${docs.totalDoctors} doctors are marked available.`,
    `${amb.available} of ${amb.totalAmbulances} ambulances are available.`,
    `${meds.counts.trendBased} medicines were assessed from dispensing history; ${meds.counts.ruleBased} only by minimum-stock rules.`,
  ];
  const actions = [];
  meds.items.filter((i) => i.riskLevel === 'critical' || i.riskLevel === 'high').slice(0, 6).forEach((i) => actions.push(`Review the ${i.name} stock record and consider replenishment (suggested reorder quantity: ${i.suggestedReorderQty}).`));
  meds.items.filter((i) => i.expiryStatus === 'expired').forEach((i) => actions.push(`Remove expired stock of ${i.name} from use after verification.`));
  if (beds.cleaningBeds > 0) actions.push(`Check ${beds.cleaningBeds} beds marked Cleaning and release those that are ready.`);
  if (alerts.totals.new > 0) actions.push(`Review and acknowledge ${alerts.totals.new} new alert(s).`);
  if (!actions.length) actions.push('No immediate actions suggested by the current rules.');

  return {
    title: 'Daily Operations Report',
    hospital: { id: s.hospitalId, name: s.hospitalName || s.hospitalId },
    reportDate: new Date(now).toISOString().slice(0, 10),
    generatedAt: new Date(now).toISOString(),
    dataMode: s.mode,
    dataModeLabel: s.mode === 'demo' ? 'DEMO DATA - simulated, not real hospital information' : 'Verified operational data',
    executiveSummary: narr.summary,
    keyObservations: observations,
    metrics: { beds, wards: wards.wards, doctors: { total: docs.totalDoctors, available: docs.availableDoctors, unavailable: docs.unavailable.map((d) => `${d.specialty} (${d.status})`) }, ambulances: { total: amb.totalAmbulances, available: amb.available, onDuty: amb.onDuty, inMaintenance: amb.inMaintenance }, alerts: alerts.totals },
    medicineShortages: meds.items.filter((i) => i.riskLevel !== 'low').map((i) => ({ name: i.name, stock: i.stock, minimum: i.minimum, risk: i.riskLevel, daysRemaining: i.daysRemaining, basis: i.basisLabel, suggestedReorderQty: i.suggestedReorderQty })),
    importantIssues: issues.map((i) => `${i.severity.toUpperCase()} (${i.area}): ${i.text}`),
    suggestedActions: actions,
    resourceChanges24h: changes,
    freshness: fresh,
    ai: narr.ai,
    disclaimer: DISCLAIMER,
  };
}

const latin = (t) => String(t == null ? '' : t).replace(/[^\x20-\x7E -ÿ–—•]/g, '?');

function renderPdf(r) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 46, info: { Title: `${r.title} - ${latin(r.hospital.name)}`, Author: 'MediCareX AI', Subject: 'Operational report' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const G = '#1E8A4D', INK = '#0E2A1B', MUTED = '#4A6B58', W = doc.page.width - 92;
    const h2 = (t) => { doc.moveDown(0.8).font('Helvetica-Bold').fontSize(12.5).fillColor(G).text(latin(t)); doc.moveDown(0.2).fillColor(INK); };
    const p = (t, o = {}) => doc.font('Helvetica').fontSize(10).fillColor(o.color || INK).text(latin(t), o);
    const bullets = (a) => a.forEach((t) => doc.font('Helvetica').fontSize(10).fillColor(INK).text('•  ' + latin(t), { indent: 4, paragraphGap: 2 }));
    const row = (cols, widths, bold) => {
      const y = doc.y; let x = 46; const hs = [];
      cols.forEach((c, i) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(INK); hs.push(doc.heightOfString(latin(c), { width: widths[i] - 6 })); });
      const hgt = Math.max(...hs) + 4;
      if (y + hgt > doc.page.height - 60) { doc.addPage(); }
      const yy = doc.y; x = 46;
      if (bold) doc.rect(46, yy - 1, W, hgt).fill('#D3EBDB').fillColor(INK);
      cols.forEach((c, i) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(INK).text(latin(c), x + 2, yy + 1, { width: widths[i] - 6 }); x += widths[i]; });
      doc.y = yy + hgt; doc.x = 46;
    };

    doc.rect(0, 0, doc.page.width, 70).fill(G);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text('MediCareX AI', 46, 20);
    doc.font('Helvetica').fontSize(11).text(latin(`${r.title}  |  ${r.hospital.name}`), 46, 46);
    doc.fillColor(INK).y = 86; doc.x = 46;
    p(`Reporting date: ${r.reportDate}    Generated: ${r.generatedAt}`, { color: MUTED });
    doc.moveDown(0.4);
    const by = doc.y;
    doc.rect(46, by, W, 22).fill(r.dataMode === 'demo' ? '#FFF4D6' : '#E3F3F1');
    doc.fillColor('#7A4A00').font('Helvetica-Bold').fontSize(9.5).text(latin(r.dataModeLabel), 54, by + 6, { width: W - 16 });
    doc.y = by + 30; doc.x = 46; doc.fillColor(INK);

    h2('Executive summary'); p(r.executiveSummary);
    p(r.ai && r.ai.used ? `Summary wording generated by ${r.ai.provider} (${r.ai.model}); every figure was validated against backend data.` : 'Summary generated by deterministic backend rules (no generative AI was used for this report).', { color: MUTED });
    h2('Key metrics');
    const b = r.metrics.beds;
    row(['Total beds', 'Occupied', 'Available', 'Cleaning', 'Maintenance', 'Occupancy'], [80, 80, 80, 80, 90, W - 410], true);
    row([b.totalBeds, b.occupiedBeds, b.availableBeds, b.cleaningBeds, b.maintenanceBeds, b.occupancyPercent + '%'], [80, 80, 80, 80, 90, W - 410]);
    doc.moveDown(0.4);
    row(['Ward', 'Total', 'Occupied', 'Available', 'Occupancy'], [140, 70, 80, 80, W - 370], true);
    r.metrics.wards.forEach((w) => row([w.ward, w.totalBeds, w.occupiedBeds, w.availableBeds, w.occupancyPercent + '%'], [140, 70, 80, 80, W - 370]));
    doc.moveDown(0.4);
    p(`Doctors available: ${r.metrics.doctors.available} of ${r.metrics.doctors.total}${r.metrics.doctors.unavailable.length ? '. Unavailable: ' + r.metrics.doctors.unavailable.join(', ') : ''}.`);
    p(`Ambulances: ${r.metrics.ambulances.available} available, ${r.metrics.ambulances.onDuty} on duty, ${r.metrics.ambulances.inMaintenance} in maintenance (total ${r.metrics.ambulances.total}).`);
    p(`Pending notifications: ${r.metrics.alerts.open} unresolved (${r.metrics.alerts.new} new) in ${r.metrics.alerts.groups} groups.`);
    h2('Key observations'); bullets(r.keyObservations);
    h2('Important issues'); bullets(r.importantIssues.length ? r.importantIssues : ['No operational issues were detected by the current rules.']);
    h2('Medicine shortage alerts');
    if (r.medicineShortages.length) {
      row(['Medicine', 'Stock', 'Min', 'Risk', 'Days left', 'Reorder', 'Basis'], [130, 40, 36, 50, 54, 50, W - 360], true);
      r.medicineShortages.forEach((m) => row([m.name, m.stock, m.minimum, m.risk, m.daysRemaining == null ? 'n/a' : m.daysRemaining, m.suggestedReorderQty, m.basis.startsWith('Trend') ? 'Trend est.' : 'Rule-based'], [130, 40, 36, 50, 54, 50, W - 360]));
    } else p('No medicines are currently at elevated risk.');
    h2('Suggested operational actions (for staff review)'); bullets(r.suggestedActions);
    h2('Important resource changes (last 24 hours)');
    if (r.resourceChanges24h.length) r.resourceChanges24h.forEach((c) => p(`${c.time.slice(0, 16).replace('T', ' ')} UTC - ${c.action}: ${c.record}`)); else p('No resource changes recorded in the activity log in the last 24 hours.');
    h2('Data freshness');
    r.freshness.forEach((f) => p(`${f.module}: ${f.updatedAt ? f.updatedAt.slice(0, 16).replace('T', ' ') + ' UTC (' + f.ageMinutes + ' min ago)' : 'no update time recorded'}${f.stale ? '  - STALE, verify before relying on it' : ''}`));
    doc.moveDown(0.8).font('Helvetica-Oblique').fontSize(8.5).fillColor(MUTED).text(latin(r.disclaimer), { width: W });
    doc.end();
  });
}
module.exports = { buildReport, renderPdf };
