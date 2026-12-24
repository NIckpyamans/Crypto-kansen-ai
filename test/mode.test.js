import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import handler from '../api/mode.js';
import { initialLedger } from '../lib/paper.js';
import { budgetMock } from './budget-mock.js';
import { decodeStoredJson, encodeStoredJson } from '../lib/store.js';

const key = 'crypto-kansen-ai:paper-state:v2';
const json = data => ({ ok: true, json: async () => data });

test('the mode route needs the phrase, refuses while gates fail and stops with one click', async () => {
  const original = { fetch: globalThis.fetch, env: { ...process.env } };
  const DAY = 86400000, HOUR = 3600000, NOW = Date.now();
  const startedAt = NOW - 8 * DAY;
  const evidence = Array.from({ length: 30 }, (_, i) => ({ type: 'closed', at: startedAt + i * 6 * HOUR, symbol: 'BTC', net: 0.1 + i * 0.01 }));
  const db = new Map([[key, encodeStoredJson({ ...initialLedger(), startedAt, events: evidence, realized: 7.35, wins: 30, losses: 0, cadence: { ready: true }, lastCheck: { entryReady: true } })]]);
  const requests = [];
  Object.assign(process.env, {
    UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'test',
    CRON_SECRET: 'test', APP_USER: 'nick',
    APP_PASSWORD_HASH: createHash('sha256').update('crypto-kansen-ai:test').digest('hex')
  });
  delete process.env.LIVE_TRADING_ENABLED;
  delete process.env.BITVAVO_API_KEY;
  delete process.env.BITVAVO_API_SECRET;
  globalThis.fetch = async (url, init = {}) => {
    requests.push(url);
    if (url === 'https://redis.test') {
      const parts = JSON.parse(init.body);
      const budget = budgetMock(parts, db);
      if (budget) return json(budget);
      const [op, lock, value] = parts;
      if (op === 'SET') { db.set(lock, value); return json({ result: 'OK' }); }
      if (op === 'EVAL') {
        if (parts[1].includes("redis.call('SET',KEYS[2]")) {
          const ok = db.get(parts[3]) === parts[5];
          if (ok) { db.set(parts[4], parts[6]); db.delete(parts[3]); }
          return json({ result: ok ? 1 : 0 });
        }
        const ok = db.get(parts[3]) === parts[4];
        if (ok) db.delete(parts[3]);
        return json({ result: ok ? 1 : 0 });
      }
      throw Error(op);
    }
    if (url === 'https://api.bitvavo.com/v2/balance') return json([{ symbol: 'EUR', available: '5', inOrder: '0' }]);
    if (url === 'https://api.bitvavo.com/v2/ordersOpen') return json([]);
    if (url.includes('/candles?interval=1d')) return json(Array.from({ length: 9 }, (_, i) => [startedAt + i * DAY, '100', '101', '99', '101', '10']));
    throw Error('unexpected network ' + url);
  };
  const auth = 'Basic ' + Buffer.from('nick:test').toString('base64');
  const call = async (method, body, extraHeaders = {}) => {
    const response = {
      statusCode: 200, headers: {}, body: null,
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; }
    };
    await handler({ method, headers: { authorization: auth, ...extraHeaders }, body }, response);
    return response;
  };
  const stored = () => decodeStoredJson(db.get(key));
  try {
    assert.equal((await call('POST', { mode: 'live' })).statusCode, 400);
    assert.equal(stored().tradingMode, undefined);

    const gated = await call('POST', { mode: 'live', phrase: 'ACTIEF HANDELEN' });
    assert.equal(gated.statusCode, 409);
    assert.ok(gated.body.blockers.some(blocker => blocker.code === 'master_switch_off'));
    assert.ok(gated.body.blockers.some(blocker => blocker.code === 'credentials_missing'));
    assert.equal(stored().tradingMode, undefined);

    Object.assign(process.env, { LIVE_TRADING_ENABLED: '1', BITVAVO_API_KEY: 'key', BITVAVO_API_SECRET: 'secret' });
    const enabled = await call('POST', { mode: 'live', phrase: 'actief handelen' });
    assert.equal(enabled.statusCode, 200);
    assert.equal(enabled.body.mode, 'live');
    assert.equal(stored().tradingMode, 'live');
    assert.ok(stored().events.some(event => event.type === 'live-started'));

    const status = await call('GET');
    assert.equal(status.statusCode, 200);
    assert.equal(status.body.mode, 'live');
    assert.equal(status.body.preflight.ok, true);

    const stopped = await call('POST', { mode: 'paper' });
    assert.equal(stopped.statusCode, 200);
    assert.equal(stopped.body.mode, 'paper');
    assert.equal(stored().tradingMode, 'paper');
    assert.equal(stored().live.blocked.reason, 'manual_stop');

    const crossSite = await call('POST', { mode: 'live', phrase: 'ACTIEF HANDELEN' },
      { origin: 'https://evil.test', host: 'local.test' });
    assert.equal(crossSite.statusCode, 403);
    assert.equal(stored().tradingMode, 'paper');
  } finally {
    globalThis.fetch = original.fetch;
    for (const name of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'CRON_SECRET', 'APP_USER', 'APP_PASSWORD_HASH', 'LIVE_TRADING_ENABLED', 'BITVAVO_API_KEY', 'BITVAVO_API_SECRET']) {
      if (original.env[name] === undefined) delete process.env[name]; else process.env[name] = original.env[name];
    }
  }
});
