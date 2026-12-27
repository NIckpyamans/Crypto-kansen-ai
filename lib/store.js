import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib';
import { budgetRequest, budgetRequestMeta, parseBudgetResult, COMMIT_HEADROOM, REQUEST_OVERHEAD_BYTES, budgetKey, ROLLING_BUDGET_KEY, STORAGE_LIMITS, COMPONENT_LIMITS, DAILY_BYTES, MAX_31_DAY_BYTES } from './storage-budget.js';
import { pruneSourceValue } from './source-retention.js';
import { buildWatch, regieWatchFor } from './minute-check.js';
import { SCAN_INTERVAL_MS, MIN_TRUSTED_GAP_MS, MAX_TRUSTED_GAP_MS, schedulerDay, liteCadence } from './cadence.js';
const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
export const COLD_KEY = STATE_KEY + ':cold';
const SCHEDULER_KEY = STATE_KEY + ':scheduler';
const LOCK_KEY = STATE_KEY + ':lock';
const SOURCE_PREFIX = 'crypto-kansen-ai:sources:v1:';
const COMPACT_CONTEXT_KEY = SOURCE_PREFIX + 'context-compact';
const COMPRESSED_PREFIX = 'gzip:v1:';
const BROTLI_PREFIX = 'br:v1:';
const MAX_DECODED_BYTES = 16 * 1024 * 1024;
export const ANALYSIS_INTERVAL_MS = 15 * 60000;
export const CORE_EVENT_LIMIT = 120;
export const COLD_EVENT_LIMIT = 2000;
const PREVIOUS_TRIAL_LIMIT = 10;
const PREVIOUS_TRIAL_EVENT_LIMIT = 500;
const TIMING_AUDIT_LIMIT = 1000;

// Optional analyses and old history stay in a separate cold value. The active
// core keeps only the official paper ledger and the state needed for a scan.
export const PAPER_COLD_FIELDS = Object.freeze([
  'previousTrials', 'diagnostics', 'timingAudit', 'publicationAudit',
  'research', 'focusResearch', 'shadowPortfolios', 'limitOrderTrial',
  'multiPositionTrial', 'scaleOutTrial', 'coinDossiers', 'coinTime',
  'paperValidation', 'decisionEvidence', 'blockerOutcomes', 'entryBlockerStats',
  'orderDrills', 'promotionPlan', 'executionPolicyTrial', 'liveDryRun',
  'volatilityBrake'
]);
const COLD_FIELD_SET = new Set(PAPER_COLD_FIELDS);
// Cold data is split into independent domains. An analysis run rewrites only
// the domains whose encoded value changed, so unchanged dossiers or archive
// history are not uploaded again every fifteen minutes.
export const COLD_PART_NAMES = Object.freeze(['archive', 'research', 'dossiers', 'trials']);
export const COLD_PART_FIELDS = Object.freeze({
  archive: Object.freeze(['eventsArchive', 'previousTrials', 'timingAudit', 'publicationAudit', 'diagnostics', 'volatilityBrake']),
  research: Object.freeze(['research', 'focusResearch', 'coinTime', 'paperValidation', 'decisionEvidence', 'blockerOutcomes', 'entryBlockerStats']),
  dossiers: Object.freeze(['coinDossiers']),
  trials: Object.freeze(['shadowPortfolios', 'limitOrderTrial', 'multiPositionTrial', 'scaleOutTrial', 'orderDrills', 'promotionPlan', 'executionPolicyTrial', 'liveDryRun'])
});
export const COLD_PART_KEYS = Object.freeze(Object.fromEntries(COLD_PART_NAMES.map((name) => [name, STATE_KEY + ':cold:' + name])));
const COLD_READ_KEYS = Object.freeze([COLD_KEY, ...COLD_PART_NAMES.map((name) => COLD_PART_KEYS[name])]);

const scriptCache = new Map();

// Keep the existing Redis keys and JSON schema. Old plain JSON stays readable;
// the next normal write replaces only the value with a smaller wire format.
// Gzip level 9 is used for the strongest built-in lossless compression, and
// small values stay uncompressed to avoid base64 overhead.
export function encodeStoredJson(value) {
  const json = JSON.stringify(value);
  if (!json || Buffer.byteLength(json) < 256) return json;
  const gzip = COMPRESSED_PREFIX + gzipSync(json, { level: 9 }).toString('base64');
  const brotli = BROTLI_PREFIX + brotliCompressSync(json, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 }
  }).toString('base64');
  let best = json;
  for (const candidate of [gzip, brotli]) {
    if (Buffer.byteLength(candidate) < Buffer.byteLength(best)) best = candidate;
  }
  return best;
}
export function decodeStoredJson(raw) {
  if (raw.startsWith(BROTLI_PREFIX)) {
    const packed = Buffer.from(raw.slice(BROTLI_PREFIX.length), 'base64');
    return JSON.parse(brotliDecompressSync(packed, { maxOutputLength: MAX_DECODED_BYTES }).toString('utf8'));
  }
  if (raw.startsWith(COMPRESSED_PREFIX)) {
    const packed = Buffer.from(raw.slice(COMPRESSED_PREFIX.length), 'base64');
    return JSON.parse(gunzipSync(packed, { maxOutputLength: MAX_DECODED_BYTES }).toString('utf8'));
  }
  return JSON.parse(raw);
}
function decodeOptionalSource(raw) {
  try { return raw ? decodeStoredJson(raw) : null; }
  catch { return null; }
}

export function storedPayloadBytes(value) {
  return Buffer.byteLength(encodeStoredJson(value));
}

function hasColdFields(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  if (Array.isArray(state.events) && state.events.length > CORE_EVENT_LIMIT) return true;
  return PAPER_COLD_FIELDS.some((key) => state[key] !== undefined);
}
export { hasColdFields };

