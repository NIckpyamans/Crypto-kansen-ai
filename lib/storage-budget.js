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
// Kleine vaste marge voor headers en kleine controles. De inhoud van iedere
// aanvraag en de verwachte respons worden daarnaast op hun werkelijke lengte
// gemeten, niet op een vaste schatting per taak.
export const REQUEST_OVERHEAD_BYTES = 1024;
// Optionele analyses hebben een eigen plafond binnen de papierlaag. De
// papierkern, minuut-hartslag en dagback-up kunnen daardoor nooit door een
// grote analyseopslag worden geblokkeerd.
export const COMPONENT_LIMITS = Object.freeze({
  paper: Object.freeze({
    heartbeat: 40000000,
    scan: 125000000,
    analysis: 40000000,
    backup: 10000000,
    other: 5000000
  }),
  sources: Object.freeze({
    context: 16000000,
    desk: 14000000,
    scan: 5000000,
    backup: 3000000,
    other: 2000000
  }),
  dashboard: Object.freeze({
    review: 10000000
  })
});
export const ROLLING_DAYS = 31;
export const ROLLING_BUDGET_KEY = 'crypto-kansen-ai:traffic:v1:rolling';
const PREFIX = 'crypto-kansen-ai:traffic:v1:';
// Metadata for the transport layer: command() uses this to replace the
// measured EVAL body length with the real EVALSHA body length before sending.
const requestMeta = new WeakMap();
export function budgetRequestMeta(parts) { return requestMeta.get(parts) || null; }
export function availableDailyAllowance(limit, now) {
  const dayStart = Math.floor(now / 86400000) * 86400000;
  // One hour of burst room; unused days never roll over into a spending spike.
  return Math.min(limit, Math.floor(limit * (now - dayStart + 3600000) / 86400000));
}

export function rollingCutoffDay(now = Date.now()) {
  return new Date(now - (ROLLING_DAYS - 1) * 86400000).toISOString().slice(0, 10);
}

