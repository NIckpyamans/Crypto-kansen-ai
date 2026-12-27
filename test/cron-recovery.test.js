import test from 'node:test';
import assert from 'node:assert/strict';
import {initialLedger} from '../lib/paper.js';
import {decodeStoredJson, encodeStoredJson, loadState, updateSchedulerRegieWatch} from '../lib/store.js';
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

    const ledgerBeforeFallback = db.get(STATE_KEY);
    const fallback = await runFallback();
    await done();
    assert.equal(fallback.code, 200);
    assert.equal(fallback.body.trusted, false);
    assert.equal(fallback.body.skipped, true);
    assert.equal(fallback.body.lightFallback, true);
    const afterFallback = decodeStoredJson(db.get(schedulerKey));
    assert.equal(afterFallback.cadence.lastAt, trustedCadence.lastAt, 'fallback does not restore the older ledger cadence');
    assert.equal(afterFallback.cadence.streak, 6);
    assert.equal(afterFallback.cadence.ready, true);
    assert.equal(db.get(STATE_KEY), ledgerBeforeFallback, 'a light fallback does not rewrite the full ledger');
    const merged = await loadState(() => { throw Error('missing'); });
    assert.equal(merged.cadence.lastAt, trustedCadence.lastAt, 'readers still see the live cadence');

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
  const kraken = { pairs: { XXBTZEUR: { wsname: 'XBT/EUR', altname: 'XBTEUR', status: 'online' } },
    tickers: { XXBTZEUR: { b: ['98'], a: ['98.1'] } } };
  await withCronFixture({ db, ticker: [{ market: 'BTC-EUR', bid: '98', ask: '98.1', timestamp: now }], kraken }, async ({ run, done }) => {
    const result = await run();
    await done();
    assert.equal(result.code, 200);
    assert.equal(result.body.skipped, false, 'the full scan runs instead of a plain heartbeat');
    assert.equal(result.body.minuteCheck.trigger, 'stop');
    assert.equal(result.body.minuteCheck.confirmedBy, 'kraken');
    assert.ok(result.body.minuteCheck.status === 'triggered' || result.body.minuteCheck.status === 'trigger');
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.position, null, 'the full scan closes the paper position');
    assert.ok(saved.events.some((event) => event.type === 'closed' && event.reason === 'stop'));
  });
});

test('a dashboard REGIE trade updates the compact minute watch immediately', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const snapshot = { version: 1, cadence: { streak: 6, checks: 6, delayed: 0, maxGapMs: 60000, ready: true, lastAt: now - 60000 },
    awaitingScheduler: false, lastCheckAt: now - 60000, lastCheckOk: true, active: true,
    watch: { paper: null, pending: null, liveOpen: false, regie: [{ symbol: 'BTC', stop: 99, target: 105, openedAt: now - 120000 }] },
    stopOk: true, updatedAt: now - 60000 };
  const db = new Map([[schedulerKey, encodeStoredJson(snapshot)]]);
  await withCronFixture({ db }, async () => {
    const changed = await updateSchedulerRegieWatch([{ symbol: 'ADA', stop: 0.45, target: 0.55, openedAt: now - 1000 }], now);
    assert.equal(changed, true);
    const saved = decodeStoredJson(db.get(schedulerKey));
    assert.deepEqual(saved.watch.regie, [{ symbol: 'ADA', stop: 0.45, target: 0.55, openedAt: now - 1000 }]);
    assert.equal(saved.cadence.streak, 6, 'the heartbeat and cadence stay intact');
    const again = await updateSchedulerRegieWatch([{ symbol: 'ADA', stop: 0.45, target: 0.55, openedAt: now - 1000 }], now + 1000);
    assert.equal(again, false, 'an unchanged watch does not rewrite the snapshot');
  });
});

test('a full scan reads the actual REGIE portfolio even when the background round is not due', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const oldWatch = [{ symbol: 'BTC', stop: 99, target: 105, openedAt: now - 3600000 }];
  const ledger = { ...initialLedger(), startedAt: now - 7200000, regieBackgroundAt: now - 1000, regieWatch: oldWatch,
    cadence: { streak: 6, checks: 6, delayed: 0, maxGapMs: 60000, ready: true, lastAt: now - 60000 },
    lastCheck: { checkedAt: now - 6 * 60000, ok: true, entryReady: true } };
  const snapshot = { version: 1, cadence: ledger.cadence, awaitingScheduler: false,
    lastCheckAt: now - 6 * 60000, lastCheckOk: true, active: false,
    watch: { paper: null, pending: null, liveOpen: false, regie: oldWatch }, stopOk: true, updatedAt: now - 6 * 60000 };
  const position = { symbol: 'ADA', entry: 0.5, stop: 0.45, target: 0.55, allocation: 20, units: 40, openedAt: now - 60000 };
  const portfolio = { version: 1, initialCash: 50, cash: 30, realized: 0, wins: 0, losses: 0,
    positions: [position], position, trades: [], actions: [], pendingAlerts: [] };
  const db = new Map([
    [STATE_KEY, encodeStoredJson(ledger)], [schedulerKey, encodeStoredJson(snapshot)],
    ['crypto-kansen-ai:sources:v1:regie-portfolio', encodeStoredJson(portfolio)]
  ]);
  await withCronFixture({ db, clearEnv: ['NTFY_TOPIC', 'ALERT_WEBHOOK_URL', 'RESEND_API_KEY'],
    ticker: [{ market: 'ADA-EUR', bid: '0.50', ask: '0.505', timestamp: now }] }, async ({ run, done }) => {
    const result = await run();
    await done();
    assert.equal(result.code, 200);
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.regieWatch[0].symbol, 'ADA');
    const savedSnapshot = decodeStoredJson(db.get(schedulerKey));
    assert.equal(savedSnapshot.watch.regie[0].symbol, 'ADA', 'the minute watch follows the dashboard trade on the next scan');
  });
});