function prunePreviousTrial(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const keep = {};
  for (const key of ['version', 'mode', 'cash', 'initialCash', 'realized', 'wins', 'losses',
    'paused', 'startedAt', 'endsAt', 'reviewedAt', 'lastReviewAt', 'review', 'strategyVersion',
    'sourceVersion', 'awaitingScheduler', 'cadence', 'entryGuard']) {
    if (value[key] !== undefined) keep[key] = value[key];
  }
  if (Array.isArray(value.events)) keep.events = value.events.slice(-PREVIOUS_TRIAL_EVENT_LIMIT);
  return keep;
}

// Bounded retention for cold history so an old trial, diagnostics or event log
// cannot grow without limit. Financial core totals and current positions are
// never touched here.
export function pruneColdState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  let cold = value;
  const copy = () => {
    if (cold === value) cold = { ...value };
    return cold;
  };
  if (Array.isArray(value.eventsArchive)) {
    const kept = value.eventsArchive.slice(-COLD_EVENT_LIMIT);
    if (kept.length !== value.eventsArchive.length) copy().eventsArchive = kept;
  }
  if (Array.isArray(value.previousTrials)) {
    const kept = value.previousTrials.slice(-PREVIOUS_TRIAL_LIMIT).map(prunePreviousTrial);
    copy().previousTrials = kept;
  }
  if (value.timingAudit && Array.isArray(value.timingAudit.samples) && value.timingAudit.samples.length > TIMING_AUDIT_LIMIT) {
    copy().timingAudit = { ...value.timingAudit, samples: value.timingAudit.samples.slice(-TIMING_AUDIT_LIMIT) };
  }
  return cold;
}

export function splitPaperState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { core: value, cold: null };
  const events = Array.isArray(value.events) ? value.events : [];
  const coldFieldsPresent = PAPER_COLD_FIELDS.some((key) => value[key] !== undefined);
  const archiveEvents = events.length > CORE_EVENT_LIMIT;
  if (!coldFieldsPresent && !archiveEvents) return { core: value, cold: null };
  const core = {};
  const cold = {};
  for (const [key, fieldValue] of Object.entries(value)) {
    if (COLD_FIELD_SET.has(key)) cold[key] = fieldValue;
    else core[key] = fieldValue;
  }
  if (archiveEvents) {
    cold.eventsArchive = events.slice(0, -CORE_EVENT_LIMIT);
    core.events = events.slice(-CORE_EVENT_LIMIT);
  }
  return { core, cold: pruneColdState(cold) };
}

export function splitColdParts(cold) {
  if (!cold || typeof cold !== 'object' || Array.isArray(cold)) return {};
  const pruned = pruneColdState(cold);
  const parts = {};
  for (const name of COLD_PART_NAMES) {
    const part = {};
    for (const field of COLD_PART_FIELDS[name]) {
      if (pruned[field] !== undefined) part[field] = pruned[field];
    }
    parts[name] = part;
  }
  return parts;
}

export function mergePaperState(core, cold) {
  if (!core || typeof core !== 'object' || Array.isArray(core)) return core;
  if (!cold || typeof cold !== 'object' || Array.isArray(cold)) return core;
  // A full legacy value written by saveState/mode actions wins over an older
  // cold copy until the next scan migrates it cleanly.
  if (hasColdFields(core)) return core;
  const merged = { ...core };
  for (const key of PAPER_COLD_FIELDS) {
    if (cold[key] !== undefined) merged[key] = cold[key];
  }
  if (Array.isArray(cold.eventsArchive) && cold.eventsArchive.length) {
    merged.events = [...cold.eventsArchive, ...(Array.isArray(core.events) ? core.events : [])];
  }
  return merged;
}

// Compact price context for recurring scans: validated market inputs and their
// freshness, without full news items, URLs or old enrichment payloads.
export function compactContextFor(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return context;
  const out = {};
  for (const [key, value] of Object.entries(context)) {
    if (key === 'news') continue;
    if (key === 'sources' && value && typeof value === 'object' && !Array.isArray(value)) {
      out.sources = {};
      for (const [name, record] of Object.entries(value)) {
        if (!record || typeof record !== 'object' || Array.isArray(record)) {
          out.sources[name] = record;
          continue;
        }
        const compact = {};
        if (record.data !== undefined) compact.data = record.data;
        if (record.fetchedAt !== undefined) compact.fetchedAt = record.fetchedAt;
        if (record.attemptedAt !== undefined) compact.attemptedAt = record.attemptedAt;
        if (record.error !== undefined) compact.error = record.error;
        out.sources[name] = compact;
      }
    } else out[key] = value;
  }
  return out;
}

function sourceComponent(key, lane, explicit) {
  if (explicit) return explicit;
  if (lane === 'paper') return key === 'backup-daily' ? 'backup' : 'other';
  if (lane === 'dashboard') return 'review';
  if (key === 'context' || key === 'context-compact' || key === 'news') return 'context';
  if (key === 'backup-daily') return 'backup';
  return 'desk';
}

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

