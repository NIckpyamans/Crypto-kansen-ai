import { requireOwner, verifyOwnerPassword } from "../lib/security.js";
import { initialLedger } from "../lib/paper.js";
import { acquirePaperLock, loadState, releasePaperLock, saveState, storeAvailable } from "../lib/store.js";
import { livePreflight, liveSummary, preflightBlockers, readinessBlockers, startLive, stopLive, tradingMode } from "../lib/live.js";
import { benchmarkBlockers } from "../lib/benchmark-hurdle.js";
import { emergencyExitLive, recoverOrderOnDemand } from "../lib/live-actions.js";
import { alertChannels, deliverAlerts } from "../lib/alert-delivery.js";
import { normalizeAlertPreferences, summarizeAlertPreferences, updateAlertPreferences } from "../lib/alert-preferences.js";
import { recordAlertFeedback, summarizeAlertQuality } from "../lib/alert-quality.js";
import { checkStepUp, liveLimitsFromBody, originFromRequest, recordOwnerAction, summarizeOwnerActions } from "../lib/owner-actions.js";
import { paperProtectStop } from "../lib/recovery-wizard.js";
import { startPromotionPlan } from "../lib/trial-promotion-plan.js";
import { buildTrialPromotion, paperBaselineFor } from "../lib/trial-promotion.js";
import { summarizeShadowPortfolios } from "../lib/shadow-portfolios.js";
import { summarizeLimitOrderTrial } from "../lib/limit-order-trial.js";
import { summarizeMultiPositionTrial } from "../lib/multi-position-trial.js";
import { summarizeScaleOutTrial } from "../lib/scale-out-trial.js";
import { applyWeeklyDecision, normalizeWeeklyReview, weeklyKey } from "../lib/weekly-decisions.js";
import { addPatternReviewDecision, normalizePatternReviewDecisions, REVIEW_ACTIONS, REVIEW_ACTION_LABELS } from "../lib/pattern-evidence.js";

// Cross-site form posts cannot reach this route: a browser always sends Origin
// for a JSON POST, and the fetch preflight is required for the content type.
function sameOrigin(request) {
  const origin = request.headers?.origin;
  if (!origin) return true;
  try { return new URL(origin).host === request.headers?.host; } catch { return false; }
}

function readBody(request) {
  const body = request.body;
  if (!body) return {};
  if (typeof body === "string") { try { return JSON.parse(body); } catch { return {}; } }
  return typeof body === "object" ? body : {};
}

