import test from "node:test";
import assert from "node:assert/strict";
import { buildConsensus } from "../lib/consensus.js";
import { normalizeTrackRecord, summarizeTrackRecord, updateTrackRecord } from "../lib/track-record.js";
import { budgetSnapshot, marketHealth, runDeskSelfCheck } from "../lib/desk-health.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const HOUR = 3600000;

function bot(id, name, verdict, status = "OK", extra = {}) {
  return { id, name, role: "Test", color: "#60a5fa", character: "Test", verdict, status, tone: "neutral",
    headline: `${name} ${verdict}`, summary: "", findings: [], symbol: null, ...extra };
}

function healthy() {
  return [
    bot("chief", "CHIEF", "RISK_ON"), bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }),
    bot("rug", "RUG", "SCHOON"), bot("whale", "WHALE", "BID_HEAVY", "READING", { symbol: "SOL" }),
    bot("sniper", "SNIPER", "SETUP_KLAAR", "READY", { symbol: "SOL" }), bot("risk", "RISK", "BINNEN_GRENS"),
    bot("exit", "EXIT", "GEEN_POSITIE", "IDLE"), bot("shill", "SHILL", "GEEN_HYPE", "CALM"),
    bot("signal", "SIGNAL", "WEBHOOK_UIT", "IDLE"), bot("journal", "JOURNAL", "VASTGELEGD", "RECORDING")
  ];
}
const replace = (agents, id, fields) => agents.map((agent) => agent.id === id ? { ...agent, ...fields } : agent);

test("the desk consensus confirms a clean setup and lists support", () => {
  const consensus = buildConsensus(healthy(), { selected: "SOL" });
  assert.equal(consensus.verdict, "CONFIRMED");
  assert.equal(consensus.tone, "positive");
  assert.match(consensus.title, /SOL\/EUR/);
  assert.ok(consensus.counts.support >= 5);
  assert.ok(consensus.sides.some((side) => side.agentId === "sniper" && side.stance === "support"));
  assert.ok(consensus.sides.some((side) => side.agentId === "risk" && side.stance === "support"));
  assert.equal(consensus.conflicts.length, 0);
  assert.match(consensus.nextStep, /paperbot/i);
});

test("RISK veto blocks the conclusion and shows the first concrete repair step", () => {
  let agents = replace(healthy(), "risk", { verdict: "VETO", status: "VETO", headline: "Nieuwe instap geblokkeerd: papierregister niet leesbaar.",
    nextSteps: ["Koppel Upstash Redis in Vercel (UPSTASH_REDIS_REST_URL en UPSTASH_REDIS_REST_TOKEN)."] });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "BLOCKED");
  assert.equal(consensus.tone, "warning");
  assert.match(consensus.title, /papierregister niet leesbaar/);
  assert.match(consensus.nextStep, /Upstash Redis/);
  assert.ok(consensus.conflicts.some((item) => item.bots.includes("scout") && item.bots.includes("risk")));
  assert.ok(consensus.conflicts.some((item) => item.bots.includes("sniper") && item.bots.includes("risk")));
  assert.ok(consensus.counts.block >= 1);
});

test("a SCOUT chance without confirmation stays in research and names SNIPER", () => {
  let agents = replace(healthy(), "sniper", { verdict: "WACHTEN", status: "WAITING",
    headline: "Nog wachten: geen bevestigde uitbraak of retest." });
  agents = replace(agents, "rug", { verdict: "SCHOON" });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "RESEARCH");
  assert.match(consensus.title, /Kans in onderzoek: SOL\/EUR/);
  assert.match(consensus.summary, /SNIPER/);
  assert.match(consensus.nextStep, /SNIPER/);
});

test("hype blocks a technical setup and the disagreement is explicit", () => {
  let agents = replace(healthy(), "shill", { verdict: "HYPE_ALERT", status: "HYPE_ALERT", tone: "warning",
    symbol: "SOL", headline: "Hype-alarm: SOL/EUR staat +12,00% in 24 uur. Niet najagen." });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "CAUTION");
  assert.match(consensus.summary, /SHILL/);
  assert.ok(consensus.conflicts.some((item) => item.bots.includes("sniper") && item.bots.includes("shill")));
  assert.ok(consensus.sides.some((side) => side.agentId === "shill" && side.stance === "block"));
});

test("a quiet desk waits and EXIT or a broken signal chain raises an alert", () => {
  let quiet = replace(healthy(), "scout", { verdict: "GEEN_KANS", status: "SCANNING" });
  quiet = replace(quiet, "sniper", { verdict: "WACHTEN", status: "WAITING", headline: "Nog wachten: volume onder 1,5× gemiddelde." });
  const waiting = buildConsensus(quiet, { selected: "SOL" });
  assert.equal(waiting.verdict, "WAIT");
  assert.match(waiting.title, /Geen bevestigde instap voor SOL\/EUR/);

  const exitAlert = buildConsensus(replace(healthy(), "exit", { verdict: "STOP_ZONE", status: "ALERT",
    headline: "SOL/EUR: biedprijs €49,00 ligt op of onder de stop €49,20." }), { selected: "SOL" });
  assert.equal(exitAlert.verdict, "ALERT");
  assert.equal(exitAlert.tone, "negative");
  assert.match(exitAlert.title, /op of onder de stop/);

  const broken = buildConsensus(replace(healthy(), "signal", { verdict: "KETEN_GEBROKEN", status: "ALERT" }), { selected: "SOL" });
  assert.equal(broken.verdict, "ALERT");
  assert.match(broken.title, /Logboek gebroken/);
});

