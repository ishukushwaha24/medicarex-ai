'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeSnapshot } = require('../src/sanitize');
const { rawSnapshot, NOW } = require('./fixtures');

test('sanitiser removes every patient/personal field and scrubs identifiers in free text', () => {
  const s = sanitizeSnapshot(rawSnapshot(), 'surya', NOW);
  const json = JSON.stringify(s);
  for (const bad of ['Aarav', 'Nair', '9876543210', 'Dengue', 'SUR-P010', 'SUR-P003', 'patients', 'Dr. Vivaan', 'Kabir Das', 'DEMO-SUR-001', 'Test User', 'pid']) {
    assert.ok(!json.includes(bad), `leaked: ${bad}`);
  }
  assert.equal(s.mode, 'demo');
  assert.equal(s.beds.length, 100);
  assert.match(s.notes.find((n) => n.id === 7).msg, /\[patient\].*\[number\]/);
  assert.equal(s.docs[0].spec, 'Emergency Medicine');
});

test('sanitiser drops invalid rows instead of trusting them', () => {
  const raw = rawSnapshot();
  raw.beds.push({ id: 'X', ward: 'ICU', status: 'Hacked' }, { id: 'Y', ward: 'Nowhere', status: 'Available' });
  raw.meds.push({ id: 'Z', name: 'Bad', qty: -4, min: 5, moves: [] });
  const s = sanitizeSnapshot(raw, 'surya', NOW);
  assert.equal(s.dropped.beds, 2);
  assert.equal(s.dropped.meds, 1);
});

test('sanitiser rejects a snapshot for another hospital', () => {
  assert.throws(() => sanitizeSnapshot(rawSnapshot(), 'aiims', NOW), (e) => e.status === 403);
  assert.throws(() => sanitizeSnapshot(null, 'surya', NOW), (e) => e.status === 400);
});
