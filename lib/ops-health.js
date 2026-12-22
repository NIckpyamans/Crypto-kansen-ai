// Bewaking van opslagbudget en meldingsaflevering. Puur rekenwerk: leest de
// laatste cyclusbudgetten en het afleverlogboek en zegt of er actie nodig is.
import { retentionSummary } from "./source-retention.js";

export const ALERT_DELIVERY_HISTORY = 12;
export const ALERT_DEAD_LETTER_MAX = 10;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 1) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const text = (value, limit = 160) => String(value ?? "").trim().slice(0, limit) || null;

export function normalizeAlertDelivery(value) {
  const source = value && typeof value === "object" ? value : {};
  const history = (Array.isArray(source.history) ? source.history : []).map((row) => {
    if (!row || typeof row !== "object" || !isNum(Number(row.at))) return null;
    return { at: Number(row.at), sent: Math.max(0, Math.floor(Number(row.sent) || 0)),
      failed: Math.max(0, Math.floor(Number(row.failed) || 0)),
      items: Math.max(0, Math.floor(Number(row.items) || 0)),
      channels: row.channels && typeof row.channels === "object"
        ? { webhook: Boolean(row.channels.webhook), email: Boolean(row.channels.email) } : { webhook: false, email: false },
      error: text(row.error) };
  }).filter(Boolean).slice(-ALERT_DELIVERY_HISTORY);
  const lastFailure = source.lastFailure && typeof source.lastFailure === "object" && isNum(Number(source.lastFailure.at))
    ? { at: Number(source.lastFailure.at), channel: text(source.lastFailure.channel, 40),
      error: text(source.lastFailure.error) } : null;
  const deadLetters = (Array.isArray(source.deadLetters) ? source.deadLetters : []).map((row) => {
    if (!row || typeof row !== "object" || !isNum(Number(row.at))) return null;
    const items = (Array.isArray(row.items) ? row.items : []).map((item) => item && typeof item === "object" ? {
      kind: text(item.kind, 40), title: text(item.title), text: text(item.text, 360), symbol: text(item.symbol, 20), at: isNum(Number(item.at)) ? Number(item.at) : null
    } : null).filter(Boolean).slice(0, 3);
    return { at: Number(row.at), channel: text(row.channel, 40), count: Math.max(0, Math.floor(Number(row.count) || 0)),
      attempts: Math.max(0, Math.floor(Number(row.attempts) || 0)), ids: (Array.isArray(row.ids) ? row.ids : []).map((id) => text(id, 120)).filter(Boolean).slice(0, 5),
      items, error: text(row.error) };
  }).filter(Boolean).slice(-ALERT_DEAD_LETTER_MAX);
  return {
    version: 1, channels: { webhook: Boolean(source.channels?.webhook), email: Boolean(source.channels?.email) },
    lastAttemptAt: isNum(Number(source.lastAttemptAt)) ? Number(source.lastAttemptAt) : null,
    lastSuccessAt: isNum(Number(source.lastSuccessAt)) ? Number(source.lastSuccessAt) : null,
    lastAlertAt: isNum(Number(source.lastAlertAt)) ? Number(source.lastAlertAt) : null,
    lastFailure, consecutiveFailures: Math.max(0, Math.floor(Number(source.consecutiveFailures) || 0)),
    history, deadLetters
  };
}

// Werkt het afleverlogboek bij na elke cronronde. Een mislukking blokkeert de
// papercyclus nooit, maar blijft zichtbaar in het dashboard en de gezondheid.
export function recordAlertDelivery(previous, delivery = null, items = [], now = Date.now()) {
  const base = normalizeAlertDelivery(previous);
  const channels = delivery?.channels && typeof delivery.channels === "object" ? {
    webhook: Boolean(delivery.channels.webhook), email: Boolean(delivery.channels.email)
  } : base.channels;
  const sent = Array.isArray(delivery?.sent) ? delivery.sent : [];
  const failed = Array.isArray(delivery?.failed) ? delivery.failed : [];
  const relevant = Array.isArray(items) ? items.length : 0;
  const configured = channels.webhook || channels.email;
  const shouldLog = relevant > 0 || sent.length > 0 || failed.length > 0 || Boolean(delivery);
  if (!shouldLog) return base;
  const attempt = {
    at: now, sent: sent.length, failed: failed.length, items: relevant, channels,
    error: failed.length ? text(failed[0]?.error || "delivery_failed") : null
  };
  const history = [...base.history, attempt].slice(-ALERT_DELIVERY_HISTORY);
  const itemList = Array.isArray(items) ? items : [];
  const deadAdditions = failed.map((row) => {
    const ids = new Set((Array.isArray(row.ids) ? row.ids : []).map(String));
    const matched = itemList.filter((item) => ids.size === 0 || ids.has(String(item?.id || `${item?.kind}|${item?.at}`))).slice(0, 3)
      .map((item) => ({ kind: text(item.kind, 40), title: text(item.title), text: text(item.text, 360),
        symbol: text(item.symbol, 20), at: isNum(Number(item.at)) ? Number(item.at) : null }));
    return { at: now, channel: text(row.channel, 40), count: Math.max(0, Math.floor(Number(row.count) || 0)),
      attempts: Math.max(0, Math.floor(Number(row.attempts) || 0)), ids: [...ids].slice(0, 5),
      items: matched, error: text(row.error || "delivery_failed") };
  });
  const deadLetters = [...base.deadLetters, ...deadAdditions].slice(-ALERT_DEAD_LETTER_MAX);
  const lastFailure = failed.length
    ? { at: now, channel: text(failed[0]?.channel, 40), error: text(failed[0]?.error || "delivery_failed") }
    : base.lastFailure;
  const consecutiveFailures = failed.length
    ? base.consecutiveFailures + (sent.length > 0 ? 0 : 1) : 0;
  return {
    version: 1, channels,
    lastAttemptAt: now,
    lastSuccessAt: sent.length > 0 ? now : base.lastSuccessAt,
    lastAlertAt: sent.length > 0 && relevant > 0 ? now : base.lastAlertAt,
    lastFailure, consecutiveFailures, history, deadLetters,
    configured
  };
}

