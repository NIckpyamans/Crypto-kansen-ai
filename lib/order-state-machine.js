// Crashbestendige orderadministratie voor de livehandel. Elke echte order
// krijgt eerst een vastgelegde intentie. Daarna volgen bevestiging, vulling,
// annulering of quarantaine. Onbekende orders worden nooit automatisch opnieuw
// verstuurd. Dit bestand is puur: het doet geen netwerkverzoeken en plaatst
// zelf nooit een order.
export const ORDER_JOURNAL_VERSION = 1;
export const ORDER_JOURNAL_LIMIT = 200;
export const ORDER_INTENT_STALE_MS = 120000;
export const ORDER_QUARANTINE_MS = 24 * 3600000;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(value) && value > 0 ? value : null;
const clean = (value, limit = 160) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};
const numOrNull = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const upper = (value, limit = 40) => clean(value, limit)?.toUpperCase() || null;

const STATUS_ALIASES = Object.freeze({
  partiallyfilled: "partial", partially_filled: "partial", partial: "partial",
  new: "open", open: "open", awaitingtrigger: "open", awaiting_trigger: "open", pending: "open",
  canceled: "canceled", cancelled: "canceled", expired: "expired", rejected: "rejected",
  filled: "filled", filled_amount: "filled"
});
const INTERNAL_STATUSES = new Set(["intent", "sent", "uncertain", "quarantined", "unknown"]);
const TERMINAL_STATUSES = new Set(["filled", "canceled", "rejected", "expired"]);
const TYPES = new Set(["buy", "sell", "limitBuy", "stopLoss", "cancel"]);
const UNRESOLVED_STATUSES = new Set(["intent", "sent", "uncertain", "quarantined"]);

export function isTerminalJournalStatus(status) {
  return TERMINAL_STATUSES.has(normalizeStatus(status));
}

export function normalizeStatus(value) {
  const raw = String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!raw) return "unknown";
  if (STATUS_ALIASES[raw]) return STATUS_ALIASES[raw];
  if (INTERNAL_STATUSES.has(raw)) return raw;
  return "unknown";
}

function cleanEvent(event, fallbackAt = null) {
  if (!event || typeof event !== "object") return null;
  const at = numOrNull(event.at) ?? fallbackAt;
  const status = normalizeStatus(event.status);
  return { at: isNum(at) ? at : null, status, detail: clean(event.detail, 200) || "" };
}

function cleanOrder(value, index = 0) {
  if (!value || typeof value !== "object") return null;
  const typeRaw = clean(value.type, 20) || "buy";
  const type = TYPES.has(typeRaw) ? typeRaw : "buy";
  const sideRaw = clean(value.side, 8)?.toLowerCase();
  const side = sideRaw === "sell" ? "sell" : sideRaw === "buy" ? "buy" : null;
  const key = clean(value.key, 140) || clean(value.operatorId, 120) || `${type}:${index}`;
  const orderId = clean(value.orderId, 100);
  const createdAt = numOrNull(value.createdAt);
  const at = numOrNull(value.at);
  const events = (Array.isArray(value.events) ? value.events : []).map((event) => cleanEvent(event, at)).filter(Boolean).slice(-40);
  const status = normalizeStatus(value.status);
  const terminalAt = numOrNull(value.terminalAt);
  const quarantinedAt = numOrNull(value.quarantinedAt);
  const resolvedAt = numOrNull(value.resolvedAt);
  return {
    key, operatorId: clean(value.operatorId, 120), type, side,
    market: upper(value.market, 40), symbol: upper(value.symbol, 15),
    status, orderId,
    amount: positive(numOrNull(value.amount)), amountQuote: positive(numOrNull(value.amountQuote)),
    price: positive(numOrNull(value.price)), triggerPrice: positive(numOrNull(value.triggerPrice)),
    referencePrice: positive(numOrNull(value.referencePrice)), quoteMid: positive(numOrNull(value.quoteMid)),
    createdAt: isNum(createdAt) ? createdAt : null, sentAt: numOrNull(value.sentAt),
    terminalAt: isNum(terminalAt) ? terminalAt : null, at: isNum(at) ? at : null,
    filledAmount: Math.max(0, numOrNull(value.filledAmount) ?? 0),
    filledQuote: Math.max(0, numOrNull(value.filledQuote) ?? 0),
    averagePrice: positive(numOrNull(value.averagePrice)),
    feePaid: Math.max(0, numOrNull(value.feePaid) ?? 0),
    feeCurrency: clean(value.feeCurrency, 12),
    quarantined: value.quarantined === true,
    quarantineReason: clean(value.quarantineReason, 160),
    quarantinedAt: isNum(quarantinedAt) ? quarantinedAt : null,
    resolvedAt: isNum(resolvedAt) ? resolvedAt : null,
    events
  };
}

