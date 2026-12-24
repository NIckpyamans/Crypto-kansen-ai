import test from 'node:test';
import assert from 'node:assert/strict';
import {initialLedger} from '../lib/paper.js';
import {decodeStoredJson, encodeStoredJson, loadState} from '../lib/store.js';
import {STATE_KEY,withCronFixture} from './cron-harness.js';

test('trusted cron commits the existing paper ledger and responds while a source is still pending', async () => {
  const startedAt=Date.now()-60000;
  const event={type:'paper-continued',id:'paper-continuous-2026-10-09',at:startedAt};
  const db=new Map([[STATE_KEY,JSON.stringify({...initialLedger(),startedAt,cash:3.24,realized:-1.76,events:[event]})]]);
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  let catalogRequested=false, catalogResolved=false;
  await withCronFixture({
    db,
    markets:async()=>{
      catalogRequested=true;
      await blocked;
      catalogResolved=true;
      return [{market:'BTC-EUR',base:'BTC',quote:'EUR',status:'trading'}];
    }
  },async({run,done,hasPending})=>{
    try {
      const {code,body}=await run();
      assert.equal(code,200);
      assert.equal(body.mode,'paper');
      assert.equal(body.trusted,true);
      assert.equal(body.liveTrading,false);
      assert.equal(body.contextRefresh,'queued');
      assert.equal(hasPending(),true);
      assert.equal(catalogResolved,false);
      const saved=decodeStoredJson(db.get(STATE_KEY));
      assert.equal(saved.cash,3.24);
      assert.equal(saved.realized,-1.76);
      assert.deepEqual(saved.events[0],event);
      assert.equal(saved.position,null);
      assert.equal(saved.cadence.streak,1);
      release();
      await done();
      assert.equal(catalogRequested,true);
      assert.equal(decodeStoredJson(db.get('crypto-kansen-ai:sources:v1:context')).sources.markets.data[0].market,'BTC-EUR');
    } finally {
      release();
    }
  });
});

test('an untrusted fallback call keeps the compact cadence between two trusted minute calls', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const ledgerCadence = { streak: 4, checks: 100, delayed: 0, maxGapMs: 60000, ready: false, lastAt: now - 240000 };
  const liveCadence = { streak: 5, checks: 101, delayed: 0, maxGapMs: 60000, ready: false, lastAt: now - 60000 };
  const ledger = { ...initialLedger(), startedAt: now - 3600000, cadence: ledgerCadence, awaitingScheduler: true,
    lastCheck: { checkedAt: now - 10000, ok: true } };
  const snapshot = { version: 1, cadence: liveCadence, awaitingScheduler: true, lastCheckAt: now - 10000,
    lastCheckOk: true, active: false, updatedAt: now - 60000 };
  const db = new Map([[STATE_KEY, encodeStoredJson(ledger)], [schedulerKey, encodeStoredJson(snapshot)]]);
  await withCronFixture({ db }, async ({ run, runFallback, done }) => {
    const first = await run();
    await done();
    assert.equal(first.code, 200);
    assert.equal(first.body.trusted, true);
    assert.equal(first.body.skipped, true);
    assert.equal(first.body.cadence.streak, 6);
    assert.equal(first.body.cadence.ready, true);
    const trustedCadence = decodeStoredJson(db.get(schedulerKey)).cadence;
    assert.equal(trustedCadence.streak, 6);
    assert.ok(trustedCadence.lastAt >= now - 1000);

    const fallback = await runFallback();
    await done();
    assert.equal(fallback.code, 200);
    assert.equal(fallback.body.trusted, false);
    assert.equal(fallback.body.skipped, true);
    const afterFallback = decodeStoredJson(db.get(schedulerKey));
    assert.equal(afterFallback.cadence.lastAt, trustedCadence.lastAt, 'fallback does not restore the older ledger cadence');
    assert.equal(afterFallback.cadence.streak, 6);
    assert.equal(afterFallback.cadence.ready, true);
    assert.equal(decodeStoredJson(db.get(STATE_KEY)).cadence.lastAt, trustedCadence.lastAt);

    const second = await run();
    await done();
    assert.equal(second.code, 200);
    assert.equal(second.body.trusted, true);
    assert.equal(second.body.cadence.streak, 6);
    assert.equal(second.body.cadence.ready, true);
    assert.equal(decodeStoredJson(db.get(schedulerKey)).cadence.lastAt, trustedCadence.lastAt,
      'the next trusted minute call keeps the live cadence');
  });
});

