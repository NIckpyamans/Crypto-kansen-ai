import { requireOwner } from "../lib/security.js";
import { initialLedger } from "../lib/paper.js";
import { loadState, storeAvailable } from "../lib/store.js";
import { runExecutionPreflight } from "../lib/execution-preflight.js";

// Owner-only, read-only check for paper readiness and real-order preconditions.
// It calls only read endpoints and never places an order.
export default async function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "private, no-store");
  const url = new URL(request.url || "/", "https://local.invalid");
  const symbol = (url.searchParams.get("symbol") || "").toUpperCase() || null;
  const storageConfigured = storeAvailable();
  let state = null;
  if (storageConfigured) {
    try { state = await loadState(initialLedger); } catch { state = null; }
  } else {
    state = initialLedger();
  }
  try {
    const result = await runExecutionPreflight({ state, symbol, env: process.env, now: Date.now(), storageConfigured });
    return response.status(200).json(result);
  } catch (error) {
    return response.status(503).json({ error: "preflight_unavailable", message: "De uitvoeringscontrole is tijdelijk niet beschikbaar." });
  }
}
