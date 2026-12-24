// REGIE-proefportefeuille: een fictieve portefeuille die op adviezen van REGIE
// koopt, posities aanhoudt en weer verkoopt. Alleen papieren orders: dit leest
// of wijzigt het officiële papierregister niet en plaatst geen echte order.
import { EXECUTION_COST_RATE, PAPER_BUDGET_EUR } from "./config.js";

export const REGIE_PORTFOLIO_VERSION = 1;
export const REGIE_MAX_TRADES = 100;
export const REGIE_MAX_POSITIONS = 3;
export const REGIE_MAX_ACTIONS = 60;
export const REGIE_MAX_PENDING_ALERTS = 20;
export const REGIE_RISK_LIMIT_PCT = 0.02;
export const REGIE_MAX_HOLD_MS = 72 * 3600000;
export const REGIE_DEFAULT_STOP_PCT = 0.009;
export const REGIE_DEFAULT_TARGET_PCT = 0.05;
export const REGIE_RULE = "Fictieve REGIE-proef: REGIE koopt op KOOP-adviezen, houdt een positie aan zolang er geen verkoopreden is en verkoopt bij VERKOOP, stop, doel of 72 uur. Maximaal 3 posities, ask/bid, 0,25% kosten per kant en maximaal 2% risico per trade.";

const FEE = EXECUTION_COST_RATE;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const REASONS = new Set(["advies", "stop", "doel", "72u"]);
const SKIP_REASONS = new Set(["geen_verse_koers", "ongeldige_niveaus", "te_weinig_cash"]);
const ACTION_TYPES = new Set(["buy", "hold", "sell"]);
const SKIP_REPEAT_MS = 10 * 60 * 1000;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const cleanSymbol = (value) => {
  const symbol = String(value || "").toUpperCase();
  return SYMBOL.test(symbol) ? symbol : null;
};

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
  const score = Number(trade.adviceScore), expectedMovePct = Number(trade.expectedMovePct), plannedRr = Number(trade.plannedRr);
  return { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit, units, allocation,
    net, reason: REASONS.has(trade.reason) ? trade.reason : "advies",
    fee: Number.isFinite(fee) && fee >= 0 ? fee : round(allocation * FEE + units * exit * FEE, 6),
    adviceScore: Number.isFinite(score) ? score : null, expectedMovePct: Number.isFinite(expectedMovePct) ? expectedMovePct : null,
    plannedRr: Number.isFinite(plannedRr) ? plannedRr : null };
}

function cleanPendingAlert(event) {
  if (!event || typeof event !== "object" || !isNum(Number(event.at)) || !["opened", "closed"].includes(event.type)) return null;
  const symbol = cleanSymbol(event.symbol);
  if (!symbol) return null;
  const entry = Number(event.entry), stop = Number(event.stop), target = Number(event.target);
  const allocation = Number(event.allocation), net = Number(event.net);
  const exit = Number(event.exit);
  return { type: event.type, symbol, at: Number(event.at),
    entry: isNum(entry) && entry > 0 ? entry : null, stop: isNum(stop) && stop > 0 ? stop : null,
    target: isNum(target) && target > 0 ? target : null,
    allocation: isNum(allocation) && allocation >= 0 ? allocation : null,
    exit: isNum(exit) && exit > 0 ? exit : null, net: isNum(net) ? round(net, 4) : null,
    reason: String(event.reason || "").slice(0, 60) || null };
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const entry = Number(position.entry), stop = Number(position.stop), target = Number(position.target);
  const allocation = Number(position.allocation), units = Number(position.units), openedAt = Number(position.openedAt);
  if (![entry, stop, target, allocation, units, openedAt].every(Number.isFinite) ||
      !(entry > 0) || !(stop > 0 && stop < entry) || !(target > entry) || !(allocation > 0) || !(units > 0)) return null;
  const entryFee = Number(position.entryFee);
  const score = Number(position.adviceScore), expectedMovePct = Number(position.expectedMovePct), plannedRr = Number(position.plannedRr);
  return { symbol: String(position.symbol).toUpperCase(), entry, stop, target, allocation, units, openedAt,
    adviceAt: isNum(Number(position.adviceAt)) ? Number(position.adviceAt) : openedAt,
    entryFee: Number.isFinite(entryFee) && entryFee >= 0 ? entryFee : round(units * entry * FEE, 6),
    adviceScore: Number.isFinite(score) ? score : null, expectedMovePct: Number.isFinite(expectedMovePct) ? expectedMovePct : null,
    plannedRr: Number.isFinite(plannedRr) ? plannedRr : null };
}

