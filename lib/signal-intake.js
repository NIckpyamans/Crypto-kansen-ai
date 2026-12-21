// External signal intake in the style of the TradingView x Hermes, Grok 24/7 and
// Bank Nifty x JEV/Opus guides: authenticated webhook, strict schema, fresh
// timestamps, idempotent event ids, deterministic risk gate and a structured
// decision record. Observation only: the action is always WATCH, never an order.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ALLOWED_SYMBOLS, PROTECTED_SYMBOLS } from "./config.js";
import { DEFAULT_GOVERNOR, ledgerGovernor } from "./risk-rules.js";

export const SIGNAL_SCHEMA_VERSION = "1.0";
export const SIGNAL_TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h"];
export const SIGNAL_DIRECTIONS = ["LONG", "SHORT"];
export const MAX_BODY_BYTES = 4096;
export const MAX_INBOX = 30;
export const MAX_SEEN = 200;
export const MAX_SIGNAL_AGE_SECONDS = 120;
// Unknown fields are refused (JARVIS report parser rule): a smuggled
// "override_risk" must fail instead of being ignored.
export const SIGNAL_FIELDS = ["schema_version", "event_id", "strategy", "symbol", "timeframe", "direction", "price", "timestamp"];
const EVENT_ID = /^[A-Za-z0-9_.:-]{6,80}$/;
const STRATEGY_NAME = /^[a-z0-9_]+_v\d+$/;

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function equalText(left, right) {
  const a = Buffer.from(String(left)), b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Four accepted proofs, all against SIGNAL_WEBHOOK_SECRET:
//   Authorization: Bearer <secret>        (scripts, Hermes with headers)
//   X-Signature: sha256=<hmac hex>        (HMAC over the canonical JSON body)
//   body field "token"                    (TradingView alerts only send a message)
//   ?token=<secret>                       (TradingView webhook URL)
// The body token is removed before the alert is validated, stored or echoed.
export function authorizeSignal(request, rawText, secret = process.env.SIGNAL_WEBHOOK_SECRET, bodyToken) {
  if (!secret) return { ok: false, status: 503, error: "webhook_secret_missing" };
  const headers = request.headers || {};
  const bearer = String(headers.authorization || "");
  if (bearer.startsWith("Bearer ") && equalText(bearer.slice(7), secret)) return { ok: true };
  const signature = String(headers["x-signature"] || "").replace(/^sha256=/i, "").trim().toLowerCase();
  if (signature) {
    const expected = createHmac("sha256", secret).update(rawText).digest("hex");
    if (equalText(signature, expected)) return { ok: true };
  }
  const token = new URL(request.url || "/", "https://local.invalid").searchParams.get("token");
  if (token && equalText(token, secret)) return { ok: true };
  if (typeof bodyToken === "string" && equalText(bodyToken, secret)) return { ok: true };
  return { ok: false, status: 401, error: "unauthorized" };
}

const reject = (reason, base = {}) => ({ ...base, status: "REJECTED", reason, action: "NO_ACTION" });

// Deterministic analysis of one alert. Same input, same result; no randomness
// and no network. `ledger` is the paper register for the risk gate.
export function assessSignal(payload, { now = Date.now(), maxAgeSeconds = MAX_SIGNAL_AGE_SECONDS, ledger = null, governor = DEFAULT_GOVERNOR } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return reject("invalid_schema");
  const unknown = Object.keys(payload).filter((key) => !SIGNAL_FIELDS.includes(key));
  if (unknown.length) return reject("unknown_field", { event_id: typeof payload.event_id === "string" ? payload.event_id : null, unknownFields: unknown.slice(0, 10) });
  const { schema_version, event_id, strategy, symbol, timeframe, direction, price, timestamp } = payload;
  if (schema_version !== SIGNAL_SCHEMA_VERSION) return reject("unsupported_schema_version", { event_id: typeof event_id === "string" ? event_id : null });
  const base = { event_id, strategy, symbol: typeof symbol === "string" ? symbol.toUpperCase() : symbol, timeframe, direction, price, receivedAt: now };
  if (typeof event_id !== "string" || !EVENT_ID.test(event_id)) return reject("invalid_event_id", base);
  if (typeof strategy !== "string" || !STRATEGY_NAME.test(strategy)) return reject("unversioned_strategy", base);
  if (typeof symbol !== "string" || !/^[A-Z0-9]{2,15}$/.test(symbol.toUpperCase())) return reject("invalid_symbol", base);
  const ticker = symbol.toUpperCase();
  if (PROTECTED_SYMBOLS.has(ticker)) return reject("protected_symbol", base);
  if (!ALLOWED_SYMBOLS.has(ticker)) return reject("unsupported_symbol", base);
  if (!SIGNAL_TIMEFRAMES.includes(timeframe) || !SIGNAL_DIRECTIONS.includes(direction)) return reject("invalid_schema", base);
  if (!Number.isFinite(price) || price <= 0) return reject("invalid_price", base);
  const eventAt = typeof timestamp === "number" ? timestamp : Date.parse(String(timestamp ?? ""));
  if (!Number.isFinite(eventAt)) return reject("invalid_timestamp", base);
  if (eventAt > now + 30000) return reject("future_timestamp", base);
  if (now - eventAt > maxAgeSeconds * 1000) return reject("stale_signal", { ...base, eventAt });
  const risk = ledger ? ledgerGovernor(ledger, governor, now) : null;
  if (risk && !risk.allowed) return reject(risk.reason, { ...base, eventAt, risk });
  return {
    ...base, schema_version: SIGNAL_SCHEMA_VERSION, eventAt, latencyMs: now - eventAt,
    status: "ACCEPTED", reason: "ok", action: "WATCH", risk
  };
}

// Hash-chained inbox (JARVIS audit log): every stored record carries seq,
// prevHash and hash = sha256(prevHash + canonical_json({seq, record})). Any
// change, removal or reorder inside the retained window breaks verifyInbox.
const GENESIS = "GENESIS";
function chainHash(prevHash, seq, body) {
  return createHash("sha256").update(prevHash + canonicalJson({ seq, record: body })).digest("hex");
}
function chainSignals(signals) {
  let prevHash = GENESIS;
  return signals.map((signal, index) => {
    const { seq: _seq, prevHash: _prev, hash: _hash, ...body } = signal;
    const seq = index + 1;
    const hash = chainHash(prevHash, seq, body);
    const entry = { ...body, seq, prevHash, hash };
    prevHash = hash;
    return entry;
  });
}
// Recompute the chain and compare it with what is stored.
export function verifyInbox(inbox) {
  const signals = Array.isArray(inbox?.signals) ? inbox.signals : [];
  let prevHash = GENESIS;
  for (let index = 0; index < signals.length; index++) {
    const { seq, prevHash: storedPrev, hash: storedHash, ...body } = signals[index];
    const expected = chainHash(prevHash, index + 1, body);
    if (seq !== index + 1 || storedPrev !== prevHash || storedHash !== expected) {
      return { ok: false, entries: signals.length, brokenAt: index + 1 };
    }
    prevHash = expected;
  }
  return { ok: true, entries: signals.length, brokenAt: null };
}

// Duplicate deliveries (webhook retries) must not create two entries.
export function nextInbox(inbox, record, now = Date.now()) {
  const current = inbox && Array.isArray(inbox.signals) ? inbox : { version: 1, updatedAt: null, signals: [], seen: [] };
  const seen = Array.isArray(current.seen) ? current.seen : [];
  if (record.event_id && seen.includes(record.event_id)) {
    return { inbox: current, duplicate: true, duplicateRecord: { ...record, status: "REJECTED", reason: "duplicate_event", action: "NO_ACTION" } };
  }
  const existing = chainSignals(current.signals);
  const previousHash = existing.length ? existing[existing.length - 1].hash : GENESIS;
  const seq = existing.length + 1;
  const { seq: _seq, prevHash: _prev, hash: _hash, ...body } = record;
  const hash = chainHash(previousHash, seq, body);
  const signals = chainSignals([...existing, { ...body, seq, prevHash: previousHash, hash }].slice(-MAX_INBOX));
  const nextSeen = record.event_id ? [...seen, record.event_id].slice(-MAX_SEEN) : seen;
  return { inbox: { version: 1, updatedAt: now, signals, seen: nextSeen }, duplicate: false };
}
