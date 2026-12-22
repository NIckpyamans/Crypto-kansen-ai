// Aparte limietorder-proefportfolio: dezelfde paperregels, maar een rustende
// limietorder op de onderkant van de koopzone in plaats van een marktorder.
// Volledig gescheiden van het officiële papierregister en van echte orders.
import { checkPendingEntry, ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { quoteEconomics } from "./analyzer.js";
import { EXECUTION_COST_RATE, MAKER_COST_RATE, MAX_RISK_RATE, MIN_NET_PROFIT_EUR, PAPER_BUDGET_EUR } from "./config.js";
import { evaluateTrades } from "./shadow-evaluation.js";

export const LIMIT_TRIAL_VERSION = 1;
export const LIMIT_TRIAL_RULE = "Fictieve proef: zelfde instapregels en stop/doel als de paperbot, maar een limietorder op de onderkant van de koopzone met 0,15% makerkosten per kant.";
export const LIMIT_TRIAL_MAX_TRADES = 100;
const FEE = MAKER_COST_RATE;
const STOP_PCT = 0.009;
const TARGET_PCT = 0.05;
const MAX_HOLD_MS = 72 * 3600000;
const EXPIRES_MS = 30 * 60000;
const SYMBOL = /^[A-Z0-9]{2,15}$/;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const dayKey = (at) => new Date(at).toISOString().slice(0, 10);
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
    savedVsAskPct: isNum(Number(trade.savedVsAskPct)) ? Number(trade.savedVsAskPct) : null };
}

function cleanPending(pending) {
  if (!pending || typeof pending !== "object" || !SYMBOL.test(String(pending.symbol || ""))) return null;
  const values = ["limitPrice", "referenceAsk", "stop", "target", "allocation", "expiresAt", "publishedAt"].map((key) => Number(pending[key]));
  if (!values.every(Number.isFinite) || !(values[0] > 0 && values[1] > 0 && values[2] > 0 && values[2] < values[0] && values[3] > values[0] && values[4] > 0)) return null;
  const out = { symbol: String(pending.symbol).toUpperCase(), limitPrice: values[0], referenceAsk: values[1], stop: values[2], target: values[3], allocation: values[4], expiresAt: values[5], publishedAt: values[6] };
  if (pending.entryRule && typeof pending.entryRule === "object") out.entryRule = pending.entryRule;
  if (typeof pending.regime === "string") out.regime = pending.regime;
  return out;
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const values = ["entry", "stop", "target", "allocation", "units", "openedAt"].map((key) => Number(position[key]));
  if (!values.every(Number.isFinite) || !(values[0] > 0 && values[1] > 0 && values[1] < values[0] && values[2] > values[0] && values[3] > 0 && values[4] > 0)) return null;
  return { symbol: String(position.symbol).toUpperCase(), entry: values[0], stop: values[1], target: values[2],
    allocation: values[3], units: values[4], openedAt: values[5], publishedAt: isNum(Number(position.publishedAt)) ? Number(position.publishedAt) : values[5],
    limitPrice: isNum(Number(position.limitPrice)) ? Number(position.limitPrice) : values[0],
    savedVsAskPct: isNum(Number(position.savedVsAskPct)) ? Number(position.savedVsAskPct) : null,
    regime: typeof position.regime === "string" ? position.regime : "unknown" };
}

export function normalizeLimitOrderTrial(value) {
  const base = { version: LIMIT_TRIAL_VERSION, initialCash: PAPER_BUDGET_EUR, cash: PAPER_BUDGET_EUR,
    realized: 0, wins: 0, losses: 0, since: null, updatedAt: null, pending: null, position: null, trades: [], tradesCount: 0 };
  if (!value || typeof value !== "object") return base;
  base.cash = isNum(Number(value.cash)) && Number(value.cash) >= 0 ? Number(value.cash) : base.initialCash;
  base.realized = isNum(Number(value.realized)) ? Number(value.realized) : 0;
  base.wins = Math.max(0, Math.floor(Number(value.wins) || 0));
  base.losses = Math.max(0, Math.floor(Number(value.losses) || 0));
  base.since = isNum(Number(value.since)) ? Number(value.since) : null;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  base.pending = cleanPending(value.pending);
  base.position = cleanPosition(value.position);
  base.trades = (Array.isArray(value.trades) ? value.trades : []).map(cleanTrade).filter(Boolean).slice(-LIMIT_TRIAL_MAX_TRADES);
  base.tradesCount = Math.max(base.wins + base.losses, Math.floor(Number(value.tradesCount) || 0));
  return base;
}

