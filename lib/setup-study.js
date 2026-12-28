// Observation only: this module has no order or ledger access.
import {
  PATTERN_VERSION, ROLLUP_VERSION, MIN_PATTERN_SAMPLES, MIN_COVERAGE_PCT, MIN_EDGE_PCT, MIN_COVERAGE_GAP_PCT,
  MIN_PATTERN_COINS, MIN_PATTERN_DAYS, PATH_TARGET_PCT, PATH_STOP_PCT, HORIZON_HOURS, SETUP_KEYS, PATTERN_KEYS, FRAME_KEYS,
  metricFor, buildEvidence, reviewFromEvidence, summarizeShadow, evidenceCardForItem,
  metricFromRollup, combineMetricParts, attachEvidence, adjustedZFor, matchedBaselineFor,
  newRollupCell, addRowToRollupCell, tagsForRow, SETUP_LABELS, PATTERN_LABELS,
  paceFor, negativeRegimesFor, applyRegimeConflict, TIMELY_MAX_DELAY_MS, isTimelyMeasurement,
  coinDayKey, COST_SCENARIOS_PCT, confirmationFor
} from "./pattern-evidence.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BAR = 5 * MINUTE;
export const MAX_ROWS = 120;
export const MAX_ARCHIVE = 720;
export const MAX_PENDING = 360;
export const MAX_SHADOW = 160;
export const MAX_ROLLUP_CELLS = 4000;
export const MAX_ROLLUP_BASELINE = 600;
export const MAX_ROLLUP_COIN_BASELINE = 8000;
export const MAX_ROLLUP_CONFIRMATIONS = 4000;
export const ROLLUP_RETENTION_DAYS = 180;
export const HORIZONS = HORIZON_HOURS;
const FEE = 0.005; // Same model as the existing paper research, not a quoted rate.
const PATH_WINDOW_MS = 72 * HOUR;
// Drie uur hertimevenster: een gemiste peiling wordt bij een latere scan
// opnieuw opgehaald en de vertraging wordt vastgelegd. Daarna blijft de
// horizon leeg.
export const HORIZON_GRACE_MS = 3 * HOUR;
const SHADOW_HORIZONS = Object.freeze([1, 4, 24]);
const localTime = new Intl.DateTimeFormat('nl-NL', {timeZone:'Europe/Amsterdam', hour:'2-digit', hourCycle:'h23'});
export const SETUPS = SETUP_KEYS;
export const PATTERNS = PATTERN_KEYS;
export const BLOCKS = ['00–06','06–12','12–18','18–24'];
export const TIMEFRAMES = Object.freeze([
  { key: '5m', ms: BAR, tech: 'fiveMinute', higher: ['fifteenMinute', 'oneHour'] },
  { key: '15m', ms: 15 * MINUTE, tech: 'fifteenMinute', higher: ['oneHour', 'fourHour'] },
  { key: '1u', ms: HOUR, tech: 'oneHour', higher: ['fourHour', 'oneDay'] },
  { key: '4u', ms: 4 * HOUR, tech: 'fourHour', higher: ['oneDay'] }
]);
const FRAME_BY_KEY = Object.fromEntries(TIMEFRAMES.map((frame) => [frame.key, frame]));
const PATTERN_FRAME_KEYS = FRAME_KEYS;

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const mean = xs => xs.reduce((sum,x)=>sum+x,0)/xs.length;
const round = (value, digits = 4) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const compareRows = (a, b) => (Number(a?.at) || 0) - (Number(b?.at) || 0)
  || (Number(a?.closedAt) || 0) - (Number(b?.closedAt) || 0)
  || String(a?.symbol || '').localeCompare(String(b?.symbol || ''))
  || String(a?.id || '').localeCompare(String(b?.id || ''));
const rowKey = (row) => row?.id || `${row?.symbol || ''}|${row?.closedAt ?? row?.at ?? ''}|${row?.primaryFrame || '5m'}`;

function validBars(raw, ms, now, need = 21) {
  const cs = (raw || []).filter(c => c.timestamp + ms <= now).slice(-need);
  const x = cs.at(-1), y = cs.at(-2), z = cs.at(-3);
  if (cs.length < need || now - x.timestamp - ms >= ms ||
      cs.some((c, i) => !['timestamp','low','high','open','close','volume'].every(k => Number.isFinite(c[k])) ||
        !(c.low > 0 && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close) && c.volume > 0) ||
        (i > 0 && c.timestamp - cs[i - 1].timestamp !== ms))) return null;
  return { cs, x, y, z };
}

function frameSignal({ cs, x, y, z }, ms, technical, frame) {
  const prev = cs.slice(0, -1);
  const level = Math.max(...prev.map(c => c.high));
  const avg = mean(prev.map(c => c.close));
  const sigma = Math.sqrt(mean(prev.map(c => (c.close - avg) ** 2)));
  const volumeRatio = x.volume / mean(prev.map(c => c.volume));
  const up = x.close > x.open, body = Math.abs(x.close - x.open);
  const current = technical?.[frame.tech];
  const higher = (frame.higher || []).map((key) => technical?.[key]).filter(Boolean);
  const trend = Boolean(current?.available && current.ema20 > current.ema50 && x.close >= current.ema20 &&
    higher.length > 0 && higher.every((row) => row.available && row.ema20 > row.ema50));
  const flatFrame = frame.key === '5m' ? technical?.fifteenMinute : current;
  const flat = Boolean(flatFrame?.available && flatFrame.ema50 > 0 && Math.abs(flatFrame.ema20 / flatFrame.ema50 - 1) < 0.004);
  const setups = {
    trendFollowing: trend,
    breakout: x.close >= level * 1.001 && volumeRatio >= 1.5,
    pullback: Boolean(trend && current?.retest && up),
    meanReversion: flat && sigma > 0 && y.close < avg - 1.5 * sigma && x.close > y.close && up && x.close < avg,
    momentum: cs.at(-4) !== undefined && x.close / cs.at(-4).close >= 1.008 && volumeRatio >= 1.5 && up
  };
  const patterns = {
    hammer: up && body > 0 && x.high - x.close <= body / 2 && x.open - x.low >= 2 * body && x.close < cs.at(-5).close,
    bullishEngulfing: up && y.close < y.open && x.open <= y.close && x.close >= y.open && body > y.open - y.close,
    bearishEngulfing: x.close < x.open && y.close > y.open && x.open >= y.close && x.close <= y.open && body > y.close - y.open,
    threeInsideUp: z.close < z.open && y.close > y.open && y.open > z.close && y.close < z.open && up && x.close > z.open
  };
  const activeSetups = SETUPS.filter(k => setups[k]);
  const activePatterns = PATTERNS.filter(k => patterns[k]);
  if (!activeSetups.length && !activePatterns.length) return null;
  return { closedAt: x.timestamp + ms, setups: activeSetups, patterns: activePatterns, volumeRatio };
}

export function classifySetups(raw, technical, now) {
  const parsed = validBars(raw, BAR, now, 21);
  if (!parsed) return null;
  return frameSignal(parsed, BAR, technical, FRAME_BY_KEY['5m']);
}

