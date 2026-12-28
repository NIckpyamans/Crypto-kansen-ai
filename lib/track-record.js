// Staat van dienst: record what a bot said about direction, then measure the
// move after 15 minutes, 1, 4, 24 hours and 7 days. Outcomes are stored as
// small counters per bot, horizon and CHIEF regime so the record stays compact
// and within Redis budget. A Wilson 95% band calibrates the interpretation of
// hit rates from the observed outcomes instead of a hand-picked win-rate limit.
import { AGENTS } from "./agents.js";
import { EXECUTION_COST_RATE } from "./config.js";

export const TRACK_RECORD_HORIZONS = Object.freeze([
  { key: "15m", ms: 15 * 60000, label: "15 min" },
  { key: "1h", ms: 3600000, label: "1 uur" },
  { key: "4h", ms: 4 * 3600000, label: "4 uur" },
  { key: "24h", ms: 24 * 3600000, label: "24 uur" },
  { key: "7d", ms: 7 * 24 * 3600000, label: "7 dagen" }
]);
export const TRACK_RECORD_REGIMES = Object.freeze([
  { key: "RISK_ON", label: "Risk-on" },
  { key: "NEUTRAAL", label: "Neutraal" },
  { key: "RISK_OFF", label: "Risk-off" },
  { key: "ONBEKEND", label: "Onbekend" }
]);
export const TRACK_RECORD_MAX_PENDING = 120;
export const TRACK_RECORD_REPEAT_MS = 4 * 3600000;
export const TRACK_RECORD_EXPIRE_MS = 8 * 24 * 3600000;
export const TRACK_RECORD_MIN_SAMPLE = 5;
export const TRACK_RECORD_CONFIDENCE_Z = 1.96;
export const TRACK_RECORD_COST_RATE = EXECUTION_COST_RATE;
const REGIME_KEYS = new Set(TRACK_RECORD_REGIMES.map((regime) => regime.key));
const HORIZON_KEYS = new Set(TRACK_RECORD_HORIZONS.map((horizon) => horizon.key));
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const AGENT_BY_ID = new Map(AGENTS.map((agent) => [agent.id, agent]));

const CALL_DEFS = Object.freeze([
  { agentId: "chief", rule: "Risk-on omhoog · risk-off omlaag",
    call: (agent) => agent.verdict === "RISK_ON" ? { kind: "RISK_ON", direction: "up" }
      : agent.verdict === "RISK_OFF" ? { kind: "RISK_OFF", direction: "down" } : null },
  { agentId: "scout", rule: "Kans · koers omhoog",
    call: (agent) => agent.verdict === "KANS" ? { kind: "KANS", direction: "up" } : null },
  { agentId: "sniper", rule: "Setup klaar · koers omhoog",
    call: (agent) => agent.verdict === "SETUP_KLAAR" ? { kind: "SETUP_KLAAR", direction: "up" } : null },
  { agentId: "whale", rule: "Bieddruk omhoog · laatdruk omlaag",
    call: (agent) => agent.verdict === "BID_HEAVY" ? { kind: "BID_HEAVY", direction: "up" }
      : agent.verdict === "ASK_HEAVY" ? { kind: "ASK_HEAVY", direction: "down" } : null },
  { agentId: "shill", rule: "Hype-alarm · koers omlaag",
    call: (agent) => agent.status === "HYPE_ALERT" ? { kind: "HYPE_ALERT", direction: "down" } : null },
  { agentId: "rug", rule: "Let op · koers omlaag",
    call: (agent) => agent.verdict === "LET_OP" ? { kind: "LET_OP", direction: "down" } : null }
]);

export const TRACKED_BOTS = Object.freeze(CALL_DEFS.map((def) => {
  const agent = AGENT_BY_ID.get(def.agentId);
  return { agentId: def.agentId, name: agent.name, color: agent.color, rule: def.rule };
}));
const TRACKED_IDS = new Set(CALL_DEFS.map((def) => def.agentId));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const EVIDENCE_STATES = new Set(["promising", "neutral", "negative", "below-baseline", "insufficient",
  "low-coverage", "limited", "unconfirmed", "regime-conflict", "none"]);

function emptyTrackRecord() {
  return { version: 1, feeRate: EXECUTION_COST_RATE, updatedAt: null, pending: [], stats: {}, inputStats: {}, last: {}, recent: {} };
}

