import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetMock } from './budget-mock.js';
import { redisTestCommand } from './redis-test-client.js';
import { STATE_KEY, withCronFixture } from './cron-harness.js';
import reviewHandler from '../api/review.js';
import { initialLedger } from '../lib/paper.js';
import {
  loadState, loadStateCore, readPaperColdState, beginPaperCycle, commitPaperCycle,
  schedulerSnapshotFor, mergeSchedulerSnapshot, encodeStoredJson, decodeStoredJson,
  COLD_KEY, COLD_PART_KEYS
} from '../lib/store.js';
import { liteCadence, schedulerDay } from '../lib/cadence.js';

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
    if (oldUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
  }
}

test('compact status reads only the active ledger and scheduler, never the cold layer', async () => {
  const db = new Map([
    [STATE_KEY, JSON.stringify({ ...initialLedger(), cash: 50, coinDossiers: undefined })],
    [STATE_KEY + ':scheduler', JSON.stringify({ version: 1, cadence: { lastAt: 5, streak: 6, ready: true }, awaitingScheduler: false, updatedAt: 5 })],
    [COLD_KEY, encodeStoredJson({ coinDossiers: { version: 1, items: {} }, research: { episodes: [] } })]
  ]);
  const calls = [];
  const original = { fetch: globalThis.fetch, url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
  globalThis.fetch = async (url, options) => {
    const parts = JSON.parse(options.body);
    calls.push(parts);
    const budget = budgetMock(parts, db);
    if (budget) return { ok: true, json: async () => budget };
    throw Error(`unexpected:${parts[0]}`);
  };
  try {
    const core = await loadStateCore(() => { throw Error('missing'); }, { component: 'review' });
    assert.equal(core.cash, 50);
    assert.equal(core.coinDossiers, undefined, 'compact poll leaves cold analyses out');
    assert.equal(core.cadence.lastAt, 5);
    const keysInLastRequest = calls.at(-1)[2] - 1;
    assert.equal(keysInLastRequest, 2, 'only STATE_KEY and SCHEDULER_KEY are read');
    const full = await loadState(() => { throw Error('missing'); });
    assert.ok(full.coinDossiers, 'the full load still merges the cold layer');
  } finally {
    globalThis.fetch = original.fetch;
    if (original.url === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = original.url;
    if (original.token === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = original.token;
  }
});

test('a hot lite cadence merges back into the bounded full history in the ledger', () => {
  const at = Date.parse('2026-12-27T12:00:00Z');
  const days = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [
    `2026-12-${String(14 + i).padStart(2, '0')}`,
    { calls: 100 + i, missed: 0, longestGapMs: 0, delayed: 0, dataFailures: 0, firstAt: at - 60000, lastAt: at - 60000 + i }
  ]));
  const gaps = Array.from({ length: 50 }, (_, i) => ({ at: at - 50 * 3600000 + i * 1000, gapMs: 80000 }));
  const base = { cadence: { lastAt: at - 60000, streak: 5, checks: 100, delayed: 0, maxGapMs: 90000, daily: days, recentLongGaps: gaps, ready: false } };
  const hot = { cadence: liteCadence({ ...base.cadence, lastAt: at, streak: 6, ready: true,
    daily: { '2026-12-27': { calls: 777, missed: 0, longestGapMs: 61000, delayed: 0, dataFailures: 0, firstAt: at - 777 * 60000, lastAt: at } },
    recentLongGaps: [...gaps.slice(-4), { at, gapMs: 82000 }] }), awaitingScheduler: false };
  const merged = mergeSchedulerSnapshot({ ...base }, hot);
  assert.equal(Object.keys(merged.cadence.daily).length, 14, '14-day history stays in the ledger view');
  assert.equal(merged.cadence.daily['2026-12-27'].calls, 777, 'today comes from the hot snapshot');
  assert.equal(merged.cadence.recentLongGaps.length, 50, 'long-gap history stays bounded at 50');
  assert.equal(merged.cadence.recentLongGaps.at(-1).gapMs, 82000);
  assert.equal(merged.cadence.ready, true);
  assert.ok(Object.keys(hot.cadence.daily).length === 1 && hot.cadence.recentLongGaps.length === 5);
});

// Seed a core ledger and a legacy cold value, then migrate them through one
// paper cycle, with an optional change to the merged state before commit.
async function migrateLegacyCold(now, core, legacyCold, mutate = (state) => state) {
  await redisTestCommand(['SET', STATE_KEY, encodeStoredJson(core)]);
  await redisTestCommand(['SET', COLD_KEY, encodeStoredJson(legacyCold)]);
  const cycle = await beginPaperCycle(now);
  assert.ok(cycle);
  const readCold = await readPaperColdState({ component: 'analysis', now });
  const state = mutate({ ...cycle.state, ...readCold.cold });
  Object.assign(cycle, {
    coldRawParts: readCold.rawParts,
    coldLegacyExists: readCold.legacyExists,
    coldLoaded: true,
    coldDirty: true
  });
  await commitPaperCycle(state, cycle, { schedulerSnapshot: schedulerSnapshotFor(state, now) });
  return { cycle, readCold, state };
}

test('real Redis: cold analyses split into domains, migrate the legacy key, and rewrite only changed domains', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  await withRedis(async ({ calls }) => {
    const now = Date.parse('2026-12-27T12:00:00Z');
    const core = { ...initialLedger(), cash: 50 };
    const legacyCold = {
      coinDossiers: { version: 1, updatedAt: 1, items: { BTC: { symbol: 'BTC', verdict: 'wacht' } } },
      research: { episodes: [{ symbol: 'BTC' }] },
      diagnostics: { checks: 5 }
    };
    await redisTestCommand(['SET', STATE_KEY + ':scheduler', JSON.stringify({ version: 1, cadence: { lastAt: 1, streak: 1, ready: false }, awaitingScheduler: true, lastCheckAt: 1, updatedAt: 1 })]);

    const { readCold } = await migrateLegacyCold(now, core, legacyCold, (state) => ({
      ...state, research: { episodes: [{ symbol: 'BTC' }, { symbol: 'SOL' }] }
    }));
    assert.deepEqual(readCold.cold, legacyCold);
    assert.equal(readCold.legacyExists, true);
    assert.equal(await redisTestCommand(['GET', COLD_KEY]), null, 'legacy cold key is removed after migration');
    for (const key of Object.values(COLD_PART_KEYS)) assert.ok(await redisTestCommand(['GET', key]), `${key} exists`);
    assert.equal(decodeStoredJson(await redisTestCommand(['GET', COLD_PART_KEYS.archive])).diagnostics.checks, 5);
    assert.equal(decodeStoredJson(await redisTestCommand(['GET', COLD_PART_KEYS.dossiers])).coinDossiers.items.BTC.symbol, 'BTC');

    const secondCycle = await beginPaperCycle(now + 60000);
    assert.ok(secondCycle);
    const secondRead = await readPaperColdState({ component: 'analysis', now: now + 60000 });
    assert.equal(secondRead.legacyExists, false);
    Object.assign(secondCycle, {
      coldRawParts: secondRead.rawParts, coldLegacyExists: false, coldLoaded: true, coldDirty: true
    });
    const secondState = { ...secondCycle.state, ...secondRead.cold,
      research: { episodes: [{ symbol: 'BTC' }, { symbol: 'SOL' }, { symbol: 'SUI' }] } };
    const before = calls.length;
    await commitPaperCycle(secondState, secondCycle, { schedulerSnapshot: schedulerSnapshotFor(secondState, now + 60000) });
    const coldSets = calls.slice(before).filter((parts) => parts[0] === 'SET' && String(parts[1]).includes(':cold:'));
    assert.deepEqual(coldSets.map((parts) => parts[1]), [COLD_PART_KEYS.research], 'only the changed domain is uploaded');

    const thirdCycle = await beginPaperCycle(now + 120000);
    assert.ok(thirdCycle);
    const thirdRead = await readPaperColdState({ component: 'analysis', now: now + 120000 });
    Object.assign(thirdCycle, {
      coldRawParts: thirdRead.rawParts, coldLoaded: true, coldDirty: true
    });
    const thirdState = { ...thirdCycle.state, ...thirdRead.cold };
    const beforeThird = calls.length;
    await commitPaperCycle(thirdState, thirdCycle, { schedulerSnapshot: schedulerSnapshotFor(thirdState, now + 120000) });
    const unchangedColdSets = calls.slice(beforeThird).filter((parts) => parts[0] === 'SET' && String(parts[1]).includes(':cold:'));
    assert.equal(unchangedColdSets.length, 0, 'an unchanged cold layer writes no domain');
  });
});

