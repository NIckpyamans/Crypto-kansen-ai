import { initialLedger } from "../lib/paper.js";
import { requireOwner } from "../lib/security.js";
import { loadState, storeAvailable } from "../lib/store.js";

export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (!storeAvailable()) return response.status(200).json({ mode: "paper", liveTrading: false, ready: false, ledger: initialLedger(), blocker: "Blijvende opslag moet nog in Vercel worden gekoppeld." });
  try {
    return response.status(200).json({ mode: "paper", liveTrading: false, ready: true, ledger: await loadState(initialLedger) });
  } catch (error) {
    return response.status(503).json({ error: "state_unavailable", message: error.message });
  }
}
