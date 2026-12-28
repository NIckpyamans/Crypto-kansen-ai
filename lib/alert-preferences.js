// Action-focused notification priority and quiet mode. Preferences live in
// their own small source (`alert-preferences`) so the desk context and the
// alert delivery path can read them without touching paper state.
export const ALERT_PREFS_KEY = "alert-preferences";
export const ALERT_QUIET_START_HOUR = 23;
export const ALERT_QUIET_END_HOUR = 7;

// Priority 1 = act now (orders, stops, losses), 2 = check soon, 3 = info.
export const ALERT_PRIORITIES = Object.freeze({
  exit_alert: 1, open_without_stop: 1, live_stopped: 1, daily_loss_near: 1, advice_action: 1,
  regie_buy: 1, regie_sell: 2,
  trigger_hit: 1, risk_blocked: 2, risk_cleared: 2, strong_advice: 2, trigger_near: 2,
  scout_chance: 3, chain_broken: 3, paper_opened: 2, paper_closed: 2, planner_stale: 2,
  setup_ready: 2, paper_published: 2, setup_retracted: 2, pattern_review_ready: 2, pattern_drift: 3,
  recovery_pause: 2, daily_digest: 3, weekly_report: 3
});
export const PRIORITY_LABELS = Object.freeze({ 1: "Nu actie", 2: "Bekijk snel", 3: "Informatie" });

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

export function normalizeAlertPreferences(value) {
  const base = { version: 1, updatedAt: null, quietEnabled: true, quietStartHour: ALERT_QUIET_START_HOUR,
    quietEndHour: ALERT_QUIET_END_HOUR, quietUrgentOnly: true, mutedKinds: [], lowPriorityKinds: [], timeZone: "Europe/Amsterdam" };
  if (!value || typeof value !== "object") return base;
  const hour = (raw, fallback) => Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : fallback;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  base.quietEnabled = value.quietEnabled !== false;
  base.quietStartHour = hour(value.quietStartHour, ALERT_QUIET_START_HOUR);
  base.quietEndHour = hour(value.quietEndHour, ALERT_QUIET_END_HOUR);
  base.quietUrgentOnly = value.quietUrgentOnly !== false;
  base.mutedKinds = [...new Set((Array.isArray(value.mutedKinds) ? value.mutedKinds : []).filter((kind) => typeof kind === "string" && kind.length <= 40))].slice(0, 40);
  base.lowPriorityKinds = [...new Set((Array.isArray(value.lowPriorityKinds) ? value.lowPriorityKinds : []).filter((kind) => typeof kind === "string" && kind.length <= 40))].slice(0, 40);
  return base;
}

export function updateAlertPreferences(previous, patch = {}, now = Date.now()) {
  const base = normalizeAlertPreferences(previous);
  const next = normalizeAlertPreferences({ ...base, ...patch, updatedAt: now });
  return { preferences: next, changed: JSON.stringify({ ...base, updatedAt: null }) !== JSON.stringify({ ...next, updatedAt: null }) };
}

// Local hour in the Dutch timezone; falls back to UTC when Intl is unavailable.
export function localHour(at, timeZone = "Europe/Amsterdam") {
  try {
    const parts = new Intl.DateTimeFormat("nl-NL", { timeZone, hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    return Number.isInteger(hour) ? hour : new Date(at).getUTCHours();
  } catch { return new Date(at).getUTCHours(); }
}

export function isQuietTime(preferences, at) {
  const prefs = normalizeAlertPreferences(preferences);
  if (!prefs.quietEnabled) return false;
  const current = localHour(at, prefs.timeZone);
  const { quietStartHour: start, quietEndHour: end } = prefs;
  if (start === end) return false;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

export function priorityFor(kind) {
  return ALERT_PRIORITIES[kind] || 3;
}

// Decide how one notification should reach the user right now.
export function routeAlert(item, preferences, { at = item?.at || Date.now(), channel = "browser" } = {}) {
  const prefs = normalizeAlertPreferences(preferences);
  const kind = item?.kind || "";
  const basePriority = priorityFor(kind);
  const lowered = prefs.lowPriorityKinds.includes(kind) && basePriority > 1;
  const priority = lowered ? Math.min(3, basePriority + 1) : basePriority;
  const quiet = isQuietTime(prefs, at);
  const muted = prefs.mutedKinds.includes(kind);
  const hold = muted || (quiet && prefs.quietUrgentOnly && priority > 1) || (quiet && !prefs.quietUrgentOnly);
  return { priority, priorityLabel: PRIORITY_LABELS[priority], basePriority, lowered, quiet, muted, deliver: !hold, channel,
    reason: muted ? "muted" : lowered && quiet && hold ? "low_priority_quiet" : quiet && hold ? "quiet_hours" : null, label: priority === 1 ? "actie" : priority === 2 ? "bekijk" : "info" };
}

export function sortByPriority(items) {
  return [...(Array.isArray(items) ? items : [])].sort((a, b) => priorityFor(a.kind) - priorityFor(b.kind) || (b.at || 0) - (a.at || 0));
}

export function summarizeAlertPreferences(value, now = Date.now()) {
  const prefs = normalizeAlertPreferences(value);
  return { ...prefs, quietNow: isQuietTime(prefs, now), windowLabel: `${String(prefs.quietStartHour).padStart(2, "0")}:00–${String(prefs.quietEndHour).padStart(2, "0")}:00`,
    priorities: PRIORITY_LABELS,
    note: "Tijdens stille uren worden alleen prioriteit-1 meldingen (actie) direct verstuurd; de rest wacht in het overzicht." };
}
