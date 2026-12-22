// Scorebord voor REGIE en ORKEST: legt per advies en per team de middenprijs
// van de munt vast en meet de koersuitkomst na 15 minuten, 1 uur, 4 uur en 24
// uur. Daarnaast meet het de netto-uitkomst na retourkosten en de ijking per
// adviesscoregroep. Alleen-lezen: dit plaatst geen order en wijzigt het
// papierregister niet.
import { TEAMS } from "./bot-collaboration.js";

export const SCOREBOARD_HORIZONS = Object.freeze([
  { key: "15m", ms: 15 * 60000, label: "15 min" },
  { key: "1h", ms: 3600000, label: "1 uur" },
  { key: "4h", ms: 4 * 3600000, label: "4 uur" },
  { key: "24h", ms: 24 * 3600000, label: "24 uur" }
]);
export const SCOREBOARD_ADVICE_KEYS = Object.freeze([
  "KOOP", "KOOPKANDIDAAT", "VOLGEN", "VERKOOP", "AANHOUDEN", "WACHT", "GEBLOKKEERD"
]);
export const SCOREBOARD_SCORE_GROUPS = Object.freeze([
  { id: "0-39", label: "Score 0–39", min: 0, max: 39.999 },
  { id: "40-54", label: "Score 40–54", min: 40, max: 54.999 },
  { id: "55-69", label: "Score 55–69", min: 55, max: 69.999 },
  { id: "70-100", label: "Score 70–100", min: 70, max: 100 }
]);
// 0,25% per kant (marktorder) = 0,5% retourkosten.
export const SCOREBOARD_COST_PCT = 0.5;
export const SCOREBOARD_MAX_PENDING = 120;
export const SCOREBOARD_MAX_RECENT = 12;
export const SCOREBOARD_REPEAT_MS = 4 * 3600000;
export const SCOREBOARD_EXPIRE_MS = 36 * 3600000;

const SYMBOL = /^[A-Z0-9]{2,15}$/;
const DIRECTIONS = new Set(["up", "down", "neutral"]);
const DIRECTION_BY_ADVICE = Object.freeze({
  KOOP: "up", KOOPKANDIDAAT: "up", VOLGEN: "up", VERKOOP: "down",
  AANHOUDEN: "neutral", WACHT: "neutral", GEBLOKKEERD: "neutral"
});
const ADVICE_SET = new Set(SCOREBOARD_ADVICE_KEYS);
const SCORE_GROUP_SET = new Set(SCOREBOARD_SCORE_GROUPS.map((group) => group.id));
const HORIZON_SET = new Set(SCOREBOARD_HORIZONS.map((horizon) => horizon.key));
const TEAM_BY_ID = new Map(TEAMS.map((team) => [team.id, team]));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const emptyStats = () => ({ advice: {}, team: {}, score: {}, level: {} });
const emptyBucket = () => ({ n: 0, sumReturnPct: 0, good: 0, bad: 0, sumNetPct: 0, goodNet: 0, badNet: 0 });

function cleanBucket(bucket) {
  const n = Math.max(0, Math.floor(Number(bucket?.n) || 0));
  if (!n) return null;
  return {
    n,
    sumReturnPct: isNum(Number(bucket.sumReturnPct)) ? Number(bucket.sumReturnPct) : 0,
    good: Math.min(n, Math.max(0, Math.floor(Number(bucket.good) || 0))),
    bad: Math.min(n, Math.max(0, Math.floor(Number(bucket.bad) || 0))),
    sumNetPct: isNum(Number(bucket.sumNetPct)) ? Number(bucket.sumNetPct) : 0,
    goodNet: Math.min(n, Math.max(0, Math.floor(Number(bucket.goodNet) || 0))),
    badNet: Math.min(n, Math.max(0, Math.floor(Number(bucket.badNet) || 0)))
  };
}

function cleanReturns(source) {
  const returns = {};
  for (const horizon of SCOREBOARD_HORIZONS) {
    const value = Number(source?.[horizon.key]);
    if (isNum(value)) returns[horizon.key] = value;
  }
  return returns;
}

// Doel- en ongeldigheidsniveaus van een advies: stop < koers bij advies < doel.
// Alleen dan is te bepalen welk niveau het eerst werd geraakt.
function cleanLevels(source, price) {
  const stop = Number(source?.stop), target = Number(source?.target);
  if (!(price > 0) || !(stop > 0) || !(target > 0) || !(stop < price && price < target)) return null;
  return { stop: round(stop, 8), target: round(target, 8) };
}

