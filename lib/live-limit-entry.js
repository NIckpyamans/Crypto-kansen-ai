// Small live limit-order trial: one real buy as a resting limit order at the
// bottom of the paperbot's buy zone, capped in euro and time. If the order is
// filled, the normal protective stop is placed and live trading continues.
// If it expires, it is cancelled and the trial counts as used. Paper stays the
// decision maker and this module never sends an order on its own.
import { cancelOrder, getOrder, placeLimitBuy } from "./bitvavo-order.js";

export const LIMIT_ENTRY_TTL_MS = 30 * 60000;
export const LIMIT_ENTRY_DEFAULT_MAX_EUR = 10;
export const LIMIT_ENTRY_MAX_USES = 1;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 8) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const terminal = new Set(["filled", "partiallyFilled", "canceled", "cancelled", "rejected", "expired"]);
const makerFeePct = 0.15;
const takerFeePct = 0.25;

// Referentieprijs uit de actuele marktquote (vraag, anders midden of laatste).
function referenceAskOf(quote) {
  if (!quote || typeof quote !== "object") return null;
  for (const value of [quote.ask, quote.mid, quote.price]) {
    const number = Number(value);
    if (isNum(number) && number > 0) return number;
  }
  return null;
}

// Vergelijkt de limietprijs met de markt op het moment van afloop: hoeveel is
// de koers weggelopen en hoeveel scheelde de limiet ten opzichte van de vraag?
function missMetrics(pending, quote) {
  const referenceAsk = referenceAskOf(quote);
  const limit = Number(pending?.price);
  if (!(referenceAsk > 0) || !(limit > 0)) return { referenceAsk: null, missedMovePct: null, savedVsAskPct: null, savedFeePct: makerFeePct - takerFeePct };
  return {
    referenceAsk: round(referenceAsk, 8),
    missedMovePct: round((referenceAsk / limit - 1) * 100, 4),
    savedVsAskPct: round(((referenceAsk - limit) / referenceAsk) * 100, 4),
    savedFeePct: round(makerFeePct - takerFeePct, 4)
  };
}

export function limitEntryConfig(env = process.env) {
  const maxEur = Number(env.LIVE_LIMIT_ENTRY_MAX_EUR);
  const ttlMinutes = Number(env.LIVE_LIMIT_ENTRY_TTL_MINUTES);
  return {
    enabled: env.LIVE_LIMIT_ENTRY === "1" || env.LIVE_LIMIT_ENTRY === "true",
    maxEur: isNum(maxEur) && maxEur > 0 ? Math.min(maxEur, 25) : LIMIT_ENTRY_DEFAULT_MAX_EUR,
    ttlMs: isNum(ttlMinutes) && ttlMinutes >= 1 ? Math.min(ttlMinutes, 240) * 60000 : LIMIT_ENTRY_TTL_MS,
    maxUses: LIMIT_ENTRY_MAX_USES
  };
}

// Plan the tiny limit entry for a paper position that is about to be mirrored.
// Uses the lower edge of the paper koopzone (or entry * 0.996) and caps the
// amount at the trial maximum. Returns null when the trial is off or used up.
export function buildLimitEntryIntent({ state, book, allocation, entry, entryLow = null, env = process.env, now = Date.now(), operatorId = null } = {}) {
  const config = limitEntryConfig(env);
  if (!config.enabled) return null;
  const position = state?.position || null;
  if (!position?.symbol) return null;
  const marketId = position.market || `${position.symbol}-EUR`;
  if (state?.tradingMode !== "live") return null;
  if (!(allocation > 0) || !(entry > 0)) return null;
  const trial = book?.limitEntry && typeof book.limitEntry === "object" ? book.limitEntry : { uses: 0, items: [] };
  if ((Number(trial.uses) || 0) >= config.maxUses) return null;
  if (book?.position || book?.pendingOrder || book?.pendingLimit) return null;
  const base = isNum(entryLow) && entryLow > 0 && entryLow < entry ? entryLow : entry * 0.996;
  const price = round(base, 8);
  if (!(price > 0)) return null;
  return {
    type: "limit_buy", market: marketId, symbol: position.symbol, entry, price,
    amountQuote: round(Math.min(allocation, config.maxEur), 2),
    units: round(Math.min(allocation, config.maxEur) / price, 8),
    ttlMs: config.ttlMs, expiresAt: now + config.ttlMs, operatorId, placedAt: now, isTrial: true
  };
}

