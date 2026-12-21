import { requireOwner } from "../lib/security.js";
import { initialLedger } from "../lib/paper.js";
import { loadState, readSource, storeAvailable, writeSource } from "../lib/store.js";
import { governorFromEnv, ledgerGovernor } from "../lib/risk-rules.js";
import { MAX_BODY_BYTES, assessSignal, authorizeSignal, canonicalJson, nextInbox } from "../lib/signal-intake.js";

const INBOX_KEY = "signals-inbox";

function readBody(request) {
  const body = request.body;
  if (body === null || body === undefined) return { parsed: null, raw: "" };
  if (typeof body === "string") {
    const raw = body;
    try { return { parsed: JSON.parse(raw), raw }; } catch { return { parsed: undefined, raw }; }
  }
  if (typeof body === "object") return { parsed: body, raw: canonicalJson(body) };
  return { parsed: undefined, raw: String(body) };
}

// GET: owner-only view of the inbox for the dashboard. POST: signed webhook
// from TradingView, Hermes or any script. No route here can place an order.
export default async function handler(request, response) {
  response.setHeader("Cache-Control", "private, no-store");
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });
  const now = Date.now();
  const governor = governorFromEnv();

  if (request.method === "GET") {
    if (!requireOwner(request, response)) return;
    try {
      const inbox = await readSource(INBOX_KEY) || { version: 1, updatedAt: null, signals: [], seen: [] };
      const state = await loadState(initialLedger);
      return response.status(200).json({
        configured: Boolean(process.env.SIGNAL_WEBHOOK_SECRET), inbox, governor: ledgerGovernor(state, governor, now),
        schema: { version: "1.0", fields: ["schema_version", "event_id", "strategy", "symbol", "timeframe", "direction", "price", "timestamp"] }
      });
    } catch (error) {
      return response.status(503).json({ error: "signals_unavailable", message: error.message });
    }
  }
  if (request.method !== "POST") return response.status(405).json({ error: "method_not_allowed" });

  const { parsed, raw } = readBody(request);
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return response.status(413).json({ error: "body_too_large" });
  const bodyToken = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.token : undefined;
  const auth = authorizeSignal(request, raw, process.env.SIGNAL_WEBHOOK_SECRET, bodyToken);
  if (!auth.ok) return response.status(auth.status).json({ error: auth.error });
  if (parsed === undefined || parsed === null || typeof parsed !== "object") return response.status(400).json({ error: "invalid_json" });
  // Never store or echo the webhook secret that TradingView sends in the message.
  if (bodyToken !== undefined) delete parsed.token;

  try {
    const inbox = await readSource(INBOX_KEY) || { version: 1, updatedAt: null, signals: [], seen: [] };
    const state = await loadState(initialLedger);
    const record = assessSignal(parsed, { now, ledger: state, governor });
    const result = nextInbox(inbox, record, now);
    if (result.duplicate) return response.status(200).json({ accepted: false, record: result.duplicateRecord, duplicate: true });
    await writeSource(INBOX_KEY, result.inbox);
    return response.status(200).json({ accepted: record.status === "ACCEPTED", record, duplicate: false });
  } catch (error) {
    return response.status(503).json({ error: "signal_not_stored", message: error.message });
  }
}
