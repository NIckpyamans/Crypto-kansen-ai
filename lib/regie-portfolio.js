// REGIE-proefportefeuille: een fictieve portefeuille die alleen handelt op de
// adviezen van REGIE, met dezelfde kosten en regels als de paperbot. Alleen
// observatie: dit leest of wijzigt het officiële papierregister niet en kan
// geen order plaatsen.
import { EXECUTION_COST_RATE, PAPER_BUDGET_EUR } from "./config.js";

export const REGIE_PORTFOLIO_VERSION = 1;
export const REGIE_MAX_TRADES = 50;
export const REGIE_RISK_LIMIT_PCT = 0.02;
export const REGIE_MAX_HOLD_MS = 72 * 3600000;
export const REGIE_DEFAULT_STOP_PCT = 0.009;
export const REGIE_DEFAULT_TARGET_PCT = 0.05;
export const REGIE_RULE = "Fictieve REGIE-proef: alleen KOOP- en VERKOOP-adviezen, één positie, ask/bid, 0,25% kosten per kant, harde stop en doel, max 72 uur en maximaal 2% risico per trade.";

const FEE = EXECUTION_COST_RATE;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const REASONS = new Set(["advies", "stop", "doel", "72u"]);
const SKIP_REASONS = new Set(["geen_verse_koers", "ongeldige_niveaus", "te_weinig_cash"]);
const SKIP_REPEAT_MS = 10 * 60 * 1000;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

// Leest een quote uit een Map of object. Oude of niet-meegestuurde koersen en
// ongeldige bied/laatprijzen tellen niet mee.
export function quoteFor(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  if (!(bid > 0) || !(ask > 0) || ask < bid) return null;
  const rawMid = Number(quote.mid ?? quote.price);
  const mid = Number.isFinite(rawMid) && rawMid > 0 ? rawMid : (bid + ask) / 2;
  return { bid, ask, mid };
}

function cleanTrade(trade) {
  if (!trade || typeof trade !== "object" || !SYMBOL.test(String(trade.symbol || ""))) return null;
  const entry = Number(trade.entry), exit = Number(trade.exit), units = Number(trade.units);
  const allocation = Number(trade.allocation), net = Number(trade.net);
  const openedAt = Number(trade.openedAt), closedAt = Number(trade.closedAt);
  if (![entry, exit, units, allocation, openedAt, closedAt, net].every(Number.isFinite) ||
      !(entry > 0) || !(exit > 0) || !(units > 0) || !(allocation > 0)) return null;
  const fee = Number(trade.fee);
  return { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit, units, allocation,
    net, reason: REASONS.has(trade.reason) ? trade.reason : "advies",
    fee: Number.isFinite(fee) && fee >= 0 ? fee : round(allocation * FEE + units * exit * FEE, 6) };
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const entry = Number(position.entry), stop = Number(position.stop), target = Number(position.target);
  const allocation = Number(position.allocation), units = Number(position.units), openedAt = Number(position.openedAt);
  if (![entry, stop, target, allocation, units, openedAt].every(Number.isFinite) ||
      !(entry > 0) || !(stop > 0 && stop < entry) || !(target > entry) || !(allocation > 0) || !(units > 0)) return null;
  const entryFee = Number(position.entryFee);
  return { symbol: String(position.symbol).toUpperCase(), entry, stop, target, allocation, units, openedAt,
    adviceAt: isNum(Number(position.adviceAt)) ? Number(position.adviceAt) : openedAt,
    entryFee: Number.isFinite(entryFee) && entryFee >= 0 ? entryFee : round(units * entry * FEE, 6) };
}

