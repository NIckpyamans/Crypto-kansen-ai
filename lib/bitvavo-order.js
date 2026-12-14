// Real Bitvavo orders, restricted to two intents: a market buy by euro amount
// and a market sell of a base amount. Nothing here can cancel, withdraw or move
// funds, and no caller outside lib/live.js is allowed to reach it.
import { signRequest, readPrivate } from "./bitvavo-account.js";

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
  throw Error("bitvavo_order_intent_not_allowed");
}

export function normalizeOrder(data) {
  const filledAmount = Number(data?.filledAmount ?? 0);
  const filledAmountQuote = Number(data?.filledAmountQuote ?? 0);
  return {
    orderId: String(data?.orderId ?? ""),
    status: String(data?.status ?? "unknown"),
    filledAmount: Number.isFinite(filledAmount) ? filledAmount : 0,
    filledAmountQuote: Number.isFinite(filledAmountQuote) ? filledAmountQuote : 0,
    feePaid: Number(data?.feePaid ?? 0) || 0,
    feeCurrency: data?.feeCurrency || null,
    averagePrice: filledAmount > 0 && filledAmountQuote > 0 ? filledAmountQuote / filledAmount : null
  };
}

export async function privatePost(body, { env = process.env, fetcher = fetch, now = Date.now, timeoutMs = 8000 } = {}) {
  const key = env.BITVAVO_API_KEY?.trim();
  const secret = env.BITVAVO_API_SECRET?.trim();
  if (!key || !secret) throw Error("bitvavo_credentials_missing");
  const payload = JSON.stringify(body);
  const timestamp = String(typeof now === "function" ? now() : now);
  let response;
  try {
    response = await fetcher(HOST + ORDER_PATH, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Bitvavo-Access-Key": key,
        "Bitvavo-Access-Timestamp": timestamp,
        "Bitvavo-Access-Signature": signRequest(secret, timestamp, "POST", ORDER_PATH, payload),
        "Bitvavo-Access-Window": "10000"
      },
      body: payload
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

export function placeMarketBuy({ market, amountQuote, operatorId, ...options }) {
  return privatePost(orderBody({ type: "buy", market, amountQuote, operatorId }), options);
}

export function placeMarketSell({ market, amount, operatorId, ...options }) {
  return privatePost(orderBody({ type: "sell", market, amount, operatorId }), options);
}

export async function getOrder({ market, orderId, ...options }) {
  const query = `?market=${encodeURIComponent(String(market).toUpperCase())}&orderId=${encodeURIComponent(orderId)}`;
  return normalizeOrder(await readPrivate(ORDER_PATH + query, options));
}

export const readBalances = options => readPrivate("/v2/balance", options);
export const readOpenOrders = options => readPrivate("/v2/ordersOpen", options);
