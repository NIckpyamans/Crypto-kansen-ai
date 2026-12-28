// Gedeelde muntdossiers van SNIPER. Elke door de bots gevolgde munt wordt op
// alle beschikbare kaarsen (5m, 15m, 1u, 4u en 1d) bekeken. Het dossier zegt
// wat de kaarsen doen en wat er nog nodig is om te traden. Daarna gaat de
// korte briefing naar de andere bots. Alleen observatie: geen order en geen
// wijziging aan het officiële papierregister of de paperbotregels.
import { MAX_SPREAD_PCT, PAPER_BUDGET_EUR } from "./config.js";
import { calculatePlan } from "./analyzer.js";
import { assessPaperEntry, entryTechnicalState } from "./paper-entry-rules.js";
import { PATTERNS, SETUPS } from "./setup-study.js";
import { evidenceCardForItem, PATTERN_VERSION, MIN_PATTERN_SAMPLES, MIN_COVERAGE_PCT,
  latestReviewDecision } from "./pattern-evidence.js";

export const COIN_DOSSIER_VERSION = 1;
export const COIN_DOSSIER_MAX = 48;
export const COIN_DOSSIER_STALE_MS = 15 * 60 * 1000;
export const COIN_DOSSIER_LIMITS = Object.freeze({ maxItems: COIN_DOSSIER_MAX, maxNeeded: 8, maxText: 600 });
export const COIN_DOSSIER_MAX_BYTES = 240000;
export const COIN_DOSSIER_WARN_BYTES = 192000;
export const COIN_DOSSIER_AGE_WARN_MS = 30 * 60 * 1000;
export const COIN_DOSSIER_HORIZONS = Object.freeze([
  { key: "1u", ms: 3600000 }, { key: "4u", ms: 4 * 3600000 }, { key: "24u", ms: 24 * 3600000 },
  { key: "72u", ms: 72 * 3600000 }
]);
export const DOSSIER_IMPORTANT_CONDITIONS = Object.freeze([
  "quote", "spread", "candles", "5m-trend", "15m-trend", "1u-boven-ema20", "1u-ema20-boven-ema50",
  "4u-boven-ema20", "1d-boven-ema20", "structuur", "volume", "instapregel", "plan", "papierbot"
]);

const SYMBOL = /^[A-Z0-9]{2,15}$/;
const FRAMES = Object.freeze([
  { key: "5m", source: "fiveMinute" },
  { key: "15m", source: "fifteenMinute" },
  { key: "1u", source: "oneHour" },
  { key: "4u", source: "fourHour" },
  { key: "1d", source: "oneDay" }
]);
const VERDICTS = Object.freeze(["klaar", "wacht-op-papiercontrole", "technisch-klaar", "wacht", "geblokkeerd", "geen-data"]);
const VERDICT_LABELS = Object.freeze({
  klaar: "klaar", "wacht-op-papiercontrole": "wacht op papierbot",
  "technisch-klaar": "technisch klaar", wacht: "wacht", geblokkeerd: "geblokkeerd", "geen-data": "geen data"
});
const VERDICT_RANK = Object.freeze({ klaar: 0, "wacht-op-papiercontrole": 1, "technisch-klaar": 2, wacht: 3, geblokkeerd: 4, "geen-data": 5 });
const BOT_NAMES = Object.freeze({ chief: "CHIEF", scout: "SCOUT", rug: "RUG", whale: "WHALE", sniper: "SNIPER",
  risk: "RISK", exit: "EXIT", shill: "SHILL", signal: "SIGNAL", journal: "JOURNAL" });
const SETUP_LABELS = Object.freeze({ trendFollowing: "trendvolgend", breakout: "uitbraak", pullback: "terugtest",
  meanReversion: "mean-reversion", momentum: "momentum" });
const PATTERN_LABELS = Object.freeze({ hammer: "hamer", bullishEngulfing: "bullish engulfing",
  bearishEngulfing: "bearish engulfing", threeInsideUp: "three inside up" });
const REASON_NEEDED = Object.freeze({
  "vertical-spike": "geen sprong van 8% of meer in 24 uur",
  "quote-not-fresh": "verse koers",
  "wide-spread": "spread onder 0,3%",
  "candles-missing": "25 sluitende 5m-kaarsen",
  "hour-conflict": "1u-koers en EMA20 boven EMA50",
  "trend-unconfirmed": null,
  "no-confirmed-break": "sluitende 5m-kaars boven het uitbraakniveau",
  "low-breakout-volume": "volume minstens 1,5× gemiddelde",
  "too-far-from-level": "koers binnen 1,2% van het uitbraakniveau",
  "level-not-held": "koers houdt het uitbraakniveau",
  "failed-retest": "geen mislukte terugtest",
  "successful-retest": null,
  "volume-breakout": null
});

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const optNum = (value) => value === null || value === undefined || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const pos = (value) => { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : null; };
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const activeKeys = (raw, allowed) => [...new Set((Array.isArray(raw) ? raw : []).filter((key) => allowed.includes(key)))];
const PATTERN_FRAMES = Object.freeze(["5m", "15m", "1u", "4u"]);
const patternStateFor = (raw) => {
  if (!raw || typeof raw !== "object") return { setups: [], patterns: [], patternsByFrame: {}, confluence: [],
    fallback: null, bearish: false, emaBreak: false, primaryFrame: null };
  const setups = activeKeys(raw.setups, SETUPS), patterns = activeKeys(raw.patterns, PATTERNS);
  const patternsByFrame = {};
  const frameSource = raw.patternsByFrame && typeof raw.patternsByFrame === "object" ? raw.patternsByFrame
    : raw.frames && typeof raw.frames === "object" ? raw.frames : {};
  for (const key of PATTERN_FRAMES) {
    const frame = frameSource[key];
    if (!frame || typeof frame !== "object") continue;
    patternsByFrame[key] = { setups: activeKeys(frame.setups, SETUPS), patterns: activeKeys(frame.patterns, PATTERNS) };
  }
  const confluence = (Array.isArray(raw.confluence) ? raw.confluence : []).map((row) => {
    if (!row || ![SETUPS, PATTERNS].some((list) => list.includes(row.key))) return null;
    const frames = activeKeys(row.frames, PATTERN_FRAMES);
    return frames.length >= 2 ? { kind: PATTERNS.includes(row.key) ? "pattern" : "setup", key: row.key, frames } : null;
  }).filter(Boolean).slice(0, 8);
  const fallback = raw.fallback?.used === true
    ? { used: true, frame: PATTERN_FRAMES.includes(raw.fallback.frame) ? raw.fallback.frame : "15m" } : null;
  return { setups, patterns, patternsByFrame, confluence, fallback,
    bearish: raw.bearish === true || patterns.includes("bearishEngulfing"),
    emaBreak: raw.emaBreak === true,
    primaryFrame: PATTERN_FRAMES.includes(raw.primaryFrame) ? raw.primaryFrame : null };
};
const cleanSymbol = (value) => {
  const symbol = String(value ?? "").trim().toUpperCase().replace(/-EUR$/, "");
  return SYMBOL.test(symbol) ? symbol : null;
};
const numText = (value, digits = 1) => isNum(value)
  ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  : "—";

function quoteObject(raw) {
  if (!raw || typeof raw !== "object") return null;
  const bid = pos(raw.bid);
  const ask = pos(raw.ask);
  const atRaw = Number(raw.at ?? raw.timestamp);
  const at = Number.isFinite(atRaw) && atRaw > 0 ? atRaw : null;
  if (bid === null && ask === null && at === null) return null;
  const volume = Number(raw.volumeQuote);
  const change = Number(raw.change24h);
  return { bid, ask, at, volumeQuote: Number.isFinite(volume) && volume >= 0 ? volume : null,
    change24h: Number.isFinite(change) ? change : null };
}

function quoteFor(quotes, symbol) {
  if (!quotes) return null;
  const raw = quotes instanceof Map ? quotes.get(symbol) : quotes[symbol];
  return quoteObject(raw);
}

function frameFrom(raw) {
  if (!raw || raw.available !== true) {
    return { available: false, trend: "geen data", label: "geen kaarsen", reason: raw?.reason || null };
  }
  const close = pos(raw.close), ema20 = pos(raw.ema20), ema50 = pos(raw.ema50);
  const rsi = round(Number.isFinite(Number(raw.rsi)) ? Number(raw.rsi) : null, 1);
  const volumeRatio = round(Number.isFinite(Number(raw.volumeRatio)) ? Number(raw.volumeRatio) : null, 2);
  const breakout = raw.breakout === true;
  const retest = raw.retest === true;
  let trend = "gemengd";
  if (close !== null && ema20 !== null && ema50 !== null) {
    if (close > ema20 && ema20 > ema50) trend = raw.bullish === true ? "opwaarts" : "boven EMA20/50";
    else if (close > ema20) trend = "boven EMA20";
    else if (close < ema20 && ema20 < ema50) trend = "omlaag";
    else trend = "onder EMA20";
  }
  const parts = [trend];
  if (isNum(rsi)) parts.push(`RSI ${numText(rsi, 1)}`);
  if (isNum(volumeRatio)) parts.push(`volume ${numText(volumeRatio, 1)}×`);
  if (breakout) parts.push("uitbraak");
  else if (retest) parts.push("terugtest");
  return {
    available: true, trend, close: round(close, 8), ema20: round(ema20, 8), ema50: round(ema50, 8),
    rsi, volumeRatio, support: round(pos(raw.support), 8), resistance: round(pos(raw.resistance), 8),
    aboveEma20: close !== null && ema20 !== null ? close > ema20 : null,
    aboveEma50: close !== null && ema50 !== null ? close > ema50 : null,
    bullish: raw.bullish === true, breakout, retest, label: parts.join(" · ")
  };
}