test('real Redis: after cold migration loadState and /api/review still expose every cold field', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test';
  try {
    await withRedis(async () => {
      const now = Date.parse('2026-12-27T12:00:00Z');
      const core = { ...initialLedger(), cash: 50 };
      const legacyCold = {
        eventsArchive: [{ type: 'old-archive', at: 1 }],
        previousTrials: [{ startedAt: 1, endsAt: 2, cash: 40, realized: 1.5, wins: 1, losses: 0 }],
        timingAudit: { since: 1, checks: 4, missed: 0, samples: [{ at: 2, mode: 'market' }] },
        publicationAudit: [{ symbol: 'BTC', openedAt: 2 }],
        diagnostics: { since: 1, checks: 9, incomplete: 0, delayed: 0, maxGapMs: 0, reasons: {} },
        volatilityBrake: { active: false },
        research: { version: 1, since: 111, episodes: [], watches: [], quoteChecks: 3, missingQuotes: 0 },
        focusResearch: { version: 1, since: 222, symbols: ['SOL', 'SUI'], days: {}, signals: [] },
        coinTime: { BTC: 123 },
        paperValidation: { status: 'ok' },
        decisionEvidence: { rows: [] },
        blockerOutcomes: { rows: [] },
        entryBlockerStats: { counts: {} },
        coinDossiers: { version: 1, updatedAt: 1, items: { BTC: { symbol: 'BTC', verdict: 'wacht' } } },
        shadowPortfolios: { items: {} },
        limitOrderTrial: { version: 1 },
        multiPositionTrial: { version: 1 },
        scaleOutTrial: { version: 1 },
        orderDrills: { runs: [] },
        promotionPlan: { stage: 'paper' },
        executionPolicyTrial: { version: 1 },
        liveDryRun: { enabled: false }
      };
      await migrateLegacyCold(now, core, legacyCold);
      assert.equal(await redisTestCommand(['GET', COLD_KEY]), null, 'legacy key is gone after migration');

      const loaded = await loadState(() => { throw Error('persistent_state_missing'); }, { component: 'review' });
      assert.equal(loaded.cash, 50);
      for (const [key, value] of Object.entries(legacyCold)) {
        assert.deepEqual(loaded[key], value, `loadState keeps ${key} after migration`);
      }

      let code;
      let body;
      const response = {
        setHeader() {},
        status(n) { code = n; return this; },
        json(data) { body = data; return this; },
        end() {}
      };
      await reviewHandler({ method: 'GET', headers: { authorization: 'Bearer test' } }, response);
      assert.equal(code, 200);
      assert.deepEqual(body.diagnostics, legacyCold.diagnostics);
      assert.equal(body.historicalReasonsAvailable, true);
      assert.equal(body.timingAudit.checks, 4);
      assert.equal(body.timingAudit.retainedSamples, 1);
      assert.deepEqual(body.previousTrials, legacyCold.previousTrials);
      assert.equal(body.research.since, 111);
      assert.equal(body.research.quoteChecks, 3);
      assert.equal(body.focusResearch.since, 222);
    });
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  }
});

