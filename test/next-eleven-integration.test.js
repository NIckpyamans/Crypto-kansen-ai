import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENTS, AGENT_DATA_SOURCES, agentFlow } from "../lib/agents.js";
import { liveEntryGuard } from "../lib/live-entry-guard.js";
import { liveCaps } from "../lib/live.js";
import { buildDeskExtras } from "../lib/desk-extras.js";
import { advancePaperTrial } from "../lib/engine.js";
import { initialLedger } from "../lib/paper.js";
import { decodeStoredJson } from "../lib/store.js";
import { STATE_KEY, withCronFixture } from "./cron-harness.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const frame = { available: true, close: 101, ema20: 100, ema50: 99, bullish: true, rsi: 58 };
const technical = { available: true, aligned: true, structure: true, volumeConfirmed: true, fiveMinute: frame, fifteenMinute: frame, oneHour: frame, fourHour: frame, oneDay: frame };
const position = { symbol: "SOL", entry: 100, stop: 99, target: 105, allocation: 5 };

function candles(count, start = 100, step = 0) {
  return Array.from({ length: count }, (_, index) => {
    const close = start + index * step;
    return { timestamp: NOW - (count - index) * 300000, open: close - 0.2, high: close + 0.5, low: close - 0.5, close };
  });
}

test("live-entry guard blocks a stale quote, negative expected value and an enabled volatility spike without selling", () => {
  const losing = Array.from({ length: 50 }, (_, i) => ({ type: "closed", at: 1000 + i, net: -0.2 }));
  const freshQuote = { bid: 100, ask: 100.1, timestamp: NOW };
  const stale = liveEntryGuard({ state: { events: [] }, position, market: { quotes: { SOL: { ...freshQuote, timestamp: NOW - 10 * 60000 } } }, symbol: "SOL", allocation: 5, env: {}, now: NOW });
  assert.ok(stale.blockers.some((blocker) => blocker.code === "data_trust_quote"));
  const negative = liveEntryGuard({ state: { events: losing }, position, market: { quotes: { SOL: freshQuote } }, symbol: "SOL", allocation: 5, env: {}, now: NOW });
  assert.ok(negative.blockers.some((blocker) => blocker.code === "negative_expected_value"));
  const btc = [{ timestamp: NOW - 300000, open: 100, high: 101, low: 99, close: 100 }, { timestamp: NOW, open: 100, high: 100, low: 88, close: 89 }];
  const market = { quotes: { SOL: freshQuote }, tracked: { SOL: { candles: candles(20) }, BTC: { candles: btc } } };
  const paperOnly = liveEntryGuard({ state: { events: [] }, position, market, symbol: "SOL", allocation: 5, env: {}, now: NOW });
  assert.equal(paperOnly.blockers.some((blocker) => blocker.code === "volatility_spike"), false);
  assert.ok(paperOnly.warnings.some((warning) => warning.code === "volatility_spike"));
  const liveBrake = liveEntryGuard({ state: { events: [] }, position, market, symbol: "SOL", allocation: 5, env: { LIVE_VOLATILITY_BRAKE: "1" }, now: NOW });
  assert.ok(liveBrake.blockers.some((blocker) => blocker.code === "volatility_spike"));
});

test("liveCaps applies finite runtime overrides and ignores invalid values", () => {
  assert.equal(liveCaps({}, { maxOrderEur: 2, dailyLossEur: 1.5 }).maxOrderEur, 2);
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: "10" }, { maxOrderEur: 2 }).maxOrderEur, 2);
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: "10" }, { maxOrderEur: "x" }).maxOrderEur, 10);
  assert.equal(liveCaps({}, null).recoveryPauseHours, 24);
});

test("desk extras returns all eleven analysis blocks from one read-only call", () => {
  const ledger = { ...initialLedger(), startedAt: NOW - 86400000, events: [] };
  const portfolio = { initialCash: 50, equity: 50, netPnl: 0, roiPct: 0, wins: 0, losses: 0, curve: [], position: null, pending: null };
  const extras = buildDeskExtras({
    ledger, context: { notifications: { items: [] }, advice: null }, portfolio, advice: null, agents: [],
    selected: "BTC", quote: { bid: 100, ask: 100.1, timestamp: NOW }, health: { tickersOk: true, candlesOk: true, orderBookOk: true },
    externalCheck: { status: "consistent", differencePercent: 0.01, source: "Kraken" },
    orderBook: { available: true, spreadPct: 0.05 }, benchmarkCandles: { BTC: candles(2, 100, 2) }, now: NOW
  });
  for (const key of ["dataTrust", "expectedValue", "adviceSensitivity", "adviceLifecycle", "leaderboard", "weeklyReport",
    "alertQuality", "stressTest", "volatilityBrake", "decisionEvidence", "ruleReplay", "ownerActions"]) {
    assert.ok(extras[key] && typeof extras[key] === "object", `${key} is present`);
  }
  assert.equal(extras.dataTrust.status, "ok");
  assert.equal(extras.advice, null);
  assert.ok(extras.leaderboard.benchmarks.cashPct === 0);
  assert.ok(Array.isArray(extras.weeklyReport.sections));
});