function cleanAction(action) {
  if (!action || typeof action !== "object" || !ACTION_TYPES.has(action.type)) return null;
  const symbol = cleanSymbol(action.symbol);
  const at = Number(action.at);
  if (!symbol || !Number.isFinite(at)) return null;
  const price = Number(action.price), allocation = Number(action.allocation), net = Number(action.net);
  return { type: action.type, symbol, at, price: Number.isFinite(price) && price > 0 ? price : null,
    allocation: Number.isFinite(allocation) && allocation >= 0 ? allocation : null,
    net: Number.isFinite(net) ? round(net, 4) : null, reason: String(action.reason || "").slice(0, 60) || null };
}

export function normalizeRegiePortfolio(value, { initialCash = PAPER_BUDGET_EUR } = {}) {
  const requested = Number(initialCash);
  const fallback = isNum(requested) && requested > 0 ? requested : PAPER_BUDGET_EUR;
  const base = { version: REGIE_PORTFOLIO_VERSION, initialCash: fallback, cash: fallback, realized: 0, wins: 0, losses: 0,
    positions: [], position: null, trades: [], actions: [], pendingAlerts: [], lastAction: null, lastSkip: null, updatedAt: null };
  if (!value || typeof value !== "object") return base;
  const storedInitial = Number(value.initialCash);
  base.initialCash = isNum(storedInitial) && storedInitial > 0 ? storedInitial : fallback;
  const cash = Number(value.cash);
  base.cash = isNum(cash) && cash >= 0 ? cash : base.initialCash;
  base.realized = isNum(Number(value.realized)) ? Number(value.realized) : 0;
  base.wins = Math.max(0, Math.floor(Number(value.wins) || 0));
  base.losses = Math.max(0, Math.floor(Number(value.losses) || 0));
  const rawPositions = Array.isArray(value.positions) ? value.positions : value.position ? [value.position] : [];
  base.positions = rawPositions.map(cleanPosition).filter(Boolean).slice(0, REGIE_MAX_POSITIONS);
  base.position = base.positions[0] || null;
  base.trades = (Array.isArray(value.trades) ? value.trades : []).map(cleanTrade).filter(Boolean).slice(-REGIE_MAX_TRADES);
  base.actions = (Array.isArray(value.actions) ? value.actions : []).map(cleanAction).filter(Boolean).slice(-REGIE_MAX_ACTIONS);
  base.lastAction = cleanAction(value.lastAction);
  if (value.lastSkip && typeof value.lastSkip === "object" && isNum(Number(value.lastSkip.at)) && SKIP_REASONS.has(value.lastSkip.reason)) {
    const symbol = value.lastSkip.symbol ? String(value.lastSkip.symbol).toUpperCase() : null;
    base.lastSkip = { at: Number(value.lastSkip.at), reason: value.lastSkip.reason, symbol: symbol && SYMBOL.test(symbol) ? symbol : null };
  }
  base.pendingAlerts = (Array.isArray(value.pendingAlerts) ? value.pendingAlerts : [])
    .map(cleanPendingAlert).filter(Boolean).slice(-REGIE_MAX_PENDING_ALERTS);
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  return base;
}

function levelsFor(candidate, advice, entry) {
  const levels = candidate?.levels && typeof candidate.levels === "object" ? candidate.levels : advice?.levels || {};
  let stop = Number(levels.stop);
  if (!(stop > 0 && stop < entry)) stop = entry * (1 - REGIE_DEFAULT_STOP_PCT);
  let target = Number(levels.target);
  if (!(target > entry)) target = entry * (1 + REGIE_DEFAULT_TARGET_PCT);
  return { stop, target };
}

