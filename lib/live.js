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
import { plannerSummary, schedulerDay } from './cadence.js';
import { LIVE_DEFAULT_CANARY_EUR, LIVE_DEFAULT_MAX_EXPOSURE_PCT, LIVE_DEFAULT_MAX_ORDER_EUR, LIVE_MIN_EVIDENCE_DAYS, LIVE_MIN_EVIDENCE_TRADES } from './config.js';
import { evaluateTrades } from './shadow-evaluation.js';
import { budgetState, dailyLossLimitEur, liveOrderSizing, liveSpendableEur, liveWeekKey, riskPreview, trailingLossCount } from './risk-preview.js';
export { liveOrderSizing, liveSpendableEur };
import { deadManStatus } from './dead-man.js';
import { applyBuyFill, applySellFill, isTerminalOrderStatus, pendingOrderFrom, reconcilePendingOrder, recoveryBlockers } from './order-recovery.js';
import { cancelOrder, getOrder, placeMarketBuy, placeMarketSell, placeStopLoss, readBalances, readOpenOrders, readOrderBook, normalizeOrder } from './bitvavo-order.js';
import { depthBlocker, depthCheck, maxSlippagePct } from './depth-check.js';
import { balanceSnapshot, checkProtectiveStop, lookupUncertainPending, reconcileLiveAccount } from './live-reconcile.js';
import { placeLimitEntry, settlePendingLimitEntry } from './live-limit-entry.js';
import { liveEntryGuard, preTradeDepth } from './live-entry-guard.js';

export const LIVE_CONFIRM_PHRASE = 'ACTIEF HANDELEN';
const AUDIT_LIMIT = 50;
const TRADE_LIMIT = 100;

export function liveMasterEnabled(env = process.env) {
  return String(env.LIVE_TRADING_ENABLED || '').trim() === '1';
}

