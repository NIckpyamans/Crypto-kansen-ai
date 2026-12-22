// Alleen-lezen orderplan per advies: grootte, geschatte vulling uit het
// orderboek, kosten, stopverlies en doelwinst. Dit is uitleg en een controle-
// som voor de eigenaar; er wordt nooit een order geplaatst of gewijzigd.
import { EXECUTION_COST_RATE } from "./config.js";
import { simulateMarketFill } from "./paper-fill-model.js";

export const TRADE_PLANNER_RISK_PCT = 0.02;
export const TRADE_PLANNER_MIN_ORDER_EUR = 1;
export const TRADE_PLANNER_MAX_SLIPPAGE_PCT = 1;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const floor2 = (value) => isNum(value) && value > 0 ? Math.floor(value * 100) / 100 : 0;
const fmt = (value, digits = 2) => isNum(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const eur = (value) => `€${fmt(value, 2)}`;
const priceText = (value) => isNum(value) ? new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 8 }).format(value) : "—";

function check(code, label, ok, detail) {
  return { code, label, ok: Boolean(ok), detail };
}

function buildBuyPlan(row, { portfolio, quote, orderBook, allocationEur }) {
  const levels = row.levels && typeof row.levels === "object" ? row.levels : {};
  const fallbackPrice = positive(quote?.ask) ?? positive(quote?.mid) ?? positive(quote?.price) ?? positive(row.price);
  const entry = positive(levels.entry) ?? fallbackPrice;
  const stop = positive(levels.stop);
  const target = positive(levels.target);
  const cash = Math.max(0, Number(portfolio?.cash) || 0);
  const equity = positive(portfolio?.equity) ?? positive(portfolio?.initialCash) ?? cash;
  const riskBudgetEur = round(equity * TRADE_PLANNER_RISK_PCT, 2) ?? 0;
  const validLevels = Boolean(entry && stop && target && stop < entry && entry < target);
  const stopRiskPerEur = validLevels ? (entry - stop) / entry : null;
  const maxSpendByRisk = stopRiskPerEur && stopRiskPerEur > 0 ? riskBudgetEur / stopRiskPerEur : cash;
  const defaultAmount = Math.max(0, Math.min(cash, maxSpendByRisk));
  const requested = positive(allocationEur) ?? defaultAmount;
  const amountEur = floor2(Math.min(requested, cash));
  const amountPositive = amountEur > 0;
  const feeRate = EXECUTION_COST_RATE;
  let fill = { available: false, filled: false, partial: false, reason: "not_simulated", filledQuote: 0, filledAmount: 0,
    averagePrice: null, feeEur: 0, totalCostEur: 0, slippagePct: null };
  if (amountPositive) {
    fill = simulateMarketFill({ side: "buy", amountQuote: amountEur, book: orderBook, feeRate,
      referencePrice: positive(quote?.ask) ?? entry ?? undefined });
  }
  const usedFallback = !fill.available && amountPositive && entry > 0;
  const estimatedQuote = usedFallback ? amountEur / (1 + feeRate) : fill.filledQuote;
  const units = isNum(fill.filledAmount) && fill.filledAmount > 0 ? fill.filledAmount
    : usedFallback ? estimatedQuote / entry : 0;
  const feeEur = isNum(fill.feeEur) && fill.available ? fill.feeEur : usedFallback ? estimatedQuote * feeRate : 0;
  const deployedEur = isNum(fill.totalCostEur) && fill.totalCostEur > 0 ? fill.totalCostEur : usedFallback ? amountEur : 0;
  const averageFillPrice = positive(fill.averagePrice) ?? (usedFallback ? entry : null);
  const slippagePct = isNum(fill.slippagePct) ? fill.slippagePct : null;
  const stopLossEur = units > 0 && stop > 0 && deployedEur > 0
    ? round(Math.max(0, deployedEur - units * stop * (1 - feeRate)), 2) : null;
  const profitAtTargetEur = units > 0 && target > 0 && deployedEur > 0
    ? round(units * target * (1 - feeRate) - deployedEur, 2) : null;
  const rewardRisk = isNum(stopLossEur) && stopLossEur > 0 && isNum(profitAtTargetEur) ? round(profitAtTargetEur / stopLossEur, 2) : null;
  const breakEvenPrice = units > 0 && averageFillPrice > 0 ? deployedEur / (units * (1 - feeRate)) : null;
  const breakEvenMovePct = isNum(breakEvenPrice) && averageFillPrice > 0 ? round(((breakEvenPrice / averageFillPrice) - 1) * 100, 3) : null;
  const stopLossPct = isNum(stopLossEur) && deployedEur > 0 ? round((stopLossEur / deployedEur) * 100, 2) : null;
  const bookOk = fill.available && !fill.partial && !(isNum(slippagePct) && slippagePct > TRADE_PLANNER_MAX_SLIPPAGE_PCT);
  const blocked = Boolean(row.blocker) || row.advice === "GEBLOKKEERD";
  const checks = [
    check("markt", "Markt en niveaus", Boolean(entry), entry ? `Instap ${priceText(entry)}` : "Geen instapkoers beschikbaar."),
    check("niveaus", "Stop en doel geldig", validLevels, validLevels ? `Stop ${priceText(stop)} · doel ${priceText(target)}` : "Stop moet onder instap liggen en doel erboven."),
    check("cash", "Binnen beschikbaar papiergeld", amountPositive && amountEur <= cash + 1e-9, amountPositive ? `${eur(amountEur)} van ${eur(cash)} beschikbaar` : "Geen vrij papiergeld of bedrag te klein."),
    check("minimum", "Orderbedrag boven minimum", amountEur >= TRADE_PLANNER_MIN_ORDER_EUR, `Minimum aangenomen: ${eur(TRADE_PLANNER_MIN_ORDER_EUR)}; plan ${eur(amountEur)}.`),
    check("risico", "Verlies bij stop binnen risicobudget", isNum(stopLossEur) && stopLossEur <= riskBudgetEur + 1e-9, isNum(stopLossEur) ? `${eur(stopLossEur)} verlies bij stop tegen ${eur(riskBudgetEur)} risicobudget (${Math.round(TRADE_PLANNER_RISK_PCT * 100)}%).` : "Niet te berekenen."),
    check("orderboek", "Orderboekdiepte en slippage", bookOk, !fill.available ? "Orderboek ontbreekt; vulling is geschat op de ask." : fill.partial ? "Orderboek onvoldoende diep voor het volledige bedrag (deelfill)." : `Slippage ${fmt(slippagePct, 3)}% tegen ask.`),
    check("blokkade", "Advies niet geblokkeerd", !blocked, blocked ? (row.blocker?.label || "Advies is geblokkeerd.") : "Geen actieve blokkade.")
  ];
  const warnings = [];
  if (blocked) warnings.push(row.blocker ? `${row.blocker.label}: ${row.blocker.detail || row.blocker.fix || "plan is alleen een kontrolesom."}` : "Dit advies is geblokkeerd; het plan is alleen een kontrolesom.");
  if (!fill.available && amountPositive) warnings.push("Geen orderboek beschikbaar; de vulling en kosten zijn geschat.");
  if (fill.partial) warnings.push("Het orderboek is te dun voor het volledige bedrag; de planner toont een deelfill.");
  if (isNum(slippagePct) && slippagePct > TRADE_PLANNER_MAX_SLIPPAGE_PCT) warnings.push(`Slippage ${fmt(slippagePct, 3)}% ligt boven ${TRADE_PLANNER_MAX_SLIPPAGE_PCT}%.`);
  if (row.advice && row.advice !== "KOOP") warnings.push(`Dit is een ${row.advice}-advies, geen definitieve koopopdracht.`);
  const planStatus = !entry || !validLevels || !amountPositive ? "geen_plan" : checks.every((item) => item.ok) ? "ok" : "aandacht";
  const orderPreview = amountPositive && entry
    ? `Koop ${row.symbol || "—"}/EUR voor ${eur(amountEur)} (markt, geschatte vulling ${eur(deployedEur || amountEur)}${isNum(slippagePct) ? `, slippage ${fmt(slippagePct, 3)}%` : ""}${fill.partial ? ", deelfill" : ""})`
    : "Geen kooporder samen te stellen.";
  return {
    symbol: row.symbol || null, side: "buy", advice: row.advice || null, verdict: row.advice || null,
    entry, stop, target, amountEur, riskBudgetEur, availableEur: round(cash, 2), equityEur: round(equity, 2),
    units: round(units, 8), notionalEur: round(deployedEur, 2), averageFillPrice,
    feeEur: round(feeEur, 4), slippagePct, stopLossEur, stopLossPct,
    profitAtTargetEur, rewardRisk, breakEvenMovePct, breakEvenPrice: round(breakEvenPrice, 8),
    checks, warnings, planStatus, orderPreview,
    fill: { available: fill.available, filled: fill.filled, partial: fill.partial, reason: fill.reason || null,
      filledQuote: round(fill.filledQuote, 2), filledAmount: round(fill.filledAmount, 8), averagePrice: fill.averagePrice ?? null,
      slippagePct, feeEur: round(feeEur, 4), totalCostEur: round(deployedEur, 2), usedFallback }
  };
}

