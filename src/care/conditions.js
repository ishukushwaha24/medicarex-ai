'use strict';
/**
 * Condition -> hospital-resource mapping. PREDEFINED and CONFIGURABLE.
 * ** DRAFT: not clinically reviewed. A qualified clinician must review these mappings before any real-world use. **
 * The AI never edits this table; it can only pick one of these keys.
 * Specialist/facility names must match the names used in the MediCareX hospital directory.
 */
const BED = { emergency: 'Emergency', icu: 'ICU', general: 'General Ward', maternity: 'Maternity' };
const BED_LABEL = { emergency: 'Emergency bed', icu: 'ICU bed', general: 'General bed', maternity: 'Maternity bed' };

const CONDITIONS = [
  { key: 'accident', label: 'Accident / Road Accident / Hit and Run', short: 'Accident', icon: '🚑', emergency: true,
    facilities: { required: ['Emergency'], preferred: ['Radiology', 'Blood Bank'] },
    specialists: { required: [['Emergency Medicine']], preferred: ['Orthopaedics', 'General Surgery', 'Anaesthesia'] },
    beds: { required: ['emergency'], preferred: ['icu'] }, ambulance: true,
    note: 'A dedicated trauma-centre flag is not available in the directory. Emergency, Orthopaedics, General Surgery, Radiology and Blood Bank are used as indicators.' },
  { key: 'head_injury', label: 'Head Injury / Brain Emergency', short: 'Head / Brain', icon: '🧠', emergency: true,
    facilities: { required: ['Emergency', 'ICU'], preferred: ['Radiology'] },
    specialists: { required: [['Emergency Medicine']], preferred: ['Neurology', 'Neurosurgery', 'Anaesthesia', 'General Surgery'] },
    beds: { required: ['emergency', 'icu'], preferred: [] }, ambulance: true,
    note: 'Neurology / Neurosurgery are not listed in the demo directory, so they can only be shown as "Not listed", never as available.' },
  { key: 'heart', label: 'Heart Emergency', short: 'Heart', icon: '❤️', emergency: true,
    facilities: { required: ['Emergency', 'ICU'], preferred: ['Laboratory'] },
    specialists: { required: [['Cardiology'], ['Emergency Medicine']], preferred: ['Anaesthesia'] },
    beds: { required: ['emergency', 'icu'], preferred: [] }, ambulance: true, note: '' },
  { key: 'stroke', label: 'Stroke Symptoms', short: 'Stroke', icon: '⚡', emergency: true,
    facilities: { required: ['Emergency', 'ICU'], preferred: ['Radiology'] },
    specialists: { required: [['Emergency Medicine']], preferred: ['Neurology', 'Neurosurgery'] },
    beds: { required: ['emergency'], preferred: ['icu'] }, ambulance: true,
    note: 'Neurology is not listed in the demo directory, so it is shown as "Not listed".' },
  { key: 'fracture', label: 'Fracture / Orthopaedic Emergency', short: 'Fracture', icon: '🦴', emergency: false,
    facilities: { required: ['Emergency'], preferred: ['Radiology'] },
    specialists: { required: [['Orthopaedics']], preferred: ['Emergency Medicine', 'Anaesthesia'] },
    beds: { required: ['emergency'], preferred: ['general'] }, ambulance: false, note: '' },
  { key: 'burns', label: 'Burns and Severe Injuries', short: 'Burns', icon: '🔥', emergency: true,
    facilities: { required: ['Emergency'], preferred: ['ICU', 'Blood Bank'] },
    specialists: { required: [['Emergency Medicine'], ['General Surgery']], preferred: ['Anaesthesia'] },
    beds: { required: ['emergency'], preferred: ['icu'] }, ambulance: true,
    note: 'A dedicated burns unit is not listed in the directory.' },
  { key: 'pregnancy', label: 'Pregnancy-Related Emergency', short: 'Pregnancy', icon: '🤰', emergency: true,
    facilities: { required: ['Maternity'], preferred: ['Emergency', 'Blood Bank'] },
    specialists: { required: [['Obstetrics and Gynaecology']], preferred: ['Anaesthesia', 'Paediatrics'] },
    beds: { required: ['maternity'], preferred: ['emergency'] }, ambulance: true, note: '' },
  { key: 'general', label: 'General Medical Consultation', short: 'Consultation', icon: '🩺', emergency: false,
    facilities: { required: ['OPD'], preferred: ['Laboratory', 'Pharmacy'] },
    specialists: { required: [['General Medicine']], preferred: [] },
    beds: { required: [], preferred: ['general'] }, ambulance: false, note: '' },
  { key: 'surgery', label: 'Surgery / Specialist Consultation', short: 'Surgery', icon: '🔬', emergency: false,
    facilities: { required: ['OPD'], preferred: ['Laboratory', 'Radiology'] },
    specialists: { required: [['General Surgery']], preferred: ['Anaesthesia'] },
    beds: { required: [], preferred: ['general'] }, ambulance: false, note: 'Other surgical specialties are not listed in the demo directory.' },
  { key: 'other', label: 'Other Medical Conditions', short: 'Other', icon: '➕', emergency: false,
    facilities: { required: ['OPD'], preferred: ['Emergency'] },
    specialists: { required: [['General Medicine']], preferred: [] },
    beds: { required: [], preferred: ['general'] }, ambulance: false, note: '' },
];
const BY_KEY = Object.fromEntries(CONDITIONS.map((c) => [c.key, c]));
const KEYS = CONDITIONS.map((c) => c.key);