function cleanEvidenceState(value) {
  const state = String(value || "none");
  return EVIDENCE_STATES.has(state) ? state : "none";
}

function cleanDue(due) {
  const result = {};
  for (const [key, at] of Object.entries(due && typeof due === "object" ? due : {})) {
    if (HORIZON_KEYS.has(key) && isNum(at)) result[key] = at;
  }
  return result;
}

export function normalizeTrackRecord(value) {
  const base = emptyTrackRecord();
  if (!value || typeof value !== "object") return base;
  const sameCostBasis = isNum(Number(value.feeRate)) && Math.abs(Number(value.feeRate) - EXECUTION_COST_RATE) < 1e-12;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  base.pending = (Array.isArray(value.pending) ? value.pending : []).map((item) => {
    if (!item || !TRACKED_IDS.has(item.agentId) || !SYMBOL.test(String(item.symbol || ""))) return null;
    const price = Number(item.price), at = Number(item.at);
    if (!(price > 0) || !isNum(at)) return null;
    const due = cleanDue(item.due);
    if (!Object.keys(due).length) return null;
    const rawBid = Number(item.bid), rawAsk = Number(item.ask);
    const spreadKnown = isNum(rawBid) && rawBid > 0 && isNum(rawAsk) && rawAsk >= rawBid;
    const bid = spreadKnown ? rawBid : price;
    const ask = spreadKnown ? rawAsk : price;
    return {
      agentId: item.agentId, kind: String(item.kind || ""), symbol: String(item.symbol).toUpperCase(),
      direction: item.direction === "down" ? "down" : "up", price, bid, ask, spreadKnown, at,
      regime: REGIME_KEYS.has(item.regime) ? item.regime : "ONBEKEND", due,
      packetId: item.packetId ? String(item.packetId).slice(0, 180) : null,
      evidenceState: cleanEvidenceState(item.evidenceState)
    };
  }).filter(Boolean).slice(-TRACK_RECORD_MAX_PENDING);
  for (const [agentId, horizons] of Object.entries(value.stats && typeof value.stats === "object" ? value.stats : {})) {
    if (!TRACKED_IDS.has(agentId) || !horizons || typeof horizons !== "object") continue;
    for (const [horizonKey, regimes] of Object.entries(horizons)) {
      if (!HORIZON_KEYS.has(horizonKey) || !regimes || typeof regimes !== "object") continue;
      for (const [regimeKey, bucket] of Object.entries(regimes)) {
        if (!REGIME_KEYS.has(regimeKey) || !bucket || typeof bucket !== "object") continue;
        const n = Math.max(0, Math.floor(Number(bucket.n) || 0));
        if (!n) continue;
        // Net stats from another fee model are not mixed with the current one.
        const netN = sameCostBasis ? Math.min(n, Math.max(0, Math.floor(Number(bucket.netN) || 0))) : 0;
        const netHits = sameCostBasis ? Math.min(netN, Math.max(0, Math.floor(Number(bucket.netHits) || 0))) : 0;
        base.stats[agentId] ||= {};
        base.stats[agentId][horizonKey] ||= {};
        base.stats[agentId][horizonKey][regimeKey] = {
          n, hits: Math.min(n, Math.max(0, Math.floor(Number(bucket.hits) || 0))),
          sumReturnPct: isNum(Number(bucket.sumReturnPct)) ? Number(bucket.sumReturnPct) : 0,
          netN, netHits,
          sumNetReturnPct: netN && isNum(Number(bucket.sumNetReturnPct)) ? Number(bucket.sumNetReturnPct) : 0
        };
      }
    }
  }
  for (const [agentId, states] of Object.entries(value.inputStats && typeof value.inputStats === "object" ? value.inputStats : {})) {
    if (!TRACKED_IDS.has(agentId) || !states || typeof states !== "object") continue;
    for (const [state, horizons] of Object.entries(states)) {
      if (!EVIDENCE_STATES.has(state) || !horizons || typeof horizons !== "object") continue;
      for (const [horizonKey, bucket] of Object.entries(horizons)) {
        if (!HORIZON_KEYS.has(horizonKey) || !bucket || typeof bucket !== "object") continue;
        const n = Math.max(0, Math.floor(Number(bucket.n) || 0));
        if (!n) continue;
        base.inputStats[agentId] ||= {};
        base.inputStats[agentId][state] ||= {};
        base.inputStats[agentId][state][horizonKey] = {
          n, hits: Math.min(n, Math.max(0, Math.floor(Number(bucket.hits) || 0))),
          sumReturnPct: isNum(Number(bucket.sumReturnPct)) ? Number(bucket.sumReturnPct) : 0,
          netN: Math.min(n, Math.max(0, Math.floor(Number(bucket.netN) || 0))),
          netHits: Math.min(n, Math.max(0, Math.floor(Number(bucket.netHits) || 0))),
          sumNetReturnPct: isNum(Number(bucket.sumNetReturnPct)) ? Number(bucket.sumNetReturnPct) : 0
        };
      }
    }
  }
  for (const [agentId, signature] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (TRACKED_IDS.has(agentId) && typeof signature === "string") base.last[agentId] = signature;
  }
  for (const [key, at] of Object.entries(value.recent && typeof value.recent === "object" ? value.recent : {})) {
    if (isNum(at)) base.recent[key] = at;
  }
  return base;
}

