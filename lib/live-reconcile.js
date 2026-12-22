// Live bewaking tegen de echte Bitvavo-rekening: controleert de beschermende
// stoporder, vergelijkt de gevolgde positie en kosten met balans/open orders/
// trades en zoekt een onzekere order op via open orders, recente trades of een
// saldomomentopname. Alleen-lezen: dit plaatst of annuleert nooit een order.
import { getOrder, normalizeOrder, readBalances, readOpenOrders, readTrades } from "./bitvavo-order.js";

const ACTIVE_STOP = new Set(["awaitingtrigger", "new", "open", "partiallyfilled", "pending"]);
const TERMINAL_NO_FILL = new Set(["canceled", "cancelled", "rejected", "expired"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 8) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const low = (value) => String(value ?? "").trim().toLowerCase();
const marketOf = (value) => String(value?.market || "").trim().toUpperCase();

export function balanceSnapshot(rows = []) {
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const symbol = String(row?.symbol || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) continue;
    const total = (Number(row?.available) || 0) + (Number(row?.inOrder) || 0);
    if (Number.isFinite(total) && total >= 0) out[symbol] = round(total, 10);
  }
  return out;
}

export function sameBalances(before, after, tolerance = 1e-8) {
  if (!before || !after) return false;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const left = Number(before[key]) || 0, right = Number(after[key]) || 0;
    if (Math.abs(left - right) > Math.max(tolerance, Math.max(Math.abs(left), Math.abs(right)) * 0.001)) return false;
  }
  return true;
}

// Controleert of de bewaarde stoporder nog open staat met dezelfde trigger en
// hoeveelheid. Een gevulde stop wordt als verkoop teruggegeven; een ontbrekende
// of afwijkende stop levert een blokkerende reden op.
export function evaluateProtectiveStop(stopOrder, fresh, now = Date.now()) {
  const expectedAmount = Number(stopOrder?.amount);
  const expectedTrigger = Number(stopOrder?.triggerPrice);
  const status = low(fresh?.status);
  const filled = Number(fresh?.filledAmount) || 0;
  const base = { checkedAt: now, orderId: stopOrder?.orderId || fresh?.orderId || null, status: status || "unknown" };
  if (!stopOrder?.orderId) return { ...base, ok: false, problem: "protective_stop_missing", reason: "Geen beschermende stoporder bekend." };
  if (status === "filled" || (TERMINAL_NO_FILL.has(status) === false && filled > 0 && !ACTIVE_STOP.has(status))) {
    return { ...base, ok: false, filled: true, problem: "stop_order_filled", fresh };
  }
  if (TERMINAL_NO_FILL.has(status) || !ACTIVE_STOP.has(status)) {
    return { ...base, ok: false, problem: "stop_order_missing", reason: `Stoporder is niet meer actief (${status || "onbekend"}).` };
  }
  const freshTrigger = Number(fresh?.triggerPrice);
  if (expectedTrigger > 0 && freshTrigger > 0 && Math.abs(freshTrigger - expectedTrigger) / expectedTrigger > 0.01) {
    return { ...base, ok: false, problem: "stop_order_changed", reason: "Triggerprijs van de stoporder wijkt af." };
  }
  const freshAmount = Number(fresh?.remaining ?? fresh?.amount);
  if (expectedAmount > 0 && freshAmount > 0 && Math.abs(freshAmount - expectedAmount) / expectedAmount > 0.01) {
    return { ...base, ok: false, problem: "stop_order_amount_mismatch", reason: "Hoeveelheid van de stoporder wijkt af." };
  }
  if (filled > 0) {
    return { ...base, ok: false, partialFill: true, problem: "stop_order_partially_filled", reason: "Stoporder is gedeeltelijk gevuld." };
  }
  return { ...base, ok: true, problem: null, fresh };
}

export async function checkProtectiveStop({ stopOrder, env = process.env, fetcher = fetch, now = Date.now() } = {}) {
  if (!stopOrder?.orderId) return evaluateProtectiveStop(stopOrder, null, now);
  try {
    const fresh = await getOrder({ market: stopOrder.market, orderId: stopOrder.orderId, env, fetcher, now });
    return evaluateProtectiveStop(stopOrder, fresh, now);
  } catch (error) {
    return { checkedAt: now, ok: false, problem: "stop_order_unreadable", orderId: stopOrder.orderId,
      reason: `Stoporder kon niet worden gecontroleerd: ${String(error?.message || "onbekend").slice(0, 120)}` };
  }
}

