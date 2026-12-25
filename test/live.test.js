import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { decimal, normalizeOrder, orderBody, placeMarketBuy } from '../lib/bitvavo-order.js';
import {
  LIVE_CONFIRM_PHRASE, liveCaps, liveDailyLossLimit, liveEvidence, liveSpendableEur, liveSummary, preflightBlockers, readinessBlockers, startLive, stopLive, syncLive, tradingMode
} from '../lib/live.js';
import { initialLedger } from '../lib/paper.js';
import { schedulerDay } from '../lib/cadence.js';
import { liveDayKey, liveWeekKey } from '../lib/risk-preview.js';

const ENV = { LIVE_TRADING_ENABLED: '1', BITVAVO_API_KEY: 'key', BITVAVO_API_SECRET: 'secret', LIVE_DEPTH_REQUIRED: '0' };
const LEGACY_ENV = { ...ENV, LIVE_CANARY_EUR: '0', LIVE_MAX_ORDER_EUR: '1000', LIVE_MAX_EXPOSURE_PCT: '100' };
const HOUR = 3600000;
const winningEvents = () => Array.from({ length: 30 }, (_, i) => ({ type: 'closed', at: 1000 + i * 6 * HOUR, symbol: 'BTC', net: 0.1 + i * 0.01 }));
const readyState = () => ({ ...initialLedger(), events: winningEvents(), realized: 7.35, wins: 30, losses: 0,
  cadence: { ready: true }, lastCheck: { entryReady: true } });
const json = data => ({ ok: true, json: async () => data });

test('order client signs timestamp + POST + path + exact body and only builds market buy/sell', async () => {
  let seen;
  const order = await placeMarketBuy({
    market: 'btc-eur', amountQuote: 5.004, operatorId: 'ck-1', env: ENV, now: () => 123,
    fetcher: async (url, init) => {
      seen = { url, init };
      return json({ orderId: 'o1', status: 'filled', filledAmount: '0.0001', filledAmountQuote: '5', feePaid: '0.01', feeCurrency: 'EUR' });
    }
  });
  assert.equal(seen.url, 'https://api.bitvavo.com/v2/order');
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body), { market: 'BTC-EUR', side: 'buy', orderType: 'market', amountQuote: '5', operatorId: 'ck-1' });
  assert.equal(seen.init.headers['Bitvavo-Access-Signature'],
    createHmac('sha256', 'secret').update('123POST/v2/order' + seen.init.body).digest('hex'));
  assert.equal(order.orderId, 'o1');
  assert.equal(order.averagePrice, 50000);
  assert.throws(() => orderBody({ type: 'withdraw', market: 'BTC-EUR' }), /not_allowed/);
  assert.throws(() => orderBody({ type: 'buy', market: 'BTC-EUR', amountQuote: 0 }), /invalid_amount/);
  assert.throws(() => orderBody({ type: 'buy', market: 'BTC', amountQuote: 5 }), /invalid_market/);
  assert.equal(decimal(5.999), '5.999');
  assert.equal(decimal(0.12345678912), '0.12345678');
  assert.equal(decimal(5.004, 2), '5');
  assert.deepEqual(normalizeOrder({}), { orderId: '', status: 'unknown', filledAmount: 0, filledAmountQuote: 0, feePaid: 0, feeCurrency: null, averagePrice: null });
});

test('live stays blocked until master switch, credentials, planner, market and a clean previous stop agree', () => {
  const state = readyState();
  assert.deepEqual(readinessBlockers({ state, env: ENV }), []);
  assert.deepEqual(readinessBlockers({ state, env: {} }).map(b => b.code), ['master_switch_off', 'credentials_missing']);
  assert.deepEqual(readinessBlockers({ state: { ...state, cadence: { ready: false } }, env: ENV }).map(b => b.code), ['scheduler_not_ready']);
  assert.deepEqual(readinessBlockers({ state: { ...state, lastCheck: { entryReady: false } }, env: ENV }).map(b => b.code), ['market_data_incomplete']);
  assert.deepEqual(readinessBlockers({ state: { ...state, paused: true }, env: ENV }).map(b => b.code), ['paper_paused']);
  assert.deepEqual(readinessBlockers({ state: { ...state, live: { blocked: { reason: 'x' } } }, env: ENV }).map(b => b.code), ['manual_rearm_required']);
  assert.ok(!liveEvidence(state).passed === false);
  const fresh = { ...readyState(), events: [] };
  assert.deepEqual(readinessBlockers({ state: fresh, env: ENV }).map(b => b.code), ['profit_evidence_missing']);
  const losing = { ...readyState(), events: Array.from({ length: 30 }, (_, i) => ({ type: 'closed', at: 1000 + i * 6 * HOUR, net: -0.1 - i * 0.01 })) };
  assert.deepEqual(readinessBlockers({ state: losing, env: ENV }).map(b => b.code), ['profit_evidence_missing']);
  assert.equal(liveEvidence(fresh).closedTrades, 0);
  assert.equal(tradingMode({}), 'paper');
  assert.equal(tradingMode(startLive({ ...initialLedger(), events: [] })), 'live');
});

