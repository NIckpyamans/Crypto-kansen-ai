// Pin the exact rules of the paperbot and the shadow portfolios. When a rule
// constant changes, a new sealed version is recorded and the old one stays in
// the short history. This closes the learning loop without hiding older results.
import { SHADOW_PORTFOLIOS } from "./shadow-portfolios.js";
import { ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { EXECUTION_COST_RATE, MAX_POSITION_HOURS, MAX_RISK_RATE, MIN_NET_PROFIT_EUR, PAPER_BUDGET_EUR } from "./config.js";
import { REGIE_DEFAULT_STOP_PCT, REGIE_DEFAULT_TARGET_PCT, REGIE_MAX_HOLD_MS, REGIE_MAX_POSITIONS, REGIE_RISK_LIMIT_PCT, REGIE_RULE } from "./regie-portfolio.js";
import { PRIMARY_TEST } from "./strategy-leaderboard.js";

export const RULE_VERSION_ID = "rules-shadow-v7-paper-regie-1";

const clean = (value) => String(value ?? "").trim().slice(0, 180);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

// Small deterministic FNV-1a hash: enough to notice a rule change without crypto.
export function ruleFingerprint(value) {
  const text = stable(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function buildRuleSnapshot() {
  const paper = {
    entryRuleVersion: ENTRY_RULE_VERSION, budgetEur: PAPER_BUDGET_EUR, costRate: EXECUTION_COST_RATE,
    riskRate: MAX_RISK_RATE, maxPositionHours: MAX_POSITION_HOURS, minNetProfitEur: MIN_NET_PROFIT_EUR
  };
  const variants = SHADOW_PORTFOLIOS.map((def) => {
    const rule = {
      engine: def.engine, riskPct: def.riskPct, maxDailyLoss: def.maxDailyLoss ?? null,
      maxTotalLoss: def.maxTotalLoss ?? null, maxAllocationPct: def.maxAllocationPct ?? null,
      stopMode: def.stopMode ?? "fixed", trailPct: def.trailPct ?? null, regimeFilter: def.regimeFilter ?? null,
      trendBreakMinHoldMs: def.trendBreakMinHoldMs ?? null
    };
    if (def.entryOptions) rule.entryFilter = {
      requireHour: def.entryOptions.requireHour !== false,
      requireSlowTrend: def.entryOptions.requireSlowTrend !== false,
      minRelativeVolume: def.entryOptions.minRelativeVolume ?? 1.5
    };
    return { id: def.id, name: def.name, rule: def.rule, engine: def.engine, fingerprint: ruleFingerprint(rule) };
  });
  const regie = { rule: REGIE_RULE, maxPositions: REGIE_MAX_POSITIONS, riskLimitPct: REGIE_RISK_LIMIT_PCT * 100,
    maxHoldHours: REGIE_MAX_HOLD_MS / 3600000, feeRate: EXECUTION_COST_RATE,
    defaultStopPct: REGIE_DEFAULT_STOP_PCT * 100, defaultTargetPct: REGIE_DEFAULT_TARGET_PCT * 100 };
  const validation = { primaryTestId: PRIMARY_TEST.id, hypothesis: PRIMARY_TEST.hypothesis,
    minTrades: PRIMARY_TEST.minTrades, extraCostRate: PRIMARY_TEST.extraCostRate,
    confidencePct: PRIMARY_TEST.confidencePct, role: PRIMARY_TEST.role, rule: PRIMARY_TEST.rule };
  const snapshot = { id: RULE_VERSION_ID, paper: { ...paper, fingerprint: ruleFingerprint(paper) },
    regie: { ...regie, fingerprint: ruleFingerprint(regie) }, validation, variants };
  return { ...snapshot, fingerprint: ruleFingerprint({ paper: snapshot.paper.fingerprint,
    regie: snapshot.regie.fingerprint, validation, variants: variants.map((v) => v.fingerprint) }) };
}

export function normalizeRuleVersions(value) {
  const base = { version: 1, current: null, history: [] };
  if (!value || typeof value !== "object") return base;
  const current = value.current;
  if (current && typeof current === "object" && clean(current.id)) {
    const paper = current.paper && typeof current.paper === "object" ? { ...current.paper } : null;
    const regie = current.regie && typeof current.regie === "object"
      ? { ...current.regie, rule: clean(current.regie.rule), fingerprint: clean(current.regie.fingerprint) } : null;
    const variants = Array.isArray(current.variants) ? current.variants.filter((item) => item && clean(item.id)).map((item) => ({
      id: clean(item.id), name: clean(item.name), rule: clean(item.rule), engine: clean(item.engine),
      fingerprint: clean(item.fingerprint)
    })).slice(0, 20) : [];
    const validation = current.validation && typeof current.validation === "object"
      ? { primaryTestId: clean(current.validation.primaryTestId), hypothesis: clean(current.validation.hypothesis),
        minTrades: Number(current.validation.minTrades) || null, extraCostRate: isNum(current.validation.extraCostRate) ? current.validation.extraCostRate : null,
        confidencePct: Number(current.validation.confidencePct) || null, role: clean(current.validation.role),
        rule: clean(current.validation.rule) } : null;
    base.current = { id: clean(current.id), fingerprint: clean(current.fingerprint), since: isNum(current.since) ? current.since : null,
      locked: current.locked !== false, paper, regie, validation, variants };
  }
  base.history = (Array.isArray(value.history) ? value.history : []).filter((item) => item && clean(item.id)).map((item) => ({
    id: clean(item.id), fingerprint: clean(item.fingerprint), since: isNum(item.since) ? item.since : null,
    replacedAt: isNum(item.replacedAt) ? item.replacedAt : null
  })).slice(-10);
  return base;
}

export function updateRuleVersions(previous, now = Date.now()) {
  const base = normalizeRuleVersions(previous);
  const snapshot = buildRuleSnapshot();
  if (base.current && base.current.id === snapshot.id && base.current.fingerprint === snapshot.fingerprint) {
    return { ruleVersions: base, changed: false };
  }
  const next = {
    version: 1,
    current: { ...snapshot, since: now, locked: true },
    history: base.current
      ? [...base.history, { id: base.current.id, fingerprint: base.current.fingerprint, since: base.current.since, replacedAt: now }].slice(-10)
      : base.history
  };
  return { ruleVersions: next, changed: true };
}

export function summarizeRuleVersions(value, now = Date.now()) {
  const base = normalizeRuleVersions(value);
  if (!base.current) {
    return { id: RULE_VERSION_ID, since: null, ageDays: null, locked: false, changedSincePinned: true, paper: null,
      regie: null, validation: null, variants: [], history: [], note: "Regelversies worden bij de eerste minuutcyclus vastgezet." };
  }
  const snapshot = buildRuleSnapshot();
  const drift = base.current.fingerprint !== snapshot.fingerprint;
  const ageDays = base.current.since ? Math.max(0, Math.round((now - base.current.since) / 86400000 * 10) / 10) : null;
  return {
    id: base.current.id, fingerprint: base.current.fingerprint, since: base.current.since, ageDays, locked: base.current.locked,
    changedSincePinned: drift, paper: base.current.paper, regie: base.current.regie || null,
    validation: base.current.validation || null, variants: base.current.variants, history: base.history,
    note: drift ? "De regels in de code wijken af van de vastgezette versie; de volgende cyclus legt een nieuwe versie vast."
      : "De paperbot en alle proefportfolio's gebruiken vaste, vastgezette regelversies."
  };
}
