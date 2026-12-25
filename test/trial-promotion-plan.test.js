import test from "node:test";
import assert from "node:assert/strict";
import {
  PROMOTION_PLAN_PHRASE, PROMOTION_PLAN_VERSION, normalizePromotionPlan,
  buildPromotionPlan, startPromotionPlan, updatePromotionPlan
} from "../lib/trial-promotion-plan.js";

const NOW = 1_800_000_000_000;
const readyItem = (id = "shadow-1") => ({ id, name: "Schaduw breakout", kind: "shadow", verdict: "promoot_kandidaat",
  tradesCount: 30, netPnl: 8.4, reasons: ["Alle vaste promotiecriteria zijn gehaald."] });
const waitingItem = (id = "shadow-2") => ({ id, name: "Wachtend", kind: "shadow", verdict: "meer_meten",
  tradesCount: 4, netPnl: 1, reasons: ["Nog 6 trades nodig."] });
const paperState = (promotionPlan = null, events = []) => ({ mode: "paper", tradingMode: "paper", initialCash: 1000,
  events, promotionPlan });
const closed = (at, net = 1.2) => ({ type: "closed", at, net, symbol: "BTC" });

test("normalizePromotionPlan begrenst en herstelt consistente velden", () => {
  assert.deepEqual(normalizePromotionPlan(null).status, "stopped");
  assert.equal(normalizePromotionPlan(null).active, false);
  const dirty = normalizePromotionPlan({ candidateId: " x ", startedAt: NOW, status: "paper_transition",
    tradesSinceStart: -3, baselineClosedCount: 2.9, netSinceStartEur: "1.23456", note: "a".repeat(900) });
  assert.equal(dirty.version, PROMOTION_PLAN_VERSION);
  assert.equal(dirty.candidateId, "x");
  assert.equal(dirty.candidateName, "x");
  assert.equal(dirty.active, true);
  assert.equal(dirty.tradesSinceStart, 0);
  assert.equal(dirty.baselineClosedCount, 2);
  assert.equal(dirty.netSinceStartEur, 1.2346);
  assert.equal(dirty.note.length, 240);
  assert.equal(normalizePromotionPlan({ active: true, status: "paper_transition" }).active, false);
  assert.equal(normalizePromotionPlan({ candidateId: "x", startedAt: NOW, status: "onbekend" }).status, "stopped");
  assert.equal(normalizePromotionPlan({ candidateId: "x", startedAt: NOW, status: "ready_for_review", readyAt: NOW }).active, false);
});

test("buildPromotionPlan toont alleen een echte proefwinnaar als klaar", () => {
  const none = buildPromotionPlan({ trialPromotion: { items: [waitingItem()] }, ledger: paperState(), now: NOW });
  assert.equal(none.ready, false);
  assert.match(none.summary, /Nog geen proefwinnaar/);
  assert.ok(none.blockers.length > 0);
  assert.equal(none.requiresApproval, true);
  assert.equal(none.liveAllowed, false);

  const ready = buildPromotionPlan({ trialPromotion: { items: [waitingItem(), readyItem()] }, ledger: paperState(), now: NOW });
  assert.equal(ready.ready, true);
  assert.equal(ready.candidate.id, "shadow-1");
  assert.equal(ready.blockers.length, 0);
  assert.equal(ready.steps[0].done, true);
  assert.equal(ready.items.find((row) => row.id === "shadow-1").selected, true);

  const inLive = buildPromotionPlan({ trialPromotion: { items: [readyItem()] }, ledger: { ...paperState(), tradingMode: "live" }, now: NOW });
  assert.equal(inLive.ready, false);
  assert.ok(inLive.blockers.some((row) => /Livehandel/.test(row)));

  const activePlan = normalizePromotionPlan({ candidateId: "shadow-1", candidateName: "Schaduw breakout",
    startedAt: NOW - 5000, status: "paper_transition", tradesSinceStart: 3, netSinceStartEur: 2 });
  const active = buildPromotionPlan({ trialPromotion: { items: [readyItem()] }, ledger: paperState(activePlan), now: NOW });
  assert.equal(active.ready, false);
  assert.ok(active.blockers.some((row) => /loopt al/.test(row)));
  assert.match(active.summary, /3\/30 papertrades/);
});

test("startPromotionPlan weigert live, zonder bevestiging, verkeerde zin, onbekende of niet-klare kandidaat", () => {
  const trial = { items: [readyItem(), waitingItem()] };
  const state = paperState();
  const base = { state, trialPromotion: trial, candidateId: "shadow-1", phrase: PROMOTION_PLAN_PHRASE, confirm: true, now: NOW };
  assert.equal(startPromotionPlan({ ...base, state: { ...state, tradingMode: "live" } }).error, "live_mode");
  assert.equal(startPromotionPlan({ ...base, state: null }).error, "state_missing");
  assert.equal(startPromotionPlan({ ...base, confirm: false }).error, "confirm_required");
  assert.equal(startPromotionPlan({ ...base, phrase: "JA" }).error, "phrase_required");
  assert.equal(startPromotionPlan({ ...base, candidateId: "bestaat-niet" }).error, "candidate_not_found");
  assert.equal(startPromotionPlan({ ...base, candidateId: "shadow-2" }).error, "candidate_not_ready");
  for (const bad of [
    startPromotionPlan({ ...base, confirm: false }), startPromotionPlan({ ...base, phrase: "JA" }),
    startPromotionPlan({ ...base, state: { ...state, tradingMode: "live" } })
  ]) assert.equal(bad.ok, false);
  const active = normalizePromotionPlan({ candidateId: "shadow-1", startedAt: NOW - 100, status: "paper_transition" });
  assert.equal(startPromotionPlan({ ...base, state: paperState(active) }).error, "plan_active");
});