const emptyLevelBucket = () => ({ n: 0, target: 0, invalidated: 0, unresolved: 0, sumTargetNetPct: 0, sumInvalidatedNetPct: 0 });

function cleanLevelBucket(bucket) {
  const n = Math.max(0, Math.floor(Number(bucket?.n) || 0));
  if (!n) return null;
  const target = Math.min(n, Math.max(0, Math.floor(Number(bucket.target) || 0)));
  const invalidated = Math.min(n - target, Math.max(0, Math.floor(Number(bucket.invalidated) || 0)));
  return { n, target, invalidated,
    unresolved: Math.max(0, n - target - invalidated),
    sumTargetNetPct: isNum(Number(bucket.sumTargetNetPct)) ? Number(bucket.sumTargetNetPct) : 0,
    sumInvalidatedNetPct: isNum(Number(bucket.sumInvalidatedNetPct)) ? Number(bucket.sumInvalidatedNetPct) : 0 };
}

function addLevelOutcome(stats, item, outcome) {
  const bucket = (stats.level[item.key] ||= emptyLevelBucket());
  bucket.n += 1;
  if (outcome === 'target') {
    bucket.target += 1;
    bucket.sumTargetNetPct = round(bucket.sumTargetNetPct + ((item.target / item.price - 1) * 100 - SCOREBOARD_COST_PCT), 4);
  } else if (outcome === 'invalidated') {
    bucket.invalidated += 1;
    bucket.sumInvalidatedNetPct = round(bucket.sumInvalidatedNetPct + ((item.stop / item.price - 1) * 100 - SCOREBOARD_COST_PCT), 4);
  } else bucket.unresolved += 1;
}

export function scoreGroupForScore(score) {
  if (score === null || score === undefined || score === "") return null;
  const value = Number(score);
  if (!isNum(value)) return null;
  return SCOREBOARD_SCORE_GROUPS.find((group) => value >= group.min && value <= group.max)?.id || null;
}

export function normalizeScoreboard(value) {
  const base = { version: 1, updatedAt: null, pending: [], stats: emptyStats(), last: {}, recent: [] };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  for (const group of ["advice", "team", "score"]) {
    const source = value.stats && typeof value.stats[group] === "object" && value.stats[group] ? value.stats[group] : {};
    for (const [key, horizons] of Object.entries(source)) {
      const validKey = group === "advice" ? ADVICE_SET.has(key) : group === "score" ? SCORE_GROUP_SET.has(key) : TEAM_BY_ID.has(key);
      if (!validKey) continue;
      if (!horizons || typeof horizons !== "object") continue;
      for (const [horizonKey, bucket] of Object.entries(horizons)) {
        if (!HORIZON_SET.has(horizonKey)) continue;
        const clean = cleanBucket(bucket);
        if (!clean) continue;
        base.stats[group][key] ||= {};
        base.stats[group][key][horizonKey] = clean;
      }
    }
  }
  for (const [key, bucket] of Object.entries(value.stats?.level && typeof value.stats.level === "object" ? value.stats.level : {})) {
    if (!ADVICE_SET.has(key)) continue;
    const clean = cleanLevelBucket(bucket);
    if (clean) base.stats.level[key] = clean;
  }
  base.pending = (Array.isArray(value.pending) ? value.pending : []).map((item) => {
    if (!item || typeof item !== "object") return null;
    const group = item.group === "team" ? "team" : item.group === "advice" ? "advice" : null;
    const key = String(item.key || "");
    if (!group || (group === "advice" ? !ADVICE_SET.has(key) : !TEAM_BY_ID.has(key))) return null;
    const symbol = String(item.symbol || "").toUpperCase();
    const price = Number(item.price), at = Number(item.at);
    if (!SYMBOL.test(symbol) || !(price > 0) || !isNum(at)) return null;
    const direction = DIRECTIONS.has(item.direction) ? item.direction : "neutral";
    if (group === "team" && direction === "neutral") return null;
    const out = { group, key, symbol, direction, price, at, returns: cleanReturns(item.returns) };
    if (group === "advice" && isNum(Number(item.score))) out.score = Number(item.score);
    if (group === "advice" && SCORE_GROUP_SET.has(item.scoreGroup)) out.scoreGroup = item.scoreGroup;
    if (group === "advice") {
      const levels = cleanLevels(item, price);
      if (levels) { out.stop = levels.stop; out.target = levels.target; }
      if (levels && ["target", "invalidated"].includes(item.levelOutcome)) {
        out.levelOutcome = item.levelOutcome;
        if (isNum(Number(item.levelAt))) out.levelAt = Number(item.levelAt);
        if (isNum(Number(item.levelPrice))) out.levelPrice = Number(item.levelPrice);
        if (isNum(Number(item.levelReturnPct))) out.levelReturnPct = Number(item.levelReturnPct);
        out.levelRecorded = true;
      }
    }
    return out;
  }).filter(Boolean).slice(-SCOREBOARD_MAX_PENDING);
  for (const [signature, at] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (typeof signature === "string" && isNum(Number(at))) base.last[signature] = Number(at);
  }
  base.recent = (Array.isArray(value.recent) ? value.recent : []).map((item) => {
    if (!item || typeof item !== "object") return null;
    const group = item.group === "team" ? "team" : "advice";
    const key = String(item.key || "");
    if (group === "advice" ? !ADVICE_SET.has(key) : !TEAM_BY_ID.has(key)) return null;
    const symbol = String(item.symbol || "").toUpperCase();
    const at = Number(item.at);
    if (!SYMBOL.test(symbol) || !isNum(at)) return null;
    const out = { group, key, symbol, at, direction: DIRECTIONS.has(item.direction) ? item.direction : "neutral", returns: cleanReturns(item.returns) };
    if (group === "advice" && ["target", "invalidated"].includes(item.levelOutcome)) {
      out.levelOutcome = item.levelOutcome;
      if (isNum(Number(item.levelAt))) out.levelAt = Number(item.levelAt);
      if (isNum(Number(item.levelPrice))) out.levelPrice = Number(item.levelPrice);
      if (isNum(Number(item.levelReturnPct))) out.levelReturnPct = Number(item.levelReturnPct);
    }
    return out;
  }).filter(Boolean).slice(-SCOREBOARD_MAX_RECENT);
  return base;
}

