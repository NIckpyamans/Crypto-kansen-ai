// Real Bitvavo orders, restricted to protective intents: a market buy by euro
// amount, a market sell of a base amount, a protective stop-loss sell after a
// buy, and cancelling that stop. Nothing here can withdraw or move funds, and
// no caller outside lib/live.js is allowed to reach the write endpoints.
import { signRequest, readPrivate } from "./bitvavo-account.js";
import { trackOrderOperation } from "./order-journal-runtime.js";

const HOST = "https://api.bitvavo.com";
export const ORDER_PATH = "/v2/order";

// Always rounds down: a rounded-up buy can exceed the available EUR balance and
// a rounded-up sell can exceed the amount actually held.
export function decimal(value, places = 8) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw Error("bitvavo_invalid_amount");
  const factor = 10 ** places;
  const floored = Math.floor(number * factor) / factor;
  if (!(floored > 0)) throw Error("bitvavo_invalid_amount");
  return floored.toFixed(places).replace(/0+$/, "").replace(/\.$/, "");
}

// The only request bodies this module will ever produce.
export function orderBody(intent) {
  const market = String(intent?.market || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}-EUR$/.test(market)) throw Error("bitvavo_invalid_market");
  const operatorId = intent.operatorId ? String(intent.operatorId).slice(0, 64) : undefined;
  if (intent.type === "buy") {
    return { market, side: "buy", orderType: "market", amountQuote: decimal(intent.amountQuote, 2),
      ...(operatorId ? { operatorId } : {}) };
  }
  if (intent.type === "sell") {
    return { market, side: "sell", orderType: "market", amount: decimal(intent.amount, 8),
      ...(operatorId ? { operatorId } : {}) };
  }
  if (intent.type === "limit" || intent.type === "limitBuy") {
    return { market, side: "buy", orderType: "limit", amount: decimal(intent.amount, 8), price: decimal(intent.price, 8),
      ...(operatorId ? { operatorId } : {}) };
  }
  if (intent.type === "stopLoss") {
    return { market, side: "sell", orderType: "stopLoss", amount: decimal(intent.amount, 8),
      triggerAmount: decimal(intent.triggerPrice ?? intent.triggerAmount, 8),
      triggerType: "price", triggerReference: "lastTrade",
      ...(operatorId ? { operatorId } : {}) };
  }
  throw Error("bitvavo_order_intent_not_allowed");
}

export function normalizeOrder(data) {
  const filledAmount = Number(data?.filledAmount ?? 0);
  const filledAmountQuote = Number(data?.filledAmountQuote ?? data?.quoteAmount ?? 0);
  const triggerPrice = Number(data?.triggerPrice);
  const amount = Number(data?.amount);
  const remaining = Number(data?.remaining);
  const order = {
    orderId: String(data?.orderId ?? ""),
    status: String(data?.status ?? "unknown"),
    filledAmount: Number.isFinite(filledAmount) ? filledAmount : 0,
    filledAmountQuote: Number.isFinite(filledAmountQuote) ? filledAmountQuote : 0,
    feePaid: Number(data?.feePaid ?? 0) || 0,
    feeCurrency: data?.feeCurrency || null,
    averagePrice: filledAmount > 0 && filledAmountQuote > 0 ? filledAmountQuote / filledAmount : null,
    ...(Number.isFinite(triggerPrice) && triggerPrice > 0 ? { triggerPrice } : {}),
    ...(Number.isFinite(amount) && amount > 0 ? { amount } : {}),
    ...(Number.isFinite(remaining) && remaining >= 0 ? { remaining } : {}),
    ...(typeof data?.side === "string" && data.side ? { side: data.side.toLowerCase() } : {}),
    ...(typeof data?.orderType === "string" && data.orderType ? { orderType: data.orderType } : {}),
    ...(typeof data?.market === "string" && data.market ? { market: data.market.toUpperCase() } : {}),
    ...(typeof data?.operatorId === "string" && data.operatorId ? { operatorId: data.operatorId } : {})
  };
  return order;
}

async function privateSend(method, path, payload, { env = process.env, fetcher = fetch, now = Date.now, timeoutMs = 8000 } = {}) {
  const key = env.BITVAVO_API_KEY?.trim();
  const secret = env.BITVAVO_API_SECRET?.trim();
  if (!key || !secret) throw Error("bitvavo_credentials_missing");
  const timestamp = String(typeof now === "function" ? now() : now);
  let response;
  try {
    response = await fetcher(HOST + path, {
      method, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        ...(payload !== null ? { "Content-Type": "application/json" } : {}),
        "Bitvavo-Access-Key": key,
        "Bitvavo-Access-Timestamp": timestamp,
        "Bitvavo-Access-Signature": signRequest(secret, timestamp, method, path, payload ?? ""),
        "Bitvavo-Access-Window": "10000"
      },
      ...(payload !== null ? { body: payload } : {})
    });
  } catch { throw Error("bitvavo_connection_failed"); }
  let data;
  try { data = await response.json(); } catch { throw Error("bitvavo_invalid_response"); }
  if (!response.ok) {
    const code = Number.isInteger(data?.errorCode) ? data.errorCode : response.status;
    throw Error("bitvavo_error_" + code);
  }
  return normalizeOrder(data);
}

