'use strict';
/** Rule-based alert intelligence: grouping, duplicate detection, prioritisation, suggested next step. */
const { DAY, ageMinutes } = require('./util');
const { medicineRisk } = require('./forecast');

const SEV = { high: 0, medium: 1, low: 2 };

function subjectOf(n) {
  const i = n.msg.indexOf(':');
  return n.type === 'Stock' && i > 0 ? n.msg.slice(0, i).trim() : n.type;
}
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function analyzeAlerts(snapshot, now, cfg) {
  const open = snapshot.notes.filter((n) => n.st !== 'Resolved');
  const risk = medicineRisk(snapshot, now, cfg);
  const byName = new Map(risk.items.map((i) => [i.name, i]));
  const groups = new Map();
  for (const n of open) {
    const key = `${n.type}|${subjectOf(n)}`;
    if (!groups.has(key)) groups.set(key, { key, type: n.type, subject: subjectOf(n), alerts: [] });
    groups.get(key).alerts.push(n);
  }
  const out = [];
  for (const g of groups.values()) {
    const ids = g.alerts.map((a) => a.id);
    const msgs = new Map();
    g.alerts.forEach((a) => msgs.set(norm(a.msg), (msgs.get(norm(a.msg)) || 0) + 1));
    const duplicates = [...msgs.values()].reduce((s, c) => s + (c > 1 ? c - 1 : 0), 0);
    const newCount = g.alerts.filter((a) => a.st === 'New').length;
    const oldest = Math.min(...g.alerts.map((a) => a.ts));
    const ageH = Math.round((now - oldest) / 36e5);
    let priority = 'low', why = '', action = { kind: 'acknowledge', label: 'Acknowledge after review' };

    if (g.type === 'Stock') {
      const a = byName.get(g.subject);
      const flags = g.alerts.map((x) => x.msg.toLowerCase()).join(' ');
      if (a && (a.riskLevel === 'critical' || a.riskLevel === 'high' || /zero stock|expired/.test(flags))) priority = 'high';
      else if (a && a.riskLevel === 'medium' || /near expiry/.test(flags)) priority = 'medium';
      why = a
        ? `${g.subject}: ${a.stock} units against a minimum of ${a.minimum}. ${a.basis === 'trend-estimate' ? `Estimated ${a.daysRemaining} days of stock at the recorded dispensing rate.` : 'Days remaining cannot be estimated (insufficient dispensing history); this is a rule-based indicator.'}`
        : `Stock alert for ${g.subject}; the medicine is not present in the current inventory snapshot.`;
      action = { kind: 'review_medicine', label: 'Review stock record and start replenishment if needed', tab: 'med' };
    } else if (g.type === 'Beds') {
      const cleaning = snapshot.beds.filter((b) => b.status === 'Cleaning').length;
      priority = cleaning >= 3 && cleaning / Math.max(1, snapshot.beds.length) >= 0.1 ? 'medium' : 'low';
      why = `${cleaning} beds are currently marked Cleaning, which reduces usable capacity until they are released.`;
      action = { kind: 'review_beds', label: 'Check cleaning status and release ready beds', tab: 'beds' };
    } else {
      why = g.type === 'Schedule' ? 'Schedule change that staff may want to confirm.' : 'General notification.';
    }
    if (priority === 'low' && newCount && ageH >= 24) { priority = 'medium'; why += ' Unacknowledged for over 24 hours.'; }
    if (duplicates) why += ` ${duplicates} repeated alert(s) with identical text were detected.`;
    out.push({
      key: g.key, type: g.type, title: g.type === 'Stock' ? `Stock: ${g.subject}` : g.type,
      count: g.alerts.length, newCount, duplicates, alertIds: ids, oldestAgeHours: ageH,
      priority, why, suggestedAction: action, requiresStaffConfirmation: true,
    });
  }
  out.sort((a, b) => SEV[a.priority] - SEV[b.priority] || b.count - a.count || a.title.localeCompare(b.title));
  const high = out.filter((g) => g.priority === 'high');
  const summary = out.length === 0
    ? 'There are no unresolved alerts.'
    : `${open.length} unresolved alerts in ${out.length} groups. ${high.length} high-priority group(s)${high.length ? ': ' + high.slice(0, 3).map((g) => g.title).join('; ') : ''}. ${out.reduce((s, g) => s + g.duplicates, 0)} repeated alert(s) detected. Suggested actions require confirmation by authorized staff.`;
  return {
    totals: { open: open.length, new: open.filter((n) => n.st === 'New').length, acknowledged: open.filter((n) => n.st === 'Acknowledged').length, groups: out.length, highPriorityGroups: high.length, duplicates: out.reduce((s, g) => s + g.duplicates, 0) },
    groups: out, summary,
    method: 'Alerts are grouped by type and medicine, priority comes from medicine risk, expiry flags, bed backlog and alert age, and duplicates are identical normalised messages.',
  };
}
module.exports = { analyzeAlerts };
