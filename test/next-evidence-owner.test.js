import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { normalizeDecisionEvidence, updateDecisionEvidence, replayRuleChange, replayPresets, summarizeDecisionEvidence, DECISION_EVIDENCE_MAX } from "../lib/decision-evidence.js";
import { checkStepUp, liveLimitsFromBody, normalizeOwnerActions, originFromRequest, recordOwnerAction, summarizeOwnerActions, OWNER_ACTIONS_MAX } from "../lib/owner-actions.js";
import { verifyOwnerPassword } from "../lib/security.js";

const NOW = Date.parse("2026-12-22T11:00:00Z");

function paperState() {
  return {
    events: [
      { type: "published", at: 900, signal: { symbol: "BTC", publishedAt: 900, allocation: 25, stop: 99, target: 105, entry: 100 } },
      { type: "closed", at: 1000, symbol: "BTC", reason: "target", entry: 100, price: 105, net: 1.2,
        units: 0.2493, highPrice: 106, lowPrice: 99.5, openedAt: 950, publishedAt: 900 }
    ],
    live: { trades: [{ symbol: "ETH", at: 2000, spentEur: 10, proceedsEur: 11, pnlEur: 1, units: 0.005,
      buyAveragePrice: 2000, sellAveragePrice: 2200 }] }
  };
}

test("decision evidence stores closed paper and live trades once with levels and excursions", () => {
  const first = updateDecisionEvidence(null, { state: paperState(), now: NOW });
  assert.equal(first.changed, true);
  assert.equal(first.added, 2);
  assert.equal(first.decisionEvidence.items.length, 2);
  const paper = first.decisionEvidence.items.find((item) => item.source === "paper");
  assert.equal(paper.symbol, "BTC");
  assert.equal(paper.stop, 99);
  assert.equal(paper.target, 105);
  assert.equal(paper.allocation, 25);
  assert.equal(paper.high, 106);
  assert.equal(paper.low, 99.5);
  assert.equal(paper.net, 1.2);
  const live = first.decisionEvidence.items.find((item) => item.source === "live");
  assert.equal(live.symbol, "ETH");
  assert.equal(live.allocation, 10);
  assert.equal(live.entry, 2000);
  assert.equal(live.exit, 2200);
  assert.equal(live.net, 1);
  const again = updateDecisionEvidence(first.decisionEvidence, { state: paperState(), now: NOW + 1000 });
  assert.equal(again.changed, false);
  assert.equal(again.added, 0);
  assert.equal(again.decisionEvidence.updatedAt, NOW);
  const summary = summarizeDecisionEvidence(first.decisionEvidence, { now: NOW });
  assert.equal(summary.count, 2);
  assert.equal(summary.paper, 1);
  assert.equal(summary.live, 1);
  assert.equal(summary.hasExcursions, true);
  assert.equal(summary.lastAt, 2000);
  assert.match(summary.note, /momentopname/i);
  const many = updateDecisionEvidence(null, { state: { events: Array.from({ length: DECISION_EVIDENCE_MAX + 5 }, (_, i) => ({
    type: "closed", at: 1000 + i, symbol: "BTC", entry: 100, price: 101, net: 0.1, units: 0.1, publishedAt: 900
  })) }, now: NOW });
  assert.equal(many.decisionEvidence.items.length, DECISION_EVIDENCE_MAX);
  assert.equal(normalizeDecisionEvidence({ items: [{ source: "paper", symbol: "bad symbol", at: 1, entry: 2 }] }).items.length, 0);
});

test("replayRuleChange recomputes exits conservatively and counts improvements and losses", () => {
  const item = (overrides) => ({ source: "paper", symbol: "BTC", at: 1000, entry: 100, exit: 101,
    high: 105, low: 99.5, net: 0.25, allocation: 25, stop: 99, target: 105, ...overrides });
  const upside = { items: [item({ id: "a" }), item({ id: "b", symbol: "ETH", at: 2000, high: 101 })] };
  const target = replayRuleChange(upside, { targetPct: 4 });
  assert.equal(target.n, 2);
  assert.equal(target.improved, 1);
  assert.equal(target.unchanged, 1);
  assert.equal(target.changedExits, 1);
  assert.ok(target.alternativeNet > target.baselineNet);
  assert.ok(target.deltaNet > 0);

  const downside = { items: [item({ id: "c", symbol: "SOL", low: 97, high: 102 })] };
  const stop = replayRuleChange(downside, { stopPct: 1.2 });
  assert.equal(stop.worsened, 1);
  assert.equal(stop.changedExits, 1);
  assert.ok(stop.alternativeNet < stop.baselineNet, "a wider stop exits lower after the low was touched");

  const mixed = { items: [item({ id: "a" }), item({ id: "b", symbol: "ETH", at: 2000, score: 40 }), item({ id: "c", symbol: "SOL", at: 3000, score: 70, high: undefined, low: undefined })] };
  const withSkip = replayRuleChange(mixed, { targetPct: 4 });
  assert.equal(withSkip.n, 2, "item without high/low is skipped when exits change");
  assert.equal(withSkip.skipped, 1);
  const baseline = replayRuleChange(mixed, {});
  assert.equal(baseline.deltaNet, 0);
  assert.equal(baseline.unchanged, 3);
  assert.equal(baseline.changedExits, 0);
  const filtered = replayRuleChange({ items: [item({ id: "a", score: 70 }), item({ id: "b", symbol: "ETH", at: 2000, score: 40 })] }, { minScore: 60 });
  assert.equal(filtered.skippedEntries, 1);
  assert.ok(filtered.alternativeNet < filtered.baselineNet, "low-score trade is left out of the alternative");
  const presets = replayPresets({ items: [item({ id: "a" }), item({ id: "b", symbol: "ETH", at: 2000, low: 97, high: 102 })] });
  assert.ok(presets.items.length >= 4);
  assert.ok(presets.items.some((row) => row.id === "baseline"));
  assert.ok(presets.items.every((row) => row.n > 0));
  assert.match(presets.note, /proefportefeuille/i);
});

