'use strict';
/**
 * Transparent medicine stock-risk logic. No machine learning, no hidden parameters.
 *
 * Trend-based estimate (only when enough history exists):
 *   avgDaily      = units dispensed in the window / days between first dispense in window and now
 *   daysRemaining = current stock / avgDaily
 * Otherwise a threshold rule is used and labelled as such. Nothing here is a validated prediction;
 * forecast accuracy has not been evaluated against real hospital data.
 */
const { DAY, round1 } = require('./util');

const LEVEL_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

function assessMedicine(m, now, cfg) {
  const f = cfg.forecast;
  const disp = m.moves
    .filter((v) => v.kind === 'Dispense' && v.qty > 0 && v.ts <= now && v.ts >= now - f.windowDays * DAY)
    .sort((a, b) => a.ts - b.ts);
  const total = disp.reduce((s, v) => s + v.qty, 0);
  const span = disp.length ? Math.max((now - disp[0].ts) / DAY, 1) : 0;
  const enough = disp.length >= f.minDispenses && span >= f.minSpanDays;
  const avgDaily = enough ? round1(total / span) : null;
  const daysRemaining = enough && avgDaily > 0 ? round1(m.qty / (total / span)) : null;

  let level, reorder, explanation;
  if (enough) {
    if (m.qty === 0 || daysRemaining <= 3) level = 'critical';
    else if (m.qty <= m.min || daysRemaining <= 7) level = 'high';
    else if (daysRemaining <= 14) level = 'medium';
    else level = 'low';
    reorder = level === 'low' ? 0 : Math.max(0, Math.ceil((total / span) * f.coverDays + m.min - m.qty));
    explanation = `${m.qty} units in stock against a minimum of ${m.min}. Average dispensing is ${avgDaily} units/day over the last ${Math.round(span)} days (${disp.length} dispense records), so stock is estimated to last ${daysRemaining} days.`;
  } else {
    if (m.qty === 0) level = 'critical';
    else if (m.qty <= m.min) level = 'high';
    else if (m.qty <= Math.ceil(m.min * 1.25)) level = 'medium';
    else level = 'low';
    reorder = level === 'low' ? 0 : Math.max(0, m.min * 2 - m.qty);
    explanation = `${m.qty} units in stock against a minimum of ${m.min}. Not enough dispensing history to estimate days remaining (${disp.length} dispense records in the last ${f.windowDays} days; at least ${f.minDispenses} records over ${f.minSpanDays} or more days are needed). The level is based on the minimum-stock threshold only.`;
  }
  const dte = m.exp == null ? null : Math.floor((m.exp - now) / DAY);
  const expiry = dte == null ? 'unknown' : dte < 0 ? 'expired' : dte <= f.nearExpiryDays ? 'near_expiry' : 'ok';
  return {
    id: m.id, name: m.name, stock: m.qty, minimum: m.min,
    avgDailyConsumption: avgDaily, daysRemaining,
    dispenseRecords: disp.length,
    riskLevel: level,
    basis: enough ? 'trend-estimate' : 'threshold-rule',
    basisLabel: enough ? 'Trend-based estimate from recorded dispensing' : 'Rule-based risk indicator (not a prediction)',
    suggestedReorderQty: reorder,
    expiryStatus: expiry, daysToExpiry: dte,
    explanation,
  };
}

function medicineRisk(snapshot, now, cfg) {
  const items = snapshot.meds.map((m) => assessMedicine(m, now, cfg))
    .sort((a, b) => LEVEL_ORDER[a.riskLevel] - LEVEL_ORDER[b.riskLevel] || (a.daysRemaining ?? 1e9) - (b.daysRemaining ?? 1e9) || a.name.localeCompare(b.name));
  const count = (l) => items.filter((i) => i.riskLevel === l).length;
  return {
    items,
    counts: { critical: count('critical'), high: count('high'), medium: count('medium'), low: count('low'),
      expired: items.filter((i) => i.expiryStatus === 'expired').length,
      nearExpiry: items.filter((i) => i.expiryStatus === 'near_expiry').length,
      trendBased: items.filter((i) => i.basis === 'trend-estimate').length,
      ruleBased: items.filter((i) => i.basis === 'threshold-rule').length },
    method: 'Trend estimate = current stock / average daily dispensing (last ' + cfg.forecast.windowDays + ' days) when at least ' + cfg.forecast.minDispenses + ' dispense records over ' + cfg.forecast.minSpanDays + '+ days exist; otherwise minimum-stock threshold rules. Reorder = ' + cfg.forecast.coverDays + ' days of cover plus minimum stock, minus current stock.',
  };
}
module.exports = { assessMedicine, medicineRisk, LEVEL_ORDER };
