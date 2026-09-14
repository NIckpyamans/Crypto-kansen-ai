import { createHmac } from "node:crypto";
export function signRead(secret, timestamp, path) {
  return createHmac("sha256", secret).update(String(timestamp) + "GET" + path).digest("hex");
}
export async function readPrivate(path, { env = process.env, fetcher = fetch, now = Date.now } = {}) {
  if (!["/v2/balance", "/v2/ordersOpen"].includes(path)) throw Error("read_endpoint_not_allowed");
  const key = env.BITVAVO_API_KEY?.trim(), secret = env.BITVAVO_API_SECRET?.trim();
  if (!key || !secret) throw Error("bitvavo_credentials_missing");
  const timestamp = String(now());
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
  if (!response.ok || !Array.isArray(data)) {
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

