// Shared mock transport for cron handler tests: mocked Redis, public market
// providers and an optional alert webhook. No real network calls are made.
import handler from "../api/cron.js";
import { budgetMock } from "./budget-mock.js";

export const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
const LOCK_KEY = STATE_KEY + ":lock";
const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const BASE_ENV = { VERCEL: "1", CRON_SECRET: "test", UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "test", PAPER_SCHEDULER_ID: "cloudflare-worker" };

const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

function redisReply(parts, db) {
  if (parts[0] === "EVAL" && parts[1].includes("-- scheduler-tick-v1")) {
    const schedulerKey = parts[3], lockKey = parts[4], token = parts[6];
    if (db.has(lockKey)) return json({ result: JSON.stringify({ value: { busy: true }, budget: { day: "test" } }) });
    db.set(lockKey, token);
    return json({ result: JSON.stringify({ value: { raw: db.get(schedulerKey) || null, token }, budget: { day: "test" } }) });
  }
  if (parts[0] === "EVAL" && parts[1].includes("if not prior[1]")) {
    db.set(LOCK_KEY, parts[8]);
    return json({ result: JSON.stringify({ value: { raw: db.get(STATE_KEY), token: parts[8] }, budget: { day: "test" } }) });
  }
  if (parts[0] === "EVAL" && parts[1].includes("storage-budget-v2")) return json(budgetMock(parts, db));
  if (parts[0] === "EVAL" && (parts[2] === 2 || parts[2] === 3)) {
    const keyCount = parts[2], lockKey = parts[3], stateKey = parts[4], token = parts[3 + keyCount], stateValue = parts[4 + keyCount];
    const ok = db.get(lockKey) === token;
    if (ok) {
      db.set(stateKey, stateValue);
      if (keyCount === 3) db.set(parts[5], parts[5 + keyCount]);
      db.delete(lockKey);
    }
    return json({ result: ok ? 1 : 0 });
  }
  if (parts[0] === "EVAL" && parts[2] === 1) {
    const ok = db.get(parts[3]) === parts[4];
    if (ok) db.delete(parts[3]);
    return json({ result: ok ? 1 : 0 });
  }
  if (parts[0] === "SET") { db.set(parts[1], parts[2]); return json({ result: "OK" }); }
  throw Error(`unexpected redis command: ${parts[0]}`);
}

export async function withCronFixture({ db, env = {}, clearEnv = [], webhookStatus = 200, markets = null, ticker = null, kraken = null }, fn) {
  const hookUrl = env.ALERT_WEBHOOK_URL;
  const hookCalls = [];
  const keys = [...new Set([...Object.keys(BASE_ENV), ...Object.keys(env), ...clearEnv])];
  const previous = { fetch: globalThis.fetch, context: globalThis[REQUEST_CONTEXT],
    env: Object.fromEntries(keys.map((key) => [key, process.env[key]])) };
  Object.assign(process.env, BASE_ENV, env);
  for (const key of clearEnv) delete process.env[key];
  globalThis.fetch = async (url, init = {}) => {
    if (hookUrl && url === hookUrl) {
      hookCalls.push({ url, options: init });
      return json(webhookStatus < 400 ? { ok: true } : { error: "failed" }, webhookStatus);
    }
    if (url === "https://redis.test") return redisReply(JSON.parse(init.body), db);
    if (url === "https://api.bitvavo.com/v2/markets") {
      return json(typeof markets === "function" ? await markets() : markets || [{ market: "BTC-EUR", base: "BTC", quote: "EUR", status: "trading" }]);
    }
    if (url === "https://api.bitvavo.com/v2/assets") return json([{ symbol: "BTC", name: "Bitcoin" }]);
    if (url.includes("api.kraken.com")) {
      if (url.includes("/AssetPairs")) return json({ error: [], result: kraken?.pairs || {} });
      return json({ error: [], result: kraken?.tickers || {} });
    }
    if (url.endsWith("/ticker/24h")) return json(typeof ticker === "function" ? await ticker() : ticker || []);
    if (url.includes("/candles")) return json([]);
    throw Error(`provider unavailable in fixture: ${url}`);
  };
  let pending;
  globalThis[REQUEST_CONTEXT] = { get: () => ({ waitUntil: (promise) => { pending = promise; } }) };
  const done = async () => { const current = pending; pending = undefined; await current?.catch(() => {}); };
  const request = async (headers) => {
    let code, body;
    const response = {
      status(n) { code = n; return this; },
      json(data) { body = data; return this; },
      setHeader() { return this; },
      end() { return this; }
    };
    await handler({ method: "GET", headers }, response);
    return { code, body };
  };
  const run = () => request({ authorization: "Bearer test", "x-paper-scheduler": "1",
    "x-paper-scheduler-id": "cloudflare-worker" });
  const runWith = (headers = {}) => request({ authorization: "Bearer test", "x-paper-scheduler": "1", ...headers });
  const runFallback = () => request({ authorization: "Bearer test" });
  try {
    return await fn({ run, runWith, runFallback, hookCalls, done, db, hasPending: () => Boolean(pending) });
  } finally {
    await done();
    globalThis.fetch = previous.fetch;
    if (previous.context === undefined) delete globalThis[REQUEST_CONTEXT];
    else globalThis[REQUEST_CONTEXT] = previous.context;
    for (const [key, value] of Object.entries(previous.env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