const quote = (mid, stale = false) => ({ mid, stale });

test("the track record captures calls once, resolves 1h, 4h and 24h and summarises per regime", () => {
  const quotes = new Map([["SOL", quote(100)]]);
  const agents = [bot("chief", "CHIEF", "RISK_ON"), bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }),
    bot("sniper", "SNIPER", "SETUP_KLAAR", "READY", { symbol: "SOL" }),
    bot("whale", "WHALE", "BID_HEAVY", "READING", { symbol: "SOL" })];
  const first = updateTrackRecord(null, { agents, quotes, now: NOW });
  assert.equal(first.changed, true);
  assert.equal(first.newCalls.length, 3);
  assert.equal(first.trackRecord.pending.length, 3);
  assert.deepEqual(first.newCalls.map((call) => call.agentId), ["scout", "sniper", "whale"]);
  assert.ok(first.newCalls.every((call) => call.regime === "RISK_ON" && call.price === 100 && call.direction === "up"));

  const again = updateTrackRecord(first.trackRecord, { agents, quotes, now: NOW + 20000 });
  assert.equal(again.changed, false, "a call that stays active is not recorded twice");
  assert.equal(again.newCalls.length, 0);

  quotes.set("SOL", quote(101));
  const oneHour = updateTrackRecord(again.trackRecord, { agents, quotes, now: NOW + HOUR });
  assert.equal(oneHour.resolved.length, 3);
  assert.ok(oneHour.resolved.every((row) => row.horizon === "1h" && row.hit && row.returnPct === 1));
  assert.equal(oneHour.trackRecord.pending.length, 3, "4h and 24h remain open");
  const stats = oneHour.trackRecord.stats;
  assert.deepEqual(stats.scout["1h"].RISK_ON, { n: 1, hits: 1, sumReturnPct: 1 });
  assert.equal(stats.whale["1h"].RISK_ON.n, 1);

  quotes.set("SOL", quote(99));
  const fourHours = updateTrackRecord(oneHour.trackRecord, { agents, quotes, now: NOW + 4 * HOUR });
  assert.equal(fourHours.resolved.length, 3);
  assert.ok(fourHours.resolved.every((row) => row.horizon === "4h" && !row.hit && row.returnPct === -1));
  quotes.set("SOL", quote(102));
  const day = updateTrackRecord(fourHours.trackRecord, { agents, quotes, now: NOW + 24 * HOUR });
  assert.equal(day.resolved.length, 3);
  assert.equal(day.trackRecord.pending.length, 0, "all horizons are resolved");

  const summary = summarizeTrackRecord(day.trackRecord);
  assert.equal(summary.pending, 0);
  assert.equal(summary.minimumSample, 5);
  const scout = summary.bots.find((entry) => entry.agentId === "scout");
  assert.deepEqual(scout.horizons["1h"].all, { n: 1, hits: 1, hitRate: 100, avgReturnPct: 1 });
  assert.deepEqual(scout.horizons["4h"].all, { n: 1, hits: 0, hitRate: 0, avgReturnPct: -1 });
  assert.deepEqual(scout.horizons["24h"].all, { n: 1, hits: 1, hitRate: 100, avgReturnPct: 2 });
  assert.equal(scout.horizons["1h"].regimes.RISK_ON.n, 1);
  assert.equal(scout.horizons["1h"].regimes.RISK_OFF, undefined);
  assert.equal(summary.bots.length, 5);
});

