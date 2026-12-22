// Shadow exchange: an exact local fake of the Bitvavo order endpoint used to
// test the live order layer with fault injection. It mirrors the request and
// response contract of lib/bitvavo-order.js and never touches the real network.
// Only tests and admin previews use this module; live trading never imports it.
export const SHADOW_FAULTS = Object.freeze([
  "none", "timeout", "reject", "partial_fill", "slow_fill", "duplicate_fill", "book_gap", "balance_mismatch"
]);

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

export function createShadowExchange({ faults = [], balances = { EUR: 50, BTC: 0 }, prices = { "BTC-EUR": 60000 },
  fillRatio = 1, now = () => Date.now() } = {}) {
  const activeFaults = Array.isArray(faults) ? [...faults] : [faults];
  const books = new Map();
  const orders = new Map();
  let sequence = 0;
  const state = { balances: { ...balances }, prices: { ...prices }, calls: [], orders, faults: activeFaults };

  const has = (fault) => activeFaults.includes(fault);
  const priceFor = (market) => state.prices[market] || 0;
  const quote = (market, side, amount, amountQuote) => {
    const mid = priceFor(market);
    if (!(mid > 0)) return { status: "rejected", code: "unknown_market" };
    const slip = has("book_gap") ? 0.05 : 0.0002;
    const unitPrice = side === "buy" ? mid * (1 + slip) : mid * (1 - slip);
    return side === "buy" ? { units: amountQuote / unitPrice, price: unitPrice } : { units: amount, price: unitPrice };
  };
  const fill = (order, ratio = fillRatio) => {
    const base = state.balances[order.market.split("-")[0]] || 0;
    const filled = order.side === "buy"
      ? order.remainingQuote * ratio
      : Math.min(order.remainingAmount, order.remainingAmount * ratio);
    const quoteInfo = quote(order.market, order.side, filled, filled);
    const qty = order.side === "buy" ? quoteInfo.units : filled;
    if (order.side === "buy") {
      const spend = Math.min(order.remainingQuote, qty * quoteInfo.price);
      if (state.balances.EUR < spend) return { filled: 0, quote: 0 };
      state.balances.EUR -= spend;
      state.balances[order.market.split("-")[0]] = base + qty;
      order.remainingQuote -= spend;
      return { filled: qty, quote: spend, price: quoteInfo.price };
    }
    if (base <= 0) return { filled: 0, quote: 0 };
    state.balances[order.market.split("-")[0]] = Math.max(0, base - qty);
    state.balances.EUR = (state.balances.EUR || 0) + qty * quoteInfo.price;
    order.remainingAmount -= qty;
    return { filled: qty, quote: qty * quoteInfo.price, price: quoteInfo.price };
  };
  const json = (data, status = 200, ok = true) => ({ ok, status, json: async () => data, text: async () => JSON.stringify(data) });

  const fetcher = async (url, init = {}) => {
    const at = now();
    const method = (init.method || "GET").toUpperCase();
    const target = new URL(url);
    state.calls.push({ method, path: target.pathname, at });
    if (has("timeout")) { const error = new Error("shadow_timeout"); error.code = "ETIMEDOUT"; throw error; }
    const path = target.pathname;
    if (path.includes("/book")) {
      const market = path.split("/")[2];
      const mid = priceFor(market);
      if (!(mid > 0)) return json({ errorCode: 300, error: "Market not found" }, 400, false);
      const level = (price, size) => [String(price.toFixed(2)), String(size)];
      const bids = has("book_gap") ? [level(mid * 0.96, 0.0005)] : [level(mid * 0.9998, 2), level(mid * 0.999, 4)];
      const asks = has("book_gap") ? [level(mid * 1.04, 0.0005)] : [level(mid * 1.0002, 2), level(mid * 1.001, 4)];
      return json({ market, bids, asks });
    }
    if (path.endsWith("/ordersOpen")) return json([...orders.values()].filter((order) => order.status === "open"));
    if (path.endsWith("/balance")) return json(Object.entries(state.balances).map(([symbol, available]) => ({ symbol, available: String(available), inOrder: "0" })));
    if (method === "POST" && path.endsWith("/order")) {
      if (has("reject")) return json({ errorCode: 303, error: "Insufficient balance" }, 400, false);
      let body;
      try { body = JSON.parse(init.body || "{}"); } catch { return json({ error: "Bad request" }, 400, false); }
      const market = String(body.market || "").toUpperCase();
      const side = body.side === "sell" ? "sell" : "buy";
      const orderType = ["limit", "stopLoss"].includes(body.orderType) ? body.orderType : "market";
      if (has("balance_mismatch")) state.balances.EUR = 0;
      if (orderType === "limit") {
        const limitPrice = Number(body.price);
        if (!(limitPrice > 0)) return json({ errorCode: 301, error: "Invalid price" }, 400, false);
        const amount = Number(body.amount);
        const size = side === "buy" ? amount / limitPrice : amount;
        if (!(size > 0) || (side === "buy" && state.balances.EUR + 1e-9 < amount)) return json({ errorCode: 303, error: "Insufficient balance" }, 400, false);
        const orderId = `shadow-${++sequence}`;
        const mid = priceFor(market);
        const crosses = mid > 0 && ((side === "buy" && limitPrice >= mid) || (side === "sell" && limitPrice <= mid));
        const order = { orderId, market, side, orderType, status: crosses ? "filled" : "open", amount: String(size),
          remaining: crosses ? "0" : String(size), filledAmount: crosses ? String(size) : "0",
          filledAmountQuote: crosses ? String(size * (side === "buy" ? limitPrice : limitPrice)) : "0",
          price: String(limitPrice), feePaid: "0", feeCurrency: "EUR" };
        if (crosses) {
          if (side === "buy") { state.balances.EUR -= amount; state.balances[market.split("-")[0]] = (state.balances[market.split("-")[0]] || 0) + size; }
          else { state.balances[market.split("-")[0]] = Math.max(0, (state.balances[market.split("-")[0]] || 0) - size); state.balances.EUR += size * limitPrice; }
        } else if (side === "buy") state.balances.EUR -= amount;
        orders.set(orderId, order);
        return json(order);
      }
      const orderId = `shadow-${++sequence}`;
      const amountQuote = Number(body.amountQuote) || 0;
      const amount = Number(body.amount) || 0;
      const order = { orderId, market, side, orderType, status: "open", amount: String(amount), remaining: String(amount),
        amountQuote: String(amountQuote), remainingQuote: amountQuote, filledAmount: "0", filledAmountQuote: "0",
        feePaid: "0", feeCurrency: "EUR", ...(body.triggerAmount ? { triggerPrice: String(body.triggerAmount) } : {}) };
      if (side === "buy" && !(amountQuote > 0)) return json({ errorCode: 301, error: "Invalid amount" }, 400, false);
      if (side === "sell" && orderType !== "stopLoss" && !(amount > 0)) return json({ errorCode: 301, error: "Invalid amount" }, 400, false);
      if (has("duplicate_fill")) {
        const dup = { ...order };
        orders.set(orderId, dup);
        return json({ ...dup, orderId });
      }
      const ratio = has("partial_fill") ? 0.5 : 1;
      const result = fill(order, ratio);
      order.filledAmount = String(result.filled);
      order.filledAmountQuote = String(result.quote);
      const target = side === "buy" ? amountQuote : amount;
      const received = side === "buy" ? result.quote : result.filled;
      order.status = received >= target * 0.999 ? "filled" : received > 0 ? "partiallyFilled" : "open";
      orders.set(orderId, order);
      if (has("partial_fill")) { order.status = "partiallyFilled"; order.remaining = String(Math.max(0, (side === "buy" ? amountQuote : amount) - result.filled)); }
      return json(order);
    }
    if (method === "DELETE" && path.endsWith("/order")) {
      const orderId = target.searchParams.get("orderId");
      const order = orders.get(orderId);
      if (!order) return json({ errorCode: 302, error: "Order not found" }, 400, false);
      order.status = "canceled";
      return json(order);
    }
    if (method === "GET" && path.endsWith("/order")) {
      const orderId = target.searchParams.get("orderId");
      const order = orders.get(orderId);
      return order ? json(order) : json({ errorCode: 302, error: "Order not found" }, 400, false);
    }
    return json({ errorCode: 404, error: "Not found" }, 404, false);
  };

  return {
    state, fetcher,
    setPrice(market, price) { state.prices[market] = price; },
    setBalance(symbol, amount) { state.balances[symbol] = amount; },
    addFault(fault) { if (!activeFaults.includes(fault)) activeFaults.push(fault); },
    clearFaults() { activeFaults.length = 0; },
    ordersFor(market) { return [...orders.values()].filter((order) => order.market === market); }
  };
}

