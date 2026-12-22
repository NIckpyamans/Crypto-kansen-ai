import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { decimal, normalizeOrder, orderBody, placeMarketBuy } from '../lib/bitvavo-order.js';
import {
  LIVE_CONFIRM_PHRASE, liveCaps, liveDailyLossLimit, liveEvidence, liveSpendableEur, liveSummary, preflightBlockers, readinessBlockers, startLive, stopLive, syncLive, tradingMode
} from '../lib/live.js';
import { initialLedger } from '../lib/paper.js';
import { schedulerDay } from '../lib/cadence.js';

const ENV = { LIVE_TRADING_ENABLED: '1', BITVAVO_API_KEY: 'key', BITVAVO_API_SECRET: 'secret' };
const winningEvents = () => Array.from({ length: 10 }, (_, i) => ({ type: 'closed', at: 1000 + i, symbol: 'BTC', net: 0.1 + i * 0.01 }));
const readyState = () => ({ ...initialLedger(), events: winningEvents(), realized: 1.45, wins: 10, losses: 0,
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
  const losing = { ...readyState(), events: Array.from({ length: 10 }, (_, i) => ({ type: 'closed', net: -0.1 - i * 0.01 })) };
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
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(method + ' ' + url.replace('https://api.bitvavo.com', ''));
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '5', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      return json(body.side === 'buy'
        ? { orderId: 'b1', status: 'filled', filledAmount: '0.0005', filledAmountQuote: '5', feePaid: '0.01', feeCurrency: 'EUR' }
        : { orderId: 's1', status: 'filled', filledAmount: '0.0004995', filledAmountQuote: '5.2', feePaid: '0.01', feeCurrency: 'EUR' });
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
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 1);

  await syncLive(state, { market, env: ENV, fetcher, now: 3000, waitMs: 0 });
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 1, 'no second buy while the paper position is open');

  state.position = null;
  const closed = await syncLive(state, { market, env: ENV, fetcher, now: 4000, waitMs: 0 });
  assert.equal(closed.status, 'ok');
  assert.equal(state.live.position, null);
  assert.equal(state.live.trades.length, 1);
  assert.ok(Math.abs(state.live.trades[0].pnlEur - 0.2) < 1e-9);
  assert.equal(state.live.trades[0].day, schedulerDay(4000));
  assert.equal(calls.filter(call => call === 'POST /v2/order').length, 2);
});

test('a rejected order returns to paper, records the reason and needs a human re-arm', async () => {
  const fetcher = async (url) => {
    if (url.endsWith('/v2/balance')) return json([{ symbol: 'EUR', available: '5', inOrder: '0' }]);
    if (url.endsWith('/v2/ordersOpen')) return json([]);
    return { ok: false, status: 403, json: async () => ({ errorCode: 310 }) };
  };
  const state = { ...readyState(), tradingMode: 'live', cash: 0,
    position: { symbol: 'BTC', allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910 } };
  const result = await syncLive(state, { market: { quotes: { BTC: {} } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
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
  assert.deepEqual(liveCaps({}), { maxOrderEur: null, dailyLossEur: null, dailyLossPct: 0.1 });
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: '20' }).maxOrderEur, 20);
  assert.equal(liveSpendableEur(50, liveCaps()), 49.87);
  assert.equal(liveSpendableEur(50, liveCaps({ LIVE_MAX_ORDER_EUR: '20' })), 20);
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
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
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
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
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
  assert.equal(summary.caps.maxOrderEur, null);
  assert.equal(summary.caps.dailyLossEur, null);
  assert.equal(summary.caps.dailyLossPct, 0.1);
  assert.equal(LIVE_CONFIRM_PHRASE, 'ACTIEF HANDELEN');
  assert.equal(summary.paperRecord.wins, 0);
});
