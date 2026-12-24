// Veilige proefoverdracht: een proefwinnaar gaat eerst naar een aparte
// papierfase met eigen meting. Deze module is puur en verandert nooit de
// officiële paperregels of livehandel. De eigenaar bevestigt met een vaste zin.
import { PROMOTION_MIN_TRADES } from "./trial-promotion.js";

export const PROMOTION_PLAN_VERSION = 2;
export const PROMOTION_MIN_DAYS = 7;
export const PROMOTION_PLAN_PHRASE = "PROEFWINNAAR PROMOTEN";
export const PROMOTION_PLAN_STATUSES = Object.freeze(["paper_transition", "ready_for_review", "stopped"]);
const PLAN_NOTE_MAX = 240;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const text = (value, limit = 160) => {
  const out = String(value ?? "").trim();
  return out ? out.slice(0, limit) : null;
};
const phraseOk = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase() === PROMOTION_PLAN_PHRASE;
const live = (state) => state?.tradingMode === "live" || state?.mode === "live" || state?.live?.enabled === true;

export function normalizePromotionPlan(value) {
  const base = {
    version: PROMOTION_PLAN_VERSION, active: false, candidateId: null, candidateName: null,
    startedAt: null, status: "stopped", baselineClosedCount: 0, tradesSinceStart: 0,
    netSinceStartEur: 0, netPctSinceStart: null, readyAt: null, note: null
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return base;
  const candidateId = text(value.candidateId, 80);
  const startedAt = isNum(Number(value.startedAt)) && Number(value.startedAt) > 0 ? Number(value.startedAt) : null;
  const status = PROMOTION_PLAN_STATUSES.includes(value.status) ? value.status : "stopped";
  const trades = Math.max(0, Math.floor(Number(value.tradesSinceStart) || 0));
  const baseline = Math.max(0, Math.floor(Number(value.baselineClosedCount) || 0));
  const net = isNum(Number(value.netSinceStartEur)) ? Number(value.netSinceStartEur) : 0;
  const pct = value.netPctSinceStart === null || value.netPctSinceStart === undefined || value.netPctSinceStart === ""
    ? null : (isNum(Number(value.netPctSinceStart)) ? round(Number(value.netPctSinceStart), 2) : null);
  const readyAt = isNum(Number(value.readyAt)) && Number(value.readyAt) > 0 ? Number(value.readyAt) : null;
  const usable = Boolean(candidateId && startedAt);
  return {
    version: PROMOTION_PLAN_VERSION, active: status === "paper_transition" && usable,
    candidateId, candidateName: text(value.candidateName, 80) || candidateId, startedAt,
    status: usable ? status : "stopped", baselineClosedCount: baseline, tradesSinceStart: trades,
    netSinceStartEur: round(net, 4) ?? 0, netPctSinceStart: pct,
    readyAt: status === "ready_for_review" ? readyAt : null,
    note: text(value.note, PLAN_NOTE_MAX)
  };
}

function closedEvents(ledger, startedAt = null, now = null) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  return events.filter((event) => event?.type === "closed" && isNum(Number(event.at))
    && (startedAt === null || Number(event.at) >= startedAt)
    && (now === null || Number(event.at) <= now));
}

function candidateRows(trialPromotion) {
  return (Array.isArray(trialPromotion?.items) ? trialPromotion.items : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id ?? item.name ?? "onbekend"), name: String(item.name ?? item.id ?? "onbekend"),
      kind: item.kind === "shadow" ? "shadow" : "experiment", verdict: String(item.verdict || "onbeslist"),
      tradesCount: Math.max(0, Number(item.tradesCount) || 0), netPnl: round(Number(item.netPnl), 2),
      reasons: (Array.isArray(item.reasons) ? item.reasons : []).map((row) => String(row)).slice(0, 6),
      ready: item.verdict === "promoot_kandidaat"
    }));
}

function pickCandidate({ rows, plan }) {
  if (plan.candidateId) {
    const existing = rows.find((row) => row.id === plan.candidateId);
    if (existing) return existing;
    if (plan.active || plan.status === "ready_for_review") {
      return { id: plan.candidateId, name: plan.candidateName || plan.candidateId, kind: "onbekend",
        verdict: "onbeslist", tradesCount: 0, netPnl: null, reasons: ["Kandidaat staat niet meer in de huidige proeflijst."], ready: false };
    }
  }
  return rows.find((row) => row.ready) || null;
}