test("owner action step-up phrases, limits validation and audit log behave safely", () => {
  assert.equal(checkStepUp("emergency_exit", {}).ok, false);
  assert.equal(checkStepUp("emergency_exit", { phrase: " nooduitstap " }).ok, true);
  assert.equal(checkStepUp("recover_order", { phrase: "ORDER HERSTELLEN" }).required, true);
  assert.equal(checkStepUp("recover_order", { phrase: "iets anders" }).ok, false);
  assert.equal(checkStepUp("onbekend", {}).ok, true);
  assert.equal(checkStepUp("live_start", { phrase: "ACTIEF HANDELEN" }).ok, true);
  assert.equal(checkStepUp("live_limits", { phrase: "GRENZEN WIJZIGEN" }).ok, true);

  const valid = liveLimitsFromBody({ maxOrderEur: 25, riskPerTradePct: 0.01, recoveryPauseHours: 0 });
  assert.equal(valid.changed, true);
  assert.equal(valid.limits.maxOrderEur, 25);
  assert.equal(valid.limits.riskPerTradePct, 0.01);
  assert.equal(valid.limits.recoveryPauseHours, 0);
  assert.deepEqual(valid.rejected, []);
  const invalid = liveLimitsFromBody({ maxOrderEur: -1, riskPerTradePct: 2, maxConsecutiveLosses: 1.5, onbekend: 3 });
  assert.equal(invalid.changed, false);
  assert.ok(invalid.rejected.some((row) => row.key === "maxOrderEur"));
  assert.ok(invalid.rejected.some((row) => row.key === "riskPerTradePct"));
  assert.ok(invalid.rejected.some((row) => row.key === "maxConsecutiveLosses"));
  assert.ok(invalid.rejected.some((row) => row.key === "onbekend"));
  const merged = liveLimitsFromBody({ dailyLossEur: 5 }, valid.limits);
  assert.equal(merged.limits.maxOrderEur, 25);
  assert.equal(merged.limits.dailyLossEur, 5);
  const same = liveLimitsFromBody({ maxOrderEur: 25 }, valid.limits);
  assert.equal(same.changed, false);
  const reset = liveLimitsFromBody({ reset: true }, valid.limits);
  assert.equal(reset.changed, true);
  assert.deepEqual(reset.limits, {});

  assert.equal(originFromRequest({ headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } }), "203.0.113.7");
  assert.equal(originFromRequest({ headers: {} }), "onbekend");
  const state = {};
  for (let i = 0; i < OWNER_ACTIONS_MAX + 5; i++) {
    recordOwnerAction(state, { action: "live_start", ok: i % 2 === 0, detail: `actie ${i}`, origin: "127.0.0.1" }, NOW + i);
  }
  assert.equal(state.ownerActions.length, OWNER_ACTIONS_MAX);
  assert.equal(state.ownerActions[0].at, NOW + 5);
  const summary = summarizeOwnerActions(state, { limit: 3 });
  assert.equal(summary.total, OWNER_ACTIONS_MAX);
  assert.equal(summary.items.length, 3);
  assert.equal(summary.items[0].detail, `actie ${OWNER_ACTIONS_MAX + 4}`);
  assert.equal(summary.lastAt, NOW + OWNER_ACTIONS_MAX + 4);
  assert.equal(normalizeOwnerActions([{ action: "x" }, null, { at: 1, action: "y", ok: true }]).length, 1);
});

test("verifyOwnerPassword checks the stored hash and never throws without settings", () => {
  const original = { ...process.env };
  try {
    process.env.APP_PASSWORD_HASH = createHash("sha256").update("crypto-kansen-ai:test").digest("hex");
    assert.equal(verifyOwnerPassword("test"), true);
    assert.equal(verifyOwnerPassword("wrong"), false);
    assert.equal(verifyOwnerPassword(""), false);
    delete process.env.APP_PASSWORD_HASH;
    assert.equal(verifyOwnerPassword("test"), false);
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name];
    Object.assign(process.env, original);
  }
});