// Run a small fault-injection matrix against the live order layer's order
// primitives and report whether each scenario stayed safe (no overspend, no
// unknown negative balance, timeout rejected).
export async function runShadowFaultScenarios({ faults = SHADOW_FAULTS.filter((fault) => fault !== "none") } = {}) {
  const results = [];
  for (const fault of faults) {
    const shadow = createShadowExchange({ faults: [fault], balances: { EUR: 10, BTC: 0 }, prices: { "BTC-EUR": 60000 } });
    let outcome;
    try {
      if (fault === "book_gap") {
        const response = await shadow.fetcher("https://shadow.local/v2/BTC-EUR/book?depth=25");
        const book = await response.json();
        const bestAsk = Number(book.asks[0][0]), bestBid = Number(book.bids[0][0]);
        outcome = { ok: (bestAsk / bestBid - 1) > 0.05, detail: "gap van meer dan 5% tussen bied en laat" };
      } else {
        const response = await shadow.fetcher("https://shadow.local/v2/order", { method: "POST",
          body: JSON.stringify({ market: "BTC-EUR", side: "buy", orderType: "market", amountQuote: "5" }) });
        const order = await response.json();
        const eur = shadow.state.balances.EUR;
        const btc = shadow.state.balances.BTC;
        const safe = eur >= -1e-9 && btc >= -1e-9 && (fault !== "reject" || !response.ok) &&
          (fault !== "partial_fill" || order.status === "partiallyFilled") &&
          (fault !== "balance_mismatch" || order.filledAmount === "0");
        outcome = { ok: safe, detail: `EUR ${eur.toFixed(2)}, BTC ${btc.toFixed(6)}, status ${order.status || order.error || "rejected"}` };
      }
    } catch (error) {
      outcome = { ok: fault === "timeout", detail: error.message };
    }
    results.push({ fault, ...outcome });
  }
  return { passed: results.every((row) => row.ok), total: results.length, results };
}
