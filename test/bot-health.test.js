import test from "node:test";
import assert from "node:assert/strict";
import { BOT_HEALTH_LIMITS, buildBotHealth } from "../lib/bot-health.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MIN = 60000, HOUR = 3600000;
const agent = (id, extra = {}) => ({ id, name: id.toUpperCase(), status: "OK", verdict: "WACHT", headline: `${id} wacht`, at: new Date(NOW).toISOString(), ...extra });
const market = (extra = {}) => ({ market: { tickerAt: NOW - MIN, fetchedAt: NOW - MIN, candlesOk: true, failedCandles: 0, candleCount: 40, ...extra } });

test("fresh bots without journal history are healthy", () => {
  const result = buildBotHealth({ agents: [agent("chief"), agent("scout")], journal: { entries: [] }, health: market(), now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.warningCount, 0);
  assert.equal(result.bots.length, 2);
  for (const bot of result.bots) {
    assert.equal(bot.status, "ok");
    assert.equal(bot.label, "gezond");
    assert.equal(bot.lastDecisionAt, NOW);
    assert.equal(bot.sameForMs, 0);
    assert.equal(bot.dataAgeMs, MIN);
    assert.equal(bot.missingCandles, 0);
    assert.deepEqual(bot.issues, []);
  }
});

test("a bot that gives the same verdict for four hours gets a warning", () => {
  const journal = { entries: [{ at: NOW - 4 * HOUR, agentId: "chief", text: "CHIEF wacht" }], last: { chief: { at: NOW - 4 * HOUR, verdict: "WACHT" }, scout: { at: NOW - 10 * MIN, verdict: "KANS" } } };
  const result = buildBotHealth({ agents: [agent("chief"), agent("scout")], journal, health: market(), now: NOW });
  const chief = result.bots.find((bot) => bot.id === "chief");
  const scout = result.bots.find((bot) => bot.id === "scout");
  assert.equal(chief.status, "warning");
  assert.equal(chief.label, "let op");
  assert.equal(chief.sameForMs, 4 * HOUR);
  assert.equal(chief.lastDecisionAt, NOW - 4 * HOUR);
  assert.ok(chief.issues.some((issue) => issue.code === "same_verdict_long" && /zegt al 4 uur hetzelfde/.test(issue.text)));
  assert.equal(scout.status, "ok");
  assert.equal(scout.sameForMs, 10 * MIN);
  assert.equal(result.ok, false);
  assert.equal(result.warningCount, 1);
});

test("missing candles and stale market data are reported per bot", () => {
  const stale = buildBotHealth({ agents: [agent("whale")], journal: { entries: [] }, health: market({ tickerAt: NOW - 20 * MIN }), now: NOW });
  assert.equal(stale.bots[0].status, "stale");
  assert.equal(stale.bots[0].label, "data verouderd");
  assert.equal(stale.bots[0].dataAgeMs, 20 * MIN);
  assert.ok(stale.bots[0].issues.some((issue) => issue.code === "data_stale" && /20 min/.test(issue.text)));

  const candles = buildBotHealth({ agents: [agent("sniper")], journal: { entries: [] }, health: market({ candlesOk: false, failedCandles: 3 }), now: NOW });
  assert.equal(candles.bots[0].status, "warning");
  assert.equal(candles.bots[0].missingCandles, 3);
  assert.ok(candles.bots[0].issues.some((issue) => issue.code === "candles_missing" && /3 reeks/.test(issue.text)));

  const noCandlesFlag = buildBotHealth({ agents: [agent("sniper")], journal: { entries: [] }, health: market({ candlesOk: false, failedCandles: 0 }), now: NOW });
  assert.ok(noCandlesFlag.bots[0].issues.some((issue) => issue.code === "candles_missing"));
  assert.equal(noCandlesFlag.bots[0].missingCandles, 0);
});

test("a silent bot is detected from an old snapshot or an old journal line", () => {
  const noJournal = buildBotHealth({ agents: [agent("journal", { at: new Date(NOW - 45 * MIN).toISOString() })], journal: { entries: [] }, health: market(), now: NOW });
  assert.equal(noJournal.bots[0].status, "silent");
  assert.equal(noJournal.bots[0].label, "stil");
  assert.ok(noJournal.bots[0].issues.some((issue) => issue.code === "silent" && /Geen journaalregel/.test(issue.text)));
  assert.equal(noJournal.ok, false);

  const oldJournal = buildBotHealth({ agents: [agent("scout")], journal: { entries: [{ at: NOW - 25 * HOUR, agentId: "scout", text: "oud" }] }, health: market(), now: NOW });
  assert.equal(oldJournal.bots[0].status, "silent");
  assert.ok(oldJournal.bots[0].issues.some((issue) => issue.code === "silent" && /journaalregel/.test(issue.text)));
  assert.ok(oldJournal.bots[0].issues.some((issue) => issue.code === "same_verdict_long" && /25 uur/.test(issue.text)));

  const freshJournal = buildBotHealth({ agents: [agent("scout", { at: new Date(NOW - 2 * HOUR).toISOString() })], journal: { entries: [{ at: NOW - 2 * HOUR, agentId: "scout", text: "kans" }] }, health: market(), now: NOW });
  assert.equal(freshJournal.bots[0].status, "ok", "a journal line under 24 hours old means the bot is not silent");
});

test("missing or malformed input is handled without false warnings", () => {
  assert.deepEqual(buildBotHealth(), { ok: true, warningCount: 0, bots: [] });
  const noHealth = buildBotHealth({ agents: [agent("risk")], journal: null, health: null, now: NOW });
  assert.equal(noHealth.bots[0].status, "ok");
  assert.equal(noHealth.bots[0].dataAgeMs, null);
  assert.equal(noHealth.bots[0].missingCandles, 0);
  const rawMarket = buildBotHealth({ agents: [agent("risk")], health: { tickerAt: NOW - 30 * MIN, candlesOk: true, failedCandles: 0 }, now: NOW });
  assert.equal(rawMarket.bots[0].status, "stale");
  const badAgent = buildBotHealth({ agents: [null, { id: "risk", name: "RISK", at: "geen datum" }], journal: { entries: [{ at: "x", agentId: "risk" }], last: null }, health: {}, now: NOW });
  assert.equal(badAgent.bots.length, 1);
  assert.equal(badAgent.bots[0].lastDecisionAt, null);
  assert.equal(badAgent.bots[0].sameForMs, null);
  assert.equal(badAgent.bots[0].status, "ok");
  assert.equal(BOT_HEALTH_LIMITS.dataStaleMs, 15 * MIN);
});
