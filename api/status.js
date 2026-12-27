import { plannerSummary } from "../lib/cadence.js";
import { liveSummary, tradingMode } from "../lib/live.js";
import { liveLogCsv, summarizeLiveLog } from "../lib/live-log.js";
import { initialLedger } from "../lib/paper.js";
import { requireOwner } from "../lib/security.js";
import { loadState, loadStateCore, storeAvailable } from "../lib/store.js";
import { researchSummary } from "../lib/research.js";
import { preflightHandler } from "../lib/preflight-endpoint.js";
import { backupHandler } from "../lib/backup-endpoint.js";
import { watchdogHandler } from "../lib/watchdog-endpoint.js";
import { runShadowFaultScenarios } from "../lib/shadow-exchange.js";

export default async function handler(request, response) {
  const url = new URL(request.url || "/", "https://local.invalid");
  const action = request.query?.action || url.searchParams.get("action");
  const compact = url.searchParams.get("compact") === "1";
  if (action === "preflight") return preflightHandler(request, response);
  if (action === "watchdog") return watchdogHandler(request, response);
  if (action === "backup") return backupHandler(request, response);
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (action === "shadow-exchange") {
    try { return response.status(200).json(await runShadowFaultScenarios()); }
    catch (error) { return response.status(500).json({ error: "shadow_exchange_failed", message: error.message }); }
  }
  if (action === "live-log") {
    if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });
    try {
      const ledger = await loadState(initialLedger);
      const format = new URL(request.url || "/", "https://local.invalid").searchParams.get("format") || "json";
      if (format === "csv") {
        response.setHeader("Content-Type", "text/csv; charset=utf-8");
        response.setHeader("Content-Disposition", 'attachment; filename="live-handelslog.csv"');
        return response.status(200).send(liveLogCsv(ledger));
      }
      return response.status(200).json(summarizeLiveLog(ledger));
    } catch (error) {
      return response.status(503).json({ error: "state_unavailable", message: error.message });
    }
  }
  if (!storeAvailable()) return response.status(200).json({ mode: "paper", liveTrading: false, ready: false, ledger: initialLedger(), planner: null, blocker: "Blijvende opslag moet nog in Vercel worden gekoppeld." });
  try {
    if (compact) {
      // Fifteen-minute browser polling reads only the active ledger and the
      // small scheduler snapshot. Cold analyses stay on the initial full load
      // and on explicit exports.
      const ledger = await loadStateCore(initialLedger, { component: 'review' });
      const { research, shadowPortfolios, ...publicLedger } = ledger;
      return response.status(200).json({ compact: true, mode: "paper", liveTrading: tradingMode(publicLedger) === "live", ready: true,
        ledger: publicLedger, planner: plannerSummary(publicLedger.cadence), trading: liveSummary(publicLedger),
        integrations:{coingeckoDemoConfigured:Boolean(process.env.COINGECKO_DEMO_API_KEY)} });
    }
    const ledger = await loadState(initialLedger);
    const {research, shadowPortfolios, ...publicLedger} = ledger;
    return response.status(200).json({ mode: "paper", liveTrading: tradingMode(publicLedger) === "live", ready: true, ledger: publicLedger, research: researchSummary(research),
      planner: plannerSummary(publicLedger.cadence), trading: liveSummary(publicLedger),
      integrations:{coingeckoDemoConfigured:Boolean(process.env.COINGECKO_DEMO_API_KEY)} });
  } catch (error) {
    return response.status(503).json({ error: "state_unavailable", message: error.message });
  }
}
