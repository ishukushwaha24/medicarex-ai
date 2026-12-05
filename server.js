'use strict';
try { require('fs').readFileSync('.env', 'utf8').split('\n').forEach((l) => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }); } catch { /* no .env file */ }
const { loadConfig } = require('./src/config');
const { createApp } = require('./src/app');

const cfg = loadConfig();
if (cfg.isProd && cfg.tokenSecretIsEphemeral) console.warn('WARNING: TOKEN_SECRET is not set; sessions will not survive a restart.');
if (cfg.isProd && cfg.staffCode === '482916') console.warn('WARNING: STAFF_ACCESS_CODE is the public demo default. Change it before real use.');
const app = createApp({ cfg });
app.listen(cfg.port, () => console.log(`MediCareX AI listening on :${cfg.port} | Gemini: ${cfg.gemini.apiKey ? 'configured (' + cfg.gemini.model + ')' : 'not configured (rule-based fallback)'}`));
