// Kwaliteit van meldingen: houd bij welke meldingen tot actie leidden en welke
// steeds worden weggeklikt. Op basis van genoeg feedback krijgt een nutteloze
// meldingssoort een lagere prioriteit of wordt hij automatisch gedempt. Nooit
// voor prioriteit 1 (directe actie).
import { normalizeAlertPreferences, priorityFor } from "./alert-preferences.js";

export const ALERT_QUALITY_MIN_FEEDBACK = 5;
export const ALERT_QUALITY_RECENT_MAX = 20;
const ACTIONS = new Set(["opened", "acted", "dismissed"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 1) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const cleanKind = (value) => String(value ?? "").trim().slice(0, 40);

export function normalizeAlertQuality(value) {
  const base = { version: 1, updatedAt: null, kinds: {}, recent: [] };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  for (const [kind, row] of Object.entries(value.kinds && typeof value.kinds === "object" ? value.kinds : {})) {
    const key = cleanKind(kind);
    if (!key || !row || typeof row !== "object") continue;
    base.kinds[key] = {
      opened: Math.max(0, Math.floor(Number(row.opened) || 0)),
      acted: Math.max(0, Math.floor(Number(row.acted) || 0)),
      dismissed: Math.max(0, Math.floor(Number(row.dismissed) || 0))
    };
  }
  base.recent = (Array.isArray(value.recent) ? value.recent : []).map((row) => {
    if (!row || typeof row !== "object") return null;
    const kind = cleanKind(row.kind), action = String(row.action || "");
    if (!kind || !ACTIONS.has(action) || !isNum(Number(row.at))) return null;
    return { at: Number(row.at), kind, action, id: row.id ? String(row.id).slice(0, 120) : null };
  }).filter(Boolean).slice(-ALERT_QUALITY_RECENT_MAX);
  return base;
}

export function recordAlertFeedback(previous, { kind, notificationId = null, action, at = Date.now() } = {}) {
  const next = normalizeAlertQuality(previous);
  const key = cleanKind(kind), act = String(action || "");
  if (!key || !ACTIONS.has(act)) return { alertQuality: next, changed: false };
  const bucket = (next.kinds[key] ||= { opened: 0, acted: 0, dismissed: 0 });
  bucket[act] += 1;
  next.recent = [...next.recent, { at, kind: key, action: act, id: notificationId ? String(notificationId).slice(0, 120) : null }]
    .slice(-ALERT_QUALITY_RECENT_MAX);
  next.updatedAt = at;
  return { alertQuality: next, changed: true };
}

export function summarizeAlertQuality(value, { notifications = null, alertDelivery = null, now = Date.now() } = {}) {
  const base = normalizeAlertQuality(value);
  const shownByKind = {};
  for (const item of Array.isArray(notifications?.items) ? notifications.items : []) {
    const kind = cleanKind(item?.kind);
    if (kind) shownByKind[kind] = (shownByKind[kind] || 0) + 1;
  }
  const kinds = Object.keys({ ...base.kinds, ...shownByKind }).map((kind) => {
    const row = base.kinds[kind] || { opened: 0, acted: 0, dismissed: 0 };
    const total = row.opened + row.acted + row.dismissed;
    const useful = row.opened + row.acted;
    const usefulRatePct = total ? round((useful / total) * 100) : null;
    const dismissedRatePct = total ? round((row.dismissed / total) * 100) : null;
    const priority = priorityFor(kind);
    let suggested = "te weinig data";
    if (total >= ALERT_QUALITY_MIN_FEEDBACK) {
      if (priority <= 1) suggested = "behouden";
      else if (dismissedRatePct >= 70) suggested = "dempen";
      else if (dismissedRatePct >= 50) suggested = "verlaag_prioriteit";
      else suggested = "behouden";
    }
    return { kind, priority, opened: row.opened, acted: row.acted, dismissed: row.dismissed,
      shownInArchive: shownByKind[kind] || 0, total, usefulRatePct, dismissedRatePct, suggested };
  }).sort((a, b) => (b.total - a.total) || (priorityFor(a.kind) - priorityFor(b.kind)) || a.kind.localeCompare(b.kind));
  const totals = kinds.reduce((sum, row) => ({ opened: sum.opened + row.opened, acted: sum.acted + row.acted,
    dismissed: sum.dismissed + row.dismissed, total: sum.total + row.total }),
  { opened: 0, acted: 0, dismissed: 0, total: 0 });
  totals.usefulRatePct = totals.total ? round(((totals.opened + totals.acted) / totals.total) * 100) : null;
  const autoMuted = kinds.filter((row) => row.suggested === "dempen").map((row) => row.kind);
  const deprioritized = kinds.filter((row) => row.suggested === "verlaag_prioriteit").map((row) => row.kind);
  const deadLetters = Array.isArray(alertDelivery?.deadLetters) ? alertDelivery.deadLetters.length : 0;
  const consecutiveFailures = Math.max(0, Math.floor(Number(alertDelivery?.consecutiveFailures) || 0));
  return {
    updatedAt: base.updatedAt, kinds, totals, autoMuted, deprioritized,
    delivery: { deadLetters, consecutiveFailures },
    minFeedback: ALERT_QUALITY_MIN_FEEDBACK, generatedAt: now,
    note: "Opened = bekeken, acted = nuttig bevonden, dismissed = weggeklikt. Vanaf 5 beoordelingen: bij 70% weggeklikt wordt een meldingssoort (niet prioriteit 1) automatisch gedempt; bij 50% verlaagt de prioriteit."
  };
}

// Effectieve voorkeuren voor routering: gedempte en verlaagde soorten toevoegen
// zonder de opgeslagen keuze van de eigenaar te overschrijven.
export function qualityAdjustedPreferences(preferences, quality = null) {
  const prefs = normalizeAlertPreferences(preferences);
  const muted = new Set(prefs.mutedKinds);
  for (const kind of Array.isArray(quality?.autoMuted) ? quality.autoMuted : []) {
    const key = cleanKind(kind);
    if (key && priorityFor(key) > 1) muted.add(key);
  }
  const lowered = new Set();
  for (const kind of Array.isArray(quality?.deprioritized) ? quality.deprioritized : []) {
    const key = cleanKind(kind);
    if (key && priorityFor(key) > 1) lowered.add(key);
  }
  return { ...prefs, mutedKinds: [...muted].slice(0, 40), lowPriorityKinds: [...lowered].slice(0, 40) };
}
