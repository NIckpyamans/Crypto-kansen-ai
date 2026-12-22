// Live execution layer. The paper state machine stays the only thing that
// decides when to buy or sell; this module mirrors those two moments to Bitvavo
// with real market orders, or refuses to and says why.
//
// Safety rules that are not configurable at runtime:
// - paper is the default and the ledger never gains a live position by itself;
// - a buy needs LIVE_TRADING_ENABLED=1, trade credentials, a healthy planner and
//   the typed confirmation phrase, checked again on every order;
// - a sell is never gated on the planner or the data: leaving a real position
//   open while the paper register already closed it is the bigger risk;
// - a single market buy per paper position, a single market sell when it closes;
// - any error, unfilled order or unexpected balance stops live mode and needs a
//   human to switch it back on;
// - the bot never sells coins it did not buy and never cancels other orders.
import { schedulerDay } from './cadence.js';
import { EXECUTION_COST_RATE, LIVE_MIN_EVIDENCE_TRADES } from './config.js';
import { evaluateTrades } from './shadow-evaluation.js';
import { getOrder, placeMarketBuy, placeMarketSell, readBalances, readOpenOrders } from './bitvavo-order.js';

export const LIVE_CONFIRM_PHRASE = 'ACTIEF HANDELEN';
const AUDIT_LIMIT = 50;
const TRADE_LIMIT = 100;

export function liveMasterEnabled(env = process.env) {
  return String(env.LIVE_TRADING_ENABLED || '').trim() === '1';
}

// No fixed order cap by default: the live order mirrors the risk-sized paper
// allocation, limited by the free EUR balance minus a small fee reserve. An
// explicit LIVE_MAX_ORDER_EUR can still lower the cap. The daily loss limit is
// an amount when set, otherwise a share (default 10%) of the EUR balance at the
// start of the live trading day.
export function liveCaps(env = process.env) {
  const maxOrder = Number(env.LIVE_MAX_ORDER_EUR);
  const dailyLoss = Number(env.LIVE_DAILY_LOSS_EUR);
  const dailyPct = Number(env.LIVE_DAILY_LOSS_PCT);
  return {
    maxOrderEur: Number.isFinite(maxOrder) && maxOrder > 0 ? maxOrder : null,
    dailyLossEur: Number.isFinite(dailyLoss) && dailyLoss > 0 ? dailyLoss : null,
    dailyLossPct: Number.isFinite(dailyPct) && dailyPct > 0 && dailyPct <= 100 ? dailyPct / 100 : 0.1
  };
}

// One order may use the whole free EUR balance, but never the fee reserve. The
// paperbot sizes the allocation from its own risk limit (about 2% of its pot);
// a market order therefore cannot spend more than this amount.
export function liveSpendableEur(eurAvailable, caps = liveCaps()) {
  const available = Number(eurAvailable);
  if (!(available > 0)) return 0;
  let spendable = available * (1 - EXECUTION_COST_RATE);
  if (Number.isFinite(caps?.maxOrderEur) && caps.maxOrderEur > 0) spendable = Math.min(spendable, caps.maxOrderEur);
  return Math.floor(spendable * 100) / 100;
}

// One sizing rule for the live mirror and the execution preflight: the paper
// stake share (allocation / pot) of the spendable live balance, in whole cents.
// Keeping it here prevents the preflight from promising a different order size.
export function liveOrderSizing({ allocation = 0, cash = 0, eurAvailable, caps = liveCaps() } = {}) {
  const spendable = liveSpendableEur(eurAvailable, caps);
  const paperAllocation = Math.max(0, Number(allocation) || 0);
  const paperPot = paperAllocation + Math.max(0, Number(cash) || 0);
  const paperShare = paperPot > 0 ? Math.min(1, paperAllocation / paperPot) : 1;
  const amountEur = Math.floor(Math.min(spendable * paperShare, spendable) * 100) / 100;
  return { spendable, paperShare, amountEur };
}

export function liveDailyLossLimit(book, caps = liveCaps()) {
  if (Number.isFinite(caps?.dailyLossEur) && caps.dailyLossEur > 0) return caps.dailyLossEur;
  const base = Number(book?.day?.baseEur);
  return Number.isFinite(base) && base > 0 ? base * (caps?.dailyLossPct ?? 0.1) : null;
}

export const tradingMode = state => (state?.tradingMode === 'live' ? 'live' : 'paper');
export const liveBook = state => state?.live || { audit: [], position: null, trades: [], blocked: null };

const credentialsPresent = env => Boolean(env.BITVAVO_API_KEY?.trim() && env.BITVAVO_API_SECRET?.trim());

