// Observation only: this module has no order or ledger access.
import {
  PATTERN_VERSION, MIN_PATTERN_SAMPLES, MIN_COVERAGE_PCT, PATH_TARGET_PCT, PATH_STOP_PCT,
  HORIZON_HOURS, SETUP_KEYS, PATTERN_KEYS, FRAME_KEYS,
  metricFor, buildEvidence, reviewFromEvidence, summarizeShadow, evidenceCardForItem
} from "./pattern-evidence.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BAR = 5 * MINUTE;
export const MAX_ROWS = 120;
export const MAX_ARCHIVE = 720;
export const MAX_PENDING = 360;
export const MAX_SHADOW = 160;
export const HORIZONS = HORIZON_HOURS;
const FEE = 0.005; // Same model as the existing paper research, not a quoted rate.
const PATH_WINDOW_MS = 72 * HOUR;
const HORIZON_GRACE_MS = 10 * MINUTE;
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

// Hoogste en laagste beweging sinds instap, tijd tot +2%/-1% en welke grens
// eerst kwam. Dit is bruto koersbeweging vanaf de instapvraag; de vaste
// horizonuitkomsten hieronder zijn netto na het kostenmodel.
function samplePath(row, quote, now) {
  if (!(row.ask > 0) || !Number.isFinite(row.at)) return;
  if (!row.path) row.path = newPath(row.at);
  const path = row.path;
  if (now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS) { path.done = true; return; }
  if (path.done) return;
  if (fresh(quote, now) && (!Number.isFinite(path.lastQuoteAt) || quote.at > path.lastQuoteAt)) {
    const move = pathMovePct(row.ask, quote.bid);
    const ms = Math.max(0, now - row.at);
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
  if (now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS) path.done = true;
}

function measureRow(row, market, now) {
  for (const horizon of HORIZONS) {
    const key = 'h' + horizon, due = row.at + horizon * HOUR;
    if (row[key] !== undefined || now < due) continue;
    if (now > due + HORIZON_GRACE_MS) { row[key] = null; continue; }
    const quote = quoteOf(market?.quotes, row.symbol);
    if (fresh(quote, now) && quote.at >= due) row[key] = netPct(row.ask, quote.bid);
    else row.misses = (Number(row.misses) || 0) + 1;
  }
}

function resolvedRow(row, now) {
  return HORIZONS.every((horizon) => row['h' + horizon] !== undefined)
    && (!row.path || row.path.done === true || now > row.at + PATH_WINDOW_MS + HORIZON_GRACE_MS);
}

function compactRow(row) {
  const keys = ['id', 'version', 'symbol', 'at', 'closedAt', 'ask', 'setups', 'patterns', 'primaryFrame',
    'frames', 'confluence', 'bearish', 'emaBreak', 'regime', 'ruleGroup', 'block', 'fallback', 'h1', 'h4',
    'h24', 'h72', 'misses', 'path'];
  const kept = {};
  for (const key of keys) if (row[key] !== undefined) kept[key] = row[key];
  return kept;
}

function updateShadowOutcomes(shadow, market, now) {
  for (const row of shadow) {
    for (const horizon of SHADOW_HORIZONS) {
      const key = 's' + horizon, due = row.at + horizon * HOUR;
      if (row[key] !== undefined || now < due) continue;
      if (now > due + HORIZON_GRACE_MS) { row[key] = null; continue; }
      const quote = quoteOf(market?.quotes, row.symbol);
      if (fresh(quote, now) && quote.at >= due) row[key] = netPct(row.ask, quote.bid);
      else row.misses = (Number(row.misses) || 0) + 1;
    }
  }
}

function shadowCardForSignal(signal, snapshot, regime) {
  return evidenceCardForItem({ patterns: signal.patterns || [], setups: signal.setups || [],
    confluence: signal.confluence || [], primaryFrame: signal.primaryFrame || '5m',
    fallback: signal.fallback || null, marketContext: { regime } }, snapshot);
}

// Legt per kans een schaduwbeslissing vast: de officiële papierbotstatus
// (koopklaar of wachten) tegenover een variant die patroonbewijs zwaarder of
// lichter weegt. Alleen observatie; er wordt niets uitgevoerd.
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
    if (!candidate && decision === official) continue;
    shadow.push({ id: `${symbol}|${signal.closedAt}|shadow`, symbol, at, ask: quote.ask,
      official, shadow: decision, status: card?.status || 'insufficient', samples: card?.samples || 0,
      edgePct: card?.edgePct ?? null, basis: card?.label || null, regime });
  }
  if (shadow.length > MAX_SHADOW) shadow.splice(0, shadow.length - MAX_SHADOW);
}

