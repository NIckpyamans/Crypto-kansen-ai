// Counts which deterministic check most often keeps the paperbot out of a new
// trade. Pure observation only: this module cannot publish, close or place an
// order and never changes an entry decision.
import { MIN_NET_PROFIT_EUR } from "./config.js";
import { quoteEconomics } from "./analyzer.js";

export const ENTRY_BLOCKER_VERSION = 1;
export const ENTRY_BLOCKER_LABELS = Object.freeze({
  "paper-paused": "paperproef gepauzeerd",
  "scheduler-not-ready": "minuutplanner niet klaar",
  "market-data-incomplete": "marktdata onvolledig",
  "market-regime-unknown": "marktregime onbekend",
  "market-risk-off": "risk-off markt",
  "no-candidates": "geen kandidaat in scanvenster",
  "universe-filter": "muntfilter (liquiditeit of spread)",
  "vertical-spike": "verticale prijspiek",
  "momentum-mismatch": "momentum niet aligned",
  "candles-missing": "koerskaarsen ontbreken",
  "quote-not-fresh": "geen verse koers",
  "wide-spread": "spread te breed",
  "hour-conflict": "1u-trend botst",
  "trend-unconfirmed": "trend niet bevestigd",
  "structure-unconfirmed": "geen bevestigde uitbraak of retest",
  "volume-unconfirmed": "volume onvoldoende",
  "failed-retest": "terugtest mislukt",
  "false-breakout": "schijnuitbraak",
  "no-confirmed-break": "geen bevestigde uitbraak",
  "low-breakout-volume": "te weinig volume bij uitbraak",
  "too-far-from-level": "koers te ver van niveau",
  "level-not-held": "niveau houdt niet",
  "plan-invalid": "risico- en rendementsplan ongeldig",
  "kraken-divergent": "Kraken wijkt af",
  "net-profit-too-low": "netto winst te laag",
  "risk-limit": "risicogrens of ongeldige munt",
  "unconfirmed": "setup niet bevestigd"
});
const CODE = /^[a-z0-9-]{1,48}$/;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const labelFor = (code) => ENTRY_BLOCKER_LABELS[code] || code.replace(/-/g, " ");

export function normalizeEntryBlockerStats(value) {
  const source = value && typeof value === "object" ? value : {};
  const counts = {};
  for (const [code, count] of Object.entries(source.counts && typeof source.counts === "object" ? source.counts : {})) {
    if (!CODE.test(code)) continue;
    const n = Math.floor(Number(count));
    if (Number.isFinite(n) && n > 0) counts[code] = n;
  }
  return {
    version: ENTRY_BLOCKER_VERSION,
    since: isNum(source.since) ? source.since : null,
    updatedAt: isNum(source.updatedAt) ? source.updatedAt : null,
    scans: Math.max(0, Math.floor(Number(source.scans) || 0)),
    published: Math.max(0, Math.floor(Number(source.published) || 0)),
    counts
  };
}

// Returns the first control that prevents this candidate from becoming a new
// paper entry. Null means the candidate passed every candidate-level control.
export function classifyCandidateBlocker(candidate, market, cash = 0) {
  if (!candidate) return "no-candidates";
  const reason = candidate.entryRule?.action === "allow" ? null : candidate.entryRule?.reason;
  if (["quote-not-fresh", "wide-spread"].includes(reason)) return reason;
  if (candidate.eligible === false) return "universe-filter";
  if (market?.regime === "risk-off") return "market-risk-off";
  if (market?.regime === "unknown") return "market-regime-unknown";
  if (candidate.verticalMove) return "vertical-spike";
  if (candidate.momentumAligned === false) return "momentum-mismatch";
  const technical = candidate.technical;
  if (technical?.available === false) return "candles-missing";
  if (technical?.aligned === false) return "trend-unconfirmed";
  if (reason) return entryReason(reason);
  if (candidate.baselineConfirmed === false && technical?.structure === false) return "structure-unconfirmed";
  if (candidate.baselineConfirmed === false && technical?.volumeConfirmed === false) return "volume-unconfirmed";
  if (candidate.plan?.valid === false) return "plan-invalid";
  if (candidate.externalCheck?.status === "divergent") return "kraken-divergent";
  if (candidate.confirmed === false) return "unconfirmed";
  const net = quoteEconomics(candidate.quote, Number(cash) || 0)?.net;
  if (isNum(net) && net < MIN_NET_PROFIT_EUR) return "net-profit-too-low";
  return null;
}

function entryReason(reason) {
  return CODE.test(String(reason || "")) ? String(reason) : "unconfirmed";
}

// Adds one scan to the archive. A scan-level gate counts once; otherwise each
// candidate that fails contributes its first blocking control. A successful
// publication counts as published and adds no blocker.
export function recordEntryBlockers(previous, market = {}, state = {}, { now = Date.now(), published = false, publishFailed = false } = {}) {
  const base = normalizeEntryBlockerStats(previous);
  if (!base.since) base.since = now;
  base.scans += 1;
  if (published) {
    base.published += 1;
    base.updatedAt = now;
    return base;
  }
  const counts = { ...base.counts };
  const add = (code) => {
    if (code && CODE.test(code)) counts[code] = (counts[code] || 0) + 1;
  };
  if (state.paused) add("paper-paused");
  else if (state.awaitingScheduler || state.cadence?.ready === false) add("scheduler-not-ready");
  else if ((market.health?.entryReady ?? market.health?.ok) === false) add("market-data-incomplete");
  else if (state.position || state.pending) {
    // An open position or pending entry already uses the single slot; this is
    // not a missed new entry.
  } else if (market.regime === "unknown") add("market-regime-unknown");
  else if (publishFailed) add("risk-limit");
  else {
    const candidates = Array.isArray(market.candidates) ? market.candidates : [];
    if (!candidates.length) add("no-candidates");
    else {
      for (const candidate of candidates) {
        const blocker = classifyCandidateBlocker(candidate, market, state.cash);
        if (blocker) add(blocker);
      }
    }
  }
  base.counts = counts;
  base.updatedAt = now;
  return base;
}

export function summarizeEntryBlockers(value, limit = 8) {
  const base = normalizeEntryBlockerStats(value);
  const total = Object.values(base.counts).reduce((sum, count) => sum + count, 0);
  const items = Object.entries(base.counts)
    .map(([code, count]) => ({ code, label: labelFor(code), count, sharePct: total ? Math.round((count / total) * 1000) / 10 : 0 }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, limit);
  return { ...base, total, items };
}