// Profit evidence comes only from closed paper trades in the current register.
// A real order needs at least 10 closed trades and a 95% band of average net
// euro per trade that lies completely above zero.
export function liveEvidence(state) {
  const nets = (Array.isArray(state?.events) ? state.events : [])
    .filter(event => event?.type === 'closed' && Number.isFinite(event.net))
    .map(event => ({ net: event.net }));
  const evaluation = evaluateTrades(nets);
  const realized = nets.reduce((sum, trade) => sum + trade.net, 0);
  const round = value => Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null;
  return {
    minTrades: LIVE_MIN_EVIDENCE_TRADES,
    closedTrades: nets.length,
    wins: nets.filter(trade => trade.net > 0).length,
    losses: nets.filter(trade => trade.net < 0).length,
    realized: round(realized),
    mean: evaluation.mean,
    lower: evaluation.lower,
    upper: evaluation.upper,
    verdict: evaluation.status,
    passed: nets.length >= LIVE_MIN_EVIDENCE_TRADES && evaluation.status === 'beter'
  };
}

// Everything that must hold before a real buy may be sent. Used by the toggle
// endpoint and re-checked in the minute loop. A sell ignores this list.
export function readinessBlockers({ state, env = process.env } = {}) {
  const blockers = [];
  const add = (code, message) => blockers.push({ code, message });
  const evidence = liveEvidence(state);
  if (!evidence.passed) {
    const detail = evidence.closedTrades < evidence.minTrades
      ? `Nog ${evidence.minTrades - evidence.closedTrades} van ${evidence.minTrades} afgesloten papertrades nodig; nu ${evidence.closedTrades} met netto €${Number(evidence.realized || 0).toFixed(2)}.`
      : `De 95%-band van het gemiddelde netto resultaat per papertrade ligt niet boven €0 (${evidence.closedTrades} trades, netto €${Number(evidence.realized || 0).toFixed(2)}).`;
    add('profit_evidence_missing', `Nog geen bewezen winst in het papierregister. ${detail}`);
  }
  if (!liveMasterEnabled(env)) add('master_switch_off', 'Zet LIVE_TRADING_ENABLED=1 in Vercel voordat echte handel aangaat.');
  if (!credentialsPresent(env)) add('credentials_missing', 'Bitvavo API-sleutel met handelsrechten ontbreekt.');
  if (state?.mode !== 'paper') add('ledger_unrecognized', 'Het paperregister is niet herkend.');
  if (state?.cadence?.ready !== true) add('scheduler_not_ready', 'De minuutplanner heeft nog geen zes opeenvolgende vertrouwde oproepen.');
  if (state?.lastCheck?.entryReady === false) add('market_data_incomplete', 'De laatste marktcontrole had onvolledige koersdata.');
  if (state?.paused) add('paper_paused', 'De paperproef staat gepauzeerd.');
  if (liveBook(state).blocked) add('manual_rearm_required', 'Echte handel is eerder gestopt door een fout; zet de schakelaar eerst uit en weer aan.');
  return blockers;
}

export async function livePreflight({ env = process.env, fetcher, now } = {}) {
  const checkedAt = Number.isFinite(now) ? now : Date.now();
  try {
    const balances = await readBalances({ env, fetcher, now });
    const openOrders = await readOpenOrders({ env, fetcher, now });
    const holdings = balances
      .filter(row => Number(row.available) > 0 || Number(row.inOrder) > 0)
      .map(row => ({ symbol: row.symbol, available: Number(row.available) || 0, inOrder: Number(row.inOrder) || 0 }));
    const eur = holdings.find(row => row.symbol === 'EUR');
    return { ok: true, checkedAt, eurAvailable: eur?.available ?? 0,
      holdings, openOrders: openOrders.length, ordersReadable: true };
  } catch (error) {
    return { ok: false, checkedAt, error: error.message,
      eurAvailable: null, holdings: null, openOrders: null, ordersReadable: false };
  }
}

export function preflightBlockers(preflight, symbol = null) {
  if (!preflight?.ok) return [{ code: 'bitvavo_unreachable', message: 'Bitvavo is niet bereikbaar: ' + (preflight?.error || 'onbekend') }];
  const blockers = [];
  if (!(preflight.eurAvailable > 0.01)) blockers.push({ code: 'eur_balance_empty', message: 'Geen vrij EUR-saldo op Bitvavo.' });
  if (!(preflight.openOrders === 0)) blockers.push({ code: 'open_orders_exist', message: 'Er staan nog open orders op Bitvavo; ruim die eerst op.' });
  if (symbol && (preflight.holdings || []).some(row => row.symbol === symbol && (row.available > 0 || row.inOrder > 0))) {
    blockers.push({ code: 'existing_balance', message: `Je hebt al ${symbol} op Bitvavo; de bot koopt niet bij en verkoopt jouw munten niet.` });
  }
  return blockers;
}

