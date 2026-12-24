// Pure risk preview and loss-budget math for the live execution layer. No
// network calls and no ledger writes. The live mirror and the read-only
// execution preflight share these numbers so the preview matches the order.
import { EXECUTION_COST_RATE } from "./config.js";
import { schedulerDay } from "./cadence.js";

const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(value) && value > 0 ? value : null;

// Losses in the book are grouped per Amsterdam calendar day and per ISO week.
export function liveDayKey(at = Date.now()) {
  return schedulerDay(at);
}

export function liveWeekKey(at = Date.now()) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const tradePnl = (trade) => isNum(Number(trade?.pnlEur)) ? Number(trade.pnlEur) : 0;
const tradeDay = (trade) => typeof trade?.day === "string" && trade.day
  ? trade.day : isNum(Number(trade?.at)) ? schedulerDay(Number(trade.at)) : null;
const tradeWeek = (trade) => isNum(Number(trade?.at)) ? liveWeekKey(Number(trade.at)) : null;

export function trailingLossCount(trades) {
  let count = 0;
  const list = Array.isArray(trades) ? trades : [];
  for (let index = list.length - 1; index >= 0; index--) {
    if (tradePnl(list[index]) < 0) count += 1;
    else break;
  }
  return count;
}

export function tradeLosses(book, now = Date.now()) {
  const trades = Array.isArray(book?.trades) ? book.trades : [];
  const dayKey = liveDayKey(now), weekKey = liveWeekKey(now);
  const sum = (list) => round(list.reduce((total, trade) => total + tradePnl(trade), 0)) ?? 0;
  return {
    dayKey, weekKey,
    dayPnlEur: sum(trades.filter((trade) => tradeDay(trade) === dayKey)),
    weekPnlEur: sum(trades.filter((trade) => tradeWeek(trade) === weekKey)),
    totalPnlEur: sum(trades),
    trailingLosses: trailingLossCount(trades)
  };
}

export function dailyLossLimitEur(book, caps) {
  if (Number.isFinite(caps?.dailyLossEur) && caps.dailyLossEur > 0) return caps.dailyLossEur;
  const base = Number(book?.day?.baseEur);
  return Number.isFinite(base) && base > 0 ? base * (caps?.dailyLossPct ?? 0.1) : null;
}

export function weeklyLossLimitEur(book, caps) {
  const base = positive(Number(book?.week?.baseEur)) ?? positive(Number(book?.total?.baseEur)) ?? positive(Number(book?.day?.baseEur));
  return base === null ? null : base * (Number.isFinite(caps?.weeklyLossPct) ? caps.weeklyLossPct : 0.2);
}

export function totalLossLimitEur(book, caps) {
  const base = positive(Number(book?.total?.baseEur)) ?? positive(Number(book?.week?.baseEur)) ?? positive(Number(book?.day?.baseEur));
  return base === null ? null : base * (Number.isFinite(caps?.totalLossPct) ? caps.totalLossPct : 0.3);
}

// How much loss budget is still open. A positive result does not increase the
// budget above its base limit, so the remaining amount never exceeds the cap.
const remainingFor = (limit, pnl) => limit === null ? null : Math.max(0, limit + Math.min(0, pnl));

export function budgetState({ book = {}, caps = {}, now = Date.now() } = {}) {
  const losses = tradeLosses(book, now);
  const dailyLimit = dailyLossLimitEur(book, caps);
  const weeklyLimit = weeklyLossLimitEur(book, caps);
  const totalLimit = totalLossLimitEur(book, caps);
  const pauseUntil = positive(Number(book?.pauseUntil));
  const hit = (limit, pnl) => limit !== null && pnl <= -limit + 1e-9;
  return {
    day: { key: losses.dayKey, pnlEur: losses.dayPnlEur, limitEur: round(dailyLimit),
      remainingEur: round(remainingFor(dailyLimit, losses.dayPnlEur)), hit: hit(dailyLimit, losses.dayPnlEur) },
    week: { key: losses.weekKey, pnlEur: losses.weekPnlEur, limitEur: round(weeklyLimit),
      remainingEur: round(remainingFor(weeklyLimit, losses.weekPnlEur)), hit: hit(weeklyLimit, losses.weekPnlEur) },
    total: { pnlEur: losses.totalPnlEur, limitEur: round(totalLimit),
      remainingEur: round(remainingFor(totalLimit, losses.totalPnlEur)), hit: hit(totalLimit, losses.totalPnlEur) },
    trailingLosses: losses.trailingLosses,
    pauseUntil,
    paused: pauseUntil !== null && pauseUntil > now
  };
}

