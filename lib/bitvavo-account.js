import { createHmac } from "node:crypto";
// Bitvavo signs timestamp + METHOD + path + body; the path includes the query
// string and the body is the exact JSON text that is sent (empty for GET).
export function signRequest(secret, timestamp, method, path, body = "") {
  return createHmac("sha256", secret).update(String(timestamp) + method + path + body).digest("hex");
}
export function signRead(secret, timestamp, path) {
  return signRequest(secret, timestamp, "GET", path, "");
}
// Read allowlist. A single order lookup needs its market/orderId query and is
// matched explicitly; the bare order path stays refused so no POST-shaped read
// can be triggered through this helper.
const READ_PATHS = ["/v2/balance", "/v2/ordersOpen"];
const TRADES_PATH = /^\/v2\/trades\?market=[A-Z0-9]{2,15}-EUR&limit=\d{1,3}$/;
const readAllowed = path => READ_PATHS.includes(path) || path.startsWith("/v2/order?") || TRADES_PATH.test(path);
export async function readPrivate(path, { env = process.env, fetcher = fetch, now = Date.now } = {}) {
  if (!readAllowed(path)) throw Error("read_endpoint_not_allowed");
  const key = env.BITVAVO_API_KEY?.trim(), secret = env.BITVAVO_API_SECRET?.trim();
  if (!key || !secret) throw Error("bitvavo_credentials_missing");
  // `now` is a clock function in the original read path and a fixed timestamp
  // when an order cycle passes its evaluation time; accept both.
  const timestamp = String(typeof now === "function" ? now() : now);
  let response;
  try {
    response = await fetcher("https://api.bitvavo.com" + path, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "Bitvavo-Access-Key": key, "Bitvavo-Access-Timestamp": timestamp,
        "Bitvavo-Access-Signature": signRead(secret, timestamp, path), "Bitvavo-Access-Window": "10000" }
    });
  } catch { throw Error("bitvavo_connection_failed"); }
  let data;
  try { data = await response.json(); } catch { throw Error("bitvavo_invalid_response"); }
  // Balance and open-orders are lists; a single order lookup returns an object.
  const validShape = path.startsWith("/v2/order?") ? Boolean(data) && typeof data === "object" && !Array.isArray(data) : Array.isArray(data);
  if (!response.ok || !validShape) {
    const code = Number.isInteger(data?.errorCode) ? data.errorCode : response.status;
    throw Error("bitvavo_error_" + code);
  }
  return data;
}
export async function accountSnapshot(options) {
  const balances = await readPrivate("/v2/balance", options);
  let orders = null, ordersError = null;
  try { orders = await readPrivate("/v2/ordersOpen", options); } catch (error) { ordersError = error.message; }
  return { connected: true, liveTrading: false, checkedAt: new Date().toISOString(),
    balances: balances.map(({symbol, available, inOrder}) => ({symbol, available, inOrder})),
    orders: orders?.map(({market, side, orderType, amountRemaining, price, status}) =>
      ({market, side, orderType, amountRemaining, price, status})) ?? null, ordersError };
}