test('an open paper position keeps the minute heartbeat without a full scan', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const ledgerEncoded = encodeStoredJson({ ...initialLedger(), position: { symbol: 'SOL' }, startedAt: now - 3600000 });
  const snapshot = { version: 1, cadence: { streak: 6, checks: 6, delayed: 0, maxGapMs: 60000, ready: true, lastAt: now - 60000 },
    awaitingScheduler: false, lastCheckAt: now - 60000, lastCheckOk: true, active: true, updatedAt: now - 60000 };
  const db = new Map([[STATE_KEY, ledgerEncoded], [schedulerKey, encodeStoredJson(snapshot)]]);
  await withCronFixture({ db }, async ({ run, done }) => {
    const result = await run();
    await done();
    assert.equal(result.code, 200);
    assert.equal(result.body.skipped, true);
    assert.equal(result.body.cadence.streak, 7);
    assert.equal(db.get(STATE_KEY), ledgerEncoded, 'the full ledger is not rewritten every minute for an open position');
  });
});

test('minute calls between scans update only the compact heartbeat snapshot', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const db = new Map([[STATE_KEY, encodeStoredJson({ ...initialLedger(), startedAt: now - 3600000 })]]);
  await withCronFixture({ db }, async ({ run, done }) => {
    const first = await run();
    await done();
    assert.equal(first.code, 200);
    assert.equal(first.body.mode, 'paper');
    const ledgerAfterScan = db.get(STATE_KEY);
    const snapshot = decodeStoredJson(db.get(schedulerKey));
    assert.ok(snapshot && Number.isFinite(snapshot.lastCheckAt));
    const earlier = { ...snapshot, cadence: { ...snapshot.cadence, lastAt: Date.now() - 60000 } };
    db.set(schedulerKey, encodeStoredJson(earlier));
    const second = await run();
    assert.equal(second.code, 200);
    assert.equal(second.body.executionOk, true);
    assert.equal(second.body.skipped, true);
    assert.equal(second.body.contextRefresh, 'deferred_to_scan');
    assert.equal(db.get(STATE_KEY), ledgerAfterScan, 'the full ledger is not rewritten between scans');
    const updated = decodeStoredJson(db.get(schedulerKey));
    assert.ok(updated.cadence.lastAt > earlier.cadence.lastAt, 'the compact snapshot records the heartbeat');
    const merged = await loadState(() => { throw Error('missing'); });
    assert.equal(merged.cadence.lastAt, updated.cadence.lastAt, 'readers receive the live heartbeat');
  });
});

test('a minute stop hit from the light watch forces the full scan to close the paper position', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const position = { symbol: 'BTC', entry: 100, stop: 99, target: 105, allocation: 50, units: 0.5,
    openedAt: now - 300000, publishedAt: now - 600000 };
  const ledger = { ...initialLedger(), startedAt: now - 3600000, cash: 0, position,
    cadence: { streak: 6, checks: 6, delayed: 0, maxGapMs: 60000, ready: true, lastAt: now - 60000 },
    lastCheck: { checkedAt: now - 60000, ok: true, entryReady: true } };
  const snapshot = { version: 1, cadence: ledger.cadence, awaitingScheduler: false,
    lastCheckAt: now - 60000, lastCheckOk: true, active: true,
    watch: { paper: { symbol: 'BTC', stop: 99, target: 105, openedAt: position.openedAt }, pending: null, liveOpen: false },
    stopOk: true, updatedAt: now - 60000 };
  const db = new Map([[STATE_KEY, encodeStoredJson(ledger)], [schedulerKey, encodeStoredJson(snapshot)]]);
  await withCronFixture({ db, ticker: [{ market: 'BTC-EUR', bid: '98', ask: '98.1', timestamp: now }] }, async ({ run, done }) => {
    const result = await run();
    await done();
    assert.equal(result.code, 200);
    assert.equal(result.body.skipped, false, 'the full scan runs instead of a plain heartbeat');
    assert.equal(result.body.minuteCheck.trigger, 'stop');
    assert.ok(result.body.minuteCheck.status === 'triggered' || result.body.minuteCheck.status === 'trigger');
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.position, null, 'the full scan closes the paper position');
    assert.ok(saved.events.some((event) => event.type === 'closed' && event.reason === 'stop'));
  });
});