async function postCommand(parts, config = redisConfig()) {
  if (!config) throw new Error("persistent_store_missing");
  const response = await fetch(config.url, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(parts)
  });
  if (!response.ok) throw new Error(`persistent_store_http_${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error("persistent_store_error");
  return body.result;
}

// Rebuild the measured budget argument for an EVALSHA body. budgetRequest
// started from the larger EVAL body (with the full script text); the real
// request is smaller, so the meter should charge the real sent bytes.
function evalshaRequest(sha, rest, meta) {
  const parts = ['EVALSHA', sha, ...rest];
  if (!meta) return parts;
  // EVAL and EVALSHA arrays have the same length: slot 0 is the command and
  // slot 1 is the script or its SHA, so the measured argument keeps its index.
  const index = meta.measuredIndex;
  if (index < 0 || index >= parts.length) return parts;
  for (let pass = 0; pass < 3; pass++) {
    const measured = Buffer.byteLength(JSON.stringify(parts)) + meta.fixedBytes;
    if (parts[index] === measured) break;
    parts[index] = measured;
  }
  return parts;
}

// Large read/write Lua scripts are loaded once per serverless instance and
// then called with EVALSHA. The first request uses SCRIPT LOAD; a transport
// that does not support scripts falls back to the original EVAL command.
async function command(parts) {
  const config = redisConfig();
  if (!config) throw new Error("persistent_store_missing");
  if (parts[0] !== 'EVAL' || typeof parts[1] !== 'string' || parts[1].length < 400) {
    return postCommand(parts, config);
  }
  const script = parts[1];
  const rest = parts.slice(2);
  const meta = budgetRequestMeta(parts);
  const sha = createHash('sha1').update(script).digest('hex');
  let entry = scriptCache.get(script);
  if (entry?.supported) {
    try { return await postCommand(evalshaRequest(sha, rest, meta), config); }
    catch (error) {
      if (/NOSCRIPT/i.test(String(error?.message || ''))) scriptCache.delete(script);
      else scriptCache.set(script, { supported: false });
    }
  }
  if (!entry) {
    try {
      await postCommand(['SCRIPT', 'LOAD', script], config);
      scriptCache.set(script, { supported: true, sha });
      try { return await postCommand(evalshaRequest(sha, rest, meta), config); }
      catch {
        scriptCache.delete(script);
        return postCommand(parts, config);
      }
    } catch {
      scriptCache.set(script, { supported: false });
    }
  }
  return postCommand(parts, config);
}

export function storeAvailable() {
  return Boolean(redisConfig());
}

export function stopOkFor(state) {
  const paperPosition = state?.position;
  if (paperPosition && !(Number(paperPosition.stop) > 0)) return false;
  const livePosition = state?.live?.position;
  if (livePosition && (!(Number(livePosition.stop) > 0) || !state.live?.stopOrder)) return false;
  return true;
}

export function schedulerSnapshotFor(state, now = Date.now(), { minuteCheck = null } = {}) {
  const items = Object.values(state?.shadowPortfolios?.items || {});
  return {
    version: 1,
    cadence: liteCadence(state?.cadence || null),
    awaitingScheduler: Boolean(state?.awaitingScheduler),
    lastCheckAt: Number.isFinite(state?.lastCheck?.checkedAt) ? state.lastCheck.checkedAt : null,
    lastCheckOk: typeof state?.lastCheck?.ok === 'boolean' ? state.lastCheck.ok : null,
    active: Boolean(state?.position || state?.pending || items.some((item) => item?.position || item?.pending) || state?.analysisTrack?.shadowActive),
    watch: buildWatch(state),
    minuteCheck: minuteCheck || state?.minuteCheck || null,
    stopOk: stopOkFor(state),
    updatedAt: now
  };
}

function mergeSchedulerCadence(base, hot) {
  if (!hot || typeof hot !== 'object') return base || hot;
  const merged = { ...(base && typeof base === 'object' ? base : {}), ...hot };
  const daily = {};
  const addDaily = (rows) => {
    if (!rows || typeof rows !== 'object') return;
    for (const [day, row] of Object.entries(rows)) {
      const previous = daily[day];
      if (!previous || (Number(row?.lastAt) || 0) >= (Number(previous?.lastAt) || 0)) daily[day] = row;
    }
  };
  addDaily(base?.daily);
  addDaily(hot.daily);
  if (Object.keys(daily).length) {
    merged.daily = Object.fromEntries(Object.entries(daily).sort(([a], [b]) => a.localeCompare(b)).slice(-14));
  }
  if (Array.isArray(base?.recentLongGaps) || Array.isArray(hot.recentLongGaps)) {
    const seen = new Set();
    const rows = [];
    for (const list of [base?.recentLongGaps, hot.recentLongGaps]) {
      for (const row of Array.isArray(list) ? list : []) {
        if (!row || !Number.isFinite(Number(row.at))) continue;
        const key = `${row.at}:${row.gapMs}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    }
    rows.sort((a, b) => Number(a.at) - Number(b.at));
    merged.recentLongGaps = rows.slice(-50);
  }
  return merged;
}

// The minute heartbeat lives in a small key so heartbeats do not reread and
// rewrite the large paper ledger every minute. The hot cadence carries only
// today's row and the last few long gaps; readers merge it with the bounded
// history in the paper ledger.
export function mergeSchedulerSnapshot(state, snapshot) {
  if (!state || !snapshot?.cadence || typeof snapshot.cadence !== 'object') return state;
  if (!state.cadence || (snapshot.cadence.lastAt || 0) >= (state.cadence.lastAt || 0)) {
    state.cadence = mergeSchedulerCadence(state.cadence, snapshot.cadence);
    if (typeof snapshot.awaitingScheduler === 'boolean') state.awaitingScheduler = snapshot.awaitingScheduler;
  }
  if (snapshot.minuteCheck && (!state.minuteCheck || (snapshot.minuteCheck.at || 0) >= (state.minuteCheck.at || 0))) {
    state.minuteCheck = snapshot.minuteCheck;
  }
  return state;
}

// Read the ordered cold rows (legacy value first, then the four domains) and
// merge them, so a domain field overrides the same legacy field.
function mergeColdRows(rawRows) {
  let cold = null;
  for (const raw of rawRows) {
    if (!raw) continue;
    const row = decodeOptionalSource(raw);
    if (row && typeof row === 'object' && !Array.isArray(row)) cold = { ...(cold || {}), ...row };
  }
  return cold;
}

export async function loadState(fallbackFactory, { lane = 'dashboard', component = null } = {}) {
  const chargeComponent = component || (lane === 'paper' ? 'backup' : 'review');
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', [STATE_KEY, SCHEDULER_KEY, ...COLD_READ_KEYS], [], {
    lane, commands:4, component:chargeComponent,
    responseExpression:"redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
  })));
  const [raw, schedulerRaw, ...coldRows] = Array.isArray(rows) ? rows : [];
  if (!raw) return fallbackFactory();
  let state;
  try { state = decodeStoredJson(raw); } catch { throw new Error("persistent_state_invalid"); }
  state = mergePaperState(state, mergeColdRows(coldRows));
  return mergeSchedulerSnapshot(state, decodeOptionalSource(schedulerRaw));
}

