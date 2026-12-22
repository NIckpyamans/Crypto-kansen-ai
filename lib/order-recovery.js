// Pure helpers for partial fills, time-outs and restart recovery of live
// orders. Nothing here talks to Bitvavo; lib/live.js calls these helpers around
// the two allowed intents (a market buy by quote amount and a market sell by
// base amount). The hard rule: never send a second order while the outcome of
// an earlier order is still uncertain.
import { schedulerDay } from "./cadence.js";

export const ORDER_TERMINAL_STATUSES = Object.freeze(["filled", "canceled", "cancelled", "rejected", "expired"]);
export const LIVE_TRADE_LIMIT = 100;
export const LIVE_AUDIT_LIMIT = 50;

const PENDING_STATUSES = new Set(["new", "open", "partiallyfilled", "pending"]);
const REJECTED_STATUSES = new Set(["canceled", "cancelled", "rejected", "expired"]);
const SYMBOL = /^[A-Z0-9]{2,15}$/;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const toNumber = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
const positive = (value) => {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : 0;
};
const round = (value, digits = 8) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const normalizeStatus = (status) => String(status ?? "unknown").trim().toLowerCase() || "unknown";
const cleanText = (value, limit = 80) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};
const uniqueCurrency = (...values) => {
  const list = values.map((value) => cleanText(value, 12)).filter(Boolean);
  return list.length ? [...new Set(list)].join(",") : null;
};

export function isTerminalOrderStatus(status) {
  return ORDER_TERMINAL_STATUSES.includes(normalizeStatus(status));
}

// Reads an exchange order (or our stored pending order) without trusting it:
// missing or strange values degrade to "unknown" so the caller asks for a
// human check instead of guessing. A cancel or expiry with a nonzero fill is a
// partial fill, not a rejection.
export function classifyOrderFill(order = {}, intent = {}) {
  const status = normalizeStatus(order?.status);
  const wantedSide = String(intent.side || intent.type || order?.side || "buy").trim().toLowerCase();
  const side = wantedSide === "sell" ? "sell" : "buy";
  const filledAmount = positive(order?.filledAmount);
  const filledQuote = positive(order?.filledAmountQuote ?? order?.filledQuote);
  const requestedAmount = positive(intent.amount ?? order?.amount);
  const requestedQuote = positive(intent.amountQuote ?? order?.amountQuote);
  const hasFill = filledAmount > 0 || (side === "buy" && filledQuote > 0);
  const terminal = isTerminalOrderStatus(status);
  const rejected = REJECTED_STATUSES.has(status);
  let state;
  if (status === "filled" && hasFill) state = "filled";
  else if (hasFill) state = "partial";
  else if (rejected) state = "rejected";
  else if (PENDING_STATUSES.has(status)) state = "pending";
  else state = "unknown";
  const remainingAmount = requestedAmount > 0 ? Math.max(0, requestedAmount - filledAmount) : null;
  const remainingQuote = side === "buy" && requestedQuote > 0 ? Math.max(0, requestedQuote - filledQuote) : null;
  return {
    orderId: String(order?.orderId ?? "").trim(), status, side, state, terminal, rejected, hasFill,
    filledAmount, filledQuote,
    requestedAmount: requestedAmount > 0 ? requestedAmount : null,
    requestedQuote: requestedQuote > 0 ? requestedQuote : null,
    remainingAmount, remainingQuote,
    averagePrice: positive(order?.averagePrice) || null,
    feePaid: toNumber(order?.feePaid) ?? 0,
    feeCurrency: cleanText(order?.feeCurrency, 12)
  };
}

