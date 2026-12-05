'use strict';
const DAY = 864e5;

const PATIENT_ID = /\b[A-Za-z]{2,4}-P\d{2,}\b/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+?91[\s-]?)?\b[6-9]\d{9}\b|\b\d{3,5}[\s-]\d{3,4}[\s-]\d{3,4}\b/g;

/** Remove anything that looks like a patient id, e-mail or phone number. */
function scrub(text, max = 200) {
  return String(text == null ? '' : text)
    .replace(PATIENT_ID, '[patient]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[number]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
const hasPII = (text) => {
  const s = String(text);
  return [PATIENT_ID, EMAIL, PHONE].some((re) => { re.lastIndex = 0; const hit = re.test(s); re.lastIndex = 0; return hit; });
};
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const round1 = (n) => Math.round(n * 10) / 10;
const ageMinutes = (ts, now) => (ts == null ? null : Math.max(0, Math.round((now - ts) / 60000)));

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
module.exports = { DAY, scrub, hasPII, pct, round1, ageMinutes, HttpError };