export function buildPromotionPlan({ trialPromotion = null, ledger = null, promotionPlan = null, now = Date.now() } = {}) {
  const plan = normalizePromotionPlan(promotionPlan ?? ledger?.promotionPlan);
  const rows = candidateRows(trialPromotion);
  const candidate = pickCandidate({ rows, plan });
  const inLive = live(ledger);
  const blockers = [];
  if (inLive) blockers.push("Livehandel staat aan; een proefoverdracht kan alleen in papierstand.");
  if (!rows.length) blockers.push("Nog geen proefportfolio's om te beoordelen.");
  else if (!candidate) blockers.push("Geen proefwinnaar met verdict promoot_kandidaat; de vaste promotieregel is nog niet gehaald.");
  else if (!candidate.ready) blockers.push(`Kandidaat ${candidate.name} is nog niet klaar volgens de vaste promotieregel.`);
  if (plan.active) blockers.push(`Er loopt al een proefoverdracht voor ${plan.candidateName || plan.candidateId}.`);
  const candidateReady = Boolean(candidate?.ready);
  const ready = candidateReady && !plan.active && !inLive;
  const steps = [
    { label: "Vaste promotieregel gehaald", done: candidateReady,
      detail: candidateReady ? `${candidate.name}: alle vaste criteria zijn gehaald.`
        : candidate ? `${candidate.name}: ${candidate.reasons[0] || "niet alle criteria zijn gehaald."}`
          : "Nog geen beoordeelde proefportfolio." },
    { label: "Alleen papierhandel", done: !inLive,
      detail: inLive ? "Livehandel staat aan; eerst naar papier." : "Livehandel is uitgesloten; er wordt geen echte order geplaatst." },
    { label: "Eigenaarsbevestiging", done: plan.active || plan.status === "ready_for_review",
      detail: `Vaste zin: ${PROMOTION_PLAN_PHRASE}. De officiële paperregels blijven ongewijzigd.` },
    { label: `${PROMOTION_MIN_TRADES} nieuwe papertrades meten`, done: plan.tradesSinceStart >= PROMOTION_MIN_TRADES,
      detail: `${plan.tradesSinceStart}/${PROMOTION_MIN_TRADES} afgesloten papertrades sinds start${plan.active || plan.startedAt ? `, netto €${round(plan.netSinceStartEur, 2) ?? 0}` : ""}.` },
    { label: `Minimaal ${PROMOTION_MIN_DAYS} dagen meten`, done: plan.startedAt !== null && (now - plan.startedAt) >= PROMOTION_MIN_DAYS * 86400000,
      detail: plan.startedAt ? `${Math.max(0, Math.floor((now - plan.startedAt) / 86400000))} van ${PROMOTION_MIN_DAYS} dagen sinds start.` : "Nog geen starttijd." },
    { label: "Klaar voor eigenaarsreview", done: plan.status === "ready_for_review",
      detail: plan.status === "ready_for_review" ? "Positief na de proefperiode; de eigenaar beslist, er wijzigt niets automatisch."
        : `De proefoverdracht gaat pas naar review bij ${PROMOTION_MIN_TRADES} trades, ${PROMOTION_MIN_DAYS} dagen en positief netto resultaat.` }
  ];
  const summary = inLive ? "Proefoverdracht geblokkeerd: livehandel staat aan."
    : plan.active ? `Proefoverdracht ${plan.candidateName || plan.candidateId}: ${plan.tradesSinceStart}/${PROMOTION_MIN_TRADES} papertrades, netto €${round(plan.netSinceStartEur, 2) ?? 0}.`
      : plan.status === "ready_for_review" ? `Proefoverdracht ${plan.candidateName || plan.candidateId} is klaar voor eigenaarsreview; er is niets automatisch aangepast.`
        : ready ? `${candidate.name} is klaar voor een veilige proefoverdracht naar de paperfase.`
          : rows.length ? "Nog geen proefwinnaar klaar voor de paperfase." : "Nog geen proefportfolio's om te beoordelen.";
  return {
    version: PROMOTION_PLAN_VERSION, generatedAt: now, ready, candidate,
    items: rows.map((row) => ({ ...row, selected: row.id === candidate?.id })), steps, blockers,
    summary, plan, phrase: PROMOTION_PLAN_PHRASE, minTrades: PROMOTION_MIN_TRADES, minDays: PROMOTION_MIN_DAYS,
    requiresApproval: true, liveAllowed: false, autoRuleChange: false,
    note: "Veilige proefoverdracht: de winnaar krijgt eerst een aparte papieren meetfase. De hoofdbot en officiële regels wijzigen nooit automatisch en livehandel is uitgesloten."
  };
}