export function normalizePendingOrder(value) {
  if (!value || typeof value !== "object") return null;
  const rawSide = String(value.side || "").trim().toLowerCase();
  if (rawSide !== "buy" && rawSide !== "sell") return null;
  const market = cleanText(value.market, 40)?.toUpperCase() || null;
  const rawSymbol = String(value.symbol || "").trim().toUpperCase();
  const symbol = SYMBOL.test(rawSymbol) ? rawSymbol : null;
  const orderId = cleanText(value.orderId, 80);
  const amount = positive(value.amount);
  const amountQuote = positive(value.amountQuote);
  const beforeBalances = value.beforeBalances && typeof value.beforeBalances === "object"
    ? Object.fromEntries(Object.entries(value.beforeBalances)
      .filter(([key, entry]) => /^[A-Z0-9]{2,15}$/.test(key) && Number.isFinite(Number(entry)) && Number(entry) >= 0)
      .slice(0, 20).map(([key, entry]) => [key, Number(entry)])) : null;
  const createdAt = toNumber(value.createdAt);
  const at = toNumber(value.at);
  return {
    side: rawSide, market, symbol,
    operatorId: cleanText(value.operatorId, 80), orderId,
    status: normalizeStatus(value.status),
    filledAmount: positive(value.filledAmount), filledQuote: positive(value.filledQuote ?? value.filledAmountQuote),
    amount: amount > 0 ? amount : null, amountQuote: amountQuote > 0 ? amountQuote : null,
    averagePrice: positive(value.averagePrice) || null,
    feePaid: toNumber(value.feePaid) ?? 0, feeCurrency: cleanText(value.feeCurrency, 12),
    ...(beforeBalances && Object.keys(beforeBalances).length ? { beforeBalances } : {}),
    uncertain: value.uncertain === true || !orderId,
    createdAt: createdAt !== null ? createdAt : null, at: at !== null ? at : null
  };
}

// Builds the object that is stored in book.pendingOrder before/after sending
// an order. When the exchange gave no orderId the order stays uncertain: the
// bot must not resend it automatically after a restart or time-out.
export function pendingOrderFrom({ intent = {}, order = {}, existing = null, beforeBalances = null, now = Date.now() } = {}) {
  const current = normalizePendingOrder(existing);
  const sideRaw = String(intent.side || intent.type || order?.side || current?.side || "buy").trim().toLowerCase();
  const side = sideRaw === "sell" ? "sell" : "buy";
  const market = cleanText(intent.market || order?.market || current?.market, 40)?.toUpperCase() || null;
  const symbolRaw = String(intent.symbol || order?.symbol || current?.symbol || "").trim().toUpperCase();
  const symbol = SYMBOL.test(symbolRaw) ? symbolRaw : null;
  const orderId = cleanText(order?.orderId, 80) || current?.orderId || null;
  const requestedAmount = positive(intent.amount ?? current?.amount);
  const requestedQuote = positive(intent.amountQuote ?? current?.amountQuote);
  const orderStatus = order?.status ? normalizeStatus(order.status) : current?.status || "unknown";
  const createdAt = current?.createdAt ?? now;
  const pending = {
    side, market, symbol,
    operatorId: cleanText(intent.operatorId, 80) || current?.operatorId || null,
    orderId, status: orderStatus,
    filledAmount: Math.max(positive(order?.filledAmount), current?.filledAmount || 0),
    filledQuote: Math.max(positive(order?.filledAmountQuote ?? order?.filledQuote), current?.filledQuote || 0),
    amount: requestedAmount > 0 ? requestedAmount : null,
    amountQuote: requestedQuote > 0 ? requestedQuote : null,
    averagePrice: positive(order?.averagePrice) || current?.averagePrice || null,
    feePaid: Math.max(toNumber(order?.feePaid) ?? 0, current?.feePaid || 0),
    feeCurrency: cleanText(order?.feeCurrency, 12) || current?.feeCurrency || null,
    beforeBalances: current?.beforeBalances || (beforeBalances && typeof beforeBalances === "object" ? beforeBalances : null),
    uncertain: !orderId, createdAt, at: now
  };
  return pending;
}