// Zelfde kaarsregels per timeframe. 5m blijft leidend voor de bestaande
// papercontrole; 15m, 1u en 4u leveren patronen en samenloop als aanvulling.
// Ontbreekt 5m, dan mogen de hogere timeframes de lezing overnemen.
export function classifyTimeframes(candles, technical, now) {
  const rawByFrame = candles && typeof candles === 'object' ? candles : { fiveMinute: candles };
  const frames = {};
  for (const frame of TIMEFRAMES) {
    const parsed = validBars(rawByFrame[frame.tech] || rawByFrame[frame.key], frame.ms, now, 21);
    if (!parsed) continue;
    const signal = frameSignal(parsed, frame.ms, technical, frame);
    if (signal) frames[frame.key] = signal;
  }
  const ordered = TIMEFRAMES.map((frame) => frame.key).filter((key) => frames[key]);
  if (!ordered.length) return null;
  const primaryKey = frames['5m'] ? '5m' : ordered[0];
  const primary = frames[primaryKey];
  const union = (field, allowed) => [...new Set(ordered.flatMap((key) => frames[key][field] || []))]
    .filter((key) => allowed.includes(key));
  const setups = union('setups', SETUPS);
  const patterns = union('patterns', PATTERNS);
  const confluence = [
    ...setups.map((key) => ({ kind: 'setup', key, frames: ordered.filter((frame) => frames[frame].setups.includes(key)) })),
    ...patterns.map((key) => ({ kind: 'pattern', key, frames: ordered.filter((frame) => frames[frame].patterns.includes(key)) }))
  ].filter((row) => row.frames.length >= 2);
  const emaBreakFrames = ['5m', '15m', '1u', '4u'].filter((key) => {
    const frame = FRAME_BY_KEY[key];
    const row = technical?.[frame.tech];
    return row?.available && Number.isFinite(row.close) && Number.isFinite(row.ema20) && row.close < row.ema20;
  });
  if (technical?.oneDay?.available && Number.isFinite(technical.oneDay.close) && Number.isFinite(technical.oneDay.ema20) &&
      technical.oneDay.close < technical.oneDay.ema20) emaBreakFrames.push('1d');
  const bearishEngulfingFrames = ordered.filter((key) => frames[key].patterns.includes('bearishEngulfing'));
  return {
    closedAt: primary.closedAt, setups, patterns,
    volumeRatio: primary.volumeRatio || 0,
    primaryFrame: primaryKey,
    fallback: primaryKey !== '5m' ? { used: true, frame: primaryKey, missing: ['5m'] } : { used: false, frame: null, missing: [] },
    frames: Object.fromEntries(ordered.map((key) => [key, { closedAt: frames[key].closedAt,
      setups: frames[key].setups, patterns: frames[key].patterns, volumeRatio: Math.round(frames[key].volumeRatio * 100) / 100 }])),
    frameSignals: ordered.map((key) => ({ frame: key, setups: frames[key].setups, patterns: frames[key].patterns })),
    confluence,
    bearish: bearishEngulfingFrames.length > 0,
    bearishFrames: bearishEngulfingFrames,
    emaBreak: emaBreakFrames.length > 0,
    emaBreakFrames
  };
}

function fresh(q, now) {
  return Number.isFinite(q?.at) && q.at <= now && now - q.at <= 90_000 &&
    Number.isFinite(q.ask) && Number.isFinite(q.bid) && q.bid > 0 && q.ask >= q.bid;
}

function asQuote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return Number.isFinite(raw.at) ? raw : Number.isFinite(raw.timestamp) ? { ...raw, at: raw.timestamp } : raw;
}

function quoteOf(quotes, symbol) {
  if (!quotes) return null;
  const raw = typeof quotes.get === 'function' ? quotes.get(symbol) : quotes[symbol];
  return asQuote(raw);
}

function quoteForMarket(market, symbol, tracked) {
  return quoteOf(market?.quotes, symbol) || asQuote(tracked?.quote) || asQuote(tracked?.candidate?.quote) || null;
}

const primaryBarMs = (signal) => FRAME_BY_KEY[signal?.primaryFrame]?.ms || BAR;
const netPct = (ask, bid) => 100 * (bid * (1 - FEE) / (ask * (1 + FEE)) - 1);
const pathMovePct = (ask, bid) => 100 * (bid / ask - 1);

function newPath(now) {
  return { samples: 0, mfePct: null, maePct: null, mfeMs: null, maeMs: null,
    targetMs: null, stopMs: null, firstBarrier: null, lastQuoteAt: null, lastAt: now, done: false,
    targetPct: PATH_TARGET_PCT, stopPct: PATH_STOP_PCT };
}

function newRulePath(plan, ask, now) {
  if (!plan || typeof plan !== 'object' || !(ask > 0)) return null;
  const stop = Number(plan.stop), target = Number(plan.target);
  if (!(stop > 0) || !(target > stop) || plan.valid === false) return null;
  return { active: true, target: round(target, 8), stop: round(stop, 8), source: plan.source || null,
    samples: 0, mfeNetPct: null, maeNetPct: null, targetMs: null, stopMs: null, firstBarrier: null,
    targetNetPct: null, stopNetPct: null, lastQuoteAt: null, lastAt: now, done: false };
}

// Hoogste en laagste beweging sinds instap, tijd tot +2%/-1% en welke grens
// eerst kwam. `path` blijft de vaste +2%/-1% bruto benchmark. `rulePath` volgt
// het echte paperbotplan (stop en doel) en meet de uitkomst netto na kosten.
function samplePath(row, quote, now) {
  if (!(row.ask > 0) || !Number.isFinite(row.at)) return;
  if (!row.path) row.path = newPath(row.at);
  const path = row.path;
  const rulePath = row.rulePath && row.rulePath.active ? row.rulePath : null;
  const expired = now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS;
  if (expired) { path.done = true; if (rulePath) rulePath.done = true; return; }
  if (path.done && (!rulePath || rulePath.done)) return;
  const newer = fresh(quote, now) && (!Number.isFinite(path.lastQuoteAt) || quote.at > path.lastQuoteAt);
  if (newer) {
    const move = pathMovePct(row.ask, quote.bid);
    const netMove = netPct(row.ask, quote.bid);
    const ms = Math.max(0, now - row.at);
    if (!path.done) {
      path.samples = (path.samples || 0) + 1;
      path.lastQuoteAt = quote.at;
      path.lastAt = now;
      if (!Number.isFinite(path.mfePct) || move > path.mfePct) { path.mfePct = round(move, 4); path.mfeMs = ms; }
      if (!Number.isFinite(path.maePct) || move < path.maePct) { path.maePct = round(move, 4); path.maeMs = ms; }
      const hitTarget = move >= (path.targetPct ?? PATH_TARGET_PCT);
      const hitStop = move <= (path.stopPct ?? PATH_STOP_PCT);
      if (hitTarget && path.targetMs == null) path.targetMs = ms;
      if (hitStop && path.stopMs == null) path.stopMs = ms;
      if (!path.firstBarrier) {
        if (hitTarget && hitStop) path.firstBarrier = 'both';
        else if (hitTarget) path.firstBarrier = 'target';
        else if (hitStop) path.firstBarrier = 'stop';
      }
    }
    if (rulePath && !rulePath.done) {
      rulePath.samples = (rulePath.samples || 0) + 1;
      rulePath.lastQuoteAt = quote.at;
      rulePath.lastAt = now;
      if (!Number.isFinite(rulePath.mfeNetPct) || netMove > rulePath.mfeNetPct) rulePath.mfeNetPct = round(netMove, 4);
      if (!Number.isFinite(rulePath.maeNetPct) || netMove < rulePath.maeNetPct) rulePath.maeNetPct = round(netMove, 4);
      const hitTarget = quote.bid >= rulePath.target;
      const hitStop = quote.bid <= rulePath.stop;
      if (hitTarget && rulePath.targetMs == null) rulePath.targetMs = ms;
      if (hitStop && rulePath.stopMs == null) rulePath.stopMs = ms;
      if (!rulePath.firstBarrier) {
        if (hitTarget && hitStop) rulePath.firstBarrier = 'both';
        else if (hitTarget) rulePath.firstBarrier = 'target';
        else if (hitStop) rulePath.firstBarrier = 'stop';
      }
      if (hitTarget && ['target', 'both'].includes(rulePath.firstBarrier) && rulePath.targetNetPct == null) {
        rulePath.targetNetPct = round(netMove, 4);
      }
      if (hitStop && ['stop', 'both'].includes(rulePath.firstBarrier) && rulePath.stopNetPct == null) {
        rulePath.stopNetPct = round(netMove, 4);
      }
    }
  }
  if (expired) { path.done = true; if (rulePath) rulePath.done = true; }
}