function quoteMid(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  const mid = isNum(quote.mid) && quote.mid > 0 ? quote.mid
    : isNum(quote.price) && quote.price > 0 ? quote.price
    : isNum(bid) && bid > 0 && isNum(ask) && ask >= bid ? (bid + ask) / 2 : null;
  return mid === null ? null : round(mid, 8);
}

function hitFor(direction, returnPct) {
  if (direction === "up") return returnPct > 0;
  if (direction === "down") return returnPct < 0;
  return null;
}

function addToBucket(bucket, direction, returnPct) {
  bucket.n += 1;
  bucket.sumReturnPct = round((bucket.sumReturnPct || 0) + returnPct, 4);
  const netReturnPct = returnPct - SCOREBOARD_COST_PCT;
  bucket.sumNetPct = round((bucket.sumNetPct || 0) + netReturnPct, 4);
  const hit = hitFor(direction, returnPct);
  if (hit === true) bucket.good += 1;
  else if (hit === false) bucket.bad += 1;
  const netHit = hitFor(direction, netReturnPct);
  if (netHit === true) bucket.goodNet = (bucket.goodNet || 0) + 1;
  else if (netHit === false) bucket.badNet = (bucket.badNet || 0) + 1;
}

function addOutcome(stats, item, horizonKey, returnPct) {
  const bucket = (stats[item.group][item.key] ||= {})[horizonKey] ||= emptyBucket();
  addToBucket(bucket, item.direction, returnPct);
  if (item.group === "advice" && item.scoreGroup && SCORE_GROUP_SET.has(item.scoreGroup)) {
    const scoreBucket = (stats.score[item.scoreGroup] ||= {})[horizonKey] ||= emptyBucket();
    addToBucket(scoreBucket, item.direction, returnPct);
  }
}

