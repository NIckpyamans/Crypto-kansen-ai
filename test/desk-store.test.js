import test from "node:test";
import assert from "node:assert/strict";
import { budgetMock } from "./budget-mock.js";
import { redisTestCommand } from "./redis-test-client.js";
import { readDeskContext, writeSource } from "../lib/store.js";

const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
const SOURCE_PREFIX = "crypto-kansen-ai:sources:v1:";
const state = { mode: "paper", initialCash: 5, cash: 5, position: null, pending: null, events: [] };
const inbox = { version: 1, updatedAt: 1, signals: [{ symbol: "SOL" }], seen: [] };
const journal = { version: 1, updatedAt: 2, entries: [{ agentId: "scout", text: "Kans gezien", evidence: "volume: €8,0 mln" }], last: {}, recent: {} };
const track = { version: 1, updatedAt: 3, pending: [], stats: { scout: { "1h": { RISK_ON: { n: 1, hits: 1, sumReturnPct: 1 } } } }, last: {}, recent: {} };
const notifications = { version: 1, updatedAt: 4, initialized: true, items: [{ id: "scout_chance|SOL|5", kind: "scout_chance", tone: "positive", title: "Nieuwe SCOUT-kans: SOL/EUR", text: "Kans gezien", symbol: "SOL", at: 5 }], last: {}, recent: {}, seenOpenedAt: null, seenClosedAt: null };
const advice = { version: 1, updatedAt: 6, points: [{ at: 6, verdict: "WACHT", side: null, symbol: "SOL", score: 50, confidence: 10 }], last: { key: "WACHT||SOL", at: 6 } };
const scoreboard = { version: 1, updatedAt: 7, pending: [], stats: { advice: { KOOP: { "1h": { n: 1, sumReturnPct: 2.5, good: 1, bad: 0 } } }, team: {} }, last: {}, recent: [] };
const regiePortfolio = { version: 1, initialCash: 50, cash: 50, realized: 0, wins: 0, losses: 0, position: null, trades: [], updatedAt: 8 };

