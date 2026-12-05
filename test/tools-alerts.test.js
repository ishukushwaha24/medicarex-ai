'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeSnapshot } = require('../src/sanitize');
const tools = require('../src/tools');
const { analyzeAlerts } = require('../src/alerts');
const { rawSnapshot, NOW, cfg } = require('./fixtures');

const snap = () => sanitizeSnapshot(rawSnapshot(), 'surya', NOW);

test('bed and ward tools match counts computed directly from the data', () => {
  const s = snap();
  const b = tools.runTool('get_bed_summary', s, NOW, cfg).data;
  assert.equal(b.totalBeds, 100); assert.equal(b.occupiedBeds, 53); assert.equal(b.availableBeds, 35); assert.equal(b.cleaningBeds, 7); assert.equal(b.maintenanceBeds, 5);
  assert.equal(b.occupancyPercent, 53);
  const w = tools.runTool('get_ward_occupancy', s, NOW, cfg).data;
  assert.deepEqual(w.highestOccupancyWard, { ward: 'ICU', occupancyPercent: 90 });
});

test('doctor, ambulance tools never expose names or registration numbers', () => {
  const s = snap();
  const out = JSON.stringify([tools.runTool('get_doctor_availability', s, NOW, cfg), tools.runTool('get_ambulance_status', s, NOW, cfg)]);
  assert.ok(!/Dr\.|Kabir|DEMO-SUR/.test(out));
  assert.equal(tools.runTool('get_doctor_availability', s, NOW, cfg).data.unavailableDoctors, 2);
  assert.equal(tools.runTool('get_ambulance_status', s, NOW, cfg).data.available, 1);
});

test('unknown tool names cannot be executed', () => {
  assert.throws(() => tools.runTool('drop_database', snap(), NOW, cfg));
  assert.throws(() => tools.runTool('__proto__', snap(), NOW, cfg));
});

test('freshness flags stale modules instead of presenting them as current', () => {
  const raw = rawSnapshot(); raw.upd.beds = NOW - 5 * 3600e3; raw.upd.amb = null;
  const r = tools.runTool('get_bed_summary', sanitizeSnapshot(raw, 'surya', NOW), NOW, cfg);
  assert.equal(r.freshness[0].stale, true); assert.equal(r.freshness[0].ageMinutes, 300);
  const a = tools.runTool('get_ambulance_status', sanitizeSnapshot(raw, 'surya', NOW), NOW, cfg);
  assert.equal(a.freshness[0].stale, true); assert.equal(a.freshness[0].ageMinutes, null);
});

test('operational issues include the evidence-backed findings', () => {
  const t = tools.operationalIssues(snap(), NOW, cfg).map((i) => i.text).join(' | ');
  assert.match(t, /ICU has no available beds/);
  assert.match(t, /critical risk/);
  assert.match(t, /past their expiry/);
});

test('alerts are grouped, duplicates detected, priority explained, and every suggestion needs staff confirmation', () => {
  const a = analyzeAlerts(snap(), NOW, cfg);
  assert.equal(a.totals.open, 6);            // resolved alert excluded
  const sal = a.groups.find((g) => g.title === 'Stock: Salbutamol inhaler');
  assert.equal(sal.count, 2); assert.equal(sal.duplicates, 1); assert.equal(sal.priority, 'high');
  assert.match(sal.why, /0 units against a minimum of 20/);
  assert.ok(a.groups.every((g) => g.requiresStaffConfirmation === true));
  assert.equal(a.groups[0].priority, 'high');
  const sched = a.groups.find((g) => g.type === 'Schedule');
  assert.equal(sched.priority, 'medium'); assert.match(sched.why, /over 24 hours/);
});