export function normalizeOrderJournal(value) {
  const base = { version: ORDER_JOURNAL_VERSION, updatedAt: null, orders: [] };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  const orders = (Array.isArray(value.orders) ? value.orders : []).map(cleanOrder).filter(Boolean);
  // Bewaar de nieuwste ORDER_JOURNAL_LIMIT orders. De volgorde blijft oud naar nieuw.
  base.orders = orders.slice(-ORDER_JOURNAL_LIMIT);
  return base;
}

function findIndex(journal, { key = null, operatorId = null } = {}) {
  const cleanKey = clean(key, 140), cleanOperator = clean(operatorId, 120);
  if (cleanKey) {
    const byKey = journal.orders.findIndex((order) => order.key === cleanKey);
    if (byKey >= 0) return byKey;
  }
  if (cleanOperator) return journal.orders.findIndex((order) => order.operatorId === cleanOperator);
  return -1;
}

export function recordOrderIntent(journal, { intent = {}, now = Date.now(), source = null } = {}) {
  const base = normalizeOrderJournal(journal);
  const at = isNum(now) ? now : Date.now();
  const input = intent && typeof intent === "object" ? intent : {};
  const typeRaw = clean(input.type, 20) || "buy";
  const type = TYPES.has(typeRaw) ? typeRaw : "buy";
  const sideRaw = clean(input.side, 8)?.toLowerCase();
  const side = sideRaw === "sell" ? "sell" : sideRaw === "buy" ? "buy" : type === "sell" || type === "stopLoss" ? "sell" : "buy";
  const market = upper(input.market, 40);
  const symbol = upper(input.symbol, 15);
  const operatorId = clean(input.operatorId, 120);
  const key = operatorId || `${type}:${market || "onbekend"}:${at}`;
  const existing = base.orders.find((order) => order.key === key || (operatorId && order.operatorId === operatorId));
  // Een afgewezen, geannuleerde of verlopen order mag met dezelfde operatorId
  // opnieuw worden geprobeerd; een open of gevulde order blokkeert altijd.
  const retryable = existing && ["rejected", "canceled", "expired"].includes(existing.status);
  if (existing && !retryable) return { journal: base, order: { ...existing, events: [...existing.events] }, duplicate: true };
  const storedKey = existing ? `${key}#${at}`.slice(0, 140) : key;
  const order = {
    key: storedKey, operatorId, type, side, market, symbol, status: "intent", orderId: null,
    amount: positive(numOrNull(input.amount)), amountQuote: positive(numOrNull(input.amountQuote)),
    price: positive(numOrNull(input.price)), triggerPrice: positive(numOrNull(input.triggerPrice)),
    referencePrice: positive(numOrNull(input.referencePrice)), quoteMid: positive(numOrNull(input.quoteMid)),
    createdAt: at, sentAt: null, terminalAt: null, at,
    filledAmount: 0, filledQuote: 0, averagePrice: null, feePaid: 0, feeCurrency: null,
    quarantined: false, quarantineReason: null, quarantinedAt: null, resolvedAt: null,
    events: [{ at, status: "intent", detail: "intent vastgelegd voor verzending" }]
  };
  base.orders = [...base.orders, order].slice(-ORDER_JOURNAL_LIMIT);
  base.updatedAt = at;
  return { journal: base, order: { ...order, events: [...order.events] }, duplicate: false };
}

