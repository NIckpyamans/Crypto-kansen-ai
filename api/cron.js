import { advancePaperTrial } from "../lib/engine.js";
import { collectMarket } from "../lib/market.js";
import { initialLedger } from "../lib/paper.js";
import { requireCron } from "../lib/security.js";
import { loadState, saveState, storeAvailable } from "../lib/store.js";

export default async function handler(request, response) {
  if (!requireCron(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });
  try {
    const now = Date.now();
    const [state, market] = await Promise.all([loadState(initialLedger), collectMarket(now)]);
    const next = advancePaperTrial(state, market, now);
    await saveState(next);
    return response.status(200).json({ ok: true, mode: "paper", liveTrading: false, at: new Date(now).toISOString(), startedAt: next.startedAt, endsAt: next.endsAt, pending: next.pending?.symbol || null, position: next.position?.symbol || null, reviewed: Boolean(next.reviewedAt) });
  } catch (error) {
    console.error("paper_cron_failed", error);
    return response.status(503).json({ error: "paper_cron_failed", message: error.message });
  }
}
