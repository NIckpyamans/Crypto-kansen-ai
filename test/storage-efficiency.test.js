import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetRequest, STORAGE_LIMITS, COMPONENT_LIMITS, MAX_31_DAY_BYTES, ROLLING_BUDGET_KEY, budgetKey } from '../lib/storage-budget.js';
import { beginSchedulerMinute, releasePaperLock, loadState, encodeStoredJson, decodeStoredJson } from '../lib/store.js';
import { heartbeat, schedulerDay } from '../lib/cadence.js';
import { redisTestCommand } from './redis-test-client.js';

const STATE_KEY = 'crypto-kansen-ai:paper-state:v2';
const SCHEDULER_KEY = STATE_KEY + ':scheduler';
const LOCK_KEY = STATE_KEY + ':lock';
process.env.REDIS_TEST_DB = process.env.REDIS_TEST_DB || '14';

async function withRedis(fn) {
  const original = globalThis.fetch;
  const oldUrl = process.env.UPSTASH_REDIS_REST_URL;
  const oldToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const parts = JSON.parse(options.body);
    calls.push(parts);
    return { ok: true, json: async () => ({ result: await redisTestCommand(parts) }) };
  };
  try {
    await redisTestCommand(['FLUSHDB']);
    return await fn({ calls });
  } finally {
    globalThis.fetch = original;
    if (oldUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
  }
}

