import test from "node:test";
import assert from "node:assert/strict";
import { ENTRY_BLOCKER_VERSION, classifyCandidateBlocker, normalizeEntryBlockerStats, recordEntryBlockers, summarizeEntryBlockers } from "../lib/entry-blockers.js";
import { ENTRY_RULE_VERSION } from "../lib/paper-entry-rules.js";
import { advancePaperTrial } from "../lib/engine.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const frame = { available: true, close: 101, ema20: 100, ema50: 99, bullish: true };
const technical = { available: true, aligned: true, structure: true, volumeConfirmed: true, fiveMinute: frame, fifteenMinute: frame, oneHour: frame };
const quote = (at = NOW) => ({ symbol: "SOL", bid: 99.9, ask: 100, at });
const candidate = (overrides = {}) => ({
  symbol: "SOL", momentumAligned: true, verticalMove: false, plan: { valid: true }, confirmed: true,
  entryRule: { action: "allow", reason: "volume-breakout" }, baselineConfirmed: true, technical,
  externalCheck: { status: "ok" }, eligible: true, quote: quote(), ...overrides
});
const market = (overrides = {}) => ({
  regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: ENTRY_RULE_VERSION,
  candidates: [candidate()], quotes: { SOL: quote() },
  tracked: { SOL: { technical, eligible: true } }, ...overrides
});

test("the first blocking control is named for each candidate", () => {
  assert.equal(classifyCandidateBlocker(candidate({ entryRule: { action: "skip", reason: "wide-spread" } }), market(), 50), "wide-spread");
  assert.equal(classifyCandidateBlocker(candidate({ entryRule: { action: "wait", reason: "too-far-from-level" } }), market(), 50), "too-far-from-level");
  assert.equal(classifyCandidateBlocker(candidate({ verticalMove: true }), market(), 50), "vertical-spike");
  assert.equal(classifyCandidateBlocker(candidate(), market({ regime: "risk-off" }), 50), "market-risk-off");
  assert.equal(classifyCandidateBlocker(candidate({ confirmed: false }), market(), 50), "unconfirmed");
  assert.equal(classifyCandidateBlocker(candidate(), market(), 50), null);
});

test("scan counters stay compact, normalized and ordered by frequency", () => {
  const paused = recordEntryBlockers(null, market({ candidates: [] }), { ...initialLedger(), paused: true }, { now: NOW });
  assert.equal(paused.version, ENTRY_BLOCKER_VERSION);
  assert.equal(paused.scans, 1);
  assert.equal(paused.counts["paper-paused"], 1);
  const blocked = recordEntryBlockers(paused, market({ candidates: [
    candidate({ entryRule: { action: "wait", reason: "too-far-from-level" } }),
    candidate({ entryRule: { action: "skip", reason: "wide-spread" } })
  ] }), { cash: 50, cadence: { ready: true } }, { now: NOW + 1000 });
  assert.equal(blocked.scans, 2);
  assert.equal(blocked.counts["too-far-from-level"], 1);
  assert.equal(blocked.counts["wide-spread"], 1);
  const published = recordEntryBlockers(blocked, market(), { cash: 50, cadence: { ready: true } }, { now: NOW + 2000, published: true });
  assert.equal(published.scans, 3);
  assert.equal(published.published, 1);
  const summary = summarizeEntryBlockers({ ...published, counts: { "too-far-from-level": 3, "wide-spread": 1 } });
  assert.equal(summary.total, 4);
  assert.equal(summary.items[0].code, "too-far-from-level");
  assert.equal(summary.items[0].count, 3);
  assert.equal(summary.items[0].sharePct, 75);
  assert.match(summary.items[0].label, /niveau/);
  assert.deepEqual(normalizeEntryBlockerStats({ counts: { "bad key!": 4, "wide-spread": 2 }, scans: -1 }).counts, { "wide-spread": 2 });
});

test("the paper engine records a blocker or a publication without changing its trade decision", () => {
  const state = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 8 * 86400000,
    cadence: { ready: true, lastAt: NOW, streak: 12 } };
  const waiting = advancePaperTrial(state, market({ candidates: [candidate({ entryRule: { action: "wait", reason: "too-far-from-level" } })] }), NOW);
  assert.equal(waiting.pending, null);
  assert.equal(waiting.entryBlockerStats.counts["too-far-from-level"], 1);
  const published = advancePaperTrial(state, market(), NOW);
  assert.equal(published.pending.symbol, "SOL");
  assert.equal(published.entryBlockerStats.published, 1);
  assert.equal(published.entryBlockerStats.counts["too-far-from-level"], undefined);
});

test("sparse scans block only new paper entries and the paperbot governor stops new entries after losses", () => {
  const state = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 8 * 86400000,
    cadence: { ready: true, lastAt: NOW, streak: 12 } };
  const sparse = advancePaperTrial(state, market(), NOW, { allowEntries: false });
  assert.equal(sparse.pending, null, "a sparse scan publishes no new entry");
  const loss = { type: "closed", at: NOW - 1000, net: -1, symbol: "SOL" };
  const daily = advancePaperTrial({ ...state, realized: -3, losses: 3, events: [loss, { ...loss }, { ...loss }] }, market(), NOW);
  assert.equal(daily.pending, null, "a 6% daily loss on 50 EUR blocks a new entry");
  const total = advancePaperTrial({ ...state, realized: -4, losses: 4, events: [{ ...loss, at: NOW - 2 * 86400000 }] }, market(), NOW);
  assert.equal(total.pending, null, "an 8% total loss blocks a new entry");
  assert.equal(advancePaperTrial(state, market(), NOW).pending.symbol, "SOL", "within the limits a new entry still publishes");
});
