import { readFileSync } from "node:fs";
import { buildDesk } from "../lib/desk.js";
import { requireOwner } from "../lib/security.js";

function readStrategyReport() {
  try { return JSON.parse(readFileSync(new URL("../research/strategy-report.json", import.meta.url), "utf8")); }
  catch { return null; }
}

// Owner-only, read-only live desk: public Bitvavo market data and the ten
// analyst bots. No route here places an order or changes the paper ledger.
// `selfcheck=1` asks the desk to test its own storage and journal write.
export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "private, no-store");
  const url = new URL(request.url || "/", "https://local.invalid");
  try {
    const desk = await buildDesk({
      symbol: url.searchParams.get("symbol") || undefined,
      fresh: url.searchParams.get("fresh") === "1",
      selfcheck: url.searchParams.get("selfcheck") === "1",
      now: Date.now(), strategyReport: readStrategyReport()
    });
    return response.status(200).json(desk);
  } catch (error) {
    const message = error?.message === "ticker_unavailable" || error?.message === "no_allowed_eur_markets"
      ? "Live marktdata van Bitvavo is tijdelijk niet beschikbaar."
      : "De live AI-desk is tijdelijk niet beschikbaar.";
    return response.status(503).json({ error: "desk_unavailable", message });
  }
}
