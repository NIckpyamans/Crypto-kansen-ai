// Proefportfolio's: three hypothetical wallets that run on the same public
// market scans as the paperbot. They have their own entry rules, risk limits
// and cash, stored in the paper state under shadowPortfolios. This module never
// changes the official paperbot and never places an order.
import { EXECUTION_COST_RATE } from "./config.js";

export const SHADOW_PORTFOLIOS = Object.freeze([
  { id: "early", name: "Vroeg instappen", entry: "momentum", regime: "not-risk-off",
    riskPct: 0.02, maxDailyLoss: 0.02, maxTotalLoss: 0.07,
    rule: "Momentum 0,5–8% zonder te wachten op uitbraak of retest." },
  { id: "risk-on", name: "Alleen risk-on", entry: "confirmed", regime: "risk-on",
    riskPct: 0.02, maxDailyLoss: 0.02, maxTotalLoss: 0.07,
    rule: "Alleen bevestigde setups als CHIEF risk-on ziet." },
  { id: "cautious", name: "Voorzichtig risico", entry: "confirmed", regime: "not-risk-off",
    riskPct: 0.01, maxDailyLoss: 0.01, maxTotalLoss: 0.035,
    rule: "Zelfde instap als de paperbot, met 1% risico per trade en striktere dag- en totaalstop." }
]);
export const SHADOW_INITIAL_CASH = 5;
export const SHADOW_STOP_PCT = 0.009;
export const SHADOW_TARGET_PCT = 0.05;
export const SHADOW_MAX_HOLD_MS = 72 * 3600000;
export const SHADOW_MAX_TRADES = 20;
const FEE = EXECUTION_COST_RATE;
const BLOCK_LABELS = Object.freeze({ "daily-loss": "dagstop geraakt", "total-loss": "totaalstop geraakt" });
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const dayKey = (at) => new Date(at).toISOString().slice(0, 10);
const fresh = (quote, now) => Boolean(quote) && Number.isFinite(quote.at) && quote.at <= now && now - quote.at <= 90000 &&
  Number.isFinite(quote.bid) && Number.isFinite(quote.ask) && quote.bid > 0 && quote.ask >= quote.bid;

function cleanTrade(trade) {
  if (!trade || typeof trade !== "object" || !SYMBOL.test(String(trade.symbol || ""))) return null;
  const entry = Number(trade.entry), exit = Number(trade.exit), net = Number(trade.net);
  const openedAt = Number(trade.openedAt), closedAt = Number(trade.closedAt);
  if (![entry, exit, openedAt, closedAt].every(Number.isFinite) || !(entry > 0) || !(exit > 0) || !Number.isFinite(net)) return null;
  return { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit, net, reason: String(trade.reason || "closed") };
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const entry = Number(position.entry), stop = Number(position.stop), target = Number(position.target);
  const allocation = Number(position.allocation), units = Number(position.units), openedAt = Number(position.openedAt);
  if (![entry, stop, target, allocation, units, openedAt].every(Number.isFinite) ||
      !(entry > 0) || !(stop > 0) || !(target > entry) || !(allocation > 0) || !(units > 0)) return null;
  return { symbol: String(position.symbol).toUpperCase(), entry, stop, target, allocation, units, openedAt };
}

function normalizeItem(source) {
  const src = source && typeof source === "object" ? source : {};
  const initialCash = isNum(src.initialCash) && src.initialCash > 0 ? src.initialCash : SHADOW_INITIAL_CASH;
  const wins = Math.max(0, Math.floor(Number(src.wins) || 0));
  const losses = Math.max(0, Math.floor(Number(src.losses) || 0));
  return {
    initialCash, cash: isNum(src.cash) ? src.cash : initialCash,
    realized: isNum(src.realized) ? src.realized : 0,
    wins, losses, tradesCount: Math.max(wins + losses, Math.max(0, Math.floor(Number(src.tradesCount) || 0))),
    position: cleanPosition(src.position),
    trades: (Array.isArray(src.trades) ? src.trades : []).map(cleanTrade).filter(Boolean).slice(-SHADOW_MAX_TRADES),
    day: src.day && typeof src.day === "object" && isNum(src.day.net) ? { day: String(src.day.day || ""), net: src.day.net } : null,
    blocked: typeof src.blocked === "string" ? src.blocked : null
  };
}

export function normalizeShadowPortfolios(value = null) {
  const base = { version: 1, since: isNum(value?.since) ? value.since : null, updatedAt: isNum(value?.updatedAt) ? value.updatedAt : null, items: {} };
  for (const def of SHADOW_PORTFOLIOS) base.items[def.id] = normalizeItem(value?.items?.[def.id]);
  return base;
}

function regimeAllowed(def, market) {
  const regime = market?.regime;
  if (regime !== "risk-on" && regime !== "neutral") return false;
  return !(def.regime === "risk-on" && regime !== "risk-on");
}

function entryCandidate(def, market, now) {
  if (!regimeAllowed(def, market)) return null;
  for (const candidate of Array.isArray(market?.candidates) ? market.candidates : []) {
    const quote = candidate?.quote;
    if (!fresh(quote, now) || candidate.verticalMove === true || candidate.momentumAligned !== true || candidate.plan?.valid !== true) continue;
    if (def.entry === "confirmed" && candidate.confirmed !== true) continue;
    return { candidate, quote };
  }
  return null;
}

function lossLimit(def, item, now) {
  const totalLoss = item.initialCash > 0 ? Math.max(0, -item.realized) / item.initialCash : 0;
  if (totalLoss >= def.maxTotalLoss) return "total-loss";
  const dailyNet = item.day?.day === dayKey(now) ? item.day.net : 0;
  const dailyLoss = item.initialCash > 0 ? Math.max(0, -dailyNet) / item.initialCash : 0;
  if (dailyLoss >= def.maxDailyLoss) return "daily-loss";
  return null;
}