function normalizeFrame(raw) {
  if (!raw || typeof raw !== "object") return frameFrom(null);
  if (raw.available !== true) return { available: false, trend: "geen data", label: "geen kaarsen", reason: raw.reason || null };
  const clean = frameFrom(raw);
  if (typeof raw.label === "string" && raw.label) clean.label = raw.label.slice(0, 180);
  return clean;
}

function frameNeeds(key, frame) {
  const needed = [];
  if (!frame.available) return needed;
  if ((key === "5m" || key === "15m") && !frame.bullish) {
    needed.push(`${key}-trend: koers boven EMA20/50 en RSI 50–72`);
  }
  if (key === "1u") {
    if (frame.close !== null && frame.ema20 !== null && !(frame.close > frame.ema20)) needed.push("1u boven EMA20");
    if (frame.ema20 !== null && frame.ema50 !== null && !(frame.ema20 > frame.ema50)) needed.push("1u EMA20 boven EMA50");
  }
  if (key === "4u" && frame.close !== null && frame.ema20 !== null && !(frame.close > frame.ema20)) needed.push("4u boven EMA20");
  if (key === "1d" && frame.close !== null && frame.ema20 !== null && !(frame.close > frame.ema20)) needed.push("1d boven EMA20");
  return needed;
}

function compactRule(rule) {
  if (!rule || typeof rule !== "object") return null;
  return {
    action: String(rule.action || "wait"), reason: String(rule.reason || "unknown"),
    ...(isNum(rule.level) ? { level: round(rule.level, 8) } : {}),
    ...(isNum(rule.relativeVolume) ? { relativeVolume: round(rule.relativeVolume, 2) } : {}),
    ...(isNum(rule.closedAt) ? { closedAt: rule.closedAt } : {})
  };
}

function compactPlan(plan, source) {
  if (!plan || typeof plan !== "object") return null;
  return {
    entry: round(plan.entryPrice ?? plan.entry, 8), stop: round(plan.stopPrice ?? plan.stop, 8),
    target: round(plan.targetPrice ?? plan.target, 8), allocation: round(plan.allocation, 2),
    valid: plan.valid === true, source
  };
}

function entryRuleFor({ data, technical, quote, verticalMove, now, candidate }) {
  if (candidate?.entryRule && typeof candidate.entryRule === "object") return compactRule(candidate.entryRule);
  if (!technical?.available || !quote || !(quote.bid > 0) || !(quote.ask >= quote.bid)) return null;
  const candles = Array.isArray(data?.candles) ? data.candles : [];
  return compactRule(assessPaperEntry({
    candles, technical, quote: { bid: quote.bid, ask: quote.ask, at: quote.at },
    verticalMove: Boolean(verticalMove), now
  }));
}

function neededFor({ frames, checks, technical, quote, entryRule, plan, candidate, spreadPct, now }) {
  const needed = [];
  const add = (text) => {
    const value = String(text || "").trim();
    if (value && !needed.includes(value)) needed.push(value);
  };
  if (!quote || !(quote.bid > 0) || !(quote.ask >= quote.bid)) add("verse bied- en laatprijs");
  else {
    const age = quote.at ? now - quote.at : null;
    if (age !== null && age > 2 * 60 * 1000) add("verse koers (binnen 2 min)");
    if (isNum(spreadPct) && spreadPct > MAX_SPREAD_PCT) add("spread onder 0,3%");
  }
  const missingFrames = FRAMES.filter(({ key }) => !frames[key].available).map(({ key }) => key);
  if (missingFrames.length) add(`kaarsen compleet (${missingFrames.join(", ")} ontbreekt)`);
  for (const { key } of FRAMES) for (const text of frameNeeds(key, frames[key])) add(text);
  if (technical?.available) {
    if (!checks.structure) add("uitbraak of terugtest op 5m én 15m");
    if (!checks.volumeConfirmed) add("volume minstens 1,5× gemiddelde");
  }
  if (entryRule && entryRule.action !== "allow" && REASON_NEEDED[entryRule.reason]) add(REASON_NEEDED[entryRule.reason]);
  if (plan && plan.valid === false) add("geldig plan met minstens 1:2 risico-rendement");
  if (candidate && candidate.confirmed !== true && !needed.length) add("papierbot-bevestiging (marktregime, externe controle en plan)");
  return needed.slice(0, COIN_DOSSIER_LIMITS.maxNeeded);
}

function conditionsFor({ frames, checks, entryRule, plan, candidate, spreadPct, now, quote }) {
  const rows = [];
  const add = (key, label, met, current, target, distance) => rows.push({
    key, label, met: Boolean(met), important: DOSSIER_IMPORTANT_CONDITIONS.includes(key),
    current: String(current ?? "onbekend").slice(0, 80), target: String(target ?? "—").slice(0, 80),
    distance: String(met ? "gehaald" : (distance ?? "open")).slice(0, 100)
  });
  const age = quote?.at ? Math.max(0, now - quote.at) : null;
  const quoteOk = Boolean(quote && quote.bid > 0 && quote.ask >= quote.bid);
  const fresh = quoteOk && (age === null || age <= 2 * 60 * 1000);
  add("quote", "verse koers", fresh, age === null ? (quoteOk ? "koers aanwezig" : "geen koers") : `${numText(age / 60000, 1)} min oud`,
    "≤ 2 min", age === null ? "koers ontbreekt" : `+${numText(Math.max(0, age / 60000 - 2), 1)} min`);
  const spreadOk = isNum(spreadPct) && spreadPct <= MAX_SPREAD_PCT;
  add("spread", "spread", spreadOk, isNum(spreadPct) ? `${numText(spreadPct, 2)}%` : "onbekend",
    `≤ ${numText(MAX_SPREAD_PCT, 2)}%`, isNum(spreadPct) ? `+${numText(Math.max(0, spreadPct - MAX_SPREAD_PCT), 2)} pp` : "ontbreekt");
  const missingFrames = FRAMES.filter(({ key }) => !frames[key].available).map(({ key }) => key);
  add("candles", "kaarsen compleet", missingFrames.length === 0, `${FRAMES.length - missingFrames.length}/${FRAMES.length} frames`,
    `${FRAMES.length}/${FRAMES.length} frames`, `${missingFrames.length} ontbreekt (${missingFrames.join(", ")})`);
  for (const key of ["5m", "15m"]) {
    const frame = frames[key];
    if (!frame.available) { add(`${key}-trend`, `${key}-trend`, false, "geen kaarsen", "boven EMA20/50 · RSI 50–72", "geen data"); continue; }
    const bits = [];
    if (isNum(frame.rsi)) {
      if (frame.rsi < 50) bits.push(`RSI +${numText(50 - frame.rsi, 1)}`);
      else if (frame.rsi > 72) bits.push(`RSI −${numText(frame.rsi - 72, 1)}`);
    }
    if (isNum(frame.close) && isNum(frame.ema20) && frame.close <= frame.ema20) bits.push(`+${numText((frame.ema20 / frame.close - 1) * 100, 2)}% naar EMA20`);
    if (isNum(frame.close) && isNum(frame.ema50) && frame.close <= frame.ema50) bits.push(`+${numText((frame.ema50 / frame.close - 1) * 100, 2)}% naar EMA50`);
    add(`${key}-trend`, `${key}-trend`, frame.bullish === true,
      isNum(frame.rsi) ? `RSI ${numText(frame.rsi, 1)} · ${frame.trend}` : frame.trend,
      "boven EMA20/50 · RSI 50–72", bits.join(" · ") || "open");
  }
  const above = (key, id, label) => {
    const frame = frames[key];
    if (!frame.available) { add(id, label, false, "geen kaarsen", "koers boven EMA20", "geen data"); return; }
    const met = isNum(frame.close) && isNum(frame.ema20) && frame.close > frame.ema20;
    const current = isNum(frame.close) && isNum(frame.ema20) ? `${numText((frame.close / frame.ema20 - 1) * 100, 2)}% t.o.v. EMA20` : frame.trend;
    const distance = isNum(frame.close) && isNum(frame.ema20) && frame.close <= frame.ema20
      ? `+${numText((frame.ema20 / frame.close - 1) * 100, 2)}% tot EMA20` : "open";
    add(id, label, met, current, "koers boven EMA20", distance);
  };
  above("1u", "1u-boven-ema20", "1u boven EMA20");
  const hour = frames["1u"];
  const hourMet = hour.available && isNum(hour.ema20) && isNum(hour.ema50) && hour.ema20 > hour.ema50;
  add("1u-ema20-boven-ema50", "1u EMA20 boven EMA50", hourMet,
    hour.available && isNum(hour.ema20) && isNum(hour.ema50) ? `${numText((hour.ema20 / hour.ema50 - 1) * 100, 2)}% t.o.v. EMA50` : "geen kaarsen",
    "EMA20 boven EMA50", hour.available && isNum(hour.ema20) && isNum(hour.ema50) && hour.ema20 <= hour.ema50
      ? `+${numText((hour.ema50 / hour.ema20 - 1) * 100, 2)}% tot EMA50` : (hour.available ? "open" : "geen data"));
  above("4u", "4u-boven-ema20", "4u boven EMA20");
  above("1d", "1d-boven-ema20", "1d boven EMA20");
  add("structuur", "uitbraak of terugtest", checks.structure, checks.structure ? "aanwezig" : "geen uitbraak of terugtest",
    "uitbraak/terugtest op 5m én 15m", "ontbreekt");
  const ratio = isNum(frames["5m"].volumeRatio) ? frames["5m"].volumeRatio : frames["15m"].volumeRatio;
  add("volume", "volume", checks.volumeConfirmed, isNum(ratio) ? `${numText(ratio, 2)}× gemiddelde` : "onbekend",
    "≥ 1,50×", isNum(ratio) ? `+${numText(Math.max(0, 1.5 - ratio), 2)}×` : "ontbreekt");
  add("instapregel", "instapregel", entryRule?.action === "allow", entryRule?.action || "onbekend", "allow",
    entryRule?.reason || "geen regel");
  add("plan", "geldig plan", plan?.valid === true, plan ? (plan.valid ? "geldig" : "ongeldig") : "geen plan",
    "geldig plan (min. 1:2)", "plan ongeldig of ontbreekt");
  add("papierbot", "papierbot-bevestiging", candidate?.confirmed === true,
    candidate ? (candidate.confirmed === true ? "bevestigd" : (candidate.status || "geen bevestiging")) : "geen kandidaat",
    "papierbot-bevestigd", candidate ? "wacht op papierbot" : "geen papierbot-kandidaat");
  return rows;
}

