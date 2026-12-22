import test from "node:test";
import assert from "node:assert/strict";
import { buildCollaboration, COORDINATOR, SOLO_BOTS, TEAMS } from "../lib/bot-collaboration.js";
import { buildConsensus } from "../lib/consensus.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const IDS = ["chief", "scout", "rug", "whale", "sniper", "risk", "exit", "shill", "signal", "journal"];
const BASE = {
  chief: { status: "BRIEFING", verdict: "RISK_ON", tone: "positive", headline: "Risk-on", symbol: "SOL" },
  scout: { status: "SCANNING", verdict: "KANS", tone: "positive", headline: "Kans gezien: SOL/EUR", symbol: "SOL" },
  rug: { status: "CHECKING", verdict: "SCHOON", tone: "positive", headline: "Schoon", symbol: "SOL" },
  whale: { status: "READING", verdict: "BID_HEAVY", tone: "positive", headline: "Kopers zwaarder", symbol: "SOL" },
  sniper: { status: "READY", verdict: "SETUP_KLAAR", tone: "positive", headline: "Setup bevestigd", symbol: "SOL" },
  risk: { status: "OK", verdict: "BINNEN_GRENS", tone: "positive", headline: "Binnen grenzen", symbol: "SOL", nextSteps: ["Volg de paperbot."] },
  exit: { status: "IDLE", verdict: "GEEN_POSITIE", tone: "neutral", headline: "Geen open positie", symbol: "SOL" },
  shill: { status: "CALM", verdict: "GEEN_HYPE", tone: "positive", headline: "Geen hype", symbol: "SOL" },
  signal: { status: "IDLE", verdict: "WEBHOOK_UIT", tone: "neutral", headline: "Webhook staat uit", symbol: "SOL" },
  journal: { status: "RECORDING", verdict: "VASTGELEGD", tone: "neutral", headline: "Journaal actief", symbol: "SOL" }
};

function makeAgents(overrides = {}) {
  return IDS.map((id) => {
    const base = { ...BASE[id], ...(overrides[id] || {}) };
    return { id, name: id.toUpperCase(), color: "#60a5fa", role: `${id}-rol`, character: "karakter", summary: "samenvatting",
      findings: [{ key: "k", label: "Label", value: "Waarde", tone: "neutral" }], ...base };
  });
}

const journal = { version: 1, entries: [
  { at: NOW - 3600000, agentId: "scout", verdict: "KANS", text: "Kans gezien" },
  { at: NOW - 30 * 3600000, agentId: "scout", verdict: "KANS", text: "Oudere kans" },
  { at: NOW - 7200000, agentId: "risk", verdict: "BINNEN_GRENS", text: "Binnen grenzen" }
] };
const trackRecord = { bots: [{ agentId: "scout", horizons: { "1h": { all: { n: 5, hitRate: 60, calibration: { label: "onbeslist" } } } } }] };
const review = { bots: [{ id: "scout", supported: { n: 2, right: 1, wrong: 1, neutral: 0 }, blocked: { n: 0, right: 0, wrong: 0, neutral: 0 } }] };

test("the collaboration research assigns eight bots to three teams and keeps SIGNAL and JOURNAL solo", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "CONFIRMED");
  const result = buildCollaboration({ agents, consensus, journal, trackRecord, review, now: NOW });
  assert.deepEqual(TEAMS.map((team) => team.id), ["markt", "kans", "risico"]);
  assert.deepEqual(TEAMS.map((team) => team.botIds), [["chief", "rug", "shill"], ["scout", "whale", "sniper"], ["risk", "exit"]]);
  assert.deepEqual(SOLO_BOTS.map((bot) => bot.id), ["signal", "journal"]);
  assert.equal(result.research.assignments.length, 10);
  const assigned = result.research.assignments.map((row) => row.id).sort();
  assert.deepEqual(assigned, [...IDS].sort());
  const byId = Object.fromEntries(result.research.assignments.map((row) => [row.id, row]));
  assert.equal(byId.scout.mode, "team");
  assert.equal(byId.scout.groupId, "kans");
  assert.equal(byId.risk.groupId, "risico");
  assert.equal(byId.signal.mode, "solo");
  assert.equal(byId.journal.mode, "solo");
  assert.equal(result.teams.length, 3);
  assert.equal(result.solo.length, 2);
  assert.equal(result.coordinator.name, COORDINATOR.name);
  assert.equal(result.coordinator.name, "ORKEST");
  assert.equal(result.coordinator.verdict, "SAMEN_KLAAR");
  assert.equal(result.coordinator.tone, "positive");
  assert.equal(result.coordinator.orderPlaced, undefined);
  assert.ok(result.coordinator.findings.some((finding) => finding.key === "teams" && /3 teams/.test(finding.value)));
});

test("ORKEST turns the bot input into activity, stance, group and agreement charts", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const result = buildCollaboration({ agents, consensus, journal, trackRecord, review, now: NOW });
  assert.deepEqual(result.totals, { support: 6, block: 0, caution: 0, wait: 4 });
  assert.equal(result.charts.activity.length, 10);
  const scout = result.charts.activity.find((row) => row.id === "scout");
  assert.equal(scout.total, 2);
  assert.equal(scout.recent24h, 1);
  assert.equal(result.charts.activity.find((row) => row.id === "risk").recent24h, 1);
  assert.equal(result.charts.groups.length, 5);
  const kans = result.charts.groups.find((row) => row.id === "kans");
  assert.equal(kans.kind, "team");
  assert.equal(kans.counts.support, 3);
  assert.equal(kans.score, 100);
  const markt = result.teams.find((team) => team.id === "markt");
  assert.equal(markt.members.length, 3);
  assert.equal(markt.cohesion, 100);
  assert.equal(result.charts.matrix.bots.length, 10);
  assert.equal(result.charts.matrix.cells.length, 45);
  const scoutRisk = result.charts.matrix.cells.find((cell) => cell.a === "scout" && cell.b === "risk");
  assert.equal(scoutRisk.agreement, 1);
  const scoutSignal = result.charts.matrix.cells.find((cell) => cell.a === "scout" && cell.b === "signal");
  assert.equal(scoutSignal.agreement, null, "a waiting bot has no active stance");
  const scoutRow = result.research.assignments.find((row) => row.id === "scout");
  assert.equal(scoutRow.activity.total, 2);
  assert.equal(scoutRow.track.n, 5);
  assert.equal(scoutRow.review.supported.n, 2);
});

test("a vetoing RISK turns ORKEST to caution and the result is deterministic", () => {
  const agents = makeAgents({ risk: { status: "VETO", verdict: "VETO", tone: "warning", headline: "Nieuwe instap geblokkeerd: minuutplanner nog niet klaar." } });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const first = buildCollaboration({ agents, consensus, journal, now: NOW });
  const second = buildCollaboration({ agents, consensus, journal, now: NOW });
  assert.equal(first.coordinator.verdict, "SAMEN_LET_OP");
  assert.equal(first.totals.block, 1);
  assert.equal(first.teams.find((team) => team.id === "risico").tone, "warning");
  assert.deepEqual(first, second);
});