export function limitEntryPlanFrom(intent, order, now) {
  return { orderId: order?.orderId || null, market: intent.market, symbol: intent.symbol, price: intent.price,
    amountQuote: intent.amountQuote, units: intent.units, operatorId: intent.operatorId || null,
    placedAt: intent.placedAt ?? now, expiresAt: intent.expiresAt, status: order?.status || "open" };
}

function recordTrial(book, item, now) {
  const trial = book.limitEntry && typeof book.limitEntry === "object" ? book.limitEntry : { uses: 0, items: [] };
  trial.uses = (Number(trial.uses) || 0) + 1;
  trial.items = [...(Array.isArray(trial.items) ? trial.items : []), { ...item, at: now }].slice(-10);
  book.limitEntry = trial;
}

// Send the resting limit buy. Returns { placed, intent, result }.
export async function placeLimitEntry({ state, book, allocation, entry, entryLow = null, env = process.env, fetcher, now = Date.now(), operatorId = null, log = () => {} } = {}) {
  const intent = buildLimitEntryIntent({ state, book, allocation, entry, entryLow, env, now, operatorId });
  if (!intent) return { placed: false };
  const order = await placeLimitBuy({ market: intent.market, amount: intent.units, price: intent.price, operatorId: intent.operatorId, env, fetcher, now });
  const plan = limitEntryPlanFrom(intent, order, now);
  if (!terminal.has(String(order.status)) && order.orderId) {
    book.pendingLimit = plan;
    log({ type: "live-limit-placed", symbol: intent.symbol, orderId: order.orderId, price: intent.price, amountQuote: intent.amountQuote, expiresAt: intent.expiresAt });
    return { placed: true, intent, order, plan };
  }
  // Immediate fill (limit crossed the market) or immediate reject: hand the
  // order back so the caller can apply the normal fill path.
  recordTrial(book, { ...plan, outcome: terminal.has(String(order.status)) ? order.status : "placed" }, now);
  log({ type: "live-limit-placed", symbol: intent.symbol, orderId: order.orderId || null, price: intent.price, amountQuote: intent.amountQuote, status: order.status });
  return { placed: true, intent, order, plan, immediate: true };
}