// Compact dashboard poll read: active ledger plus the small scheduler
// snapshot, without the cold analyses. Full exports and the first page load
// still use loadState().
export async function loadStateCore(fallbackFactory, { lane = 'dashboard', component = null } = {}) {
  const chargeComponent = component || (lane === 'paper' ? 'backup' : 'review');
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', [STATE_KEY, SCHEDULER_KEY], [], {
    lane, commands:4, component:chargeComponent,
    responseExpression:"redis.call('MGET',KEYS[1],KEYS[2])"
  })));
  const [raw, schedulerRaw] = Array.isArray(rows) ? rows : [];
  if (!raw) return fallbackFactory();
  let state;
  try { state = decodeStoredJson(raw); } catch { throw new Error("persistent_state_invalid"); }
  return mergeSchedulerSnapshot(state, decodeOptionalSource(schedulerRaw));
}

export async function readPaperColdState({ component = 'analysis', lane = 'paper', now = Date.now() } = {}) {
  const {value: rows, budget} = parseBudgetResult(await command(budgetRequest('return prior', COLD_READ_KEYS, [], {
    lane, commands: 4, component, now,
    responseExpression: "redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
  })));
  const rawRows = (Array.isArray(rows) ? rows : []).slice(0, COLD_READ_KEYS.length).map((raw) => raw || null);
  const rawParts = Object.fromEntries(COLD_PART_NAMES.map((name, index) => [name, rawRows[index + 1]]));
  const cold = mergeColdRows(rawRows);
  return { cold, rawParts, legacyExists: Boolean(rawRows[0]), budget };
}

// Acquire and read atomically, reserving the next write/release as well. This
// reduces round trips and avoids a budget refusal after a normal-sized update.
// Cheap scheduler check: reserve the paper lock and read only the compact
// cadence snapshot. When no scan is due the caller updates only that snapshot.
export async function beginSchedulerTick(now = Date.now(), { trusted = false, day = null, idleMinuteCheck = null } = {}) {
  const token = randomUUID();
  const {value, budget} = parseBudgetResult(await command(budgetRequest(
    "-- scheduler-tick-v1\nif redis.call('SET',KEYS[2],ARGV[1],'NX','PX',120000) then return {raw=prior,token=ARGV[1]} else return {busy=true} end",
    [SCHEDULER_KEY, LOCK_KEY], [token], {
      lane:'paper', commands:7, component:'heartbeat', responseExpression:"redis.call('GET',KEYS[1])",
      payloadExpression:"(prior and 2*string.len(cjson.encode(prior)) or 0)",
      extraBytes:COMMIT_HEADROOM, now
    }
  )));
  if (value?.busy) return null;
  let snapshot = null;
  if (value?.raw) {
    try { snapshot = decodeStoredJson(value.raw); } catch { snapshot = null; }
  }
  return { token: value?.token || token, snapshot, budget };
}