function measureRow(row, market, now) {
  for (const horizon of HORIZONS) {
    const key = 'h' + horizon, due = row.at + horizon * HOUR;
    if (row[key] !== undefined || now < due) continue;
    const quote = quoteOf(market?.quotes, row.symbol);
    if (fresh(quote, now) && quote.at >= due) {
      row[key] = netPct(row.ask, quote.bid);
      row.gross ||= {};
      row.gross[key] = pathMovePct(row.ask, quote.bid);
      row.quoteDelays ||= {};
      row.quoteDelays[key] = Math.max(0, Math.round(quote.at - due));
      continue;
    }
    if (now > due + HORIZON_GRACE_MS) {
      row[key] = null;
      row.misses = (Number(row.misses) || 0) + 1;
    }
  }
}

function resolvedRow(row, now) {
  return HORIZONS.every((horizon) => row['h' + horizon] !== undefined)
    && (!row.path || row.path.done === true || now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS)
    && (!row.rulePath || row.rulePath.done === true || now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS);
}

function compactRow(row) {
  const keys = ['id', 'version', 'patternVersion', 'symbol', 'at', 'closedAt', 'ask', 'setups', 'patterns', 'primaryFrame',
    'frames', 'confluence', 'bearish', 'emaBreak', 'regime', 'ruleGroup', 'block', 'fallback', 'h1', 'h4',
    'h24', 'h72', 'gross', 'misses', 'quoteDelays', 'path', 'rulePath', 'plan'];
  const kept = {};
  for (const key of keys) if (row[key] !== undefined) kept[key] = row[key];
  return kept;
}

function updateShadowOutcomes(shadow, market, now) {
  for (const row of shadow) {
    for (const horizon of SHADOW_HORIZONS) {
      const key = 's' + horizon, due = row.at + horizon * HOUR;
      if (row[key] !== undefined || now < due) continue;
      const quote = quoteOf(market?.quotes, row.symbol);
      if (fresh(quote, now) && quote.at >= due) row[key] = netPct(row.ask, quote.bid);
      else if (now > due + HORIZON_GRACE_MS) {
        row[key] = null;
        row.misses = (Number(row.misses) || 0) + 1;
      }
    }
  }
}

function shadowCardForSignal(signal, snapshot, regime) {
  return evidenceCardForItem({ patterns: signal.patterns || [], setups: signal.setups || [],
    confluence: signal.confluence || [], primaryFrame: signal.primaryFrame || '5m',
    fallback: signal.fallback || null, marketContext: { regime } }, snapshot);
}

// Legt per kans een schaduwbeslissing vast: de officiële papierbotstatus
// (koopklaar, wachten of geen kandidaat) tegenover een variant die
// patroonbewijs zwaarder of lichter weegt. Elke kans wordt vastgelegd, ook als
// beide beslissingen gelijk zijn, zodat paren op dezelfde munt en hetzelfde
// moment vergeleken kunnen worden. Alleen observatie; er wordt niets uitgevoerd.
function recordShadowAdvice(study, { market, sources, snapshot, at }) {
  const shadow = study.shadow;
  const recentFor = (symbol) => shadow.some((row) => row.symbol === symbol && at - row.at < 4 * HOUR);
  for (const [symbol, source] of sources) {
    if (recentFor(symbol)) continue;
    const signal = source.signal;
    const quote = quoteForMarket(market, symbol, source.tracked);
    if (!signal || !fresh(quote, at) || signal.closedAt > at || at - signal.closedAt >= primaryBarMs(signal)) continue;
    const candidate = source.candidate || null;
    const tech = candidate?.technical || source.tracked?.technical || {};
    const regime = market.regime || 'unknown';
    const card = shadowCardForSignal(signal, snapshot, regime);
    const official = candidate ? (candidate.confirmed ? 'KOOP' : 'WACHT') : 'GEEN';
    const weakEvidence = card && (card.status === 'negative'
      || (Number.isFinite(card.edgePct) && card.edgePct < 0 && !['insufficient', 'low-coverage'].includes(card.status)));
    const negative = signal.bearish === true || signal.emaBreak === true || weakEvidence;
    const promising = card?.status === 'promising' && card.samples >= MIN_PATTERN_SAMPLES && Number(card.edgePct) > 0;
    const eligible = candidate
      ? candidate.baselineConfirmed === true || Boolean(tech.aligned && tech.structure && tech.volumeConfirmed)
      : Boolean(tech.aligned && tech.structure && tech.volumeConfirmed);
    let decision = official;
    if (official === 'KOOP' && negative) decision = 'WACHT';
    if (official !== 'KOOP' && eligible && promising && !negative && !candidate?.verticalMove) decision = 'KOOP';
    // Vooraf vaste varianten naast elkaar, zodat de vergelijking niet pas
    // begint wanneer iemand een variant kiest.
    const strict = official === 'KOOP' && negative ? 'WACHT' : official;
    const evidenceGate = promising && eligible && !negative && !candidate?.verticalMove
      ? 'KOOP'
      : official === 'KOOP' && (!promising || negative) ? 'WACHT' : official;
    shadow.push({ id: `${symbol}|${signal.closedAt}|shadow`, symbol, at, ask: quote.ask,
      official, shadow: decision, variants: { strict, loose: decision, evidenceGate },
      status: card?.status || 'insufficient', samples: card?.samples || 0,
      edgePct: card?.edgePct ?? null, basis: card?.label || null, regime, paired: true });
  }
  if (shadow.length > MAX_SHADOW) shadow.splice(0, shadow.length - MAX_SHADOW);
}

