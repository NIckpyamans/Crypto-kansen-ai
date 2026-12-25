// Decimal bytes, deliberately below the provider's 10 GB/month allowance.
// A fixed daily ceiling also works when the provider's reset day is unknown.
export const STORAGE_LIMITS = Object.freeze({
  paper: { bytes: 200000000, commands: 13500 },
  sources: { bytes: 40000000, commands: 2000 },
  dashboard: { bytes: 10000000, commands: 500 }
});
export const DAILY_BYTES = 250000000;
export const MAX_31_DAY_BYTES = DAILY_BYTES * 31;
export const COMMIT_HEADROOM = 16384;
// Ruimte binnen de bestaande bronlaaglimiet voor de uurverversing: claim,
// context lezen en de twee contextwrites gebruiken samen ongeveer 16
// commando's. Gewone bronverzoeken stoppen 64 commando's onder de tempogrens,
// zodat de verversing altijd ruimte houdt zonder de daglimiet te verhogen.
export const SOURCE_REFRESH_COMMAND_RESERVE = 64;
const PREFIX = 'crypto-kansen-ai:traffic:v1:';
export function availableDailyAllowance(limit, now) {
  const dayStart = Math.floor(now / 86400000) * 86400000;
  // One hour of burst room; unused days never roll over into a spending spike.
  return Math.min(limit, Math.floor(limit * (now - dayStart + 3600000) / 86400000));
}

// GET + SET of one small counter value, in the same atomic script as the
// protected operation. No separate database or duplicate financial register.
// Charges include this EVAL and internal commands, including a future commit
// reserved by begin. The response allowance includes JSON escaping on Redis.
export function budgetRequest(operation, keys, args, {
  lane, commands, responseExpression = 'false', responseCopies = 1,
  extraBytes = 0, before = '', guard = '', reserve = false, meterExpression = "redis.call('GET', meterKey)", payloadExpression = 'prior and string.len(cjson.encode(prior)) or 0', now = Date.now()
}) {
  const limits = STORAGE_LIMITS[lane];
  if (!limits) throw Error('storage_budget_lane_invalid');
  const day = new Date(now).toISOString().slice(0, 10);
  const index = args.length;
  const availableBytes = availableDailyAllowance(limits.bytes, now);
  const fullCommands = availableDailyAllowance(limits.commands, now);
  const availableCommands = lane === 'sources' && !reserve
    ? Math.max(0, fullCommands - SOURCE_REFRESH_COMMAND_RESERVE)
    : fullCommands;
  const script = `-- storage-budget-v1
local prior = ${responseExpression}
local payload = ${payloadExpression}
local charge = tonumber(ARGV[${index + 1}]) + payload * ${responseCopies}
local meterKey = KEYS[${keys.length + 1}]
local raw = ${meterExpression}
local meter = raw and cjson.decode(raw) or {}
local used = meter['${lane}'] or {bytes=0,commands=0}
${guard}
if used.bytes + charge > tonumber(ARGV[${index + 2}]) or used.commands + ${commands} > tonumber(ARGV[${index + 3}]) then
  return cjson.encode({denied=true,day=ARGV[${index + 4}],lane='${lane}',bytes=used.bytes,commands=used.commands,retryAfterSeconds=300})
end
used.bytes = used.bytes + charge
used.commands = used.commands + ${commands}
meter['${lane}'] = used
redis.call('SET', meterKey, cjson.encode(meter), 'EX', 7776000)
${before}
local value = (function() ${operation} end)()
return cjson.encode({value=value,budget={day=ARGV[${index + 4}],lane='${lane}',bytes=used.bytes,commands=used.commands,limitBytes=${limits.bytes},limitCommands=${limits.commands},chargedBytes=charge}})`;
  // All request bytes are counted, plus a generous allowance for response,
  // headers and small control calls. Fixed-width numeric slot avoids recursion.
  const parts = ['EVAL', script, keys.length + 1, ...keys, PREFIX + day, ...args, 0, availableBytes, availableCommands, day];
  parts[parts.length - 4] = Buffer.byteLength(JSON.stringify(parts)) + 4096 + extraBytes;
  return parts;
}

export const budgetKey = (now = Date.now()) => PREFIX + new Date(now).toISOString().slice(0, 10);

export function parseBudgetResult(result) {
  const value = JSON.parse(result);
  if (value.denied) {
    const error = Error('persistent_store_daily_budget_exhausted');
    error.budget = value;
    throw error;
  }
  return value;
}
