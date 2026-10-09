import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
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

export async function loadState(fallbackFactory) {
  const raw = await command(["GET", STATE_KEY]);
  if (!raw) return fallbackFactory();
  try { return decodeStoredJson(raw); } catch { throw new Error("persistent_state_invalid"); }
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
export async function readSource(key) {
  const raw = await command(['GET', 'crypto-kansen-ai:sources:v1:' + key]);
  return raw ? decodeStoredJson(raw) : null;
}
export async function writeSource(key, value) {
  await command(['SET', 'crypto-kansen-ai:sources:v1:' + key, encodeStoredJson(value), 'EX', 604800]);
}
export async function claimSourceRefresh(key, seconds) {
  return await command(['SET', 'crypto-kansen-ai:sources:v1:refresh:' + key, '1', 'NX', 'EX', seconds]) === 'OK';
}
