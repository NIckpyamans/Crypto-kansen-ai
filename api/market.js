import { collectMarket } from "../lib/market.js";
import { initialLedger } from "../lib/paper.js";
import { requireOwner } from "../lib/security.js";
import { loadState, storeAvailable } from "../lib/store.js";

export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  try {
    const ledger = storeAvailable() ? await loadState(initialLedger) : initialLedger();
    const trackedSymbols = [ledger.position?.symbol, ledger.pending?.symbol].filter(Boolean);
    const market = await collectMarket(Date.now(), trackedSymbols);
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json({ ...market, protectedSymbols: ["XRP", "ONDO"], liveTrading: false });
  } catch (error) {
    return response.status(503).json({ error: "market_data_unavailable", message: error?.message || "Marktdata niet beschikbaar.", generatedAt: new Date().toISOString() });
  }
}
