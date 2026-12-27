import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetRequest, COMMIT_HEADROOM, STORAGE_LIMITS, COMPONENT_LIMITS, MAX_31_DAY_BYTES } from '../lib/storage-budget.js';
import { encodeStoredJson } from '../lib/store.js';

// Production-size day simulation: 1.440 heartbeats, 288 scans, 96 analyses,
// 96 compact dashboard polls and an open desk for the whole day. Sizes are
// based on the measured production values after the storage split. Request
// sizes come from the real budgetRequest EVAL body, which is larger than the
// EVALSHA body used in production, so the result stays conservative.
const SIZES = {
  snapshot: 1600,
  coreAndScheduler: 55000,
  coldAllParts: 40000,
  coldChangedParts: 30000,
  compactContext: 8000,
  deskSources: 35000,
  fullContext: 140000
};
const AT = Date.parse('2026-12-27T09:00:00Z');

function requestBytes(operation, keys, args, options) {
  const parts = budgetRequest(operation, keys, args, { now: AT, ...options });
  return Number(parts.at(-8));
}

function simulatedDay() {
  const heartbeat = 1440 * (requestBytes("return true", ['scheduler', 'lock'], ['token', 1, AT, '2026-12-27', '{}', 30000, 90000], {
    lane: 'paper', commands: 7, component: 'heartbeat', extraBytes: COMMIT_HEADROOM,
    responseExpression: "redis.call('GET',KEYS[1])",
    payloadExpression: '(prior and 2*string.len(cjson.encode(prior)) or 0)'
  }) + 2 * SIZES.snapshot);
  const scan = 288 * (requestBytes("return true", ['state', 'lock', 'context', 'cold'], ['token'], {
    lane: 'paper', commands: 8, component: 'scan', extraBytes: COMMIT_HEADROOM, responseCopies: 1,
    payloadExpression: '(prior[1] and 2*string.len(cjson.encode(prior[1])) or 0) + (prior[2] and string.len(cjson.encode(prior[2])) or 0)'
  }) + 2 * SIZES.coreAndScheduler + SIZES.compactContext);
  const analysis = 96 * (requestBytes("return true", ['cold', 'cold:archive', 'cold:research', 'cold:dossiers', 'cold:trials'], ['a'], {
    lane: 'paper', commands: 4, component: 'analysis', responseCopies: 1
  }) + SIZES.coldAllParts
    + requestBytes("return true", [], [], { lane: 'paper', commands: 6, component: 'analysis', extraBytes: SIZES.coldChangedParts })
    + SIZES.coldChangedParts);
  const backup = 24 * (requestBytes("return true", ['state', 'scheduler', 'cold'], ['a'], {
    lane: 'paper', commands: 4, component: 'backup', responseCopies: 1
  }) + SIZES.coreAndScheduler + SIZES.coldAllParts + SIZES.snapshot + SIZES.fullContext);
  const dashboard = 96 * (requestBytes("return true", ['state', 'scheduler'], ['a'], {
    lane: 'dashboard', commands: 4, component: 'review', responseCopies: 1
  }) + SIZES.coreAndScheduler + SIZES.snapshot);
  const deskHot = requestBytes("return true", ['state', 'signals-inbox', 'agent-journal', 'agent-track-record', 'agent-notifications', 'agent-advice', 'advice-scoreboard', 'regie-portfolio', 'advice-disagreements', 'advice-context', 'order-journal', 'advice-passports', 'advice-stability', 'scheduler'], ['a'], {
    lane: 'sources', commands: 4, component: 'desk', responseCopies: 1
  });
  const desk = 96 * (deskHot + SIZES.coreAndScheduler + SIZES.deskSources + SIZES.snapshot)
    + 24 * (requestBytes("return true", ['cold', 'cold:archive', 'cold:research', 'cold:dossiers', 'cold:trials'], ['a'], {
      lane: 'sources', commands: 4, component: 'desk', responseCopies: 1
    }) + SIZES.coldAllParts);
  const context = 24 * (requestBytes("return true", [], [], { lane: 'sources', commands: 4, component: 'context', extraBytes: SIZES.fullContext + 30000 })
    + SIZES.fullContext + 30000);
  const scanSources = 288 * (requestBytes("return true", ['context-compact'], ['a'], {
    lane: 'sources', commands: 4, component: 'scan', responseCopies: 1
  }) + SIZES.compactContext);
  return {
    paper: { heartbeat, scan, analysis, backup, other: 200000 },
    sources: { context, desk, scan: scanSources, backup: 300000, other: 200000 },
    dashboard: { review: dashboard }
  };
}

