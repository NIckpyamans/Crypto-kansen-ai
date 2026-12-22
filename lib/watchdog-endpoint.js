// External watchdog endpoint, reached as /api/status?action=watchdog. It accepts
// the cron secret (Bearer) so a separate scheduler can probe it without owner
// credentials. By default it only reads state; with WATCHDOG_ACTIONS=1 it runs
// the safe recovery actions under the normal paper lock and saves the result.
import { plannerSummary } from "./cadence.js";
import { watchdogCheck } from "./independent-watchdog.js";
import { watchdogActionConfig, runWatchdogActions } from "./watchdog-actions.js";
import { initialLedger } from "./paper.js";
import { requirePaperCheck } from "./security.js";
import { acquirePaperLock, loadState, releasePaperLock, saveState, storeAvailable } from "./store.js";

export async function watchdogHandler(request, response) {
  if (!requirePaperCheck(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing", status: "alert" });
  const config = watchdogActionConfig(process.env);
  const now = Date.now();
  if (!config.enabled) {
    try {
      const state = await loadState(initialLedger);
      const result = watchdogCheck(state, now, { actionsEnabled: false });
      return response.status(200).json({ ...result, planner: plannerSummary(state.cadence, now),
        tradingMode: state.tradingMode === "live" ? "live" : "paper", actions: { enabled: false, executed: [] } });
    } catch (error) {
      return response.status(503).json({ error: "state_unavailable", message: error.message, status: "alert" });
    }
  }
  const lock = await acquirePaperLock();
  if (!lock) {
    try {
      const state = await loadState(initialLedger);
      const result = watchdogCheck(state, now, { actionsEnabled: true });
      return response.status(200).json({ ...result, status: "warn", busy: true,
        summary: "Buitenwacht wacht: de minuutcontrole houdt het register vast.",
        planner: plannerSummary(state.cadence, now), tradingMode: state.tradingMode === "live" ? "live" : "paper",
        actions: { enabled: true, executed: [] } });
    } catch (error) {
      return response.status(503).json({ error: "state_unavailable", message: error.message, status: "alert" });
    }
  }
  try {
    const state = await loadState(initialLedger);
    const run = await runWatchdogActions(state, { env: process.env, now });
    if (run.actions.some((action) => action.status === "ok")) await saveState(state, lock);
    const result = watchdogCheck(state, now, { actionsEnabled: true });
    return response.status(200).json({ ...result, planner: plannerSummary(state.cadence, now),
      tradingMode: state.tradingMode === "live" ? "live" : "paper",
      actions: { enabled: true, executed: run.actions } });
  } catch (error) {
    return response.status(503).json({ error: "state_unavailable", message: error.message, status: "alert" });
  } finally {
    await releasePaperLock(lock).catch(() => {});
  }
}