test("brain source links come from each bot definition and match its evaluate inputs", () => {
  const source = readFileSync(new URL("../lib/agents.js", import.meta.url), "utf8");
  const fns = { chief: "evaluateChief", scout: "evaluateScout", rug: "evaluateRug", whale: "evaluateWhale", sniper: "evaluateSniper",
    risk: "evaluateRisk", exit: "evaluateExit", shill: "evaluateShill", signal: "evaluateSignal", journal: "evaluateJournal" };
  const covered = new Set(AGENT_DATA_SOURCES.flatMap((group) => group.keys));
  const usedAll = new Set();
  for (const agent of AGENTS) {
    const name = fns[agent.id];
    assert.ok(name, `${agent.id} has an evaluate function`);
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    const tail = source.slice(start);
    const next = /\n(?:export )?function /.exec(tail.slice(1));
    const body = next ? tail.slice(0, next.index + 1) : tail;
    const used = [...new Set([...body.matchAll(/\bctx\.([A-Za-z0-9_]+)/g)].map((match) => match[1]))].sort();
    assert.deepEqual([...agent.inputs].sort(), used, `${agent.id} inputs match its evaluate function`);
    for (const key of agent.inputs) { assert.ok(covered.has(key), `${key} belongs to a visual source group`); usedAll.add(key); }
  }
  assert.deepEqual([...usedAll].sort(), [...covered].sort());
  const flow = agentFlow(AGENTS);
  assert.equal(flow.length, 10);
  const sourcesOf = (id) => flow.find((bot) => bot.id === id).sources;
  assert.deepEqual(sourcesOf("chief"), ["koersen", "kaarsen", "papier"]);
  assert.deepEqual(sourcesOf("signal"), ["koersen", "signalen"]);
  assert.deepEqual(sourcesOf("journal"), ["koersen", "papier", "journaal"]);
  assert.ok(flow.every((bot) => bot.sources.length > 0 && !bot.sources.includes("datapoort")));
});

test("the paper engine does not publish a new entry while the data port blocks the quote", () => {
  const candidate = { symbol: "SOL", confirmed: true, momentumAligned: true, verticalMove: false, technical,
    externalCheck: { status: "consistent" }, entryRule: { action: "allow", reason: "volume-breakout" }, plan: { valid: true },
    quote: { symbol: "SOL", bid: 100, ask: 100.1, at: NOW } };
  const state = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 86400000, cash: 5, cadence: { ready: true, lastAt: NOW, streak: 12 } };
  const market = { regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: "paper-entry-v1", candidates: [candidate],
    quotes: { SOL: { symbol: "SOL", bid: 100, ask: 100.1, at: NOW - 10 * 60000 } },
    tracked: { SOL: { technical, externalCheck: { status: "consistent" } } }, universe: { decisions: [{ symbol: "SOL", reasons: [] }] } };
  const next = advancePaperTrial(state, market, NOW);
  assert.equal(next.events.some((event) => event.type === "published"), false);
  assert.equal(next.position, null);
  assert.equal(next.pending, null);
});

test("the cron stores volatility-brake observations and decision evidence in the existing ledger", async () => {
  const db = new Map([[STATE_KEY, JSON.stringify({ ...initialLedger(), startedAt: Date.now() - 3600000 })]]);
  await withCronFixture({ db }, async ({ run }) => {
    const { code, body } = await run();
    assert.equal(code, 200);
    assert.equal(body.mode, "paper");
    const cold = {};
    for (const [key, value] of db) {
      if (key === STATE_KEY + ':cold' || key.startsWith(STATE_KEY + ':cold:')) Object.assign(cold, decodeStoredJson(value));
    }
    const saved = { ...decodeStoredJson(db.get(STATE_KEY)), ...cold };
    assert.ok(saved.volatilityBrake && typeof saved.volatilityBrake === "object");
    assert.ok(saved.decisionEvidence && Array.isArray(saved.decisionEvidence.items));
  });
});