function budgetStatus(budget, label) {
  if (!budget || !isNum(Number(budget.bytes)) || !isNum(Number(budget.limitBytes)) || !(Number(budget.limitBytes) > 0)) return null;
  const percentBytes = round((Number(budget.bytes) / Number(budget.limitBytes)) * 100, 1);
  const percentCommands = isNum(Number(budget.commands)) && Number(budget.limitCommands) > 0
    ? round((Number(budget.commands) / Number(budget.limitCommands)) * 100, 1) : null;
  const maxPercent = Math.max(percentBytes, percentCommands ?? 0);
  return {
    label, lane: budget.lane || null, day: budget.day || null,
    usedBytes: Number(budget.bytes), limitBytes: Number(budget.limitBytes),
    usedCommands: Number(budget.commands) || 0,
    limitCommands: isNum(Number(budget.limitCommands)) ? Number(budget.limitCommands) : null,
    percentBytes, percentCommands, maxPercent,
    status: maxPercent >= 95 ? "critical" : maxPercent >= 80 ? "warning" : "ok"
  };
}

export function summarizeOpsHealth({ ledger = {}, sourcesBudget = null, cycleBudget = null, now = Date.now() } = {}) {
  const source = budgetStatus(sourcesBudget, "Bronnenlezing");
  const ledgerCycle = budgetStatus(cycleBudget || ledger?.storageBudget, "Papercyclus");
  const storageRows = [source, ledgerCycle].filter(Boolean);
  const worst = storageRows.slice().sort((a, b) => b.maxPercent - a.maxPercent)[0] || null;
  const storage = {
    status: worst?.status || "unknown", worst: worst || null, rows: storageRows,
    retryAfterSeconds: worst && worst.maxPercent >= 95 ? 300 : null,
    retention: retentionSummary(),
    note: "Automatische opschoning begrenst bronlijsten bij elke schrijfactie; het papierregister en open orders blijven volledig bewaard."
  };
  const delivery = normalizeAlertDelivery(ledger?.alertDelivery);
  const configured = delivery.channels.webhook || delivery.channels.email;
  const failing = Boolean(delivery.lastFailure && delivery.lastFailure.at > (delivery.lastSuccessAt || 0));
  const alertStatus = !configured ? "off" : failing || delivery.consecutiveFailures > 0 ? "warning" : delivery.lastSuccessAt ? "ok" : "idle";
  const alerts = {
    status: alertStatus, configured, channels: delivery.channels,
    lastAttemptAt: delivery.lastAttemptAt, lastSuccessAt: delivery.lastSuccessAt, lastAlertAt: delivery.lastAlertAt,
    lastFailure: delivery.lastFailure, consecutiveFailures: delivery.consecutiveFailures,
    history: delivery.history.slice(-5).reverse(),
    deadLetters: delivery.deadLetters.slice(-5).reverse(), deadLetterCount: delivery.deadLetters.length,
    note: !configured ? "Geen webhook of e-mail ingesteld; meldingen blijven in het dashboardarchief."
      : failing ? "De laatste meldingspoging mislukte; de paperbot loopt door en probeert het opnieuw."
        : "Meldingsaflevering volgt de cron en wordt hier bewaakt."
  };
  const ok = storage.status !== "critical" && alertStatus !== "warning";
  return {
    checkedAt: now, ok, status: !ok ? "warning" : "ok",
    storage, alerts,
    warnings: [
      storage.status === "critical" ? "Opslagbudget bijna of volledig gebruikt." : storage.status === "warning" ? "Opslagbudget boven 80%." : null,
      alertStatus === "warning" ? "Meldingsaflevering mislukt; controleer webhook of e-mail." : null
    ].filter(Boolean)
  };
}
