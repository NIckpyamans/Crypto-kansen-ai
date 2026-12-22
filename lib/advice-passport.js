// Compact adviespaspoort: bewaart per advies waarom het tot stand kwam en wat
// er veranderde sinds de vorige versie. Alleen-lezen bewijs voor de eigenaar;
// dit plaatst geen order en wijzigt geen botregel.
export const ADVICE_PASSPORT_VERSION = 1;
export const ADVICE_PASSPORT_MAX_ITEMS = 80;
export const ADVICE_PASSPORT_MAX_AGE_MS = 7 * 24 * 3600000;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, limit = 120) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};
const when = (value) => {
  if (isNum(value)) return value;
  if (typeof value === "string" && value.trim()) { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; }
  return null;
};
const numOrNull = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;

function normalizeLevels(value) {
  const levels = value && typeof value === "object" ? value : {};
  return {
    entry: numOrNull(levels.entry), entryLow: numOrNull(levels.entryLow),
    stop: numOrNull(levels.stop), target: numOrNull(levels.target),
    source: clean(levels.source, 80), expiresAt: when(levels.expiresAt) ?? null
  };
}

function normalizeCosts(value) {
  const costs = value && typeof value === "object" ? value : {};
  return {
    entrySlippagePct: round(Number(costs.entrySlippagePct), 4),
    exitSlippagePct: round(Number(costs.exitSlippagePct), 4),
    totalCostPct: round(Number(costs.totalCostPct ?? costs.costPct), 4),
    breakEvenMovePct: round(Number(costs.breakEvenMovePct), 4)
  };
}

function normalizeVotes(list) {
  return (Array.isArray(list) ? list : []).filter((vote) => vote && (vote.id || vote.name)).slice(0, 12).map((vote) => ({
    id: clean(vote.id, 24) || "?", name: clean(vote.name, 24) || clean(vote.id, 24) || "?",
    contribution: clean(vote.contribution, 24) || "wacht", stance: clean(vote.stance, 24) || null,
    status: clean(vote.status, 32) || null, verdict: clean(vote.verdict, 32) || null
  }));
}

function normalizeChanges(list) {
  return (Array.isArray(list) ? list : []).filter((change) => change && change.field).slice(0, 12).map((change) => ({
    field: clean(change.field, 40), label: clean(change.label, 60) || clean(change.field, 40),
    before: change.before === undefined ? null : (typeof change.before === "object" ? JSON.stringify(change.before).slice(0, 120) : change.before),
    after: change.after === undefined ? null : (typeof change.after === "object" ? JSON.stringify(change.after).slice(0, 120) : change.after)
  }));
}

function normalizeItem(item) {
  if (!item || typeof item !== "object" || !item.symbol || !item.side) return null;
  const at = when(item.at);
  if (at === null) return null;
  const side = item.side === "sell" ? "sell" : "buy";
  return {
    key: clean(item.key, 40) || `${String(item.symbol).toUpperCase()}|${side}`,
    symbol: String(item.symbol).toUpperCase().slice(0, 15), side, at,
    advice: clean(item.advice, 32) || "WACHT", verdict: clean(item.verdict, 32) || clean(item.advice, 32) || "WACHT",
    score: isNum(Number(item.score)) ? Math.round(Number(item.score)) : null,
    confidence: isNum(Number(item.confidence)) ? Math.round(Number(item.confidence)) : null,
    regime: clean(item.regime, 20) || "unknown",
    dataTrust: { status: clean(item.dataTrust?.status, 20) || "onbekend", score: isNum(Number(item.dataTrust?.score)) ? Number(item.dataTrust.score) : null },
    costs: normalizeCosts(item.costs), levels: normalizeLevels(item.levels),
    invalidation: clean(item.invalidation, 180) || "Geen ongeldigheidsvoorwaarde vastgelegd.",
    expiry: when(item.expiry),
    botVotes: normalizeVotes(item.botVotes),
    blocker: item.blocker && typeof item.blocker === "object"
      ? { code: clean(item.blocker.code, 40) || null, label: clean(item.blocker.label, 80) || null }
      : null,
    changes: normalizeChanges(item.changes), summary: clean(item.summary, 200) || null
  };
}

export function normalizeAdvicePassports(value) {
  const source = value && typeof value === "object" ? value : {};
  const rawItems = Array.isArray(source.items) ? source.items : [];
  const items = rawItems.map(normalizeItem).filter(Boolean).slice(-ADVICE_PASSPORT_MAX_ITEMS);
  return {
    version: ADVICE_PASSPORT_VERSION,
    updatedAt: isNum(Number(source.updatedAt)) ? Number(source.updatedAt) : null,
    items
  };
}