test("warnings and ask-heavy books are scored as down calls, with regime and cooldown", () => {
  const quotes = new Map([["SOL", quote(100)]]);
  const downAgents = [bot("chief", "CHIEF", "RISK_OFF"), bot("shill", "SHILL", "HYPE_ALERT", "HYPE_ALERT", { symbol: "SOL" }),
    bot("rug", "RUG", "LET_OP", "ALERT", { symbol: "SOL" }), bot("whale", "WHALE", "ASK_HEAVY", "READING", { symbol: "SOL" })];
  const record = updateTrackRecord(null, { agents: downAgents, quotes, now: NOW });
  assert.equal(record.newCalls.length, 3);
  assert.ok(record.newCalls.every((call) => call.direction === "down" && call.regime === "RISK_OFF"));
  quotes.set("SOL", quote(98));
  const result = updateTrackRecord(record.trackRecord, { agents: downAgents, quotes, now: NOW + HOUR });
  assert.ok(result.resolved.every((row) => row.hit && row.returnPct === -2));
  assert.deepEqual(result.trackRecord.stats.shill["1h"].RISK_OFF, { n: 1, hits: 1, sumReturnPct: -2 });

  const scoutOn = [bot("chief", "CHIEF", "NEUTRAAL"), bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" })];
  const scoutOff = [bot("chief", "CHIEF", "NEUTRAAL"), bot("scout", "SCOUT", "GEEN_KANS", "SCANNING")];
  const start = updateTrackRecord(null, { agents: scoutOn, quotes, now: NOW });
  const ended = updateTrackRecord(start.trackRecord, { agents: scoutOff, quotes, now: NOW + 30000 });
  assert.equal(ended.changed, true);
  const returns = updateTrackRecord(ended.trackRecord, { agents: scoutOn, quotes, now: NOW + 60000 });
  assert.equal(returns.newCalls.length, 0, "returning within four hours is ignored");
  const later = updateTrackRecord(ended.trackRecord, { agents: scoutOn, quotes, now: NOW + 4 * HOUR + 1 });
  assert.equal(later.newCalls.length, 1, "the same call returns after four hours");
});

test("an old or missing quote delays the outcome instead of inventing a price", () => {
  const agents = [bot("chief", "CHIEF", "NEUTRAAL"), bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" })];
  const first = updateTrackRecord(null, { agents, quotes: new Map([["SOL", quote(100)]]), now: NOW });
  const stale = updateTrackRecord(first.trackRecord, { agents, quotes: new Map([["SOL", quote(110, true)]]), now: NOW + HOUR });
  assert.equal(stale.resolved.length, 0);
  assert.equal(stale.trackRecord.pending.length, 1);
  assert.equal(stale.trackRecord.pending[0].due["1h"], NOW + HOUR);
  const missing = updateTrackRecord(first.trackRecord, { agents, quotes: new Map(), now: NOW + HOUR });
  assert.equal(missing.resolved.length, 0);
  const expired = updateTrackRecord(first.trackRecord, { agents, quotes: new Map(), now: NOW + 37 * HOUR });
  assert.equal(expired.trackRecord.pending.length, 0, "an unresolved call expires after 36 hours");
  assert.equal(normalizeTrackRecord(null).pending.length, 0);
});

test("health snapshots and the self-check report each step honestly", async () => {
  assert.equal(budgetSnapshot(null), null);
  assert.deepEqual(budgetSnapshot({ day: "2026-12-21", lane: "sources", bytes: 4000000, limitBytes: 40000000,
    commands: 200, limitCommands: 2000 }), { day: "2026-12-21", lane: "sources", usedBytes: 4000000, limitBytes: 40000000,
    usedCommands: 200, limitCommands: 2000, percentBytes: 10, percentCommands: 10 });

  const market = marketHealth({ tickersOk: true, marketsOk: true, failedCandles: 0, candleCount: 72, orderBookOk: true,
    tradesOk: true, orderBookLevels: 50, tradeCount: 30, tickerAt: NOW - 1000, fetchedAt: NOW, scanned: 410 });
  assert.equal(market.candlesOk, true);
  assert.equal(marketHealth({ tickersOk: true, failedCandles: 1, candleCount: 72 }).candlesOk, false);

  const health = { market, storage: { configured: true, readOk: true } };
  let journalWrites = 0;
  const good = await runDeskSelfCheck({ health, journal: { entries: [] }, strategyReport: { generatedAt: "x" },
    storageConfigured: true, startedAt: NOW, now: NOW, finishedAt: NOW + 450,
    writeJournal: async () => { journalWrites += 1; },
    readBudget: async () => ({ used: { sources: { bytes: 1000, commands: 10 }, paper: { bytes: 2000, commands: 20 }, dashboard: { bytes: 300, commands: 2 } } }) });
  assert.equal(good.ok, true);
  assert.equal(good.durationMs, 450);
  assert.equal(journalWrites, 1);
  assert.ok(good.checks.every((check) => check.ok));

  const failed = await runDeskSelfCheck({ health, journal: {}, storageConfigured: true, startedAt: NOW, now: NOW, finishedAt: NOW + 10,
    writeJournal: async () => { throw Object.assign(Error("denied"), { budget: true }); },
    readBudget: async () => { throw Error("down"); } });
  const journalCheck = failed.checks.find((check) => check.id === "journaal");
  assert.equal(journalCheck.ok, false);
  assert.match(journalCheck.detail, /dagbudget/);
  assert.equal(failed.ok, false);
  assert.equal(failed.checks.find((check) => check.id === "strategie").ok, false);
  assert.equal(failed.checks.find((check) => check.id === "budget").optional, true);

  const noStore = await runDeskSelfCheck({ health: { market, storage: { configured: false, readOk: false } }, journal: {},
    storageConfigured: false, startedAt: NOW, now: NOW, finishedAt: NOW + 5 });
  assert.equal(noStore.ok, false);
  assert.match(noStore.checks.find((check) => check.id === "journaal").detail, /Geen blijvende opslag/);
});
