// Read-only portfolio and correlation risk view. Combines the open paper
// position, the mirrored live position and optional multi-position trial
// positions into one exposure, stop-loss and loss-budget picture. It never
// changes an order rule and never places an order.
import { EXECUTION_COST_RATE } from "./config.js";
import { budgetState } from "./risk-preview.js";

export const CORRELATION_GROUPS = Object.freeze({
  btc: Object.freeze(["BTC"]),
  eth: Object.freeze(["ETH"]),
  l1: Object.freeze(["SOL", "ADA", "AVAX", "DOT", "NEAR", "SUI", "APT", "TON", "TRX", "ATOM"]),
  defi: Object.freeze(["LINK", "UNI", "AAVE", "MKR", "LDO", "INJ", "RUNE"]),
  meme: Object.freeze(["DOGE", "SHIB", "PEPE", "BONK", "WIF", "FLOKI"]),
  payments: Object.freeze(["XRP", "XLM", "LTC", "BCH"]),
  other: Object.freeze([])
});

const GROUP_LABELS = Object.freeze({ btc: "BTC", eth: "ETH", l1: "Laag 1", defi: "DeFi", meme: "Meme", payments: "Betaalmunten", other: "Overig" });
const DEFAULT_CAPS = Object.freeze({ dailyLossPct: 0.1, weeklyLossPct: 0.2, totalLossPct: 0.3,
  riskPerTradePct: 0.02, maxExposurePct: 1, recoveryPauseHours: 24 });
const MAX_GROUP_SHARE_PCT = 50;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const positive = (value) => isNum(value) && value > 0 ? value : null;
const quoteFor = (quotes, symbol) => {
  if (!symbol) return null;
  if (quotes instanceof Map) return quotes.get(symbol) || null;
  return quotes && typeof quotes === "object" ? quotes[symbol] || null : null;
};
const markFor = (quotes, symbol, fallback = null) => {
  const quote = quoteFor(quotes, symbol);
  const bid = Number(quote?.bid);
  if (isNum(bid) && bid > 0) return bid;
  const price = Number(quote?.price ?? quote?.mid);
  if (isNum(price) && price > 0) return price;
  return positive(Number(fallback)) ?? null;
};

export function correlationGroup(symbol) {
  const key = String(symbol || "").trim().toUpperCase();
  if (!key) return "other";
  for (const [group, symbols] of Object.entries(CORRELATION_GROUPS)) {
    if (group !== "other" && symbols.includes(key)) return group;
  }
  return "other";
}

function paperPosition(position, quotes, equityEur) {
  if (!position || typeof position !== "object" || !String(position.symbol || "").trim()) return null;
  const symbol = String(position.symbol).trim().toUpperCase();
  const allocationEur = Math.max(0, Number(position.allocation) || 0);
  const units = Math.max(0, Number(position.units) || 0);
  const entry = positive(Number(position.entry));
  const stop = positive(Number(position.stop));
  const mark = markFor(quotes, symbol, position.mark);
  let stopLossEur = 0;
  if (allocationEur > 0 && units > 0 && stop !== null) {
    stopLossEur = Math.max(0, allocationEur - units * stop * (1 - EXECUTION_COST_RATE));
  } else if (allocationEur > 0 && entry !== null && stop !== null && stop < entry) {
    stopLossEur = allocationEur * (1 - stop / entry);
  }
  const openPnlEur = mark !== null && units > 0 ? round(units * mark * (1 - EXECUTION_COST_RATE) - allocationEur) : null;
  return { source: "paper", symbol, group: correlationGroup(symbol), allocationEur: round(allocationEur),
    stop, entry, units: round(units, 8), mark, openPnlEur, stopLossEur: round(stopLossEur),
    riskPctOfEquity: equityEur > 0 ? round((stopLossEur / equityEur) * 100) : null };
}

function livePosition(position, quotes, equityEur) {
  if (!position || typeof position !== "object" || !String(position.symbol || "").trim()) return null;
  const symbol = String(position.symbol).trim().toUpperCase();
  const units = Math.max(0, Number(position.units) || 0);
  const entry = positive(Number(position.entry));
  const stop = positive(Number(position.stop));
  const allocationEur = positive(Number(position.spentEur)) ?? positive(Number(position.allocation))
    ?? (entry !== null && units > 0 ? entry * units : null) ?? 0;
  const mark = markFor(quotes, symbol, position.mark);
  const stopLossEur = stop !== null && entry !== null && units > 0 && stop < entry
    ? Math.max(0, units * (entry - stop)) : 0;
  const openPnlEur = mark !== null && units > 0 && allocationEur > 0
    ? round(units * mark * (1 - EXECUTION_COST_RATE) - allocationEur) : null;
  return { source: "live", symbol, group: correlationGroup(symbol), allocationEur: round(allocationEur),
    stop, entry, units: round(units, 8), mark, openPnlEur, stopLossEur: round(stopLossEur),
    riskPctOfEquity: equityEur > 0 ? round((stopLossEur / equityEur) * 100) : null,
    stopMissing: stop === null || entry === null || stop >= entry };
}

