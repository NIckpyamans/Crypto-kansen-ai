import test from "node:test";
import assert from "node:assert/strict";
import { attachTradeReviews, buildBotReview, isReviewedTradeEvent, linkReviewOutcomes, resolveReviewOutcomes, summarizeReviewOutcomes } from "../lib/bot-review.js";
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
  const opened = advancePaperTrial(published, { ...simple, candidates: [], quotes: { SOL: { symbol: "SOL", bid: 100.05, ask: 100.1, at: entryAt } } }, entryAt);
  const openedEvent = opened.events.find((event) => event.type === "opened");
  assert.ok(openedEvent.botReview);
  assert.equal(openedEvent.botReview.eventType, "opened");
  assert.equal(openedEvent.botReview.supporters.some((bot) => bot.id === "scout"), true, "opening keeps the published entry review even without fresh candidates");
  assert.equal(openedEvent.botReview.supporters.some((bot) => bot.id === "risk"), true);

  const exitAt = NOW + 2000;
  const closed = advancePaperTrial(opened, { ...simple, quotes: { SOL: { symbol: "SOL", bid: 106, ask: 106.1, at: exitAt } } }, exitAt);
  const closedEvent = closed.events.find((event) => event.type === "closed");
  assert.equal(closedEvent.botReview.eventType, "closed");
  assert.match(closedEvent.botReview.supporters.find((bot) => bot.id === "exit").reason, /winstdoel bereikt/);

  const rejected = advancePaperTrial(state, market({ candidates: [candidate({ symbol: "XRP" })],
    quotes: { SOL: { symbol: "SOL", bid: 100, ask: 100.1, at: NOW }, XRP: { symbol: "XRP", bid: 100, ask: 100.1, at: NOW } } }), NOW);
  const rejectedEvent = rejected.events.find((event) => event.type === "signal-rejected");
  assert.ok(rejectedEvent?.botReview);
  assert.ok(rejectedEvent.botReview.blockers.some((bot) => bot.id === "risk" && /afgewezen/.test(bot.reason)));
  assert.equal(rejectedEvent.botReview.supporters.some((bot) => bot.id === "risk"), false, "a blocking RISK is not also counted as a supporter");
  assert.deepEqual(rejectedEvent.quote, { bid: 100, ask: 100.1, at: NOW });
  assert.equal(isReviewedTradeEvent("trial-started"), false);

  const dueAt = NOW + 4 * 3600000 + 60000;
  const checked = advancePaperTrial(rejected, { ...market({ candidates: [] }), quotes: { XRP: { symbol: "XRP", bid: 97, ask: 97.1, at: dueAt } } }, dueAt);
  const firstRejected = checked.events.find((event) => event.type === "signal-rejected" && event.at === NOW);
  assert.equal(firstRejected.botReview.outcome.status, "rejected-check");
  assert.ok(firstRejected.botReview.outcome.netReturnPct < 0);
  assert.equal(firstRejected.botReview.outcome.verdict, "loss");
  const summary = summarizeReviewOutcomes(checked.events);
  assert.equal(summary.counts.rejected, 1);
  assert.equal(summary.bots.find((bot) => bot.id === "risk").blocked.right, 1);
});