// Use the observed mid for the gross direction and the observed bid/ask for
// the net result after fees and spread. Missing bid/ask fall back to mid so
// older or partial quotes still work.
function quoteParts(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const mid = isNum(quote.mid) && quote.mid > 0 ? quote.mid : isNum(quote.price) && quote.price > 0 ? quote.price : null;
  if (mid === null) return null;
  const rawBid = Number(quote.bid), rawAsk = Number(quote.ask);
  const spread = isNum(rawBid) && rawBid > 0 && isNum(rawAsk) && rawAsk >= rawBid;
  return { mid, bid: spread ? rawBid : mid, ask: spread ? rawAsk : mid, spread };
}

function netReturnFactor(direction, entryBid, entryAsk, exitBid, exitAsk) {
  const fee = TRACK_RECORD_COST_RATE;
  return direction === "up"
    ? (exitBid * (1 - fee)) / (entryAsk * (1 + fee))
    : (entryBid * (1 - fee)) / (exitAsk * (1 + fee));
}

// Capture newly active calls and resolve due horizons with fresh public quotes.
// A call that stays active is recorded once. Returning to the same call within
// four hours is ignored, so a flapping bot does not fill the observations.
export function updateTrackRecord(previous, { agents = [], quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeTrackRecord(previous);
  const pending = base.pending.map((item) => ({ ...item, due: { ...item.due } }));
  const stats = structuredClone(base.stats);
  const inputStats = structuredClone(base.inputStats || {});
  const last = { ...base.last };
  const recent = {};
  for (const [key, at] of Object.entries(base.recent)) if (now - at <= 24 * 3600000) recent[key] = at;
  const newCalls = [];
  const resolved = [];
  let changed = false;

  const remaining = [];
  for (const item of pending) {
    const exit = quoteParts(quotes, item.symbol);
    let itemChanged = false;
    for (const horizon of TRACK_RECORD_HORIZONS) {
      const dueAt = item.due[horizon.key];
      if (!isNum(dueAt) || now < dueAt || exit === null) continue;
      const returnPct = (exit.mid / item.price - 1) * 100;
      const hit = item.direction === "up" ? returnPct > 0 : returnPct < 0;
      // Net results need a real bid/ask on both ends. An old or partial quote
      // stays gross-only instead of pretending the spread was zero.
      const netMeasured = item.spreadKnown === true && exit.spread === true;
      const entryBid = isNum(item.bid) && item.bid > 0 ? item.bid : item.price;
      const entryAsk = isNum(item.ask) && item.ask >= entryBid ? item.ask : item.price;
      const netReturnPct = netMeasured ? (netReturnFactor(item.direction, entryBid, entryAsk, exit.bid, exit.ask) - 1) * 100 : null;
      const netHit = netMeasured ? netReturnPct > 0 : null;
      const regime = REGIME_KEYS.has(item.regime) ? item.regime : "ONBEKEND";
      stats[item.agentId] ||= {};
      stats[item.agentId][horizon.key] ||= {};
      const bucket = stats[item.agentId][horizon.key][regime] ||= { n: 0, hits: 0, sumReturnPct: 0, netN: 0, netHits: 0, sumNetReturnPct: 0 };
      bucket.n += 1;
      if (hit) bucket.hits += 1;
      bucket.sumReturnPct = round(bucket.sumReturnPct + returnPct, 4);
      if (netMeasured) {
        bucket.netN = (Number(bucket.netN) || 0) + 1;
        if (netHit) bucket.netHits = (Number(bucket.netHits) || 0) + 1;
        bucket.sumNetReturnPct = round((Number(bucket.sumNetReturnPct) || 0) + netReturnPct, 4);
      }
      const state = cleanEvidenceState(item.evidenceState);
      inputStats[item.agentId] ||= {};
      inputStats[item.agentId][state] ||= {};
      const inputBucket = inputStats[item.agentId][state][horizon.key] ||= { n: 0, hits: 0, sumReturnPct: 0, netN: 0, netHits: 0, sumNetReturnPct: 0 };
      inputBucket.n += 1;
      if (hit) inputBucket.hits += 1;
      inputBucket.sumReturnPct = round(inputBucket.sumReturnPct + returnPct, 4);
      if (netMeasured) {
        inputBucket.netN = (Number(inputBucket.netN) || 0) + 1;
        if (netHit) inputBucket.netHits = (Number(inputBucket.netHits) || 0) + 1;
        inputBucket.sumNetReturnPct = round((Number(inputBucket.sumNetReturnPct) || 0) + netReturnPct, 4);
      }
      delete item.due[horizon.key];
      itemChanged = true;
      resolved.push({ agentId: item.agentId, kind: item.kind, symbol: item.symbol, horizon: horizon.key,
        regime, returnPct: round(returnPct, 4), hit, netReturnPct: netMeasured ? round(netReturnPct, 4) : null,
        netHit, packetId: item.packetId || null, evidenceState: state });
    }
    if (Object.keys(item.due).length === 0) { if (itemChanged) changed = true; continue; }
    if (now - item.at > TRACK_RECORD_EXPIRE_MS && exit === null) { changed = true; continue; }
    remaining.push(item);
  }

  const agentById = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent.id, agent]));
  const chiefVerdict = agentById.get("chief")?.verdict;
  const regime = REGIME_KEYS.has(chiefVerdict) ? chiefVerdict : "ONBEKEND";
  for (const def of CALL_DEFS) {
    const agent = agentById.get(def.agentId);
    if (!agent) continue;
    const call = def.call(agent);
    const symbol = String(agent.symbol || "").toUpperCase();
    const signature = call ? `${call.kind}|${symbol}` : "";
    if ((last[def.agentId] || "") === signature) continue;
    if (!call) { last[def.agentId] = ""; changed = true; continue; }
    const entry = SYMBOL.test(symbol) ? quoteParts(quotes, symbol) : null;
    if (entry === null) continue;
    if (remaining.length >= TRACK_RECORD_MAX_PENDING) continue;
    last[def.agentId] = signature;
    changed = true;
    const recentKey = `${def.agentId}|${signature}`;
    if (isNum(recent[recentKey]) && now - recent[recentKey] < TRACK_RECORD_REPEAT_MS) continue;
    recent[recentKey] = now;
    const due = Object.fromEntries(TRACK_RECORD_HORIZONS.map((horizon) => [horizon.key, now + horizon.ms]));
    const packet = agent.evidencePacket || null;
    const evidenceState = cleanEvidenceState(packet?.evidenceState || packet?.status);
    const item = { agentId: def.agentId, kind: call.kind, symbol, direction: call.direction,
      price: round(entry.mid, 8), bid: round(entry.bid, 8), ask: round(entry.ask, 8), spreadKnown: entry.spread, at: now, regime, due,
      packetId: packet?.packetId || null, evidenceState };
    remaining.push(item);
    newCalls.push(item);
  }

  const keptRecent = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 100);
  const trackRecord = {
    version: 1, feeRate: EXECUTION_COST_RATE, updatedAt: changed ? now : base.updatedAt,
    pending: remaining.slice(-TRACK_RECORD_MAX_PENDING), stats, inputStats, last, recent: Object.fromEntries(keptRecent)
  };
  return { trackRecord, changed, newCalls, resolved };
}