test('preflight refuses an empty balance, open orders and coins the bot did not buy', () => {
  assert.deepEqual(preflightBlockers({ ok: true, eurAvailable: 5, holdings: [], openOrders: 0 }, 'BTC'), []);
  assert.deepEqual(preflightBlockers({ ok: false, error: 'x' }).map(b => b.code), ['bitvavo_unreachable']);
  assert.deepEqual(preflightBlockers({ ok: true, eurAvailable: 0, holdings: [], openOrders: 0 }).map(b => b.code), ['eur_balance_empty']);
  assert.deepEqual(preflightBlockers({ ok: true, eurAvailable: 5, holdings: [], openOrders: 2 }).map(b => b.code), ['open_orders_exist']);
  assert.deepEqual(preflightBlockers({ ok: true, eurAvailable: 5, holdings: [{ symbol: 'BTC', available: 0.1, inOrder: 0 }], openOrders: 0 }, 'BTC').map(b => b.code), ['existing_balance']);
  assert.deepEqual(preflightBlockers({ ok: true, eurAvailable: 5, holdings: [{ symbol: 'BTC', available: 0.1, inOrder: 0 }], openOrders: 0 }, 'ETH'), []);
});

test('paper mode never touches Bitvavo', async () => {
  let calls = 0;
  const result = await syncLive({ ...initialLedger(), tradingMode: 'paper' }, { env: {}, fetcher: async () => { calls += 1; } });
  assert.equal(result.status, 'paper');
  assert.equal(calls, 0);
});

test('an open paper position buys once, then sells the real units when it closes', async () => {
  const calls = [];
  let heldBtc = 0;
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(method + ' ' + url.replace('https://api.bitvavo.com', ''));
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '5', inOrder: '0' }, ...(heldBtc > 0 ? [{ symbol: 'BTC', available: String(heldBtc), inOrder: '0' }] : [])]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    if (method === 'GET' && url.includes('/v2/order?')) return json({ orderId: 'stop1', status: 'awaitingTrigger', filledAmount: '0', filledAmountQuote: '0' });
    if (method === 'DELETE') return json({ orderId: 'stop1', status: 'canceled', filledAmount: '0', filledAmountQuote: '0' });
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.orderType === 'stopLoss') return json({ orderId: 'stop1', status: 'awaitingTrigger', triggerPrice: body.triggerAmount });
      if (body.side === 'buy') { heldBtc += 0.0005; return json({ orderId: 'b1', status: 'filled', filledAmount: '0.0005', filledAmountQuote: '5', feePaid: '0.01', feeCurrency: 'EUR' }); }
      heldBtc = 0;
      return json({ orderId: 's1', status: 'filled', filledAmount: '0.0004995', filledAmountQuote: '5.2', feePaid: '0.01', feeCurrency: 'EUR' });
    }
    throw Error('unexpected ' + url);
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910, target: 10500 } };
  const market = { quotes: { BTC: { bid: 10000, ask: 10001 } } };

  const opened = await syncLive(state, { market, env: ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(opened.status, 'ok');
  assert.equal(state.live.position.orderId, 'b1');
  assert.equal(state.live.position.spentEur, 5);
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 2, 'one market buy and one protective stop order');
  assert.equal(state.live.stopOrder.orderId, 'stop1');
  assert.equal(state.live.stopOrder.status, 'awaitingTrigger');
  assert.ok(state.live.audit.some(entry => entry.type === 'live-stop-placed'));

  await syncLive(state, { market, env: ENV, fetcher, now: 3000, waitMs: 0 });
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 2, 'no second buy while the paper position is open');

  state.position = null;
  const closed = await syncLive(state, { market, env: ENV, fetcher, now: 4000, waitMs: 0 });
  assert.equal(closed.status, 'ok');
  assert.equal(state.live.position, null);
  assert.equal(state.live.stopOrder, undefined, 'the protective stop is canceled before the market sell');
  assert.equal(state.live.trades.length, 1);
  assert.ok(Math.abs(state.live.trades[0].pnlEur - 0.2) < 1e-9);
  assert.equal(state.live.trades[0].day, schedulerDay(4000));
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 3, 'buy, protective stop and exit sell');
  assert.ok(calls.some(call => call.startsWith('DELETE /v2/order?')));
});

