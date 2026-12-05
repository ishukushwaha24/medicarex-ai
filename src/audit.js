'use strict';
const fs = require('fs');
const path = require('path');

/** Append-only record of AI-generated output. Contains no patient data (inputs are PII-free by construction). */
function createAudit(file) {
  const recent = [];
  return {
    record(entry) {
      const rec = { ts: new Date().toISOString(), ...entry };
      recent.push(rec); if (recent.length > 500) recent.shift();
      if (file) {
        try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(rec) + '\n'); } catch { /* auditing must never break a request */ }
      }
      return rec;
    },
    list(hospitalId, limit = 50) { return recent.filter((r) => r.hospitalId === hospitalId).slice(-limit).reverse(); },
  };
}
module.exports = { createAudit };