// Werkt de fictieve REGIE-portefeuille bij op één adviesmoment. Open posities
// worden eerst getoetst op uitstap; daarna worden nieuwe KOOP-adviezen geopend
// tot het maximum aantal posities. Zonder verkoopreden blijft een positie staan
// (aanhouden) en wordt er niets extra's opgeslagen.
export function updateRegiePortfolio(previous, { advice = null, quotes = new Map(), now = Date.now(), initialCash } = {}) {
  const base = normalizeRegiePortfolio(previous, { initialCash });
  const stamp = isNum(now) ? now : Date.now();
  let cash = base.cash, realized = base.realized, wins = base.wins, losses = base.losses;
  let positions = base.positions.map((position) => ({ ...position }));
  const trades = [...base.trades], actions = [...base.actions];
  let lastSkip = base.lastSkip, lastAction = base.lastAction;
  const events = [], openedPositions = [], closedTrades = [], heldSymbols = [];
  let changed = false, opened = false, closed = false;

  const skip = (reason, symbol) => {
    if (lastSkip && lastSkip.reason === reason && lastSkip.symbol === symbol && stamp - lastSkip.at < SKIP_REPEAT_MS) return;
    lastSkip = { at: stamp, reason, symbol };
    changed = true;
  };
  const recordAction = (action) => {
    const clean = cleanAction(action);
    if (!clean) return;
    lastAction = clean;
    actions.push(clean);
    while (actions.length > REGIE_MAX_ACTIONS) actions.shift();
  };

  const sellRows = Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : [];
  for (const position of positions) {
    const quote = quoteFor(quotes, position.symbol);
    if (!quote) { heldSymbols.push(position.symbol); continue; }
    const sellRow = sellRows.find((row) =>
      row && row.advice === "VERKOOP" && String(row.symbol || "").toUpperCase() === position.symbol);
    const reason = sellRow ? "advies" : quote.bid <= position.stop ? "stop"
      : quote.bid >= position.target ? "doel" : stamp - position.openedAt >= REGIE_MAX_HOLD_MS ? "72u" : null;
    if (!reason) { heldSymbols.push(position.symbol); continue; }
    const proceeds = position.units * quote.bid * (1 - FEE);
    const exitFee = position.units * quote.bid * FEE;
    const net = proceeds - position.allocation;
    cash += proceeds;
    realized += net;
    if (net > 0) wins += 1;
    else if (net < 0) losses += 1;
    const trade = { symbol: position.symbol, openedAt: position.openedAt, closedAt: stamp, entry: position.entry,
      exit: quote.bid, units: position.units, allocation: position.allocation, net: round(net, 6), reason,
      fee: round((position.entryFee || 0) + exitFee, 6),
      adviceScore: position.adviceScore ?? null, expectedMovePct: position.expectedMovePct ?? null, plannedRr: position.plannedRr ?? null };
    trades.push(trade);
    while (trades.length > REGIE_MAX_TRADES) trades.shift();
    closedTrades.push(trade);
    events.push({ type: "closed", symbol: position.symbol, at: stamp, entry: position.entry, exit: quote.bid,
      net: round(net, 4), reason, allocation: position.allocation });
    recordAction({ type: "sell", symbol: position.symbol, at: stamp, price: quote.bid, allocation: position.allocation, net: round(net, 4), reason });
    positions = positions.filter((item) => item !== position);
    closed = true;
    changed = true;
  }

  if (!closed && positions.length < REGIE_MAX_POSITIONS) {
    const rows = Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [];
    const koopRows = rows.filter((row) => row && row.advice === "KOOP" && SYMBOL.test(String(row.symbol || "").toUpperCase()));
    const topSymbol = advice?.verdict === "KOOP" ? cleanSymbol(advice.symbol) : null;
    const candidates = [];
    const seen = new Set(positions.map((position) => position.symbol));
    const addCandidate = (candidate) => {
      const symbol = cleanSymbol(candidate?.symbol);
      if (!symbol || seen.has(symbol)) return;
      seen.add(symbol);
      candidates.push({ ...candidate, symbol });
    };
    if (topSymbol) {
      const topRow = koopRows.find((row) => cleanSymbol(row.symbol) === topSymbol);
      if (topRow) addCandidate(topRow);
      else addCandidate({ symbol: topSymbol, levels: advice?.levels || {} });
    }
    for (const row of koopRows) addCandidate(row);
    for (let index = 0; index < candidates.length; index++) {
      if (positions.length >= REGIE_MAX_POSITIONS) break;
      const candidate = candidates[index];
      const symbol = candidate.symbol;
      const quote = quoteFor(quotes, symbol);
      if (!quote || !(quote.ask > 0)) { skip("geen_verse_koers", symbol); continue; }
      if (!(cash > 0.01)) { skip("te_weinig_cash", symbol); continue; }
      const entry = quote.ask;
      const { stop, target } = levelsFor(candidate, advice, entry);
      const lossFraction = 1 - (stop * (1 - FEE)) / (entry * (1 + FEE));
      if (!(lossFraction > 0)) { skip("ongeldige_niveaus", symbol); continue; }
      const maxRisk = cash * REGIE_RISK_LIMIT_PCT;
      const slots = Math.max(1, Math.min(REGIE_MAX_POSITIONS - positions.length, candidates.length - index));
      const allocation = Math.floor(Math.min(cash / slots, maxRisk / lossFraction) * 100) / 100;
      if (!(allocation > 0.01)) { skip("te_weinig_cash", symbol); continue; }
      const units = allocation / (entry * (1 + FEE));
      const entryFee = units * entry * FEE;
      const lossAtStop = allocation - units * stop * (1 - FEE);
      if (lossAtStop > maxRisk + 1e-6) { skip("ongeldige_niveaus", symbol); continue; }
      const adviceRow = koopRows.find((row) => cleanSymbol(row.symbol) === symbol) || candidate;
      const score = Number(adviceRow?.score ?? (advice?.symbol === symbol ? advice?.score : NaN));
      const expectedMovePct = round(((target / entry) - 1) * 100, 2);
      const plannedRr = round((target - entry) / (entry - stop), 2);
      const position = { symbol, entry, stop, target, allocation, units, openedAt: stamp, adviceAt: stamp, entryFee: round(entryFee, 6),
        adviceScore: Number.isFinite(score) ? score : null, expectedMovePct, plannedRr };
      positions.push(position);
      cash -= allocation;
      opened = true;
      changed = true;
      openedPositions.push(position);
      events.push({ type: "opened", symbol, at: stamp, entry, stop, target, allocation, units, reason: "KOOP-advies" });
      recordAction({ type: "buy", symbol, at: stamp, price: entry, allocation, reason: "KOOP-advies" });
    }
  }

  const portfolio = { version: REGIE_PORTFOLIO_VERSION, initialCash: base.initialCash, cash: round(cash, 6),
    realized: round(realized, 6), wins, losses, positions, position: positions[0] || null, trades, actions,
    pendingAlerts: base.pendingAlerts, lastAction, lastSkip, updatedAt: changed ? stamp : base.updatedAt };
  return { portfolio, changed, opened, closed, events, openedPositions, closedTrades, heldSymbols };
}