// Gecombineerde minuuthartslag voor een lege watch: lezen en schrijven van de
// compacte snapshot gebeuren in één Lua-aanroep. Zodra een scan nodig is of
// een positie/koopzone gevolgd moet worden, wordt de bestaande lock-route
// gebruikt zodat de prijscontrole buiten Redis kan plaatsvinden.
export async function beginSchedulerMinute(now = Date.now(), { day, idleMinuteCheck } = {}) {
  const token = randomUUID();
  const minuteCheckJson = JSON.stringify(idleMinuteCheck || { at: now, symbols: [], checked: 0, status: 'idle', trigger: null, symbol: null, bid: null, ask: null, quoteAgeMs: null, reason: null });
  const operation = `-- scheduler-minute-v1
local token, scanMs, nowMs, day = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
local minGap, maxGap = tonumber(ARGV[6]), tonumber(ARGV[7])
if redis.call('EXISTS',KEYS[2]) == 1 then return {busy=true} end
local raw = prior
if not raw then
  if redis.call('SET',KEYS[2],token,'NX','PX',120000) then return {lock=true, raw=false, token=token} else return {busy=true} end
end
local ok, snap = pcall(cjson.decode, raw)
if not ok or type(snap) ~= 'table' then
  if redis.call('SET',KEYS[2],token,'NX','PX',120000) then return {lock=true, raw=raw, token=token} else return {busy=true} end
end
local due = (type(snap.lastCheckAt) ~= 'number') or (nowMs - snap.lastCheckAt >= scanMs)
local activeWatch = false
local w = snap.watch
if type(w) == 'table' then
  if w.liveOpen == true then activeWatch = true end
  if type(w.paper) == 'table' and w.paper.symbol then activeWatch = true end
  if type(w.pending) == 'table' and w.pending.symbol then activeWatch = true end
  if type(w.regie) == 'table' and #w.regie > 0 then activeWatch = true end
end
if due or activeWatch then
  if redis.call('SET',KEYS[2],token,'NX','PX',120000) then return {lock=true, raw=raw, token=token} else return {busy=true} end
end
local c = snap.cadence
if type(c) ~= 'table' then c = {streak=0,checks=0,delayed=0,maxGapMs=0,ready=false} end
local gap = nil
if type(c.lastAt) == 'number' and c.lastAt ~= 0 then gap = nowMs - c.lastAt end
if gap == nil or gap >= minGap then
  if type(c.daily) ~= 'table' then c.daily = {} end
  local daily = c.daily[day]
  if type(daily) ~= 'table' then daily = {calls=0,missed=0,longestGapMs=0,delayed=0,dataFailures=0}; c.daily[day] = daily end
  daily.calls = (tonumber(daily.calls) or 0) + 1
  if type(daily.firstAt) ~= 'number' then daily.firstAt = nowMs end
  daily.lastAt = nowMs
  if gap ~= nil then
    daily.longestGapMs = math.max(tonumber(daily.longestGapMs) or 0, gap)
    if gap > maxGap then daily.delayed = (tonumber(daily.delayed) or 0) + 1 end
  end
  daily.expected = math.floor(math.max(0, daily.lastAt - daily.firstAt) / 60000 + 0.5) + 1
  daily.missed = math.max(0, daily.expected - daily.calls)
  daily.coveragePercent = math.min(100, math.floor(1000 * daily.calls / daily.expected + 0.5) / 10)
  if (tonumber(daily.delayed) or 0) >= 2 and daily.missed >= 2 and c.lastAlertDay ~= day then
    c.lastAlertDay = day
    c.alert = {day=day, at=nowMs, missed=daily.missed, longestGapMs=daily.longestGapMs, reason='scheduler_delivery_gaps'}
  end
  -- The hot snapshot keeps only today's row. Older daily rows stay in the
  -- bounded paper ledger and are merged back by readers.
  c.daily = {[day] = daily}
  c.streak = (gap ~= nil and gap <= maxGap) and ((tonumber(c.streak) or 0) + 1) or 1
  c.checks = (tonumber(c.checks) or 0) + 1
  if gap ~= nil and gap > maxGap then
    c.delayed = (tonumber(c.delayed) or 0) + 1
    snap.awaitingScheduler = true
  end
  if gap ~= nil and gap > 75000 then
    if type(c.recentLongGaps) ~= 'table' then c.recentLongGaps = {} end
    local rows = c.recentLongGaps
    rows[#rows+1] = {at=nowMs, gapMs=gap}
    while #rows > 5 do table.remove(rows, 1) end
  end
  if gap == nil then c.lastGapMs = cjson.null else c.lastGapMs = gap end
  c.maxGapMs = math.max(tonumber(c.maxGapMs) or 0, gap or 0)
  c.lastAt = nowMs
end
c.ready = ((tonumber(c.streak) or 0) >= 6) and (nowMs - (tonumber(c.lastAt) or 0) <= maxGap)
snap.cadence = c
if type(snap.watch) == 'table' then snap.watch.confirmations = nil end
snap.minuteCheck = cjson.decode(ARGV[5])
snap.updatedAt = nowMs
local encoded = cjson.encode(snap)
encoded = string.gsub(encoded, '"regie":{}', '"regie":[]')
encoded = string.gsub(encoded, '"symbols":{}', '"symbols":[]')
encoded = string.gsub(encoded, '"recentLongGaps":{}', '"recentLongGaps":[]')
redis.call('SET',KEYS[1],encoded)
return {done=true, snapshot={version=snap.version or 1, cadence=c, awaitingScheduler=snap.awaitingScheduler, lastCheckAt=snap.lastCheckAt, lastCheckOk=snap.lastCheckOk, active=snap.active, watch=snap.watch, minuteCheck=snap.minuteCheck, stopOk=snap.stopOk, updatedAt=nowMs}}`;
  const { value, budget } = parseBudgetResult(await command(budgetRequest(
    operation, [SCHEDULER_KEY, LOCK_KEY],
    [token, SCAN_INTERVAL_MS - 5000, now, day || schedulerDay(now), minuteCheckJson, MIN_TRUSTED_GAP_MS, MAX_TRUSTED_GAP_MS], {
      lane: 'paper', commands: 7, component: 'heartbeat', responseExpression: "redis.call('GET',KEYS[1])",
      payloadExpression: '(prior and 2*string.len(cjson.encode(prior)) or 0)',
      extraBytes: COMMIT_HEADROOM, now
    }
  )));
  if (value?.done) {
    let snapshot = value.snapshot || null;
    if (typeof value.snapshotJson === 'string') {
      try { snapshot = JSON.parse(value.snapshotJson); } catch { snapshot = null; }
    }
    if (snapshot) {
      // cjson cannot distinguish an empty array from an empty object in a
      // nested response table. Normalise the hot arrays here.
      if (snapshot.cadence && snapshot.cadence.recentLongGaps !== undefined && !Array.isArray(snapshot.cadence.recentLongGaps)) {
        snapshot.cadence.recentLongGaps = [];
      }
      if (snapshot.minuteCheck && !Array.isArray(snapshot.minuteCheck.symbols)) {
        snapshot.minuteCheck.symbols = [];
      }
      if (snapshot.watch && typeof snapshot.watch === 'object' && snapshot.watch.regie !== undefined
          && !Array.isArray(snapshot.watch.regie)) {
        snapshot.watch.regie = [];
      }
    }
    return { done: true, snapshot, budget };
  }
  if (value?.busy) return null;
  if (value?.lock) {
    let snapshot = null;
    if (value.raw) {
      try { snapshot = decodeStoredJson(value.raw); } catch { snapshot = null; }
    }
    return { token: value.token || token, snapshot, budget };
  }
  // A transport stub that does not execute the combined script falls back to
  // the existing two-step scheduler tick without changing behaviour.
  return beginSchedulerTick(now);
}

export async function commitSchedulerTick(snapshot, token) {
  // De compacte scheduler-snapshot blijft gewone JSON: de gecombineerde
  // minuut-Lua leest en schrijft hem rechtstreeks zonder hulp van Node.
  const saved = await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('SET',KEYS[2],ARGV[2]); redis.call('DEL',KEYS[1]); return 1 else return 0 end", 2, LOCK_KEY, SCHEDULER_KEY, token, JSON.stringify(snapshot)]);
  if (saved !== 1) throw Error('paper_lock_expired');
  return snapshot;
}

export async function readSchedulerSnapshot({ lane = 'dashboard', component = null } = {}) {
  const chargeComponent = component || (lane === 'paper' ? 'other' : 'review');
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', [SCHEDULER_KEY], [], {
    lane, commands:4, component: chargeComponent, responseExpression:"redis.call('GET',KEYS[1])"
  })));
  return decodeOptionalSource(raw);
}