function verdictFor({ frames, technical, checks, entryRule, candidate }) {
  if (!technical?.available || !FRAMES.some(({ key }) => frames[key].available)) return "geen-data";
  if (candidate?.confirmed === true) return "klaar";
  if (entryRule?.action === "skip") return "geblokkeerd";
  if (entryRule?.action === "allow" && checks.aligned && checks.structure && checks.volumeConfirmed) {
    return candidate ? "wacht-op-papiercontrole" : "technisch-klaar";
  }
  return "wacht";
}

const cleanCondition = (row) => {
  if (!row || typeof row !== "object" || !row.key) return null;
  const met = row.met === true;
  return { key: String(row.key).slice(0, 32), label: String(row.label || row.key).slice(0, 60),
    met, important: row.important === true,
    current: String(row.current ?? "onbekend").slice(0, met ? 32 : 64),
    target: String(row.target ?? "—").slice(0, met ? 32 : 64),
    distance: String(met ? "gehaald" : (row.distance ?? "")).slice(0, met ? 8 : 90) };
};

function cleanOutcomes(raw) {
  const epochs = (Array.isArray(raw?.epochs) ? raw.epochs : []).map((row) => {
    if (!row || typeof row !== "object" || !isNum(Number(row.at))) return null;
    const outcomes = {};
    for (const { key } of COIN_DOSSIER_HORIZONS) if (isNum(Number(row.outcomes?.[key]))) outcomes[key] = round(Number(row.outcomes[key]), 2);
    return { at: Number(row.at), price: round(optNum(row.price), 8),
      verdict: VERDICTS.includes(row.verdict) ? row.verdict : "geen-data",
      pb: row.pb ? String(row.pb).slice(0, 48) : null, cs: row.cs ? String(row.cs).slice(0, 160) : null, outcomes };
  }).filter(Boolean).slice(-4);
  const summary = raw?.summary && typeof raw.summary === "object" ? raw.summary : {};
  return { epochs, summary: {
    n: Math.max(0, Math.floor(Number(summary.n) || 0)), measured: Math.max(0, Math.floor(Number(summary.measured) || 0)),
    up: Math.max(0, Math.floor(Number(summary.up) || 0)), down: Math.max(0, Math.floor(Number(summary.down) || 0)),
    avg1u: round(optNum(summary.avg1u), 2), avg4u: round(optNum(summary.avg4u), 2),
    avg24h: round(optNum(summary.avg24h), 2), avg72u: round(optNum(summary.avg72u), 2)
  } };
}

function cleanHistory(raw, fallbackAt) {
  const changes = (Array.isArray(raw?.changes) ? raw.changes : []).map((row) => {
    if (!row || !isNum(Number(row.at))) return null;
    return { at: Number(row.at), from: VERDICTS.includes(row.from) ? row.from : "geen-data", to: VERDICTS.includes(row.to) ? row.to : "geen-data" };
  }).filter(Boolean).slice(-6);
  const conditionChanges = (Array.isArray(raw?.conditionChanges) ? raw.conditionChanges : []).map((row) => {
    if (!row || !isNum(Number(row.at)) || !row.condition) return null;
    return { at: Number(row.at), condition: String(row.condition).slice(0, 40), met: row.met === true };
  }).filter(Boolean).slice(-6);
  const since = optNum(raw?.since);
  return { since: since !== null && since > 0 ? since : (isNum(fallbackAt) ? fallbackAt : null), changes, conditionChanges };
}

function cleanDataQuality(raw, frames, retried = false) {
  const missingFrames = FRAMES.filter(({ key }) => !frames[key].available).map(({ key }) => key);
  const reasons = FRAMES.filter(({ key }) => !frames[key].available && frames[key].reason).map(({ key }) => `${key}: ${frames[key].reason}`);
  const fallback = { status: missingFrames.length === 0 ? "compleet" : missingFrames.length === FRAMES.length ? "geen-data" : "datagat",
    framesAvailable: FRAMES.length - missingFrames.length, missingFrames, reasons, retried, recovered: [] };
  if (!raw || typeof raw !== "object") return { ...fallback, lastGoodAt: null };
  return { ...fallback, retried: raw.retried === true || retried,
    recovered: (Array.isArray(raw.recovered) ? raw.recovered : []).map((key) => String(key).slice(0, 8)).slice(0, 5),
    lastGoodAt: optNum(raw.lastGoodAt) > 0 ? optNum(raw.lastGoodAt) : null };
}

function cleanMarketContext(raw, fallback) {
  const source = raw && typeof raw === "object" ? raw : {};
  const btc = optNum(source.btcChange24h) ?? optNum(fallback.btcChange24h);
  const rel = optNum(source.relativeStrengthPct) ?? optNum(fallback.relativeStrengthPct);
  return { regime: String(source.regime || fallback.regime || "unknown").slice(0, 24),
    btcChange24h: round(btc, 2), relativeStrengthPct: round(rel, 2),
    spreadPct: round(optNum(source.spreadPct) ?? optNum(fallback.spreadPct), 3),
    volumeQuote: round(optNum(source.volumeQuote) ?? optNum(fallback.volumeQuote), 2),
    liquidity: ["hoog", "middel", "laag"].includes(source.liquidity) ? source.liquidity : (fallback.liquidity || null) };
}