test('a full production-size day fits every daily lane, component cap and the 31-day rolling limit', () => {
  const day = simulatedDay();
  const paperTotal = Object.values(day.paper).reduce((sum, value) => sum + value, 0);
  const sourcesTotal = Object.values(day.sources).reduce((sum, value) => sum + value, 0);
  const dashboardTotal = day.dashboard.review;
  assert.ok(paperTotal < STORAGE_LIMITS.paper.bytes, `paper ${paperTotal} fits ${STORAGE_LIMITS.paper.bytes}`);
  assert.ok(sourcesTotal < STORAGE_LIMITS.sources.bytes, `sources ${sourcesTotal} fits ${STORAGE_LIMITS.sources.bytes}`);
  assert.ok(dashboardTotal < STORAGE_LIMITS.dashboard.bytes, `dashboard ${dashboardTotal} fits ${STORAGE_LIMITS.dashboard.bytes}`);
  for (const [lane, components] of Object.entries(day)) {
    for (const [component, bytes] of Object.entries(components)) {
      const cap = COMPONENT_LIMITS[lane][component];
      assert.ok(bytes < cap, `${lane}:${component} ${Math.round(bytes / 1000)} kB stays below ${cap / 1000000} MB`);
    }
  }
  const rolling = paperTotal + sourcesTotal + dashboardTotal;
  assert.ok(rolling < MAX_31_DAY_BYTES, 'one day also fits the rolling 31-day ceiling');
  assert.ok(rolling * 31 < 10000000000, 'thirty-one simulated full days stay under the 10 GB monthly allowance');
});

test('the slim hot snapshot and split cold parts are much smaller than the old shapes', () => {
  const liteCadence = {
    lastAt: AT, streak: 122, checks: 5000, delayed: 3, maxGapMs: 120000, lastGapMs: 60014, ready: true,
    daily: { '2026-12-27': { calls: 540, missed: 0, longestGapMs: 76000, delayed: 0, dataFailures: 0, firstAt: AT - 540 * 60000, lastAt: AT, expected: 540, coveragePercent: 100 } },
    recentLongGaps: Array.from({ length: 5 }, (_, i) => ({ at: AT - i * 3600000, gapMs: 80000 }))
  };
  const snapshot = {
    version: 1, cadence: liteCadence, awaitingScheduler: false, lastCheckAt: AT, lastCheckOk: true, active: false,
    watch: { paper: null, pending: null, liveOpen: false, regie: [] },
    minuteCheck: { at: AT, symbols: [], checked: 0, status: 'idle', trigger: null, symbol: null, bid: null, ask: null, quoteAgeMs: null, reason: null },
    stopOk: true, updatedAt: AT
  };
  const snapshotBytes = Buffer.byteLength(JSON.stringify(snapshot));
  assert.ok(snapshotBytes < 2500, `hot snapshot is ${snapshotBytes} bytes`);
  const fullCadence = {
    ...liteCadence,
    daily: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`2026-12-${String(14 + i).padStart(2, '0')}`, liteCadence.daily['2026-12-27']])),
    recentLongGaps: Array.from({ length: 50 }, (_, i) => ({ at: AT - i * 60000, gapMs: 80000 }))
  };
  const oldSnapshot = { ...snapshot, cadence: fullCadence };
  assert.ok(snapshotBytes * 2 < Buffer.byteLength(JSON.stringify(oldSnapshot)), 'slim snapshot saves more than half');
  const coldPart = encodeStoredJson({ coinDossiers: { version: 1, items: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`COIN${i}`, { symbol: `COIN${i}`, readout: 'wacht op volume'.repeat(20) }])) } });
  assert.ok(Buffer.byteLength(coldPart) < 20000, 'one cold domain stays small enough to write alone');
});