export function normalizeRegiePortfolio(value, { initialCash = PAPER_BUDGET_EUR } = {}) {
  const requested = Number(initialCash);
  const fallback = isNum(requested) && requested > 0 ? requested : PAPER_BUDGET_EUR;
  const base = { version: REGIE_PORTFOLIO_VERSION, initialCash: fallback, cash: fallback, realized: 0, wins: 0, losses: 0,
    position: null, trades: [], lastSkip: null, updatedAt: null };
  if (!value || typeof value !== "object") return base;
  const storedInitial = Number(value.initialCash);
  base.initialCash = isNum(storedInitial) && storedInitial > 0 ? storedInitial : fallback;
  const cash = Number(value.cash);
  base.cash = isNum(cash) && cash >= 0 ? cash : base.initialCash;
  base.realized = isNum(Number(value.realized)) ? Number(value.realized) : 0;
  base.wins = Math.max(0, Math.floor(Number(value.wins) || 0));
  base.losses = Math.max(0, Math.floor(Number(value.losses) || 0));
  base.position = cleanPosition(value.position);
  base.trades = (Array.isArray(value.trades) ? value.trades : []).map(cleanTrade).filter(Boolean).slice(-REGIE_MAX_TRADES);
  if (value.lastSkip && typeof value.lastSkip === "object" && isNum(Number(value.lastSkip.at)) && SKIP_REASONS.has(value.lastSkip.reason)) {
    const symbol = value.lastSkip.symbol ? String(value.lastSkip.symbol).toUpperCase() : null;
    base.lastSkip = { at: Number(value.lastSkip.at), reason: value.lastSkip.reason, symbol: symbol && SYMBOL.test(symbol) ? symbol : null };
  }
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  return base;
}

// Werkt de fictieve REGIE-portefeuille bij op één adviesmoment. Een open
// positie wordt eerst getoetst op uitstap (VERKOOP-advies, stop, doel of 72
// uur). Alleen zonder positie en met een KOOP-advies opent een nieuwe trade.
export function updateRegiePortfolio(previous, { advice = null, quotes = new Map(), now = Date.now(), initialCash } = {}) {
  const base = normalizeRegiePortfolio(previous, { initialCash });
  const stamp = isNum(now) ? now : Date.now();
  let cash = base.cash, realized = base.realized, wins = base.wins, losses = base.losses;
  let position = base.position ? { ...base.position } : null;
  const trades = [...base.trades];
  let lastSkip = base.lastSkip;
  let changed = false, opened = false, closed = false;

  const skip = (reason, symbol) => {
    if (lastSkip && lastSkip.reason === reason && lastSkip.symbol === symbol && stamp - lastSkip.at < SKIP_REPEAT_MS) return;
    lastSkip = { at: stamp, reason, symbol };
    changed = true;
  };

  if (position) {
    const quote = quoteFor(quotes, position.symbol);
    if (quote) {
      const sellRow = (Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : []).find((row) =>
        row && row.advice === "VERKOOP" && String(row.symbol || "").toUpperCase() === position.symbol);
      const reason = sellRow ? "advies" : quote.bid <= position.stop ? "stop"
        : quote.bid >= position.target ? "doel" : stamp - position.openedAt >= REGIE_MAX_HOLD_MS ? "72u" : null;
      if (reason) {
        const proceeds = position.units * quote.bid * (1 - FEE);
        const exitFee = position.units * quote.bid * FEE;
        const net = proceeds - position.allocation;
        cash += proceeds;
        realized += net;
        if (net > 0) wins += 1;
        else if (net < 0) losses += 1;
        trades.push({ symbol: position.symbol, openedAt: position.openedAt, closedAt: stamp, entry: position.entry,
          exit: quote.bid, units: position.units, allocation: position.allocation, net: round(net, 6), reason,
          fee: round((position.entryFee || 0) + exitFee, 6) });
        while (trades.length > REGIE_MAX_TRADES) trades.shift();
        position = null;
        closed = true;
        changed = true;
      }
    }
  }

  if (!position && !closed) {
    const rows = Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [];
    const koopRows = rows.filter((row) => row && row.advice === "KOOP" && SYMBOL.test(String(row.symbol || "").toUpperCase()));
    const topSymbol = advice?.verdict === "KOOP" ? String(advice.symbol || "").toUpperCase() : null;
    let candidate = null;
    if (topSymbol) {
      candidate = koopRows.find((row) => String(row.symbol).toUpperCase() === topSymbol) || koopRows[0] || null;
      if (!candidate && SYMBOL.test(topSymbol)) candidate = { symbol: topSymbol, levels: advice?.levels || {} };
    } else {
      candidate = koopRows[0] || null;
    }
    if (candidate) {
      const symbol = String(candidate.symbol).toUpperCase();
      const quote = quoteFor(quotes, symbol);
      if (!quote || !(quote.ask > 0)) skip("geen_verse_koers", symbol);
      else if (!(cash > 0.01)) skip("te_weinig_cash", symbol);
      else {
        const entry = quote.ask;
        const levels = candidate.levels && typeof candidate.levels === "object" ? candidate.levels : {};
        let stop = Number(levels.stop);
        if (!(stop > 0 && stop < entry)) stop = entry * (1 - REGIE_DEFAULT_STOP_PCT);
        let target = Number(levels.target);
        if (!(target > entry)) target = entry * (1 + REGIE_DEFAULT_TARGET_PCT);
        const lossFraction = 1 - (stop * (1 - FEE)) / (entry * (1 + FEE));
        if (!(lossFraction > 0)) skip("ongeldige_niveaus", symbol);
        else {
          const maxRisk = cash * REGIE_RISK_LIMIT_PCT;
          const allocation = Math.floor(Math.min(cash, maxRisk / lossFraction) * 100) / 100;
          if (!(allocation > 0.01)) skip("te_weinig_cash", symbol);
          else {
            const units = allocation / (entry * (1 + FEE));
            const entryFee = units * entry * FEE;
            const lossAtStop = allocation - units * stop * (1 - FEE);
            if (lossAtStop > maxRisk + 1e-6) skip("ongeldige_niveaus", symbol);
            else {
              position = { symbol, entry, stop, target, allocation, units, openedAt: stamp, adviceAt: stamp, entryFee: round(entryFee, 6) };
              cash -= allocation;
              opened = true;
              changed = true;
            }
          }
        }
      }
    }
  }

  const portfolio = { version: REGIE_PORTFOLIO_VERSION, initialCash: base.initialCash, cash: round(cash, 6),
    realized: round(realized, 6), wins, losses, position, trades, lastSkip, updatedAt: changed ? stamp : base.updatedAt };
  return { portfolio, changed, opened, closed };
}