test('real Redis: combined minute heartbeat matches the JS heartbeat and avoids the full ledger', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  await withRedis(async ({ calls }) => {
    const seededState = { mode: 'paper', initialCash: 50, cash: 50, position: null, pending: null,
      events: [{ type: 'old', note: 'history'.repeat(250) }], cadence: { lastAt: 9000, streak: 1, ready: false } };
    const seededSnapshot = { version: 1, cadence: null, awaitingScheduler: false,
      lastCheckAt: Date.parse('2030-01-01T00:00:00Z'), lastCheckOk: true, active: false,
      watch: { paper: null, pending: null, liveOpen: false, regie: [], confirmations: { stale: { at: 1 } } },
      minuteCheck: null, stopOk: true, updatedAt: 1 };
    await redisTestCommand(['SET', STATE_KEY, encodeStoredJson(seededState)]);
    await redisTestCommand(['SET', SCHEDULER_KEY, JSON.stringify(seededSnapshot)]);
    const stateRaw = await redisTestCommand(['GET', STATE_KEY]);
    const start = Date.parse('2026-12-26T10:00:00Z');
    const off = (seconds) => start + seconds * 1000;
    const times = [off(0), off(60), off(120), off(180), off(240), off(300),
      off(400), off(520), off(530)];
    let previous = { cadence: null, awaitingScheduler: false };
    let lastSnapshot = null;
    for (let i = 0; i < times.length; i++) {
      const now = times[i];
      const beat = heartbeat(previous, now, true);
      const check = { at: now, symbols: [], checked: 0, status: 'idle', trigger: null, symbol: null,
        bid: null, ask: null, quoteAgeMs: null, reason: null };
      const tick = await beginSchedulerMinute(now, { day: schedulerDay(now), idleMinuteCheck: check });
      assert.ok(tick, `heartbeat ${i} runs`);
      assert.equal(tick.done, true, `heartbeat ${i} uses the combined idle path`);
      assert.deepEqual(tick.snapshot.cadence, beat.cadence, `heartbeat ${i} cadence matches JS`);
      assert.equal(Boolean(tick.snapshot.awaitingScheduler), Boolean(beat.awaitingScheduler), `heartbeat ${i} awaitingScheduler matches`);
      assert.deepEqual(tick.snapshot.minuteCheck, check);
      assert.equal(tick.snapshot.updatedAt, now);
      assert.equal(tick.snapshot.lastCheckAt, seededSnapshot.lastCheckAt, 'idle heartbeat does not reset the scan time');
      assert.equal(tick.snapshot.stopOk, true);
      assert.equal(tick.snapshot.watch.confirmations, undefined, 'idle heartbeat drops stale confirmations');
      const stored = JSON.parse(await redisTestCommand(['GET', SCHEDULER_KEY]));
      assert.deepEqual(stored, tick.snapshot, 'combined heartbeat persists its snapshot');
      assert.equal(await redisTestCommand(['GET', LOCK_KEY]), null, 'idle heartbeat takes no scan lock');
      assert.equal(await redisTestCommand(['GET', STATE_KEY]), stateRaw, 'idle heartbeat never rewrites the ledger');
      previous = { cadence: tick.snapshot.cadence, awaitingScheduler: tick.snapshot.awaitingScheduler };
      lastSnapshot = tick.snapshot;
    }
    assert.equal(lastSnapshot.cadence.ready, false, 'a gap over 90 seconds re-arms the scheduler gate');
    assert.equal(lastSnapshot.cadence.streak, 1);
    assert.equal(lastSnapshot.awaitingScheduler, true);
    assert.equal(lastSnapshot.cadence.alert?.reason, 'scheduler_delivery_gaps');
    assert.deepEqual(lastSnapshot.cadence.recentLongGaps.map((row) => row.gapMs), [100000, 120000]);
    const meterAfterIdle = JSON.parse(await redisTestCommand(['GET', budgetKey(times[0])]));
    assert.equal(meterAfterIdle.paper.commands, times.length * 7);
    assert.equal(meterAfterIdle.paper.components.heartbeat.commands, times.length * 7);
    assert.equal(meterAfterIdle.paper.components.heartbeat.calls, times.length);
    assert.ok(meterAfterIdle.paper.components.heartbeat.bytes > 0);
    assert.ok(calls.some((parts) => parts[0] === 'EVALSHA'), 'the large heartbeat script is called by SHA');
    const loaded = await loadState(() => { throw Error('missing'); });
    assert.deepEqual(loaded.cadence, lastSnapshot.cadence, 'readers merge the live cadence');
    assert.equal(loaded.awaitingScheduler, true);
    assert.equal(loaded.cash, 50);

    // An active position must take the existing lock so the price check can run.
    const active = { ...lastSnapshot,
      watch: { paper: { symbol: 'BTC', stop: 1, target: 2, openedAt: 1 }, pending: null, liveOpen: false, regie: [] } };
    await redisTestCommand(['SET', SCHEDULER_KEY, JSON.stringify(active)]);
    const locked = await beginSchedulerMinute(off(540), { day: schedulerDay(off(540)) });
    assert.ok(locked?.token && !locked.done, 'active watch uses the lock path');
    assert.deepEqual(locked.snapshot, active);
    assert.equal(await redisTestCommand(['GET', LOCK_KEY]), locked.token);
    assert.equal(await beginSchedulerMinute(off(540), { day: schedulerDay(off(540)) }), null, 'a held lock refuses a parallel heartbeat');
    assert.deepEqual(JSON.parse(await redisTestCommand(['GET', SCHEDULER_KEY])), active, 'lock path leaves the snapshot for the scan');
    await releasePaperLock(locked.token);
    assert.equal(await redisTestCommand(['GET', LOCK_KEY]), null);

    // An overdue scan also uses the lock path instead of the fast heartbeat.
    const overdue = { ...active, watch: { paper: null, pending: null, liveOpen: false, regie: [] },
      lastCheckAt: off(540) - 600000 };
    await redisTestCommand(['SET', SCHEDULER_KEY, JSON.stringify(overdue)]);
    const scanTick = await beginSchedulerMinute(off(540), { day: schedulerDay(off(540)) });
    assert.ok(scanTick?.token && !scanTick.done, 'overdue scan uses the lock path');
    assert.deepEqual(scanTick.snapshot, overdue);
    await releasePaperLock(scanTick.token);

    // Daily retention and the long-gap list must prune exactly like the JS heartbeat.
    const retentionCadence = {
      lastAt: off(0) - 80000, streak: 2, checks: 10, delayed: 1, maxGapMs: 120000, ready: false,
      daily: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [
        `2026-12-${String(11 + i).padStart(2, '0')}`,
        { calls: 1, expected: 1, missed: 0, longestGapMs: 0, delayed: 0, dataFailures: 0, firstAt: 1, lastAt: 2 }
      ])),
      recentLongGaps: Array.from({ length: 50 }, (_, i) => ({ at: i, gapMs: 80000 }))
    };
    const retentionSnapshot = { ...seededSnapshot, cadence: retentionCadence };
    await redisTestCommand(['SET', SCHEDULER_KEY, JSON.stringify(retentionSnapshot)]);
    const retentionBeat = heartbeat({ cadence: retentionCadence, awaitingScheduler: false }, off(0), true);
    const retained = await beginSchedulerMinute(off(0), { day: schedulerDay(off(0)) });
    assert.equal(retained.done, true, 'seeded cadence uses the combined path');
    assert.deepEqual(retained.snapshot.cadence, retentionBeat.cadence, 'daily retention and recent long gaps match JS');
    assert.equal(Object.keys(retained.snapshot.cadence.daily).length, 14);
    assert.equal(retained.snapshot.cadence.daily['2026-12-11'], undefined);
    assert.equal(retained.snapshot.cadence.recentLongGaps.length, 50);
    assert.equal(retained.snapshot.cadence.recentLongGaps[0].at, 1);
    assert.equal(retained.snapshot.cadence.recentLongGaps.at(-1).at, off(0));

    // A legacy gzip snapshot is not read by Lua as JSON, so it safely takes the
    // existing lock path and decodes in Node; the next commit writes plain JSON.
    await redisTestCommand(['SET', SCHEDULER_KEY, encodeStoredJson({ ...seededSnapshot, cadence: lastSnapshot.cadence })]);
    const legacy = await beginSchedulerMinute(off(600), { day: schedulerDay(off(600)) });
    assert.ok(legacy?.token && !legacy.done, 'legacy compressed snapshot takes the safe lock path');
    assert.deepEqual(legacy.snapshot.cadence, lastSnapshot.cadence);
    assert.equal(await redisTestCommand(['GET', LOCK_KEY]), legacy.token);
    await releasePaperLock(legacy.token);
  });
});