// Een REGIE-trade via het dashboard moet meteen in de compacte minuutwatch
// staan. Gebruik dezelfde korte lock als de minuutplanner, zodat cadence en
// watch niet door elkaar worden overschreven.
export async function updateSchedulerRegieWatch(positions = [], now = Date.now()) {
  const tick = await beginSchedulerTick(now);
  if (!tick) return false;
  const token = tick.token;
  try {
    const snapshot = tick.snapshot || { version: 1, cadence: null, awaitingScheduler: false,
      lastCheckAt: null, lastCheckOk: null, active: false,
      watch: { paper: null, pending: null, liveOpen: false, regie: [] }, minuteCheck: null, stopOk: true, updatedAt: now };
    const current = Array.isArray(snapshot.watch?.regie) ? snapshot.watch.regie : [];
    const regie = regieWatchFor(positions);
    if (JSON.stringify(regie) === JSON.stringify(current)) {
      await releasePaperLock(token);
      return false;
    }
    const next = { ...snapshot, watch: { ...(snapshot.watch && typeof snapshot.watch === 'object'
      ? snapshot.watch : { paper: null, pending: null, liveOpen: false }), regie }, updatedAt: now };
    await commitSchedulerTick(next, token);
    return true;
  } catch (error) {
    await releasePaperLock(token).catch(() => {});
    throw error;
  }
}

export async function beginPaperCycle(now = Date.now(), { lockToken = null } = {}) {
  const token = lockToken || randomUUID();
  const operation = lockToken
    ? "if not prior[1] then return {missing=true} end; if redis.call('GET',KEYS[2]) ~= ARGV[1] then return {busy=true} end; return {raw=prior[1],context=prior[2],token=ARGV[1]}"
    : "if not prior[1] then return {missing=true} end; if redis.call('SET',KEYS[2],ARGV[1],'NX','PX',120000) then return {raw=prior[1],context=prior[2],token=ARGV[1]} else return {busy=true} end";
  const {value, budget} = parseBudgetResult(await command(budgetRequest(
    operation,
    // The fourth key slot is reserved for compatibility with the existing
    // compact request layout; the cold value is never read on a scan.
    [STATE_KEY, LOCK_KEY, COMPACT_CONTEXT_KEY, COLD_KEY], [token], {
      lane:'paper', commands:8, component:'scan',
      responseExpression:"redis.call('MGET',KEYS[1],KEYS[3],KEYS[5])", responseCopies:1,
      meterExpression:'prior[3]',
      payloadExpression:'(prior[1] and 2*string.len(cjson.encode(prior[1])) or 0) + (prior[2] and string.len(cjson.encode(prior[2])) or 0)',
      extraBytes:COMMIT_HEADROOM, now
    }
  )));
  if (value.missing) throw Error('persistent_state_missing');
  if (value.busy) return null;
  try {
    const state = decodeStoredJson(value.raw);
    const context = decodeOptionalSource(value.context);
    const legacy = hasColdFields(state);
    return {token, state, context, budget,
      writeAllowance:Buffer.byteLength(JSON.stringify(value.raw)) + COMMIT_HEADROOM,
      coldLoaded: legacy, coldDirty: legacy, legacyCold: legacy};
  } catch (error) {
    if (!lockToken) await releasePaperLock(token).catch(()=>{});
    throw Error('persistent_state_invalid');
  }
}

async function writeColdParts(cold, { component = 'analysis', reserve = false, rawParts = null, legacyExists = false } = {}) {
  const parts = splitColdParts(cold);
  const nextRawParts = Object.fromEntries(COLD_PART_NAMES.map((name) => [name, rawParts?.[name] || null]));
  const writes = [];
  for (const name of COLD_PART_NAMES) {
    const encoded = encodeStoredJson(parts[name]);
    if (rawParts && rawParts[name] === encoded) continue;
    writes.push({ key: COLD_PART_KEYS[name], encoded });
    nextRawParts[name] = encoded;
  }
  const removeLegacy = Boolean(legacyExists);
  if (!writes.length && !removeLegacy) return { rawParts: nextRawParts, written: 0 };
  let extraBytes = 0;
  for (const row of writes) extraBytes += Buffer.byteLength(JSON.stringify(['SET', row.key, row.encoded])) + REQUEST_OVERHEAD_BYTES;
  if (removeLegacy) extraBytes += 128;
  const commands = 2 + writes.length + (removeLegacy ? 1 : 0);
  parseBudgetResult(await command(budgetRequest('return true', [], [], {
    lane: 'paper', commands, component, reserve, extraBytes
  })));
  for (const row of writes) await command(['SET', row.key, row.encoded]);
  if (removeLegacy) await command(['DEL', COLD_KEY]);
  return { rawParts: nextRawParts, written: writes.length };
}