// Resolve due horizons with fresh public quotes and capture new advice and team
// snapshots. A snapshot that stays the same is recorded again only after the
// repeat window, so a polling dashboard does not fill the observations.
export function updateScoreboard(previous, { advice = null, collaboration = null, quotes = new Map(), selected = null, now = Date.now() } = {}) {
  const base = normalizeScoreboard(previous);
  const pending = base.pending.map((item) => ({ ...item, returns: { ...item.returns } }));
  const stats = structuredClone(base.stats);
  const last = { ...base.last };
  const recent = [...base.recent];
  let changed = false, added = 0, resolved = 0;
  const remaining = [];

  for (const item of pending) {
    const exit = quoteMid(quotes, item.symbol);
    let itemChanged = false;
    for (const horizon of SCOREBOARD_HORIZONS) {
      if (item.returns[horizon.key] !== undefined || now < item.at + horizon.ms || exit === null) continue;
      const returnPct = round((exit / item.price - 1) * 100, 4);
      addOutcome(stats, item, horizon.key, returnPct);
      item.returns[horizon.key] = returnPct;
      itemChanged = true;
      resolved += 1;
    }
    if (item.group === "advice" && item.stop > 0 && item.target > 0 && !item.levelRecorded && exit !== null && now > item.at) {
      const outcome = exit >= item.target ? "target" : exit <= item.stop ? "invalidated" : null;
      if (outcome) {
        const levelPrice = outcome === "target" ? item.target : item.stop;
        item.levelOutcome = outcome; item.levelAt = now; item.levelPrice = levelPrice;
        item.levelReturnPct = round(((levelPrice / item.price - 1) * 100) - SCOREBOARD_COST_PCT, 4);
        item.levelRecorded = true; addLevelOutcome(stats, item, outcome); changed = true;
      }
    }
    if (itemChanged) changed = true;
    const complete = SCOREBOARD_HORIZONS.every((horizon) => item.returns[horizon.key] !== undefined);
    if (complete) {
      if (item.group === "advice" && item.stop > 0 && item.target > 0 && !item.levelRecorded) {
        addLevelOutcome(stats, item, "unresolved"); item.levelRecorded = true;
      }
      const recentItem = { group: item.group, key: item.key, symbol: item.symbol, direction: item.direction, at: item.at, returns: item.returns };
      if (item.levelOutcome) Object.assign(recentItem, { levelOutcome: item.levelOutcome, levelAt: item.levelAt, levelPrice: item.levelPrice, levelReturnPct: item.levelReturnPct });
      recent.push(recentItem);
      changed = true;
      continue;
    }
    if (now - item.at > SCOREBOARD_EXPIRE_MS) {
      if (item.group === "advice" && item.stop > 0 && item.target > 0 && !item.levelRecorded) addLevelOutcome(stats, item, "unresolved");
      changed = true; continue;
    }
    remaining.push(item);
  }

  const consider = (group, key, direction, symbol, score = null, levels = null) => {
    if (!SYMBOL.test(symbol) || remaining.length >= SCOREBOARD_MAX_PENDING) return;
    const signature = `${group}|${key}|${direction}|${symbol}`;
    if (isNum(last[signature]) && now - last[signature] < SCOREBOARD_REPEAT_MS) return;
    const price = quoteMid(quotes, symbol);
    if (price === null) return;
    last[signature] = now;
    const item = { group, key, symbol, direction, price, at: now, returns: {} };
    const scoreGroup = group === "advice" ? scoreGroupForScore(score) : null;
    if (scoreGroup) { item.score = Number(score); item.scoreGroup = scoreGroup; }
    if (group === "advice") {
      const clean = cleanLevels(levels, price);
      if (clean) { item.stop = clean.stop; item.target = clean.target; }
    }
    remaining.push(item);
    added += 1;
    changed = true;
  };

  const rows = [...(Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : []), ...(Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [])];
  for (const row of rows) {
    const key = String(row?.advice || "");
    const direction = DIRECTION_BY_ADVICE[key];
    if (!ADVICE_SET.has(key) || !direction) continue;
    consider("advice", key, direction, String(row.symbol || "").toUpperCase(), row.score, row.levels || null);
  }
  const focus = String(selected || advice?.symbol || "").toUpperCase();
  for (const team of Array.isArray(collaboration?.teams) ? collaboration.teams : []) {
    if (!TEAM_BY_ID.has(team?.id) || !focus) continue;
    const score = Number(team.score);
    const direction = score >= 55 ? "up" : score <= 45 ? "down" : "neutral";
    if (direction === "neutral") continue;
    consider("team", team.id, direction, focus);
  }

  const keptLast = Object.fromEntries(Object.entries(last).sort((a, b) => b[1] - a[1]).slice(0, 200));
  const scoreboard = {
    version: 1, updatedAt: changed ? now : base.updatedAt,
    pending: remaining.slice(-SCOREBOARD_MAX_PENDING), stats, last: keptLast, recent: recent.slice(-SCOREBOARD_MAX_RECENT)
  };
  return { scoreboard, changed, added, resolved };
}