test('real Redis: rolling 31-day budget prunes old days and refuses when the limit is reached', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  await withRedis(async () => {
    const now = Date.parse('2026-11-16T12:00:00Z');
    const oldDay = '2026-10-16';
    const previousDay = '2026-11-15';
    await redisTestCommand(['SET', ROLLING_BUDGET_KEY, JSON.stringify({
      days: {
        [oldDay]: { bytes: 9_000_000_000, commands: 10, components: {} },
        [previousDay]: { bytes: 100, commands: 1, components: {} }
      },
      totalBytes: 9_000_000_000, updatedAt: 1
    })]);
    const first = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'dashboard', component: 'review', commands: 3, extraBytes: 5000, now
    })));
    assert.equal(first.denied, undefined, JSON.stringify(first));
    const charge = first.budget.chargedBytes;
    assert.ok(charge > 5000);
    assert.equal(first.budget.rollingBytes, 100 + charge);
    assert.equal(first.budget.rollingLimitBytes, MAX_31_DAY_BYTES);
    const rolling = JSON.parse(await redisTestCommand(['GET', ROLLING_BUDGET_KEY]));
    assert.equal(rolling.days[oldDay], undefined, 'a day outside the 31-day window is pruned');
    assert.equal(rolling.days[previousDay].bytes, 100);
    assert.equal(rolling.days['2026-11-16'].bytes, charge);
    assert.equal(rolling.days['2026-11-16'].components['dashboard:review'].bytes, charge);
    assert.equal(rolling.totalBytes, 100 + charge);
    const meter = JSON.parse(await redisTestCommand(['GET', budgetKey(now)]));
    assert.equal(meter.dashboard.bytes, charge);
    assert.equal(meter.dashboard.components.review.bytes, charge);
    assert.equal(meter.dashboard.components.review.calls, 1);

    const nearNow = Date.parse('2026-11-17T12:00:00Z');
    await redisTestCommand(['SET', ROLLING_BUDGET_KEY, JSON.stringify({
      days: {
        '2026-11-16': { bytes: MAX_31_DAY_BYTES - 30, commands: 0, components: {} },
        '2026-10-01': { bytes: 1, commands: 0, components: {} }
      },
      totalBytes: MAX_31_DAY_BYTES - 30, updatedAt: 1
    })]);
    const denied = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'dashboard', component: 'review', commands: 3, extraBytes: 5000, now: nearNow
    })));
    assert.equal(denied.denied, true);
    assert.equal(denied.reason, 'rolling_budget_exhausted');
    assert.ok(denied.rollingBytes > MAX_31_DAY_BYTES);
    assert.equal(denied.rollingLimitBytes, MAX_31_DAY_BYTES);
    assert.equal(await redisTestCommand(['GET', budgetKey(nearNow)]), null, 'denied request writes no daily meter');
    const unchangedRolling = JSON.parse(await redisTestCommand(['GET', ROLLING_BUDGET_KEY]));
    assert.equal(unchangedRolling.totalBytes, MAX_31_DAY_BYTES - 30, 'denied request leaves the rolling meter unchanged');

    const nextNow = Date.parse('2026-11-18T12:00:00Z');
    await redisTestCommand(['SET', ROLLING_BUDGET_KEY, JSON.stringify({
      days: {
        '2026-10-18': { bytes: MAX_31_DAY_BYTES - 30, commands: 0, components: {} },
        '2026-11-17': { bytes: 0, commands: 0, components: {} }
      },
      totalBytes: MAX_31_DAY_BYTES - 30, updatedAt: 1
    })]);
    const next = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'dashboard', component: 'review', commands: 3, extraBytes: 5000, now: nextNow
    })));
    assert.equal(next.denied, undefined, 'on the next day the oldest day leaves the rolling window');
    const rollingNext = JSON.parse(await redisTestCommand(['GET', ROLLING_BUDGET_KEY]));
    assert.equal(rollingNext.days['2026-10-18'], undefined);
    assert.equal(rollingNext.totalBytes, next.budget.chargedBytes);
  });
});

