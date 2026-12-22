import { plannerSummary } from "../lib/cadence.js";
import { liveSummary, tradingMode } from "../lib/live.js";
import { initialLedger } from "../lib/paper.js";
import { requireOwner } from "../lib/security.js";
import { loadState, storeAvailable } from "../lib/store.js";
import { researchSummary } from "../lib/research.js";
import { preflightHandler } from "../lib/preflight-endpoint.js";

export default async function handler(request, response) {
  const action = request.query?.action || new URL(request.url || "/", "https://local.invalid").searchParams.get("action");
  if (action === "preflight") return preflightHandler(request, response);
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (!storeAvailable()) return response.status(200).json({ mode: "paper", liveTrading: false, ready: false, ledger: initialLedger(), planner: null, blocker: "Blijvende opslag moet nog in Vercel worden gekoppeld." });
  try {
    const ledger = await loadState(initialLedger);
    const {research, shadowPortfolios, ...publicLedger} = ledger;
    return response.status(200).json({ mode: "paper", liveTrading: tradingMode(publicLedger) === "live", ready: true, ledger: publicLedger, research: researchSummary(research),
      planner: plannerSummary(publicLedger.cadence), trading: liveSummary(publicLedger),
      integrations:{coingeckoDemoConfigured:Boolean(process.env.COINGECKO_DEMO_API_KEY)} });
  } catch (error) {
    return response.status(503).json({ error: "state_unavailable", message: error.message });
  }
}