export function updateSetupStudy(study, market, now) {
  const validScan = market?.health?.scanMode === 'market' && market.health.entryReady === true;
  if (!study && !validScan) return null;
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  study ||= { version: 2, since: at, observations: [], archive: [], pending: [], shadow: [] };
  study.version = 2;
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
      const row = {
        id: `${symbol}|${signal.closedAt}|${signal.primaryFrame || '5m'}`, version: 2,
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
        path: newPath(at), misses: 0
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
    study.archiveDropped = (Number(study.archiveDropped) || 0) + archiveNext.length - MAX_ARCHIVE;
    archiveNext = archiveNext.slice(-MAX_ARCHIVE);
  }
  study.observations = recentNext;
  study.pending = pendingNext;
  study.archive = archiveNext;
  study.updatedAt = at;

  const snapshot = setupStudySummary(study);
  updateShadowOutcomes(shadow, market, at);
  if (validScan) recordShadowAdvice(study, { market, sources, snapshot, at });
  if (shadow.length > MAX_SHADOW) shadow.splice(0, shadow.length - MAX_SHADOW);
  const review = snapshot?.review || reviewFromEvidence({});
  study.review = { version: PATTERN_VERSION, at, readyCount: review.readyCount,
    readyGroups: review.readyGroups.slice(0, 8), next: review.next || null };
  return study;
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

export function setupStudySummary(study) {
  if (!study) return null;
  const rows = uniqueRows(study);
  const maxAt = rows.reduce((latest, row) => Math.max(latest, Number(row.at) || 0), 0);
  const asOf = Number.isFinite(Number(study.updatedAt)) ? Number(study.updatedAt) : (maxAt || Date.now());
  const metric = (group) => Object.fromEntries(HORIZONS.map((horizon) => [horizon, metricFor(group, horizon, asOf)]));
  const baseline = metric(rows);
  const regimeKeys = [...new Set(rows.map((row) => row.regime || 'unknown'))].sort();
  const regimes = Object.fromEntries(regimeKeys.map((key) =>
    [key, metric(rows.filter((row) => (row.regime || 'unknown') === key))]));
  const primaryRows = rows.filter((row) => !row.fallback);
  const fallbackRows = rows.filter((row) => Boolean(row.fallback));
  const frameRows = (frame) => rows.filter((row) => (row.frames || []).some((item) => item.frame === frame));
  const frames = Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(frameRows(key))]));
  const patternFrames = Object.fromEntries(PATTERNS.map((pattern) => [pattern,
    Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(primaryRows.filter((row) =>
      (row.frames || []).some((item) => item.frame === key && (item.patterns || []).includes(pattern))))]))]));
  const confluenceMap = new Map();
  for (const row of rows) for (const item of Array.isArray(row.confluence) ? row.confluence : []) {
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
  const evidence = buildEvidence(rows, { baseline, baselineByRegime: regimes, asOf });
  const review = reviewFromEvidence(evidence);
  const shadow = summarizeShadow(study.shadow, asOf);
  const coverage72 = baseline[72];
  return {
    count: rows.length, since: study.since, asOf, version: 2, patternVersion: PATTERN_VERSION,
    horizons: [...HORIZONS], feeRoundTripPct: FEE * 200,
    minimumSamples: MIN_PATTERN_SAMPLES, minimumCoveragePct: MIN_COVERAGE_PCT,
    baseline, baselineByRegime: regimes,
    entryComparison: Object.fromEntries(['allowed', 'blocked'].map((key) =>
      [key, metric(rows.filter((row) => row.ruleGroup === key))])),
    setups: Object.fromEntries(SETUPS.map((key) => [key, metric(primaryRows.filter((row) => (row.setups || []).includes(key)))])),
    patterns: Object.fromEntries(PATTERNS.map((key) => [key, metric(primaryRows.filter((row) => (row.patterns || []).includes(key)))])),
    bearish: metric(rows.filter((row) => row.bearish === true)),
    emaBreaks: metric(rows.filter((row) => row.emaBreak === true)),
    frames, regimes, patternFrames,
    fallback: metric(fallbackRows),
    fallbackByFrame: Object.fromEntries(TIMEFRAMES.map(({ key }) => [key,
      metric(fallbackRows.filter((row) => row.fallback === key))])),
    confluence,
    blocks: Object.fromEntries(BLOCKS.map((key) => [key, metric(rows.filter((row) => row.block === key))])),
    evidence, review, shadow,
    coverage: { rows: rows.length, observations: (study.observations || []).length,
      pending: (study.pending || []).length, archive: (study.archive || []).length,
      droppedPending: Number(study.droppedPending) || 0, droppedArchive: Number(study.archiveDropped) || 0,
      due72: coverage72.due, measured72: coverage72.count, missed72: coverage72.missed,
      pending72: coverage72.pending, coverage72Pct: coverage72.coveragePct,
      lowCoverageGroups: Object.values(evidence).filter((entry) => entry.status === 'low-coverage').length },
    note: "Prospectieve meting op gevolgde munten. Elke horizon telt alleen waargenomen verse biedprijzen; gemiste peilingen tellen apart. Beeld is observatie, geen bewijs van toekomstig rendement."
  };
}

export { PATTERN_VERSION, MIN_PATTERN_SAMPLES, MIN_COVERAGE_PCT };