function buildSellPlan(row, { portfolio, quote }) {
  const levels = row.levels && typeof row.levels === "object" ? row.levels : {};
  const position = portfolio?.position && portfolio.position.symbol === row.symbol ? portfolio.position : null;
  const units = positive(position?.units) ?? 0;
  const exitPrice = positive(quote?.bid) ?? positive(row.price) ?? positive(levels.entry);
  const gross = units > 0 && exitPrice ? units * exitPrice : 0;
  const feeEur = gross * EXECUTION_COST_RATE;
  const net = gross > 0 ? gross - feeEur : 0;
  const allocation = positive(position?.allocation) ?? (isNum(position?.entry) && units > 0 ? position.entry * units : null);
  const pnl = isNum(allocation) && net > 0 ? net - allocation : null;
  const stop = positive(levels.stop) ?? positive(position?.stop);
  const target = positive(levels.target) ?? positive(position?.target);
  const entry = positive(levels.entry) ?? positive(position?.entry);
  const stopLossEur = isNum(allocation) && units > 0 && stop > 0 ? round(Math.max(0, allocation - units * stop * (1 - EXECUTION_COST_RATE)), 2) : null;
  const checks = [
    check("positie", "Open positie gevonden", Boolean(position), position ? `Fictieve positie ${position.symbol}/EUR.` : "Geen bijbehorende open positie; verkoopplan is indicatief."),
    check("hoeveelheid", "Aantal stuks geldig", units > 0, units > 0 ? `${fmt(units, 8)} eenheden.` : "Geen positieomvang beschikbaar."),
    check("koers", "Verse biedprijs", Boolean(exitPrice), exitPrice ? `Biedprijs ${priceText(exitPrice)}.` : "Geen biedprijs beschikbaar."),
    check("blokkade", "Verkoop niet geblokkeerd", !row.blocker || row.advice !== "GEBLOKKEERD", row.blocker?.label || "Verkopen worden nooit door de datapoort geblokkeerd.")
  ];
  const warnings = row.advice !== "VERKOOP" ? [`Dit is een ${row.advice || "wacht"}-advies, geen definitieve verkoopopdracht.`] : [];
  return {
    symbol: row.symbol || null, side: "sell", advice: row.advice || null, verdict: row.advice || null,
    entry, stop, target, amountEur: round(allocation, 2), riskBudgetEur: null,
    availableEur: round(portfolio?.cash, 2), equityEur: round(portfolio?.equity, 2),
    units: round(units, 8), notionalEur: round(gross, 2), averageFillPrice: exitPrice,
    feeEur: round(feeEur, 4), slippagePct: null, stopLossEur, stopLossPct: null,
    profitAtTargetEur: null, rewardRisk: null, breakEvenMovePct: null, breakEvenPrice: null,
    proceedsEur: round(net, 2), pnlEur: round(pnl, 2),
    checks, warnings, planStatus: !position || units <= 0 || !exitPrice ? "geen_plan" : checks.every((item) => item.ok) ? "ok" : "aandacht",
    orderPreview: units > 0 && exitPrice ? `Verkoop ${row.symbol || "—"}/EUR: ${fmt(units, 8)} eenheden tegen bied ${priceText(exitPrice)} (geschat netto ${eur(net)})` : "Geen verkooporder samen te stellen.",
    fill: null
  };
}