test('a rejected order returns to paper, records the reason and needs a human re-arm', async () => {
  const fetcher = async (url) => {
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '5', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    return { ok: false, status: 403, json: async () => ({ errorCode: 310 }) };
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910 } };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, 'aborted');
  assert.equal(state.tradingMode, 'paper');
  assert.equal(state.live.blocked.reason, 'bitvavo_error_310');
  assert.ok(state.events.some(event => event.type === 'live-stopped'));
  assert.ok(state.live.audit.some(entry => entry.type === 'live-stopped'));
  assert.deepEqual(readinessBlockers({ state, env: ENV }).map(b => b.code), ['manual_rearm_required']);
});

test('an exit is mirrored even while the planner is still rebuilding', async () => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push((init.method || 'GET') + ' ' + url);
    return json({ orderId: 's1', status: 'filled', filledAmount: '0.0004995', filledAmountQuote: '5.2', feePaid: '0', feeCurrency: 'EUR' });
  };
  const state = { ...readyState(), tradingMode: 'live', cadence: { ready: false }, position: null,
    live: { audit: [], position: { symbol: 'BTC', market: 'BTC-EUR', units: 0.0005, spentEur: 5, openedAt: 1000 }, trades: [], blocked: null } };
  const result = await syncLive(state, { market: { quotes: {} }, env: ENV, fetcher, now: 6000, waitMs: 0 });
  assert.equal(result.status, 'ok');
  assert.equal(state.live.position, null);
  assert.equal(calls.filter(call => call.startsWith('POST')).length, 1);
  assert.equal(state.tradingMode, 'live');
});

test('the daily loss cap stops live trading before the next order', async () => {
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910 } };
  state.live = { audit: [], position: null, trades: [{ day: schedulerDay(5000), pnlEur: -0.6, proceedsEur: 4.4, spentEur: 5 }], blocked: null };
  let calls = 0;
  const result = await syncLive(state, { market: { quotes: { BTC: {} } }, env: { ...ENV, LIVE_DAILY_LOSS_EUR: '0.5' }, fetcher: async () => { calls += 1; }, now: 5000, waitMs: 0 });
  assert.equal(result.status, 'aborted');
  assert.equal(result.reason, 'daily_loss_cap');
  assert.equal(state.tradingMode, 'paper');
  assert.equal(calls, 0, 'no exchange call after the explicit cap is hit');
  assert.equal(state.live.blocked.reason, 'daily_loss_cap');
});