// One-way safety stop: back to paper, keep the reason, ask for a human re-arm.
export function stopLive(state, reason, now = Date.now()) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  state.tradingMode = 'paper';
  book.blocked = { at: now, reason };
  book.audit = [...(book.audit || []), { type: 'live-stopped', reason, at: now }].slice(-AUDIT_LIMIT);
  state.events = [...(state.events || []), { type: 'live-stopped', at: now, reason }];
  return state;
}

export function startLive(state, now = Date.now()) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  state.tradingMode = 'live';
  book.enabledAt = now;
  book.blocked = null;
  book.audit = [...(book.audit || []), { type: 'live-started', at: now }].slice(-AUDIT_LIMIT);
  state.events = [...(state.events || []), { type: 'live-started', at: now }];
  return state;
}

export function liveSummary(state, preflight = null, env = process.env) {
  const book = liveBook(state);
  return { mode: tradingMode(state), masterEnabled: liveMasterEnabled(env), caps: liveCaps(env),
    enabledAt: book.enabledAt || null, blocked: book.blocked || null, position: book.position || null,
    trades: (book.trades || []).slice(-10), audit: (book.audit || []).slice(-10),
    paperRecord: { wins: Number(state?.wins) || 0, losses: Number(state?.losses) || 0,
      realized: Number.isFinite(state?.realized) ? state.realized : null },
    evidence: liveEvidence(state), blockers: readinessBlockers({ state, env }), preflight };
}

function operatorId(kind, at, symbol) {
  return `ck-${Number(at) || 0}-${String(symbol || '').toUpperCase()}-${kind}`.slice(0, 64);
}

async function settle(order, { market, env, fetcher, now, attempts = 4, waitMs = 400 }) {
  let current = order;
  for (let attempt = 0; attempt < attempts && current.status !== 'filled'; attempt++) {
    if (!current.orderId) break;
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    current = await getOrder({ market, orderId: current.orderId, env, fetcher, now });
  }
  return current;
}