// True zolang er nog rijen openstaan voor een horizon- of padmeting. De
// cron gebruikt dit om ook bij een overgeslagen analyseronde door te meten.
export function hasOpenSetupRows(study, now = Date.now()) {
  if (!study || typeof study !== 'object') return false;
  const rows = [...(study.observations || []), ...(study.pending || [])];
  return rows.some((row) => {
    if (!row || typeof row !== 'object') return false;
    const baseAt = Number(row.at) || 0;
    if (!baseAt || now >= baseAt + 72 * HOUR + HORIZON_GRACE_MS) return false;
    if (HORIZONS.some((horizon) => row['h' + horizon] === undefined)) return true;
    if (row.path && row.path.done !== true) return true;
    return Boolean(row.rulePath && row.rulePath.done !== true);
  });
}

export function updateSetupStudy(study, market, now) {
  const validScan = market?.health?.scanMode === 'market' && market.health.entryReady === true;
  if (!study && !validScan) return null;
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  study ||= { version: 2, since: at, observations: [], archive: [], pending: [], shadow: [] };
  study.version = 2;
  const previousPatternVersion = study.patternVersion;
  if (previousPatternVersion && previousPatternVersion !== PATTERN_VERSION) {
    // Nieuwe patroonregels krijgen een schone meetbasis; oude rijen blijven
    // alleen zichtbaar in de ruwe tabel en tellen niet mee als bewijs.
    study.patternBaselineAt = at;
    study.rollups = null;
  }
  study.patternVersion = PATTERN_VERSION;
  study.since ||= at;
  const archive = Array.isArray(study.archive) ? study.archive : [];
  const pendingRows = Array.isArray(study.pending) ? study.pending : [];
  const recentRows = Array.isArray(study.observations) ? study.observations : [];
  const shadow = Array.isArray(study.shadow) ? study.shadow : [];
  study.archive = archive;
  study.pending = pendingRows;
  study.shadow = shadow;

  // Actieve rijen: recente observaties plus oudere rijen die nog op hun
  // 24u/72u-uitkomst en pad wachten. Ze overleven de 120-rijgrens.
  // Pending en recent zijn ons eigen, gescheiden deel van dezelfde rij; een
  // rij staat nooit in beide. Bewaar bestaande historische rijen daarom
  // één-op-één, ook als oude tests dezelfde id kopiëren.
  const active = [...pendingRows, ...recentRows].filter((row) => row && typeof row === 'object').sort(compareRows);
  for (const row of active) {
    samplePath(row, quoteOf(market?.quotes, row.symbol), at);
    measureRow(row, market, at);
  }

  const buckets = new Map();
  const remember = (row) => {
    if (!row?.symbol) return;
    const bucket = buckets.get(row.symbol) || { closed: new Set(), latestAt: 0 };
    if (Number.isFinite(row.closedAt)) bucket.closed.add(row.closedAt);
    if (Number.isFinite(row.at)) bucket.latestAt = Math.max(bucket.latestAt, row.at);
    buckets.set(row.symbol, bucket);
  };
  for (const row of [...archive, ...active]) remember(row);

  let sources = new Map();
  if (validScan) {
    const hour = Number(localTime.format(new Date(at)));
    const tracked = market.tracked && typeof market.tracked === 'object' ? market.tracked : {};
    sources = new Map();
    for (const [symbol, data] of Object.entries(tracked)) {
      if (data?.setupStudy) sources.set(symbol, { signal: data.setupStudy, tracked: data, candidate: null });
    }
    // De top-3 kandidaten van de paperbot houden voorrang; alle overige
    // gevolgde munten leveren ook patronen aan de prospectieve meting.
    for (const candidate of (market.candidates || []).slice(0, 3)) {
      if (candidate.setupStudy) sources.set(candidate.symbol, { signal: candidate.setupStudy,
        tracked: tracked[candidate.symbol] || null, candidate });
    }
    for (const [symbol, source] of sources) {
      const signal = source.signal;
      const quote = quoteForMarket(market, symbol, source.tracked);
      if (!fresh(quote, at)) continue;
      const bucket = buckets.get(symbol);
      if (!signal || signal.closedAt > at || at - signal.closedAt >= primaryBarMs(signal)
          || bucket?.closed?.has(signal.closedAt) || (bucket && at - bucket.latestAt < 12 * HOUR)) continue;
      const candidate = source.candidate;
      const liquid = candidate ? Boolean(candidate.liquid) : validScan;
      if (candidate && (!liquid || candidate.verticalMove || candidate.externalCheck?.status === 'divergent')) continue;
      const sourcePlan = candidate?.plan || source.tracked?.plan || null;
      const plan = sourcePlan && typeof sourcePlan === 'object' ? {
        entry: Number(sourcePlan.entry ?? sourcePlan.entryPrice), stop: Number(sourcePlan.stop ?? sourcePlan.stopPrice),
        target: Number(sourcePlan.target ?? sourcePlan.targetPrice), valid: sourcePlan.valid === true || sourcePlan.valid === undefined,
        source: sourcePlan.source || (candidate ? 'paperbot-kandidaat' : 'gevolgd')
      } : null;
      const row = {
        id: `${symbol}|${signal.closedAt}|${signal.primaryFrame || '5m'}`, version: 2, patternVersion: PATTERN_VERSION,
        symbol, at, closedAt: signal.closedAt, ask: quote.ask,
        setups: signal.setups || [], patterns: signal.patterns || [],
        primaryFrame: signal.primaryFrame || '5m',
        frames: signal.frameSignals || [{ frame: signal.primaryFrame || '5m', setups: signal.setups || [], patterns: signal.patterns || [] }],
        confluence: signal.confluence || [],
        bearish: signal.bearish === true, emaBreak: signal.emaBreak === true,
        regime: market.regime || 'unknown',
        ruleGroup: candidate ? (candidate.baselineConfirmed ? (candidate.confirmed ? 'allowed' : 'blocked') : null) : null,
        block: BLOCKS[Math.floor(hour / 6)],
        fallback: signal.fallback?.used ? signal.fallback.frame : null,
        path: newPath(at), rulePath: newRulePath(plan, quote.ask, at), plan, misses: 0
      };
      active.push(row);
      remember(row);
      samplePath(row, quote, at);
    }
  }

  active.sort(compareRows);
  const recentNext = active.slice(-MAX_ROWS);
  const older = active.slice(0, Math.max(0, active.length - recentNext.length));
  const pendingNext = [];
  const archiveAdd = [];
  for (const row of older) {
    if (resolvedRow(row, at)) archiveAdd.push(compactRow(row));
    else pendingNext.push(row);
  }
  if (pendingNext.length > MAX_PENDING) {
    const dropped = pendingNext.length - MAX_PENDING;
    study.droppedPending = (Number(study.droppedPending) || 0) + dropped;
    pendingNext.splice(0, dropped);
  }
  const archiveMap = new Map();
  for (const row of archive) archiveMap.set(rowKey(row), row);
  for (const row of archiveAdd) archiveMap.set(rowKey(row), row);
  let archiveNext = [...archiveMap.values()].sort(compareRows);
  if (archiveNext.length > MAX_ARCHIVE) {
    const evicted = archiveNext.slice(0, archiveNext.length - MAX_ARCHIVE);
    addEvictedRowsToRollups(study, evicted, at);
    study.archiveDropped = (Number(study.archiveDropped) || 0) + evicted.length;
    archiveNext = archiveNext.slice(-MAX_ARCHIVE);
  }
  study.observations = recentNext;
  study.pending = pendingNext;
  study.archive = archiveNext;
  study.updatedAt = at;

  const previousReview = study.review || null;
  const snapshot = setupStudySummary(study);
  updateShadowOutcomes(shadow, market, at);
  if (validScan) recordShadowAdvice(study, { market, sources, snapshot, at });
  if (shadow.length > MAX_SHADOW) shadow.splice(0, shadow.length - MAX_SHADOW);
  const review = snapshot?.review || reviewFromEvidence({});
  const driftItems = [...(review.drift?.items || [])];
  const currentCoverage = snapshot?.coverage?.coverage72Pct;
  const previousCoverage = previousReview?.coverage72Pct;
  if (Number.isFinite(currentCoverage) && Number.isFinite(previousCoverage)
      && currentCoverage <= previousCoverage - 10 && !driftItems.some((item) => item.kind === 'coverage')) {
    driftItems.unshift({ id: 'coverage:daling', label: 'dekking 72u daalt', kind: 'coverage',
      detail: `${previousCoverage.toFixed(1)}% naar ${currentCoverage.toFixed(1)}%`, deltaPct: currentCoverage - previousCoverage, samples: 0 });
  }
  study.review = { version: PATTERN_VERSION, at, readyCount: review.readyCount,
    readyGroups: review.readyGroups.slice(0, 8), next: review.next || null,
    attention: review.attention ? { count: review.attention.count,
      items: (review.attention.items || []).slice(0, 8) } : { count: 0, items: [] },
    drift: { count: driftItems.length, items: driftItems.slice(0, 5), thresholdPct: review.drift?.thresholdPct ?? 0.5 },
    coverage72Pct: Number.isFinite(currentCoverage) ? currentCoverage : null };
  return study;
}