export function startPromotionPlan({ state = null, trialPromotion = null, candidateId = null, phrase = "", confirm = false, now = Date.now() } = {}) {
  const current = normalizePromotionPlan(state?.promotionPlan);
  const rows = candidateRows(trialPromotion);
  const wantedId = text(candidateId, 80);
  const found = wantedId ? rows.find((row) => row.id === wantedId) || null : null;
  const blockers = [];
  if (!state || typeof state !== "object") blockers.push("state_missing");
  if (live(state)) blockers.push("live_mode");
  if (confirm !== true) blockers.push("confirm_required");
  if (!phraseOk(phrase)) blockers.push("phrase_required");
  if (!found) blockers.push("candidate_not_found");
  else if (!found.ready) blockers.push("candidate_not_ready");
  if (current.active) blockers.push("plan_active");
  const errors = {
    state_missing: "De paperstand ontbreekt.", live_mode: "Proefoverdracht kan alleen in papierstand.",
    confirm_required: "Bevestiging ontbreekt.", phrase_required: `Typ de vaste zin: ${PROMOTION_PLAN_PHRASE}.`,
    candidate_not_found: "Kies een bestaande proefkandidaat.", candidate_not_ready: "Deze kandidaat is nog niet klaar volgens de vaste promotieregel.",
    plan_active: "Er loopt al een proefoverdracht."
  };
  if (blockers.length) {
    return { ok: false, plan: current, candidate: found, blockers, error: blockers[0],
      message: errors[blockers[0]] || "Proefoverdracht niet gestart." };
  }
  const baselineClosedCount = closedEvents(state, null, now).length;
  const plan = normalizePromotionPlan({
    version: PROMOTION_PLAN_VERSION, active: true, candidateId: found.id, candidateName: found.name,
    startedAt: now, status: "paper_transition", baselineClosedCount, tradesSinceStart: 0,
    netSinceStartEur: 0, netPctSinceStart: null, readyAt: null,
    note: `Papieren proefoverdracht gestart voor ${found.name}; officiële paperregels en livehandel blijven ongewijzigd.`
  });
  return { ok: true, plan, candidate: found, blockers: [],
    error: null, message: `Proefoverdracht voor ${found.name} gestart in papierstand. De officiële regels blijven ongewijzigd.` };
}

export function updatePromotionPlan(promotionPlan, { ledger = null, now = Date.now() } = {}) {
  const plan = normalizePromotionPlan(promotionPlan);
  if (!plan.active || plan.status !== "paper_transition" || !plan.startedAt) return plan;
  const closed = closedEvents(ledger, plan.startedAt, now);
  const tradesSinceStart = closed.length;
  const net = closed.reduce((total, event) => total + (isNum(Number(event.net)) ? Number(event.net) : 0), 0);
  const base = Number(ledger?.initialCash);
  const pct = isNum(base) && base > 0 ? round((net / base) * 100, 2) : null;
  const reachedSample = tradesSinceStart >= PROMOTION_MIN_TRADES;
  const reachedDays = now - plan.startedAt >= PROMOTION_MIN_DAYS * 86400000;
  const ready = reachedSample && reachedDays && net > 0;
  const note = ready ? `Proefoverdracht klaar voor eigenaarsreview: ${tradesSinceStart} papertrades over ${Math.floor((now - plan.startedAt) / 86400000)} dagen, netto €${round(net, 2)}. Geen automatische wijziging.`
    : reachedSample && !reachedDays ? `${tradesSinceStart} papertrades gehaald, maar de meetperiode is nog geen ${PROMOTION_MIN_DAYS} dagen; de proefoverdracht blijft in de papierfase.`
      : reachedSample ? `${tradesSinceStart} papertrades gehaald, maar netto €${round(net, 2)} is niet positief; de proefoverdracht blijft in de papierfase.`
        : `Papieren proefoverdracht: ${tradesSinceStart}/${PROMOTION_MIN_TRADES} nieuwe trades, netto €${round(net, 2)}.`;
  return normalizePromotionPlan({
    ...plan, status: ready ? "ready_for_review" : "paper_transition", active: !ready,
    tradesSinceStart, netSinceStartEur: round(net, 4), netPctSinceStart: pct,
    readyAt: ready ? now : null, note
  });
}