export function buildTradePlanner({ advice = null, portfolio = null, quote = null, orderBook = null,
  allocationEur = null, now = Date.now() } = {}) {
  const buys = Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [];
  const sells = Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : [];
  const items = [];
  for (const row of buys) {
    if (!row?.symbol) continue;
    items.push(buildBuyPlan(row, { portfolio, quote, orderBook, allocationEur }));
  }
  for (const row of sells) {
    if (!row?.symbol) continue;
    items.push(buildSellPlan(row, { portfolio, quote }));
  }
  const buyItems = items.filter((item) => item.side === "buy");
  const sellItems = items.filter((item) => item.side === "sell");
  const ready = items.filter((item) => item.planStatus === "ok").length;
  const attention = items.filter((item) => item.planStatus === "aandacht").length;
  const empty = items.filter((item) => item.planStatus === "geen_plan").length;
  const summary = !items.length ? "Geen adviezen om een orderplan voor te maken."
    : `${buyItems.length} koop- en ${sellItems.length} verkoopplannen: ${ready} klaar voor controle, ${attention} met aandachtspunten, ${empty} niet samen te stellen.`;
  return {
    builtAt: now, items, summary,
    counts: { total: items.length, buy: buyItems.length, sell: sellItems.length, ready, attention, empty },
    riskPct: TRADE_PLANNER_RISK_PCT, minOrderEur: TRADE_PLANNER_MIN_ORDER_EUR,
    readOnly: true, orderPlaced: false,
    note: "Alleen-lezen plansom: fictief papierbudget, 2% risico per trade, 0,25% kosten per kant en een schatting uit het orderboek. Geen garantie en geen order; de paperbot beslist."
  };
}
