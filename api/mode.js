import { requireOwner } from "../lib/security.js";
import { initialLedger } from "../lib/paper.js";
import { acquirePaperLock, loadState, releasePaperLock, saveState, storeAvailable } from "../lib/store.js";
import { LIVE_CONFIRM_PHRASE, livePreflight, liveSummary, preflightBlockers, readinessBlockers, startLive, stopLive, tradingMode } from "../lib/live.js";
import { emergencyExitLive, recoverOrderOnDemand } from "../lib/live-actions.js";
import { alertChannels, deliverAlerts } from "../lib/alert-delivery.js";
import { normalizeAlertPreferences, summarizeAlertPreferences, updateAlertPreferences } from "../lib/alert-preferences.js";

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
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });

  if (request.method === "GET") {
    try {
      const state = await loadState(initialLedger);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: tradingMode(state) === "live" });
    } catch (error) {
      return response.status(503).json({ error: "state_unavailable", message: error.message });
    }
  }

  if (request.method !== "POST") return response.status(405).json({ error: "method_not_allowed" });
  if (!sameOrigin(request)) return response.status(403).json({ error: "cross_origin_blocked" });
  const body = readBody(request);
  const action = body.action === "emergency_exit" ? "emergency_exit"
    : body.action === "recover_order" ? "recover_order"
    : body.action === "test_alert" ? "test_alert"
    : body.action === "alert_preferences" ? "alert_preferences" : null;
  const mode = body.mode === "live" ? "live" : body.mode === "paper" ? "paper" : null;
  if (!action && !mode) return response.status(400).json({ error: "invalid_mode" });

  if (action === "test_alert") {
    const now = Date.now();
    const channels = alertChannels(process.env);
    const delivery = await deliverAlerts({ items: [{ id: `test_alert|${now}`, kind: "test_alert", tone: "neutral",
      title: "Testmelding Crypto Kansen AI", text: `Testmelding via ${[channels.webhook && "webhook", channels.email && "e-mail"].filter(Boolean).join(" en ") || "geen kanaal"}. De paperbot en livehandel veranderen niet.`,
      symbol: null, at: now }], now });
    const status = delivery.sent.length ? "sent" : delivery.failed.length ? "failed" : "no_channels";
    return response.status(status === "failed" ? 502 : 200).json({ action: { type: "test_alert", status,
      channels: delivery.channels, sent: delivery.sent, failed: delivery.failed } });
  }

  const lock = await acquirePaperLock();
  if (!lock) return response.status(409).json({ error: "paper_cycle_busy", message: "De minuutcontrole houdt het register vast; probeer het zo opnieuw." });
  const now = Date.now();
  try {
    const state = await loadState(initialLedger);

    if (action === "emergency_exit") {
      if (body.confirm !== true) return response.status(400).json({ error: "confirmation_required", action });
      const result = await emergencyExitLive(state, { now });
      if (result.status === "no_position") return response.status(409).json({ error: "no_live_position", message: "Er is geen gevolgde live-positie om te verkopen." });
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(result.status === "ok" ? 200 : 409).json({ ...liveSummary(state, preflight),
        liveTradingEnabled: tradingMode(state) === "live", action: { type: "emergency_exit", ...result } });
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
    if (action === "recover_order") {
      const result = await recoverOrderOnDemand(state, { now, confirmNoFill: body.confirmNoFill === true });
      await saveState(state, lock);
      const preflight = await livePreflight();
      return response.status(200).json({ ...liveSummary(state, preflight),
        liveTradingEnabled: tradingMode(state) === "live", action: { type: "recover_order", ...result } });
    }

    // Stopping is always one click and never blocked.
    if (mode === "paper") {
      if (tradingMode(state) === "live") stopLive(state, "manual_stop", now);
      else state.tradingMode = "paper";
      await saveState(state, lock);
      return response.status(200).json({ ...liveSummary(state), liveTradingEnabled: false });
    }

    if (String(body.phrase || "").trim().toUpperCase() !== LIVE_CONFIRM_PHRASE) {
      return response.status(400).json({ error: "confirmation_required", phrase: LIVE_CONFIRM_PHRASE });
    }
    const blockers = readinessBlockers({ state });
    const preflight = await livePreflight();
    blockers.push(...preflightBlockers(preflight));
    if (blockers.length) return response.status(409).json({ error: "not_ready", blockers, preflight });
    startLive(state, now);
    await saveState(state, lock);
    return response.status(200).json({ ...liveSummary(state, preflight), liveTradingEnabled: true });
  } catch (error) {
    return response.status(503).json({ error: "mode_change_failed", message: error.message });
  } finally {
    await releasePaperLock(lock).catch(() => {});
  }
}
