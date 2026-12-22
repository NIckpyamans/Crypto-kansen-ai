// Gespreide winstneming als aparte papieren proefvariant: dezelfde instapregels
// en kosten als de paperbot, maar verkoopt de helft bij +2,5%, verplaatst de
// stop naar de instap en laat de rest lopen tot +5%. Volledig fictief en
// gescheiden van het officiële papierregister en van echte orders.
import { checkPendingEntry, ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { quoteEconomics } from "./analyzer.js";
import { EXECUTION_COST_RATE, MAX_RISK_RATE, MIN_NET_PROFIT_EUR, PAPER_BUDGET_EUR } from "./config.js";
import { evaluateTrades } from "./shadow-evaluation.js";

export const SCALE_OUT_TRIAL_VERSION = 1;
export const SCALE_OUT_FIRST_TARGET_PCT = 0.025;
export const SCALE_OUT_SECOND_TARGET_PCT = 0.05;
export const SCALE_OUT_TRADES = 100;
export const SCALE_OUT_RULE = "Fictieve proef: dezelfde instapregels en 0,25% kosten als de paperbot, maar verkoopt de helft bij +2,5%, zet de stop op de instap en laat de rest lopen tot +5%.";

const FEE = EXECUTION_COST_RATE;
const STOP_PCT = 0.009;
const MAX_HOLD_MS = 72 * 3600000;
const SYMBOL = /^[A-Z0-9]{2,15}$/;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const getQuote = (market, symbol) => market?.quotes instanceof Map ? market.quotes.get(symbol) : market?.quotes?.[symbol];
const candidateFor = (market, symbol) => market?.tracked?.[symbol] || (Array.isArray(market?.candidates) ? market.candidates.find((item) => item.symbol === symbol) : null) || null;
const quoteValidity = (candidate) => !candidate?.technical?.available ? undefined :
  candidate.technical.fiveMinute?.bullish === true && candidate.technical.fifteenMinute?.bullish === true;
const freshQuote = (quote, now) => isNum(Number(quote?.at)) && Number(quote.at) <= now && now - Number(quote.at) <= 90000 &&
  isNum(Number(quote?.bid)) && isNum(Number(quote?.ask)) && Number(quote.bid) > 0 && Number(quote.ask) >= Number(quote.bid);

const optNum = (value) => value === null || value === undefined || value === "" ? null : (Number.isFinite(Number(value)) ? Number(value) : null);

function cleanTrade(trade) {
  if (!trade || typeof trade !== "object" || !SYMBOL.test(String(trade.symbol || ""))) return null;
  const entry = Number(trade.entry), exit = Number(trade.exit), net = Number(trade.net);
  const openedAt = Number(trade.openedAt), closedAt = Number(trade.closedAt);
  if (![entry, exit, openedAt, closedAt].every(Number.isFinite) || !(entry > 0) || !(exit > 0)) return null;
  return { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit,
    net: isNum(net) ? net : 0, reason: String(trade.reason || "closed"),
    fee: optNum(trade.fee), firstExit: optNum(trade.firstExit),
    secondExit: optNum(trade.secondExit), firstNet: optNum(trade.firstNet) };
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const values = ["entry", "stop", "target1", "target2", "allocation", "units", "openedAt"].map((key) => Number(position[key]));
  if (!values.every(Number.isFinite) || !(values[0] > 0 && values[1] > 0 && values[1] <= values[0] &&
      values[2] > values[0] && values[3] > values[2] && values[4] > 0 && values[5] > 0)) return null;
  const remainingUnits = Number(position.remainingUnits);
  return { symbol: String(position.symbol).toUpperCase(), entry: values[0], stop: values[1],
    target1: values[2], target2: values[3], allocation: values[4], units: values[5],
    remainingUnits: remainingUnits > 0 && remainingUnits <= values[5] ? remainingUnits : values[5],
    openedAt: values[6], firstTakenAt: optNum(position.firstTakenAt),
    firstExit: optNum(position.firstExit), firstProceeds: optNum(position.firstProceeds),
    firstCost: optNum(position.firstCost), firstNet: optNum(position.firstNet),
    firstFee: optNum(position.firstFee),
    regime: typeof position.regime === "string" ? position.regime : "unknown" };
}

export function normalizeScaleOutTrial(value) {
  const base = { version: SCALE_OUT_TRIAL_VERSION, initialCash: PAPER_BUDGET_EUR, cash: PAPER_BUDGET_EUR,
    realized: 0, wins: 0, losses: 0, since: null, updatedAt: null, position: null, trades: [], tradesCount: 0, firstTargetsHit: 0 };
  if (!value || typeof value !== "object") return base;
  base.cash = isNum(Number(value.cash)) && Number(value.cash) >= 0 ? Number(value.cash) : base.initialCash;
  base.realized = isNum(Number(value.realized)) ? Number(value.realized) : 0;
  base.wins = Math.max(0, Math.floor(Number(value.wins) || 0));
  base.losses = Math.max(0, Math.floor(Number(value.losses) || 0));
  base.since = isNum(Number(value.since)) ? Number(value.since) : null;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  base.position = cleanPosition(value.position);
  base.trades = (Array.isArray(value.trades) ? value.trades : []).map(cleanTrade).filter(Boolean).slice(-SCALE_OUT_TRADES);
  base.tradesCount = Math.max(base.wins + base.losses, Math.floor(Number(value.tradesCount) || 0));
  base.firstTargetsHit = Math.max(0, Math.floor(Number(value.firstTargetsHit) || 0));
  return base;
}

export function scaleOutTrialTrackedSymbols(value) {
  const base = normalizeScaleOutTrial(value);
  return [base.position?.symbol].filter(Boolean);
}

export function scaleOutTrialNeedsMarket(value) {
  return !normalizeScaleOutTrial(value).position;
}

function pickCandidate(market, cash, entryAllowed) {
  if (!entryAllowed || market?.regime === "unknown") return null;
  if ((market?.health?.entryReady ?? market?.health?.ok) === false) return null;
  for (const item of Array.isArray(market?.candidates) ? market.candidates : []) {
    if (!item?.quote || !item.symbol || !item.confirmed) continue;
    if (market.entryPolicyVersion !== ENTRY_RULE_VERSION ||
        (item.entryRule?.action === "allow" && quoteEconomics(item.quote, cash)?.net >= MIN_NET_PROFIT_EUR)) return item;
  }
  return null;
}

function finishTrade(state, position, quote, now, reason, secondExit, secondProceeds, secondFee) {
  const totalUnits = position.units;
  const enteredUnits = totalUnits;
  const firstTaken = position.firstTakenAt !== null;
  const firstProceeds = firstTaken ? Number(position.firstProceeds) || 0 : 0;
  const firstCost = firstTaken ? Number(position.firstCost) || 0 : 0;
  const firstNet = firstTaken ? Number(position.firstNet) || 0 : null;
  const secondCost = position.allocation - firstCost;
  const secondNet = secondProceeds - secondCost;
  const net = (firstTaken ? firstNet : 0) + secondNet;
  const fee = (firstTaken ? Number(position.firstFee) || 0 : 0) + secondFee + (enteredUnits > 0 ? secondCost * FEE / (1 + FEE) : 0);
  const proceeds = firstProceeds + secondProceeds;
  const exit = proceeds / (totalUnits * (1 - FEE));
  state.cash += secondProceeds;
  state.realized += secondNet;
  if (net > 0) state.wins += 1; else if (net < 0) state.losses += 1;
  const trade = cleanTrade({ symbol: position.symbol, openedAt: position.openedAt, closedAt: now,
    entry: position.entry, exit: Number.isFinite(exit) && exit > 0 ? exit : secondExit, net, reason, fee,
    firstExit: position.firstExit, secondExit, firstNet });
  if (trade) state.trades = [...state.trades, trade].slice(-SCALE_OUT_TRADES);
  state.tradesCount += 1;
  state.position = null;
}

export function updateScaleOutTrial(previous, { market = null, now = Date.now(), entryAllowed = true } = {}) {
  const base = normalizeScaleOutTrial(previous);
  const state = { ...base, position: base.position ? { ...base.position } : null, trades: [...base.trades] };
  if (state.since === null) state.since = now;
  let changed = false;
  const position = state.position;
  if (position) {
    const quote = getQuote(market, position.symbol);
    if (freshQuote(quote, now)) {
      const bid = Number(quote.bid);
      if (position.firstTakenAt === null && bid >= position.target1) {
        const halfUnits = position.units / 2;
        const proceeds = halfUnits * bid * (1 - FEE);
        const cost = position.allocation / 2;
        const fee = halfUnits * bid * FEE + cost * FEE / (1 + FEE);
        position.remainingUnits = position.units - halfUnits;
        position.firstTakenAt = now;
        position.firstExit = bid;
        position.firstProceeds = proceeds;
        position.firstCost = cost;
        position.firstNet = proceeds - cost;
        position.firstFee = fee;
        position.stop = position.entry;
        state.cash += proceeds;
        state.realized += proceeds - cost;
        state.firstTargetsHit += 1;
        changed = true;
      }
      if (position.firstTakenAt !== null) {
        const candidate = candidateFor(market, position.symbol);
        const valid = market?.regime === "risk-off" ? false : market?.regime === "unknown" ? undefined : quoteValidity(candidate);
        const reason = bid <= position.stop ? "breakeven-stop" : bid >= position.target2 ? "target"
          : now - position.openedAt >= MAX_HOLD_MS ? "timeout" : valid === false ? "trend-break" : null;
        if (reason) {
          const proceeds = position.remainingUnits * bid * (1 - FEE);
          const fee = position.remainingUnits * bid * FEE;
          finishTrade(state, position, quote, now, reason, bid, proceeds, fee);
          changed = true;
        }
      } else if (bid <= position.stop) {
        const proceeds = position.units * bid * (1 - FEE);
        const fee = position.units * bid * FEE + position.allocation * FEE / (1 + FEE);
        finishTrade(state, { ...position, firstTakenAt: null, remainingUnits: position.units }, quote, now, "stop", bid, proceeds, fee);
        changed = true;
      }
    }
  }
  if (!state.position) {
    const candidate = pickCandidate(market, state.cash, entryAllowed);
    if (candidate) {
      const quote = candidate.quote;
      if (freshQuote(quote, now)) {
        const fill = Number(quote.ask);
        const referenceEntry = fill * 1.003;
        const stop = referenceEntry * (1 - STOP_PCT);
        const target1 = fill * (1 + SCALE_OUT_FIRST_TARGET_PCT);
        const target2 = fill * (1 + SCALE_OUT_SECOND_TARGET_PCT);
        const allocation = state.cash;
        const units = allocation / (fill * (1 + FEE));
        const loss = allocation - units * stop * (1 - FEE);
        const profit = units * target2 * (1 - FEE) - allocation;
        if (fill > stop && target1 > fill && target2 > target1 && allocation > 0 &&
            loss <= allocation * MAX_RISK_RATE + 1e-9 && profit >= MIN_NET_PROFIT_EUR) {
          const entryPosition = cleanPosition({ symbol: candidate.symbol, entry: fill, stop, target1, target2,
            allocation, units, openedAt: now, remainingUnits: units, regime: market.regime || "unknown" });
          if (entryPosition) {
            state.cash -= allocation;
            state.position = entryPosition;
            changed = true;
          }
        }
      }
    }
  }
  state.cash = round(state.cash, 6);
  state.realized = round(state.realized, 6);
  state.updatedAt = changed ? now : base.updatedAt;
  return state;
}

export function summarizeScaleOutTrial(value, { quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeScaleOutTrial(value);
  const quoteFor = (symbol) => quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  const position = base.position;
  const quote = position ? quoteFor(position.symbol) : null;
  const mark = isNum(Number(quote?.bid)) && Number(quote.bid) > 0 ? Number(quote.bid) : null;
  const positionValue = position ? (mark !== null ? position.remainingUnits * mark * (1 - FEE) : position.allocation - (position.firstCost || 0)) : 0;
  const equity = base.cash + positionValue;
  const netPnl = equity - base.initialCash;
  const evaluation = evaluateTrades(base.trades.map((trade) => ({ net: trade.net })));
  return {
    version: SCALE_OUT_TRIAL_VERSION, id: "scale-out", name: "Gespreid winstnemen", rule: SCALE_OUT_RULE,
    readOnly: true, orderPlaced: false, since: base.since, updatedAt: base.updatedAt,
    initialCash: round(base.initialCash, 2), cash: round(base.cash, 2), equity: round(equity, 2),
    realized: round(base.realized, 4), netPnl: round(netPnl, 2),
    roiPct: base.initialCash > 0 ? round((netPnl / base.initialCash) * 100, 2) : 0,
    wins: base.wins, losses: base.losses, tradesCount: base.tradesCount, firstTargetsHit: base.firstTargetsHit,
    firstTargetPct: round(SCALE_OUT_FIRST_TARGET_PCT * 100, 1), secondTargetPct: round(SCALE_OUT_SECOND_TARGET_PCT * 100, 1),
    evaluation: { ...evaluation, minTrades: 30 },
    position: position ? { symbol: position.symbol, entry: position.entry, stop: position.stop,
      target1: position.target1, target2: position.target2, allocation: position.allocation, mark,
      firstTakenAt: position.firstTakenAt, firstExit: position.firstExit, firstNet: round(position.firstNet, 2),
      remainingUnits: position.remainingUnits,
      openPnl: mark !== null ? round(base.cash - base.initialCash, 4) : null,
      openPnlPct: base.initialCash > 0 ? round(((equity - base.initialCash) / base.initialCash) * 100, 2) : null } : null,
    trades: [...base.trades].reverse().slice(0, 8).map((trade) => ({ ...trade,
      net: round(trade.net, 2), fee: round(trade.fee, 4), firstNet: round(trade.firstNet, 2) })),
    decisionRule: "Wordt pas overwogen na minstens 30 afgesloten trades, een 95%-band boven €0 en niet slechter dan de paperbot. De officiële paperbot verkoopt nog steeds in één keer.",
    note: "Alleen fictief. Na de eerste verkoop van de helft staat de stop op de instap; de rest stopt op +5%, trendbreuk of 72 uur."
  };
}