function multiPositions(trial, quotes, equityEur) {
  if (!trial || typeof trial !== "object") return [];
  const list = Array.isArray(trial.positions) ? trial.positions
    : Array.isArray(trial.items) ? trial.items.flatMap((item) => Array.isArray(item?.positions) ? item.positions
      : item?.position ? [item.position] : []) : [];
  return list.filter((position) => position && typeof position === "object" && String(position.symbol || "").trim()).map((position) => {
    const symbol = String(position.symbol).trim().toUpperCase();
    const allocationEur = Math.max(0, Number(position.allocation) || 0);
    const entry = positive(Number(position.entry));
    const stop = positive(Number(position.stop));
    const mark = markFor(quotes, symbol, position.mark);
    let stopLossEur = positive(Number(position.riskEur)) ?? 0;
    if (!(stopLossEur > 0) && allocationEur > 0 && entry !== null && stop !== null && stop < entry) {
      stopLossEur = allocationEur * (1 - stop / entry);
    }
    return { source: "multi", symbol, group: correlationGroup(symbol), allocationEur: round(allocationEur),
      stop, entry, units: null, mark, openPnlEur: isNum(Number(position.openPnl)) ? round(Number(position.openPnl)) : null,
      stopLossEur: round(stopLossEur), riskPctOfEquity: equityEur > 0 ? round((stopLossEur / equityEur) * 100) : null };
  });
}

function budgetBlock(bucket, limitEur, pctLimit) {
  const pnlEur = isNum(bucket?.pnlEur) ? bucket.pnlEur : 0;
  const limit = positive(limitEur);
  const loss = Math.max(0, -pnlEur);
  return {
    limitEur: round(limit), limitPct: isNum(pctLimit) ? round(pctLimit * 100, 1) : null,
    pnlEur: round(pnlEur), remainingEur: round(bucket?.remainingEur),
    usedPct: limit !== null ? round(Math.min(100, (loss / limit) * 100), 1) : null,
    hit: bucket?.hit === true
  };
}