/** Deterministic text classifier (also the fallback when the AI is unavailable). English + Hinglish. */
const PATTERNS = [
  ['head_injury', /head injur|brain|skull|sir me chot|sar me chot|sir par chot|concussion|unconscious|behosh/i],
  ['stroke', /stroke|lakwa|paralys|face droop|slurred|bol nahi|haath kamzor/i],
  ['heart', /heart|chest pain|seene|dil ka daura|cardiac|palpitation|dhadkan/i],
  ['pregnancy', /pregnan|garbh|labou?r|delivery|prasav|bleeding in pregnancy|baby is coming/i],
  ['burns', /burn|jal gaya|jala |scald|aag se/i],
  ['fracture', /fractur|broken bone|haddi|toot|bone|sprain/i],
  ['accident', /accident|hit and run|road|crash|collision|takkar|gir gaya|fell from|chot lagi|injur/i],
  ['surgery', /surgery|operation|surgeon|specialist/i],
  ['general', /fever|bukhar|cold|cough|checkup|check-up|consult|opd|general/i],
];
const EMERGENCY_TEXT = /unconscious|behosh|not breathing|saans nahi|severe bleeding|bahut khoon|heavy bleeding|chest pain|seene me dard|stroke|lakwa|seizure|mirgi|accident|hit and run|poison|zeher|burn|jal gaya|collapsed|cardiac|heart attack/i;

function classify(text) {
  const t = String(text || '');
  for (const [k, re] of PATTERNS) if (re.test(t)) return k;
  return 'other';
}
const looksEmergency = (text) => EMERGENCY_TEXT.test(String(text || ''));

function publicCondition(c) {
  return { key: c.key, label: c.label, short: c.short, icon: c.icon, emergency: c.emergency,
    bedOptions: [...new Set([...c.beds.required, ...c.beds.preferred])].map((b) => ({ type: b, label: BED_LABEL[b] })),
    requires: { facilities: c.facilities.required, specialists: c.specialists.required.map((g) => g.join(' / ')), beds: c.beds.required.map((b) => BED_LABEL[b]) },
    preferred: { facilities: c.facilities.preferred, specialists: c.specialists.preferred, beds: c.beds.preferred.map((b) => BED_LABEL[b]) },
    note: c.note };
}
module.exports = { CONDITIONS, BY_KEY, KEYS, BED, BED_LABEL, classify, looksEmergency, publicCondition };
