import test from 'node:test';
import assert from 'node:assert/strict';
import { claimSourceRefresh, storeAvailable } from '../lib/store.js';

// Regression for the production fault behind "Redis source refresh not restored"
// and "zero active EUR markets". The budget Lua script JSON-encodes whatever the
// inner call returns. A Redis status reply is a table inside Lua, so a successful
// SET encodes to {ok:"OK"} and never the string "OK". A claim that compared the
// parsed value with "OK" therefore reported "not my turn" on every successful
// lock: the hourly key stayed set, no public source was ever fetched, the cached
// context stayed empty and the EUR catalogue resolved to zero trading markets.
//
// The stub below encodes the reply the way Redis really does, so this test fails
// against the old comparison and passes only when the claim returns a boolean.
test('the hourly source claim starts once, blocks duplicates and resumes after expiry', async () => {
  const original = { fetch: globalThis.fetch, url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
  const db = new Map();
  const json = data => ({ ok: true, json: async () => data });
  globalThis.fetch = async (url, init = {}) => {
    assert.equal(url, 'https://redis.test', 'the claim must go through the Upstash REST endpoint');
    const parts = JSON.parse(init.body);
    assert.equal(parts[0], 'EVAL', 'the claim must stay inside the atomic budget script');
    const script = parts[1];
    assert.match(script, /storage-budget-v2/, 'the daily budget must still be metered');
    const key = parts[3];
    let value;
    if (db.has(key)) value = false;
    else {
      db.set(key, '1');
      // Old script returned the SET status reply: {ok:"OK"} after encoding.
      // New script returns an explicit boolean.
      value = script.includes('then return true') ? true : { ok: 'OK' };
    }
    return json({ result: JSON.stringify({ value, budget: { day: 'test', lane: 'sources', bytes: 100, commands: 4 } }) });
  };
  try {
    assert.equal(storeAvailable(), true);
    assert.equal(await claimSourceRefresh('context', 3600), true, 'first claim must start the refresh');
    assert.equal(await claimSourceRefresh('context', 3600), false, 'a second claim in the same hour must not fetch again');
    db.delete('crypto-kansen-ai:sources:v1:refresh:context');
    assert.equal(await claimSourceRefresh('context', 3600), true, 'the claim resumes after expiry or removal');
  } finally {
    globalThis.fetch = original.fetch;
    for (const [name, previous] of [['UPSTASH_REDIS_REST_URL', original.url], ['UPSTASH_REDIS_REST_TOKEN', original.token]]) {
      if (previous === undefined) delete process.env[name]; else process.env[name] = previous;
    }
  }
});