export function wilsonHitRateBand(hits, n, z = TRACK_RECORD_CONFIDENCE_Z) {
  if (!isNum(n) || n <= 0) return null;
  const p = Math.min(1, Math.max(0, (Number(hits) || 0) / n));
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denominator;
  return [round(Math.max(0, center - margin) * 100, 1), round(Math.min(100, center + margin) * 100, 1)];
}

// The interpretation uses the observed sample size and hits: the 95% band must
// lie entirely above or below 50% before the record gets a direction label.
export function calibrateHitRate({ hits = 0, n = 0 } = {}) {
  if (!isNum(n) || n <= 0) return null;
  const hitRate = round((hits / n) * 100, 1);
  const [lower, upper] = wilsonHitRateBand(hits, n);
  const label = n < TRACK_RECORD_MIN_SAMPLE ? "te-weinig" : lower > 50 ? "boven-kans" : upper < 50 ? "onder-kans" : "onbeslist";
  return { label, lower, upper, edgePp: round(hitRate - 50, 1), n };
}

function summarizeCell(bucket) {
  if (!bucket?.n) return null;
  const hitRate = round((bucket.hits / bucket.n) * 100, 1);
  const netN = Math.min(bucket.n, Number(bucket.netN) || 0);
  const netHits = Math.min(netN, Number(bucket.netHits) || 0);
  const net = netN > 0 ? {
    n: netN, hits: netHits, hitRate: round((netHits / netN) * 100, 1),
    avgReturnPct: round(bucket.sumNetReturnPct / netN, 2),
    calibration: calibrateHitRate({ hits: netHits, n: netN })
  } : null;
  return {
    n: bucket.n, hits: bucket.hits, hitRate,
    avgReturnPct: round(bucket.sumReturnPct / bucket.n, 2),
    calibration: calibrateHitRate({ hits: bucket.hits, n: bucket.n }), net
  };
}