function cleanEvidence(raw) {
  if (!raw || typeof raw !== "object") return null;
  const num = (value) => value === null || value === undefined || value === "" ? null
    : isNum(Number(value)) ? round(Number(value), 3) : null;
  return {
    tagId: raw.tagId ? String(raw.tagId).slice(0, 120) : null,
    label: String(raw.label || "").slice(0, 80),
    regime: String(raw.regime || "unknown").slice(0, 24),
    frame: raw.frame ? String(raw.frame).slice(0, 8) : null,
    fallback: raw.fallback === true,
    status: ["insufficient", "low-coverage", "promising", "negative", "below-baseline", "neutral",
      "limited", "unconfirmed", "regime-conflict"].includes(raw.status) ? raw.status : "insufficient",
    statusLabel: String(raw.statusLabel || "").slice(0, 40), tone: ["positive", "negative", "warning", "neutral"].includes(raw.tone) ? raw.tone : null,
    limitedReasons: (Array.isArray(raw.limitedReasons) ? raw.limitedReasons : []).map((row) => String(row).slice(0, 40)).slice(0, 4),
    decision: raw.decision && typeof raw.decision === "object" ? {
      action: String(raw.decision.action || "").slice(0, 16), actionLabel: String(raw.decision.actionLabel || "").slice(0, 40),
      note: raw.decision.note ? String(raw.decision.note).slice(0, 80) : null, at: isNum(Number(raw.decision.at)) ? Number(raw.decision.at) : null
    } : null,
    samplesPerDay: num(raw.samplesPerDay), daysToMinimum: num(raw.daysToMinimum),
    alternatives: (Array.isArray(raw.alternatives) ? raw.alternatives : []).map((row) => ({
      tagId: row?.tagId ? String(row.tagId).slice(0, 120) : null, label: String(row?.label || "").slice(0, 80),
      status: String(row?.status || "").slice(0, 24), statusLabel: String(row?.statusLabel || "").slice(0, 40),
      samples: Math.max(0, Math.floor(Number(row?.samples) || 0)), net4hPct: num(row?.net4hPct), edgePct: num(row?.edgePct)
    })).slice(0, 5),
    costSensitivity: raw.costSensitivity && typeof raw.costSensitivity === "object" ? {
      breakEvenCostPct: num(raw.costSensitivity.breakEvenCostPct), grossAveragePct: num(raw.costSensitivity.grossAveragePct),
      scenarios: (Array.isArray(raw.costSensitivity.scenarios) ? raw.costSensitivity.scenarios : []).slice(0, 4).map((row) => ({
        costPct: num(row?.costPct), averageNetPct: num(row?.averageNetPct), lowPct: num(row?.lowPct), highPct: num(row?.highPct),
        positiveLow: row?.positiveLow === true
      })) } : null,
    clusterCount: num(raw.clusterCount), effectiveSamples: num(raw.effectiveSamples),
    lateCount: Math.max(0, Math.floor(Number(raw.lateCount) || 0)), lateCoveragePct: num(raw.lateCoveragePct),
    baselineBasis: raw.baselineBasis ? String(raw.baselineBasis).slice(0, 40) : null,
    samples: Math.max(0, Math.floor(Number(raw.samples) || 0)), due: Math.max(0, Math.floor(Number(raw.due) || 0)),
    minimumSamples: Math.max(1, Math.floor(Number(raw.minimumSamples) || 30)),
    coveragePct: num(raw.coveragePct), net4hPct: num(raw.net4hPct), edgePct: num(raw.edgePct),
    lowPct: num(raw.lowPct), highPct: num(raw.highPct), mfePct: num(raw.mfePct), maePct: num(raw.maePct),
    targetFirstPct: num(raw.targetFirstPct),
    contrary: (Array.isArray(raw.contrary) ? raw.contrary : []).map((row) => String(row).slice(0, 40)).slice(0, 4),
    text: String(raw.text || "").slice(0, 220), shortText: String(raw.shortText || "").slice(0, 140)
  };
}

function cleanItem(raw, symbol) {
  if (!raw || typeof raw !== "object") return null;
  const frames = Object.fromEntries(FRAMES.map(({ key }) => [key,
    raw.frames && typeof raw.frames === "object" ? normalizeFrame(raw.frames[key]) : normalizeFrame(null)]));
  const hasFrames = FRAMES.some(({ key }) => frames[key].available);
  const verdict = hasFrames && VERDICTS.includes(raw.verdict) ? raw.verdict : "geen-data";
  const checks = raw.checks && typeof raw.checks === "object" ? {
    available: raw.checks.available === true, aligned: raw.checks.aligned === true,
    structure: raw.checks.structure === true, volumeConfirmed: raw.checks.volumeConfirmed === true
  } : { available: false, aligned: false, structure: false, volumeConfirmed: false };
  const dataQuality = cleanDataQuality(raw.dataQuality, frames, raw.dataQuality?.retried === true);
  const lastGood = raw.lastGood && typeof raw.lastGood === "object" && isNum(Number(raw.lastGood.at))
    ? { at: Number(raw.lastGood.at), price: round(Number(raw.lastGood.price), 8) } : null;
  if (lastGood && !dataQuality.lastGoodAt) dataQuality.lastGoodAt = lastGood.at;
  if (raw.dataQuality && optNum(raw.dataQuality.lastGoodAt) <= 0) dataQuality.lastGoodAt = lastGood?.at ?? null;
  const fallbackContext = { regime: raw.marketContext?.regime || "unknown", btcChange24h: raw.marketContext?.btcChange24h,
    relativeStrengthPct: raw.marketContext?.relativeStrengthPct, spreadPct: raw.spreadPct, volumeQuote: raw.volumeQuote,
    liquidity: raw.marketContext?.liquidity || null };
  const patternState = patternStateFor(raw);
  return {
    symbol, at: isNum(Number(raw.at)) ? Number(raw.at) : null, source: raw.source ? String(raw.source).slice(0, 24) : null,
    price: round(Number(raw.price), 8), change24h: round(Number(raw.change24h), 2),
    spreadPct: round(Number(raw.spreadPct), 3), volumeQuote: round(Number(raw.volumeQuote), 2),
    frames, checks, setups: patternState.setups, patterns: patternState.patterns,
    patternsByFrame: patternState.patternsByFrame, confluence: patternState.confluence,
    fallback: patternState.fallback, bearish: patternState.bearish, emaBreak: patternState.emaBreak,
    primaryFrame: patternState.primaryFrame,
    readout: typeof raw.readout === "string" ? raw.readout.slice(0, COIN_DOSSIER_LIMITS.maxText) : "",
    needed: Array.isArray(raw.needed) ? raw.needed.map((text) => String(text).slice(0, 140)).slice(0, COIN_DOSSIER_LIMITS.maxNeeded) : [],
    verdict, verdictLabel: VERDICT_LABELS[verdict],
    entryRule: compactRule(raw.entryRule),
    plan: raw.plan && typeof raw.plan === "object" ? {
      entry: round(Number(raw.plan.entry), 8), stop: round(Number(raw.plan.stop), 8),
      target: round(Number(raw.plan.target), 8), allocation: round(Number(raw.plan.allocation), 2),
      valid: raw.plan.valid === true, source: raw.plan.source ? String(raw.plan.source).slice(0, 24) : null
    } : null,
    paperbot: raw.paperbot && typeof raw.paperbot === "object" ? {
      confirmed: raw.paperbot.confirmed === true, status: raw.paperbot.status ? String(raw.paperbot.status).slice(0, 32) : null,
      rank: isNum(Number(raw.paperbot.rank)) ? Number(raw.paperbot.rank) : null,
      score: round(Number(raw.paperbot.score), 1)
    } : null,
    conditions: (Array.isArray(raw.conditions) ? raw.conditions : []).map(cleanCondition).filter(Boolean).slice(0, 14),
    dataQuality, lastGood, marketContext: cleanMarketContext(raw.marketContext, fallbackContext),
    outcomes: cleanOutcomes(raw.outcomes), history: cleanHistory(raw.history, raw.at),
    paperbotLink: raw.paperbotLink && typeof raw.paperbotLink === "object" && raw.paperbotLink.decision
      ? { decision: String(raw.paperbotLink.decision).slice(0, 24), at: isNum(Number(raw.paperbotLink.at)) ? Number(raw.paperbotLink.at) : null,
        net: isNum(Number(raw.paperbotLink.net)) ? round(Number(raw.paperbotLink.net), 2) : null } : null,
    evidence: cleanEvidence(raw.evidence)
  };
}

export function normalizeCoinDossiers(value) {
  const empty = { version: COIN_DOSSIER_VERSION, updatedAt: null, source: null, items: {}, count: 0 };
  if (!value || typeof value !== "object") return empty;
  const entries = Array.isArray(value.items) ? value.items.map((item) => [item?.symbol, item])
    : Object.entries(value.items && typeof value.items === "object" ? value.items : {});
  const items = {};
  for (const [rawSymbol, raw] of entries) {
    const symbol = cleanSymbol(raw?.symbol || rawSymbol);
    if (!symbol || items[symbol]) continue;
    if (Object.keys(items).length >= COIN_DOSSIER_LIMITS.maxItems) break;
    const item = cleanItem(raw, symbol);
    if (item) items[symbol] = item;
  }
  return {
    version: COIN_DOSSIER_VERSION,
    updatedAt: isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null,
    source: value.source ? String(value.source).slice(0, 24) : null,
    items, count: Object.keys(items).length
  };
}

export function mergeCoinDossiers(base, update) {
  const first = normalizeCoinDossiers(base);
  const second = normalizeCoinDossiers(update);
  const merged = { ...first.items };
  for (const [symbol, item] of Object.entries(second.items)) {
    const previousAt = Number(merged[symbol]?.at) || 0;
    if (!merged[symbol] || (Number(item.at) || 0) >= previousAt) merged[symbol] = item;
  }
  let entries = Object.entries(merged);
  if (entries.length > COIN_DOSSIER_LIMITS.maxItems) {
    entries = entries.sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0)).slice(0, COIN_DOSSIER_LIMITS.maxItems);
  }
  return normalizeCoinDossiers({
    version: COIN_DOSSIER_VERSION,
    updatedAt: Math.max(Number(first.updatedAt) || 0, Number(second.updatedAt) || 0) || null,
    source: second.source || first.source || null,
    items: Object.fromEntries(entries)
  });
}