// Mirrors one paper decision to Bitvavo. Called from the minute loop only.
export async function syncLive(state, { market, env = process.env, now = Date.now(), fetcher, attempts = 4, waitMs = 400 } = {}) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  const caps = liveCaps(env);
  const log = entry => { book.audit = [...(book.audit || []), { ...entry, at: now }].slice(-AUDIT_LIMIT); };
  if (tradingMode(state) !== 'live') return { status: 'paper' };
  const position = state.position;
  const tracked = book.position;
  try {
    // The exit comes first and is never gated: the paper register already closed
    // this position, so the real one has to follow even if the planner is
    // rebuilding or a data source is unhappy.
    if (!position && tracked) {
      // Sell slightly less than bought: dust from fee rounding is safer than an
      // over-sell that Bitvavo rejects after the paper position already closed.
      const units = Math.floor(Number(tracked.units) * 0.999 * 1e8) / 1e8;
      if (!(units > 0)) {
        stopLive(state, 'sell_amount_unavailable', now);
        return { status: 'aborted', reason: 'sell_amount_unavailable' };
      }
      const sent = await placeMarketSell({ market: tracked.market, amount: units,
        operatorId: operatorId('sell', tracked.openedAt, tracked.symbol), env, fetcher, now });
      const order = await settle(sent, { market: tracked.market, env, fetcher, now, attempts, waitMs });
      if (!(order.filledAmount > 0)) {
        log({ type: 'live-sell-unfilled', symbol: tracked.symbol, orderId: order.orderId, status: order.status });
        stopLive(state, 'sell_not_filled', now);
        return { status: 'aborted', reason: 'sell_not_filled' };
      }
      const proceedsEur = order.filledAmountQuote || 0;
      const pnlEur = proceedsEur - (Number(tracked.spentEur) || 0);
      book.trades = [...(book.trades || []), { symbol: tracked.symbol, buyOrderId: tracked.orderId,
        sellOrderId: order.orderId, spentEur: tracked.spentEur, proceedsEur, pnlEur, day: schedulerDay(now), at: now }].slice(-TRADE_LIMIT);
      log({ type: 'live-sell', symbol: tracked.symbol, market: tracked.market, orderId: order.orderId,
        status: order.status, filledAmount: order.filledAmount, filledAmountQuote: proceedsEur,
        averagePrice: order.averagePrice, feePaid: order.feePaid, feeCurrency: order.feeCurrency, pnlEur });
      book.position = null;
      return { status: 'ok', position: null, trades: (book.trades || []).length };
    }

    const blockers = readinessBlockers({ state, env });
    if (blockers.length) return { status: 'skipped', blockers: blockers.map(blocker => blocker.code) };
    if (!market?.quotes) return { status: 'skipped', blockers: ['market_unavailable'] };

    if (position && !tracked) {
      const symbol = position.symbol;
      const marketId = `${symbol}-EUR`;
      const entry = Number(position.entry), stop = Number(position.stop);
      const earlyDay = schedulerDay(now);
      const earlyLoss = (book.trades || []).filter(trade => trade.day === earlyDay)
        .reduce((sum, trade) => sum + (Number(trade.pnlEur) || 0), 0);
      const earlyLimit = liveDailyLossLimit(book, caps);
      if (earlyLimit !== null && earlyLoss <= -earlyLimit) {
        stopLive(state, 'daily_loss_cap', now);
        return { status: 'aborted', reason: 'daily_loss_cap' };
      }
      if (!(entry > 0) || !(stop > 0 && stop < entry)) {
        log({ type: 'live-buy-blocked', symbol, blockers: ['stop_missing'] });
        return { status: 'skipped', blockers: ['stop_missing'] };
      }
      const preflight = await livePreflight({ env, fetcher, now });
      const preflightIssues = preflightBlockers(preflight, symbol);
      if (preflightIssues.length) {
        log({ type: 'live-buy-blocked', symbol, blockers: preflightIssues.map(issue => issue.code) });
        const hard = preflightIssues.some(issue => ['existing_balance', 'eur_balance_empty', 'open_orders_exist'].includes(issue.code));
        if (hard) {
          stopLive(state, 'preflight_' + preflightIssues[0].code, now);
          return { status: 'aborted', reason: preflightIssues[0].code };
        }
        return { status: 'skipped', blockers: preflightIssues.map(issue => issue.code) };
      }
      const day = schedulerDay(now);
      if (!book.day || book.day.day !== day) book.day = { day, baseEur: Number(preflight.eurAvailable) || 0 };
      const lossToday = (book.trades || []).filter(trade => trade.day === day)
        .reduce((sum, trade) => sum + (Number(trade.pnlEur) || 0), 0);
      const dailyLimit = liveDailyLossLimit(book, caps);
      if (dailyLimit !== null && lossToday <= -dailyLimit) {
        stopLive(state, 'daily_loss_cap', now);
        return { status: 'aborted', reason: 'daily_loss_cap' };
      }
      // Scale the paperbot's stake share to the free live balance. An all-in
      // paper trade uses nearly the whole balance; a partial paper stake uses
      // the same share of the live balance. The risk rules stay the same.
      const { paperShare, amountEur: allocation } = liveOrderSizing({
        allocation: position.allocation, cash: state.cash, eurAvailable: preflight.eurAvailable, caps
      });
      if (!(allocation >= 0.5)) {
        log({ type: 'live-buy-skipped', symbol, reason: 'allocation_too_small', allocation });
        return { status: 'skipped', blockers: ['allocation_too_small'] };
      }
      const sent = await placeMarketBuy({ market: marketId, amountQuote: allocation,
        operatorId: operatorId('buy', position.publishedAt, symbol), env, fetcher, now });
      const order = await settle(sent, { market: marketId, env, fetcher, now, attempts, waitMs });
      if (!(order.filledAmount > 0)) {
        log({ type: 'live-buy-unfilled', symbol, orderId: order.orderId, status: order.status });
        stopLive(state, 'buy_not_filled', now);
        return { status: 'aborted', reason: 'buy_not_filled' };
      }
      book.position = { symbol, market: marketId, units: order.filledAmount,
        spentEur: order.filledAmountQuote || allocation, feePaid: order.feePaid,
        feeCurrency: order.feeCurrency, orderId: order.orderId, openedAt: now,
        entry, stop, plannedStopLossPct: Math.round((1 - stop / entry) * 10000) / 100 };
      log({ type: 'live-buy', symbol, market: marketId, orderId: order.orderId, status: order.status,
        amountQuote: allocation, filledAmount: order.filledAmount, filledAmountQuote: order.filledAmountQuote,
        averagePrice: order.averagePrice, feePaid: order.feePaid, feeCurrency: order.feeCurrency,
        paperSharePct: Math.round(paperShare * 10000) / 100,
        stop, plannedStopLossPct: Math.round((1 - stop / entry) * 10000) / 100 });
    }
  } catch (error) {
    stopLive(state, String(error?.message || 'live_failed').slice(0, 120), now);
    return { status: 'aborted', reason: String(error?.message || 'live_failed').slice(0, 120) };
  }
  return { status: 'ok', position: book.position?.symbol || null, trades: (book.trades || []).length };
}