async function withRedisEnv(fetchImpl) {
  const original = { fetch: globalThis.fetch, url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test";
  globalThis.fetch = fetchImpl;
  return async () => {
    globalThis.fetch = original.fetch;
    if (original.url === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = original.url;
    if (original.token === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = original.token;
  };
}

test("the combined desk read returns ledger, inbox, journal, track record, notifications, advice, scoreboard, REGIE portfolio and meter", async () => {
  const db = new Map([[STATE_KEY, JSON.stringify(state)], [`${SOURCE_PREFIX}signals-inbox`, JSON.stringify(inbox)],
    [`${SOURCE_PREFIX}agent-journal`, JSON.stringify(journal)], [`${SOURCE_PREFIX}agent-track-record`, JSON.stringify(track)],
    [`${SOURCE_PREFIX}agent-notifications`, JSON.stringify(notifications)], [`${SOURCE_PREFIX}agent-advice`, JSON.stringify(advice)],
    [`${SOURCE_PREFIX}advice-scoreboard`, JSON.stringify(scoreboard)], [`${SOURCE_PREFIX}regie-portfolio`, JSON.stringify(regiePortfolio)]]);
  const restore = await withRedisEnv(async (url, options) => {
    const parts = JSON.parse(options.body);
    const budget = budgetMock(parts, db);
    if (budget) return { ok: true, json: async () => budget };
    if (parts[0] === "SET") { db.set(parts[1], parts[2]); return { ok: true, json: async () => ({ result: "OK" }) }; }
    throw Error(`unexpected_command:${parts[0]}`);
  });
  try {
    const context = await readDeskContext();
    assert.deepEqual(context.state, state);
    assert.deepEqual(context.inbox, inbox);
    assert.deepEqual(context.journal, journal);
    assert.deepEqual(context.trackRecord, track);
    assert.deepEqual(context.notifications, notifications);
    assert.deepEqual(context.advice, advice);
    assert.deepEqual(context.scoreboard, scoreboard);
    assert.deepEqual(context.regiePortfolio, regiePortfolio);
    assert.equal(context.budget.lane, "sources");
    assert.equal(context.budget.commands, 4);
    const updated = { ...journal, entries: [...journal.entries, { agentId: "sniper", text: "Setup klaar" }], updatedAt: 9 };
    await writeSource("agent-journal", updated);
    const updatedNotifications = { ...notifications, updatedAt: 10, items: [...notifications.items, { ...notifications.items[0], id: "risk_cleared|markt|10", kind: "risk_cleared", at: 10 }] };
    await writeSource("agent-notifications", updatedNotifications);
    const updatedAdvice = { ...advice, updatedAt: 11, points: [...advice.points, { at: 11, verdict: "KOOP", side: "buy", symbol: "SOL", score: 72, confidence: 60 }] };
    await writeSource("agent-advice", updatedAdvice);
    const updatedScoreboard = { ...scoreboard, updatedAt: 12, recent: [{ group: "advice", key: "KOOP", symbol: "SOL", direction: "up", at: 8, returns: { "15m": 0.4 } }] };
    await writeSource("advice-scoreboard", updatedScoreboard);
    const updatedRegie = { ...regiePortfolio, updatedAt: 13, wins: 1, realized: 0.4 };
    await writeSource("regie-portfolio", updatedRegie);
    const next = await readDeskContext();
    assert.deepEqual(next.journal, updated);
    assert.deepEqual(next.trackRecord, track);
    assert.deepEqual(next.notifications, updatedNotifications);
    assert.deepEqual(next.advice, updatedAdvice);
    assert.deepEqual(next.scoreboard, updatedScoreboard);
    assert.deepEqual(next.regiePortfolio, updatedRegie);
    db.clear();
    const missing = await readDeskContext();
    assert.equal(missing.state, null);
    assert.equal(missing.journal, null);
    assert.equal(missing.trackRecord, null);
    assert.equal(missing.notifications, null);
    assert.equal(missing.advice, null);
    assert.equal(missing.scoreboard, null);
    assert.equal(missing.regiePortfolio, null);
  } finally {
    await restore();
  }
});

test("real Redis: the desk context round-trips eight sources and its meter",
  { skip: !process.env.REDIS_TEST_PORT }, async () => {
    const restore = await withRedisEnv(async (url, options) => {
      assert.equal(url, "https://redis.test");
      const parts = JSON.parse(options.body);
      return { ok: true, json: async () => ({ result: await redisTestCommand(parts) }) };
    });
    try {
      await redisTestCommand(["FLUSHDB"]);
      await redisTestCommand(["SET", STATE_KEY, JSON.stringify(state)]);
      await writeSource("signals-inbox", inbox);
      await writeSource("agent-journal", journal);
      await writeSource("agent-track-record", track);
      await writeSource("agent-notifications", notifications);
      await writeSource("agent-advice", advice);
      await writeSource("advice-scoreboard", scoreboard);
      await writeSource("regie-portfolio", regiePortfolio);
      const first = await readDeskContext();
      assert.deepEqual(first.state, state);
      assert.deepEqual(first.inbox, inbox);
      assert.deepEqual(first.journal, journal);
      assert.deepEqual(first.trackRecord, track);
      assert.deepEqual(first.notifications, notifications);
      assert.deepEqual(first.advice, advice);
      assert.deepEqual(first.scoreboard, scoreboard);
      assert.deepEqual(first.regiePortfolio, regiePortfolio);
      assert.equal(first.budget.lane, "sources");
      assert.equal(first.budget.limitBytes, 40000000);
      assert.ok(first.budget.bytes > 0);
      assert.ok(first.budget.commands > 0);
      const updatedJournal = { ...journal, entries: [...journal.entries, { agentId: "whale", text: "Kopers zwaarder" }], updatedAt: 10 };
      const updatedTrack = { ...track, pending: [{ agentId: "scout", kind: "KANS", symbol: "SOL", direction: "up", price: 54, at: 11, regime: "RISK_ON", due: { "1h": 12 } }], updatedAt: 11 };
      const updatedNotifications = { ...notifications, updatedAt: 23, items: [{ ...notifications.items[0], id: "risk_cleared|markt|23", kind: "risk_cleared", at: 23 }] };
      const updatedScoreboard = { ...scoreboard, updatedAt: 24 };
      await writeSource("agent-journal", updatedJournal);
      await writeSource("agent-track-record", updatedTrack);
      await writeSource("agent-notifications", updatedNotifications);
      await writeSource("advice-scoreboard", updatedScoreboard);
      const updatedRegie = { ...regiePortfolio, updatedAt: 25 };
      await writeSource("regie-portfolio", updatedRegie);
      const second = await readDeskContext();
      assert.deepEqual(second.state, state);
      assert.deepEqual(second.inbox, inbox);
      assert.deepEqual(second.journal, updatedJournal);
      assert.deepEqual(second.trackRecord, updatedTrack);
      assert.deepEqual(second.notifications, updatedNotifications);
      assert.deepEqual(second.scoreboard, updatedScoreboard);
      assert.deepEqual(second.regiePortfolio, updatedRegie);
      assert.ok(second.budget.bytes > first.budget.bytes, "the meter records the new writes");
      assert.equal(second.budget.lane, "sources");
      await redisTestCommand(["DEL", STATE_KEY, `${SOURCE_PREFIX}signals-inbox`, `${SOURCE_PREFIX}agent-journal`, `${SOURCE_PREFIX}agent-track-record`, `${SOURCE_PREFIX}agent-notifications`, `${SOURCE_PREFIX}agent-advice`, `${SOURCE_PREFIX}advice-scoreboard`, `${SOURCE_PREFIX}regie-portfolio`]);
      const cleared = await readDeskContext();
      assert.equal(cleared.state, null);
      assert.equal(cleared.inbox, null);
      assert.equal(cleared.journal, null);
      assert.equal(cleared.trackRecord, null);
      assert.equal(cleared.notifications, null);
      assert.equal(cleared.advice, null);
      assert.equal(cleared.scoreboard, null);
      assert.equal(cleared.regiePortfolio, null);
    } finally {
      await restore();
    }
  });