export function buildCoinDossiers({ market = {}, now = Date.now(), source = "scan", symbols = null, patternStudy = null } = {}) {
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const tracked = market?.tracked && typeof market.tracked === "object" ? market.tracked : {};
  const candidates = [...(Array.isArray(market?.candidatePool) ? market.candidatePool : []),
    ...(Array.isArray(market?.candidates) ? market.candidates : [])];
  const candidateBySymbol = new Map();
  for (const candidate of candidates) {
    const symbol = cleanSymbol(candidate?.symbol);
    if (symbol && !candidateBySymbol.has(symbol)) candidateBySymbol.set(symbol, candidate);
  }
  const rows = [...(Array.isArray(market?.universeMarkets) ? market.universeMarkets : []),
    ...(Array.isArray(market?.markets) ? market.markets : [])];
  const rowBySymbol = new Map();
  for (const row of rows) {
    const symbol = cleanSymbol(row?.symbol);
    if (symbol && !rowBySymbol.has(symbol)) rowBySymbol.set(symbol, row);
  }
  const requested = Array.isArray(symbols) ? symbols : Object.keys(tracked);
  const list = [...new Set(requested.map(cleanSymbol).filter(Boolean))].slice(0, COIN_DOSSIER_LIMITS.maxItems);
  const items = {};
  for (const symbol of list) {
    const data = tracked[symbol] && typeof tracked[symbol] === "object" ? tracked[symbol] : {};
    const candidate = candidateBySymbol.get(symbol) || null;
    const row = rowBySymbol.get(symbol) || null;
    const technical = data.technical && typeof data.technical === "object" ? data.technical : {};
    const patternState = patternStateFor(data.setupStudy);
    const quote = quoteFor(market?.quotes, symbol) || quoteObject(data.quote) || quoteObject(candidate?.quote) || quoteObject(row);
    const frames = Object.fromEntries(FRAMES.map(({ key, source: frameSource }) => [key, frameFrom(technical[frameSource])]));
    const state = entryTechnicalState(technical);
    const checks = { available: technical.available === true, aligned: state.aligned === true,
      structure: state.structure === true, volumeConfirmed: state.volumeConfirmed === true };
    const changeRaw = Number(row?.change24h ?? candidate?.change24h ?? quote?.change24h ?? data.change24h);
    const change24h = Number.isFinite(changeRaw) ? changeRaw : null;
    const verticalMove = candidate?.verticalMove === true || (change24h !== null && change24h >= 8);
    const entryRule = entryRuleFor({ data, technical, quote, verticalMove, now: at, candidate });
    const plan = candidate?.plan ? compactPlan(candidate.plan, "paperbot-kandidaat")
      : quote?.ask > 0 ? compactPlan(calculatePlan({ price: quote.ask, pot: PAPER_BUDGET_EUR }), "indicatief") : null;
    const spreadPct = isNum(Number(row?.spreadPct)) ? Number(row.spreadPct)
      : quote && quote.bid > 0 && quote.ask >= quote.bid ? ((quote.ask - quote.bid) / ((quote.ask + quote.bid) / 2)) * 100 : null;
    const needed = neededFor({ frames, checks, technical, quote, entryRule, plan, candidate, spreadPct, now: at });
    const conditions = conditionsFor({ frames, checks, entryRule, plan, candidate, spreadPct, now: at, quote });
    const verdict = verdictFor({ frames, technical, checks, entryRule, candidate });
    const price = pos(row?.price) ?? (quote && quote.bid > 0 && quote.ask >= quote.bid ? (quote.bid + quote.ask) / 2 : null)
      ?? pos(candidate?.price) ?? pos(candidate?.eurPrice);
    const volumeQuote = pos(row?.volumeQuote) ?? pos(quote?.volumeQuote) ?? pos(candidate?.volumeQuote);
    const patternLabels = [...patternState.setups.map((key) => SETUP_LABELS[key]),
      ...patternState.patterns.map((key) => PATTERN_LABELS[key])].filter(Boolean);
    const framePatterns = Object.entries(patternState.patternsByFrame).flatMap(([key, row]) => {
      const labels = [...row.setups.map((name) => SETUP_LABELS[name]), ...row.patterns.map((name) => PATTERN_LABELS[name])].filter(Boolean);
      return labels.length ? [`${key}: ${labels.join("/")}`] : [];
    });
    const confluenceText = patternState.confluence.map((row) => {
      const label = SETUP_LABELS[row.key] || PATTERN_LABELS[row.key] || row.key;
      return `${label} (${row.frames.join("+")})`;
    });
    const readout = [...(patternState.fallback ? [`5m ontbreekt; patronen uit ${patternState.fallback.frame}`] : []),
      ...FRAMES.map(({ key }) => `${key}: ${frames[key].available ? frames[key].label : "geen kaarsen"}`),
      ...(patternLabels.length ? [`patronen: ${patternLabels.join(", ")}`] : []),
      ...(framePatterns.length ? [`per timeframe: ${framePatterns.join(", ")}`] : []),
      ...(confluenceText.length ? [`samenloop: ${confluenceText.join(", ")}`] : []),
      ...(patternState.emaBreak ? ["EMA-breuk"] : [])]
      .join(" · ").slice(0, COIN_DOSSIER_LIMITS.maxText);
    const missingFrames = FRAMES.filter(({ key }) => !frames[key].available).map(({ key }) => key);
    const reasons = FRAMES.filter(({ key }) => !frames[key].available && frames[key].reason).map(({ key }) => `${key}: ${frames[key].reason}`);
    const btcRow = rowBySymbol.get("BTC") || null;
    const btcQuote = quoteFor(market?.quotes, "BTC") || quoteObject(btcRow);
    const rawBtcChange = Number(market?.btcChange ?? market?.btcChange24h ?? btcRow?.change24h ?? btcQuote?.change24h);
    const btcChange24h = Number.isFinite(rawBtcChange) ? rawBtcChange : null;
    const regime = typeof market?.regime === "string" && market.regime ? market.regime : "unknown";
    const relativeStrengthPct = isNum(change24h) && isNum(btcChange24h) ? round(change24h - btcChange24h, 2) : null;
    const liquidity = isNum(volumeQuote) ? (volumeQuote >= 2000000 ? "hoog" : volumeQuote >= 500000 ? "middel" : "laag") : null;
    const retry = technical?.retry && typeof technical.retry === "object" ? technical.retry : null;
    items[symbol] = {
      symbol, at, source, price: round(price, 8), change24h: round(change24h, 2), spreadPct: round(spreadPct, 3),
      volumeQuote: round(volumeQuote, 2), frames, checks, setups: patternState.setups, patterns: patternState.patterns,
      patternsByFrame: patternState.patternsByFrame, confluence: patternState.confluence,
      fallback: patternState.fallback, bearish: patternState.bearish, emaBreak: patternState.emaBreak,
      primaryFrame: patternState.primaryFrame,
      readout, needed, verdict,
      verdictLabel: VERDICT_LABELS[verdict], entryRule, plan, conditions,
      dataQuality: { status: missingFrames.length === 0 ? "compleet" : missingFrames.length === FRAMES.length ? "geen-data" : "datagat",
        framesAvailable: FRAMES.length - missingFrames.length, missingFrames, reasons,
        retried: retry?.attempted === true, recovered: Array.isArray(retry?.recovered) ? retry.recovered.slice(0, 5) : [], lastGoodAt: null },
      marketContext: { regime, btcChange24h: round(btcChange24h, 2), relativeStrengthPct,
        spreadPct: round(spreadPct, 3), volumeQuote: round(volumeQuote, 2), liquidity },
      paperbot: candidate ? { confirmed: candidate.confirmed === true, status: candidate.status || null,
        rank: isNum(Number(candidate.rank)) ? Number(candidate.rank) : null, score: round(Number(candidate.score), 1) } : null,
      evidence: null
    };
    items[symbol].evidence = patternStudy ? evidenceCardForItem(items[symbol], patternStudy) : null;
  }
  return normalizeCoinDossiers({ version: COIN_DOSSIER_VERSION, updatedAt: at, source, items });
}

function listNames(rows, limit = 4) {
  const names = rows.slice(0, limit).map((item) => item.symbol);
  if (!names.length) return "geen";
  return names.join(", ") + (rows.length > limit ? ` +${rows.length - limit}` : "");
}

function sortedBy(items, value, limit = 3) {
  return [...items].filter((item) => isNum(value(item))).sort((a, b) => value(b) - value(a)).slice(0, limit);
}