test("closed trades and rejected signals score each bot's support and objection", () => {
  const review = (type, symbol, entrySupporters, blockers, extra = {}) => ({ version: 1, eventType: type, symbol, at: extra.at ?? NOW,
    supporters: entrySupporters, blockers, notEvaluated: ["WHALE", "SIGNAL"], ...extra });
  const support = (ids) => ids.map((id) => ({ id, name: id.toUpperCase(), reason: "reden" }));
  const events = [
    { type: "published", at: NOW - 7200000, symbol: "SOL", botReview: review("published", "SOL", support(["chief", "scout", "rug"]), []) },
    { type: "opened", at: NOW - 7100000, symbol: "SOL", price: 100, botReview: review("opened", "SOL", support(["chief", "scout", "rug"]), []) },
    { type: "closed", at: NOW - 3600000, symbol: "SOL", net: 0.24, reason: "target",
      botReview: review("closed", "SOL", support(["chief", "scout", "rug", "exit"]), []) },
    { type: "signal-rejected", at: NOW - 5 * 3600000, symbol: "ETH", reason: "Risico", quote: { bid: 99, ask: 100, at: NOW - 5 * 3600000 },
      botReview: review("signal-rejected", "ETH", support(["chief", "scout"]), support(["risk"]),
        { outcome: { status: "rejected-check", horizonMs: 4 * 3600000, evaluatedAt: NOW - 3600000, netReturnPct: -1.2, verdict: "loss" } }) },
    { type: "signal-rejected", at: NOW - 6 * 3600000, symbol: "ADA", reason: "Risico", quote: { bid: 99, ask: 100, at: NOW - 6 * 3600000 },
      botReview: review("signal-rejected", "ADA", support(["chief", "scout"]), support(["risk"]),
        { outcome: { status: "rejected-check", horizonMs: 4 * 3600000, evaluatedAt: NOW - 2 * 3600000, netReturnPct: 1.1, verdict: "win" } }) }
  ];
  const linked = linkReviewOutcomes(events);
  assert.equal(linked.get(events[0]).status, "closed");
  assert.equal(linked.get(events[0]).verdict, "win");
  assert.equal(linked.get(events[1]).net, 0.24, "earlier lifecycle events show the same trade result");
  const summary = summarizeReviewOutcomes(events);
  assert.equal(summary.counts.closed, 1);
  assert.equal(summary.counts.rejected, 2);
  const byId = (id) => summary.bots.find((bot) => bot.id === id);
  assert.deepEqual(byId("chief").supported, { n: 3, right: 2, wrong: 1, neutral: 0 });
  assert.deepEqual(byId("scout").supported, { n: 3, right: 2, wrong: 1, neutral: 0 });
  assert.deepEqual(byId("rug").supported, { n: 1, right: 1, wrong: 0, neutral: 0 });
  assert.deepEqual(byId("risk").blocked, { n: 2, right: 1, wrong: 1, neutral: 0 });
  assert.equal(summary.bots.some((bot) => bot.id === "exit"), false, "EXIT closes a trade and is not a prediction");
});

test("a rejected signal is checked once after four hours and keeps that result", () => {
  const event = { type: "signal-rejected", at: NOW, symbol: "SOL", reason: "Risico", quote: { bid: 99, ask: 100, at: NOW },
    botReview: { version: 1, eventType: "signal-rejected", symbol: "SOL", at: NOW,
      supporters: [{ id: "chief", name: "CHIEF", reason: "reden" }], blockers: [{ id: "risk", name: "RISK", reason: "Risico" }], notEvaluated: ["WHALE", "SIGNAL"] } };
  const marketAt = (bid, at) => ({ quotes: { SOL: { bid, ask: bid + 1, at } } });
  const events = [event];
  assert.equal(resolveReviewOutcomes(events, marketAt(97, NOW + 3 * 3600000), NOW + 3 * 3600000), false);
  assert.equal(event.botReview.outcome, undefined, "nothing is scored before the horizon");
  const due = NOW + 4 * 3600000 + 60000;
  assert.equal(resolveReviewOutcomes(events, marketAt(97, due), due), true);
  assert.equal(event.botReview.outcome.status, "rejected-check");
  assert.equal(event.botReview.outcome.verdict, "loss");
  assert.ok(event.botReview.outcome.netReturnPct < 0);
  assert.equal(resolveReviewOutcomes(events, marketAt(120, NOW + 5 * 3600000), NOW + 5 * 3600000), false, "the first result is kept");

  const late = { ...event, at: NOW + 100, quote: { bid: 99, ask: 100, at: NOW + 100 }, botReview: { ...event.botReview, outcome: undefined } };
  const tooLate = NOW + 100 + 4 * 3600000 + 2 * 3600000;
  assert.equal(resolveReviewOutcomes([late], marketAt(97, tooLate), tooLate), true);
  assert.equal(late.botReview.outcome.status, "unavailable", "a very late check does not pretend to be the 4-hour price");
  assert.equal(summarizeReviewOutcomes([late]).counts.rejected, 0);

  const old = [{ type: "signal-rejected", at: NOW, symbol: "ETH", reason: "oud",
    botReview: { version: 1, eventType: "signal-rejected", symbol: "ETH", at: NOW, supporters: [], blockers: [{ id: "risk", name: "RISK", reason: "oud" }], notEvaluated: [] } }];
  assert.equal(summarizeReviewOutcomes(old).counts.rejectedUncheckable, 1, "old rejected signals without a stored quote are not invented");
  assert.equal(summarizeReviewOutcomes(old).bots.every((bot) => !bot.supported.n && !bot.blocked.n), true);
});

test("history without a stored review is left empty instead of invented", () => {
  const events = [{ type: "closed", at: NOW - 5000, symbol: "BTC", net: 0.1, reason: "target" }];
  attachTradeReviews(events, events, market(), {}, NOW);
  assert.equal(events[0].botReview, undefined);
  assert.deepEqual(events, [{ type: "closed", at: NOW - 5000, symbol: "BTC", net: 0.1, reason: "target" }]);
});