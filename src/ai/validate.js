'use strict';
/** Validation of model output before anything is shown to a user. */
const { hasPII } = require('../util');

const NUM = /\d+(?:[.,]\d+)*/g;
function numbersIn(text) {
  const out = [];
  for (const raw of String(text).replace(/^\s*\d+[.)]\s+/gm, ' ').match(NUM) || []) {
    const n = Number(raw.replace(/,(?=\d{3}\b)/g, ''));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}
function collect(obj, set) {
  if (obj == null) return;
  if (typeof obj === 'number') { set.add(obj); set.add(Math.round(obj)); return; }
  if (typeof obj === 'string') { numbersIn(obj).forEach((n) => set.add(n)); return; }
  if (Array.isArray(obj)) { obj.forEach((x) => collect(x, set)); return; }
  if (typeof obj === 'object') Object.values(obj).forEach((x) => collect(x, set));
}
const CLINICAL = /\b(diagnos(?:e|is|ed)|prescrib(?:e|ed|ing)|treatment plan|recommend(?:ed)? treatment|you should (?:take|administer)|administer (?:the )?(?:drug|medicine))\b/i;

function groundedNumbers(texts, allowedSources) {
  const allowed = new Set([0]);
  allowedSources.forEach((s) => collect(s, allowed));
  const bad = [];
  for (const t of texts) for (const n of numbersIn(t)) if (!allowed.has(n)) bad.push(n);
  return [...new Set(bad)];
}

/** Returns {ok, reasons[]}. `expect` = { toolNames[], toolResults[], extra[] } */
function validateAnswer(out, expect) {
  const reasons = [];
  if (!out || typeof out !== 'object') return { ok: false, reasons: ['not an object'] };
  if (typeof out.answer !== 'string' || out.answer.trim().length < 1 || out.answer.length > 1800) reasons.push('answer missing or too long');
  if (!Array.isArray(out.highlights) || out.highlights.length > 8 || out.highlights.some((h) => typeof h !== 'string' || h.length > 300)) reasons.push('highlights invalid');
  if (!Array.isArray(out.references) || out.references.some((r) => !expect.toolNames.includes(r))) reasons.push('references invalid');
  if (reasons.length) return { ok: false, reasons };
  const texts = [out.answer, ...out.highlights];
  const bad = groundedNumbers(texts, [expect.toolResults, expect.extra || []]);
  if (bad.length) reasons.push('ungrounded numbers: ' + bad.join(', '));
  if (texts.some((t) => CLINICAL.test(t))) reasons.push('clinical advice wording');
  if (texts.some((t) => hasPII(t))) reasons.push('personal identifiers in output');
  return { ok: reasons.length === 0, reasons };
}

function validateNarrative(out, expect) {
  const reasons = [];
  if (!out || typeof out.summary !== 'string' || !out.summary.trim() || out.summary.length > 1500) reasons.push('summary invalid');
  if (!out || !Array.isArray(out.observations) || out.observations.length > 8 || out.observations.some((o) => typeof o !== 'string' || o.length > 300)) reasons.push('observations invalid');
  if (reasons.length) return { ok: false, reasons };
  const texts = [out.summary, ...out.observations];
  const bad = groundedNumbers(texts, [expect.data, expect.extra || []]);
  if (bad.length) reasons.push('ungrounded numbers: ' + bad.join(', '));
  if (texts.some((t) => CLINICAL.test(t))) reasons.push('clinical advice wording');
  if (texts.some((t) => hasPII(t))) reasons.push('personal identifiers in output');
  return { ok: reasons.length === 0, reasons };
}
module.exports = { validateAnswer, validateNarrative, numbersIn, groundedNumbers, CLINICAL };