export function markOrderResult(journal, { key = null, operatorId = null, order = null, at = Date.now() } = {}) {
  const base = normalizeOrderJournal(journal);
  const index = findIndex(base, { key, operatorId });
  if (index < 0) return base;
  const current = base.orders[index];
  const updateAt = isNum(at) ? at : Date.now();
  const fresh = order && typeof order === "object" ? order : {};
  const nextOrderId = clean(fresh.orderId, 100) || current.orderId;
  const nextStatus = fresh.status ? normalizeStatus(fresh.status) : current.status;
  const nextFilledAmount = Math.max(current.filledAmount, positive(numOrNull(fresh.filledAmount)) ?? 0);
  const nextFilledQuote = Math.max(current.filledQuote, positive(numOrNull(fresh.filledAmountQuote ?? fresh.filledQuote)) ?? 0);
  const nextAverage = positive(numOrNull(fresh.averagePrice)) || current.averagePrice;
  const nextFeePaid = Math.max(current.feePaid, numOrNull(fresh.feePaid) ?? 0);
  const nextFeeCurrency = clean(fresh.feeCurrency, 12) || current.feeCurrency;
  const fillChanged = nextFilledAmount !== current.filledAmount || nextFilledQuote !== current.filledQuote;
  const statusChanged = nextStatus !== current.status;
  const terminal = TERMINAL_STATUSES.has(nextStatus);
  const next = {
    ...current, orderId: nextOrderId, status: nextStatus,
    filledAmount: nextFilledAmount, filledQuote: nextFilledQuote,
    averagePrice: nextAverage, feePaid: nextFeePaid, feeCurrency: nextFeeCurrency,
    sentAt: current.sentAt ?? (nextOrderId ? updateAt : null),
    terminalAt: terminal ? (current.terminalAt ?? updateAt) : current.terminalAt,
    at: updateAt, events: [...current.events]
  };
  if (statusChanged || fillChanged) {
    const detail = statusChanged
      ? `status ${current.status} -> ${nextStatus}`
      : `vulling bijgewerkt: ${nextFilledAmount} eenheden`;
    next.events = [...next.events, { at: updateAt, status: nextStatus, detail }].slice(-40);
  }
  if (terminal && (current.quarantined || current.status === "uncertain" || current.status === "quarantined")) {
    next.quarantined = false;
    next.resolvedAt = current.resolvedAt ?? updateAt;
  }
  base.orders[index] = next;
  base.updatedAt = updateAt;
  return base;
}

const DEFINITE_REJECTION = /^(bitvavo_error_|bitvavo_invalid_|bitvavo_credentials)/;

export function markOrderFailure(journal, { key = null, operatorId = null, error = "onbekende fout", uncertain = true, at = Date.now() } = {}) {
  const base = normalizeOrderJournal(journal);
  const index = findIndex(base, { key, operatorId });
  if (index < 0) return base;
  const current = base.orders[index];
  const updateAt = isNum(at) ? at : Date.now();
  const message = clean(error, 160) || "onbekende fout";
  const rejected = DEFINITE_REJECTION.test(message) || uncertain === false && !/timeout|connection|network|onbekend/i.test(message);
  const next = rejected ? {
    ...current, status: "rejected", terminalAt: current.terminalAt ?? updateAt,
    quarantined: false, at: updateAt, events: [...current.events]
  } : {
    ...current, status: "uncertain", quarantined: true,
    quarantineReason: message, quarantinedAt: current.quarantinedAt ?? updateAt,
    at: updateAt, events: [...current.events]
  };
  next.events = [...next.events, {
    at: updateAt, status: next.status,
    detail: rejected ? `afgewezen: ${message}` : `onzeker: ${message}`
  }].slice(-40);
  base.orders[index] = next;
  base.updatedAt = updateAt;
  return base;
}

export function quarantineOrder(journal, { key = null, operatorId = null, reason = "onbekende order", at = Date.now() } = {}) {
  const base = normalizeOrderJournal(journal);
  const index = findIndex(base, { key, operatorId });
  if (index < 0) return base;
  const current = base.orders[index];
  const updateAt = isNum(at) ? at : Date.now();
  const message = clean(reason, 160) || "onbekende order";
  const next = {
    ...current, status: "quarantined", quarantined: true, quarantineReason: message,
    quarantinedAt: current.quarantinedAt ?? updateAt, resolvedAt: null, at: updateAt,
    events: [...current.events, { at: updateAt, status: "quarantined", detail: message }].slice(-40)
  };
  base.orders[index] = next;
  base.updatedAt = updateAt;
  return base;
}

function matchesBookOrder(order, book) {
  const refs = [book?.pendingOrder, book?.stopOrder, book?.pendingLimit].filter(Boolean);
  return refs.some((ref) => (order.operatorId && ref.operatorId && order.operatorId === ref.operatorId) ||
    (order.orderId && ref.orderId && String(order.orderId) === String(ref.orderId)));
}

export function staleUnresolvedOrders(journal, { book = {}, now = Date.now(), staleMs = ORDER_INTENT_STALE_MS } = {}) {
  const base = normalizeOrderJournal(journal);
  const at = isNum(now) ? now : Date.now();
  const ageLimit = isNum(staleMs) && staleMs >= 0 ? staleMs : ORDER_INTENT_STALE_MS;
  return base.orders.filter((order) => {
    if (!UNRESOLVED_STATUSES.has(order.status)) return false;
    if (order.resolvedAt !== null) return false;
    if (matchesBookOrder(order, book || {})) return false;
    const created = order.createdAt ?? order.at;
    if (!isNum(created)) return false;
    return at - created > ageLimit;
  }).map((order) => ({ ...order, events: [...order.events] }));
}