test('no fixed €5 cap: the live order may use the free balance minus the fee reserve', async () => {
  assert.deepEqual(liveCaps({}), { maxOrderEur: 25, dailyLossEur: null, dailyLossPct: 0.1, weeklyLossPct: 0.2,
    totalLossPct: 0.3, riskPerTradePct: 0.02, maxExposurePct: 0.5, maxRiskEur: null, maxExposureEur: null,
    maxConsecutiveLosses: 3, recoveryPauseHours: 24 });
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: '0', LIVE_MAX_EXPOSURE_PCT: '0' }).maxOrderEur, 25);
  assert.equal(liveCaps({ LIVE_MAX_EXPOSURE_PCT: '0' }).maxExposurePct, 0.5);
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: '20' }).maxOrderEur, 20);
  const custom = liveCaps({ LIVE_WEEKLY_LOSS_PCT: '15', LIVE_TOTAL_LOSS_PCT: '25', LIVE_MAX_RISK_PCT: '1',
    LIVE_MAX_EXPOSURE_PCT: '80', LIVE_MAX_RISK_EUR: '2', LIVE_MAX_EXPOSURE_EUR: '40', LIVE_MAX_CONSECUTIVE_LOSSES: '4', LIVE_RECOVERY_PAUSE_HOURS: '6' });
  assert.equal(custom.weeklyLossPct, 0.15); assert.equal(custom.totalLossPct, 0.25); assert.equal(custom.riskPerTradePct, 0.01);
  assert.equal(custom.maxExposurePct, 0.8); assert.equal(custom.maxRiskEur, 2); assert.equal(custom.maxExposureEur, 40);
  assert.equal(custom.maxConsecutiveLosses, 4); assert.equal(custom.recoveryPauseHours, 6);
  assert.equal(liveSpendableEur(50, liveCaps()), 25);
  assert.equal(liveSpendableEur(50, liveCaps({ LIVE_MAX_ORDER_EUR: '20' })), 20);
  assert.equal(liveSpendableEur(50, liveCaps({ LIVE_MAX_ORDER_EUR: '1000', LIVE_MAX_EXPOSURE_PCT: '100' })), 49.87);
  assert.equal(liveDailyLossLimit({ day: { baseEur: 50 } }, liveCaps()), 5);
  const seen = [];
  const fetcher = async (url, init = {}) => {
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '50', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    if ((init.method || 'GET') === 'POST') {
      const body = JSON.parse(init.body); seen.push(body);
      return json({ orderId: 'b1', status: 'filled', filledAmount: '0.001', filledAmountQuote: body.amountQuote, feePaid: '0.1', feeCurrency: 'EUR' });
    }
    throw Error('unexpected ' + url);
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.001, entry: 10000, stop: 9910, target: 10500 } };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: LEGACY_ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, 'ok');
  assert.equal(seen[0].amountQuote, '49.87');
  assert.equal(state.live.position.stop, 9910);
  assert.ok(state.live.audit.some(entry => entry.type === 'live-buy' && entry.amountQuote === 49.87));
});

test('a partial paper stake scales to the same share of the free live balance', async () => {
  const seen = [];
  const fetcher = async (url, init = {}) => {
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '50', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    if ((init.method || 'GET') === 'POST') {
      const body = JSON.parse(init.body); seen.push(body);
      return json({ orderId: 'b2', status: 'filled', filledAmount: '0.0008', filledAmountQuote: body.amountQuote, feePaid: '0.1', feeCurrency: 'EUR' });
    }
    throw Error('unexpected ' + url);
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 10,
    position: { symbol: 'BTC', allocation: 40, publishedAt: 1000, units: 0.0004, entry: 10000, stop: 9910, target: 10500 } };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: LEGACY_ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, 'ok');
  assert.equal(seen[0].amountQuote, '39.89', '80% paper stake of 49.87 free balance after fee reserve');
  assert.ok(state.live.audit.some(entry => entry.type === 'live-buy' && entry.paperSharePct === 80));
});

test('a live buy is skipped when the paper position has no valid stop', async () => {
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.001, entry: 10000 } };
  const result = await syncLive(state, { market: { quotes: { BTC: {} } }, env: ENV,
    fetcher: async () => { throw Error('no exchange call expected'); }, now: 2000, waitMs: 0 });
  assert.equal(result.status, 'skipped');
  assert.deepEqual(result.blockers, ['stop_missing']);
  assert.equal(state.live.position, null);
});

test('stopping is one-way and the summary never hides why live stopped', () => {
  const state = startLive({ ...initialLedger(), events: [] }, 10);
  stopLive(state, 'manual_stop', 20);
  const summary = liveSummary(state, null, ENV);
  assert.equal(summary.mode, 'paper');
  assert.equal(summary.blocked.reason, 'manual_stop');
  assert.equal(summary.caps.maxOrderEur, 25);
  assert.equal(summary.caps.dailyLossEur, null);
  assert.equal(summary.caps.dailyLossPct, 0.1);
  assert.equal(LIVE_CONFIRM_PHRASE, 'ACTIEF HANDELEN');
  assert.equal(summary.paperRecord.wins, 0);
  assert.equal(summary.lastStop.reason, 'manual_stop');
  assert.ok(summary.deadMan);
  assert.ok(summary.budget);
});