export async function commitPaperCycle(state, cycle, { schedulerSnapshot = null, cold = null, coldChanged = null } = {}) {
  const split = splitPaperState(state);
  let core = split.core;
  let coldValue = cold || split.cold;
  let coldRawParts = cycle.coldRawParts || null;
  let coldLegacyExists = Boolean(cycle.coldLegacyExists || cycle.legacyCold);
  let shouldWriteCold = Boolean(coldValue) && (cycle.coldDirty || cycle.legacyCold || coldChanged === true);
  let overflowOnly = false;
  if (!shouldWriteCold && split.cold?.eventsArchive?.length) {
    // Een scan die buiten de analysecadans gebeurtenissen boven de kernlimiet
    // uit laat lopen, bewaart ze alsnog in de koude laag. Lukt die optionele
    // schrijving niet, houd ze dan tijdelijk in de kern zodat niets verloren gaat.
    try {
      const existingRead = cycle.coldLoaded
        ? { cold: null, rawParts: coldRawParts, legacyExists: coldLegacyExists }
        : await readPaperColdState({ component: 'analysis' });
      const existing = existingRead.cold;
      if (!coldRawParts) coldRawParts = existingRead.rawParts;
      if (existingRead.legacyExists) coldLegacyExists = true;
      if (existing) {
        coldValue = { ...existing, ...split.cold,
          eventsArchive: [...(Array.isArray(existing.eventsArchive) ? existing.eventsArchive : []), ...split.cold.eventsArchive] };
      } else if (!cycle.coldLoaded) coldValue = split.cold;
      shouldWriteCold = true;
      overflowOnly = true;
    } catch (error) {
      if (!error?.budget) throw error;
      core = { ...core, events: state.events };
    }
  }
  if (shouldWriteCold) {
    try {
      const written = await writeColdParts(coldValue, {
        component: 'analysis', rawParts: coldRawParts, legacyExists: coldLegacyExists
      });
      cycle.coldRawParts = written.rawParts;
      cycle.coldLegacyExists = false;
    } catch (error) {
      // Optional analysis storage has its own cap. A refusal must never block
      // the official paper ledger; a legacy full value stays intact until it
      // can be moved, while new core-only state keeps its previous cold copy.
      if (!error?.budget) throw error;
      if (cycle.legacyCold) core = state;
      else if (overflowOnly) core = { ...core, events: state.events };
    }
  }
  const encoded = encodeStoredJson(core);
  const snapshotEncoded = schedulerSnapshot ? JSON.stringify(schedulerSnapshot) : null;
  const overflow = Buffer.byteLength(JSON.stringify(encoded)) - cycle.writeAllowance;
  if (overflow > 0) {
    // Reserve growth using a tiny request BEFORE uploading a large payload.
    const extra = parseBudgetResult(await command(budgetRequest('return true', [], [], {
      lane:'paper', commands:3, component:'scan', extraBytes:overflow
    })));
    cycle.budget = extra.budget;
  }
  const keys = snapshotEncoded ? [LOCK_KEY, STATE_KEY, SCHEDULER_KEY] : [LOCK_KEY, STATE_KEY];
  const args = snapshotEncoded ? [cycle.token, encoded, snapshotEncoded] : [cycle.token, encoded];
  const saved = await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('SET',KEYS[2],ARGV[2]); if KEYS[3] then redis.call('SET',KEYS[3],ARGV[3]) end; redis.call('DEL',KEYS[1]); return 1 else return 0 end", keys.length, ...keys, ...args]);
  if (saved !== 1) throw Error('paper_lock_expired');
  if (coldValue) {
    cycle.coldDirty = false;
    cycle.coldLoaded = true;
    cycle.legacyCold = false;
  }
  cycle.lastCold = coldValue || cycle.lastCold || null;
  return state;
}

export async function saveState(state, lock) {
  if (lock) {
    const saved = await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('SET',KEYS[2],ARGV[2]); return 1 else return 0 end", 2, LOCK_KEY, STATE_KEY, lock, encodeStoredJson(state)]);
    if (saved !== 1) throw Error('paper_lock_expired');
  } else await command(["SET", STATE_KEY, encodeStoredJson(state)]);
  return state;
}

export async function acquirePaperLock() {
  const token = randomUUID();
  return await command(['SET', LOCK_KEY, token, 'NX', 'PX', 120000]) === 'OK' ? token : null;
}
export async function releasePaperLock(token) {
  await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end", 1, LOCK_KEY, token]);
}

// Public source cache is isolated from the paper ledger and its execution lock.
export async function readSource(key, { lane = 'sources', component = null } = {}) {
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', [SOURCE_PREFIX + key], [], {
    lane, component: sourceComponent(key, lane, component),
    commands:4, responseExpression:"redis.call('GET',KEYS[1])"
  })));
  return raw ? decodeStoredJson(raw) : null;
}
export async function readSources(keys, {lane='sources', reserve=false, prepaid=false, component=null} = {}) {
  const chargeComponent = component || (lane === 'sources' ? 'desk' : lane === 'dashboard' ? 'review' : 'other');
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', keys.map(key=>SOURCE_PREFIX+key), [], {
    lane, commands:prepaid ? 0 : 4, component: chargeComponent, reserve,
    responseExpression:"redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
  })));
  return rows.map(decodeOptionalSource);
}
// One combined, budgeted read for the live AI desk: paper ledger, signal inbox,
// bot journal, bot track record, notification archive, advice history, advice
// scoreboard, REGIE practice portfolio and REGIE-vs-paperbot disagreements in
// a single sources-lane request.
// The desk caches it for ten minutes, so polling the live market does not touch
// the dashboard read budget. The meter snapshot makes storage use visible.
export async function readDeskContext() {
  // The hot desk read deliberately leaves out the cold layer. The desk reads
  // cold analyses on a slower cache, so a 20-second poll never rereads the
  // cold value every ten minutes.
  const keys = [STATE_KEY, 'crypto-kansen-ai:sources:v1:signals-inbox', 'crypto-kansen-ai:sources:v1:agent-journal',
    'crypto-kansen-ai:sources:v1:agent-track-record', 'crypto-kansen-ai:sources:v1:agent-notifications',
    'crypto-kansen-ai:sources:v1:agent-advice', 'crypto-kansen-ai:sources:v1:advice-scoreboard',
    'crypto-kansen-ai:sources:v1:regie-portfolio', 'crypto-kansen-ai:sources:v1:advice-disagreements',
    'crypto-kansen-ai:sources:v1:advice-context', 'crypto-kansen-ai:sources:v1:order-journal',
    'crypto-kansen-ai:sources:v1:advice-passports', 'crypto-kansen-ai:sources:v1:advice-stability', SCHEDULER_KEY];
  const {value:rows, budget} = parseBudgetResult(await command(budgetRequest('return prior', keys, [], {
    lane:'sources', commands:4, component:'desk',
    responseExpression:"redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
  })));
  const state = mergeSchedulerSnapshot(decodeOptionalSource(rows?.[0]), decodeOptionalSource(rows?.[13]));
  return { state, inbox: decodeOptionalSource(rows?.[1]), journal: decodeOptionalSource(rows?.[2]),
    trackRecord: decodeOptionalSource(rows?.[3]), notifications: decodeOptionalSource(rows?.[4]),
    advice: decodeOptionalSource(rows?.[5]), scoreboard: decodeOptionalSource(rows?.[6]),
    regiePortfolio: decodeOptionalSource(rows?.[7]), disagreements: decodeOptionalSource(rows?.[8]),
    adviceContext: decodeOptionalSource(rows?.[9]), orderJournal: decodeOptionalSource(rows?.[10]),
    advicePassports: decodeOptionalSource(rows?.[11]), adviceStability: decodeOptionalSource(rows?.[12]),
    budget: budget || null };
}
export async function writeSource(key, value, { lane = 'sources', reserve = false, prepaid = false, component = null, syncCompact = true } = {}) {
  const pruned = pruneSourceValue(key, value).value;
  const encoded = encodeStoredJson(pruned);
  const parts = ['SET', SOURCE_PREFIX + key, encoded, 'EX', 604800];
  // Preflight contains only a byte count: rejected large writes consume no
  // large upload, even on cold serverless instances.
  parseBudgetResult(await command(budgetRequest('return true', [], [], {
    lane, component: sourceComponent(key, lane, component),
    commands:prepaid ? 0 : 4, reserve, extraBytes:Buffer.byteLength(JSON.stringify(parts)) + REQUEST_OVERHEAD_BYTES
  })));
  await command(parts);
  // The scan path reads only the compact market context. Keep it in sync on
  // every full context write so review/refresh remain the only full readers.
  if (key === 'context' && syncCompact) {
    const compactParts = ['SET', COMPACT_CONTEXT_KEY, encodeStoredJson(compactContextFor(pruned)), 'EX', 604800];
    parseBudgetResult(await command(budgetRequest('return true', [], [], {
      lane, component: sourceComponent('context-compact', lane, component),
      commands:prepaid ? 0 : 4, reserve, extraBytes:Buffer.byteLength(JSON.stringify(compactParts)) + REQUEST_OVERHEAD_BYTES
    })));
    await command(compactParts);
  }
}
export async function readCompactContext({ lane = 'sources', reserve = false, prepaid = false } = {}) {
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', [COMPACT_CONTEXT_KEY], [], {
    lane, component: 'context', commands: prepaid ? 0 : 4, reserve,
    responseExpression:"redis.call('GET',KEYS[1])"
  })));
  return decodeOptionalSource(raw);
}
export async function claimSourceRefresh(key, seconds, { charge = 4, component = null } = {}) {
  // Redis status replies ("OK") become a Lua table, so JSON-encoding the SET
  // result yields {"ok":"OK"} and never the string 'OK'. Comparing with 'OK'
  // reported a failed claim on every successful lock, so no source was ever
  // fetched and the market context stayed empty. Return an explicit boolean.
  // An existing claim returns before the budget charge, so repeated scans do
  // not drain the reserve. A successful claim can prepay the whole refresh.
  // The claim also opens the command reserve for ordinary reads while it
  // runs; only the room for the next refresh claim stays free.
  const guard = "if redis.call('EXISTS',KEYS[1]) == 1 then return cjson.encode({value=false}) end";
  const chargeComponent = component || (String(key).startsWith('context') || String(key).startsWith('news') ? 'context' : 'desk');
  const {value} = parseBudgetResult(await command(budgetRequest("if redis.call('SET',KEYS[1],'1','NX','EX',ARGV[1]) then return true else return false end", [SOURCE_PREFIX + 'refresh:' + key], [seconds], {lane:'sources',commands:charge,reserve:true,reserveTtl:seconds,guard,component:chargeComponent})));
  return value === true;
}