// Alleen-lezen hulpfuncties voor de compacte dagrollups.
const DAY = 24 * HOUR;
const dayKeyOf = (at) => new Date(at).toISOString().slice(0, 10);
const dayStartOf = (at) => Date.parse(`${dayKeyOf(at)}T00:00:00Z`);
const emptyRollups = () => ({ version: ROLLUP_VERSION, rows: 0, cells: {}, baseline: {}, coinBaseline: {}, confirmations: {} });

function normalizeRollups(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  // Een nieuwe rollupversie begint schoon; oude dagcellen missen munten-,
  // cluster- en bevestigingstellingen en mogen niet als bevestigd bewijs meetellen.
  if (Number(source.version) !== ROLLUP_VERSION) return emptyRollups();
  const confirmations = {};
  for (const [id, row] of Object.entries(source.confirmations && typeof source.confirmations === 'object' ? source.confirmations : {})) {
    if (!row || typeof row !== 'object') continue;
    confirmations[id] = {
      discoveryN: Math.max(0, Math.floor(Number(row.discoveryN) || 0)),
      discoverySum: Number(row.discoverySum) || 0,
      laterN: Math.max(0, Math.floor(Number(row.laterN) || 0)),
      laterSum: Number(row.laterSum) || 0,
      firstSignalAt: Number.isFinite(Number(row.firstSignalAt)) ? Number(row.firstSignalAt) : null,
      at: Number(row.at) || 0
    };
  }
  return { version: ROLLUP_VERSION, rows: Math.max(0, Math.floor(Number(source.rows) || 0)),
    cells: source.cells && typeof source.cells === 'object' && !Array.isArray(source.cells) ? { ...source.cells } : {},
    baseline: source.baseline && typeof source.baseline === 'object' && !Array.isArray(source.baseline) ? { ...source.baseline } : {},
    coinBaseline: source.coinBaseline && typeof source.coinBaseline === 'object' && !Array.isArray(source.coinBaseline) ? { ...source.coinBaseline } : {},
    confirmations };
}

function addToConfirmation(rollups, id, row, at) {
  if (!isNum(row?.h4) || !isTimelyMeasurement(row, 4)) return;
  const state = rollups.confirmations[id] ||= { discoveryN: 0, discoverySum: 0, laterN: 0,
    laterSum: 0, firstSignalAt: row.at ?? null, at };
  if (state.discoveryN < MIN_PATTERN_SAMPLES) {
    state.discoveryN += 1; state.discoverySum += row.h4;
    if (!Number.isFinite(Number(state.firstSignalAt))) state.firstSignalAt = row.at ?? null;
  } else { state.laterN += 1; state.laterSum += row.h4; }
  state.at = Math.max(Number(state.at) || 0, Number(row.at) || 0);
}

function pruneRollupMap(map, max, at) {
  const cutoff = at - ROLLUP_RETENTION_DAYS * DAY;
  const kept = Object.entries(map || {}).filter(([, cell]) => cell && Number(cell.at) >= cutoff)
    .sort((a, b) => (Number(a[1].at) || 0) - (Number(b[1].at) || 0));
  return Object.fromEntries(kept.slice(-max));
}

function addEvictedRowsToRollups(study, rows, at) {
  if (!rows?.length) return;
  const rollups = normalizeRollups(study.rollups);
  for (const row of rows) {
    if (!row || !Number.isFinite(row.at)) continue;
    rollups.rows++;
    const day = dayKeyOf(row.at), dayAt = dayStartOf(row.at), regime = row.regime || 'unknown';
    const baseKey = `${day}|${regime}`;
    const baseCell = rollups.baseline[baseKey] ||= newRollupCell(baseKey, {}, day, dayAt, regime);
    addRowToRollupCell(baseCell, row);
    if (row.symbol) {
      const coinKey = `${row.symbol}|${day}|${regime}`;
      const coinCell = rollups.coinBaseline[coinKey] ||= newRollupCell(row.symbol, {}, day, dayAt, regime);
      addRowToRollupCell(coinCell, row);
    }
    for (const tag of tagsForRow(row)) {
      const key = `${tag.id}|${day}|${regime}`;
      const cell = rollups.cells[key] ||= newRollupCell(tag.id, tag, day, dayAt, regime);
      addRowToRollupCell(cell, row);
      addToConfirmation(rollups, tag.id, row, at);
    }
  }
  rollups.cells = pruneRollupMap(rollups.cells, MAX_ROLLUP_CELLS, at);
  rollups.baseline = pruneRollupMap(rollups.baseline, MAX_ROLLUP_BASELINE, at);
  rollups.coinBaseline = pruneRollupMap(rollups.coinBaseline, MAX_ROLLUP_COIN_BASELINE, at);
  rollups.confirmations = pruneRollupMap(rollups.confirmations, MAX_ROLLUP_CONFIRMATIONS, at);
  study.rollups = rollups;
}

function uniqueRows(study) {
  const seen = new Set();
  const rows = [];
  for (const row of [...(study.archive || []), ...(study.pending || []), ...(study.observations || [])]) {
    if (!row || typeof row !== 'object') continue;
    if (row.id) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
    }
    rows.push(row);
  }
  return rows.sort(compareRows);
}

