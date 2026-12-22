import test from "node:test";
import assert from "node:assert/strict";
import { buildPriceTriggers, TRIGGER_NEAR_PCT } from "../lib/price-triggers.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const quote = (symbol, { bid, ask, stale = false }) => ({ symbol, bid, ask, mid: (bid + ask) / 2, price: (bid + ask) / 2, stale });
const buyRow = (overrides = {}) => ({ side: "buy", advice: "KOOP", symbol: "SOL",
  levels: { entry: 54, entryLow: 53.8, stop: 53.51, target: 56.7, expiresAt: NOW + 600000, source: "paperbot-koopzone" }, ...overrides });
const sellRow = (overrides = {}) => ({ side: "sell", advice: "AANHOUDEN", symbol: "SOL",
  levels: { entry: 54, entryLow: null, stop: 53.51, target: 56.7, source: "paperbot-positie" }, ...overrides });

test("a buy trigger waits above the zone, lights up inside the zone and reports the distance", () => {
  const wait = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 54.95, ask: 55 })], now: NOW });
  assert.equal(wait.items.length, 1);
  const item = wait.items[0];
  assert.equal(item.origin, "regie");
  assert.equal(item.triggerText, "Koop alleen als de koers de koopzone €53,8–€54 raakt.");
  assert.equal(item.status, "wacht");
  assert.equal(item.distancePct, 1.85);
  assert.equal(item.near, false);
  assert.equal(wait.nearCount, 0);
  assert.equal(item.source, "paperbot-koopzone");

  const near = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 54.02, ask: 54.2 })], now: NOW });
  assert.equal(near.items[0].status, "wacht");
  assert.ok(near.items[0].distancePct <= TRIGGER_NEAR_PCT);
  assert.equal(near.items[0].near, true);
  assert.equal(near.nearCount, 1);

  const inside = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 53.9, ask: 54 })], now: NOW });
  assert.equal(inside.items[0].status, "in-zone");
  assert.equal(inside.items[0].distancePct, 0);
  assert.equal(inside.items[0].near, true);

  const below = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 53.4, ask: 53.5 })], now: NOW });
  assert.equal(below.items[0].status, "wacht");
  assert.ok(below.items[0].distancePct > 0);
});

test("a sell trigger fires at the stop or target and is near when the price approaches", () => {
  const hold = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [sellRow()] }, markets: [quote("SOL", { bid: 54, ask: 54.02 })], now: NOW });
  const item = hold.items[0];
  assert.equal(item.origin, "regie");
  assert.equal(item.triggerText, "Verkoop bij stop €53,51 of doel €56,7.");
  assert.equal(item.status, "wacht");
  assert.equal(item.near, false);
  assert.equal(item.distancePct, 0.91);

  const nearStop = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [sellRow()] }, markets: [quote("SOL", { bid: 53.6, ask: 53.62 })], now: NOW });
  assert.equal(nearStop.items[0].status, "wacht");
  assert.equal(nearStop.items[0].near, true, "0.17% above the stop is near");

  const stopHit = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [sellRow()] }, markets: [quote("SOL", { bid: 53.5, ask: 53.52 })], now: NOW });
  assert.equal(stopHit.items[0].status, "verkoop-bij-stop");
  assert.equal(stopHit.items[0].near, true);

  const targetHit = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [sellRow()] }, markets: [quote("SOL", { bid: 56.8, ask: 56.82 })], now: NOW });
  assert.equal(targetHit.items[0].status, "verkoop-bij-doel");
  assert.equal(targetHit.items[0].near, true);
});

test("stale quotes and missing levels produce honest trigger states", () => {
  const stale = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 54, ask: 54.02, stale: true })], now: NOW });
  assert.equal(stale.items[0].status, "geen-koers");
  assert.equal(stale.items[0].distancePct, null);
  assert.equal(stale.items[0].near, false);
  assert.equal(stale.items[0].quote, null);

  const none = buildPriceTriggers({ advice: { buyAdvices: [buyRow({ levels: { source: "geen verse koers" } })], sellAdvices: [sellRow({ levels: {} })] },
    markets: [quote("SOL", { bid: 54, ask: 54.02 })], now: NOW });
  assert.equal(none.items[0].status, "geen-niveaus");
  assert.match(none.items[0].triggerText, /Nog geen stop of doel/);
  assert.equal(none.items[1].status, "geen-niveaus");
  assert.match(none.items[1].triggerText, /Nog geen koopzone/);
  assert.equal(none.nearCount, 0);
});

test("the paperbot pending zone and open position are included as paper conditional orders", () => {
  const pending = { position: null, pending: { symbol: "SOL", entry: 54, entryLow: 53.8, stop: 53.51, target: 56.7, expiresAt: NOW + 600000 } };
  const withPending = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [] }, markets: [quote("SOL", { bid: 53.9, ask: 54 })], portfolio: pending, now: NOW });
  const paperBuy = withPending.items.find((item) => item.origin === "paperbot");
  assert.ok(paperBuy);
  assert.equal(paperBuy.side, "buy");
  assert.equal(paperBuy.source, "paperbot-koopzone");
  assert.equal(paperBuy.advice, null);
  assert.equal(paperBuy.status, "in-zone");
  assert.equal(paperBuy.triggerText, "Paperbot: koop alleen als de koers de koopzone €53,8–€54 raakt.");
  assert.equal(paperBuy.expiresAt, NOW + 600000);

  const position = { position: { symbol: "SOL", entry: 54, stop: 53.51, target: 56.7, allocation: 50 }, pending: null };
  const withPosition = buildPriceTriggers({ advice: { buyAdvices: [], sellAdvices: [] }, markets: [quote("SOL", { bid: 53.5, ask: 53.52 })], portfolio: position, now: NOW });
  const paperSell = withPosition.items.find((item) => item.origin === "paperbot");
  assert.equal(paperSell.side, "sell");
  assert.equal(paperSell.status, "verkoop-bij-stop");
  assert.equal(paperSell.triggerText, "Paperbot: verkoop bij stop €53,51 of doel €56,7.");
  assert.equal(withPosition.nearCount, 1);

  const combined = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [quote("SOL", { bid: 53.9, ask: 54 })], portfolio: pending, now: NOW });
  assert.equal(combined.items.length, 2, "the REGIE advice and the paperbot order stay separate");
  assert.deepEqual(combined.items.map((item) => item.origin), ["regie", "paperbot"]);
});

test("malformed advice and missing markets do not throw", () => {
  const empty = buildPriceTriggers({});
  assert.deepEqual(empty.items, []);
  assert.equal(empty.nearCount, 0);
  const noMarket = buildPriceTriggers({ advice: { buyAdvices: [buyRow()], sellAdvices: [] }, markets: [], now: NOW });
  assert.equal(noMarket.items[0].status, "geen-koers");
  assert.equal(noMarket.items[0].triggerText, "Koop alleen als de koers de koopzone €53,8–€54 raakt.");
});
