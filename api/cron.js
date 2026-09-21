import { advancePaperTrial } from "../lib/engine.js";
import { collectMarket } from "../lib/market.js";
import { initialLedger } from "../lib/paper.js";
import { recordCheck } from "../lib/review.js";
import { requirePaperCheck } from "../lib/security.js";
import { loadState, saveState, storeAvailable, acquirePaperLock, releasePaperLock } from "../lib/store.js";

export default async function handler(request, response) {
  if (!requirePaperCheck(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });
  let lock;
  try {
    lock = await acquirePaperLock();
    if (!lock) return response.status(409).json({error:'paper_check_in_progress'});
    const now = Date.now();
    const state = await loadState(initialLedger);
    const market = await collectMarket(now, [state.position?.symbol, state.pending?.symbol].filter(Boolean));
    const next = advancePaperTrial(state, market, now);
    recordCheck(next, market, now);
    next.lastCheck = market.health;
    await saveState(next, lock);
    return response.status(market.health.ok ? 200 : 503).json({ ok: market.health.ok, mode: "paper", liveTrading: false, at: new Date(now).toISOString(), dataHealthy: market.health.ok, health: market.health, startedAt: next.startedAt, endsAt: next.endsAt, pending: next.pending?.symbol || null, position: next.position?.symbol || null, reviewed: Boolean(next.reviewedAt) });
  } catch (error) {
    console.error("paper_cron_failed", error);
    return response.status(503).json({ error: "paper_cron_failed", message: error.message });
  } finally {
    if (lock) await releasePaperLock(lock).catch(() => console.error('paper_lock_release_failed'));
  }
}