export async function releaseSourceRefresh(key, now = Date.now()) {
  // Alleen gebruikt als een claim nog geen bronverzoek of contextwrite deed en
  // de budgetcontrole daarna weigerde. Zo blokkeert zo'n weigering de volgende
  // scan niet een heel uur. De commandoreserve gaat dan weer dicht voor
  // gewone bronlezingen.
  await command(['EVAL', "redis.call('DEL',KEYS[2]); local raw=redis.call('GET',KEYS[1]); if raw then local ok,m=pcall(cjson.decode,raw); if ok and m.sources then m.sources.reserveUntil=0; redis.call('SET',KEYS[1],cjson.encode(m),'EX',7776000) end end; return 1", 2, budgetKey(now), SOURCE_PREFIX + 'refresh:' + key]);
}

export async function storageBudgetStatus(now = Date.now()) {
  const dayKey = budgetKey(now);
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', [dayKey], [], {
    lane:'dashboard',commands:4,component:'review',now,
    responseExpression:"redis.call('MGET',KEYS[2],ARGV[1])",
    meterExpression:'prior[1]',
    payloadExpression:'(prior[1] and string.len(cjson.encode(prior[1])) or 0) + (prior[2] and string.len(cjson.encode(prior[2])) or 0)'
  })));
  const used = rows?.[0] ? JSON.parse(rows[0]) : {};
  const rolling = rows?.[1] ? JSON.parse(rows[1]) : {};
  const rollingUsed = Number(rolling.totalBytes || 0);
  const elapsed = Math.max(now - Math.floor(now / 86400000) * 86400000, 3600000);
  const factor = 86400000 / elapsed;
  const projected = Object.fromEntries(Object.keys(STORAGE_LIMITS).map((lane) => {
    const laneUsed = used[lane] || {};
    return [lane, {
      bytes: Math.round((Number(laneUsed.bytes) || 0) * factor),
      commands: Math.round((Number(laneUsed.commands) || 0) * factor),
      components: Object.fromEntries(Object.entries(laneUsed.components || {}).map(([name, row]) => [name, {
        bytes: Math.round((Number(row?.bytes) || 0) * factor),
        commands: Math.round((Number(row?.commands) || 0) * factor)
      }]))
    }];
  }));
  return {day:new Date(now).toISOString().slice(0,10),timeZone:'UTC',limits:STORAGE_LIMITS,componentLimits:COMPONENT_LIMITS,used,projected,
    dailyBytes:DAILY_BYTES,max31DayBytes:MAX_31_DAY_BYTES,reserve31DayBytes:10000000000-MAX_31_DAY_BYTES,
    rolling31Days:{days:31,bytes:rollingUsed,limitBytes:MAX_31_DAY_BYTES,remainingBytes:Math.max(0,MAX_31_DAY_BYTES-rollingUsed),updatedAt:rolling.updatedAt||null},
    measuredCosts:Object.fromEntries(Object.keys(STORAGE_LIMITS).map((lane) => [lane, used[lane]?.components || {}])),
    accounting:'Conservative app reservations, not provider Usage; pre-deployment and external traffic unknown.'};
}