test("startPromotionPlan start alleen papierfase en wijzigt geen regels", () => {
  const state = paperState(null, [{ type: "opened", at: NOW - 10 }, closed(NOW - 5)]);
  const before = structuredClone(state);
  const result = startPromotionPlan({ state, trialPromotion: { items: [readyItem()] }, candidateId: "shadow-1",
    phrase: "  proefwinnaar   promoten ", confirm: true, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.plan.active, true);
  assert.equal(result.plan.status, "paper_transition");
  assert.equal(result.plan.candidateId, "shadow-1");
  assert.equal(result.plan.startedAt, NOW);
  assert.equal(result.plan.baselineClosedCount, 1);
  assert.equal(result.plan.tradesSinceStart, 0);
  assert.equal(state.promotionPlan, null);
  assert.deepEqual(state.events, before.events);
  assert.match(result.plan.note, /blijven ongewijzigd/);
});

test("updatePromotionPlan telt alleen nieuwe closed-trades en gaat pas naar review bij 30, 7 dagen en positief", () => {
  const DAY = 86400000;
  const started = startPromotionPlan({ state: paperState(), trialPromotion: { items: [readyItem()] }, candidateId: "shadow-1",
    phrase: PROMOTION_PLAN_PHRASE, confirm: true, now: NOW }).plan;
  const oldEvent = closed(NOW - 10_000, 50);
  const early = updatePromotionPlan(started, { ledger: paperState(null, [oldEvent, closed(NOW, 2), closed(NOW + 1000, 3)]), now: NOW + 2000 });
  assert.equal(early.active, true);
  assert.equal(early.status, "paper_transition");
  assert.equal(early.tradesSinceStart, 2);
  assert.equal(early.netSinceStartEur, 5);
  assert.equal(early.netPctSinceStart, 0.5);
  assert.equal(early.readyAt, null);

  const mixed = [oldEvent];
  for (let index = 0; index < 30; index++) mixed.push(closed(NOW + index + 1, index === 0 ? -4 : 1));
  const negative = updatePromotionPlan(started, { ledger: paperState(null, mixed), now: NOW + 8 * DAY });
  assert.equal(negative.tradesSinceStart, 30);
  assert.equal(negative.netSinceStartEur, 25);
  assert.equal(negative.status, "ready_for_review");
  const losing = updatePromotionPlan(started, { ledger: paperState(null, [oldEvent, ...Array.from({ length: 30 }, (_, index) => closed(NOW + index + 1, index === 0 ? -60 : 1))]), now: NOW + 8 * DAY });
  assert.equal(losing.tradesSinceStart, 30);
  assert.equal(losing.netSinceStartEur, -31);
  assert.equal(losing.status, "paper_transition");
  assert.equal(losing.active, true);
  assert.match(losing.note, /niet positief/);

  const tooEarly = updatePromotionPlan(started, { ledger: paperState(null, [oldEvent, ...Array.from({ length: 30 }, (_, index) => closed(NOW + index + 1, 1.5))]), now: NOW + 50 });
  assert.equal(tooEarly.status, "paper_transition");
  assert.match(tooEarly.note, /meetperiode/);
  const positive = updatePromotionPlan(started, { ledger: paperState(null, [oldEvent, ...Array.from({ length: 30 }, (_, index) => closed(NOW + index + 1, 1.5))]), now: NOW + 8 * DAY });
  assert.equal(positive.status, "ready_for_review");
  assert.equal(positive.active, false);
  assert.equal(positive.readyAt, NOW + 8 * DAY);
  assert.equal(positive.tradesSinceStart, 30);
  assert.equal(positive.netSinceStartEur, 45);
  assert.match(positive.note, /eigenaarsreview/);
  assert.equal(positive.autoRuleChange, undefined);
  // Genezen reviewstand blijft vast; latere trades veranderen de status niet.
  const frozen = updatePromotionPlan(positive, { ledger: paperState(null, [...Array.from({ length: 60 }, (_, index) => closed(NOW + index + 1, 1.5))]), now: NOW + 99 });
  assert.equal(frozen.status, "ready_for_review");
  assert.equal(frozen.tradesSinceStart, 30);
  assert.equal(normalizePromotionPlan({ ...positive, tradesSinceStart: 9999 }).tradesSinceStart, 9999);
  assert.equal(updatePromotionPlan(normalizePromotionPlan({ ...positive, status: "stopped" }), { ledger: paperState(), now: NOW }).status, "stopped");
});