export function normalizeExchangeTrades(rows = []) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const amount = Number(row?.amount), price = Number(row?.price);
    const at = Number(row?.timestamp ?? row?.at);
    const orderId = String(row?.orderId ?? row?.order ?? "").trim();
    if (!orderId || !(amount > 0) || !(price > 0)) return null;
    return { orderId, side: low(row?.side), amount, price, quote: amount * price,
      fee: Number(row?.fee) || 0, feeCurrency: row?.feeCurrency ? String(row.feeCurrency).toUpperCase() : null,
      at: Number.isFinite(at) ? at : null };
  }).filter(Boolean);
}

export function knownOrderIds(book = {}) {
  const ids = new Set();
  for (const trade of Array.isArray(book?.trades) ? book.trades : []) {
    if (trade?.buyOrderId) ids.add(String(trade.buyOrderId));
    if (trade?.sellOrderId) ids.add(String(trade.sellOrderId));
  }
  for (const key of ["position", "stopOrder", "pendingOrder"]) {
    if (book?.[key]?.orderId) ids.add(String(book[key].orderId));
  }
  return ids;
}

function tradeIssue(code, text, extra = {}) {
  return { code, severity: "warning", text, ...extra };
}

export function reconcileFromExchange({ book = {}, preflight = null, exchangeTrades = null, tradesChecked = false, now = Date.now() } = {}) {
  const issues = [];
  const tracked = book.position || null;
  const holdings = Array.isArray(preflight?.holdings) ? preflight.holdings : [];
  const openRows = Array.isArray(preflight?.openOrderRows) ? preflight.openOrderRows : [];
  const add = (code, severity, text, extra = {}) => issues.push({ code, severity, text, ...extra });

  if (preflight && preflight.ok === false) {
    add("reconciliation_unavailable", "warning", "Bitvavo-rekening kon niet worden gelezen voor de controle.");
  }
  if (tracked && preflight?.ok) {
    const symbol = String(tracked.symbol || "").toUpperCase();
    const holding = holdings.filter((row) => String(row?.symbol || "").toUpperCase() === symbol)
      .reduce((total, row) => total + (Number(row.available) || 0) + (Number(row.inOrder) || 0), 0);
    const expected = Number(tracked.units) || 0;
    const tolerance = Math.max(1e-8, expected * 0.005);
    if (expected > 0 && holding + tolerance < expected) {
      add("position_mismatch", "blocker", `Bitvavo heeft ${holding} ${symbol}, terwijl de bot ${expected} ${symbol} volgt.`,
        { symbol, expected, actual: holding });
    } else if (expected > 0 && holding > expected + tolerance) {
      add("position_excess", "warning", `Bitvavo heeft meer ${symbol} dan de gevolgde positie (${holding} tegen ${expected}).`,
        { symbol, expected, actual: holding });
    }
  }
  if (preflight?.ok && openRows.length) {
    const stop = book.stopOrder?.orderId;
    const pending = book.pendingOrder?.orderId;
    if (stop && !openRows.some((row) => String(row.orderId) === String(stop))) {
      add("stop_not_in_open_orders", "warning", "De beschermende stop staat niet in de lijst met open orders.", { orderId: stop });
    }
    for (const row of openRows) {
      const id = String(row.orderId || "");
      if (id && id !== String(stop || "") && id !== String(pending || "")) {
        add("unexpected_open_order", "warning", `Onbekende open order ${id} op ${row.market || "Bitvavo"}; controleer of deze van jou is.`, { orderId: id });
      }
    }
  } else if (preflight?.ok && preflight.openOrders > 0 && !openRows.length) {
    add("open_orders_unreadable", "warning", "Er staan open orders op Bitvavo, maar de lijst kon niet worden vergeleken.");
  }
  if (Array.isArray(exchangeTrades)) {
    const known = knownOrderIds(book);
    const recent = normalizeExchangeTrades(exchangeTrades).filter((row) => row.at === null || row.at >= now - 24 * 3600000);
    for (const row of recent) {
      if (!known.has(row.orderId)) {
        add("unrecorded_trade", "warning", `Bitvavo-trade ${row.orderId} (${row.side || "?"} ${row.amount}) staat niet in het live-log.`,
          { orderId: row.orderId });
      }
    }
    for (const trade of Array.isArray(book.trades) ? book.trades.slice(-30) : []) {
      for (const [orderId, feeField, label] of [[trade.sellOrderId, "sellFeePaid", "verkoop"], [trade.buyOrderId, "buyFeePaid", "koop"]]) {
        if (!orderId) continue;
        const fills = recent.filter((row) => row.orderId === String(orderId));
        if (!fills.length) continue;
        const units = fills.reduce((sum, row) => sum + row.amount, 0);
        const fee = fills.reduce((sum, row) => sum + row.fee, 0);
        if (label === "verkoop" && Number(trade.units) > 0 && Math.abs(units - Number(trade.units)) / Number(trade.units) > 0.005) {
          add("trade_units_mismatch", "warning", `Verkochte hoeveelheid van order ${orderId} wijkt af van het live-log.`, { orderId });
        }
        const storedFee = Number(trade[feeField]);
        if (isNum(storedFee) && Math.abs(fee - storedFee) > Math.max(0.0001, Math.abs(storedFee) * 0.01)) {
          add("fee_mismatch", "warning", `Kosten van ${label}order ${orderId} wijken af (${round(fee, 8)} tegen ${round(storedFee, 8)}).`, { orderId });
        }
      }
    }
  }
  const blockers = issues.filter((issue) => issue.severity === "blocker");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  return {
    version: 1, checkedAt: now, ok: blockers.length === 0, blockers: blockers.length, warnings: warnings.length,
    issues: issues.slice(0, 12), tradesChecked,
    eurAvailable: preflight?.ok ? round(Number(preflight.eurAvailable) || 0, 4) : null,
    openOrders: preflight?.ok ? (Number(preflight.openOrders) || openRows.length) : null,
    holdings: holdings.slice(0, 12).map((row) => ({ symbol: row.symbol, available: round(Number(row.available) || 0, 10), inOrder: round(Number(row.inOrder) || 0, 10) }))
  };
}