// Koppelt elk dossier aan de uitkomst na 1u, 4u en 24u en aan de laatste
// paperbotbeslissing. Houdt ook bij hoe lang de status al gelijk staat en
// welke belangrijke voorwaarden wegvielen of terugkwamen. Alleen observatie.
export function updateCoinDossierTracking(previous, current, { events = [], now = Date.now() } = {}) {
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const prev = normalizeCoinDossiers(previous);
  const cur = normalizeCoinDossiers(current);
  const eventList = Array.isArray(events) ? events : [];
  const decisionTypes = new Set(["published", "opened", "closed", "expired", "invalidated", "cancelled"]);
  const items = {};
  for (const [symbol, raw] of Object.entries(cur.items)) {
    const item = structuredClone(raw);
    const old = prev.items[symbol] || null;
    const oldConditions = new Map((old?.conditions || []).map((row) => [row.key, row.met]));
    // Datakwaliteit: onthoud de laatste geslaagde meting naast het datagat.
    let lastGood = old?.lastGood || null;
    if (item.dataQuality.status === "compleet" && isNum(item.at)) lastGood = { at: item.at, price: item.price };
    item.lastGood = lastGood;
    item.dataQuality.lastGoodAt = lastGood?.at ?? null;
    // Koppeling aan de laatste paperbotbeslissing voor deze munt.
    let link = old?.paperbotLink || null;
    for (const event of eventList) {
      if (!event || !decisionTypes.has(event.type) || cleanSymbol(event.symbol) !== symbol || !isNum(Number(event.at))) continue;
      if (Number(event.at) > at) continue;
      if (!link || Number(event.at) >= Number(link.at || 0)) {
        link = { decision: event.type, at: Number(event.at), net: event.type === "closed" && isNum(Number(event.net)) ? round(Number(event.net), 2) : null };
      }
    }
    item.paperbotLink = link;
    // Historie: hoe lang staat de status al gelijk en wanneer wijzigden voorwaarden?
    const history = old?.history ? cleanHistory(old.history, old.at) : { since: item.at, changes: [], conditionChanges: [] };
    if (old && old.verdict !== item.verdict) {
      history.changes = [...history.changes, { at: item.at, from: old.verdict, to: item.verdict }].slice(-6);
      history.since = item.at;
    } else if (!old) history.since = item.at;
    for (const condition of item.conditions) {
      if (!condition.important || !oldConditions.has(condition.key)) continue;
      if (oldConditions.get(condition.key) !== condition.met) {
        history.conditionChanges = [...history.conditionChanges,
          { at: item.at, condition: condition.label, met: condition.met }].slice(-8);
      }
    }
    item.history = history;
    // Uitkomsten: meet elke statusperiode na 1u, 4u en 24u.
    const oldOutcomes = old?.outcomes ? cleanOutcomes(old.outcomes) : { epochs: [], summary: { n: 0, measured: 0, up: 0, down: 0, avg1u: null, avg4u: null, avg24h: null } };
    const epochs = oldOutcomes.epochs.map((row) => ({ ...row, outcomes: { ...row.outcomes } }));
    for (const epoch of epochs) {
      if (!(epoch.price > 0)) continue;
      for (const horizon of COIN_DOSSIER_HORIZONS) {
        if (isNum(epoch.outcomes[horizon.key])) continue;
        if (at - epoch.at >= horizon.ms && item.price > 0) {
          epoch.outcomes[horizon.key] = round((item.price / epoch.price - 1) * 100, 2);
        }
      }
    }
    const pb = link ? `${link.decision}@${link.at}` : (item.paperbot?.confirmed ? "bevestigd" : null);
    const cs = item.conditions.filter((row) => row.important).map((row) => (row.met ? "1" : "0")).join("") || null;
    const last = epochs[epochs.length - 1];
    const conditionChanged = Boolean(last && last.cs !== cs);
    if (!last || last.verdict !== item.verdict || (last.pb || null) !== pb || conditionChanged
        || at - last.at >= 24 * 3600000) {
      epochs.push({ at: item.at, price: item.price, verdict: item.verdict, pb, cs, outcomes: {} });
    }
    const kept = epochs.slice(-4);
    const vals = (key) => kept.map((row) => row.outcomes[key]).filter(isNum);
    const avg = (list) => list.length ? round(list.reduce((sum, value) => sum + value, 0) / list.length, 2) : null;
    const measured = kept.filter((row) => Object.values(row.outcomes).some(isNum));
    const reference = kept.map((row) => row.outcomes["24u"] ?? row.outcomes["4u"] ?? row.outcomes["1u"]).filter(isNum);
    item.outcomes = { epochs: kept, summary: {
      n: kept.length, measured: measured.length,
      up: reference.filter((value) => value > 0).length, down: reference.filter((value) => value < 0).length,
      avg1u: avg(vals("1u")), avg4u: avg(vals("4u")), avg24h: avg(vals("24u")), avg72u: avg(vals("72u"))
    } };
    items[symbol] = item;
  }
  return normalizeCoinDossiers({ version: COIN_DOSSIER_VERSION, updatedAt: cur.updatedAt, source: cur.source, items });
}