// One sizing rule for the live mirror and the execution preflight: one order may
// use the free EUR balance minus the fee reserve, capped by an optional maximum
// and scaled to the paper stake share (allocation / pot), in whole cents.
export function liveSpendableEur(eurAvailable, caps = {}) {
  const available = Number(eurAvailable);
  if (!(available > 0)) return 0;
  let spendable = available * (1 - EXECUTION_COST_RATE);
  if (Number.isFinite(caps?.maxOrderEur) && caps.maxOrderEur > 0) spendable = Math.min(spendable, caps.maxOrderEur);
  if (Number.isFinite(caps?.maxExposurePct) && caps.maxExposurePct > 0) spendable = Math.min(spendable, available * caps.maxExposurePct);
  if (Number.isFinite(caps?.maxExposureEur) && caps.maxExposureEur > 0) spendable = Math.min(spendable, caps.maxExposureEur);
  return Math.floor(spendable * 100) / 100;
}

export function liveOrderSizing({ allocation = 0, cash = 0, eurAvailable, caps = {} } = {}) {
  const spendable = liveSpendableEur(eurAvailable, caps);
  const paperAllocation = Math.max(0, Number(allocation) || 0);
  const paperPot = paperAllocation + Math.max(0, Number(cash) || 0);
  const paperShare = paperPot > 0 ? Math.min(1, paperAllocation / paperPot) : 1;
  const amountEur = Math.floor(Math.min(spendable * paperShare, spendable) * 100) / 100;
  return { spendable, paperShare, amountEur };
}

function combinedLimit(base, pct, absolute) {
  const relative = base !== null && base > 0 && Number.isFinite(pct) ? base * pct : null;
  if (relative !== null && absolute !== null) return Math.min(relative, absolute);
  return relative ?? absolute;
}