export function orderJournalBlocksNewOrders(journal, { now = Date.now() } = {}) {
  const base = normalizeOrderJournal(journal);
  const at = isNum(now) ? now : Date.now();
  const reasons = [];
  const unresolved = [];
  for (const order of base.orders) {
    if (TERMINAL_STATUSES.has(order.status)) continue;
    if (order.resolvedAt !== null) continue;
    const label = `${order.key} (${order.type} ${order.symbol || order.market || "onbekend"})`;
    if (order.quarantined) {
      const since = order.quarantinedAt ?? order.createdAt ?? order.at;
      if (isNum(since) && at - since <= ORDER_QUARANTINE_MS) {
        reasons.push(`Order in quarantaine: ${label} — ${order.quarantineReason || "onbekende uitkomst"}.`);
        if (!unresolved.includes(order.key)) unresolved.push(order.key);
      }
      continue;
    }
    if (["intent", "sent", "uncertain"].includes(order.status)) {
      const since = order.createdAt ?? order.at;
      if (isNum(since) && at - since > ORDER_INTENT_STALE_MS) {
        reasons.push(`Order zonder bevestiging: ${label} — ${order.status}.`);
        if (!unresolved.includes(order.key)) unresolved.push(order.key);
      }
    }
  }
  return { blocked: reasons.length > 0, reasons, unresolved };
}

export function summarizeOrderJournal(journal, { now = Date.now(), limit = 30 } = {}) {
  const base = normalizeOrderJournal(journal);
  const at = isNum(now) ? now : Date.now();
  const max = Math.min(100, Math.max(1, Math.floor(Number(limit) || 30)));
  const counts = { total: base.orders.length, filled: 0, partial: 0, open: 0, rejected: 0, canceled: 0, quarantined: 0, uncertain: 0 };
  for (const order of base.orders) {
    if (order.status === "filled") counts.filled += 1;
    else if (order.status === "partial") counts.partial += 1;
    else if (order.status === "open") counts.open += 1;
    else if (order.status === "rejected") counts.rejected += 1;
    else if (order.status === "canceled" || order.status === "expired") counts.canceled += 1;
    else if (order.status === "uncertain") counts.uncertain += 1;
    if (order.quarantined && !TERMINAL_STATUSES.has(order.status) && order.resolvedAt === null) counts.quarantined += 1;
  }
  const orders = [...base.orders].reverse().slice(0, max).map((order) => {
    const reference = order.referencePrice ?? order.quoteMid;
    let slippagePct = null;
    if (reference > 0 && order.averagePrice > 0) {
      slippagePct = order.side === "sell"
        ? round(((reference - order.averagePrice) / reference) * 100, 4)
        : round(((order.averagePrice / reference) - 1) * 100, 4);
    }
    return {
      key: order.key, operatorId: order.operatorId, type: order.type, policy: order.type,
      side: order.side, symbol: order.symbol, market: order.market, status: order.status, orderId: order.orderId,
      amountQuote: order.amountQuote, amount: order.amount, price: order.price, triggerPrice: order.triggerPrice,
      averagePrice: order.averagePrice, referencePrice: reference, slippagePct,
      latencyMs: isNum(order.sentAt) && isNum(order.createdAt) && order.sentAt >= order.createdAt ? order.sentAt - order.createdAt : null,
      feePaid: order.feePaid || null, feeCurrency: order.feeCurrency,
      quarantined: order.quarantined, quarantineReason: order.quarantineReason,
      createdAt: order.createdAt, sentAt: order.sentAt, terminalAt: order.terminalAt, at: order.at,
      timeline: order.events.map((event) => ({ ...event }))
    };
  });
  const blocking = orderJournalBlocksNewOrders(base, { now: at });
  const quarantined = orders.filter((order) => order.quarantined && !isTerminalJournalStatus(order.status))
    .map((order) => ({ key: order.key, symbol: order.symbol, type: order.type, reason: order.quarantineReason, at: order.at }));
  return {
    version: base.version, updatedAt: base.updatedAt, orders, counts, quarantined,
    blocked: blocking.blocked, blockingReasons: blocking.reasons,
    note: "Elke echte order krijgt eerst een vastgelegde intentie. Onzekere of onbekende orders gaan in quarantaine en worden nooit automatisch opnieuw verstuurd."
  };
}

export function applyExchangeOrderToJournal(journal, { key = null, operatorId = null, order = null, now = Date.now() } = {}) {
  return markOrderResult(journal, { key, operatorId, order, at: now });
}