export function buildDossierBriefs(items, study = null) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    return Object.fromEntries(Object.entries(BOT_NAMES).map(([id, name]) =>
      [id, `${name}: nog geen muntdossiers; de volgende volledige scan vult ze.`]));
  }
  const frameOf = (item, key) => item?.frames?.[key] || {};
  const available = list.filter((item) => frameOf(item, "5m").available || frameOf(item, "1d").available);
  const aligned = list.filter((item) => item.verdict === "klaar" || item.verdict === "wacht-op-papiercontrole"
    || item.verdict === "technisch-klaar");
  const confirmed = list.filter((item) => item.verdict === "klaar");
  const blocked = list.filter((item) => item.verdict === "geblokkeerd");
  const waiting = list.filter((item) => item.verdict === "wacht" || item.verdict === "wacht-op-papiercontrole");
  const countNeeds = new Map();
  for (const item of list) for (const text of item.needed || []) countNeeds.set(text, (countNeeds.get(text) || 0) + 1);
  const topNeeds = [...countNeeds.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([text]) => text);
  const above = (key) => {
    const rows = list.filter((item) => frameOf(item, key).available && isNum(frameOf(item, key).close) && isNum(frameOf(item, key).ema20));
    return { up: rows.filter((item) => frameOf(item, key).close > frameOf(item, key).ema20).length, total: rows.length };
  };
  const day = above("1d"), four = above("4u"), hour = above("1u");
  const gainers = sortedBy(list, (item) => item.change24h).map((item) => `${item.symbol} ${numText(item.change24h, 1)}%`);
  const volumeTop = sortedBy(list, (item) => frameOf(item, "5m").volumeRatio, 2)
    .map((item) => `${item.symbol} ${numText(frameOf(item, "5m").volumeRatio, 1)}×`);
  const quoteTop = sortedBy(list, (item) => item.volumeQuote, 2).map((item) => item.symbol);
  const overbought = list.filter((item) => [frameOf(item, "5m").rsi, frameOf(item, "1u").rsi].some((rsi) => isNum(rsi) && rsi > 72));
  const wide = list.filter((item) => isNum(item.spreadPct) && item.spreadPct > MAX_SPREAD_PCT);
  const missing = list.filter((item) => FRAMES.some(({ key }) => !frameOf(item, key).available));
  const structure = list.filter((item) => item.checks?.structure === true);
  const needText = topNeeds.length ? topNeeds.join("; ") : "niets";
  const symbolList = (symbols, limit = 3) => symbols.length
    ? symbols.slice(0, limit).join(", ") + (symbols.length > limit ? ` +${symbols.length - limit}` : "") : "geen";
  const patternGroups = new Map();
  for (const item of list) {
    for (const key of item.setups || []) {
      const label = SETUP_LABELS[key];
      if (label) patternGroups.set(label, [...(patternGroups.get(label) || []), item.symbol]);
    }
    for (const key of item.patterns || []) {
      const label = PATTERN_LABELS[key];
      if (label) patternGroups.set(label, [...(patternGroups.get(label) || []), item.symbol]);
    }
  }
  const patternSummary = patternGroups.size
    ? [...patternGroups.entries()].slice(0, 4).map(([label, symbols]) => `${label}: ${symbolList(symbols)}`).join("; ").slice(0, 160)
    : "geen actieve patronen";
  const bearish = list.filter((item) => item.bearish === true || (item.patterns || []).includes("bearishEngulfing")).map((item) => item.symbol);
  const emaBreak = list.filter((item) => item.emaBreak === true).map((item) => item.symbol);
  const fallback = list.filter((item) => item.fallback?.used === true).map((item) => item.symbol);
  const regimes = list.reduce((counts, item) => {
    const key = item.marketContext?.regime || "unknown";
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
  const regimeText = Object.entries(regimes).map(([key, count]) => `${key} ${count}`).join(", ");
  const confluenceGroups = new Map();
  for (const item of list) for (const row of item.confluence || []) {
    const label = SETUP_LABELS[row.key] || PATTERN_LABELS[row.key] || row.key;
    confluenceGroups.set(label, [...(confluenceGroups.get(label) || []), `${item.symbol} (${row.frames.join("+")})`]);
  }
  const confluenceText = confluenceGroups.size
    ? [...confluenceGroups.entries()].slice(0, 3).map(([label, rows]) => `${label}: ${rows.slice(0, 3).join(", ")}`).join("; ").slice(0, 160)
    : "geen samenloop over meerdere timeframes";
  // Kort patroonbewijs per bot: alleen groepen met minstens 30 metingen en
  // voldoende dekking krijgen een oordeel; anders staat er expliciet (x/30).
  const statusRank = { promising: 0, neutral: 1, "regime-conflict": 2, unconfirmed: 3, limited: 4,
    negative: 5, "below-baseline": 6, "low-coverage": 7, insufficient: 8 };
  const evidenceRows = list.map((item) => ({ symbol: item.symbol,
    card: item.evidence || evidenceCardForItem(item, study) })).filter((row) => row.card)
    .sort((a, b) => (statusRank[a.card.status] ?? 9) - (statusRank[b.card.status] ?? 9)
      || (b.card.samples || 0) - (a.card.samples || 0) || a.symbol.localeCompare(b.symbol));
  const evidenceLine = (row) => `${row.symbol} ${row.card.shortText}`;
  const evidenceNote = (kind) => {
    if (!evidenceRows.length) return " Patroonbewijs: nog geen bewijs (0/30).";
    if (kind === "best") {
      const promising = evidenceRows.filter((row) => row.card.status === "promising");
      const pick = (promising.length ? promising : evidenceRows)[0];
      return ` Patroonbewijs: ${evidenceLine(pick)}.`;
    }
    if (kind === "risk") {
      const weak = evidenceRows.filter((row) => ["negative", "below-baseline"].includes(row.card.status));
      if (weak.length) return ` Patroonbewijs: ${weak.slice(0, 2).map(evidenceLine).join("; ")}.`;
      return ` Patroonbewijs: geen negatief bewijs; ${evidenceLine(evidenceRows[0])}.`;
    }
    return ` Patroonbewijs: ${evidenceRows.slice(0, kind === "group" ? 3 : 2).map(evidenceLine).join("; ")}.`;
  };
  return {
    chief: `CHIEF: ${day.up}/${day.total} munten boven EMA20 op 1d; ${four.up}/${four.total} op 4u; ${hour.up}/${hour.total} op 1u; regime ${regimeText}.${evidenceNote("group")}`,
    scout: `SCOUT: patronen: ${patternSummary}; samenloop: ${confluenceText}; sterkste 24u in de dossiers: ${gainers.join(", ") || "geen"}; ${aligned.length} technisch klaar.${evidenceNote("best")}`,
    rug: `RUG: ${wide.length} munt(en) met spread boven 0,3%; ${missing.length} met ontbrekende kaarsen.${evidenceNote("one")}`,
    whale: `WHALE: hoogste volume-ratio 5m: ${volumeTop.join(", ") || "geen"}; hoogste quotevolume: ${quoteTop.join(", ") || "geen"}.${evidenceNote("one")}`,
    sniper: `SNIPER: ${list.length} munten op 5m/15m/1u/4u/1d; patronen: ${patternSummary}; samenloop: ${confluenceText}; terugval 5m→hoger: ${symbolList(fallback)}. Papierbot klaar: ${listNames(confirmed)}. Technisch klaar: ${listNames(aligned)}. Meest nodig: ${needText}.${evidenceNote("best")}`,
    risk: `RISK: ${confirmed.length} papierbot-bevestigd, ${blocked.length} geblokkeerd, ${waiting.length} in afwachting; regime ${regimeText}.${evidenceNote("risk")}`,
    exit: `EXIT: ${list.length} muntdossiers bijgewerkt; bearish patroon: ${symbolList(bearish)}; EMA-breuk: ${symbolList(emaBreak)}; open posities blijven onder de vaste uitstapregel.${evidenceNote("risk")}`,
    shill: overbought.length
      ? `SHILL: ${overbought.length} munt(en) met RSI boven 72 (${listNames(overbought)}); niet najagen.${evidenceNote("one")}`
      : `SHILL: geen munt met RSI boven 72 in de dossiers; geen hype-alarm.${evidenceNote("one")}`,
    signal: `SIGNAL: patronen: ${patternSummary}; ${aligned.length} van ${available.length} volledig uitgelijnd; ${structure.length} met uitbraak of terugtest.${evidenceNote("best")}`,
    journal: `JOURNAL: ${list.length} muntdossiers vastgelegd; ${aligned.length} technisch klaar, ${waiting.length} wachten.${evidenceNote("one")}`
  };
}

const BOT_PACKET_NAMES = Object.freeze({ chief: "CHIEF", scout: "SCOUT", rug: "RUG", whale: "WHALE",
  sniper: "SNIPER", risk: "RISK", exit: "EXIT", shill: "SHILL", signal: "SIGNAL", journal: "JOURNAL" });
const packetWhen = (at) => isNum(at) ? new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam",
  day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at)) : "tijd onbekend";
const packetPct = (value) => isNum(value) ? `${value >= 0 ? "+" : ""}${numText(value, 2)}%` : "—";
const packetStatusRank = { promising: 0, neutral: 1, "regime-conflict": 2, unconfirmed: 3, limited: 4,
  negative: 5, "below-baseline": 6, "low-coverage": 7, insufficient: 8 };