test('a stop that risks more than the per-trade limit blocks the buy and stops live without an order', async () => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(method + ' ' + url.replace('https://api.bitvavo.com', ''));
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '50', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    if (method === 'POST') throw Error('no order may be sent when the risk limit fails');
    throw Error('unexpected ' + url);
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.005, entry: 10000, stop: 9000, target: 10500 } };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, 'aborted');
  assert.equal(result.reason, 'risk_per_trade_exceeded');
  assert.equal(state.tradingMode, 'paper');
  assert.equal(state.live.blocked.reason, 'risk_per_trade_exceeded');
  assert.equal(state.live.position, null);
  assert.equal(calls.filter(call => call.startsWith('POST')).length, 0);
  assert.ok(state.live.audit.some(entry => entry.type === 'live-buy-blocked' && entry.blockers.includes('risk_per_trade_exceeded')));
  assert.ok(state.live.pauseUntil > 2000);
});

test('weekly and total loss caps stop live before any exchange call', async () => {
  const T = Date.parse('2026-12-22T12:00:00Z');
  const make = () => ({ ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.005, entry: 10000, stop: 9910, target: 10500 } });
  const weekState = make();
  weekState.live = { audit: [], position: null, blocked: null,
    week: { week: liveWeekKey(T), baseEur: 5 },
    trades: [{ pnlEur: -1.2, at: T - 2 * 3600000, day: liveDayKey(T - 2 * 3600000) }] };
  let calls = 0;
  const weekResult = await syncLive(weekState, { market: { quotes: { BTC: {} } }, env: { ...ENV, LIVE_DAILY_LOSS_EUR: '100' },
    fetcher: async () => { calls += 1; }, now: T, waitMs: 0 });
  assert.equal(weekResult.reason, 'weekly_loss_cap');
  assert.equal(weekState.tradingMode, 'paper');
  assert.equal(calls, 0);

  const totalState = make();
  totalState.live = { audit: [], position: null, blocked: null, total: { baseEur: 5 },
    trades: [{ pnlEur: -1.6, at: T - 2 * 3600000, day: liveDayKey(T - 2 * 3600000) }] };
  let totalCalls = 0;
  const totalResult = await syncLive(totalState, { market: { quotes: { BTC: {} } },
    env: { ...ENV, LIVE_DAILY_LOSS_EUR: '100', LIVE_WEEKLY_LOSS_PCT: '90' },
    fetcher: async () => { totalCalls += 1; }, now: T, waitMs: 0 });
  assert.equal(totalResult.reason, 'total_loss_cap');
  assert.equal(totalState.tradingMode, 'paper');
  assert.equal(totalCalls, 0);
});

test('an automatic stop starts a recovery pause that survives a new start; a manual stop does not', () => {
  const T = 1000000;
  const state = readyState();
  stopLive(state, 'bitvavo_error_310', T, liveCaps(ENV));
  assert.equal(state.live.pauseUntil, T + 24 * 3600000);
  assert.equal(state.live.blocked.auto, true);
  const paused = readinessBlockers({ state, env: ENV, now: T + 3600000 }).map(b => b.code);
  assert.ok(paused.includes('manual_rearm_required'));
  assert.ok(paused.includes('recovery_pause'));
  startLive(state, T + 3600000);
  assert.equal(state.live.lastStop.reason, 'bitvavo_error_310');
  assert.equal(state.live.blocked, null);
  assert.deepEqual(readinessBlockers({ state, env: ENV, now: T + 3600000 }).map(b => b.code), ['recovery_pause']);
  assert.deepEqual(readinessBlockers({ state, env: ENV, now: T + 25 * 3600000 }).map(b => b.code), []);

  const manual = readyState();
  stopLive(manual, 'manual_stop', T, liveCaps(ENV));
  assert.equal(manual.live.pauseUntil, undefined);
  assert.equal(manual.live.blocked.auto, false);
  assert.deepEqual(readinessBlockers({ state: manual, env: ENV, now: T + 3600000 }).map(b => b.code), ['manual_rearm_required']);
});