function exitReason(item, market, quote, now) {
  const position = item.position;
  if (quote.bid <= position.stop) return "stop";
  if (quote.bid >= position.target) return "target";
  if (now - position.openedAt >= SHADOW_MAX_HOLD_MS) return "timeout";
  const technical = market.tracked?.[position.symbol]?.technical;
  if (technical?.fiveMinute?.available && technical?.fifteenMinute?.available &&
      !(technical.fiveMinute.bullish === true && technical.fifteenMinute.bullish === true)) return "trend-break";
  return null;
}

function openPosition(def, item, candidate, quote, now) {
  const allocation = Math.min(item.cash, (item.cash * def.riskPct) / (SHADOW_STOP_PCT + 2 * FEE));
  if (!(allocation > 0)) return false;
  const entry = quote.ask;
  item.cash -= allocation;
  item.position = {
    symbol: String(candidate.symbol).toUpperCase(), entry,
    stop: entry * (1 - SHADOW_STOP_PCT), target: entry * (1 + SHADOW_TARGET_PCT),
    allocation, units: allocation / (entry * (1 + FEE)), openedAt: now
  };
  item.blocked = null;
  return true;
}

function closePosition(item, bid, reason, now) {
  const position = item.position;
  const proceeds = position.units * bid * (1 - FEE);
  const net = proceeds - position.allocation;
  item.cash += proceeds;
  item.realized += net;
  item.tradesCount += 1;
  if (net > 0.0000001) item.wins += 1;
  else if (net < -0.0000001) item.losses += 1;
  const trade = { symbol: position.symbol, openedAt: position.openedAt, closedAt: now, entry: position.entry, exit: bid, net, reason };
  item.trades = [...item.trades, trade].slice(-SHADOW_MAX_TRADES);
  const today = dayKey(now);
  item.day = item.day?.day === today ? { day: today, net: item.day.net + net } : { day: today, net };
  item.position = null;
}

// Run one market scan for every proefportfolio. A position is managed first;
// a flat portfolio checks its entry rule and risk limits. A close does not
// re-enter in the same scan. The official paperbot state is never read or
// changed here.
export function updateShadowPortfolios(value, market = {}, now = Date.now()) {
  const next = normalizeShadowPortfolios(value);
  let changed = !isNum(value?.since);
  if (!next.since) next.since = now;
  for (const def of SHADOW_PORTFOLIOS) {
    const item = next.items[def.id];
    if (item.position) {
      const quote = market?.quotes instanceof Map ? market.quotes.get(item.position.symbol) : market?.quotes?.[item.position.symbol];
      if (!fresh(quote, now)) continue;
      const reason = exitReason(item, market, quote, now);
      if (reason) { closePosition(item, quote.bid, reason, now); changed = true; }
      continue;
    }
    const limit = lossLimit(def, item, now);
    if (item.blocked !== limit) { item.blocked = limit; changed = true; }
    if (limit) continue;
    const pick = entryCandidate(def, market, now);
    if (pick && openPosition(def, item, pick.candidate, pick.quote, now)) changed = true;
  }
  next.updatedAt = changed ? now : next.updatedAt;
  return next;
}

export function summarizeShadowPortfolios(value, quotes = new Map(), now = Date.now()) {
  const base = normalizeShadowPortfolios(value);
  const items = SHADOW_PORTFOLIOS.map((def) => {
    const item = base.items[def.id];
    const pos = item.position;
    const quote = pos ? (quotes instanceof Map ? quotes.get(pos.symbol) : quotes?.[pos.symbol]) : null;
    const mark = quote && !quote.stale && isNum(quote.bid) && quote.bid > 0 ? quote.bid : null;
    const positionValue = pos ? (mark !== null ? pos.units * mark * (1 - FEE) : pos.allocation) : 0;
    const equity = item.cash + positionValue;
    const netPnl = equity - item.initialCash;
    const openPnl = pos ? positionValue - pos.allocation : 0;
    return {
      id: def.id, name: def.name, rule: def.rule, riskPct: round(def.riskPct * 100, 1),
      maxDailyLoss: round(def.maxDailyLoss * 100, 1), maxTotalLoss: round(def.maxTotalLoss * 100, 1),
      initialCash: round(item.initialCash, 2), cash: round(item.cash, 2), equity: round(equity, 2),
      realized: round(item.realized, 2), netPnl: round(netPnl, 2),
      roiPct: item.initialCash > 0 ? round((netPnl / item.initialCash) * 100, 2) : 0,
      tradesCount: item.tradesCount, wins: item.wins, losses: item.losses,
      blocked: item.blocked, blockedLabel: item.blocked ? BLOCK_LABELS[item.blocked] || item.blocked : null,
      position: pos ? {
        symbol: pos.symbol, entry: pos.entry, stop: pos.stop, target: pos.target, openedAt: pos.openedAt, mark,
        openPnl: round(openPnl, 2), openPnlPct: pos.allocation > 0 ? round((openPnl / pos.allocation) * 100, 2) : 0
      } : null,
      trades: item.trades.slice(-5).reverse().map((trade) => ({
        symbol: trade.symbol, openedAt: trade.openedAt, closedAt: trade.closedAt,
        entry: trade.entry, exit: trade.exit, net: round(trade.net, 2), reason: trade.reason
      }))
    };
  });
  return { version: 1, since: base.since || null, updatedAt: base.updatedAt || null, items };
}
