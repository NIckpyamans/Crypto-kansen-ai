import test from "node:test";
import assert from "node:assert/strict";
import { attachTradeReviews, buildBotReview, isReviewedTradeEvent } from "../lib/bot-review.js";
import { advancePaperTrial } from "../lib/engine.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const frame = { available: true, close: 101, ema20: 100, ema50: 99, bullish: true, rsi: 58 };
const technical = { available: true, aligned: true, structure: true, volumeConfirmed: true, fiveMinute: frame, fifteenMinute: frame, oneHour: frame, fourHour: frame, oneDay: frame };
const candidate = (overrides = {}) => ({
  symbol: "SOL", confirmed: true, momentumAligned: true, verticalMove: false,
  technical, externalCheck: { status: "ok" }, entryRule: { action: "allow", reason: "volume-breakout" },
  plan: { valid: true }, quote: { symbol: "SOL", bid: 100, ask: 100.1, at: NOW }, ...overrides
});
const market = (overrides = {}) => ({
  regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: "paper-entry-v1",
  candidates: [candidate()], quotes: { SOL: { symbol: "SOL", bid: 100, ask: 100.1, at: NOW + 1000 } },
  tracked: { SOL: { technical, externalCheck: { status: "ok" } } }, universe: { decisions: [{ symbol: "SOL", reasons: [] }] }, ...overrides
});

test("a published paper trade stores which bots supported it and which were not consulted", () => {
  const review = buildBotReview({ eventType: "published", symbol: "SOL", market: market(), state: {}, at: NOW });
  assert.equal(review.eventType, "published");
  assert.equal(review.symbol, "SOL");
  assert.ok(review.supporters.some((bot) => bot.id === "chief" && /risk-on/.test(bot.reason)));
  assert.ok(review.supporters.some((bot) => bot.id === "scout"));
  assert.ok(review.supporters.some((bot) => bot.id === "sniper" && /bevestigd/.test(bot.reason)));
  assert.ok(review.supporters.some((bot) => bot.id === "rug"));
  assert.ok(review.supporters.some((bot) => bot.id === "shill"));
  assert.ok(review.supporters.some((bot) => bot.id === "risk" && /instapregel/.test(bot.reason)));
  assert.equal(review.blockers.length, 0);
  assert.deepEqual(review.notEvaluated, ["WHALE", "SIGNAL"]);
});

test("blocking conditions are kept with the bot that raised them", () => {
  const rejected = buildBotReview({ eventType: "signal-rejected", symbol: "SOL", reason: "Risicolimiet onvoldoende",
    candidate: candidate({ momentumAligned: false, verticalMove: true, externalCheck: { status: "divergent" },
      technical: { ...technical, aligned: false, structure: false, volumeConfirmed: false },
      entryRule: { action: "wait", reason: "low-breakout-volume" }, plan: { valid: false } }),
    market: market({ regime: "risk-off" }), state: { paused: true }, at: NOW });
  const blockedIds = rejected.blockers.map((bot) => bot.id);
  for (const id of ["chief", "scout", "sniper", "rug", "shill", "risk"]) assert.ok(blockedIds.includes(id), `${id} must be listed as blocker`);
  assert.equal(rejected.supporters.length, 0);
  assert.match(rejected.blockers.find((bot) => bot.id === "risk").reason, /Risicolimiet onvoldoende/);
  assert.match(rejected.blockers.find((bot) => bot.id === "sniper").reason, /tijdframes/);
});

test("later events reuse the entry review and add EXIT with the close rule", () => {
  const published = { type: "published", at: NOW, symbol: "SOL", botReview: buildBotReview({ eventType: "published", symbol: "SOL", market: market(), at: NOW }) };
  const closed = buildBotReview({ eventType: "closed", symbol: "SOL", reason: "target", previous: published.botReview, at: NOW + 3600000 });
  assert.equal(closed.supporters.some((bot) => bot.id === "scout"), true, "entry supporters are preserved");
  assert.equal(closed.supporters.find((bot) => bot.id === "exit").reason, "uitstapregel: winstdoel bereikt");
  const expired = buildBotReview({ eventType: "expired", symbol: "SOL", previous: published.botReview, at: NOW + 60000 });
  assert.equal(expired.supporters.find((bot) => bot.id === "exit").reason, "koopzone verlopen");
});

test("the paper engine attaches a review to each new trade event, including rejected signals", () => {
  const state = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 86400000, cash: 5, cadence: { ready: true, lastAt: NOW, streak: 12 } };
  const simple = market({ candidates: [candidate({ entryRule: undefined })] });
  const published = advancePaperTrial(state, simple, NOW);
  const publishedEvent = published.events.find((event) => event.type === "published");
  assert.ok(publishedEvent, "the trade is published");
  assert.equal(publishedEvent.botReview.eventType, "published");
  assert.ok(publishedEvent.botReview.supporters.some((bot) => bot.id === "sniper"));

  const entryAt = NOW + 1000;
  const opened = advancePaperTrial(published, { ...simple, quotes: { SOL: { symbol: "SOL", bid: 100.05, ask: 100.1, at: entryAt } } }, entryAt);
  const openedEvent = opened.events.find((event) => event.type === "opened");
  assert.ok(openedEvent.botReview);
  assert.equal(openedEvent.botReview.eventType, "opened");
  assert.equal(openedEvent.botReview.supporters.some((bot) => bot.id === "scout"), true);

  const exitAt = NOW + 2000;
  const closed = advancePaperTrial(opened, { ...simple, quotes: { SOL: { symbol: "SOL", bid: 106, ask: 106.1, at: exitAt } } }, exitAt);
  const closedEvent = closed.events.find((event) => event.type === "closed");
  assert.equal(closedEvent.botReview.eventType, "closed");
  assert.match(closedEvent.botReview.supporters.find((bot) => bot.id === "exit").reason, /winstdoel bereikt/);

  const rejected = advancePaperTrial(state, market({ candidates: [candidate({ symbol: "XRP" })] }), NOW);
  const rejectedEvent = rejected.events.find((event) => event.type === "signal-rejected");
  assert.ok(rejectedEvent?.botReview);
  assert.ok(rejectedEvent.botReview.blockers.some((bot) => bot.id === "risk" && /afgewezen/.test(bot.reason)));
  assert.equal(isReviewedTradeEvent("trial-started"), false);
});

test("history without a stored review is left empty instead of invented", () => {
  const events = [{ type: "closed", at: NOW - 5000, symbol: "BTC", net: 0.1, reason: "target" }];
  attachTradeReviews(events, events, market(), {}, NOW);
  assert.equal(events[0].botReview, undefined);
  assert.deepEqual(events, [{ type: "closed", at: NOW - 5000, symbol: "BTC", net: 0.1, reason: "target" }]);
});