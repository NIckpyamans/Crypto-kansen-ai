// Read-only external watchdog endpoint, reached as /api/status?action=watchdog.
// It accepts the cron secret (Bearer) so a separate scheduler can probe it
// without owner credentials. It never changes state.
import { plannerSummary } from "./cadence.js";
import { watchdogCheck } from "./independent-watchdog.js";
import { initialLedger } from "./paper.js";
import { requirePaperCheck } from "./security.js";
import { loadState, storeAvailable } from "./store.js";

export async function watchdogHandler(request, response) {
  if (!requirePaperCheck(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing", status: "alert" });
  try {
    const state = await loadState(initialLedger);
    const now = Date.now();
    const result = watchdogCheck(state, now);
    return response.status(200).json({ ...result, planner: plannerSummary(state.cadence, now),
      tradingMode: state.tradingMode === "live" ? "live" : "paper" });
  } catch (error) {
    return response.status(503).json({ error: "state_unavailable", message: error.message, status: "alert" });
  }
}