// Merges a fresh exchange lookup into the stored open order. A terminal order
// is removed from book.pendingOrder and returned as resolvedOrder so the caller
// can apply the real fill exactly once. A still-open order stays stored.
export function reconcilePendingOrder({ book = {}, order = null, now = Date.now() } = {}) {
  const next = structuredClone(book && typeof book === "object" ? book : {});
  const current = normalizePendingOrder(next.pendingOrder);
  if (!current) return { book: next, pendingOrder: null, resolvedOrder: null, outcome: { state: "none" }, resolved: false };
  const fresh = order && typeof order === "object" ? order : null;
  const merged = {
    ...current,
    ...(fresh ? {
      orderId: cleanText(fresh.orderId, 80) || current.orderId,
      status: fresh.status ? normalizeStatus(fresh.status) : current.status,
      filledAmount: Math.max(positive(fresh.filledAmount), current.filledAmount),
      filledQuote: Math.max(positive(fresh.filledAmountQuote ?? fresh.filledQuote), current.filledQuote),
      averagePrice: positive(fresh.averagePrice) || current.averagePrice,
      feePaid: Math.max(toNumber(fresh.feePaid) ?? 0, current.feePaid || 0),
      feeCurrency: cleanText(fresh.feeCurrency, 12) || current.feeCurrency
    } : {}),
    at: now
  };
  const outcome = classifyOrderFill(merged);
  const pendingOrder = {
    ...merged,
    status: outcome.status,
    filledAmount: outcome.filledAmount,
    filledQuote: outcome.filledQuote,
    averagePrice: outcome.averagePrice || merged.averagePrice || null,
    feePaid: outcome.feePaid,
    feeCurrency: outcome.feeCurrency || merged.feeCurrency || null,
    state: outcome.state, terminal: outcome.terminal,
    uncertain: outcome.terminal ? false : merged.uncertain || !outcome.orderId,
    updatedAt: now
  };
  if (outcome.terminal) {
    delete next.pendingOrder;
    return { book: next, pendingOrder: null, resolvedOrder: pendingOrder, outcome, resolved: true };
  }
  next.pendingOrder = pendingOrder;
  return { book: next, pendingOrder, resolvedOrder: null, outcome, resolved: false };
}

// Blockers while an earlier order is not yet accounted for. The live layer
// must reconcile such an order (when an order-id exists) or stop and ask the
// owner to check Bitvavo; it must not send a new order.
export function recoveryBlockers(book = {}) {
  const pending = normalizePendingOrder(book?.pendingOrder);
  if (!pending) return [];
  const sideLabel = pending.side === "sell" ? "verkooporder" : "kooporder";
  const target = pending.symbol ? `${pending.symbol}/EUR` : pending.market || "de markt";
  if (pending.uncertain || !pending.orderId) {
    return [{
      code: "order_outcome_uncertain",
      message: `Een echte ${sideLabel} voor ${target} heeft mogelijk de beurs bereikt, maar er is geen order-id vastgelegd. Controleer je Bitvavo-rekening en open orders; de bot plaatst niet automatisch opnieuw.`
    }];
  }
  return [{
    code: "order_recovery_required",
    message: `De echte ${sideLabel} ${pending.orderId} voor ${target} is nog niet afgerond (${pending.status || "onbekend"}). De bot rondt eerst deze ene order af en plaatst geen dubbele order.`
  }];
}

function newBook(book) {
  const next = structuredClone(book && typeof book === "object" ? book : {});
  next.audit = Array.isArray(next.audit) ? [...next.audit] : [];
  next.trades = Array.isArray(next.trades) ? [...next.trades] : [];
  return next;
}