export function summarizeTrackRecord(record) {
  const base = normalizeTrackRecord(record);
  const bots = TRACKED_BOTS.map((def) => {
    const horizons = {};
    for (const horizon of TRACK_RECORD_HORIZONS) {
      const regimes = {};
      const all = { n: 0, hits: 0, sumReturnPct: 0, netN: 0, netHits: 0, sumNetReturnPct: 0 };
      for (const regime of TRACK_RECORD_REGIMES) {
        const bucket = base.stats?.[def.agentId]?.[horizon.key]?.[regime.key];
        if (!bucket?.n) continue;
        regimes[regime.key] = summarizeCell(bucket);
        all.n += bucket.n; all.hits += bucket.hits; all.sumReturnPct += bucket.sumReturnPct;
        all.netN += bucket.netN || 0; all.netHits += bucket.netHits || 0; all.sumNetReturnPct += bucket.sumNetReturnPct || 0;
      }
      horizons[horizon.key] = { all: summarizeCell(all), regimes };
    }
    const byEvidence = [];
    for (const state of EVIDENCE_STATES) {
      const input = base.inputStats?.[def.agentId]?.[state];
      if (!input) continue;
      const horizons = {};
      for (const horizon of TRACK_RECORD_HORIZONS) {
        const bucket = input[horizon.key];
        if (bucket?.n) horizons[horizon.key] = summarizeCell(bucket);
      }
      if (Object.keys(horizons).length) byEvidence.push({ state, horizons });
    }
    return { ...def, horizons, byEvidence };
  });
  return {
    updatedAt: base.updatedAt, pending: base.pending.length, minimumSample: TRACK_RECORD_MIN_SAMPLE,
    calibration: { method: "wilson95", z: TRACK_RECORD_CONFIDENCE_Z, minSample: TRACK_RECORD_MIN_SAMPLE },
    costs: { feeRate: TRACK_RECORD_COST_RATE, feePerSidePct: round(TRACK_RECORD_COST_RATE * 100, 2), usesObservedSpread: true },
    inputTracking: { horizon: "4h", note: "Uitkomst per bewijsstatus die de bot bij zijn oordeel zag; alleen richtingbots met een vastgelegde oproep." },
    horizons: TRACK_RECORD_HORIZONS.map(({ key, label, ms }) => ({ key, label, ms })),
    regimes: TRACK_RECORD_REGIMES.map(({ key, label }) => ({ key, label })), bots
  };
}