export function summarizeRegiePortfolio(value, { quotes = new Map(), paperPortfolio = null, now = Date.now() } = {}) {
  const base = normalizeRegiePortfolio(value);
  const quote = base.position ? quoteFor(quotes, base.position.symbol) : null;
  const mark = quote ? quote.bid : null;
  const positionValue = base.position ? (mark !== null ? base.position.units * mark * (1 - FEE) : base.position.allocation) : 0;
  const equity = base.cash + positionValue;
  const netPnl = equity - base.initialCash;
  const closedTrades = base.wins + base.losses;
  const position = base.position ? {
    symbol: base.position.symbol, entry: base.position.entry, stop: base.position.stop, target: base.position.target,
    allocation: base.position.allocation, units: base.position.units, openedAt: base.position.openedAt, mark,
    openPnl: mark !== null ? round(positionValue - base.position.allocation, 4) : null,
    openPnlPct: mark !== null && base.position.allocation > 0 ? round(((positionValue - base.position.allocation) / base.position.allocation) * 100, 2) : null,
    valueEur: round(positionValue, 2)
  } : null;
  const paperbot = paperPortfolio && typeof paperPortfolio === "object" ? {
    equity: isNum(Number(paperPortfolio.equity)) ? round(Number(paperPortfolio.equity), 2) : null,
    netPnl: isNum(Number(paperPortfolio.netPnl)) ? round(Number(paperPortfolio.netPnl), 2) : null,
    roiPct: isNum(Number(paperPortfolio.roiPct)) ? round(Number(paperPortfolio.roiPct), 2) : null,
    closedTrades: isNum(Number(paperPortfolio.closedTrades)) ? Math.max(0, Math.floor(Number(paperPortfolio.closedTrades))) : null
  } : null;
  const at = isNum(now) ? now : Date.now();
  return {
    version: REGIE_PORTFOLIO_VERSION, readOnly: true, orderPlaced: false, evaluatedAt: at,
    initialCash: base.initialCash, cash: round(base.cash, 2), equity: round(equity, 2), netPnl: round(netPnl, 2),
    roiPct: base.initialCash > 0 ? round((netPnl / base.initialCash) * 100, 2) : null,
    realized: round(base.realized, 2), wins: base.wins, losses: base.losses, closedTrades, position,
    trades: [...base.trades].reverse().slice(0, 10).map((trade) => ({ ...trade, net: round(trade.net, 2), fee: round(trade.fee, 4) })),
    lastSkip: base.lastSkip, rule: REGIE_RULE,
    benchmark: { cash: { equity: base.initialCash, netPnl: 0, roiPct: 0 }, paperbot },
    updatedAt: base.updatedAt
  };
}