// GET + SET of one small counter value, in the same atomic script as the
// protected operation. No separate database or duplicate financial register.
// Charges include this EVAL/EVALSHA and internal commands, including a future
// commit reserved by begin. The request body is measured after serialization;
// the response payload uses the exact stored value length where possible.
export function budgetRequest(operation, keys, args, {
  lane, commands, responseExpression = 'false', responseCopies = 1,
  extraBytes = 0, before = '', guard = '', reserve = false, reserveTtl = 0,
  meterExpression = "redis.call('GET', meterKey)",
  payloadExpression = 'prior and string.len(cjson.encode(prior)) or 0',
  component = 'other', now = Date.now()
}) {
  const limits = STORAGE_LIMITS[lane];
  if (!limits) throw Error('storage_budget_lane_invalid');
  const componentLimit = Number(COMPONENT_LIMITS[lane]?.[component] || 0);
  const day = new Date(now).toISOString().slice(0, 10);
  const index = args.length;
  const availableBytes = availableDailyAllowance(limits.bytes, now);
  const fullCommands = availableDailyAllowance(limits.commands, now);
  const reserveCommands = lane === 'sources' && !reserve ? SOURCE_REFRESH_COMMAND_RESERVE : 0;
  const activeReserveCommands = lane === 'sources' && !reserve ? SOURCE_REFRESH_COMMAND_COST : 0;
  const script = `-- storage-budget-v2 (v3 met rollend budget en onderdelen)
local prior = ${responseExpression}
local payload = ${payloadExpression}
local rollingKey = ARGV[${index + 1}]
local componentLimit = tonumber(ARGV[${index + 2}])
local component = ARGV[${index + 3}]
local cutoffDay = ARGV[${index + 4}]
local rollingLimit = tonumber(ARGV[${index + 5}])
local charge = tonumber(ARGV[${index + 6}]) + payload * ${responseCopies}
local meterKey = KEYS[${keys.length + 1}]
local raw = ${meterExpression}
local meter = raw and cjson.decode(raw) or {}
local used = meter['${lane}'] or {bytes=0,commands=0}
${guard}
local available = tonumber(ARGV[${index + 7}])
local fullCommands = tonumber(ARGV[${index + 8}])
local day = ARGV[${index + 9}]
local reserveCommands = tonumber(ARGV[${index + 10}])
local activeReserveCommands = tonumber(ARGV[${index + 11}])
local nowMs = tonumber(ARGV[${index + 12}])
local reserveTtl = tonumber(ARGV[${index + 13}])
local commandLimit = fullCommands
if reserveCommands > 0 then
  if tonumber(used.reserveUntil or 0) > nowMs then
    commandLimit = commandLimit - activeReserveCommands
  else
    commandLimit = commandLimit - reserveCommands
  end
end
local components = used.components or {}
local comp = components[component] or {bytes=0,commands=0,calls=0}
local rollingRaw = redis.call('GET', rollingKey)
local rolling = rollingRaw and cjson.decode(rollingRaw) or {}
rolling.days = rolling.days or {}
local function dayBytes(row)
  if type(row) == 'table' then return tonumber(row.bytes or 0) end
  return tonumber(row or 0)
end
for d, row in pairs(rolling.days) do
  if d < cutoffDay then rolling.days[d] = nil
  elseif type(row) == 'table' then rolling.days[d] = dayBytes(row) end
end
local todayBytes = dayBytes(rolling.days[day])
local priorRollingBytes = 0
for d, row in pairs(rolling.days) do
  if d ~= day then priorRollingBytes = priorRollingBytes + dayBytes(row) end
end
local rollingBytesAfter = priorRollingBytes + todayBytes + charge
local reason = nil
if used.bytes + charge > available then reason = 'daily_bytes'
elseif used.commands + ${commands} > commandLimit then reason = 'daily_commands'
elseif componentLimit > 0 and tonumber(comp.bytes or 0) + charge > componentLimit then reason = 'component_budget_exhausted'
elseif rollingBytesAfter > rollingLimit then reason = 'rolling_budget_exhausted' end
if reason then
  return cjson.encode({denied=true,day=day,lane='${lane}',component=component,reason=reason,bytes=used.bytes,commands=used.commands,componentBytes=tonumber(comp.bytes or 0),componentCommands=tonumber(comp.commands or 0),rollingBytes=rollingBytesAfter,rollingLimitBytes=rollingLimit,retryAfterSeconds=300})
end
used.bytes = used.bytes + charge
used.commands = used.commands + ${commands}
used.calls = tonumber(used.calls or 0) + 1
comp.bytes = tonumber(comp.bytes or 0) + charge
comp.commands = tonumber(comp.commands or 0) + ${commands}
comp.calls = tonumber(comp.calls or 0) + 1
components[component] = comp
used.components = components
${reserveTtl ? `used.reserveUntil = nowMs + reserveTtl * 1000` : ''}
meter['${lane}'] = used
-- The rolling ledger keeps only one byte number per day. Detailed per-lane
-- and per-component counters stay in the current day meter, so the rolling
-- value on the hot path stays small and bounded for 31 days.
rolling.days[day] = todayBytes + charge
rolling.totalBytes = rollingBytesAfter
rolling.updatedAt = nowMs
redis.call('SET', meterKey, cjson.encode(meter), 'EX', 7776000)
redis.call('SET', rollingKey, cjson.encode(rolling), 'EX', 7776000)
${before}
local value = (function() ${operation} end)()
return cjson.encode({value=value,budget={day=day,lane='${lane}',component=component,bytes=used.bytes,commands=used.commands,limitBytes=${limits.bytes},limitCommands=${limits.commands},componentLimitBytes=componentLimit,componentBytes=comp.bytes,componentCommands=comp.commands,componentCalls=comp.calls,averageComponentBytes=(comp.calls > 0 and comp.bytes / comp.calls or nil),rollingBytes=rollingBytesAfter,rollingLimitBytes=rollingLimit,payloadBytes=payload,chargedBytes=charge}})`;
  // All request bytes are counted, plus a small measured allowance for
  // headers and small control calls. Fixed-width numeric slot avoids recursion.
  const parts = ['EVAL', script, keys.length + 1, ...keys, PREFIX + day, ...args,
    ROLLING_BUDGET_KEY, componentLimit, component, rollingCutoffDay(now), MAX_31_DAY_BYTES,
    0, availableBytes, fullCommands, day, reserveCommands, activeReserveCommands, now, reserveTtl];
  // The request size is measured after serialization. Inserting the final
  // number can add a few digits; the second pass measures that final body.
  const baseIndex = parts.length - 8;
  let measured = Buffer.byteLength(JSON.stringify(parts)) + REQUEST_OVERHEAD_BYTES + extraBytes;
  parts[baseIndex] = measured;
  measured = Buffer.byteLength(JSON.stringify(parts)) + REQUEST_OVERHEAD_BYTES + extraBytes;
  parts[baseIndex] = measured;
  requestMeta.set(parts, { measuredIndex: baseIndex, fixedBytes: REQUEST_OVERHEAD_BYTES + extraBytes });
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