function snapshotFor(row, { advice, agents, dataTrust, depthCost, contextRegime, now }) {
  const levels = normalizeLevels(row.levels);
  const entry = levels.entry ?? positive(row.price);
  const side = row.side === "sell" ? "sell" : "buy";
  const inputs = Array.isArray(advice?.inputs) ? advice.inputs : [];
  const agentById = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent?.id, agent]));
  const botVotes = (inputs.length ? inputs : [...agentById.values()]).slice(0, 12).map((input) => ({
    id: input?.id || "?", name: input?.name || agentById.get(input?.id)?.name || input?.id || "?",
    contribution: input?.contribution || "wacht", stance: input?.stance || null,
    status: input?.status || agentById.get(input?.id)?.status || null,
    verdict: input?.verdict || agentById.get(input?.id)?.verdict || null
  }));
  const validity = levels.stop && levels.target && entry && levels.stop < entry && entry < levels.target
    ? `Vervalt bij breek onder stop ${levels.stop} of als de setup zijn bevestiging verliest.`
    : "Geen volledige niveaus; het advies vervalt bij nieuwe marktdata.";
  const invalidation = side === "sell"
    ? (levels.stop || levels.target ? `Sluit volgens EXIT bij stop ${levels.stop ?? "—"} of doel ${levels.target ?? "—"}.` : "Sluit volgens de vaste EXIT-regel (stop, doel, trendbreuk of 72 uur).")
    : validity;
  const expiry = when(levels.expiresAt) ?? when(row.expiresAt) ?? when(advice?.expiresAt) ?? null;
  const blocker = row.blocker && typeof row.blocker === "object"
    ? { code: clean(row.blocker.code, 40) || null, label: clean(row.blocker.label, 80) || null } : null;
  const reason = clean(row.reason || advice?.headline, 200);
  return {
    key: `${String(row.symbol || "").toUpperCase()}|${side}`, symbol: String(row.symbol || "").toUpperCase(), side, at: now,
    advice: clean(row.advice, 32) || "WACHT", verdict: clean(row.advice, 32) || "WACHT",
    score: isNum(Number(row.score)) ? Math.round(Number(row.score)) : null,
    confidence: isNum(Number(row.confidence)) ? Math.round(Number(row.confidence)) : null,
    regime: clean(contextRegime, 20) || "unknown",
    dataTrust: { status: clean(dataTrust?.status, 20) || "onbekend", score: isNum(Number(dataTrust?.score)) ? Number(dataTrust.score) : null },
    costs: normalizeCosts(depthCost || {}),
    levels, invalidation, expiry, botVotes, blocker, changes: [],
    summary: reason
  };
}

function sameValue(field, before, after) {
  if (field === "score") return !(isNum(before) && isNum(after) && Math.abs(before - after) >= 5);
  if (typeof before === "number" || typeof after === "number") {
    if (!isNum(before) || !isNum(after)) return before === after;
    return Math.abs(before - after) <= 1e-9;
  }
  return (before ?? null) === (after ?? null);
}

function diffSnapshots(previous, next) {
  const fields = [
    ["advice", "Advies"], ["regime", "Marktregime"], ["score", "Advieskracht"],
    ["entry", "Instap"], ["stop", "Stop"], ["target", "Doel"],
    ["dataTrust", "Datapoort"], ["blocker", "Belangrijkste blokkade"], ["invalidation", "Ongeldigheidsvoorwaarde"]
  ];
  const get = (snapshot, field) => {
    if (field === "entry" || field === "stop" || field === "target") return snapshot.levels?.[field] ?? null;
    if (field === "dataTrust") return snapshot.dataTrust?.status ?? null;
    if (field === "blocker") return snapshot.blocker?.label || snapshot.blocker?.code || null;
    return snapshot[field] ?? null;
  };
  const changes = [];
  for (const [field, label] of fields) {
    const before = get(previous, field), after = get(next, field);
    if (!sameValue(field, before, after)) {
      changes.push({ field, label, before: before ?? null, after: after ?? null });
    }
  }
  return changes;
}

function changeSummary(changes) {
  if (!changes.length) return "Eerste paspoort voor dit advies.";
  return changes.map((change) => `${change.label}: ${change.before ?? "—"} → ${change.after ?? "—"}`).join(" · ").slice(0, 200);
}

// Voegt alleen een nieuw paspoort toe bij de eerste keer of bij een echte
// wijziging. Zo blijft de opslag compact en telt een prijstik niet als wijziging.
export function updateAdvicePassports(previous, { advice = null, agents = [], dataTrust = null, depthCost = null,
  contextRegime = "unknown", now = Date.now() } = {}) {
  const base = normalizeAdvicePassports(previous);
  const rows = [...(Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : []),
    ...(Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [])].filter((row) => row?.symbol);
  let items = base.items.map((item) => ({ ...item }));
  let changed = false;
  let snapshots = 0;
  for (const row of rows) {
    const next = snapshotFor(row, { advice, agents, dataTrust, depthCost, contextRegime, now });
    const lastIndex = items.findLastIndex((item) => item.key === next.key);
    const last = lastIndex >= 0 ? items[lastIndex] : null;
    const changes = last ? diffSnapshots(last, next) : [];
    if (last && !changes.length) continue;
    next.changes = changes;
    next.summary = changeSummary(changes);
    items.push(next);
    snapshots += 1;
    changed = true;
  }
  items = items.filter((item) => now - item.at <= ADVICE_PASSPORT_MAX_AGE_MS).slice(-ADVICE_PASSPORT_MAX_ITEMS);
  const passports = { version: ADVICE_PASSPORT_VERSION, updatedAt: changed ? now : base.updatedAt, items };
  return { passports, changed, snapshots };
}

export function summarizeAdvicePassports(value, { now = Date.now(), limit = 8 } = {}) {
  const base = normalizeAdvicePassports(value);
  const items = base.items.filter((item) => now - item.at <= ADVICE_PASSPORT_MAX_AGE_MS);
  const latestByKey = new Map();
  for (const item of items) latestByKey.set(item.key, item);
  const latest = [...latestByKey.values()].sort((a, b) => b.at - a.at);
  const recentChanges = items.filter((item) => item.changes.length > 0).slice().reverse().slice(0, Math.max(1, limit));
  const withChanges = recentChanges.length;
  return {
    version: ADVICE_PASSPORT_VERSION, updatedAt: base.updatedAt,
    items: latest.slice(0, Math.max(1, limit)), recentChanges,
    total: items.length, changedCount: withChanges,
    note: "Alleen-lezen adviespaspoort: momentopname van stemmen, regime, datapoort, kosten en niveaus. Een wijziging wordt alleen vastgelegd bij een ander advies, andere niveaus of een duidelijk andere invoer."
  };
}