export async function privatePost(body, options = {}) {
  return privateSend("POST", ORDER_PATH, JSON.stringify(body), options);
}

export function placeMarketBuy({ market, amountQuote, operatorId, referencePrice, ...options }) {
  const body = orderBody({ type: "buy", market, amountQuote, operatorId });
  return trackOrderOperation({ intent: { type: "buy", side: "buy", market, amountQuote, operatorId, referencePrice }, options }, () => privatePost(body, options));
}

export function placeMarketSell({ market, amount, operatorId, referencePrice, ...options }) {
  const body = orderBody({ type: "sell", market, amount, operatorId });
  return trackOrderOperation({ intent: { type: "sell", side: "sell", market, amount, operatorId, referencePrice }, options }, () => privatePost(body, options));
}

// Small resting limit buy below the market: base amount at a fixed price.
// Used only by the capped live limit-entry trial in lib/live-limit-entry.js.
export function placeLimitBuy({ market, amount, price, operatorId, referencePrice, ...options }) {
  const body = orderBody({ type: "limitBuy", market, amount, price, operatorId });
  return trackOrderOperation({ intent: { type: "limitBuy", side: "buy", market, amount, price, operatorId, referencePrice: referencePrice ?? price }, options }, () => privatePost(body, options));
}

// Protective stop-loss sell: triggers at the paper stop price and sells the
// exact units the bot bought. It only exists next to a tracked live position.
export function placeStopLoss({ market, amount, triggerPrice, operatorId, referencePrice, ...options }) {
  const body = orderBody({ type: "stopLoss", market, amount, triggerPrice, operatorId });
  return trackOrderOperation({ intent: { type: "stopLoss", side: "sell", market, amount, triggerPrice, operatorId, referencePrice: referencePrice ?? triggerPrice }, options }, () => privatePost(body, options));
}

// Cancels one known order id on one market. Never cancels by market wildcard.
export async function cancelOrder({ market, orderId, operatorId, ...options }) {
  const marketId = String(market || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}-EUR$/.test(marketId)) throw Error("bitvavo_invalid_market");
  if (!String(orderId || "").trim()) throw Error("bitvavo_invalid_order");
  const query = `?market=${encodeURIComponent(marketId)}&orderId=${encodeURIComponent(String(orderId))}` +
    (operatorId ? `&operatorId=${encodeURIComponent(String(operatorId).slice(0, 64))}` : "");
  const key = `cancel:${String(orderId).slice(0, 50)}:${Date.now()}`;
  return trackOrderOperation({ intent: { type: "cancel", market: marketId, orderId, operatorId: key }, options },
    () => privateSend("DELETE", ORDER_PATH + query, null, options));
}

export async function getOrder({ market, orderId, ...options }) {
  const query = `?market=${encodeURIComponent(String(market).toUpperCase())}&orderId=${encodeURIComponent(orderId)}`;
  return normalizeOrder(await readPrivate(ORDER_PATH + query, options));
}

// Public order book for the pre-order depth check. No credentials are sent.
export async function readOrderBook({ market, depth = 25, fetcher = fetch, timeoutMs = 6000 } = {}) {
  const marketId = String(market || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}-EUR$/.test(marketId)) throw Error("bitvavo_invalid_market");
  const safeDepth = Math.min(100, Math.max(1, Math.floor(Number(depth) || 25)));
  let response;
  try {
    response = await fetcher(`${HOST}/v2/${marketId}/book?depth=${safeDepth}`, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" }
    });
  } catch { throw Error("bitvavo_public_book_unavailable"); }
  let data;
  try { data = await response.json(); } catch { throw Error("bitvavo_invalid_response"); }
  if (!response.ok || data?.error) {
    const code = Number.isInteger(data?.errorCode) ? data.errorCode : response.status;
    throw Error("bitvavo_error_" + code);
  }
  if (!Array.isArray(data?.bids) || !Array.isArray(data?.asks)) throw Error("bitvavo_invalid_book");
  return data;
}

export const readBalances = options => readPrivate("/v2/balance", options);
export const readOpenOrders = options => readPrivate("/v2/ordersOpen", options);
export async function readTrades({ market, limit = 100, ...options } = {}) {
  const marketId = String(market || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}-EUR$/.test(marketId)) throw Error("bitvavo_invalid_market");
  const safeLimit = Math.min(500, Math.max(1, Math.floor(Number(limit) || 100)));
  const rows = await readPrivate(`/v2/trades?market=${encodeURIComponent(marketId)}&limit=${safeLimit}`, options);
  return Array.isArray(rows) ? rows : [];
}