// Veilige standaardgrenzen staan in code: een hard maximum per order (€25),
// een maximum voor de totale inzet (50% van het vrije saldo) en een kleine
// eerste canary-order (€10). Een eigenaar kan ze via LIVE_MAX_ORDER_EUR,
// LIVE_MAX_EXPOSURE_PCT en LIVE_CANARY_EUR aanpassen; een ongeldige waarde
// valt terug op de veilige standaard. De dagverliesgrens is een bedrag of een
// deel (standaard 10%) van het EUR-saldo bij de start van de live dag.
const percentOf = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 100 ? number / 100 : fallback;
};
const positiveOrNull = (value) => Number.isFinite(value) && value > 0 ? value : null;
export function liveCaps(env = process.env, override = null) {
  const maxOrder = Number(env.LIVE_MAX_ORDER_EUR), dailyLoss = Number(env.LIVE_DAILY_LOSS_EUR);
  const maxRisk = Number(env.LIVE_MAX_RISK_EUR), maxExposure = Number(env.LIVE_MAX_EXPOSURE_EUR);
  const maxStreak = Math.floor(Number(env.LIVE_MAX_CONSECUTIVE_LOSSES));
  const pauseHours = Number(env.LIVE_RECOVERY_PAUSE_HOURS);
  const caps = {
    maxOrderEur: positiveOrNull(maxOrder) ?? LIVE_DEFAULT_MAX_ORDER_EUR,
    dailyLossEur: positiveOrNull(dailyLoss),
    dailyLossPct: percentOf(env.LIVE_DAILY_LOSS_PCT, 0.1),
    weeklyLossPct: percentOf(env.LIVE_WEEKLY_LOSS_PCT, 0.2),
    totalLossPct: percentOf(env.LIVE_TOTAL_LOSS_PCT, 0.3),
    riskPerTradePct: percentOf(env.LIVE_MAX_RISK_PCT, 0.02),
    maxExposurePct: percentOf(env.LIVE_MAX_EXPOSURE_PCT, LIVE_DEFAULT_MAX_EXPOSURE_PCT),
    maxRiskEur: positiveOrNull(maxRisk),
    maxExposureEur: positiveOrNull(maxExposure),
    maxConsecutiveLosses: Number.isFinite(maxStreak) && maxStreak >= 1 ? maxStreak : 3,
    recoveryPauseHours: Number.isFinite(pauseHours) && pauseHours >= 0 ? pauseHours : 24
  };
  if (override && typeof override === 'object') {
    for (const key of Object.keys(caps)) if (typeof override[key] === 'number' && Number.isFinite(override[key])) caps[key] = override[key];
  }
  return caps;
}
// Kleine eerste echte order (standaard €10; 0/off/false/no schakelt uit).
export function liveCanaryEur(env = process.env) {
  const raw = env?.LIVE_CANARY_EUR;
  if (raw === undefined || raw === null || String(raw).trim() === '') return LIVE_DEFAULT_CANARY_EUR;
  const text = String(raw).trim().toLowerCase();
  if (['0', 'off', 'false', 'no'].includes(text)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : LIVE_DEFAULT_CANARY_EUR;
}
const activeCanary = (book, env) => liveCanaryEur(env) !== null && !(Array.isArray(book?.trades) && book.trades.length > 0)
  ? liveCanaryEur(env) : null;

export const liveDailyLossLimit = dailyLossLimitEur;

export const tradingMode = state => (state?.tradingMode === 'live' ? 'live' : 'paper');
export const liveBook = state => state?.live || { audit: [], position: null, trades: [], blocked: null };

const credentialsPresent = env => Boolean(env.BITVAVO_API_KEY?.trim() && env.BITVAVO_API_SECRET?.trim());
// Bewijs: minstens 30 gesloten trades over 7 dagen met 95%-band boven nul.
export function liveEvidence(state) {
  const closed = (Array.isArray(state?.events) ? state.events : [])
    .filter(event => event?.type === 'closed' && Number.isFinite(event.net));
  const nets = closed.map(event => ({ net: event.net }));
  const evaluation = evaluateTrades(nets);
  const realized = nets.reduce((sum, trade) => sum + trade.net, 0);
  const times = closed.map(event => Number(event.at)).filter(Number.isFinite).sort((a, b) => a - b);
  const firstAt = times.length ? times[0] : null;
  const lastAt = times.length ? times[times.length - 1] : null;
  const spanDays = firstAt !== null && lastAt !== null ? Math.max(0, (lastAt - firstAt) / 86400000) : 0;
  const round = value => Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null;
  return {
    minTrades: LIVE_MIN_EVIDENCE_TRADES,
    minDays: LIVE_MIN_EVIDENCE_DAYS,
    closedTrades: nets.length,
    wins: nets.filter(trade => trade.net > 0).length,
    losses: nets.filter(trade => trade.net < 0).length,
    realized: round(realized),
    firstAt, lastAt, spanDays: Math.round(spanDays * 100) / 100,
    mean: evaluation.mean,
    lower: evaluation.lower,
    upper: evaluation.upper,
    verdict: evaluation.status,
    passed: nets.length >= LIVE_MIN_EVIDENCE_TRADES && spanDays >= LIVE_MIN_EVIDENCE_DAYS && evaluation.status === 'beter'
  };
}
// Alles wat waar moet zijn vóór een echte koop; een verkoop negeert deze lijst.
export function readinessBlockers({ state, env = process.env, now = Date.now() } = {}) {
  const blockers = [];
  const add = (code, message) => blockers.push({ code, message });
  const evidence = liveEvidence(state);
  if (!evidence.passed) {
    const detail = evidence.closedTrades < evidence.minTrades
      ? `Nog ${evidence.minTrades - evidence.closedTrades} van ${evidence.minTrades} afgesloten papertrades nodig; nu ${evidence.closedTrades} met netto €${Number(evidence.realized || 0).toFixed(2)}.`
      : evidence.spanDays < evidence.minDays
        ? `De meetperiode is ${evidence.spanDays} van minimaal ${evidence.minDays} dagen; verleng de proef voordat je live gaat.`
        : `De 95%-band van het gemiddelde netto resultaat per papertrade ligt niet boven €0 (${evidence.closedTrades} trades, netto €${Number(evidence.realized || 0).toFixed(2)}).`;
    add('profit_evidence_missing', `Nog geen bewezen winst in het papierregister. ${detail}`);
  }
  if (!liveMasterEnabled(env)) add('master_switch_off', 'Zet LIVE_TRADING_ENABLED=1 in Vercel voordat echte handel aangaat.');
  if (!credentialsPresent(env)) add('credentials_missing', 'Bitvavo API-sleutel met handelsrechten ontbreekt.');
  if (state?.mode !== 'paper') add('ledger_unrecognized', 'Het paperregister is niet herkend.');
  if (state?.cadence?.ready !== true) add('scheduler_not_ready', 'De minuutplanner heeft nog geen zes opeenvolgende vertrouwde oproepen.');
  if (state?.lastCheck?.entryReady === false) add('market_data_incomplete', 'De laatste marktcontrole had onvolledige koersdata.');
  if (state?.paused) add('paper_paused', 'De paperproef staat gepauzeerd.');
  const book = liveBook(state);
  const pauseUntil = Number.isFinite(Number(book.pauseUntil)) && Number(book.pauseUntil) > 0 ? Number(book.pauseUntil) : null;
  if (book.blocked) {
    const reason = book.blocked.reason || 'onbekende reden';
    const when = Number.isFinite(book.blocked.at) ? new Date(book.blocked.at).toISOString() : 'onbekend';
    add('manual_rearm_required', `Echte handel is eerder gestopt (${reason} op ${when}); zet de schakelaar eerst uit en weer aan.`);
  }
  if (pauseUntil !== null && pauseUntil > now) {
    add('recovery_pause', `Herstelpauze na een automatische stop of verliesreeks: nog tot ${new Date(pauseUntil).toISOString()}.`);
  }
  for (const blocker of recoveryBlockers(book)) add(blocker.code, blocker.message);
  return blockers;
}

export async function livePreflight({ env = process.env, fetcher, now } = {}) {
  const checkedAt = Number.isFinite(now) ? now : Date.now();
  try {
    const balances = await readBalances({ env, fetcher, now });
    const openOrders = await readOpenOrders({ env, fetcher, now });
    const openOrderRows = (Array.isArray(openOrders) ? openOrders : [])
      .map(row => normalizeOrder({ ...row, market: row?.market || '' }))
      .filter(row => row.orderId)
      .map(row => ({ orderId: row.orderId, market: row.market || null, side: row.side || null,
        orderType: row.orderType || null, status: row.status, operatorId: row.operatorId || null,
        ...(Number.isFinite(row.amount) ? { amount: row.amount } : {}),
        ...(Number.isFinite(row.triggerPrice) ? { triggerPrice: row.triggerPrice } : {}) }));
    const holdings = balances
      .filter(row => Number(row.available) > 0 || Number(row.inOrder) > 0)
      .map(row => ({ symbol: row.symbol, available: Number(row.available) || 0, inOrder: Number(row.inOrder) || 0 }));
    const eur = holdings.find(row => row.symbol === 'EUR');
    return { ok: true, checkedAt, eurAvailable: eur?.available ?? 0,
      holdings, openOrders: openOrders.length, openOrderRows, ordersReadable: true };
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
// Automatic stops also start a recovery pause; a manual stop does not. The
// pause survives a new start so a human cannot skip it by accident.
export function stopLive(state, reason, now = Date.now(), caps = liveCaps()) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  const auto = reason !== 'manual_stop';
  state.tradingMode = 'paper';
  book.blocked = { at: now, reason, auto };
  book.lastStop = { ...book.blocked };
  if (auto) {
    const hours = Number.isFinite(caps?.recoveryPauseHours) ? caps.recoveryPauseHours : 24;
    const until = now + Math.max(0, hours) * 3600000;
    book.pauseUntil = Math.max(Number(book.pauseUntil) || 0, until);
  }
  book.audit = [...(book.audit || []), { type: 'live-stopped', reason, at: now, auto }].slice(-AUDIT_LIMIT);
  state.events = [...(state.events || []), { type: 'live-stopped', at: now, reason, auto }];
  return state;
}

export function startLive(state, now = Date.now()) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  state.tradingMode = 'live';
  book.enabledAt = now;
  if (book.blocked) book.lastStop = { ...book.blocked };
  book.blocked = null;
  book.audit = [...(book.audit || []), { type: 'live-started', at: now }].slice(-AUDIT_LIMIT);
  state.events = [...(state.events || []), { type: 'live-started', at: now }];
  return state;
}

export function liveSummary(state, preflight = null, env = process.env, now = Date.now()) {
  const book = liveBook(state);
  const caps = liveCaps(env, book.limitOverride);
  const planner = plannerSummary(state?.cadence || {}, now);
  const deadMan = deadManStatus({ ledger: state, live: { position: book.position || null }, planner, now });
  const plan = state?.position || state?.pending || null;
  const previewOrder = preflight?.ok && !plan
    ? liveOrderSizing({ allocation: 1, cash: 0, eurAvailable: preflight.eurAvailable, caps }).amountEur : null;
  return { mode: tradingMode(state), masterEnabled: liveMasterEnabled(env), caps,
    enabledAt: book.enabledAt || null, blocked: book.blocked || null, lastStop: book.lastStop || null,
    pauseUntil: Number.isFinite(Number(book.pauseUntil)) && Number(book.pauseUntil) > 0 ? Number(book.pauseUntil) : null,
    position: book.position || null, trades: (book.trades || []).slice(-10), audit: (book.audit || []).slice(-10),
    pendingOrder: book.pendingOrder || null, stopOrder: book.stopOrder || null,
    stopCheck: book.stopCheck || null, reconciliation: book.reconciliation || null,
    canaryEur: liveCanaryEur(env), canaryActive: activeCanary(book, env) !== null,
    lastDepth: book.lastDepth || null, recoveryBlockers: recoveryBlockers(book),
    budget: budgetState({ book, caps, now }), deadMan,
    riskPreview: preflight?.ok ? riskPreview({ state, caps, now, eurAvailable: preflight.eurAvailable, orderEur: previewOrder }) : null,
    paperRecord: { wins: Number(state?.wins) || 0, losses: Number(state?.losses) || 0,
      realized: Number.isFinite(state?.realized) ? state.realized : null },
    evidence: liveEvidence(state), blockers: readinessBlockers({ state, env, now }), preflight };
}

export function operatorId(kind, at, symbol) {
  return `ck-${Number(at) || 0}-${String(symbol || '').toUpperCase()}-${kind}`.slice(0, 64);
}

export async function settle(order, { market, env, fetcher, now, attempts = 4, waitMs = 400 }) {
  let current = order;
  for (let attempt = 0; attempt < attempts && current.status !== 'filled'; attempt++) {
    if (!current.orderId) break;
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    current = await getOrder({ market, orderId: current.orderId, env, fetcher, now });
  }
  return current;
}

const firstBudgetBlocker = (budget) => budget.paused ? 'recovery_pause'
  : budget.day.hit ? 'daily_loss_cap' : budget.week.hit ? 'weekly_loss_cap' : budget.total.hit ? 'total_loss_cap' : null;

// A series of losses pauses new buys. The exit itself is never blocked.
const pauseAfterLossStreak = (book, caps, now) => {
  if (!(caps.maxConsecutiveLosses > 0) || trailingLossCount(book.trades) < caps.maxConsecutiveLosses) return false;
  const pauseMs = Math.max(0, caps.recoveryPauseHours) * 3600000;
  book.pauseUntil = Math.max(Number(book.pauseUntil) || 0, now + pauseMs);
  return true;
};

// Na een gevulde live koop staat er direct een beschermende stoporder op
// Bitvavo. Zonder bevestigde stop stopt de livehandel; de positie blijft wel
// als gevolgde positie bekend voor herstel of de nooduitstap.
export async function placeProtectiveStop({ state, book, caps, position, env, fetcher, now, log }) {
  if (!position || !(Number(position.units) > 0) || !(Number(position.stop) > 0) || !position.market) {
    log({ type: 'live-stop-failed', symbol: position?.symbol || null, reason: 'stop_or_amount_missing' });
    stopLive(state, 'stop_order_failed', now, caps);
    return null;
  }
  const amount = Math.floor(Number(position.units) * 1e8) / 1e8;
  const operator = operatorId('stop', position.openedAt, position.symbol);
  try {
    const placed = await placeStopLoss({ market: position.market, amount, triggerPrice: position.stop,
      operatorId: operator, referencePrice: position.entry ?? null, env, fetcher, now });
    if (!placed.orderId) {
      log({ type: 'live-stop-failed', symbol: position.symbol, reason: 'stop_order_no_id' });
      stopLive(state, 'stop_order_failed', now, caps);
      return null;
    }
    book.stopOrder = { orderId: placed.orderId, market: position.market, symbol: position.symbol,
      amount, triggerPrice: position.stop, operatorId: operator, status: placed.status,
      placedAt: now, at: now };
    log({ type: 'live-stop-placed', symbol: position.symbol, market: position.market,
      orderId: placed.orderId, triggerPrice: position.stop, amount });
    return book.stopOrder;
  } catch (error) {
    const reason = String(error?.message || 'stop_order_failed').slice(0, 120);
    log({ type: 'live-stop-failed', symbol: position.symbol, reason });
    stopLive(state, 'stop_order_failed', now, caps);
    return null;
  }
}

// Controleert en annuleert de beschermende stop vóór een gewone exit. Als de
// stop al gevuld is, gebruiken we die vulling als verkoop in plaats van een
// tweede marktorder te sturen.
export async function cancelProtectiveStop({ state, book, caps, env, fetcher, now, log }) {
  const stopOrder = book.stopOrder;
  if (!stopOrder) return { ok: true };
  try {
    const fresh = await getOrder({ market: stopOrder.market, orderId: stopOrder.orderId, env, fetcher, now });
    if (fresh.filledAmount > 0) return { ok: false, filledOrder: fresh, stopOrder };
  } catch { /* controle hieronder via annuleren */ }
  try {
    const canceled = await cancelOrder({ market: stopOrder.market, orderId: stopOrder.orderId,
      operatorId: stopOrder.operatorId, env, fetcher, now });
    if (canceled.filledAmount > 0) return { ok: false, filledOrder: canceled, stopOrder };
    delete book.stopOrder;
    log({ type: 'live-stop-canceled', symbol: stopOrder.symbol, orderId: stopOrder.orderId });
    return { ok: true };
  } catch (error) {
    try {
      const latest = await getOrder({ market: stopOrder.market, orderId: stopOrder.orderId, env, fetcher, now });
      if (latest.filledAmount > 0) return { ok: false, filledOrder: latest, stopOrder };
    } catch { /* onzeker: stop hieronder veilig stoppen */ }
    log({ type: 'live-stop-cancel-failed', symbol: stopOrder.symbol, orderId: stopOrder.orderId,
      reason: String(error?.message || 'cancel_failed').slice(0, 120) });
    stopLive(state, 'stop_order_recovery_required', now, caps);
    return { ok: false, abort: true, reason: 'stop_order_recovery_required' };
  }
}

// Mirrors one paper decision to Bitvavo. Called from the minute loop only.
export async function syncLive(state, { market, env = process.env, now = Date.now(), fetcher, attempts = 4, waitMs = 400 } = {}) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  const caps = liveCaps(env, book.limitOverride);
  const log = entry => { book.audit = [...(book.audit || []), { ...entry, at: now }].slice(-AUDIT_LIMIT); };
  if (tradingMode(state) !== 'live') return { status: 'paper' };
  const position = state.position;
  const tracked = book.position;
  try {
    // An earlier order that did not finish is reconciled first. The bot never
    // sends a second order while the outcome of an earlier one is uncertain.
    if (book.pendingOrder) {
      const recovery = await recoverPendingOrder({ state, book, caps, env, fetcher, now, log });
      if (recovery) return recovery;
      if (!state.position && !book.position && !book.blocked) return { status: 'ok', position: null, trades: (book.trades || []).length };
      if (book.blocked) return { status: 'aborted', reason: book.blocked.reason };
      // A recovered buy fill is now tracked and the paper position is still
      // open: never send a second buy in this cycle.
      if (book.position && state.position) return { status: 'ok', position: book.position.symbol || null, trades: (book.trades || []).length };
    }
    // Kleine limietorderproef: een rustende kooporder wordt eerst afgewikkeld.
    // Bij een vulling loopt de normale koop- en stopafhandeling hieronder door.
    if (book.pendingLimit) {
      const settled = await settlePendingLimitEntry({ state, book, env, fetcher, now, log,
        quote: market?.quotes?.[book.pendingLimit.symbol] ?? null,
        onFilled: ({ intent, order }) => {
          const before = { holdings: [] };
          book.pendingOrder = pendingOrderFrom({ intent, order, beforeBalances: before, existing: null, now });
          const applied = applyBuyFill({ book, paperPosition: state.position, order, intent, now });
          Object.assign(book, applied.book);
          if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
          return applied;
        },
        onPlaceStop: async ({ applied }) => Boolean(await placeProtectiveStop({ state, book, caps, position: applied.position, env, fetcher, now, log })),
        onAbort: reason => stopLive(state, reason, now, caps)
      });
      if (settled.handled) return settled.result;
    }
    // While both the paper position and the mirrored live position are open,
    // verify every minute that the exchange stop still matches and reconcile
    // the tracked units, costs and open orders with the real account.
    if (position && tracked) {
      if (!book.stopOrder) {
        book.stopCheck = { checkedAt: now, ok: false, problem: 'protective_stop_missing', reason: 'Geen beschermende stoporder bekend.' };
        log({ type: 'live-stop-check-failed', symbol: tracked.symbol || null, reason: 'protective_stop_missing' });
        stopLive(state, 'protective_stop_missing', now, caps);
        return { status: 'aborted', reason: 'protective_stop_missing' };
      }
      const stopCheck = await checkProtectiveStop({ stopOrder: book.stopOrder, env, fetcher, now });
      book.stopCheck = { ...stopCheck, symbol: tracked.symbol || null };
      if (stopCheck.filled) {
        const sellIntent = { side: 'sell', market: book.stopOrder.market || tracked.market, symbol: tracked.symbol,
          amount: tracked.units, operatorId: book.stopOrder.operatorId || operatorId('stop', tracked.openedAt, tracked.symbol) };
        const applied = applySellFill({ book, tracked, order: stopCheck.fresh, intent: sellIntent,
          requestedAmount: tracked.units, now });
        Object.assign(book, applied.book);
        delete book.stopOrder;
        const stopId = stopCheck.orderId || book.pendingOrder?.orderId || null;
        log({ type: 'live-stop-filled', symbol: tracked.symbol, orderId: stopId, pnlEur: applied.pnlEur ?? null });
        const reason = applied.status === 'filled' ? 'stop_order_filled'
          : applied.status === 'partial' ? 'stop_partially_filled' : 'stop_order_unconfirmed';
        stopLive(state, reason, now, caps);
        return { status: 'aborted', reason };
      }
      if (!stopCheck.ok) {
        const reason = stopCheck.problem || 'protective_stop_missing';
        log({ type: 'live-stop-check-failed', symbol: tracked.symbol || null, orderId: stopCheck.orderId || null,
          reason, detail: stopCheck.reason || null });
        stopLive(state, reason, now, caps);
        return { status: 'aborted', reason };
      }
      const preflight = await livePreflight({ env, fetcher, now });
      const reconciliation = await reconcileLiveAccount({ book, preflight, env, fetcher, now });
      book.reconciliation = reconciliation;
      if (reconciliation.blockers > 0) {
        const first = reconciliation.issues.find(issue => issue.severity === 'blocker');
        const reason = first?.code || 'reconciliation_failed';
        log({ type: 'live-reconcile-failed', symbol: tracked.symbol || null, reason, issues: reconciliation.issues });
        stopLive(state, reason, now, caps);
        return { status: 'aborted', reason };
      }
      if (reconciliation.warnings > 0) {
        log({ type: 'live-reconcile-warning', symbol: tracked.symbol || null, issues: reconciliation.issues });
      }
      return { status: 'ok', position: tracked.symbol || null, trades: (book.trades || []).length, reconciliation };
    }
    // The exit comes first and is never gated: the paper register already closed
    // this position, so the real one has to follow even if the planner is
    // rebuilding or a data source is unhappy.
    if (!position && tracked) {
      // Sell slightly less than bought: dust from fee rounding is safer than an
      // over-sell that Bitvavo rejects after the paper position already closed.
      const units = Math.floor(Number(tracked.units) * 0.999 * 1e8) / 1e8;
      if (!(units > 0)) {
        stopLive(state, 'sell_amount_unavailable', now, caps);
        return { status: 'aborted', reason: 'sell_amount_unavailable' };
      }
      let stopResult = { ok: true };
      if (book.stopOrder) stopResult = await cancelProtectiveStop({ state, book, caps, env, fetcher, now, log });
      if (stopResult.abort) return { status: 'aborted', reason: stopResult.reason };
      const sellIntent = { side: 'sell', market: tracked.market, symbol: tracked.symbol, amount: units,
        operatorId: operatorId('exit', now, tracked.symbol) };
      let order;
      if (stopResult.filledOrder) {
        order = stopResult.filledOrder;
        log({ type: 'live-stop-filled', symbol: tracked.symbol, orderId: order.orderId || stopResult.stopOrder?.orderId || null });
      } else {
        // De exit wordt nooit door diepte of slippage geblokkeerd; de controle
        // wordt wel vastgelegd zodat een slechte vulling zichtbaar is.
        const depth = await preTradeDepth({ marketId: tracked.market, side: 'sell', amount: units, env, fetcher, now });
        book.lastDepth = { ...depth, side: 'sell', symbol: tracked.symbol };
        if (!depth.ok) log({ type: depth.available ? 'live-sell-depth-warning' : 'live-sell-depth-skipped',
          symbol: tracked.symbol, slippagePct: depth.slippagePct ?? null, reason: depth.reason || null });
        book.pendingOrder = pendingOrderFrom({ intent: sellIntent, now });
        const sent = await placeMarketSell({ market: tracked.market, amount: units,
          operatorId: sellIntent.operatorId, referencePrice: (() => { const q = market?.quotes?.[tracked.symbol]; return q?.bid > 0 && q?.ask >= q.bid ? (Number(q.bid) + Number(q.ask)) / 2 : tracked.entry ?? null; })(), env, fetcher, now });
        book.pendingOrder = pendingOrderFrom({ intent: sellIntent, order: sent, existing: book.pendingOrder, now });
        order = await settle(sent, { market: tracked.market, env, fetcher, now, attempts, waitMs });
        book.pendingOrder = pendingOrderFrom({ intent: sellIntent, order, existing: book.pendingOrder, now });
      }
      const applied = applySellFill({ book, tracked, order, intent: sellIntent, requestedAmount: units, now });
      Object.assign(book, applied.book);
      delete book.stopOrder;
      if (applied.status === 'partial') {
        if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
        stopLive(state, 'sell_partially_filled', now, caps);
        return { status: 'aborted', reason: 'sell_partially_filled', remainingUnits: applied.remainingUnits };
      }
      if (applied.status === 'none') {
        if (!isTerminalOrderStatus(order.status)) {
          stopLive(state, 'order_recovery_required', now, caps);
          return { status: 'aborted', reason: 'order_recovery_required' };
        }
        delete book.pendingOrder;
        stopLive(state, 'sell_not_filled', now, caps);
        return { status: 'aborted', reason: 'sell_not_filled' };
      }
      if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
      else stopLive(state, 'order_recovery_required', now, caps);
      if (pauseAfterLossStreak(book, caps, now)) {
        stopLive(state, 'recovery_pause', now, caps);
        return { status: state.blocked ? 'aborted' : 'ok', reason: state.blocked?.reason, position: null, trades: (book.trades || []).length, stopped: 'recovery_pause' };
      }
      if (state.blocked) return { status: 'aborted', reason: state.blocked.reason };
      return { status: 'ok', position: null, trades: (book.trades || []).length };
    }

    const blockers = readinessBlockers({ state, env, now });
    if (blockers.length) return { status: 'skipped', blockers: blockers.map(blocker => blocker.code) };
    if (!market?.quotes) return { status: 'skipped', blockers: ['market_unavailable'] };

    if (position && !tracked) {
      const symbol = position.symbol;
      const marketId = `${symbol}-EUR`;
      const entry = Number(position.entry), stop = Number(position.stop);
      // Hard loss caps and an active recovery pause stop live before any
      // exchange call. Daily, weekly and total losses come from closed trades.
      const earlyBlocker = firstBudgetBlocker(budgetState({ book, caps, now }));
      if (earlyBlocker) {
        stopLive(state, earlyBlocker, now, caps);
        return { status: 'aborted', reason: earlyBlocker };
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
          stopLive(state, 'preflight_' + preflightIssues[0].code, now, caps);
          return { status: 'aborted', reason: preflightIssues[0].code };
        }
        return { status: 'skipped', blockers: preflightIssues.map(issue => issue.code) };
      }
      const day = schedulerDay(now);
      if (!book.day || book.day.day !== day) book.day = { day, baseEur: Number(preflight.eurAvailable) || 0 };
      const week = liveWeekKey(now);
      if (!book.week || book.week.week !== week) book.week = { week, baseEur: Number(preflight.eurAvailable) || 0 };
      if (!book.total || !(Number(book.total.baseEur) > 0)) book.total = { baseEur: Number(preflight.eurAvailable) || 0 };
      const budgetBlocker = firstBudgetBlocker(budgetState({ book, caps, now }));
      if (budgetBlocker) {
        stopLive(state, budgetBlocker, now, caps);
        return { status: 'aborted', reason: budgetBlocker };
      }
      // Scale the paperbot's stake share to the free live balance. An all-in
      // paper trade uses nearly the whole balance; a partial paper stake uses
      // the same share of the live balance. The risk rules stay the same.
      const sizing = liveOrderSizing({
        allocation: position.allocation, cash: state.cash, eurAvailable: preflight.eurAvailable, caps
      });
      const paperShare = sizing.paperShare;
      let allocation = sizing.amountEur;
      const canaryCap = activeCanary(book, env);
      const canary = canaryCap !== null;
      if (canary) allocation = Math.floor(Math.min(allocation, canaryCap) * 100) / 100;
      if (!(allocation >= 0.5)) {
        log({ type: 'live-buy-skipped', symbol, reason: 'allocation_too_small', allocation, canary });
        return { status: 'skipped', blockers: ['allocation_too_small'] };
      }
      // Datapoort, verwachtingswaarde en volatiliteitsrem blokkeren alleen
      // deze nieuwe instap; open posities en verkopen lopen altijd door.
      const guard = liveEntryGuard({ state, position, market, symbol, allocation, env, now });
      if (guard.blockers.length) {
        const codes = guard.blockers.map(blocker => blocker.code);
        log({ type: 'live-buy-blocked', symbol, blockers: codes, orderEur: allocation, reason: 'entry_guard' });
        return { status: 'skipped', blockers: codes };
      }
      if (guard.warnings.length) log({ type: 'live-buy-warning', symbol, warnings: guard.warnings });
      // Hard per-trade stop-loss limit, total exposure limit and remaining
      // loss budgets. A large all-in order is allowed while its stop-loss risk
      // stays inside the limit; it only gets a warning.
      const preview = riskPreview({ state, caps, now, eurAvailable: preflight.eurAvailable,
        orderEur: allocation, entry: position.entry, stop: position.stop });
      if (!preview.ok) {
        const reason = preview.blockers[0].code;
        log({ type: 'live-buy-blocked', symbol, blockers: preview.blockers.map(blocker => blocker.code),
          orderEur: preview.orderEur, stopLossEur: preview.stopLossEur, warningCodes: preview.warnings.map(warning => warning.code) });
        stopLive(state, reason, now, caps);
        return { status: 'aborted', reason };
      }
      if (preview.warnings.length) log({ type: 'live-buy-warning', symbol, warnings: preview.warnings });
      // Diepte- en slippagecontrole vóór de kooporder. Te weinig diepte of te
      // veel slippage blokkeert de koop en stopt de livehandel veilig.
      const depth = await preTradeDepth({ marketId, side: 'buy', amountQuote: allocation, env, fetcher, now });
      book.lastDepth = { ...depth, side: 'buy', symbol };
      if (depth.available && !depth.ok) {
        const reason = depthBlocker(depth) || 'depth_check_failed';
        log({ type: 'live-buy-blocked', symbol, blockers: [reason], orderEur: allocation, depth });
        stopLive(state, reason, now, caps);
        return { status: 'aborted', reason };
      }
      if (!depth.available) {
        log({ type: depth.required ? 'live-buy-blocked' : 'live-buy-depth-skipped', symbol,
          blockers: depth.required ? ['book_unavailable'] : undefined, reason: depth.reason, orderEur: allocation });
        if (depth.required) {
          stopLive(state, 'book_unavailable', now, caps);
          return { status: 'aborted', reason: 'book_unavailable' };
        }
      }
      const limitAttempt = await placeLimitEntry({ state, book, allocation, entry: position.entry,
        entryLow: position.entryLow ?? null, env, fetcher, now,
        operatorId: operatorId('limit-buy', position.publishedAt, symbol), log });
      if (limitAttempt.placed && book.pendingLimit) return { status: 'limit_pending', symbol, orderId: book.pendingLimit.orderId };
      const buyIntent = { side: 'buy', market: marketId, symbol, amountQuote: allocation,
        operatorId: operatorId('buy', position.publishedAt, symbol) };
      const beforeBalances = balanceSnapshot(preflight.holdings);
      book.pendingOrder = pendingOrderFrom({ intent: buyIntent, beforeBalances, now });
      const sent = limitAttempt.immediate ? limitAttempt.order : await placeMarketBuy({ market: marketId, amountQuote: allocation,
        operatorId: buyIntent.operatorId, referencePrice: (() => { const q = market?.quotes?.[symbol]; return q?.bid > 0 && q?.ask >= q.bid ? (Number(q.bid) + Number(q.ask)) / 2 : position.entry ?? null; })(), env, fetcher, now });
      book.pendingOrder = pendingOrderFrom({ intent: buyIntent, order: sent, existing: book.pendingOrder, now });
      const order = await settle(sent, { market: marketId, env, fetcher, now, attempts, waitMs });
      book.pendingOrder = pendingOrderFrom({ intent: buyIntent, order, existing: book.pendingOrder, now });
      const applied = applyBuyFill({ book, paperPosition: position, order, intent: buyIntent, now });
      Object.assign(book, applied.book);
      if (applied.position && book.audit.length) {
        Object.assign(book.audit[book.audit.length - 1], {
          amountQuote: allocation, paperSharePct: Math.round(paperShare * 10000) / 100,
          estimatedStopLossEur: preview.stopLossEur, riskPerTradeLimitEur: preview.limits.riskPerTradeEur,
          exposureLimitEur: preview.limits.exposureEur, warningCodes: preview.warnings.map(warning => warning.code),
          canary, canaryEur: liveCanaryEur(env), depthSlippagePct: depth.slippagePct ?? null,
          depthChecked: depth.checked === true
        });
      }
      if (applied.position) {
        const placedStop = await placeProtectiveStop({ state, book, caps, position: applied.position, env, fetcher, now, log });
        if (!placedStop) return { status: 'aborted', reason: state.live?.blocked?.reason || 'stop_order_failed' };
      }
      if (applied.status === 'none') {
        if (!isTerminalOrderStatus(order.status)) {
          stopLive(state, 'order_recovery_required', now, caps);
          return { status: 'aborted', reason: 'order_recovery_required' };
        }
        delete book.pendingOrder;
        stopLive(state, applied.reason === 'buy_fill_unreadable' ? 'buy_fill_unreadable' : 'buy_not_filled', now, caps);
        return { status: 'aborted', reason: applied.reason === 'buy_fill_unreadable' ? 'buy_fill_unreadable' : 'buy_not_filled' };
      }
      if (applied.status === 'partial') {
        if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
        stopLive(state, 'buy_partially_filled', now, caps);
        return { status: 'aborted', reason: 'buy_partially_filled' };
      }
      if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
      else stopLive(state, 'order_recovery_required', now, caps);
    }
  } catch (error) {
    const message = String(error?.message || 'live_failed').slice(0, 120);
    // A definite exchange rejection means no order reached the book; network
    // errors stay uncertain so a restart never sends a duplicate order.
    if (book.pendingOrder && /^bitvavo_(error_|invalid_|credentials)/.test(message)) delete book.pendingOrder;
    stopLive(state, message, now, caps);
    return { status: 'aborted', reason: message };
  }
  return { status: 'ok', position: book.position?.symbol || null, trades: (book.trades || []).length };
}