test('a second scheduler id is refused without writing a heartbeat', async () => {
  const now = Date.now();
  const db = new Map([[STATE_KEY, encodeStoredJson({ ...initialLedger(), startedAt: now - 3600000 })]]);
  await withCronFixture({ db }, async ({ runWith }) => {
    const result = await runWith({ 'x-paper-scheduler-id': 'cron-job.org' });
    assert.equal(result.code, 200);
    assert.equal(result.body.status, 'scheduler_conflict');
    assert.equal(result.body.error, 'scheduler_conflict');
    assert.equal(result.body.skipped, true);
    assert.equal(db.has(STATE_KEY + ':scheduler'), false, 'the second scheduler may not update the heartbeat');
  });
});

test('a REGIE stop hit from the minute watch forces the background exit', async () => {
  const now = Date.now();
  const schedulerKey = STATE_KEY + ':scheduler';
  const stop = 0.45;
  const regiePosition = { symbol: 'ADA', entry: 0.5, stop, target: 0.55, allocation: 20, units: 40, openedAt: now - 60000 };
  const watched = [{ symbol: 'ADA', stop, target: 0.55, openedAt: regiePosition.openedAt }];
  const ledger = { ...initialLedger(), startedAt: now - 3600000, cash: 30,
    regieBackgroundAt: now - 1000, regieWatch: watched,
    cadence: { streak: 6, checks: 6, delayed: 0, maxGapMs: 60000, ready: true, lastAt: now - 60000 },
    lastCheck: { checkedAt: now - 60000, ok: true, entryReady: true } };
  const snapshot = { version: 1, cadence: ledger.cadence, awaitingScheduler: false,
    lastCheckAt: now - 60000, lastCheckOk: true, active: true,
    watch: { paper: null, pending: null, liveOpen: false, regie: watched }, stopOk: true, updatedAt: now - 60000 };
  const portfolio = { version: 1, initialCash: 50, cash: 30, realized: 0, wins: 0, losses: 0,
    positions: [regiePosition], position: regiePosition, trades: [], actions: [], pendingAlerts: [] };
  const notifications = { version: 1, initialized: true, updatedAt: now - 60000, items: [], last: {},
    recent: {}, seenOpenedAt: null, seenClosedAt: null, seenRegieAt: now - 60000, lastDigestDay: null };
  const db = new Map([
    [STATE_KEY, encodeStoredJson(ledger)], [schedulerKey, encodeStoredJson(snapshot)],
    ['crypto-kansen-ai:sources:v1:regie-portfolio', encodeStoredJson(portfolio)],
    ['crypto-kansen-ai:sources:v1:agent-notifications', encodeStoredJson(notifications)]
  ]);
  const kraken = { pairs: { ADAEUR: { wsname: 'ADA/EUR', altname: 'ADAEUR', status: 'online' } },
    tickers: { ADAEUR: { b: ['0.44'], a: ['0.445'] } } };
  await withCronFixture({ db, clearEnv: ['NTFY_TOPIC', 'ALERT_WEBHOOK_URL', 'RESEND_API_KEY'],
    ticker: [{ market: 'ADA-EUR', bid: '0.44', ask: '0.445', timestamp: now }], kraken }, async ({ run, done }) => {
    const result = await run();
    await done();
    assert.equal(result.code, 200);
    assert.equal(result.body.skipped, false);
    assert.equal(result.body.minuteCheck.trigger, 'regie_stop');
    assert.equal(result.body.minuteCheck.confirmedBy, 'kraken');
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.regieBackground.ok, true);
    assert.equal(saved.regieBackground.closed, 1);
    assert.deepEqual(saved.regieWatch, []);
    const savedRegie = decodeStoredJson(db.get('crypto-kansen-ai:sources:v1:regie-portfolio'));
    assert.equal(savedRegie.positions.length, 0);
    assert.equal(savedRegie.trades[0].reason, 'stop');
    assert.equal(savedRegie.pendingAlerts.length, 0);
    const archive = decodeStoredJson(db.get('crypto-kansen-ai:sources:v1:agent-notifications'));
    assert.ok(archive.items.some((item) => item.kind === 'regie_sell' && item.symbol === 'ADA'));
  });
});