test('real Redis: a cold domain value wins over the legacy key when both exist', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  await withRedis(async () => {
    const core = { ...initialLedger(), cash: 50 };
    const legacyCold = {
      research: { episodes: [{ symbol: 'LEGACY' }] },
      coinDossiers: { version: 1, updatedAt: 1, items: { BTC: { symbol: 'BTC', verdict: 'wacht' } } }
    };
    const domainDossiers = {
      coinDossiers: { version: 1, updatedAt: 2, items: { BTC: { symbol: 'BTC', verdict: 'koop' } } }
    };
    await redisTestCommand(['SET', STATE_KEY, encodeStoredJson(core)]);
    await redisTestCommand(['SET', COLD_KEY, encodeStoredJson(legacyCold)]);
    await redisTestCommand(['SET', COLD_PART_KEYS.dossiers, encodeStoredJson(domainDossiers)]);

    const { cold, legacyExists } = await readPaperColdState({ component: 'analysis' });
    assert.equal(legacyExists, true, 'the legacy key is still present during an interrupted migration');
    assert.deepEqual(cold.coinDossiers, domainDossiers.coinDossiers, 'readPaperColdState lets the domain value win');
    assert.deepEqual(cold.research, legacyCold.research, 'a field without a domain key still comes from the legacy key');

    const loaded = await loadState(() => { throw Error('persistent_state_missing'); }, { component: 'review' });
    assert.equal(loaded.cash, 50);
    assert.deepEqual(loaded.coinDossiers, domainDossiers.coinDossiers, 'loadState lets the domain value win');
    assert.deepEqual(loaded.research, legacyCold.research, 'loadState still reads legacy-only fields');
  });
});