test('real Redis: component caps block only their own component and meter measured costs', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  await withRedis(async () => {
    const now = Date.parse('2026-11-16T23:50:00Z');
    const dayKey = budgetKey(now);
    const analysisCap = COMPONENT_LIMITS.paper.analysis;
    await redisTestCommand(['SET', dayKey, JSON.stringify({
      paper: { bytes: 0, commands: 0, components: { analysis: { bytes: analysisCap - 100, commands: 0, calls: 3 } } }
    })]);
    const denied = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'paper', component: 'analysis', commands: 3, extraBytes: 5000, now
    })));
    assert.equal(denied.denied, true);
    assert.equal(denied.reason, 'component_budget_exhausted');
    assert.equal(denied.component, 'analysis');
    assert.equal(denied.componentBytes, analysisCap - 100);
    const afterDenial = JSON.parse(await redisTestCommand(['GET', dayKey]));
    assert.equal(afterDenial.paper.bytes, 0, 'denied request adds no paper bytes');
    assert.equal(afterDenial.paper.components.analysis.bytes, analysisCap - 100);

    const heartbeat = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'paper', component: 'heartbeat', commands: 7, extraBytes: 5000, now
    })));
    assert.equal(heartbeat.denied, undefined, 'another paper component still works');
    const charge = heartbeat.budget.chargedBytes;
    assert.equal(heartbeat.budget.component, 'heartbeat');
    assert.equal(heartbeat.budget.componentBytes, charge);
    assert.equal(heartbeat.budget.componentCommands, 7);
    assert.equal(heartbeat.budget.componentCalls, 1);
    assert.equal(heartbeat.budget.averageComponentBytes, charge);
    assert.equal(heartbeat.budget.rollingLimitBytes, MAX_31_DAY_BYTES);
    const paperMeter = JSON.parse(await redisTestCommand(['GET', dayKey]));
    assert.equal(paperMeter.paper.bytes, charge);
    assert.equal(paperMeter.paper.commands, 7);
    assert.equal(paperMeter.paper.components.heartbeat.bytes, charge);
    assert.equal(paperMeter.paper.components.heartbeat.commands, 7);
    assert.equal(paperMeter.paper.components.heartbeat.calls, 1);
    assert.equal(paperMeter.paper.components.analysis.bytes, analysisCap - 100, 'denied analysis stays untouched');
    const rolling = JSON.parse(await redisTestCommand(['GET', ROLLING_BUDGET_KEY]));
    assert.equal(rolling.days['2026-11-16'].components['paper:heartbeat'].bytes, charge);
    assert.equal(rolling.days['2026-11-16'].components['paper:heartbeat'].commands, 7);

    const contextCap = COMPONENT_LIMITS.sources.context;
    paperMeter.sources = { bytes: 0, commands: 0, components: { context: { bytes: contextCap - 100, commands: 0, calls: 1 } } };
    await redisTestCommand(['SET', dayKey, JSON.stringify(paperMeter)]);
    const sourceDenied = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'sources', component: 'context', commands: 4, extraBytes: 5000, now
    })));
    assert.equal(sourceDenied.denied, true);
    assert.equal(sourceDenied.reason, 'component_budget_exhausted');
    assert.equal(sourceDenied.lane, 'sources');
    assert.equal(sourceDenied.component, 'context');
    const desk = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'sources', component: 'desk', commands: 4, extraBytes: 5000, now
    })));
    assert.equal(desk.denied, undefined, 'another source component still works');
    const sourceMeter = JSON.parse(await redisTestCommand(['GET', dayKey]));
    assert.equal(sourceMeter.sources.components.context.bytes, contextCap - 100);
    assert.equal(sourceMeter.sources.components.desk.bytes, desk.budget.chargedBytes);
    assert.equal(sourceMeter.sources.bytes, desk.budget.chargedBytes);

    sourceMeter.paper = { bytes: STORAGE_LIMITS.paper.bytes - 50, commands: 0, components: {} };
    await redisTestCommand(['SET', dayKey, JSON.stringify(sourceMeter)]);
    const dailyDenied = JSON.parse(await redisTestCommand(budgetRequest('return true', [], [], {
      lane: 'paper', component: 'heartbeat', commands: 7, extraBytes: 5000, now
    })));
    assert.equal(dailyDenied.denied, true);
    assert.equal(dailyDenied.reason, 'daily_bytes', 'the lane daily ceiling stays the outer limit');
  });
});
