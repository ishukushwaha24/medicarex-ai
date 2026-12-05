'use strict';
const crypto = require('crypto');

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };

function loadConfig(env = process.env) {
  const secret = env.TOKEN_SECRET || crypto.randomBytes(32).toString('hex');
  return {
    port: num(env.PORT, 3000),
    isProd: env.NODE_ENV === 'production',
    tokenSecretIsEphemeral: !env.TOKEN_SECRET,
    tokenSecret: secret,
    // Demo default matches the code already shipped in the original MediCareX front-end.
    staffCode: String(env.STAFF_ACCESS_CODE || '482916'),
    sessionTtlMs: num(env.SESSION_TTL_HOURS, 8) * 3600e3,
    gemini: {
      apiKey: env.GEMINI_API_KEY || '',
      model: env.GEMINI_MODEL || 'gemini-2.5-flash',
      baseUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta',
      timeoutMs: num(env.AI_TIMEOUT_MS, 12000),
    },
    rate: { windowMs: 60e3, aiMax: num(env.AI_RATE_LIMIT_PER_MIN, 20), loginMax: num(env.LOGIN_RATE_LIMIT_PER_MIN, 10) },
    auditFile: env.AI_AUDIT_FILE === '' ? null : (env.AI_AUDIT_FILE || 'data/ai-audit.jsonl'),
    // Explainable forecast parameters (see src/forecast.js)
    forecast: { windowDays: 14, minDispenses: 3, minSpanDays: 3, coverDays: 14, nearExpiryDays: 60 },
    // A module is "stale" when its last update is older than this many minutes.
    stale: { beds: 120, amb: 120, docs: 720, meds: 1440 },
    // Smart Care Finder: stricter freshness (minutes) because patients act on it; older data is shown as "Unverified".
    care: { stale: { beds: 60, amb: 60, docs: 480 }, maxResults: 8, requestTtlMin: Number(env.CARE_REQUEST_TTL_MIN) > 0 ? Number(env.CARE_REQUEST_TTL_MIN) : 30, maxPendingPerPatient: 3, requestsFile: env.CARE_REQUESTS_FILE !== undefined ? env.CARE_REQUESTS_FILE : 'data/care-requests.json' },
  };
}
module.exports = { loadConfig };
