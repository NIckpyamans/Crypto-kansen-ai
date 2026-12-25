import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { budgetRequest, parseBudgetResult, COMMIT_HEADROOM, budgetKey, STORAGE_LIMITS, DAILY_BYTES, MAX_31_DAY_BYTES } from './storage-budget.js';
import { pruneSourceValue } from './source-retention.js';
import { buildWatch, regieWatchFor } from './minute-check.js';
const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
const SCHEDULER_KEY = STATE_KEY + ':scheduler';
const LOCK_KEY = STATE_KEY + ':lock';
const COMPRESSED_PREFIX = 'gzip:v1:';
const MAX_DECODED_BYTES = 16 * 1024 * 1024;

// Keep the existing Redis keys and JSON schema. Old plain JSON stays readable;
// the next normal write replaces only the value with a smaller wire format.
export function encodeStoredJson(value) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) < 1024) return json;
  const compressed = COMPRESSED_PREFIX + gzipSync(json).toString('base64');
  return Buffer.byteLength(compressed) < Buffer.byteLength(json) ? compressed : json;
}
export function decodeStoredJson(raw) {
  if (!raw.startsWith(COMPRESSED_PREFIX)) return JSON.parse(raw);
  const packed = Buffer.from(raw.slice(COMPRESSED_PREFIX.length), 'base64');
  return JSON.parse(gunzipSync(packed, { maxOutputLength: MAX_DECODED_BYTES }).toString('utf8'));
}
function decodeOptionalSource(raw) {
  try { return raw ? decodeStoredJson(raw) : null; }
  catch { return null; }
}

export function storedPayloadBytes(value) {
  return Buffer.byteLength(encodeStoredJson(value));
}

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

async function command(parts) {
  const config = redisConfig();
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
    cadence: state?.cadence || null,
    awaitingScheduler: Boolean(state?.awaitingScheduler),
    lastCheckAt: Number.isFinite(state?.lastCheck?.checkedAt) ? state.lastCheck.checkedAt : null,
    lastCheckOk: typeof state?.lastCheck?.ok === 'boolean' ? state.lastCheck.ok : null,
    active: Boolean(state?.position || state?.pending || items.some((item) => item?.position || item?.pending)),
    watch: buildWatch(state),
    minuteCheck: minuteCheck || state?.minuteCheck || null,
    stopOk: stopOkFor(state),
    updatedAt: now
  };
}

// The minute heartbeat lives in a small key so heartbeats do not reread and
// rewrite the large paper ledger every minute. Scans still update the ledger.
export function mergeSchedulerSnapshot(state, snapshot) {
  if (!state || !snapshot?.cadence || typeof snapshot.cadence !== 'object') return state;
  if (!state.cadence || (snapshot.cadence.lastAt || 0) >= (state.cadence.lastAt || 0)) {
    state.cadence = snapshot.cadence;
    if (typeof snapshot.awaitingScheduler === 'boolean') state.awaitingScheduler = snapshot.awaitingScheduler;
  }
  if (snapshot.minuteCheck && (!state.minuteCheck || (snapshot.minuteCheck.at || 0) >= (state.minuteCheck.at || 0))) {
    state.minuteCheck = snapshot.minuteCheck;
  }
  return state;
}

export async function loadState(fallbackFactory, { lane = 'dashboard' } = {}) {
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', [STATE_KEY, SCHEDULER_KEY], [], {
    lane, commands:4, responseExpression:"redis.call('MGET',KEYS[1],KEYS[2])"
  })));
  const [raw, schedulerRaw] = Array.isArray(rows) ? rows : [];
  if (!raw) return fallbackFactory();
  let state;
  try { state = decodeStoredJson(raw); } catch { throw new Error("persistent_state_invalid"); }
  return mergeSchedulerSnapshot(state, decodeOptionalSource(schedulerRaw));
}

