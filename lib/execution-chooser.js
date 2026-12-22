// Adaptieve uitvoeringskeuze voor de papier- en schaduwproef. Kiest per
// orderSituatie tussen een marktorder, een rustende limietorder of een
// gesplitste marktorder. De keuze wordt eerst los van de paperbot gemeten en
// verstuurt nooit zelf een echte order. Verkopen gaan altijd tegen markt.
import { EXECUTION_COST_RATE, MAKER_COST_RATE } from "./config.js";
import { parseBookLevels, simulatePolicyComparison } from "./paper-fill-model.js";

export const EXECUTION_TRIAL_VERSION = 1;
export const EXECUTION_TRIAL_MAX_ITEMS = 80;
const LIMIT_TTL_MS = 30 * 60000;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function executionPolicyConfig(env = process.env) {
  const read = (key, fallback) => {
    const value = Number(env?.[key]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return {
    maxSpreadPct: read("EXECUTION_MAX_SPREAD_PCT", 0.5),
    limitBenefitPct: read("EXECUTION_LIMIT_BENEFIT_PCT", 0.05),
    maxSlippagePct: read("EXECUTION_MAX_SLIPPAGE_PCT", 1),
    splitDepthShare: read("EXECUTION_SPLIT_DEPTH_SHARE", 0.25)
  };
}

function perUnitCost(simulation) {
  if (!simulation || !simulation.filled && !(simulation.expectedFillAmount > 0)) return null;
  const amount = simulation.filledAmount ?? simulation.expectedFillAmount ?? 0;
  const quote = simulation.filledQuote ?? simulation.expectedFillQuote ?? 0;
  const fee = simulation.feeEur ?? 0;
  if (!(amount > 0) || !(quote > 0)) return null;
  return simulation.side === "sell" ? (quote - fee) / amount : (quote + fee) / amount;
}

function splitSlices(amountQuote, requestedQuote, depthQuote, share) {
  const count = amountQuote > requestedQuote * 2 ? 3 : 2;
  const totalCents = Math.max(1, Math.round(amountQuote * 100));
  const baseCents = Math.floor(totalCents / count);
  const slices = Array.from({ length: count }, (_, index) => {
    const cents = index === count - 1 ? totalCents - baseCents * (count - 1) : baseCents;
    return { amountQuote: round(cents / 100, 2), type: "market" };
  });
  return { count, slices };
}

// Kiest een uitvoeringsplan op basis van spread, zichtbare diepte, urgentie en
// een conservatieve vergelijking van markt- en limietkosten. De limietkeuze
// telt alleen bij een buy, een redelijke vulkans en voldoende verwacht voordeel
// per gevuld deel; anders blijft de marktorder de veilige standaard.
export function chooseExecution({ side = "buy", amountQuote = 100, book = null, quote = null,
  volatilityPct = 0, urgency = "normal", env = process.env } = {}) {
  const normalizedSide = side === "sell" ? "sell" : "buy";
  const config = executionPolicyConfig(env);
  const levels = parseBookLevels(book);
  const available = levels.bids.length > 0 && levels.asks.length > 0;
  const quoteBid = positive(quote?.bid), quoteAsk = positive(quote?.ask);
  const bestBid = quoteBid ?? levels.bids[0]?.price ?? null;
  const bestAsk = quoteAsk ?? levels.asks[0]?.price ?? null;
  const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spreadPct = mid !== null && mid > 0 && bestBid !== null && bestAsk !== null ? ((bestAsk - bestBid) / mid) * 100 : null;
  const oppositeLevels = normalizedSide === "sell" ? levels.bids : levels.asks;
  const depthQuote = sum(oppositeLevels.map((row) => row.value));
  const topDepthQuote = oppositeLevels[0]?.value ?? 0;
  const quoteAmount = positive(amountQuote);
  const limitPrice = normalizedSide === "buy" ? (bestBid ?? bestAsk) : (bestAsk ?? bestBid);
  const comparison = simulatePolicyComparison({ side: normalizedSide, amountQuote: quoteAmount,
    book, quote, feeRateTaker: EXECUTION_COST_RATE, feeRateMaker: MAKER_COST_RATE,
    limitPrice, volatilityPct });
  const market = comparison.market;
  const limit = comparison.limit;
  const marketUnit = perUnitCost(market);
  const limitUnit = perUnitCost(limit);
  const expectedSavingPct = marketUnit !== null && limitUnit !== null && limitUnit > 0 && limit.expectedFillAmount > 0
    ? (1 - limitUnit / marketUnit) * 100 * (limit.fillProbabilityPct / 100) : null;
  const checks = {
    side: normalizedSide, available, spreadPct: round(spreadPct, 4), bestBid, bestAsk, mid: round(mid, 8),
    amountQuote: round(quoteAmount, 2), depthQuote: round(depthQuote, 2), topDepthQuote: round(topDepthQuote, 2),
    marketFilled: Boolean(market?.filled), marketPartial: Boolean(market?.partial),
    marketSlippagePct: market?.slippagePct ?? null, marketFeeEur: market?.feeEur ?? null,
    limitProbabilityPct: limit?.fillProbabilityPct ?? null, limitExpectedFillAmount: limit?.expectedFillAmount ?? null,
    limitExpectedFillQuote: limit?.expectedFillQuote ?? null, expectedSavingPct: round(expectedSavingPct, 4),
    volatilityPct: isNum(Number(volatilityPct)) ? Number(volatilityPct) : null,
    maxSpreadPct: config.maxSpreadPct, limitBenefitPct: config.limitBenefitPct, splitDepthShare: config.splitDepthShare
  };
  const result = (policy, reason, extra = {}) => ({
    policy, reason, limitPrice: policy === "limit_maker" ? round(limitPrice, 8) : null,
    ttlMs: policy === "limit_maker" ? LIMIT_TTL_MS : null,
    slices: policy === "split_market" ? extra.slices : [{ amountQuote: round(quoteAmount, 2), type: policy === "limit_maker" ? "limit" : "market" }],
    checks, simulated: { market, limit }
  });

  if (normalizedSide === "sell") return result("market", "Verkooporders gaan altijd tegen markt; verkopen worden nooit vertraagd.");
  if (!available) return result("market", "Orderboek ontbreekt; veilige terugval op een marktorder.");
  if (urgency === "high") return result("market", "Hoge urgentie: directe marktorder.");
  if (!(quoteAmount > 0)) return result("market", "Orderbedrag ontbreekt; standaard marktorder.");
  if (isNum(spreadPct) && spreadPct > config.maxSpreadPct) {
    return result("market", `Spread ${round(spreadPct, 2)}% is te wijd voor een rustende limietorder; marktorder.`);
  }
  if (limit?.available && !market.partial && limit.expectedFillFraction >= 0.5 &&
      limit.fillProbabilityPct >= 35 && expectedSavingPct !== null &&
      expectedSavingPct > config.limitBenefitPct) {
    return result("limit_maker", `Limietorder op ${round(limitPrice, 8)} verwacht ${round(expectedSavingPct, 2)}% te besparen bij ${round(limit.fillProbabilityPct, 0)}% vulkans.`);
  }
  const tooLarge = quoteAmount > 0 && depthQuote > 0 && quoteAmount > config.splitDepthShare * depthQuote;
  if (market.partial || tooLarge) {
    const { count, slices } = splitSlices(quoteAmount, config.splitDepthShare * depthQuote, depthQuote, config.splitDepthShare);
    return result("split_market", market.partial
      ? `De order vult niet volledig in het huidige boek; split in ${count} marktorders om de impact te spreiden.`
      : `De order is groot ten opzichte van de zichtbare diepte; split in ${count} marktorders.`, { slices });
  }
  return result("market", "Spread en diepte passen bij een directe marktorder; geen limietvoordeel verwacht.");
}

function cleanSim(simulation) {
  if (!simulation || typeof simulation !== "object") return null;
  const keys = ["available", "filled", "partial", "immediate", "reason", "side", "requestedQuote", "requestedAmount",
    "filledQuote", "filledAmount", "averagePrice", "expectedFillQuote", "expectedFillAmount", "expectedAveragePrice",
    "fillProbabilityPct", "expectedFillFraction", "slippagePct", "feeEur", "totalCostEur", "levelsConsumed", "worstPrice"];
  const out = {};
  for (const key of keys) {
    const value = simulation[key];
    if (typeof value === "boolean" || typeof value === "string" || isNum(value) || value === null) out[key] = value;
  }
  return out;
}

function cleanItem(item) {
  if (!item || typeof item !== "object") return null;
  const id = typeof item.id === "string" && item.id ? item.id : null;
  const symbol = typeof item.symbol === "string" && item.symbol ? item.symbol.toUpperCase() : null;
  if (!id || !symbol) return null;
  const policy = ["market", "limit_maker", "split_market"].includes(item.policy) ? item.policy : "market";
  const out = { id, symbol, publishedAt: isNum(Number(item.publishedAt)) ? Number(item.publishedAt) : null,
    amountQuote: isNum(Number(item.amountQuote)) ? Number(item.amountQuote) : null,
    entry: isNum(Number(item.entry)) ? Number(item.entry) : null, entryLow: isNum(Number(item.entryLow)) ? Number(item.entryLow) : null,
    stop: isNum(Number(item.stop)) ? Number(item.stop) : null, target: isNum(Number(item.target)) ? Number(item.target) : null,
    policy, reason: typeof item.reason === "string" ? item.reason.slice(0, 240) : null,
    limitPrice: isNum(Number(item.limitPrice)) && Number(item.limitPrice) > 0 ? Number(item.limitPrice) : null,
    ttlMs: isNum(Number(item.ttlMs)) ? Number(item.ttlMs) : null,
    spreadPct: isNum(Number(item.spreadPct)) ? Number(item.spreadPct) : null,
    depthQuote: isNum(Number(item.depthQuote)) ? Number(item.depthQuote) : null,
    startedAt: isNum(Number(item.startedAt)) ? Number(item.startedAt) : null,
    outcome: ["filled", "expired_or_changed"].includes(item.outcome) ? item.outcome : null,
    completedAt: isNum(Number(item.completedAt)) ? Number(item.completedAt) : null,
    chosenCostEur: isNum(Number(item.chosenCostEur)) ? Number(item.chosenCostEur) : null,
    marketCostEur: isNum(Number(item.marketCostEur)) ? Number(item.marketCostEur) : null,
    estimatedSavingEur: isNum(Number(item.estimatedSavingEur)) ? Number(item.estimatedSavingEur) : null,
    savingPct: isNum(Number(item.savingPct)) ? Number(item.savingPct) : null,
    fillProbabilityPct: isNum(Number(item.fillProbabilityPct)) ? Number(item.fillProbabilityPct) : null,
    simulated: item.simulated && typeof item.simulated === "object"
      ? { market: cleanSim(item.simulated.market), limit: cleanSim(item.simulated.limit) } : null
  };
  return out;
}

export function normalizeExecutionPolicyTrial(value) {
  const base = { version: EXECUTION_TRIAL_VERSION, since: null, updatedAt: null, pending: null, items: [] };
  if (!value || typeof value !== "object") return base;
  base.since = isNum(Number(value.since)) ? Number(value.since) : null;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  const pending = cleanItem(value.pending);
  if (pending && !pending.id.includes("|")) base.pending = null;
  else base.pending = pending;
  base.items = (Array.isArray(value.items) ? value.items : []).map(cleanItem).filter(Boolean)
    .slice(-EXECUTION_TRIAL_MAX_ITEMS);
  return base;
}

function pendingId(pending) {
  if (!pending || typeof pending !== "object" || !pending.symbol) return null;
  const at = Number(pending.publishedAt);
  return `${String(pending.symbol).toUpperCase()}|${Number.isFinite(at) ? at : 0}`;
}

function completedItem(pending, outcome, now) {
  const market = pending.simulated?.market || null;
  const limit = pending.simulated?.limit || null;
  const chosen = pending.policy === "limit_maker" ? limit : market;
  const chosenCost = chosen ? (pending.policy === "limit_maker" ? (chosen.expectedFillQuote ?? 0) + (chosen.feeEur ?? 0) : chosen.totalCostEur ?? null) : null;
  const marketCost = market?.totalCostEur ?? null;
  let savingEur = null, savingPct = null;
  if (pending.policy === "limit_maker" && market?.filled && chosen) {
    const marketUnit = (market.filledQuote + market.feeEur) / market.filledAmount;
    const limitAmount = chosen.expectedFillAmount || 0;
    const limitQuote = chosen.expectedFillQuote || 0;
    const limitUnit = limitAmount > 0 ? (limitQuote + chosen.feeEur) / limitAmount : null;
    if (marketUnit > 0 && limitUnit !== null && limitUnit > 0) {
      savingPct = ((marketUnit / limitUnit) - 1) * 100;
      const units = (pending.amountQuote || 0) / marketUnit;
      savingEur = units * (marketUnit - limitUnit);
    }
  } else if (market?.filled) {
    savingEur = 0; savingPct = 0;
  }
  return cleanItem({
    ...pending, outcome, completedAt: now,
    chosenCostEur: round(chosenCost, 4), marketCostEur: round(marketCost, 4),
    estimatedSavingEur: round(savingEur, 4), savingPct: round(savingPct, 4),
    fillProbabilityPct: pending.policy === "limit_maker" ? limit?.fillProbabilityPct ?? null : 100
  });
}

export function updateExecutionPolicyTrial(previous, { portfolio = null, quote = null, orderBook = null,
  market = null, now = Date.now(), env = process.env, volatilityPct = null } = {}) {
  const base = normalizeExecutionPolicyTrial(previous);
  const trial = { ...base, pending: base.pending ? { ...base.pending } : null, items: [...base.items] };
  let changed = false;
  const paperPending = portfolio?.pending && typeof portfolio.pending === "object" ? portfolio.pending : null;
  const currentId = pendingId(paperPending);
  if (trial.pending && trial.pending.id !== currentId) {
    const filled = portfolio?.position && portfolio.position.symbol === trial.pending.symbol &&
      isNum(Number(portfolio.position.openedAt)) && Number(portfolio.position.openedAt) >= Number(trial.pending.startedAt || 0);
    const item = completedItem(trial.pending, filled ? "filled" : "expired_or_changed", now);
    if (item) trial.items = [...trial.items, item].slice(-EXECUTION_TRIAL_MAX_ITEMS);
    trial.pending = null; changed = true;
  }
  if (!trial.pending && paperPending && currentId) {
    const exists = trial.items.some((item) => item.id === currentId);
    if (!exists) {
      const plan = chooseExecution({ side: "buy", amountQuote: Number(paperPending.allocation) || 0,
        book: orderBook, quote: quote || paperPending.quote || null,
        volatilityPct: volatilityPct ?? market?.volatilityPct ?? 0, env });
      trial.pending = cleanItem({
        id: currentId, symbol: paperPending.symbol, publishedAt: Number(paperPending.publishedAt) || 0,
        amountQuote: Number(paperPending.allocation) || null, entry: Number(paperPending.entry) || null,
        entryLow: Number(paperPending.entryLow) || null, stop: Number(paperPending.stop) || null,
        target: Number(paperPending.target) || null, policy: plan.policy, reason: plan.reason,
        limitPrice: plan.limitPrice, ttlMs: plan.ttlMs, spreadPct: plan.checks.spreadPct,
        depthQuote: plan.checks.depthQuote, startedAt: now, simulated: plan.simulated
      });
      changed = true;
    }
  }
  if (changed) {
    if (!trial.since) trial.since = now;
    trial.updatedAt = now;
  }
  return { trial, changed };
}

export function summarizeExecutionPolicyTrial(value, { now = Date.now(), currentPlan = null } = {}) {
  const base = normalizeExecutionPolicyTrial(value);
  const items = base.items;
  const completed = items.filter((item) => item.outcome);
  const byPolicy = { market: 0, limit_maker: 0, split_market: 0 };
  for (const item of items) byPolicy[item.policy] += 1;
  const savings = items.map((item) => item.estimatedSavingEur).filter(isNum);
  const limitItems = items.filter((item) => item.policy === "limit_maker");
  const limitFilled = limitItems.filter((item) => item.outcome === "filled");
  const avgSaving = savings.length ? round(savings.reduce((total, value) => total + value, 0) / savings.length, 4) : null;
  const limitFillRate = limitItems.length ? round((limitFilled.length / limitItems.length) * 100, 1) : null;
  const decisionNote = items.length < 10
    ? `Nog te weinig gevallen (${items.length}/10) om de uitvoeringskeuze breder in te zetten; de proef loopt door.`
    : avgSaving !== null && avgSaving > 0
      ? `De gekozen uitvoering bespaart gemiddeld €${round(avgSaving, 2)} per order in de proef; houd de paperproef aan voordat dit live wordt gebruikt.`
      : "De gekozen uitvoering levert in de proef geen gemiddeld voordeel op; de marktorder blijft de standaard.";
  return { version: EXECUTION_TRIAL_VERSION, since: base.since, updatedAt: base.updatedAt, pending: base.pending,
    items: [...items].reverse().slice(0, 10), completed: completed.length,
    stats: { trials: items.length, filled: items.filter((item) => item.outcome === "filled").length,
      unfilled: items.filter((item) => item.outcome === "expired_or_changed").length, byPolicy,
      avgEstimatedSavingEur: avgSaving, limitFillRatePct: limitFillRate },
    decisionNote, currentPlan, now,
    note: "Alleen papier- en schaduwsimulatie op het echte orderboek. Verkopen blijven altijd marktorders; deze laag verstuurt nooit een echte order." };
}