function labelForMeta(meta) {
  const prefix = meta?.fallback ? 'terugval ' : '';
  if (meta?.kind === 'bearish') return 'bearish patroon';
  if (meta?.kind === 'emaBreak') return 'EMA-breuk';
  const name = SETUP_LABELS[meta?.key] || PATTERN_LABELS[meta?.key] || meta?.key || 'groep';
  if (meta?.kind === 'confluence') return `${prefix}${name} samenloop ${(meta.frames || []).join('+')}`;
  return `${prefix}${name}${meta?.frame ? ` ${meta.frame}` : ' alle frames'}`;
}

function rollupBaselineFor(rollups, horizon) {
  const cells = Object.values(rollups?.baseline || {}).filter(Boolean);
  if (!cells.length) return null;
  return combineMetricParts(cells.map((cell) => metricFromRollup(cell, horizon)));
}

// Basislijn per munt en dag: dezelfde munt, dezelfde periode. Dus niet alleen
// het marktregime, maar ook de muntkeuze van het patroon wordt geneutraliseerd.
function rawCoinDayBaseline(rows, asOf) {
  const groups = new Map();
  for (const row of rows || []) {
    const key = coinDayKey(row);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(row); groups.set(key, list);
  }
  return Object.fromEntries([...groups.entries()].map(([key, group]) =>
    [key, Object.fromEntries(HORIZONS.map((horizon) => [horizon, metricFor(group, horizon, asOf)]))]));
}

function rollupCoinDayBaseline(rollups) {
  const cells = Object.values(rollups?.coinBaseline || {}).filter(Boolean);
  const groups = new Map();
  for (const cell of cells) {
    const coin = Array.isArray(cell.coins) && cell.coins[0] ? cell.coins[0] : String(cell.id || '').split('|')[0];
    if (!coin || !cell.day) continue;
    const key = `${coin}|${cell.day}`;
    const list = groups.get(key) || [];
    list.push(cell); groups.set(key, list);
  }
  return Object.fromEntries([...groups.entries()].map(([key, list]) =>
    [key, Object.fromEntries(HORIZONS.map((horizon) =>
      [horizon, combineMetricParts(list.map((cell) => metricFromRollup(cell, horizon)))]))]));
}

function mergeCoinDayBaselines(rawMap, rollups) {
  const result = {};
  const rollupMap = rollupCoinDayBaseline(rollups);
  const keys = new Set([...Object.keys(rawMap || {}), ...Object.keys(rollupMap)]);
  for (const key of keys) {
    result[key] = {};
    for (const horizon of HORIZONS) {
      const parts = [rawMap?.[key]?.[horizon], rollupMap[key]?.[horizon]].filter(Boolean);
      if (parts.length) result[key][horizon] = parts.length === 1 ? parts[0] : combineMetricParts(parts);
    }
  }
  return result;
}

function combineBaseline(rawCell, rollupCell) {
  if (!rollupCell) return rawCell;
  if (!rawCell || !(rawCell.due > 0 || rawCell.count > 0)) return rollupCell;
  return combineMetricParts([rawCell, rollupCell]);
}

function matchedBaselineFromRollup(cells, horizon, rawEntry, baselineByRegime, baseline, baselineByCoinDay = null) {
  const parts = [];
  let inheritedCoinDay = 0;
  const rawCell = rawEntry?.horizons?.[horizon] ?? rawEntry?.horizons?.[String(horizon)];
  if (isNum(rawCell?.baselinePct)) {
    const rawWeight = Math.max(0.01, Number(rawCell.due) || Number(rawCell.count) || 1);
    parts.push({ kind: 'raw', weight: rawWeight,
      average: rawCell.baselinePct, coverage: rawCell.baselineCoveragePct ?? null });
    inheritedCoinDay = rawWeight * (Number(rawCell.matchedCoinDayPct) || 0) / 100;
  }
  const coinDayWeights = new Map(), regimeWeights = new Map(), ownContrib = new Map();
  for (const cell of cells || []) {
    const bucket = cell.h?.[String(horizon)];
    const coins = Array.isArray(cell.coins) && cell.coins.length ? cell.coins : ['unknown'];
    for (const coin of coins) {
      const key = cell.day ? `${coin}|${cell.day}` : null;
      if (!key) continue;
      const part = ownContrib.get(key) || { n: 0, sum: 0 };
      part.n += (Number(bucket?.count) || 0) / coins.length;
      part.sum += (Number(bucket?.sum) || 0) / coins.length;
      ownContrib.set(key, part);
    }
  }
  const restCell = (key) => {
    const raw = baselineByCoinDay?.[key]?.[horizon] ?? baselineByCoinDay?.[key]?.[String(horizon)];
    if (!raw || !isNum(raw.averageNetPercent)) return null;
    const n = Number(raw.count) || 0, part = ownContrib.get(key) || { n: 0, sum: 0 };
    const restN = n - part.n, restSum = raw.averageNetPercent * n - part.sum;
    if (!(restN >= 3) || !isNum(restSum)) return null;
    return { ...raw, count: restN, averageNetPercent: restSum / restN };
  };
  for (const cell of cells || []) {
    const bucket = cell.h?.[String(horizon)];
    const weight = Math.max(0.01, Number(bucket?.due) || Number(bucket?.count) || 1);
    const coins = Array.isArray(cell.coins) && cell.coins.length ? cell.coins : ['unknown'];
    const share = weight / coins.length;
    let matchedAny = false;
    for (const coin of coins) {
      const key = cell.day ? `${coin}|${cell.day}` : null;
      const matched = key ? restCell(key) : null;
      if (matched) {
        coinDayWeights.set(key, (coinDayWeights.get(key) || 0) + share);
        matchedAny = true;
      }
    }
    if (!matchedAny) {
      const regime = cell.regime || 'unknown';
      regimeWeights.set(regime, (regimeWeights.get(regime) || 0) + weight);
    }
  }
  const addWeights = (weights, pick, kind) => {
    let total = 0, avg = 0, covW = 0, cov = 0;
    for (const [key, weight] of weights) {
      const cell = pick(key);
      if (cell && isNum(cell.averageNetPercent)) { total += weight; avg += weight * cell.averageNetPercent; }
      if (cell && isNum(cell.coveragePct)) { covW += weight; cov += weight * cell.coveragePct; }
    }
    if (total > 0) parts.push({ kind, weight: total, average: avg / total, coverage: covW ? cov / covW : null });
  };
  addWeights(coinDayWeights, (key) => restCell(key), 'coinDay');
  addWeights(regimeWeights, (regime) => baselineByRegime?.[regime]?.[horizon] ?? baselineByRegime?.[regime]?.[String(horizon)], 'regime');
  const fallback = baseline?.[horizon] ?? baseline?.[String(horizon)] ?? {};
  const totalWeight = parts.reduce((total, part) => total + part.weight, 0);
  const coinDayWeight = inheritedCoinDay + parts.filter((part) => part.kind === 'coinDay')
    .reduce((total, part) => total + part.weight, 0);
  const averageNetPercent = totalWeight > 0
    ? parts.reduce((total, part) => total + part.weight * part.average, 0) / totalWeight
    : fallback.averageNetPercent ?? null;
  const covParts = parts.filter((part) => isNum(part.coverage));
  const covWeight = covParts.reduce((total, part) => total + part.weight, 0);
  const coveragePct = covWeight > 0
    ? covParts.reduce((total, part) => total + part.weight * part.coverage, 0) / covWeight
    : fallback.coveragePct ?? null;
  return { ...fallback,
    averageNetPercent: isNum(averageNetPercent) ? averageNetPercent : null,
    coveragePct: isNum(coveragePct) ? coveragePct : null,
    matched: true, matchedCoinDayPct: totalWeight > 0 ? round(coinDayWeight / totalWeight * 100, 1) : 0 };
}