function summarizeBucket(bucket) {
  if (!bucket?.n) return null;
  const decided = bucket.good + bucket.bad;
  return { n: bucket.n, meanPct: round(bucket.sumReturnPct / bucket.n, 2), good: bucket.good, bad: bucket.bad,
    decided, hitRate: decided > 0 ? round((bucket.good / decided) * 100, 1) : null };
}

function summarizeNetBucket(bucket) {
  if (!bucket?.n) return null;
  const good = bucket.goodNet || 0, bad = bucket.badNet || 0, decided = good + bad;
  return { n: bucket.n, meanPct: round(bucket.sumReturnPct / bucket.n, 2),
    meanNetPct: round((bucket.sumNetPct || 0) / bucket.n, 2),
    good, bad, decided, hitRate: decided > 0 ? round((good / decided) * 100, 1) : null };
}

function summarizeLevelBucket(bucket) {
  if (!bucket?.n) return { n: 0, target: 0, invalidated: 0, unresolved: 0, targetRatePct: null,
    avgTargetNetPct: null, avgInvalidatedNetPct: null };
  const decided = bucket.target + bucket.invalidated;
  return { n: bucket.n, target: bucket.target, invalidated: bucket.invalidated, unresolved: bucket.unresolved,
    targetRatePct: decided > 0 ? round((bucket.target / decided) * 100, 1) : null,
    avgTargetNetPct: bucket.target > 0 ? round(bucket.sumTargetNetPct / bucket.target, 2) : null,
    avgInvalidatedNetPct: bucket.invalidated > 0 ? round(bucket.sumInvalidatedNetPct / bucket.invalidated, 2) : null };
}

export function summarizeScoreboard(value) {
  const base = normalizeScoreboard(value);
  const horizonsFor = (group, key) => Object.fromEntries(SCOREBOARD_HORIZONS.map((horizon) =>
    [horizon.key, summarizeBucket(base.stats[group]?.[key]?.[horizon.key])]));
  const netHorizonsFor = (group, key) => Object.fromEntries(SCOREBOARD_HORIZONS.map((horizon) =>
    [horizon.key, summarizeNetBucket(base.stats[group]?.[key]?.[horizon.key])]));
  const advice = SCOREBOARD_ADVICE_KEYS.map((key) => ({ key, horizons: horizonsFor("advice", key) }));
  const teams = TEAMS.map((team) => ({ id: team.id, name: team.name, horizons: horizonsFor("team", team.id) }));
  const recent = [...base.recent].reverse().map((item) => ({
    group: item.group, key: item.key, label: item.group === "team" ? TEAM_BY_ID.get(item.key)?.name || item.key : item.key,
    symbol: item.symbol, direction: item.direction, at: item.at, returns: { ...item.returns }
  }));
  return {
    updatedAt: base.updatedAt, pending: base.pending.length,
    horizons: SCOREBOARD_HORIZONS.map(({ key, label, ms }) => ({ key, label, ms })),
    advice, teams, recent,
    costPct: SCOREBOARD_COST_PCT,
    net: {
      advice: SCOREBOARD_ADVICE_KEYS.map((key) => ({ key, horizons: netHorizonsFor("advice", key) })),
      teams: TEAMS.map((team) => ({ id: team.id, name: team.name, horizons: netHorizonsFor("team", team.id) }))
    },
    calibration: SCOREBOARD_SCORE_GROUPS.map((group) => ({ ...group,
      horizons: Object.fromEntries(SCOREBOARD_HORIZONS.map((horizon) =>
        [horizon.key, summarizeNetBucket(base.stats.score?.[group.id]?.[horizon.key])])) })),
    calibrationNote: `Netto na ${String(SCOREBOARD_COST_PCT).replace(".", ",")}% retourkosten (0,25% per kant). De scoregroepen tonen of hogere adviesscores vaker en meer netto opleveren.`,
    levels: {
      advice: SCOREBOARD_ADVICE_KEYS.map((key) => ({ key, ...summarizeLevelBucket(base.stats.level?.[key]) })),
      pending: base.pending.filter((item) => item.group === "advice" && item.stop > 0 && item.target > 0).length,
      note: "Meet per advies welk niveau eerst werd geraakt: het koersdoel of de ongeldigheidsgrens (stop). Netto na retourkosten."
    }
  };
}