// Gericht bewijspakket per bot: alleen de groep die bij zijn rol hoort, met
// patroonversie, tijdstip, dekking en een expliciet neutrale status als er nog
// geen bewijs is. Iedere packet is kort en voorkomt dubbele regels.
export function buildBotEvidencePackets(items, study = null, { now = Date.now() } = {}) {
  const list = Array.isArray(items) ? items : [];
  const evidenceEntries = Object.values(study?.evidence && typeof study.evidence === "object" ? study.evidence : {})
    .filter((entry) => entry && entry.horizons);
  const cards = list.map((item) => ({ symbol: item.symbol, item,
    card: item.evidence || evidenceCardForItem(item, study) })).filter((row) => row.card)
    .sort((a, b) => (packetStatusRank[a.card.status] ?? 9) - (packetStatusRank[b.card.status] ?? 9)
      || (b.card.samples || 0) - (a.card.samples || 0) || a.symbol.localeCompare(b.symbol));
  const entriesByRank = [...evidenceEntries].sort((a, b) =>
    (packetStatusRank[a.status] ?? 9) - (packetStatusRank[b.status] ?? 9)
    || (b.samples || 0) - (a.samples || 0) || String(a.label || a.id).localeCompare(String(b.label || b.id)));
  const promising = cards.filter((row) => row.card.status === "promising");
  const weak = cards.filter((row) => ["negative", "below-baseline"].includes(row.card.status));
  const bestCard = (promising[0] || cards[0]) || null;
  const bestCardValue = bestCard ? { ...bestCard.card, label: `${bestCard.symbol} · ${bestCard.card.label}` } : null;
  const bestEntry = (entriesByRank.find((entry) => entry.status === "promising") || entriesByRank[0]) || null;
  const weakEntry = entriesByRank.find((entry) => ["negative", "below-baseline"].includes(entry.status)) || null;
  const topByDossier = (score, fallback) => [...cards].sort((a, b) => score(b) - score(a)
    || String(a.symbol).localeCompare(String(b.symbol)))[0] || fallback;
  const qualityRank = (row) => (row.item.dataQuality?.status && row.item.dataQuality.status !== "compleet" ? 10 : 0)
    + (row.item.fallback?.used ? 5 : 0) + (row.item.fresh === false ? 5 : 0)
    + (row.card.status === "promising" ? 0 : 1);
  const weakCardRow = weak[0] || null;
  const bearishRow = cards.find((row) => row.item.bearish === true || row.item.emaBreak === true) || null;
  const focusFor = {
    scout: bestCard, sniper: bestCard, signal: bestCard,
    whale: topByDossier((row) => Number(row.item.volumeQuote) || 0, bestCard),
    shill: topByDossier((row) => Number(row.item.change24h) || 0, bestCard),
    rug: topByDossier(qualityRank, bestCard),
    risk: weakCardRow || bestCard,
    exit: weakCardRow || bearishRow || bestCard,
    journal: bestCard
  };
  const asCard = (row) => row ? { ...row.card, label: `${row.symbol} · ${row.card.label}`, focusSymbol: row.symbol } : null;
  const version = study?.patternVersion || null;
  const asOf = isNum(Number(study?.asOf)) ? Number(study.asOf) : now;
  const coverage = study?.coverage || {};
  const coveragePct = isNum(coverage.coverage72Pct) ? coverage.coverage72Pct : null;
  const coverageText = isNum(coveragePct) ? `dekking ${numText(coveragePct, 1)}%` : "dekking nog onbekend";
  const groupSummary = (entry) => entry
    ? `${entry.label || entry.id}: ${entry.statusLabel || entry.status || "onbekend"} (${entry.samples || 0}×${isNum(entry.net4hPct) ? `, 4u ${packetPct(entry.net4hPct)}` : ""})`
    : "geen bewijs (0/30)";
  const packet = (botId, roleLine, chosen, tone = "neutral", focusSymbol = null) => {
    const id = botId;
    const tagId = chosen?.id || chosen?.tagId || null;
    const group = chosen ? { tagId, label: chosen.label || chosen.card?.label || null,
      status: chosen.status || chosen.card?.status || "insufficient",
      statusLabel: chosen.statusLabel || chosen.card?.statusLabel || null,
      samples: chosen.samples ?? chosen.card?.samples ?? 0, coveragePct: chosen.coveragePct ?? chosen.card?.coveragePct ?? null } : null;
    const decision = tagId ? latestReviewDecision(study?.reviewDecisions, tagId, study?.patternVersion || PATTERN_VERSION) : null;
    const observe = decision?.action === "observe";
    const trial = decision?.action === "trial";
    const decisionText = observe ? " · besluit: alleen observeren"
      : trial ? ` · verwijzing: aparte proef${decision.note ? ` (${decision.note})` : ""}` : "";
    const resolvedTone = observe ? "neutral" : trial ? "warning" : tone;
    const text = `${BOT_PACKET_NAMES[id]}: ${roleLine} · ${groupSummary(chosen)} · versie ${version || "onbekend"} · stand ${packetWhen(asOf)} · ${coverageText}${decisionText}`;
    const statusLabel = group?.statusLabel || group?.status || "insufficient";
    const evidenceState = group?.status || "none";
    const support = evidenceState === "promising";
    const contra = ["negative", "below-baseline"].includes(evidenceState);
    const noEvidence = !group || ["insufficient", "low-coverage", "limited", "unconfirmed", "regime-conflict", "neutral"].includes(evidenceState);
    const packetId = `${id}|${version || "unknown"}|${asOf}|${tagId || "none"}`;
    return { botId: id, packetId, version: 1, patternVersion: version, asOf, coveragePct,
      minimumSamples: study?.minimumSamples || MIN_PATTERN_SAMPLES,
      minimumCoveragePct: study?.minimumCoveragePct || MIN_COVERAGE_PCT, status: group?.status || "insufficient", tone: resolvedTone,
      criterion: roleLine, focusSymbol: focusSymbol || chosen?.focusSymbol || null,
      evidenceState, support, contra, noEvidence,
      neutral: noEvidence || observe,
      group, decision: decision ? { action: decision.action, actionLabel: decision.actionLabel, note: decision.note || null, at: decision.at, snapshot: decision.snapshot || null } : null,
      reference: trial ? "aparte proef" : null,
      text: text.slice(0, 240), shortText: `${group?.label || "geen bewijs"}: ${statusLabel}${group ? ` (${group.samples || 0}×)` : " (0/30)"}${decisionText}`.slice(0, 150) };
  };
  const result = {};
  const bestEntryOrNeutral = bestEntry || { id: null, label: null, status: "insufficient", samples: 0 };
  const bestCardOrNeutral = bestCardValue || bestEntryOrNeutral;
  result.chief = packet("chief", "marktbreed patroonbeeld", bestEntry, bestEntry?.status === "promising" ? "positive" : "neutral");
  result.scout = packet("scout", "beste kans", bestCardOrNeutral,
    bestCard?.card?.status === "promising" ? "positive" : "neutral", bestCard?.symbol);
  result.rug = packet("rug", "kwaliteit van de meetdata", asCard(focusFor.rug) || bestCardOrNeutral,
    asCard(focusFor.rug)?.status === "promising" ? "neutral" : "neutral", focusFor.rug?.symbol);
  result.whale = packet("whale", "patroonbeeld bij volume", asCard(focusFor.whale) || bestCardOrNeutral,
    "neutral", focusFor.whale?.symbol);
  result.sniper = packet("sniper", "instapbewijs", asCard(focusFor.sniper) || bestCardOrNeutral,
    bestCard?.card?.status === "promising" ? "positive" : "neutral", focusFor.sniper?.symbol);
  result.risk = packet("risk", "risicobeeld", weak.length ? { ...weak[0].card, label: `${weak[0].symbol} · ${weak[0].card.label}` }
    : weakCardFor(weak, weakEntry), weak.length || weakEntry ? "warning" : "neutral", weak[0]?.symbol);
  result.exit = packet("exit", "uitstapbewijs", asCard(focusFor.exit) || weakCardFor(weak, weakEntry),
    weak.length || weakEntry || bearishRow ? "warning" : "neutral", focusFor.exit?.symbol);
  result.shill = packet("shill", "hypefilter", asCard(focusFor.shill) || bestCardOrNeutral,
    "neutral", focusFor.shill?.symbol);
  result.signal = packet("signal", "signaalkwaliteit", asCard(focusFor.signal) || bestCardOrNeutral,
    bestCard?.card?.status === "promising" ? "positive" : "neutral", focusFor.signal?.symbol);
  result.journal = packet("journal", "vastgelegd patroonbewijs", bestEntry, "neutral");
  return result;
}

function weakCardFor(weak, weakEntry) {
  if (weak[0]) return weak[0].card;
  if (weakEntry) return { id: weakEntry.id, tagId: weakEntry.id, label: weakEntry.label, status: weakEntry.status,
    samples: weakEntry.samples, coveragePct: weakEntry.coveragePct };
  return { id: null, tagId: null, label: null, status: "insufficient", samples: 0 };
}

export function summarizeCoinDossiers(value, { now = Date.now(), patternStudy = null } = {}) {
  const base = normalizeCoinDossiers(value);
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const items = Object.values(base.items).map((item) => {
    const fresh = isNum(item.at) && at - item.at <= COIN_DOSSIER_STALE_MS;
    const withFresh = { ...item, fresh, ageMs: isNum(item.at) ? Math.max(0, at - item.at) : null };
    return { ...withFresh,
      evidence: patternStudy ? evidenceCardForItem(withFresh, patternStudy) : (item.evidence || null) };
  }).sort((a, b) => (VERDICT_RANK[a.verdict] ?? 9) - (VERDICT_RANK[b.verdict] ?? 9) || a.symbol.localeCompare(b.symbol));
  const verdicts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, items.filter((item) => item.verdict === verdict).length]));
  const gapItems = items.filter((item) => item.dataQuality?.status === "datagat");
  const noDataItems = items.filter((item) => item.dataQuality?.status === "geen-data");
  const measured = items.flatMap((item) => item.outcomes?.epochs || []);
  const avg = (key) => {
    const list = measured.map((row) => row.outcomes?.[key]).filter(isNum);
    return list.length ? round(list.reduce((sum, value) => sum + value, 0) / list.length, 2) : null;
  };
  const reference = measured.map((row) => row.outcomes?.["24u"] ?? row.outcomes?.["4u"] ?? row.outcomes?.["1u"]).filter(isNum);
  return {
    version: COIN_DOSSIER_VERSION, updatedAt: base.updatedAt, source: base.source, count: items.length,
    freshCount: items.filter((item) => item.fresh).length, staleCount: items.filter((item) => !item.fresh).length,
    verdicts, items, botBriefs: buildDossierBriefs(items, patternStudy),
    botEvidencePackets: buildBotEvidencePackets(items, patternStudy, { now: at }),
    patterns: { active: items.reduce((total, item) => total + (item.patterns || []).length, 0),
      bearish: items.filter((item) => item.bearish === true).length,
      emaBreak: items.filter((item) => item.emaBreak === true).length,
      fallback: items.filter((item) => item.fallback?.used === true).length,
      confluence: items.reduce((total, item) => total + (item.confluence || []).length, 0) },
    dataGaps: { gapCount: gapItems.length, noDataCount: noDataItems.length,
      symbols: [...gapItems, ...noDataItems].map((item) => item.symbol).slice(0, 12) },
    outcomes: { measured: measured.filter((row) => Object.values(row.outcomes || {}).some(isNum)).length,
      up: reference.filter((value) => value > 0).length, down: reference.filter((value) => value < 0).length,
      avg1u: avg("1u"), avg4u: avg("4u"), avg24h: avg("24u"), avg72u: avg("72u") },
    evidence: { cards: items.filter((item) => item.evidence).length,
      promising: items.filter((item) => item.evidence?.status === "promising").map((item) => item.symbol),
      insufficient: items.filter((item) => item.evidence && ["insufficient", "low-coverage"].includes(item.evidence.status)).map((item) => item.symbol),
      review: patternStudy?.review || null, shadow: patternStudy?.shadow || null,
      coverage: patternStudy?.coverage || null },
    note: "SNIPER bekijkt elke door de bots gevolgde munt op 5m-, 15m-, 1u-, 4u- en 1d-kaarsen en meet patronen prospectief na kosten. De uitkomst staat in het papierregister en gaat als muntdossier naar de andere bots. Alleen observatie; de paperbot beslist."
  };
}