function mergeStability(raw, cells, asOf) {
  const recentStart = asOf - 7 * DAY, previousStart = asOf - 14 * DAY;
  let recentCount = 0, recentSum = 0, previousCount = 0, previousSum = 0;
  if (raw) {
    recentCount += Number(raw.recentCount) || 0;
    previousCount += Number(raw.previousCount) || 0;
    if (isNum(raw.recent4hPct)) recentSum += raw.recent4hPct * (Number(raw.recentCount) || 0);
    if (isNum(raw.previous4hPct)) previousSum += raw.previous4hPct * (Number(raw.previousCount) || 0);
  }
  for (const cell of cells) {
    const bucket = cell.h?.['4'];
    if (!bucket?.count || !Number.isFinite(cell.at)) continue;
    if (cell.at >= recentStart) { recentCount += bucket.count; recentSum += bucket.sum; }
    else if (cell.at >= previousStart) { previousCount += bucket.count; previousSum += bucket.sum; }
  }
  const recent4hPct = recentCount ? round(recentSum / recentCount, 4) : null;
  const previous4hPct = previousCount ? round(previousSum / previousCount, 4) : null;
  return { recent4hPct, previous4hPct, recentCount, previousCount,
    deltaPct: Number.isFinite(recent4hPct) && Number.isFinite(previous4hPct) ? round(recent4hPct - previous4hPct, 4) : null };
}

// Voegt groepen samen die deels uit ruwe rijen en deels uit compacte dagcellen
// bestaan. Zo blijven oude metingen meewegen nadat ruwe rijen zijn opgeschoond.
function mergeEvidenceWithRollups(rawEvidence, rollups, baseline, baselineByRegime, asOf,
    { baselineByCoinDay = null, rawRowsByTag = null } = {}) {
  const raw = rawEvidence || {};
  const cells = Object.values(rollups?.cells || {}).filter(Boolean);
  const ids = [...new Set([...Object.keys(raw), ...cells.map((cell) => cell.id)])];
  const familySize = ids.length;
  const options = { minEdgePct: MIN_EDGE_PCT, adjustedZ: adjustedZFor(familySize), familySize };
  const evidence = {};
  for (const id of ids) {
    const rawEntry = raw[id] || null;
    const ownCells = cells.filter((cell) => cell.id === id);
    const meta = rawEntry || ownCells[0]?.meta || { kind: 'pattern', key: id };
    const prior = rollups?.confirmations?.[id] || null;
    const base4Preview = matchedBaselineFromRollup(ownCells, 4, rawEntry, baselineByRegime, baseline, baselineByCoinDay);
    const rawRows = rawRowsByTag instanceof Map ? rawRowsByTag.get(id) : rawRowsByTag?.[id];
    const confirmation = confirmationFor(rawRows || [], base4Preview.averageNetPercent, prior);
    const groupOptions = { ...options, limitedData: meta.fallback === true, confirmed: confirmation.confirmed === true };
    const horizons = {};
    for (const horizon of HORIZONS) {
      const rawCell = rawEntry?.horizons?.[horizon] ?? rawEntry?.horizons?.[String(horizon)] ?? null;
      const parts = [rawCell, ...ownCells.map((cell) => metricFromRollup(cell, horizon))].filter(Boolean);
      if (!parts.length) continue;
      const combined = combineMetricParts(parts);
      const base = matchedBaselineFromRollup(ownCells, horizon, rawEntry, baselineByRegime, baseline, baselineByCoinDay);
      const coverageGapPct = isNum(combined.coveragePct) && isNum(base.coveragePct)
        ? round(combined.coveragePct - base.coveragePct, 1) : null;
      horizons[horizon] = attachEvidence({ ...combined,
        baselineCoveragePct: base.coveragePct, coverageGapPct,
        biasWarning: isNum(coverageGapPct) && coverageGapPct <= -MIN_COVERAGE_GAP_PCT }, base, groupOptions);
    }
    if (!Object.values(horizons).some((cell) => cell.due > 0)) continue;
    const regimeKeys = [...new Set([...Object.keys(rawEntry?.byRegime || {}), ...ownCells.map((cell) => cell.regime || 'unknown')])];
    const byRegime = {};
    for (const regime of regimeKeys) {
      const rawRegime = rawEntry?.byRegime?.[regime] || {};
      byRegime[regime] = {};
      for (const horizon of HORIZONS) {
        const parts = [rawRegime[horizon] ?? rawRegime[String(horizon)],
          ...ownCells.filter((cell) => (cell.regime || 'unknown') === regime).map((cell) => metricFromRollup(cell, horizon))].filter(Boolean);
        if (!parts.length) continue;
        const base = baselineByRegime?.[regime]?.[horizon] ?? baselineByRegime?.[regime]?.[String(horizon)] ?? baseline?.[horizon];
        byRegime[regime][horizon] = attachEvidence(combineMetricParts(parts), base, groupOptions);
      }
    }
    const negativeRegimes = negativeRegimesFor(byRegime);
    if (negativeRegimes.length) {
      for (const horizon of HORIZONS) horizons[horizon] = applyRegimeConflict(horizons[horizon], negativeRegimes);
    }
    const stability = mergeStability(rawEntry?.stability, ownCells, asOf);
    const cell4 = horizons[4];
    const pace = paceFor(cell4);
    evidence[id] = { id, ...meta, label: rawEntry?.label || labelForMeta(meta), horizons, byRegime, stability,
      confirmation, confirmed: confirmation.confirmed === true, pace, coins: cell4.coins, days: cell4.days,
      limitedData: meta.fallback === true, regimeConflict: negativeRegimes.length > 0, negativeRegimes,
      status: cell4.status, statusLabel: cell4.statusLabel, samples: cell4.count, due: cell4.due,
      coveragePct: cell4.coveragePct, net4hPct: cell4.averageNetPercent, edgePct: cell4.edgePct,
      minEdgePct: MIN_EDGE_PCT, familySize, baselineMatched: true, rollupCells: ownCells.length,
      baselineBasis: cell4.matchedCoinDayPct > 0 ? "munt+dag, anders regime" : "regime" };
  }
  return evidence;
}