export function summarizeRegiePortfolio(value, { quotes = new Map(), paperPortfolio = null, now = Date.now() } = {}) {
  const base = normalizeRegiePortfolio(value);
  const positions = base.positions.map((position) => {
    const quote = quoteFor(quotes, position.symbol);
    const mark = quote ? quote.bid : null;
    const positionValue = mark !== null ? position.units * mark * (1 - FEE) : position.allocation;
    return {
      symbol: position.symbol, entry: position.entry, stop: position.stop, target: position.target,
      allocation: position.allocation, units: position.units, openedAt: position.openedAt, mark,
      openPnl: mark !== null ? round(positionValue - position.allocation, 4) : null,
      openPnlPct: mark !== null && position.allocation > 0 ? round(((positionValue - position.allocation) / position.allocation) * 100, 2) : null,
      valueEur: round(positionValue, 2), status: "aanhouden", adviceScore: position.adviceScore,
      expectedMovePct: position.expectedMovePct, plannedRr: position.plannedRr
    };
  });
  const positionValue = positions.reduce((sum, position) => sum + (position.valueEur || 0), 0);
  const equity = base.cash + positionValue;
  const netPnl = equity - base.initialCash;
  const closedTrades = base.wins + base.losses;
  const paperbot = paperPortfolio && typeof paperPortfolio === "object" ? {
    equity: isNum(Number(paperPortfolio.equity)) ? round(Number(paperPortfolio.equity), 2) : null,
    netPnl: isNum(Number(paperPortfolio.netPnl)) ? round(Number(paperPortfolio.netPnl), 2) : null,
    roiPct: isNum(Number(paperPortfolio.roiPct)) ? round(Number(paperPortfolio.roiPct), 2) : null,
    closedTrades: isNum(Number(paperPortfolio.closedTrades)) ? Math.max(0, Math.floor(Number(paperPortfolio.closedTrades))) : null
  } : null;
  const at = isNum(now) ? now : Date.now();
  return {
    version: REGIE_PORTFOLIO_VERSION, readOnly: true, orderPlaced: false, paperOrdersOnly: true, evaluatedAt: at,
    initialCash: base.initialCash, cash: round(base.cash, 2), equity: round(equity, 2), netPnl: round(netPnl, 2),
    roiPct: base.initialCash > 0 ? round((netPnl / base.initialCash) * 100, 2) : null,
    realized: round(base.realized, 2), wins: base.wins, losses: base.losses, closedTrades,
    winRatePct: closedTrades ? round((base.wins / closedTrades) * 100, 1) : null,
    avgNetEur: closedTrades ? round(base.realized / closedTrades, 3) : null,
    openPositions: positions.length, maxPositions: REGIE_MAX_POSITIONS, positions, position: positions[0] || null,
    trades: [...base.trades].reverse().slice(0, 20).map((trade) => ({ ...trade, net: round(trade.net, 2), fee: round(trade.fee, 4) })),
    actions: [...base.actions].reverse().slice(0, 12), lastAction: base.lastAction,
    lastSkip: base.lastSkip, rule: REGIE_RULE,
    benchmark: { cash: { equity: base.initialCash, netPnl: 0, roiPct: 0 }, paperbot },
    updatedAt: base.updatedAt
  };
}
