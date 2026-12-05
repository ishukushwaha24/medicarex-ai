'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeSnapshot } = require('../src/sanitize');
const { medicineRisk } = require('../src/forecast');
const { rawSnapshot, NOW, cfg } = require('./fixtures');

const risk = () => medicineRisk(sanitizeSnapshot(rawSnapshot(), 'surya', NOW), NOW, cfg);
const by = (name) => risk().items.find((i) => i.name.startsWith(name));

test('trend estimate is computed from recorded dispensing and is reproducible by hand', () => {
  const i = by('Insulin'); // 5 units/day for 10 days, first record ~9.96 days ago -> span ~9.96d, total 50
  assert.equal(i.basis, 'trend-estimate');
  assert.equal(i.dispenseRecords, 10);
  assert.ok(Math.abs(i.avgDailyConsumption - 5) < 0.2, String(i.avgDailyConsumption));
  assert.ok(Math.abs(i.daysRemaining - 20 / (50 / ((NOW - (NOW - 10 * 864e5 + 3600e3)) / 864e5))) < 0.2);
  assert.equal(i.riskLevel, 'high');
  assert.ok(i.suggestedReorderQty > 0);
  assert.match(i.explanation, /estimated to last/);
});

test('zero stock is critical and still explained', () => {
  const m = by('Salbutamol');
  assert.equal(m.riskLevel, 'critical');
  assert.equal(m.daysRemaining, 0);
});

test('without enough history NO prediction is fabricated: threshold rules only, labelled as such', () => {
  for (const n of ['Ondansetron', 'ORS']) {
    const m = by(n);
    assert.equal(m.basis, 'threshold-rule');
    assert.equal(m.daysRemaining, null);
    assert.equal(m.avgDailyConsumption, null);
    assert.match(m.basisLabel, /Rule-based risk indicator \(not a prediction\)/);
    assert.match(m.explanation, /Not enough dispensing history/);
  }
});

test('healthy stock is low risk with no reorder; counts add up', () => {
  assert.equal(by('Paracetamol').riskLevel, 'low');
  assert.equal(by('Paracetamol').suggestedReorderQty, 0);
  const r = risk();
  assert.equal(r.counts.critical + r.counts.high + r.counts.medium + r.counts.low, r.items.length);
  assert.equal(r.counts.expired, 1);
  assert.equal(r.counts.nearExpiry, 1);
  assert.equal(r.counts.trendBased + r.counts.ruleBased, r.items.length);
});

test('results are ordered most risky first', () => {
  const l = risk().items.map((i) => i.riskLevel);
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  for (let i = 1; i < l.length; i++) assert.ok(order[l[i - 1]] <= order[l[i]]);
});