// Converts a buy fill into the tracked live position, using what really
// filled. A partial buy still creates a position for the filled part so the
// exit can mirror it; the caller must stop live mode and not buy the remainder.
export function buyPositionFromOrder({ paperPosition = {}, order = {}, intent = {}, now = Date.now() } = {}) {
  const fill = classifyOrderFill(order, { ...intent, side: "buy" });
  const filledAmount = fill.filledAmount;
  if (!(filledAmount > 0)) {
    return {
      position: null, filledAmount, filledQuote: fill.filledQuote, spentEur: 0, averagePrice: fill.averagePrice,
      feePaid: fill.feePaid, feeCurrency: fill.feeCurrency, complete: false, partiallyFilled: false,
      unreadable: fill.filledQuote > 0, fill
    };
  }
  const averagePrice = fill.averagePrice;
  const fallbackQuote = positive(intent.amountQuote) || positive(paperPosition.allocation);
  const spentEur = fill.filledQuote > 0 ? fill.filledQuote : averagePrice ? round(filledAmount * averagePrice, 8) : fallbackQuote;
  const entry = positive(paperPosition.entry) || averagePrice || 0;
  const stop = positive(paperPosition.stop);
  const symbol = String(paperPosition.symbol || "").trim().toUpperCase();
  const market = cleanText(intent.market || (symbol ? `${symbol}-EUR` : ""), 40)?.toUpperCase() || null;
  const partial = fill.state !== "filled";
  const position = {
    symbol: SYMBOL.test(symbol) ? symbol : null, market,
    units: filledAmount, spentEur,
    feePaid: fill.feePaid, feeCurrency: fill.feeCurrency,
    orderId: fill.orderId || null, openedAt: now, entry, stop,
    plannedStopLossPct: entry > 0 && stop > 0 ? Math.round((1 - stop / entry) * 10000) / 100 : null,
    averagePrice, filledAmountQuote: spentEur,
    paperOpenedAt: toNumber(paperPosition.openedAt), paperPublishedAt: toNumber(paperPosition.publishedAt),
    paperAllocation: positive(paperPosition.allocation) || null,
    spreadAtDecisionPct: toNumber(paperPosition.spreadAtDecisionPct) ?? toNumber(paperPosition.entrySpreadPct) ?? null
  };
  return { position, filledAmount, filledQuote: fill.filledQuote, spentEur, averagePrice, feePaid: fill.feePaid,
    feeCurrency: fill.feeCurrency, complete: !partial, partiallyFilled: partial, unreadable: false, fill };
}

export function applyBuyFill({ book = {}, paperPosition = {}, order = {}, intent = {}, now = Date.now() } = {}) {
  const next = newBook(book);
  const built = buyPositionFromOrder({ paperPosition, order, intent, now });
  const status = normalizeStatus(order?.status);
  if (!built.position) {
    const reason = built.unreadable ? "buy_fill_unreadable" : "buy_not_filled";
    const event = {
      type: "live-buy-unfilled", symbol: paperPosition?.symbol || null, orderId: String(order?.orderId ?? ""),
      status, filledAmount: built.filledAmount, filledAmountQuote: built.filledQuote, at: now
    };
    next.audit = [...next.audit, event].slice(-LIVE_AUDIT_LIMIT);
    return { book: next, position: null, status: "none", reason, partiallyFilled: false, event, built };
  }
  next.position = built.position;
  const event = {
    type: built.partiallyFilled ? "live-buy-partial" : "live-buy",
    symbol: built.position.symbol, market: built.position.market, orderId: built.position.orderId || "",
    status, amountQuote: built.spentEur, filledAmount: built.filledAmount,
    filledAmountQuote: built.filledQuote || built.spentEur,
    averagePrice: built.averagePrice, feePaid: built.feePaid, feeCurrency: built.feeCurrency,
    partiallyFilled: built.partiallyFilled, stop: built.position.stop,
    plannedStopLossPct: built.position.plannedStopLossPct, at: now
  };
  next.audit = [...next.audit, event].slice(-LIVE_AUDIT_LIMIT);
  return { book: next, position: built.position, status: built.partiallyFilled ? "partial" : "filled",
    reason: built.partiallyFilled ? "buy_partially_filled" : null, partiallyFilled: built.partiallyFilled, event, built };
}

