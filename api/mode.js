import { requireOwner } from "../lib/security.js";
import { initialLedger } from "../lib/paper.js";
import { acquirePaperLock, loadState, releasePaperLock, saveState, storeAvailable } from "../lib/store.js";
import { LIVE_CONFIRM_PHRASE, livePreflight, liveSummary, preflightBlockers, readinessBlockers, startLive, stopLive, tradingMode } from "../lib/live.js";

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
  const mode = body.mode === "live" ? "live" : body.mode === "paper" ? "paper" : null;
  if (!mode) return response.status(400).json({ error: "invalid_mode" });

  const lock = await acquirePaperLock();
  if (!lock) return response.status(409).json({ error: "paper_cycle_busy", message: "De minuutcontrole houdt het register vast; probeer het zo opnieuw." });
  const now = Date.now();
  try {
    const state = await loadState(initialLedger);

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