export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  response.setHeader("Cache-Control", "private, no-store");

  // Schermvergrendeling: wachtwoord opnieuw laten controleren zonder de
  // paperlock of het papierregister te raken. Dit werkt ook zonder Redis.
  if (request.method === "POST") {
    if (!sameOrigin(request)) return response.status(403).json({ error: "cross_origin_blocked" });
    const early = readBody(request);
    if (early.action === "unlock") {
      const ok = verifyOwnerPassword(early.password);
      return response.status(ok ? 200 : 403).json({ action: { type: "unlock", ok } });
    }
  }
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });

  if (request.method === "GET") {
    try {
      const state = await loadState(initialLedger);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        ownerActions: summarizeOwnerActions(state) });
    } catch (error) {
      return response.status(503).json({ error: "state_unavailable", message: error.message });
    }
  }

  if (request.method !== "POST") return response.status(405).json({ error: "method_not_allowed" });
  if (!sameOrigin(request)) return response.status(403).json({ error: "cross_origin_blocked" });
  const body = readBody(request);
  const action = ["emergency_exit", "recover_order", "test_alert", "alert_preferences", "notification_feedback", "live_limits",
    "promote_trial", "paper_protect", "weekly_decision", "pattern_review"].includes(body.action) ? body.action : null;
  const mode = body.mode === "live" ? "live" : body.mode === "paper" ? "paper" : null;
  if (!action && !mode) return response.status(400).json({ error: "invalid_mode" });

  if (action === "test_alert") {
    const now = Date.now();
    const channels = alertChannels(process.env);
    const delivery = await deliverAlerts({ items: [{ id: `test_alert|${now}`, kind: "test_alert", tone: "neutral",
      title: "Testmelding Crypto Kansen AI", text: `Testmelding via ${[channels.webhook && "webhook", channels.email && "e-mail", channels.ntfy && "telefoon-push"].filter(Boolean).join(" en ") || "geen kanaal"}. De paperbot en livehandel veranderen niet.`,
      symbol: null, at: now }], now });
    const status = delivery.sent.length ? "sent" : delivery.failed.length ? "failed" : "no_channels";
    return response.status(status === "failed" ? 502 : 200).json({ action: { type: "test_alert", status,
      channels: delivery.channels, sent: delivery.sent, failed: delivery.failed } });
  }

  const lock = await acquirePaperLock();
  if (!lock) return response.status(409).json({ error: "paper_cycle_busy", message: "De minuutcontrole houdt het register vast; probeer het zo opnieuw." });
  const now = Date.now();
  const origin = originFromRequest(request);
  try {
    const state = await loadState(initialLedger);

    if (action === "emergency_exit") {
      const stepUp = checkStepUp("emergency_exit", body);
      if (body.confirm !== true || !stepUp.ok) {
        return response.status(400).json({ error: "confirmation_required", action, phrase: stepUp.expected });
      }
      const result = await emergencyExitLive(state, { now });
      if (result.status === "no_position") return response.status(409).json({ error: "no_live_position",
        message: "Er is geen gevolgde live-positie om te verkopen." });
      recordOwnerAction(state, { action: "emergency_exit", ok: result.status === "ok",
        detail: result.status === "ok" ? "positie verkocht" : (result.reason || result.status), origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(result.status === "ok" ? 200 : 409).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "emergency_exit", ...result }, ownerActions: summarizeOwnerActions(state) });
    }
    if (action === "alert_preferences") {
      const patch = body.preferences && typeof body.preferences === "object" ? body.preferences : {};
      const clean = {};
      for (const key of ["quietEnabled", "quietUrgentOnly", "quietStartHour", "quietEndHour", "mutedKinds"]) {
        if (key in patch) clean[key] = patch[key];
      }
      const result = updateAlertPreferences(state.alertPreferences, clean, now);
      state.alertPreferences = normalizeAlertPreferences(result.preferences);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "alert_preferences", changed: result.changed, ...summarizeAlertPreferences(state.alertPreferences, now) } });
    }
    if (action === "notification_feedback") {
      const kind = String(body.kind || "").trim();
      const feedback = [body.feedback, body.feedbackAction].find((value) => ["opened", "acted", "dismissed"].includes(value)) || null;
      const result = recordAlertFeedback(state.alertQuality, { kind, notificationId: body.notificationId || null, action: feedback, at: now });
      if (!result.changed) return response.status(400).json({ error: "invalid_feedback" });
      state.alertQuality = result.alertQuality;
      await saveState(state, lock);
      return response.status(200).json({ action: { type: "notification_feedback", kind, feedback, changed: true },
        alertQuality: summarizeAlertQuality(state.alertQuality, { now }) });
    }
    if (action === "live_limits") {
      const stepUp = checkStepUp("live_limits", body);
      if (!stepUp.ok) return response.status(400).json({ error: "confirmation_required", action, phrase: stepUp.expected });
      const result = liveLimitsFromBody(body, state.live?.limitOverride || null);
      if (!result.changed && result.rejected.length) return response.status(400).json({ error: "invalid_limits", rejected: result.rejected });
      state.live ||= { audit: [], position: null, trades: [], blocked: null };
      if (Object.keys(result.limits).length) state.live.limitOverride = result.limits; else delete state.live.limitOverride;
      recordOwnerAction(state, { action: "live_limits", ok: true,
        detail: result.changed ? `aangepast: ${Object.keys(result.limits).join(", ") || "terug naar standaard"}` : "geen wijziging", origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "live_limits", changed: result.changed, rejected: result.rejected, limits: result.limits },
        ownerActions: summarizeOwnerActions(state) });
    }
    if (action === "recover_order") {
      const stepUp = checkStepUp("recover_order", body);
      if (!stepUp.ok) return response.status(400).json({ error: "confirmation_required", action, phrase: stepUp.expected });
      const result = await recoverOrderOnDemand(state, { now, confirmNoFill: body.confirmNoFill === true });
      recordOwnerAction(state, { action: "recover_order", ok: result.status !== "failed" && result.status !== "error",
        detail: result.status, origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight),
        liveTradingEnabled: tradingMode(state) === "live", action: { type: "recover_order", ...result },
        ownerActions: summarizeOwnerActions(state) });
    }

    if (action === "promote_trial") {
      const trialPromotion = buildTrialPromotion({ shadowPortfolios: summarizeShadowPortfolios(state.shadowPortfolios),
        shadowRaw: state.shadowPortfolios, now, paperBaseline: paperBaselineFor(state), experimentalTrials: [
          summarizeLimitOrderTrial(state.limitOrderTrial, { now }), summarizeMultiPositionTrial(state.multiPositionTrial, { now }),
          summarizeScaleOutTrial(state.scaleOutTrial, { now })
        ].filter(Boolean) });
      const result = startPromotionPlan({ state, trialPromotion, candidateId: body.candidateId,
        phrase: body.phrase, confirm: body.confirm === true, now });
      if (!result.ok) return response.status(["plan_active", "candidate_not_ready"].includes(result.error) ? 409 : 400)
        .json({ error: result.error, message: result.message, action: { type: "promote_trial", ...result } });
      state.promotionPlan = result.plan;
      recordOwnerAction(state, { action: "promote_trial", ok: true,
        detail: `proefoverdracht ${result.candidate.id}`, origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "promote_trial", ...result }, ownerActions: summarizeOwnerActions(state) });
    }
    if (action === "paper_protect") {
      if (body.confirm !== true) return response.status(400).json({ error: "confirmation_required", action });
      const price = Number(body.price);
      if (!Number.isFinite(price) || price <= 0) return response.status(400).json({ error: "price_required", action });
      const result = paperProtectStop(state, { symbol: body.symbol || null, price, now });
      if (!result.changed) return response.status(409).json({ error: result.reason, action: { type: "paper_protect", ...result } });
      state.position = result.ledger.position; state.events = result.ledger.events;
      recordOwnerAction(state, { action: "paper_protect", ok: true,
        detail: `papierstop hersteld voor ${result.position?.symbol || "positie"}`, origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "paper_protect", ok: true, position: result.position, reason: result.reason },
        ownerActions: summarizeOwnerActions(state) });
    }
    if (action === "pattern_review") {
      const groupId = String(body.groupId || "").trim().toLowerCase().slice(0, 120);
      const choice = String(body.choice || body.reviewAction || "").trim().toLowerCase();
      if (!/^[a-z0-9:_+\-|.]{2,120}$/.test(groupId) || !REVIEW_ACTIONS.includes(choice)) {
        return response.status(400).json({ error: "invalid_pattern_review", action });
      }
      const reviewDecisions = addPatternReviewDecision(state.patternReviewDecisions, {
        groupId, label: String(body.label || groupId).slice(0, 80),
        version: String(body.version || "pattern-rules-v2").slice(0, 40), action: choice,
        note: body.note, snapshot: body.snapshot, origin, at: now
      });
      state.patternReviewDecisions = reviewDecisions;
      recordOwnerAction(state, { action: "pattern_review", ok: true,
        detail: `${choice}: ${groupId}`.slice(0, 200), origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "pattern_review", ok: true, groupId, choice, actionLabel: REVIEW_ACTION_LABELS[choice],
          reviewDecisions: normalizePatternReviewDecisions(reviewDecisions) },
        ownerActions: summarizeOwnerActions(state) });
    }
    if (action === "weekly_decision") {
      const choiceId = String(body.choiceId || "").trim().toLowerCase();
      const option = String(body.option || "").trim().toLowerCase();
      if (!/^[a-z0-9_]{2,40}$/.test(choiceId) || !/^[a-z0-9_]{2,40}$/.test(option)) {
        return response.status(400).json({ error: "invalid_decision", action });
      }
      const week = weeklyKey(now);
      const seed = normalizeWeeklyReview({ ...(state.weeklyReview || {}), weekKey: week, choices: [
        { id: choiceId, title: choiceId, options: [{ id: option, label: option }], evidence: [] }
      ] });
      const result = applyWeeklyDecision(seed, { choiceId, option, note: body.note, now });
      if (!result.ok) return response.status(400).json({ error: result.error, action });
      state.weeklyReview = normalizeWeeklyReview({ ...seed, weekKey: week, decisions: result.review.decisions });
      recordOwnerAction(state, { action: "weekly_decision", ok: true, detail: `${choiceId}: ${option}`, origin }, now);
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live",
        action: { type: "weekly_decision", ...result.review }, ownerActions: summarizeOwnerActions(state) });
    }

    // Stopping is always one click and never blocked.
    if (mode === "paper") {
      if (tradingMode(state) === "live") stopLive(state, "manual_stop", now);
      else state.tradingMode = "paper";
      recordOwnerAction(state, { action: "mode_paper", ok: true, detail: "handel naar papier", origin }, now);
      await saveState(state, lock);
      return response.status(200).json({ ...liveSummary(state), liveTradingEnabled: false, ownerActions: summarizeOwnerActions(state) });
    }

    const stepUp = checkStepUp("live_start", body);
    if (!stepUp.ok) return response.status(400).json({ error: "confirmation_required", phrase: stepUp.expected });
    const blockers = readinessBlockers({ state, now });
    const [preflight, benchmark] = await Promise.all([livePreflight({ now }), benchmarkBlockers({ state, now })]);
    blockers.push(...preflightBlockers(preflight));
    blockers.push(...benchmark.blockers);
    if (blockers.length) return response.status(409).json({ error: "not_ready", blockers, preflight, benchmark: benchmark.hurdle });
    startLive(state, now);
    recordOwnerAction(state, { action: "mode_live", ok: true, detail: "handel naar live", origin }, now);
    await saveState(state, lock);
    return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: true, ownerActions: summarizeOwnerActions(state) });
  } catch (error) {
    return response.status(503).json({ error: "mode_change_failed", message: error.message });
  } finally {
    await releasePaperLock(lock).catch(() => {});
  }
}