// Applies a sell fill. A complete sell clears the tracked position. A partial
// sell records only the units that really sold, keeps the remaining units (and
// their proportional cost) as the tracked position, and asks the caller to
// stop live mode. The already-sold units are never sold a second time.
export function applySellFill({ book = {}, tracked = null, order = {}, intent = {}, requestedAmount = null, now = Date.now(), day = null } = {}) {
  const next = newBook(book);
  const unitsBefore = positive(tracked?.units);
  if (!tracked || !(unitsBefore > 0)) {
    return { book: next, tracked: next.position ?? null, trade: null, status: "none", reason: "position_missing",
      complete: false, soldUnits: 0, remainingUnits: 0, proceedsEur: 0, costBasisEur: 0, pnlEur: 0, event: null,
      fill: classifyOrderFill(order, { ...intent, side: "sell" }) };
  }
  const requestedRaw = positive(requestedAmount) || positive(intent.amount) || unitsBefore;
  const requested = Math.min(requestedRaw, unitsBefore);
  const fill = classifyOrderFill(order, { ...intent, side: "sell", amount: requested });
  const soldUnits = Math.min(fill.filledAmount, unitsBefore);
  if (!(soldUnits > 0)) {
    const event = {
      type: "live-sell-unfilled", symbol: tracked.symbol || null, orderId: fill.orderId,
      status: fill.status, filledAmount: fill.filledAmount, filledAmountQuote: fill.filledQuote, at: now
    };
    next.audit = [...next.audit, event].slice(-LIVE_AUDIT_LIMIT);
    next.position = structuredClone(tracked);
    return { book: next, tracked: next.position, trade: null, status: "none", reason: "sell_not_filled",
      complete: false, soldUnits: 0, remainingUnits: unitsBefore, proceedsEur: 0, costBasisEur: 0, pnlEur: 0,
      event, fill };
  }
  const sellAveragePrice = fill.averagePrice || (fill.filledQuote > 0 ? fill.filledQuote / soldUnits : null);
  const proceedsEur = fill.filledQuote > 0 ? fill.filledQuote
    : sellAveragePrice ? round(soldUnits * sellAveragePrice, 8) : 0;
  const tolerance = Math.max(1e-8, requested * 0.005);
  const remainingRaw = unitsBefore - soldUnits;
  const complete = soldUnits >= requested - tolerance || remainingRaw <= 1e-8;
  const remainingUnits = complete ? 0 : remainingRaw;
  // A 99.9% sell closes the whole tracked position on purpose (dust stays on
  // the exchange), so its full original cost belongs to this last trade.
  const costBasisEur = round(complete ? tracked.spentEur : tracked.spentEur * (soldUnits / unitsBefore), 8);
  const pnlEur = round(proceedsEur - costBasisEur, 8);
  const trade = {
    symbol: tracked.symbol, buyOrderId: tracked.orderId || null, sellOrderId: fill.orderId || null,
    spentEur: costBasisEur, proceedsEur: round(proceedsEur, 8), pnlEur,
    day: day || schedulerDay(now), at: now,
    units: soldUnits, partial: !complete,
    buyFeePaid: toNumber(tracked.feePaid), sellFeePaid: fill.feePaid > 0 ? fill.feePaid : null,
    feeCurrency: uniqueCurrency(tracked.feeCurrency, fill.feeCurrency),
    buyAveragePrice: toNumber(tracked.averagePrice), sellAveragePrice,
    spreadAtDecisionPct: toNumber(tracked.spreadAtDecisionPct),
    holdMs: toNumber(tracked.openedAt) !== null ? Math.max(0, now - tracked.openedAt) : null,
    paperOpenedAt: toNumber(tracked.paperOpenedAt) ?? toNumber(tracked.paperPublishedAt)
  };
  next.trades = [...next.trades, trade].slice(-LIVE_TRADE_LIMIT);
  const remainingSpentEur = complete ? 0 : Math.max(0, round(tracked.spentEur - costBasisEur, 8));
  next.position = complete ? null : { ...structuredClone(tracked), units: remainingUnits, spentEur: remainingSpentEur };
  const event = complete
    ? {
      type: "live-sell", symbol: tracked.symbol, market: tracked.market, orderId: fill.orderId, status: fill.status,
      filledAmount: soldUnits, filledAmountQuote: proceedsEur, averagePrice: sellAveragePrice,
      feePaid: fill.feePaid, feeCurrency: fill.feeCurrency, pnlEur, at: now
    }
    : {
      type: "live-sell-partial", symbol: tracked.symbol, market: tracked.market, orderId: fill.orderId, status: fill.status,
      filledAmount: soldUnits, filledAmountQuote: proceedsEur, averagePrice: sellAveragePrice,
      feePaid: fill.feePaid, feeCurrency: fill.feeCurrency, pnlEur, remainingUnits, remainingSpentEur,
      partiallyFilled: true, at: now
    };
  next.audit = [...next.audit, event].slice(-LIVE_AUDIT_LIMIT);
  return { book: next, tracked: next.position, trade, status: complete ? "filled" : "partial",
    reason: complete ? null : "sell_partially_filled", complete, soldUnits, remainingUnits,
    proceedsEur: round(proceedsEur, 8), costBasisEur, pnlEur, event, fill };
}