test('an active recovery pause blocks a new buy, and three losses in a row pause after the sell', async () => {
  const T = Date.parse('2026-12-22T12:00:00Z');
  let calls = 0;
  const pausedState = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.005, entry: 10000, stop: 9910, target: 10500 },
    live: { audit: [], position: null, trades: [], blocked: null, pauseUntil: T + 3600000 } };
  const paused = await syncLive(pausedState, { market: { quotes: { BTC: {} } }, env: ENV, fetcher: async () => { calls += 1; }, now: T, waitMs: 0 });
  assert.equal(paused.status, 'skipped');
  assert.ok(paused.blockers.includes('recovery_pause'));
  assert.equal(calls, 0);

  const loss = (at, pnlEur) => ({ pnlEur, at, day: liveDayKey(at), spentEur: 5, proceedsEur: 5 + pnlEur });
  const state = { ...readyState(), tradingMode: 'live', cash: 0, position: null,
    live: { audit: [], blocked: null, trades: [loss(T - 7200000, -0.4), loss(T - 3600000, -0.5)],
      position: { symbol: 'BTC', market: 'BTC-EUR', units: 0.0005, spentEur: 5, openedAt: T - 600000, stop: 9910, entry: 10000, orderId: 'b1' } } };
  const closed = await syncLive(state, { market: { quotes: {} }, env: ENV, now: T, waitMs: 0,
    fetcher: async (url, init = {}) => {
      assert.equal(init.method, 'POST');
      return json({ orderId: 's1', status: 'filled', filledAmount: '0.0004995', filledAmountQuote: '4.1', feePaid: '0.01', feeCurrency: 'EUR' });
    } });
  assert.equal(closed.status, 'ok');
  assert.equal(closed.stopped, 'recovery_pause');
  assert.equal(state.tradingMode, 'paper');
  assert.equal(state.live.blocked.reason, 'recovery_pause');
  assert.equal(state.live.position, null);
  assert.ok(state.live.pauseUntil >= T + 24 * 3600000);
  assert.ok(state.live.trades.at(-1).pnlEur < 0);
  assert.equal(state.live.trades.length, 3);
});

test('restart recovery reconciles a stored buy order once, and an uncertain order stops without a resend', async () => {
  const T = Date.parse('2026-12-22T12:00:00Z');
  const paperPosition = { symbol: 'BTC', allocation: 50, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910, target: 10500 };
  const pendingOrder = { side: 'buy', market: 'BTC-EUR', symbol: 'BTC', operatorId: 'ck-1', orderId: 'b0', status: 'new',
    filledAmount: 0, filledQuote: 0, amountQuote: 5, uncertain: false, createdAt: T - 60000, at: T - 60000 };
  let posts = 0, gets = 0;
  const state = { ...readyState(), tradingMode: 'live', cash: 0, position: paperPosition,
    live: { audit: [], position: null, trades: [], blocked: null, pendingOrder } };
  const recovered = await syncLive(state, { market: { quotes: { BTC: {} } }, env: ENV, now: T, waitMs: 0,
    fetcher: async (url, init = {}) => {
      if (init.method === 'POST') { posts += 1; throw Error('must not POST'); }
      gets += 1;
      return json({ orderId: 'b0', status: 'filled', filledAmount: '0.0005', filledAmountQuote: '5', feePaid: '0.01', feeCurrency: 'EUR' });
    } });
  assert.equal(recovered.status, 'ok');
  assert.equal(posts, 0);
  assert.ok(gets >= 1);
  assert.equal(state.live.pendingOrder, undefined);
  assert.equal(state.live.position.units, 0.0005);
  assert.equal(state.live.position.orderId, 'b0');
  assert.equal(state.live.trades.length, 0);

  let calls = 0, lookups = 0;
  const uncertain = { ...readyState(), tradingMode: 'live', cash: 0, position: paperPosition,
    live: { audit: [], position: null, trades: [], blocked: null,
      pendingOrder: { ...pendingOrder, orderId: null, uncertain: true } } };
  const stopped = await syncLive(uncertain, { market: { quotes: { BTC: {} } }, env: ENV, now: T, waitMs: 0,
    fetcher: async (url, init = {}) => {
      if (init.method === 'POST') { calls += 1; throw Error('must not POST'); }
      lookups += 1;
      if (url.includes('/v2/trades')) return json([]);
      if (url.includes('/v2/ordersOpen')) return json([]);
      return json([{ symbol: 'EUR', available: '1000', inOrder: '0' }]);
    } });
  assert.equal(stopped.status, 'aborted');
  assert.equal(stopped.reason, 'order_outcome_uncertain');
  assert.equal(calls, 0, 'the lookup only reads and never resends an order');
  assert.ok(lookups >= 1);
  assert.equal(uncertain.tradingMode, 'paper');
  assert.equal(uncertain.live.blocked.reason, 'order_outcome_uncertain');
});
