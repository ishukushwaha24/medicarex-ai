'use strict';
const { loadConfig } = require('../src/config');
const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 5, 6, 0, 0);
const cfg = loadConfig({ TOKEN_SECRET: 'test-secret', STAFF_ACCESS_CODE: '123456', AI_AUDIT_FILE: '', GEMINI_API_KEY: '' });

function disp(qtyPerDay, days, now = NOW) {
  const out = [];
  for (let d = days; d >= 1; d--) out.push({ ts: now - d * DAY + 3600e3, kind: 'Dispense', qty: qtyPerDay, note: 'Ward issue for patient SUR-P003 Aarav Nair' });
  return out;
}
/** Raw browser-shaped snapshot, deliberately full of patient data that must never survive sanitising. */
function rawSnapshot(over = {}) {
  const beds = [];
  const add = (ward, n, occ, cln, mnt) => { for (let i = 0; i < n; i++) beds.push({ id: ward[0] + '-' + i, ward, status: i < occ ? 'Occupied' : i < occ + cln ? 'Cleaning' : i < occ + cln + mnt ? 'Maintenance' : 'Available', pid: i < occ ? 'SUR-P0' + (10 + i) : null }); };
  add('Emergency', 10, 5, 1, 0); add('ICU', 10, 9, 0, 1); add('General Ward', 70, 35, 6, 4); add('Maternity', 10, 4, 0, 0);
  return {
    hospitalId: 'surya', hospitalName: 'Surya Hospital',
    upd: { beds: NOW - 10 * 60e3, docs: NOW - 60 * 60e3, meds: NOW - 30 * 60e3, amb: NOW - 5 * 60e3 },
    patients: [{ id: 'SUR-P010', name: 'Aarav Nair', mob: '9876543210', dis: 'Dengue fever', rx: [{ name: 'Paracetamol' }] }],
    beds,
    docs: [
      { id: 'D1', name: 'Dr. Vivaan Verma', spec: 'Emergency Medicine', dept: 'Emergency', status: 'Available' },
      { id: 'D2', name: 'Dr. Tara Bhat', spec: 'Cardiology', dept: 'Cardiology', status: 'In surgery' },
      { id: 'D3', name: 'Dr. Ishita Iyer', spec: 'Orthopaedics', dept: 'Orthopaedics', status: 'On leave' },
      { id: 'D4', name: 'Dr. Saanvi Rao', spec: 'Paediatrics', dept: 'Paediatrics', status: 'Available' },
    ],
    meds: [
      { id: 'M1', name: 'Paracetamol 500 mg tablets', qty: 400, min: 150, exp: NOW + 400 * DAY, moves: disp(10, 10) },       // 40 days left -> low
      { id: 'M2', name: 'Insulin regular vial', qty: 20, min: 15, exp: NOW + 300 * DAY, moves: disp(5, 10) },             // 4 days -> high
      { id: 'M3', name: 'Salbutamol inhaler', qty: 0, min: 20, exp: NOW + 300 * DAY, moves: disp(2, 8) },                  // zero -> critical
      { id: 'M4', name: 'Ondansetron 4 mg tablets', qty: 94, min: 60, exp: NOW - 5 * DAY, moves: [{ ts: NOW - DAY, kind: 'Receipt', qty: 94, note: 'x' }] }, // no history, expired
      { id: 'M5', name: 'ORS sachets', qty: 242, min: 80, exp: NOW + 20 * DAY, moves: [] },                                // no history, near expiry
    ],
    amb: [
      { id: 'AMB-01', reg: 'DEMO-SUR-001', type: 'Advanced Life Support', driver: 'Kabir Das', status: 'Available', upd: NOW - 60e3 },
      { id: 'AMB-02', reg: 'DEMO-SUR-002', type: 'Basic Life Support', driver: 'Meera Rao', status: 'On Duty', upd: NOW - 60e3 },
      { id: 'AMB-03', reg: 'DEMO-SUR-003', type: 'Patient Transport', driver: 'Rohan Iyer', status: 'Maintenance', upd: NOW - 60e3 },
    ],
    notes: [
      { id: 1, ts: NOW - 5 * 3600e3, type: 'Stock', msg: 'Salbutamol inhaler: zero stock.', st: 'New' },
      { id: 2, ts: NOW - 4 * 3600e3, type: 'Stock', msg: 'Salbutamol inhaler: zero stock.', st: 'New' },
      { id: 3, ts: NOW - 3 * 3600e3, type: 'Stock', msg: 'Ondansetron 4 mg tablets: expired.', st: 'New' },
      { id: 4, ts: NOW - 2 * 3600e3, type: 'Beds', msg: 'Several beds are waiting for cleaning.', st: 'New' },
      { id: 5, ts: NOW - 30 * 3600e3, type: 'Schedule', msg: 'Doctor schedules were updated for the coming week.', st: 'New' },
      { id: 6, ts: NOW - 40 * 3600e3, type: 'Stock', msg: 'ORS sachets: near expiry.', st: 'Resolved' },
      { id: 7, ts: NOW - 1 * 3600e3, type: 'Beds', msg: 'SUR-P010 admitted to I-02 (AI Agent). Call 9876543210', st: 'New' },
    ],
    log: [
      { ts: NOW - 3600e3, actor: 'Test User (Staff)', action: 'Stock receipt', entity: 'Insulin regular vial (30)' },
      { ts: NOW - 7200e3, actor: 'Test User (Staff)', action: 'AI Agent: admitted patient', entity: 'SUR-P010 to I-02' },
      { ts: NOW - 5 * DAY, actor: 'System', action: 'Demo data loaded', entity: 'Surya Hospital' },
    ],
    ...over,
  };
}
module.exports = { NOW, DAY, cfg, rawSnapshot, disp };