// Shows the estimated order, fee, loss at the stop, share of the free balance
// and the remaining loss budgets before a real buy. All-in stays allowed when
// the stop keeps the loss inside the per-trade risk limit; a large order is
// only warned about, not blocked by size alone.
export function riskPreview({ state = null, caps = {}, now = Date.now(), eurAvailable = null, orderEur = null, entry = null, stop = null } = {}) {
  const book = state?.live && typeof state.live === "object" ? state.live : {};
  const budgets = budgetState({ book, caps, now });
  const plan = state?.position && typeof state.position === "object" ? state.position
    : state?.pending && typeof state.pending === "object" ? state.pending : null;
  const available = positive(Number(eurAvailable));
  const allocation = Math.max(0, Number(plan?.allocation) || 0);
  const cash = Math.max(0, Number(state?.cash) || 0);
  const sizing = liveOrderSizing({ allocation, cash, eurAvailable: available, caps });
  const order = positive(Number(orderEur)) ?? (available !== null && allocation > 0 ? sizing.amountEur : null);
  const paperSharePct = plan ? round(sizing.paperShare * 100, 2) : null;

  const entryPx = positive(Number(entry)) ?? positive(Number(plan?.entry)) ?? null;
  let stopPx = positive(Number(stop)) ?? positive(Number(plan?.stop)) ?? null;
  let stopEstimated = false;
  if (entryPx !== null && stopPx === null) {
    stopPx = round(entryPx * 0.991, 8);
    stopEstimated = true;
  }
  const feeEur = order !== null ? order * EXECUTION_COST_RATE : null;
  let stopLossEur = null;
  if (order !== null && entryPx !== null) {
    const units = order / (entryPx * (1 + EXECUTION_COST_RATE));
    if (stopPx !== null && stopPx > 0 && stopPx < entryPx) stopLossEur = order - units * stopPx * (1 - EXECUTION_COST_RATE);
  }

  const balanceBase = available ?? positive(Number(book?.total?.baseEur)) ?? positive(Number(book?.day?.baseEur));
  const riskPct = Number.isFinite(caps?.riskPerTradePct) ? caps.riskPerTradePct : 0.02;
  const exposurePct = Number.isFinite(caps?.maxExposurePct) ? caps.maxExposurePct : 1;
  const maxRiskEur = positive(Number(caps?.maxRiskEur));
  const maxExposureEur = positive(Number(caps?.maxExposureEur));
  const riskLimitEur = combinedLimit(balanceBase, riskPct, maxRiskEur);
  const exposureLimitEur = combinedLimit(balanceBase, exposurePct, maxExposureEur);

  const blockers = [], warnings = [];
  const block = (code, message) => blockers.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });
  if (budgets.paused) block("recovery_pause", `Herstelpauze loopt nog tot ${new Date(budgets.pauseUntil).toISOString()}.`);
  if (budgets.day.hit) block("daily_loss_cap", "Het dagverliesplafond is bereikt.");
  if (budgets.week.hit) block("weekly_loss_cap", "Het weekverliesplafond is bereikt.");
  if (budgets.total.hit) block("total_loss_cap", "Het totaalverliesplafond is bereikt.");
  if (stopPx !== null && entryPx !== null && !(stopPx > 0 && stopPx < entryPx)) {
    block("stop_invalid", "De stop ligt niet onder de instap; het verlies bij de stop kan niet worden begrensd.");
  }
  if (stopLossEur !== null && riskLimitEur !== null && stopLossEur > riskLimitEur + 1e-9) {
    block("risk_per_trade_exceeded", `Geschat verlies bij de stop € ${round(stopLossEur)} ligt boven de grens van € ${round(riskLimitEur)} (${round(riskPct * 100, 1)}% van het saldo${maxRiskEur !== null ? ` en eigen maximum € ${round(maxRiskEur)}` : ""}).`);
  }
  if (order !== null && exposureLimitEur !== null && order > exposureLimitEur + 1e-9) {
    block("exposure_exceeded", `Inzet € ${round(order)} ligt boven de totale inzetgrens van € ${round(exposureLimitEur)}.`);
  }
  if (order !== null && available === null) {
    warn("balance_unknown", "Vrij EUR-saldo is niet gelezen; de inzetgrens is nog niet gecontroleerd.");
  }
  if (order !== null && available !== null && order / available >= 0.5) {
    warn("large_order_warning", `Deze order gebruikt ${round((order / available) * 100, 1)}% van je vrije EUR-saldo. De stop begrenst het geschatte verlies, maar een koerssprong of stilstaande planner kan meer verlies geven.`);
  }
  if (stopEstimated) warn("stop_estimated", "Er is nog geen paperstop; het geschatte verlies gebruikt de vaste 0,9%-startstop.");
  if (order === null) warn("order_unknown", "Geen orderbedrag beschikbaar; de risicogrenzen zijn nog niet gecontroleerd.");

  const inzetPct = order !== null && available !== null ? (order / available) * 100 : null;
  const stopLossPct = stopLossEur !== null && available !== null ? (stopLossEur / available) * 100 : null;
  return {
    ok: blockers.length === 0,
    available: available !== null,
    eurAvailable: round(available),
    orderEur: round(order),
    feeEur: round(feeEur),
    feeRate: EXECUTION_COST_RATE,
    entry: round(entryPx, 8),
    stop: round(stopPx, 8),
    stopEstimated,
    stopLossEur: round(stopLossEur),
    stopLossPctVanSaldo: round(stopLossPct, 2),
    inzetPctVanSaldo: round(inzetPct, 2),
    paperSharePct,
    limits: {
      riskPerTradePct: riskPct, riskPerTradeEur: round(riskLimitEur),
      maxRiskEur: round(maxRiskEur), maxExposurePct: exposurePct,
      exposureEur: round(exposureLimitEur), maxExposureEur: round(maxExposureEur),
      dailyLossPct: Number.isFinite(caps?.dailyLossPct) ? caps.dailyLossPct : 0.1,
      weeklyLossPct: Number.isFinite(caps?.weeklyLossPct) ? caps.weeklyLossPct : 0.2,
      totalLossPct: Number.isFinite(caps?.totalLossPct) ? caps.totalLossPct : 0.3,
      maxConsecutiveLosses: Number.isFinite(caps?.maxConsecutiveLosses) ? caps.maxConsecutiveLosses : 3
    },
    remaining: {
      dailyEur: round(budgets.day.remainingEur), weeklyEur: round(budgets.week.remainingEur),
      totalEur: round(budgets.total.remainingEur)
    },
    budget: budgets,
    warnings, blockers
  };
}
