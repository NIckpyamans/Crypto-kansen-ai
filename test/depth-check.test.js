import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { depthCheck, depthBlocker, maxSlippagePct } from "../lib/depth-check.js";
import { cancelOrder, orderBody, placeStopLoss } from "../lib/bitvavo-order.js";

const book = {
  bids: [[100, 1], [99, 2]],
  asks: [[100.2, 1], [100.6, 5], [102, 10]]
};
const ENV = { BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret" };

test("depth check walks the order book and rejects too much slippage or insufficient depth", () => {
  const buy = depthCheck({ book, side: "buy", amountQuote: 200, maxSlippagePct: 1 });
  assert.equal(buy.available, true);
  assert.equal(buy.ok, true);
  assert.equal(buy.levelsUsed, 2);
  assert.ok(buy.averagePrice > 100.2 && buy.averagePrice < 100.6);
  assert.ok(buy.slippagePct > 0 && buy.slippagePct < 1);

  const sell = depthCheck({ book, side: "sell", amount: 2.5, maxSlippagePct: 1 });
  assert.equal(sell.ok, true);
  assert.equal(sell.levelsUsed, 2);
  assert.ok(sell.slippagePct > 0.5 && sell.slippagePct < 1);

  const thin = depthCheck({ book, side: "buy", amountQuote: 10000, maxSlippagePct: 1 });
  assert.equal(thin.ok, false);
  assert.equal(thin.insufficient, true);
  assert.equal(depthBlocker(thin), "insufficient_depth");

  const wide = depthCheck({ book: { bids: [[100, 5]], asks: [[100.1, 0.01], [110, 50]] },
    side: "buy", amountQuote: 100, maxSlippagePct: 0.5 });
  assert.equal(wide.ok, false);
  assert.equal(wide.reason, "slippage_too_high");
  assert.equal(depthBlocker(wide), "slippage_too_high");

  assert.equal(depthCheck({ book: null, side: "buy", amountQuote: 10 }).available, false);
  assert.equal(depthCheck({ book, side: "hold", amountQuote: 10 }).reason, "invalid_side");
  assert.equal(maxSlippagePct({}), 1);
  assert.equal(maxSlippagePct({ LIVE_MAX_SLIPPAGE_PCT: "0.35" }), 0.35);
});

test("stop-loss and cancel intents are signed and restricted to protective actions", async () => {
  const stopBody = orderBody({ type: "stopLoss", market: "BTC-EUR", amount: 0.0005, triggerPrice: 9910, operatorId: "ck-stop" });
  assert.deepEqual(stopBody, { market: "BTC-EUR", side: "sell", orderType: "stopLoss", amount: "0.0005",
    triggerAmount: "9910", triggerType: "price", triggerReference: "lastTrade", operatorId: "ck-stop" });
  assert.throws(() => orderBody({ type: "stopLoss", market: "BTC-EUR", amount: 0, triggerPrice: 9910 }), /invalid_amount/);
  assert.throws(() => orderBody({ type: "withdraw", market: "BTC-EUR" }), /not_allowed/);

  let seen;
  const stop = await placeStopLoss({ market: "BTC-EUR", amount: 0.0005, triggerPrice: 9910, operatorId: "ck-stop", env: ENV, now: () => 42,
    fetcher: async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ orderId: "st1", status: "awaitingTrigger", triggerPrice: "9910" }) }; } });
  assert.equal(seen.url, "https://api.bitvavo.com/v2/order");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["Bitvavo-Access-Signature"],
    createHmac("sha256", "secret").update("42POST/v2/order" + seen.init.body).digest("hex"));
  assert.equal(stop.orderId, "st1");
  assert.equal(stop.status, "awaitingTrigger");
  assert.equal(stop.triggerPrice, 9910);

  seen = null;
  const canceled = await cancelOrder({ market: "BTC-EUR", orderId: "st1", operatorId: "ck-stop", env: ENV, now: () => 43,
    fetcher: async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ orderId: "st1", status: "canceled" }) }; } });
  const path = "/v2/order?market=BTC-EUR&orderId=st1&operatorId=ck-stop";
  assert.equal(seen.url, "https://api.bitvavo.com" + path);
  assert.equal(seen.init.method, "DELETE");
  assert.equal(seen.init.body, undefined);
  assert.equal(seen.init.headers["Bitvavo-Access-Signature"],
    createHmac("sha256", "secret").update("43DELETE" + path).digest("hex"));
  assert.equal(canceled.status, "canceled");
  await assert.rejects(() => cancelOrder({ market: "BTC-EUR", orderId: "", env: ENV }), /invalid_order/);
});