// Poll one pending limit entry. Cancels it when expired or when the paper
// position has gone, and hands a real fill back to the caller with callbacks
// so the normal buy/stop path stays the only place that changes live state.
export async function settlePendingLimitEntry({ state, book, env = process.env, fetcher, now = Date.now(), log = () => {},
  quote = null, onFilled, onPlaceStop, onAbort } = {}) {
  const pending = book.pendingLimit;
  if (!pending) return { handled: false };
  let order;
  try { order = await getOrder({ market: pending.market, orderId: pending.orderId, env, fetcher, now }); }
  catch (error) {
    return { handled: true, result: { status: "limit_pending", orderId: pending.orderId, reason: error.message } };
  }
  const status = String(order.status || "unknown").toLowerCase();
  const isTerminal = terminal.has(status);
  const paperClosed = !state?.position || state.position.symbol !== pending.symbol;
  const expired = now >= Number(pending.expiresAt);
  if (order.filledAmount > 0 && (status === "filled" || status === "partiallyfilled" || (isTerminal && order.filledAmount > 0))) {
    const intent = { side: "buy", market: pending.market, symbol: pending.symbol, amountQuote: pending.amountQuote,
      operatorId: pending.operatorId || undefined };
    const applied = onFilled({ intent, order });
    delete book.pendingLimit;
    const fillReference = referenceAskOf(quote);
    const savedOnFill = fillReference > 0 && Number(order.averagePrice) > 0
      ? round(((fillReference - Number(order.averagePrice)) / fillReference) * 100, 4) : null;
    recordTrial(book, { ...pending, outcome: "filled", filledAmount: order.filledAmount,
      averagePrice: order.averagePrice ?? null, referenceAsk: fillReference,
      savedVsAskPct: savedOnFill, savedFeePct: round(makerFeePct - takerFeePct, 4) }, now);
    log({ type: "live-limit-filled", symbol: pending.symbol, orderId: pending.orderId, price: pending.price, averagePrice: order.averagePrice ?? null });
    if (applied?.position) {
      const placed = await onPlaceStop({ applied, pending, order });
      if (placed === false) return { handled: true, result: { status: "aborted", reason: state.live?.blocked?.reason || "stop_order_failed" } };
      return { handled: true, result: { status: "ok", position: applied.position.symbol || null, trades: (book.trades || []).length, limitFilled: true } };
    }
    return { handled: true, result: { status: "skipped", reason: applied?.reason || "limit_fill_unreadable", orderId: pending.orderId } };
  }
  if (expired || paperClosed || isTerminal) {
    if (!isTerminal) {
      try { await cancelOrder({ market: pending.market, orderId: pending.orderId, operatorId: pending.operatorId || undefined, env, fetcher, now }); }
      catch (error) { log({ type: "live-limit-cancel-failed", symbol: pending.symbol, orderId: pending.orderId, reason: error.message }); }
    }
    delete book.pendingLimit;
    const outcome = paperClosed ? "paper_closed" : expired ? "expired" : status;
    recordTrial(book, { ...pending, outcome, ...missMetrics(pending, quote) }, now);
    log({ type: "live-limit-closed", symbol: pending.symbol, orderId: pending.orderId, reason: outcome });
    if (typeof onAbort === "function") onAbort(paperClosed ? "limit_paper_closed" : "limit_expired");
    return { handled: true, result: { status: "skipped", reason: paperClosed ? "limit_paper_closed" : "limit_expired", orderId: pending.orderId } };
  }
  return { handled: true, result: { status: "limit_pending", orderId: pending.orderId, symbol: pending.symbol, price: pending.price, expiresAt: pending.expiresAt } };
}

export function limitEntrySummary(book, now = Date.now()) {
  const trial = book?.limitEntry && typeof book.limitEntry === "object" ? book.limitEntry : { uses: 0, items: [] };
  const pending = book?.pendingLimit || null;
  const items = Array.isArray(trial.items) ? trial.items : [];
  const filled = items.filter((item) => item.outcome === "filled");
  const unfilled = items.filter((item) => item.outcome !== "filled");
  const avg = (list, key) => {
    const values = list.map((item) => Number(item[key])).filter((value) => isNum(value));
    return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length, 3) : null;
  };
  const avgMissedMovePct = avg(unfilled, "missedMovePct");
  const avgSavedPct = avg(items, "savedVsAskPct");
  const trials = Math.max(unfilled.length + filled.length, Number(trial.uses) || 0);
  const decisionNote = trials < 10
    ? `Nog te weinig gevallen (${Math.min(trials, 10)}/10) om limietorders breder in te zetten dan deze kleine proef.`
    : (avgMissedMovePct !== null && avgSavedPct !== null && avgMissedMovePct > Math.max(0, avgSavedPct)
      ? "De gemiste koersbeweging is groter dan het limietvoordeel; houd marktorders aan."
      : "De limietorder lijkt voordeel te geven; uitbreiden kan met een aparte proef.");
  return { uses: Number(trial.uses) || 0, maxUses: LIMIT_ENTRY_MAX_USES,
    items: items.map((item) => ({ symbol: item.symbol || null, price: item.price ?? null,
      amountQuote: item.amountQuote ?? null, outcome: item.outcome || null, orderId: item.orderId || null, at: item.at ?? null,
      referenceAsk: item.referenceAsk ?? null, missedMovePct: item.missedMovePct ?? null,
      savedVsAskPct: item.savedVsAskPct ?? null, savedFeePct: item.savedFeePct ?? null,
      averagePrice: item.averagePrice ?? null })),
    stats: { trials, filled: filled.length, unfilled: unfilled.length, avgMissedMovePct,
      avgSavedPct, savedFeePct: round(makerFeePct - takerFeePct, 4), decisionNote },
    pending: pending ? { ...pending, expired: now >= Number(pending.expiresAt) } : null,
    note: "Kleine echte proef: één limietorder onderin de koopzone, met vast europlafond en looptijd. Alleen met LIVE_LIMIT_ENTRY=1." };
}
