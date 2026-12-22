// Meerposities-proefvariant volgens docs/MULTI-POSITION.md: één aparte
// fictieve portefeuille met maximaal drie posities, 1% risico per positie en
// 2% totaalrisico. Volledig gescheiden van de paperbot en echte orders.
import { quoteEconomics } from "./analyzer.js";
import { ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { EXECUTION_COST_RATE, MAX_RISK_RATE, MIN_NET_PROFIT_EUR, PAPER_BUDGET_EUR } from "./config.js";
import { evaluateTrades } from "./shadow-evaluation.js";

export const MULTI_TRIAL_VERSION = 1;
export const MULTI_MAX_POSITIONS = 3;
export const MULTI_TOTAL_RISK_PCT = 0.02;
export const MULTI_PER_POSITION_RISK_PCT = 0.01;
export const MULTI_MIN_TRADES = 30;
export const MULTI_RULE = "Fictieve proef: dezelfde instapregels en kosten als de paperbot, maximaal 3 posities tegelijk, 1% risico per positie en 2% totaalrisico.";
const FEE = EXECUTION_COST_RATE;
const STOP_PCT = 0.009;
const TARGET_PCT = 0.05;
const MAX_HOLD_MS = 72 * 3600000;
const MAX_TRADES = 100;
const SYMBOL = /^[A-Z0-9]{2,15}$/;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const getQuote = (market, symbol) => market?.quotes instanceof Map ? market.quotes.get(symbol) : market?.quotes?.[symbol];
const candidateFor = (market, symbol) => market?.tracked?.[symbol] || (Array.isArray(market?.candidates) ? market.candidates.find((item) => item.symbol === symbol) : null) || null;
const quoteValidity = (candidate) => !candidate?.technical?.available ? undefined :
  candidate.technical.fiveMinute?.bullish === true && candidate.technical.fifteenMinute?.bullish === true;
const freshQuote = (quote, now) => isNum(quote?.at) && quote.at <= now && now - quote.at <= 90000 &&
  isNum(quote?.bid) && isNum(quote?.ask) && quote.bid > 0 && quote.ask >= quote.bid;

function cleanTrade(trade) {
  if (!trade || typeof trade !== "object" || !SYMBOL.test(String(trade.symbol || ""))) return null;
  const entry = Number(trade.entry), exit = Number(trade.exit), net = Number(trade.net);
  const openedAt = Number(trade.openedAt), closedAt = Number(trade.closedAt);
  if (![entry, exit, openedAt, closedAt].every(Number.isFinite) || !(entry > 0) || !(exit > 0)) return null;
  return { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit, net: isNum(net) ? net : 0,
    reason: String(trade.reason || "closed"), fee: isNum(Number(trade.fee)) ? Number(trade.fee) : null,
    riskEur: isNum(Number(trade.riskEur)) ? Number(trade.riskEur) : null };
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const values = ["entry", "stop", "target", "allocation", "units", "openedAt"].map((key) => Number(position[key]));
  if (!values.every(Number.isFinite) || !(values[0] > 0 && values[1] > 0 && values[1] < values[0] && values[2] > values[0] && values[3] > 0 && values[4] > 0)) return null;
  return { symbol: String(position.symbol).toUpperCase(), entry: values[0], stop: values[1], target: values[2],
    allocation: values[3], units: values[4], openedAt: values[5],
    riskEur: isNum(Number(position.riskEur)) ? Number(position.riskEur) : null,
    regime: typeof position.regime === "string" ? position.regime : "unknown" };
}

export function normalizeMultiPositionTrial(value) {
  const base = { version: MULTI_TRIAL_VERSION, initialCash: PAPER_BUDGET_EUR, cash: PAPER_BUDGET_EUR,
    realized: 0, wins: 0, losses: 0, since: null, updatedAt: null, positions: [], trades: [], tradesCount: 0 };
  if (!value || typeof value !== "object") return base;
  base.cash = isNum(Number(value.cash)) && Number(value.cash) >= 0 ? Number(value.cash) : base.initialCash;
  base.realized = isNum(Number(value.realized)) ? Number(value.realized) : 0;
  base.wins = Math.max(0, Math.floor(Number(value.wins) || 0));
  base.losses = Math.max(0, Math.floor(Number(value.losses) || 0));
  base.since = isNum(Number(value.since)) ? Number(value.since) : null;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  const seen = new Set();
  base.positions = (Array.isArray(value.positions) ? value.positions : []).map(cleanPosition).filter((position) => {
    if (!position || seen.has(position.symbol)) return false;
    seen.add(position.symbol); return true;
  }).slice(0, MULTI_MAX_POSITIONS);
  base.trades = (Array.isArray(value.trades) ? value.trades : []).map(cleanTrade).filter(Boolean).slice(-MAX_TRADES);
  base.tradesCount = Math.max(base.wins + base.losses, Math.floor(Number(value.tradesCount) || 0));
  return base;
}

export function multiTrialTrackedSymbols(value) {
  const base = normalizeMultiPositionTrial(value);
  return base.positions.map((position) => position.symbol);
}

export function multiTrialNeedsMarket(value) {
  const base = normalizeMultiPositionTrial(value);
  return base.positions.length < MULTI_MAX_POSITIONS;
}

function positionRisk(position) {
  if (isNum(position.riskEur)) return position.riskEur;
  const loss = position.allocation - position.units * position.stop * (1 - FEE);
  return Math.max(0, loss);
}

function pickCandidates(market, cash, entryAllowed, held) {
  if (!entryAllowed || market?.regime === "unknown") return [];
  if ((market?.health?.entryReady ?? market?.health?.ok) === false) return [];
  const out = [];
  for (const item of Array.isArray(market?.candidates) ? market.candidates : []) {
    if (!item?.quote || !item.symbol || held.has(item.symbol) || !item.confirmed) continue;
    if (market.entryPolicyVersion !== ENTRY_RULE_VERSION ||
        (item.entryRule?.action === "allow" && quoteEconomics(item.quote, cash)?.net >= MIN_NET_PROFIT_EUR)) out.push(item);
  }
  return out;
}

export function updateMultiPositionTrial(previous, { market = null, now = Date.now(), entryAllowed = true } = {}) {
  const base = normalizeMultiPositionTrial(previous);
  const state = { ...base, positions: base.positions.map((position) => ({ ...position })),
    trades: [...base.trades] };
  if (state.since === null) state.since = now;
  let changed = false;
  const closedSymbols = new Set();

  // 1) Bestaande posities bewaken en sluiten volgens de vaste uitstapregels.
  for (const position of [...state.positions]) {
    const quote = getQuote(market, position.symbol);
    if (!freshQuote(quote, now)) continue;
    const candidate = candidateFor(market, position.symbol);
    const valid = market.regime === "risk-off" ? false : market.regime === "unknown" ? undefined : quoteValidity(candidate);
    const reason = quote.bid <= position.stop ? "stop" : quote.bid >= position.target ? "target"
      : now - position.openedAt >= MAX_HOLD_MS ? "timeout" : valid === false ? "trend-break" : null;
    if (!reason) continue;
    const proceeds = position.units * quote.bid * (1 - FEE);
    const net = proceeds - position.allocation;
    state.cash += proceeds; state.realized += net;
    if (net > 0) state.wins += 1; else if (net < 0) state.losses += 1;
    const fee = position.units * position.entry * FEE + position.units * quote.bid * FEE;
    state.trades = [...state.trades, cleanTrade({ symbol: position.symbol, openedAt: position.openedAt, closedAt: now,
      entry: position.entry, exit: quote.bid, net, reason, fee, riskEur: positionRisk(position) })].filter(Boolean).slice(-MAX_TRADES);
    state.tradesCount += 1;
    state.positions = state.positions.filter((row) => row.symbol !== position.symbol);
    closedSymbols.add(position.symbol);
    changed = true;
  }

  // 2) Nieuwe posities openen binnen het totale risicobudget en het maximum.
  const equity = state.cash + state.positions.reduce((total, position) => {
    const quote = getQuote(market, position.symbol);
    const mark = isNum(Number(quote?.bid)) && Number(quote.bid) > 0 ? Number(quote.bid) : null;
    return total + (mark !== null ? position.units * mark * (1 - FEE) : position.allocation);
  }, 0);
  const totalRiskLimit = equity * MULTI_TOTAL_RISK_PCT;
  const perPositionLimit = equity * MULTI_PER_POSITION_RISK_PCT;
  let usedRisk = state.positions.reduce((total, position) => total + positionRisk(position), 0);
  const held = new Set([...state.positions.map((position) => position.symbol), ...closedSymbols]);
  const slotAllocation = equity / MULTI_MAX_POSITIONS;
  if (state.positions.length < MULTI_MAX_POSITIONS && state.cash > 0.01) {
    for (const candidate of pickCandidates(market, equity, entryAllowed, held)) {
      if (state.positions.length >= MULTI_MAX_POSITIONS) break;
      if (!(state.cash > 0.01)) break;
      const quote = candidate.quote;
      if (!freshQuote(quote, now)) continue;
      const fill = Number(quote.ask);
      const referenceEntry = fill * 1.003;
      const stop = referenceEntry * (1 - STOP_PCT);
      const target = referenceEntry * (1 + TARGET_PCT);
      if (!(stop > 0 && stop < fill && target > fill)) continue;
      const lossRate = 1 - (stop * (1 - FEE)) / (fill * (1 + FEE));
      if (!(lossRate > 0)) continue;
      const remainingRisk = Math.max(0, totalRiskLimit - usedRisk);
      const maxRisk = Math.min(perPositionLimit, remainingRisk);
      if (!(maxRisk > 0.01)) break;
      const allocation = Math.floor(Math.min(state.cash, slotAllocation, maxRisk / lossRate) * 100) / 100;
      if (!(allocation > 0.01)) continue;
      const units = allocation / (fill * (1 + FEE));
      const riskEur = allocation - units * stop * (1 - FEE);
      if (riskEur > maxRisk + 1e-6 || usedRisk + riskEur > totalRiskLimit + 1e-6) continue;
      const position = cleanPosition({ symbol: candidate.symbol, entry: fill, stop, target, allocation, units,
        openedAt: now, riskEur, regime: market.regime || "unknown" });
      if (!position) continue;
      state.positions.push(position);
      held.add(position.symbol);
      state.cash -= allocation;
      usedRisk += riskEur;
      changed = true;
    }
  }

  state.cash = round(state.cash, 6);
  state.realized = round(state.realized, 6);
  state.updatedAt = changed ? now : base.updatedAt;
  return state;
}

export function summarizeMultiPositionTrial(value, { quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeMultiPositionTrial(value);
  const quoteFor = (symbol) => quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  const positions = base.positions.map((position) => {
    const quote = quoteFor(position.symbol);
    const mark = isNum(Number(quote?.bid)) && Number(quote.bid) > 0 ? Number(quote.bid) : null;
    const value = mark !== null ? position.units * mark * (1 - FEE) : position.allocation;
    return { symbol: position.symbol, entry: position.entry, stop: position.stop, target: position.target,
      allocation: position.allocation, riskEur: round(positionRisk(position), 4),
      openedAt: position.openedAt, mark,
      openPnl: mark !== null ? round(value - position.allocation, 4) : null,
      openPnlPct: mark !== null && position.allocation > 0 ? round(((value - position.allocation) / position.allocation) * 100, 2) : null };
  });
  const positionValue = positions.reduce((total, position, index) => {
    const original = base.positions[index];
    return total + (position.mark !== null ? original.units * position.mark * (1 - FEE) : original.allocation);
  }, 0);
  const equity = base.cash + positionValue;
  const netPnl = equity - base.initialCash;
  const riskUsedEur = base.positions.reduce((total, position) => total + positionRisk(position), 0);
  const evaluation = evaluateTrades(base.trades.map((trade) => ({ net: trade.net })));
  return {
    version: MULTI_TRIAL_VERSION, id: "multi-position", name: "Maximaal 3 posities", rule: MULTI_RULE,
    readOnly: true, orderPlaced: false, since: base.since, updatedAt: base.updatedAt,
    initialCash: round(base.initialCash, 2), cash: round(base.cash, 2), equity: round(equity, 2),
    realized: round(base.realized, 4), netPnl: round(netPnl, 2),
    roiPct: base.initialCash > 0 ? round((netPnl / base.initialCash) * 100, 2) : 0,
    wins: base.wins, losses: base.losses, tradesCount: base.tradesCount,
    maxPositions: MULTI_MAX_POSITIONS, totalRiskPct: round(MULTI_TOTAL_RISK_PCT * 100, 1),
    perPositionRiskPct: round(MULTI_PER_POSITION_RISK_PCT * 100, 1),
    riskUsedEur: round(riskUsedEur, 4), riskLimitEur: round(equity * MULTI_TOTAL_RISK_PCT, 4),
    evaluation: { ...evaluation, minTrades: MULTI_MIN_TRADES },
    positions,
    trades: [...base.trades].reverse().slice(0, 8).map((trade) => ({ ...trade, net: round(trade.net, 2), fee: round(trade.fee, 4) })),
    decisionRule: "Wordt pas overwogen na minstens 30 afgesloten trades, een 95%-band boven €0, niet slechter dan de paperbot en een kleinere grootste daling; de officiële paperbot blijft bij één positie.",
    maxRiskRateNote: `Per positie maximaal ${Math.round(MULTI_PER_POSITION_RISK_PCT * 100)}% en samen maximaal ${Math.round(MULTI_TOTAL_RISK_PCT * 100)}% risico (${Math.round(MAX_RISK_RATE * 100)}% papergrens).`
  };
}