// Acquire and read atomically, reserving the next write/release as well. This
// reduces round trips and avoids a budget refusal after a normal-sized update.
// Cheap scheduler check: reserve the paper lock and read only the compact
// cadence snapshot. When no scan is due the caller updates only that snapshot.
export async function beginSchedulerTick(now = Date.now()) {
  const token = randomUUID();
  const {value, budget} = parseBudgetResult(await command(budgetRequest(
    "-- scheduler-tick-v1\nif redis.call('SET',KEYS[2],ARGV[1],'NX','PX',120000) then return {raw=prior,token=ARGV[1]} else return {busy=true} end",
    [SCHEDULER_KEY, LOCK_KEY], [token], {
      lane:'paper', commands:7, responseExpression:"redis.call('GET',KEYS[1])",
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

export async function commitSchedulerTick(snapshot, token) {
  const saved = await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('SET',KEYS[2],ARGV[2]); redis.call('DEL',KEYS[1]); return 1 else return 0 end", 2, LOCK_KEY, SCHEDULER_KEY, token, encodeStoredJson(snapshot)]);
  if (saved !== 1) throw Error('paper_lock_expired');
  return snapshot;
}

export async function readSchedulerSnapshot() {
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', [SCHEDULER_KEY], [], {
    lane:'paper', commands:4, responseExpression:"redis.call('GET',KEYS[1])"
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
    ? "if not prior[1] then return {missing=true} end; if redis.call('GET',KEYS[2]) ~= ARGV[1] then return {busy=true} end; return {raw=prior[1],context=prior[2],news=prior[3],token=ARGV[1]}"
    : "if not prior[1] then return {missing=true} end; if redis.call('SET',KEYS[2],ARGV[1],'NX','PX',120000) then return {raw=prior[1],context=prior[2],news=prior[3],token=ARGV[1]} else return {busy=true} end";
  const {value, budget} = parseBudgetResult(await command(budgetRequest(
    operation,
    [STATE_KEY, LOCK_KEY, 'crypto-kansen-ai:sources:v1:context', 'crypto-kansen-ai:sources:v1:news'], [token], {
      lane:'paper', commands:8, responseExpression:"redis.call('MGET',KEYS[1],KEYS[3],KEYS[4],KEYS[5])", responseCopies:1,
      meterExpression:'prior[4]',
      payloadExpression:'(prior[1] and 2*string.len(cjson.encode(prior[1])) or 0) + (prior[2] and string.len(cjson.encode(prior[2])) or 0) + (prior[3] and string.len(cjson.encode(prior[3])) or 0)',
      extraBytes:COMMIT_HEADROOM + 8192, now
    }
  )));
  if (value.missing) throw Error('persistent_state_missing');
  if (value.busy) return null;
  try {
    // A corrupt news value must never hide an otherwise valid market cache.
    const context=decodeOptionalSource(value.context);
    const news=decodeOptionalSource(value.news);
    if(context && news?.[0]?.checkedAt > (context.news?.[0]?.checkedAt || 0)) context.news=news;
    return {token, state:decodeStoredJson(value.raw), context, budget,
      writeAllowance:Buffer.byteLength(JSON.stringify(value.raw)) + COMMIT_HEADROOM};
  } catch (error) {
    if (!lockToken) await releasePaperLock(token).catch(()=>{});
    throw Error('persistent_state_invalid');
  }
}

export async function commitPaperCycle(state, cycle, { schedulerSnapshot = null } = {}) {
  const encoded = encodeStoredJson(state);
  const snapshotEncoded = schedulerSnapshot ? encodeStoredJson(schedulerSnapshot) : null;
  const overflow = Buffer.byteLength(JSON.stringify(encoded)) - cycle.writeAllowance;
  if (overflow > 0) {
    // Reserve growth using a tiny request BEFORE uploading a large payload.
    const extra = parseBudgetResult(await command(budgetRequest('return true', [], [], {
      lane:'paper', commands:3, extraBytes:overflow
    })));
    cycle.budget = extra.budget;
  }
  const keys = snapshotEncoded ? [LOCK_KEY, STATE_KEY, SCHEDULER_KEY] : [LOCK_KEY, STATE_KEY];
  const args = snapshotEncoded ? [cycle.token, encoded, snapshotEncoded] : [cycle.token, encoded];
  const saved = await command(['EVAL', "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('SET',KEYS[2],ARGV[2]); if KEYS[3] then redis.call('SET',KEYS[3],ARGV[3]) end; redis.call('DEL',KEYS[1]); return 1 else return 0 end", keys.length, ...keys, ...args]);
  if (saved !== 1) throw Error('paper_lock_expired');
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
export async function readSource(key, { lane = 'sources' } = {}) {
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', ['crypto-kansen-ai:sources:v1:' + key], [], {
    lane, commands:4, responseExpression:"redis.call('GET',KEYS[1])"
  })));
  return raw ? decodeStoredJson(raw) : null;
}
export async function readSources(keys, {lane='sources', reserve=false, prepaid=false} = {}) {
  const {value:rows} = parseBudgetResult(await command(budgetRequest('return prior', keys.map(key=>'crypto-kansen-ai:sources:v1:'+key), [], {
    lane, commands:prepaid ? 0 : 4, reserve, responseExpression:"redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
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
  const keys = [STATE_KEY, 'crypto-kansen-ai:sources:v1:signals-inbox', 'crypto-kansen-ai:sources:v1:agent-journal',
    'crypto-kansen-ai:sources:v1:agent-track-record', 'crypto-kansen-ai:sources:v1:agent-notifications',
    'crypto-kansen-ai:sources:v1:agent-advice', 'crypto-kansen-ai:sources:v1:advice-scoreboard',
    'crypto-kansen-ai:sources:v1:regie-portfolio', 'crypto-kansen-ai:sources:v1:advice-disagreements',
    'crypto-kansen-ai:sources:v1:advice-context', 'crypto-kansen-ai:sources:v1:order-journal',
    'crypto-kansen-ai:sources:v1:advice-passports', 'crypto-kansen-ai:sources:v1:advice-stability', SCHEDULER_KEY];
  const {value:rows, budget} = parseBudgetResult(await command(budgetRequest('return prior', keys, [], {
    lane:'sources', commands:4, responseExpression:"redis.call('MGET',unpack(KEYS,1,#KEYS-1))"
  })));
  return { state: mergeSchedulerSnapshot(decodeOptionalSource(rows?.[0]), decodeOptionalSource(rows?.[13])), inbox: decodeOptionalSource(rows?.[1]), journal: decodeOptionalSource(rows?.[2]),
    trackRecord: decodeOptionalSource(rows?.[3]), notifications: decodeOptionalSource(rows?.[4]),
    advice: decodeOptionalSource(rows?.[5]), scoreboard: decodeOptionalSource(rows?.[6]),
    regiePortfolio: decodeOptionalSource(rows?.[7]), disagreements: decodeOptionalSource(rows?.[8]),
    adviceContext: decodeOptionalSource(rows?.[9]), orderJournal: decodeOptionalSource(rows?.[10]),
    advicePassports: decodeOptionalSource(rows?.[11]), adviceStability: decodeOptionalSource(rows?.[12]),
    budget: budget || null };
}
export async function writeSource(key, value, { lane = 'sources', reserve = false, prepaid = false } = {}) {
  const pruned = pruneSourceValue(key, value).value;
  const parts = ['SET', 'crypto-kansen-ai:sources:v1:' + key, encodeStoredJson(pruned), 'EX', 604800];
  // Preflight contains only a byte count: rejected large writes consume no
  // large upload, even on cold serverless instances.
  parseBudgetResult(await command(budgetRequest('return true', [], [], {
    lane, commands:prepaid ? 0 : 4, reserve, extraBytes:Buffer.byteLength(JSON.stringify(parts)) + 4096
  })));
  await command(parts);
}
export async function claimSourceRefresh(key, seconds, { charge = 4 } = {}) {
  // Redis status replies ("OK") become a Lua table, so JSON-encoding the SET
  // result yields {"ok":"OK"} and never the string 'OK'. Comparing with 'OK'
  // reported a failed claim on every successful lock, so no source was ever
  // fetched and the market context stayed empty. Return an explicit boolean.
  // An existing claim returns before the budget charge, so repeated scans do
  // not drain the reserve. A successful claim can prepay the whole refresh.
  // The claim also opens the command reserve for ordinary reads while it
  // runs; only the room for the next refresh claim stays free.
  const guard = "if redis.call('EXISTS',KEYS[1]) == 1 then return cjson.encode({value=false}) end";
  const {value} = parseBudgetResult(await command(budgetRequest("if redis.call('SET',KEYS[1],'1','NX','EX',ARGV[1]) then return true else return false end", ['crypto-kansen-ai:sources:v1:refresh:' + key], [seconds], {lane:'sources',commands:charge,reserve:true,reserveTtl:seconds,guard})));
  return value === true;
}

export async function releaseSourceRefresh(key, now = Date.now()) {
  // Alleen gebruikt als een claim nog geen bronverzoek of contextwrite deed en
  // de budgetcontrole daarna weigerde. Zo blokkeert zo'n weigering de volgende
  // scan niet een heel uur. De commandoreserve gaat dan weer dicht voor
  // gewone bronlezingen.
  await command(['EVAL', "redis.call('DEL',KEYS[2]); local raw=redis.call('GET',KEYS[1]); if raw then local ok,m=pcall(cjson.decode,raw); if ok and m.sources then m.sources.reserveUntil=0; redis.call('SET',KEYS[1],cjson.encode(m),'EX',7776000) end end; return 1", 2, budgetKey(now), 'crypto-kansen-ai:sources:v1:refresh:' + key]);
}

export async function storageBudgetStatus(now = Date.now()) {
  const {value:raw} = parseBudgetResult(await command(budgetRequest('return prior', [budgetKey(now)], [], {
    lane:'dashboard',commands:4,responseExpression:"redis.call('GET',KEYS[1])",now
  })));
  const used = raw ? JSON.parse(raw) : {};
  return {day:new Date(now).toISOString().slice(0,10),timeZone:'UTC',limits:STORAGE_LIMITS,used,
    dailyBytes:DAILY_BYTES,max31DayBytes:MAX_31_DAY_BYTES,reserve31DayBytes:10000000000-MAX_31_DAY_BYTES,
    accounting:'Conservative app reservations, not provider Usage; pre-deployment and external traffic unknown.'};
}