export function limitTrialTrackedSymbols(value) {
  const base = normalizeLimitOrderTrial(value);
  return [base.position?.symbol, base.pending?.symbol].filter(Boolean);
}

export function limitTrialNeedsMarket(value) {
  const base = normalizeLimitOrderTrial(value);
  return !base.position && !base.pending;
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

function applyStep(item, market, state, now, entryAllowed) {
  let changed = false;
  const before = { pending: item.pending, position: item.position };
  const symbol = item.position?.symbol || item.pending?.symbol;
  if (symbol) {
    const quote = getQuote(market, symbol);
    const candidate = candidateFor(market, symbol);
    let valid = market.regime === "risk-off" ? false : market.regime === "unknown" ? undefined : quoteValidity(candidate);
    if (freshQuote(quote, now)) {
      if (item.pending) {
        const ruleValid = item.pending.entryRule ? checkPendingEntry(item.pending.entryRule, candidate, quote, now) : true;
        const entryRejected = !entryAllowed || (market.health?.entryReady ?? market.health?.ok) === false ||
          candidate?.eligible === false || candidate?.externalCheck?.status === "divergent";
        if (entryRejected || valid === false || ruleValid === false || quote.ask <= item.pending.stop) {
          item.pending = null; changed = true;
        } else if (quote.ask <= item.pending.limitPrice && ruleValid !== false) {
          const fill = Math.min(item.pending.limitPrice, quote.ask);
          const pending = item.pending;
          const units = pending.allocation / (fill * (1 + FEE));
          item.cash -= pending.allocation;
          item.position = { symbol, entry: fill, stop: pending.stop, target: pending.target,
            allocation: pending.allocation, units, openedAt: now, publishedAt: pending.publishedAt,
            limitPrice: pending.limitPrice, savedVsAskPct: pending.referenceAsk > 0 ? ((pending.referenceAsk - fill) / pending.referenceAsk) * 100 : null,
            regime: pending.regime || market.regime || "unknown" };
          item.pending = null; changed = true;
        } else if (now >= item.pending.expiresAt) {
          item.pending = null; changed = true;
        }
      } else if (item.position) {
        const reason = quote.bid <= item.position.stop ? "stop" : quote.bid >= item.position.target ? "target"
          : now - item.position.openedAt >= MAX_HOLD_MS ? "timeout" : valid === false ? "trend-break" : null;
        if (reason) {
          const position = item.position;
          const proceeds = position.units * quote.bid * (1 - FEE);
          const net = proceeds - position.allocation;
          item.cash += proceeds; item.realized += net;
          if (net > 0) item.wins += 1; else if (net < 0) item.losses += 1;
          const entryFee = position.units * position.entry * FEE;
          const exitFee = position.units * quote.bid * FEE;
          item.trades = [...item.trades, cleanTrade({ symbol, openedAt: position.openedAt, closedAt: now,
            entry: position.entry, exit: quote.bid, net, reason, fee: entryFee + exitFee,
            savedVsAskPct: position.savedVsAskPct })].filter(Boolean).slice(-LIMIT_TRIAL_MAX_TRADES);
          item.tradesCount += 1;
          item.position = null; changed = true;
        }
      }
    } else if (!item.position && item.pending && now >= item.pending.expiresAt) {
      item.pending = null; changed = true;
    }
  }
  if (!item.position && !item.pending) {
    const candidate = pickCandidate(market, item.cash, entryAllowed);
    if (candidate) {
      const quote = candidate.quote;
      const entry = Number(quote.ask) * 1.003;
      const limitPrice = entry * 0.996;
      const stop = entry * (1 - STOP_PCT);
      const target = entry * (1 + TARGET_PCT);
      const allocation = item.cash;
      const units = allocation / (limitPrice * (1 + FEE));
      const loss = allocation - units * stop * (1 - FEE);
      const profit = units * target * (1 - FEE) - allocation;
      if (limitPrice > stop && allocation > 0 && loss <= allocation * MAX_RISK_RATE + 1e-9 && profit >= MIN_NET_PROFIT_EUR) {
        item.pending = cleanPending({ symbol: candidate.symbol, limitPrice, referenceAsk: Number(quote.ask),
          stop, target, allocation, expiresAt: now + EXPIRES_MS, publishedAt: now,
          ...(candidate.entryRule ? { entryRule: candidate.entryRule } : {}), regime: market.regime || "unknown" });
        if (item.pending) changed = true;
      }
    }
  }
  if (changed && before.pending !== item.pending) item.updatedAt = now;
  return changed;
}

export function updateLimitOrderTrial(previous, { market = null, now = Date.now(), entryAllowed = true } = {}) {
  const base = normalizeLimitOrderTrial(previous);
  const item = { ...base, pending: base.pending ? { ...base.pending } : null,
    position: base.position ? { ...base.position } : null, trades: [...base.trades] };
  if (item.since === null) { item.since = now; }
  let changed = applyStep(item, market || {}, item, now, entryAllowed);
  item.updatedAt = changed ? now : base.updatedAt;
  return item;
}

export function summarizeLimitOrderTrial(value, { quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeLimitOrderTrial(value);
  const quoteFor = (symbol) => quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  const posQuote = base.position ? quoteFor(base.position.symbol) : null;
  const mark = isNum(Number(posQuote?.bid)) && Number(posQuote.bid) > 0 ? Number(posQuote.bid) : null;
  const positionValue = base.position ? (mark !== null ? base.position.units * mark * (1 - FEE) : base.position.allocation) : 0;
  const equity = base.cash + positionValue;
  const netPnl = equity - base.initialCash;
  const evaluation = evaluateTrades(base.trades.map((trade) => ({ net: trade.net })));
  return {
    version: LIMIT_TRIAL_VERSION, id: "limit-order", name: "Limietorder in koopzone", rule: LIMIT_TRIAL_RULE,
    readOnly: true, orderPlaced: false, since: base.since, updatedAt: base.updatedAt,
    initialCash: round(base.initialCash, 2), cash: round(base.cash, 2), equity: round(equity, 2),
    realized: round(base.realized, 4), netPnl: round(netPnl, 2),
    roiPct: base.initialCash > 0 ? round((netPnl / base.initialCash) * 100, 2) : 0,
    wins: base.wins, losses: base.losses, tradesCount: base.tradesCount,
    feeRatePct: round(FEE * 100, 2), takerFeeRatePct: round(EXECUTION_COST_RATE * 100, 2),
    evaluation: { ...evaluation, minTrades: 10 },
    position: base.position ? { symbol: base.position.symbol, entry: base.position.entry, stop: base.position.stop,
      target: base.position.target, allocation: base.position.allocation, mark,
      openPnl: mark !== null ? round(positionValue - base.position.allocation, 4) : null,
      savedVsAskPct: base.position.savedVsAskPct,
      openPnlPct: mark !== null && base.position.allocation > 0 ? round(((positionValue - base.position.allocation) / base.position.allocation) * 100, 2) : null } : null,
    pending: base.pending ? { symbol: base.pending.symbol, limitPrice: base.pending.limitPrice,
      entry: base.pending.limitPrice, referenceAsk: base.pending.referenceAsk, expiresAt: base.pending.expiresAt } : null,
    trades: [...base.trades].reverse().slice(0, 8).map((trade) => ({ ...trade,
      net: round(trade.net, 2), fee: round(trade.fee, 4), savedVsAskPct: round(trade.savedVsAskPct, 3) })),
    note: "Alleen fictief. De limietorder wacht op een koers onder de limietprijs; vult niet en verloopt na 30 minuten."
  };
}

export { FEE as LIMIT_TRIAL_FEE, dayKey as limitTrialDayKey };
