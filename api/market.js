import { collectMarket } from "../lib/market.js";
import { requireOwner } from "../lib/security.js";

export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  try {
    const market = await collectMarket();
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json({ ...market, protectedSymbols: ["XRP", "ONDO"], liveTrading: false });
  } catch (error) {
    return response.status(503).json({ error: "market_data_unavailable", message: error?.message || "Marktdata niet beschikbaar.", generatedAt: new Date().toISOString() });
  }
}
