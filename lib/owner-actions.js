// Extra bevestiging, actielogboek en begrensde live-instellingen voor
// gevaarlijke eigenaarshandelingen. Dit is geen orderlaag: het beschermt alleen
// de bediening en legt vast wie wat wanneer deed.
export const OWNER_ACTIONS_MAX = 100;
export const OWNER_ACTION_PHRASES = Object.freeze({
  emergency_exit: "NOODUITSTAP",
  recover_order: "ORDER HERSTELLEN",
  live_start: "ACTIEF HANDELEN",
  live_limits: "GRENZEN WIJZIGEN",
  promote_trial: "PROEFWINNAAR PROMOTEN"
});
const LIMIT_KEYS = Object.freeze({
  maxOrderEur: { min: 0, exclusiveMin: true, integer: false },
  dailyLossEur: { min: 0, exclusiveMin: true, integer: false },
  maxRiskEur: { min: 0, exclusiveMin: true, integer: false },
  maxExposureEur: { min: 0, exclusiveMin: true, integer: false },
  maxConsecutiveLosses: { min: 1, exclusiveMin: false, integer: true },
  recoveryPauseHours: { min: 0, exclusiveMin: false, integer: false },
  dailyLossPct: { min: 0, max: 1, exclusiveMin: true, integer: false },
  weeklyLossPct: { min: 0, max: 1, exclusiveMin: true, integer: false },
  totalLossPct: { min: 0, max: 1, exclusiveMin: true, integer: false },
  riskPerTradePct: { min: 0, max: 1, exclusiveMin: true, integer: false },
  maxExposurePct: { min: 0, max: 1, exclusiveMin: true, integer: false }
});
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const cleanText = (value, limit = 80) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};

export function stepUpPhrase(action) {
  return OWNER_ACTION_PHRASES[action] || null;
}

// Controleert de getypte bevestigingszin. Een onbekende actie vraagt geen zin.
export function checkStepUp(action, body = {}) {
  const expected = stepUpPhrase(action);
  const provided = String(body?.phrase ?? body?.confirmPhrase ?? "").trim().toUpperCase();
  if (!expected) return { required: false, ok: true, expected: null, provided };
  return { required: true, ok: provided === expected, expected, provided };
}

export function originFromRequest(request) {
  const forwarded = String(request?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const real = String(request?.headers?.["x-real-ip"] || "").trim();
  const value = forwarded || real || "onbekend";
  return value.slice(0, 64);
}

function cleanAction(raw) {
  if (!raw || typeof raw !== "object") return null;
  const at = Number(raw.at);
  const action = cleanText(raw.action, 40);
  if (!Number.isFinite(at) || !action) return null;
  return { at, action, ok: raw.ok === true, detail: cleanText(raw.detail, 200), origin: cleanText(raw.origin, 64) };
}

export function normalizeOwnerActions(value) {
  return (Array.isArray(value) ? value : []).map(cleanAction).filter(Boolean).slice(-OWNER_ACTIONS_MAX);
}

export function recordOwnerAction(state, entry, now = Date.now()) {
  if (!state || typeof state !== "object") return state;
  const list = normalizeOwnerActions(state.ownerActions);
  const clean = cleanAction({ at: Number.isFinite(entry?.at) ? entry.at : now, action: entry?.action,
    ok: entry?.ok === true, detail: entry?.detail, origin: entry?.origin });
  if (clean) list.push(clean);
  state.ownerActions = list.slice(-OWNER_ACTIONS_MAX);
  return state;
}

export function summarizeOwnerActions(state, { limit = 12 } = {}) {
  const all = normalizeOwnerActions(state?.ownerActions);
  const max = Math.max(1, Math.min(OWNER_ACTIONS_MAX, Math.floor(Number(limit) || 12)));
  const items = all.slice(-max).reverse();
  return {
    items, total: all.length, lastAt: all.at(-1)?.at ?? null,
    note: "Laatste eigenaarsacties met tijd, resultaat en herkomst. Het logboek bewaart maximaal 100 regels."
  };
}

// Begrensde live-instellingen vanuit het dashboard. Percentages zijn fracties
// (0,1 = 10%), gelijk aan de waarden die liveCaps gebruikt.
export function liveLimitsFromBody(body = {}, previous = null) {
  const source = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
  const base = {};
  for (const key of Object.keys(LIMIT_KEYS)) {
    const value = source[key];
    if (isNum(value)) base[key] = value;
  }
  const rejected = [];
  if (body?.reset === true) {
    const changed = Object.keys(base).length > 0;
    return { limits: {}, changed, rejected };
  }
  const next = { ...base };
  const patch = body && typeof body === "object" ? body : {};
  for (const [key, rawValue] of Object.entries(patch)) {
    if (key === "reset" || key === "action" || key === "phrase") continue;
    const rule = LIMIT_KEYS[key];
    if (!rule) { rejected.push({ key, reason: "onbekende_instelling" }); continue; }
    const value = typeof rawValue === "string" && rawValue.trim() !== "" ? Number(rawValue) : rawValue;
    if (rawValue === null || rawValue === "" || !isNum(value)) { rejected.push({ key, reason: "geen_getal" }); continue; }
    if (rule.integer && !Number.isInteger(value)) { rejected.push({ key, reason: "geheel_getal_nodig" }); continue; }
    if (value < rule.min || (rule.exclusiveMin && value <= rule.min)) { rejected.push({ key, reason: "te_laag" }); continue; }
    if (isNum(rule.max) && value > rule.max) { rejected.push({ key, reason: "te_hoog" }); continue; }
    next[key] = value;
  }
  const changed = JSON.stringify(base) !== JSON.stringify(next);
  return { limits: next, changed, rejected };
}