export function buildPortfolioRisk({ portfolio = null, trading = null, ledger = null, multiPositionTrial = null,
  quotes = new Map(), now = Date.now() } = {}) {
  const liveBook = ledger?.live && typeof ledger.live === "object" ? ledger.live : {};
  const liveState = trading && typeof trading === "object" ? trading : {};
  const override = liveBook.limitOverride && typeof liveBook.limitOverride === "object" ? liveBook.limitOverride : {};
  const caps = { ...DEFAULT_CAPS, ...override,
    ...(liveState.caps && typeof liveState.caps === "object" ? liveState.caps : {}) };
  const riskPerTradePct = Number.isFinite(caps.riskPerTradePct) ? caps.riskPerTradePct : DEFAULT_CAPS.riskPerTradePct;
  const exposurePct = Number.isFinite(caps.maxExposurePct) ? caps.maxExposurePct : DEFAULT_CAPS.maxExposurePct;
  const paperEquity = positive(Number(portfolio?.equity)) ?? positive(Number(portfolio?.initialCash))
    ?? positive(Number(ledger?.initialCash)) ?? null;
  const basisEur = positive(Number(liveBook.total?.baseEur)) ?? positive(Number(liveBook.day?.baseEur))
    ?? paperEquity;
  const positions = [];
  const paper = paperPosition(portfolio?.position || ledger?.position || null, quotes, paperEquity);
  if (paper) positions.push(paper);
  const liveRaw = liveState.position || liveBook.position || null;
  const live = livePosition(liveRaw, quotes, basisEur ?? paperEquity);
  if (live) positions.push(live);
  positions.push(...multiPositions(multiPositionTrial, quotes, paperEquity));

  const totalExposureEur = round(positions.reduce((total, row) => total + (Number(row.allocationEur) || 0), 0)) ?? 0;
  const totalStopLossEur = round(positions.reduce((total, row) => total + (Number(row.stopLossEur) || 0), 0)) ?? 0;
  const openPnlEur = round(positions.reduce((total, row) => total + (Number(row.openPnlEur) || 0), 0)) ?? 0;
  const riskPerTradeEur = basisEur !== null ? round(basisEur * riskPerTradePct) : null;
  const exposureLimitEur = basisEur !== null ? round(basisEur * exposurePct) : null;
  const groupLimitEur = exposureLimitEur !== null ? round(exposureLimitEur * (MAX_GROUP_SHARE_PCT / 100)) : null;

  const groupMap = new Map();
  for (const position of positions) {
    if (!(position.allocationEur > 0)) continue;
    const row = groupMap.get(position.group) || { group: position.group, label: GROUP_LABELS[position.group] || position.group, symbols: new Set(), exposureEur: 0 };
    row.symbols.add(position.symbol);
    row.exposureEur += position.allocationEur;
    groupMap.set(position.group, row);
  }
  const exposureByGroup = [...groupMap.values()].map((row) => {
    const exposureEur = round(row.exposureEur) ?? 0;
    const sharePct = totalExposureEur > 0 ? round((exposureEur / totalExposureEur) * 100, 1) : 0;
    return { group: row.group, label: row.label, symbols: [...row.symbols].sort(), exposureEur, sharePct,
      limitEur: groupLimitEur, overLimit: groupLimitEur !== null && exposureEur > groupLimitEur + 1e-9 };
  }).sort((a, b) => b.exposureEur - a.exposureEur || a.group.localeCompare(b.group));

  const bookForBudget = { ...liveBook, trades: Array.isArray(liveBook.trades) ? liveBook.trades : [] };
  if (basisEur !== null) {
    bookForBudget.day = { ...(liveBook.day || {}), baseEur: positive(Number(liveBook.day?.baseEur)) ?? basisEur };
    bookForBudget.week = { ...(liveBook.week || {}), baseEur: positive(Number(liveBook.week?.baseEur)) ?? basisEur };
    bookForBudget.total = { ...(liveBook.total || {}), baseEur: positive(Number(liveBook.total?.baseEur)) ?? basisEur };
  }
  const budget = budgetState({ book: bookForBudget, caps, now });
  const riskBudget = {
    basisEur: round(basisEur), riskPerTradePct: round(riskPerTradePct * 100, 2), riskPerTradeEur,
    exposureLimitEur, maxGroupSharePct: MAX_GROUP_SHARE_PCT,
    day: budgetBlock(budget.day, budget.day.limitEur, caps.dailyLossPct),
    week: budgetBlock(budget.week, budget.week.limitEur, caps.weeklyLossPct),
    total: budgetBlock(budget.total, budget.total.limitEur, caps.totalLossPct),
    pauseUntil: budget.pauseUntil, paused: budget.paused
  };

  const warnings = [];
  const pending = portfolio?.pending && typeof portfolio.pending === "object" ? portfolio.pending : null;
  let pendingStopLossEur = null;
  if (pending) {
    const allocation = Math.max(0, Number(pending.allocation) || 0);
    const entry = positive(Number(pending.entry));
    const stop = positive(Number(pending.stop));
    if (allocation > 0 && entry !== null && stop !== null && stop < entry) {
      pendingStopLossEur = round(allocation * (1 - stop / entry));
    }
    warnings.push(`Koopzone ${pending.symbol || "?"}/EUR wacht nog; dit risico telt pas mee na activatie.`);
  }
  if (live?.stopMissing) warnings.push(`Livepositie ${live.symbol}/EUR heeft geen geldige stop onder de instap.`);
  if (riskBudget.paused) warnings.push(`Herstelpauze loopt nog tot ${new Date(riskBudget.pauseUntil).toISOString()}.`);
  for (const [key, label] of [["day", "Dagverlies"], ["week", "Weekverlies"], ["total", "Totaalverlies"]]) {
    if (riskBudget[key].hit) warnings.push(`${label}plafond is bereikt.`);
  }
  for (const group of exposureByGroup) {
    if (group.sharePct >= MAX_GROUP_SHARE_PCT && group.exposureEur > 0) {
      warnings.push(`Concentratie: ${group.sharePct}% van de open inzet zit in groep ${group.label} (${group.symbols.join(", ")}).`);
    }
    if (group.overLimit) warnings.push(`Groep ${group.label} zit met €${group.exposureEur} boven de vaste groepsgrens van €${group.limitEur}.`);
  }
  if (riskPerTradeEur !== null && totalStopLossEur > riskPerTradeEur + 1e-9) {
    warnings.push(`Verlies bij alle stops (€${totalStopLossEur}) ligt boven het risicobudget per trade (€${riskPerTradeEur}).`);
  }

  const biggest = exposureByGroup[0] || null;
  const summary = positions.length
    ? `${positions.length} open ${positions.length === 1 ? "positie" : "posities"} · inzet €${totalExposureEur} · verlies bij stops €${totalStopLossEur} (${round((totalStopLossEur / Math.max(1, basisEur || 1)) * 100, 2)}% van basis) · grootste groep ${biggest?.label || "—"} ${biggest?.sharePct ?? 0}%.`
    : "Geen open posities; geen open risico.";
  return {
    positionCount: positions.length, positions, pending: pending ? { symbol: pending.symbol || null, allocationEur: round(Number(pending.allocation) || 0), pendingStopLossEur } : null,
    totalExposureEur, totalStopLossEur, equityEur: round(paperEquity), openPnlEur,
    riskBudget, exposureByGroup, warnings, limits: { maxGroupSharePct: MAX_GROUP_SHARE_PCT, riskPerTradePct: round(riskPerTradePct * 100, 2), exposureLimitEur, groupLimitEur },
    summary, readOnly: true, orderPlaced: false,
    note: "Alleen-lezen risico-overzicht. De groepslijst is een vaste concentratieregel (maximaal 50% van de inzet per groep) en wijzigt geen orderregel of order."
  };
}