export async function reconcileLiveAccount({ book, preflight, env = process.env, fetcher = fetch, now = Date.now() } = {}) {
  let exchangeTrades = null, tradesChecked = false;
  const market = book?.position?.market;
  if (preflight?.ok && market) {
    try {
      exchangeTrades = await readTrades({ market, limit: 100, env, fetcher, now });
      tradesChecked = true;
    } catch { /* handelshistorie is een extra controle, geen blokkade */ }
  }
  return reconcileFromExchange({ book, preflight, exchangeTrades, tradesChecked, now });
}

// Zoekt een onzekere order zonder order-id op. Eerst in open orders op het
// eerder gebruikte order-id, daarna in recente trades van dezelfde markt en
// pas als laatste via een saldomomentopname van vóór de order.
export async function lookupUncertainPending({ pending, book = {}, env = process.env, fetcher = fetch, now = Date.now() } = {}) {
  if (!pending || typeof pending !== "object") return { found: false };
  const known = knownOrderIds(book);
  const market = marketOf(pending);
  let openError = null;
  try {
    const rows = await readOpenOrders({ env, fetcher, now });
    const list = (Array.isArray(rows) ? rows : []).map(normalizeOrder);
    const match = list.find((row) => pending.operatorId && row.operatorId === pending.operatorId)
      || list.find((row) => row.market === market && (!pending.side || row.side === pending.side));
    if (match?.orderId) return { found: true, via: "open_orders", order: match };
  } catch (error) { openError = error; }
  if (market) {
    try {
      const rows = await readTrades({ market, limit: 100, env, fetcher, now });
      const since = (Number(pending.createdAt) || Number(pending.at) || now) - 5 * 60000;
      const candidates = new Map();
      for (const row of Array.isArray(rows) ? rows : []) {
        const orderId = String(row?.orderId ?? row?.order ?? "").trim();
        const at = Number(row?.timestamp ?? row?.at);
        const side = low(row?.side);
        if (!orderId || known.has(orderId)) continue;
        if (Number.isFinite(at) && at < since) continue;
        if (side && pending.side && side !== pending.side) continue;
        candidates.set(orderId, row);
      }
      if (candidates.size === 1) {
        const orderId = [...candidates.keys()][0];
        try {
          const order = await getOrder({ market, orderId, env, fetcher, now });
          return { found: true, via: "recent_trades", order };
        } catch (error) { return { found: false, reason: "trade_found_order_unreadable", detail: error?.message }; }
      }
      if (candidates.size > 1) return { found: false, reason: "multiple_recent_trades" };
    } catch { /* trades zijn optioneel */ }
  }
  if (pending.beforeBalances && Object.keys(pending.beforeBalances).length) {
    try {
      const rows = await readBalances({ env, fetcher, now });
      const current = balanceSnapshot(rows);
      if (sameBalances(pending.beforeBalances, current)) return { found: false, noFill: true, via: "balance_snapshot", current };
      return { found: false, balanceChanged: true, via: "balance_snapshot", current };
    } catch { /* balans lezen lukte niet */ }
  }
  return { found: false, ...(openError ? { reason: "exchange_unreadable", detail: openError?.message } : {}) };
}
