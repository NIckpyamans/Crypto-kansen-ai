// Decimal bytes, deliberately below the provider's 10 GB/month allowance.
// A fixed daily ceiling also works when the provider's reset day is unknown.
export const STORAGE_LIMITS = Object.freeze({
  paper: { bytes: 220000000, commands: 13500 },
  sources: { bytes: 40000000, commands: 2000 },
  dashboard: { bytes: 10000000, commands: 500 }
});
export const DAILY_BYTES = 270000000;
export const MAX_31_DAY_BYTES = DAILY_BYTES * 31;
// Kleine vaste marge voor de eerstvolgende commit; grotere groei wordt via
// een aparte vooraf-reservering geboekt. Een grote vaste marge per minuut-
// oproep drukte het dagbudget onnodig op.
export const COMMIT_HEADROOM = 4096;
// Ruimte binnen de bestaande bronlaaglimiet voor de uurverversing: claim,
// context lezen en de twee contextwrites gebruiken samen ongeveer 16
// commando's. Zolang er geen actieve verversingsclaim is, houden gewone
// bronverzoeken 64 commando's vrij. Zodra de claim loopt, is de reserve weer
// open voor gewone lezingen en blijft alleen de eerstvolgende claimruimte
// vrij. Zo blokkeert een verversing de scans en REGIE niet een heel uur,
// zonder de daglimiet te verhogen.
export const SOURCE_REFRESH_COMMAND_COST = 16;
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
  extraBytes = 0, before = '', guard = '', reserve = false, reserveTtl = 0, meterExpression = "redis.call('GET', meterKey)", payloadExpression = 'prior and string.len(cjson.encode(prior)) or 0', now = Date.now()
}) {
  const limits = STORAGE_LIMITS[lane];
  if (!limits) throw Error('storage_budget_lane_invalid');
  const day = new Date(now).toISOString().slice(0, 10);
  const index = args.length;
  const availableBytes = availableDailyAllowance(limits.bytes, now);
  const fullCommands = availableDailyAllowance(limits.commands, now);
  const reserveCommands = lane === 'sources' && !reserve ? SOURCE_REFRESH_COMMAND_RESERVE : 0;
  const activeReserveCommands = lane === 'sources' && !reserve ? SOURCE_REFRESH_COMMAND_COST : 0;
  const script = `-- storage-budget-v2
local prior = ${responseExpression}
local payload = ${payloadExpression}
local charge = tonumber(ARGV[${index + 1}]) + payload * ${responseCopies}
local meterKey = KEYS[${keys.length + 1}]
local raw = ${meterExpression}
local meter = raw and cjson.decode(raw) or {}
local used = meter['${lane}'] or {bytes=0,commands=0}
${guard}
local commandLimit = tonumber(ARGV[${index + 3}])
if tonumber(ARGV[${index + 5}]) > 0 then
  if tonumber(used.reserveUntil or 0) > tonumber(ARGV[${index + 7}]) then
    commandLimit = commandLimit - tonumber(ARGV[${index + 6}])
  else
    commandLimit = commandLimit - tonumber(ARGV[${index + 5}])
  end
end
if used.bytes + charge > tonumber(ARGV[${index + 2}]) or used.commands + ${commands} > commandLimit then
  return cjson.encode({denied=true,day=ARGV[${index + 4}],lane='${lane}',bytes=used.bytes,commands=used.commands,retryAfterSeconds=300})
end
used.bytes = used.bytes + charge
used.commands = used.commands + ${commands}
${reserveTtl ? `used.reserveUntil = tonumber(ARGV[${index + 7}]) + tonumber(ARGV[${index + 8}]) * 1000` : ''}
meter['${lane}'] = used
redis.call('SET', meterKey, cjson.encode(meter), 'EX', 7776000)
${before}
local value = (function() ${operation} end)()
return cjson.encode({value=value,budget={day=ARGV[${index + 4}],lane='${lane}',bytes=used.bytes,commands=used.commands,limitBytes=${limits.bytes},limitCommands=${limits.commands},chargedBytes=charge}})`;
  // All request bytes are counted, plus a generous allowance for response,
  // headers and small control calls. Fixed-width numeric slot avoids recursion.
  const parts = ['EVAL', script, keys.length + 1, ...keys, PREFIX + day, ...args, 0, availableBytes, fullCommands, day, reserveCommands, activeReserveCommands, now, reserveTtl];
  parts[parts.length - 8] = Buffer.byteLength(JSON.stringify(parts)) + 4096 + extraBytes;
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