// Reconciles a stored open order when live trading resumes. Returns null when
// the normal path may continue, or a result when the cycle must stop here.
async function recoverPendingOrder({ state, book, caps, env, fetcher, now, log }) {
  const pending = book.pendingOrder;
  if (!pending) return null;
  let fresh = null;
  if (pending.uncertain || !pending.orderId) {
    const lookup = await lookupUncertainPending({ pending, book, env, fetcher, now });
    if (lookup.found && lookup.order?.orderId) {
      fresh = lookup.order;
      book.pendingOrder = pendingOrderFrom({ intent: pending, order: fresh, existing: pending, now });
      log({ type: 'live-order-found', side: pending.side, symbol: pending.symbol || null,
        orderId: fresh.orderId, via: lookup.via || 'lookup' });
    } else if (lookup.noFill) {
      delete book.pendingOrder;
      log({ type: 'live-order-auto-cleared', side: pending.side, symbol: pending.symbol || null,
        reason: 'balance_unchanged', via: lookup.via || 'balance_snapshot' });
      return { status: 'ok', position: book.position?.symbol || null, trades: (book.trades || []).length, cleared: 'no_fill' };
    } else {
      stopLive(state, 'order_outcome_uncertain', now, caps);
      return { status: 'aborted', reason: 'order_outcome_uncertain' };
    }
  }
  if (!fresh) {
    try { fresh = await getOrder({ market: pending.market, orderId: pending.orderId, env, fetcher, now }); }
    catch { stopLive(state, 'order_recovery_required', now, caps); return { status: 'aborted', reason: 'order_recovery_required' }; }
  }
  const rec = reconcilePendingOrder({ book, order: fresh, now });
  Object.assign(book, rec.book);
  if (!rec.book.pendingOrder) delete book.pendingOrder;
  if (!rec.resolved) {
    stopLive(state, 'order_recovery_required', now, caps);
    return { status: 'aborted', reason: 'order_recovery_required' };
  }
  const resolved = rec.resolvedOrder;
  const fill = rec.outcome;
  if (!fill.hasFill) {
    log({ type: fill.side === 'sell' ? 'live-sell-unfilled' : 'live-buy-unfilled', symbol: resolved.symbol, orderId: resolved.orderId, status: resolved.status });
    const reason = fill.side === 'sell' ? 'sell_not_filled' : 'buy_not_filled';
    stopLive(state, reason, now, caps);
    return { status: 'aborted', reason };
  }
  if (fill.side === 'sell' && book.position) {
    const applied = applySellFill({ book, tracked: book.position, order: fresh, intent: resolved,
      requestedAmount: resolved.amount || book.position.units, now });
    Object.assign(book, applied.book);
    if (applied.status === 'partial') {
      stopLive(state, 'sell_partially_filled', now, caps);
      return { status: 'aborted', reason: 'sell_partially_filled' };
    }
    if (applied.status === 'none') {
      stopLive(state, 'sell_not_filled', now, caps);
      return { status: 'aborted', reason: 'sell_not_filled' };
    }
    if (pauseAfterLossStreak(book, caps, now)) {
      stopLive(state, 'recovery_pause', now, caps);
      return { status: 'aborted', reason: 'recovery_pause' };
    }
    return { status: 'ok', position: null, trades: (book.trades || []).length };
  }
  if (fill.side === 'buy' && !book.position && state.position) {
    const applied = applyBuyFill({ book, paperPosition: state.position, order: fresh, intent: resolved, now });
    Object.assign(book, applied.book);
    if (applied.status === 'partial') {
      stopLive(state, 'buy_partially_filled', now, caps);
      return { status: 'aborted', reason: 'buy_partially_filled' };
    }
    if (applied.status === 'none') {
      const reason = applied.reason === 'buy_fill_unreadable' ? 'buy_fill_unreadable' : 'buy_not_filled';
      stopLive(state, reason, now, caps);
      return { status: 'aborted', reason };
    }
    return null;
  }
  // A fill without a matching paper position cannot be mirrored safely.
  stopLive(state, 'order_recovery_required', now, caps);
  return { status: 'aborted', reason: 'order_recovery_required' };
}