test('an unchanged analysis round is skipped and writes no cold domain', { skip: !process.env.REDIS_TEST_PORT }, async () => {
  const base = Date.now();
  const db = new Map([[STATE_KEY, JSON.stringify({ ...initialLedger(), startedAt: base - 3600000, analysisAt: base + 1 })]]);
  await withCronFixture({ db }, async ({ run, done }) => {
    const realNow = Date.now;
    const schedulerKey = STATE_KEY + ':scheduler';
    const setSchedulerRecent = (at) => {
      const scheduler = decodeStoredJson(db.get(schedulerKey));
      if (!scheduler) return;
      scheduler.cadence = { ...scheduler.cadence, lastAt: at - 60000, streak: 10, ready: true };
      scheduler.awaitingScheduler = false;
      db.set(schedulerKey, JSON.stringify(scheduler));
    };
    try {
      // Warm-up scan: creates the source context but is not yet allowed to run analyses.
      const warm = await run();
      assert.equal(warm.code, 200);
      await done();

      Date.now = () => base + 16 * 60000;
      setSchedulerRecent(base + 16 * 60000);
      const second = await run();
      assert.equal(second.code, 200);
      await done();
      const analyzed = decodeStoredJson(db.get(STATE_KEY));
      assert.ok(analyzed.analysisRanAt, 'first due round stores the analysis time');
      assert.ok(analyzed.analysisDigest, 'first due round stores the input fingerprint');
      const coldBefore = [...db.entries()].filter(([key]) => key.includes(':cold:')).map(([key, value]) => [key, value]);
      assert.ok(coldBefore.length > 0, 'the analyzed round wrote cold domains');

      Date.now = () => base + 32 * 60000;
      setSchedulerRecent(base + 32 * 60000);
      const third = await run();
      assert.equal(third.code, 200);
      await done();
      const skipped = decodeStoredJson(db.get(STATE_KEY));
      assert.equal(skipped.analysisRanAt, analyzed.analysisRanAt, 'unchanged round keeps the last real analysis time');
      assert.ok(skipped.analysisSkippedAt > analyzed.analysisRanAt, 'skipped round is recorded');
      const coldAfter = [...db.entries()].filter(([key]) => key.includes(':cold:')).map(([key, value]) => [key, value]);
      assert.deepEqual(coldAfter, coldBefore, 'skipping the analysis writes no cold domain');
    } finally {
      Date.now = realNow;
    }
  });
});