export function setupStudySummary(study) {
  if (!study) return null;
  const rows = uniqueRows(study);
  const maxAt = rows.reduce((latest, row) => Math.max(latest, Number(row.at) || 0), 0);
  const asOf = Number.isFinite(Number(study.updatedAt)) ? Number(study.updatedAt) : (maxAt || Date.now());
  const rollups = normalizeRollups(study.rollups);
  const rollupRows = Math.max(0, Number(rollups.rows) || 0);
  const evidenceRows = Number.isFinite(Number(study.patternBaselineAt))
    ? rows.filter((row) => Number(row.at) >= Number(study.patternBaselineAt)) : rows;
  const metric = (group) => Object.fromEntries(HORIZONS.map((horizon) => [horizon, metricFor(group, horizon, asOf)]));
  const rawBaseline = metric(evidenceRows);
  const baseline = Object.fromEntries(HORIZONS.map((horizon) =>
    [horizon, combineBaseline(rawBaseline[horizon], rollupBaselineFor(rollups, horizon))]));
  const regimeKeys = [...new Set([...evidenceRows.map((row) => row.regime || 'unknown'),
    ...Object.values(rollups.baseline || {}).map((cell) => cell?.regime || 'unknown')])].sort();
  const regimes = Object.fromEntries(regimeKeys.map((key) => {
    const raw = metric(evidenceRows.filter((row) => (row.regime || 'unknown') === key));
    const allCells = Object.values(rollups.baseline || {}).filter((cell) => cell && (cell.regime || 'unknown') === key);
    return [key, Object.fromEntries(HORIZONS.map((horizon) => {
      const rollupCell = allCells.length ? combineMetricParts(allCells.map((cell) => metricFromRollup(cell, horizon))) : null;
      return [horizon, combineBaseline(raw[horizon], rollupCell)];
    }))];
  }));
  const baselineByCoinDay = mergeCoinDayBaselines(rawCoinDayBaseline(evidenceRows, asOf), rollups);
  const rawRowsByTag = new Map();
  for (const row of evidenceRows) for (const tag of tagsForRow(row)) {
    const list = rawRowsByTag.get(tag.id) || [];
    list.push(row); rawRowsByTag.set(tag.id, list);
  }
  const primaryRows = evidenceRows.filter((row) => !row.fallback);
  const fallbackRows = evidenceRows.filter((row) => Boolean(row.fallback));
  const frameRows = (frame) => evidenceRows.filter((row) => (row.frames || []).some((item) => item.frame === frame));
  const frames = Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(frameRows(key))]));
  const patternFrames = Object.fromEntries(PATTERNS.map((pattern) => [pattern,
    Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(primaryRows.filter((row) =>
      (row.frames || []).some((item) => item.frame === key && (item.patterns || []).includes(pattern))))]))]));
  const confluenceMap = new Map();
  for (const row of evidenceRows) for (const item of Array.isArray(row.confluence) ? row.confluence : []) {
    if (!item || !item.key || !Array.isArray(item.frames) || item.frames.length < 2) continue;
    const framesKey = [...new Set(item.frames)].filter((key) => PATTERN_FRAME_KEYS.includes(key)).sort();
    if (framesKey.length < 2) continue;
    const fallback = Boolean(row.fallback);
    const mapKey = `${fallback ? 'fallback|' : ''}${item.kind}|${item.key}|${framesKey.join('+')}`;
    const entry = confluenceMap.get(mapKey) || { id: mapKey, kind: item.kind === 'pattern' ? 'pattern' : 'setup',
      key: item.key, frames: framesKey, fallback, rows: [] };
    entry.rows.push(row);
    confluenceMap.set(mapKey, entry);
  }
  const confluence = [...confluenceMap.values()].map(({ rows: groupRows, ...entry }) =>
    ({ ...entry, ...metric(groupRows) })).slice(0, 24);
  const rawEvidence = buildEvidence(evidenceRows, { baseline, baselineByRegime: regimes, baselineByCoinDay, asOf });
  const evidence = mergeEvidenceWithRollups(rawEvidence, rollups, baseline, regimes, asOf,
    { baselineByCoinDay, rawRowsByTag });
  const coverage72 = baseline[72];
  const review = reviewFromEvidence(evidence, { coverage: { due72: coverage72.due, measured72: coverage72.count,
    coverage72Pct: coverage72.coveragePct }, reviewDecisions: study.reviewDecisions || [] });
  const shadow = summarizeShadow(study.shadow, asOf);
  const pace = paceFor(baseline[4]);
  return {
    count: rows.length + rollupRows, rawCount: rows.length, rollupRows, since: study.since, asOf,
    version: 2, patternVersion: PATTERN_VERSION,
    patternBaselineAt: Number.isFinite(Number(study.patternBaselineAt)) ? Number(study.patternBaselineAt) : null,
    horizons: [...HORIZONS], feeRoundTripPct: FEE * 200,
    timelyMaxDelayMs: TIMELY_MAX_DELAY_MS, costScenariosPct: [...COST_SCENARIOS_PCT],
    baselineMatchedBy: "munt+dag, anders regime",
    minimumSamples: MIN_PATTERN_SAMPLES, minimumCoveragePct: MIN_COVERAGE_PCT,
    minimumCoins: MIN_PATTERN_COINS, minimumDays: MIN_PATTERN_DAYS, pace,
    minimumEdgePct: MIN_EDGE_PCT, familySize: Object.keys(evidence).length || null,
    baseline, baselineByCoinDay, baselineByRegime: regimes,
    entryComparison: Object.fromEntries(['allowed', 'blocked'].map((key) =>
      [key, metric(evidenceRows.filter((row) => row.ruleGroup === key))])),
    setups: Object.fromEntries(SETUPS.map((key) => [key, metric(primaryRows.filter((row) => (row.setups || []).includes(key)))])),
    patterns: Object.fromEntries(PATTERNS.map((key) => [key, metric(primaryRows.filter((row) => (row.patterns || []).includes(key)))])),
    bearish: metric(evidenceRows.filter((row) => row.bearish === true)),
    emaBreaks: metric(evidenceRows.filter((row) => row.emaBreak === true)),
    frames, regimes, patternFrames,
    fallback: metric(fallbackRows),
    fallbackByFrame: Object.fromEntries(TIMEFRAMES.map(({ key }) => [key,
      metric(fallbackRows.filter((row) => row.fallback === key))])),
    confluence,
    blocks: Object.fromEntries(BLOCKS.map((key) => [key, metric(evidenceRows.filter((row) => row.block === key))])),
    evidence, review, shadow,
    coverage: { rows: rows.length, historyRows: rows.length + rollupRows, rollupRows,
      rollupCells: Object.keys(rollups.cells || {}).length,
      observations: (study.observations || []).length,
      pending: (study.pending || []).length, archive: (study.archive || []).length,
      droppedPending: Number(study.droppedPending) || 0, droppedArchive: Number(study.archiveDropped) || 0,
      due72: coverage72.due, measured72: coverage72.count, late72: coverage72.lateCount || 0,
      missed72: coverage72.missed, pending72: coverage72.pending, coverage72Pct: coverage72.coveragePct,
      lowCoverageGroups: Object.values(evidence).filter((entry) => entry.status === 'low-coverage').length },
    note: "Prospectieve meting op gevolgde munten. De hoofdmeting telt alleen tijdige biedprijzen; late peilingen staan apart. Basislijn matcht op munt en dag, met regime als terugval. Beeld is observatie, geen bewijs van toekomstig rendement."
  };
}

export { PATTERN_VERSION, ROLLUP_VERSION, MIN_PATTERN_SAMPLES, MIN_COVERAGE_PCT, MIN_PATTERN_COINS, MIN_PATTERN_DAYS };
