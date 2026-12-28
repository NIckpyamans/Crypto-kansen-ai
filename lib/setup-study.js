// Observation only: this module has no order or ledger access.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BAR = 5 * MINUTE;
const MAX_ROWS = 120;
export const HORIZONS = Object.freeze([1, 4, 24, 72]);
const FEE = 0.005; // Same model as the existing paper research, not a quoted rate.
const localTime = new Intl.DateTimeFormat('nl-NL', {timeZone:'Europe/Amsterdam', hour:'2-digit', hourCycle:'h23'});
export const SETUPS = ['trendFollowing','breakout','pullback','meanReversion','momentum'];
export const PATTERNS = ['hammer','bullishEngulfing','bearishEngulfing','threeInsideUp'];
export const BLOCKS = ['00–06','06–12','12–18','18–24'];
export const TIMEFRAMES = Object.freeze([
  { key: '5m', ms: BAR, tech: 'fiveMinute', higher: ['fifteenMinute', 'oneHour'] },
  { key: '15m', ms: 15 * MINUTE, tech: 'fifteenMinute', higher: ['oneHour', 'fourHour'] },
  { key: '1u', ms: HOUR, tech: 'oneHour', higher: ['fourHour', 'oneDay'] },
  { key: '4u', ms: 4 * HOUR, tech: 'fourHour', higher: ['oneDay'] }
]);
const FRAME_BY_KEY = Object.fromEntries(TIMEFRAMES.map((frame) => [frame.key, frame]));

const mean = xs => xs.reduce((sum,x)=>sum+x,0)/xs.length;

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
  const keys = Object.keys(frames);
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

function fresh(q,now) {
  return Number.isFinite(q?.at) && q.at<=now && now-q.at<=90_000 &&
    Number.isFinite(q.ask) && Number.isFinite(q.bid) && q.bid>0 && q.ask>=q.bid;
}

function quoteForMarket(market, symbol, tracked) {
  const quote = market.quotes?.[symbol] || tracked?.quote || tracked?.candidate?.quote || null;
  if (!quote) return null;
  return Number.isFinite(quote.at) ? quote : Number.isFinite(quote.timestamp) ? { ...quote, at: quote.timestamp } : quote;
}

const primaryBarMs = (signal) => FRAME_BY_KEY[signal?.primaryFrame]?.ms || BAR;

export function updateSetupStudy(study, market, now) {
  if (!study && !(market.health?.scanMode==='market' && market.health.entryReady===true)) return null;
  study ||= {since:now, observations:[]};
  const rows=study.observations;
  for (const row of rows) {
    for (const h of HORIZONS) {
      const key='h'+h, due=row.at+h*HOUR, q=market.quotes?.[row.symbol];
      if (row[key] !== undefined || now<due) continue;
      if (now>due+10*60_000) row[key]=null;
      else if (fresh(q,now) && q.at>=due) row[key]=100*(q.bid*(1-FEE)/(row.ask*(1+FEE))-1);
    }
  }
  if (market.health?.scanMode==='market' && market.health.entryReady===true) {
    const hour=Number(localTime.format(new Date(now)));
    const tracked = market.tracked && typeof market.tracked === 'object' ? market.tracked : {};
    const sources = new Map();
    for (const [symbol, data] of Object.entries(tracked)) {
      if (data?.setupStudy) sources.set(symbol, { signal: data.setupStudy, tracked: data, candidate: null });
    }
    // De top-3 kandidaten van de paperbot houden voorrang; alle overige
    // gevolgde munten leveren ook patronen aan de prospectieve meting.
    for (const c of (market.candidates||[]).slice(0,3)) {
      if (c.setupStudy) sources.set(c.symbol, { signal: c.setupStudy, tracked: tracked[c.symbol] || null, candidate: c });
    }
    for (const [symbol, source] of sources) {
      const signal = source.signal;
      const quote = quoteForMarket(market, symbol, source.tracked);
      if (!fresh(quote, now)) continue;
      if (!signal || signal.closedAt > now || now - signal.closedAt >= primaryBarMs(signal) ||
          rows.some(r=>r.symbol===symbol && (r.closedAt===signal.closedAt || now-r.at<12*HOUR))) continue;
      const candidate = source.candidate;
      const liquid = candidate ? Boolean(candidate.liquid) : market.health?.scanMode === 'market';
      if (candidate && (!liquid || candidate.verticalMove || candidate.externalCheck?.status==='divergent')) continue;
      rows.push({ symbol, at: now, closedAt: signal.closedAt, ask: quote.ask,
        setups: signal.setups || [], patterns: signal.patterns || [],
        primaryFrame: signal.primaryFrame || '5m',
        frames: (signal.frameSignals || [{ frame: signal.primaryFrame || '5m', setups: signal.setups || [], patterns: signal.patterns || [] }]),
        confluence: signal.confluence || [],
        bearish: signal.bearish === true, emaBreak: signal.emaBreak === true,
        regime: market.regime || 'unknown',
        ruleGroup: candidate ? (candidate.baselineConfirmed ? (candidate.confirmed ? 'allowed' : 'blocked') : null) : null,
        block: BLOCKS[Math.floor(hour/6)], volumeRatio: signal.volumeRatio });
    }
  }
  study.observations=rows.slice(-MAX_ROWS);
  return study;
}

export function setupStudySummary(study) {
  if (!study) return null;
  const rows=study.observations;
  const metric = group => Object.fromEntries(HORIZONS.map(h=>{
    const values=group.map(r=>r['h'+h]).filter(Number.isFinite);
    return [h,{count:values.length, missed:group.filter(r=>r['h'+h]===null).length, averageNetPercent:values.length?mean(values):null}];
  }));
  const frameRows = (frame) => rows.filter((row) => (row.frames || []).some((item) => item.frame === frame));
  const frames = Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(frameRows(key))]));
  const regimes = Object.fromEntries([...new Set(rows.map((row) => row.regime || 'unknown'))]
    .sort().map((key) => [key, metric(rows.filter((row) => (row.regime || 'unknown') === key))]));
  const patternFrames = Object.fromEntries(PATTERNS.map((pattern) => [pattern,
    Object.fromEntries(TIMEFRAMES.map(({ key }) => [key, metric(rows.filter((row) =>
      (row.frames || []).some((item) => item.frame === key && (item.patterns || []).includes(pattern))))]))]));
  const confluence = rows.flatMap((row) => Array.isArray(row.confluence) ? row.confluence : [])
    .reduce((map, item) => {
      const key = `${item.kind}|${item.key}`;
      const entry = map.get(key) || { kind: item.kind, key: item.key, frames: [] };
      entry.frames = [...new Set([...entry.frames, ...(item.frames || [])])];
      map.set(key, entry);
      return map;
    }, new Map());
  return {count:rows.length,since:study.since, horizons:[...HORIZONS], feeRoundTripPct: FEE * 200,
    baseline:metric(rows),
    entryComparison:Object.fromEntries(['allowed','blocked'].map(k=>[k,metric(rows.filter(r=>r.ruleGroup===k))])),
    setups:Object.fromEntries(SETUPS.map(k=>[k,metric(rows.filter(r=>r.setups.includes(k)))])),
    patterns:Object.fromEntries(PATTERNS.map(k=>[k,metric(rows.filter(r=>r.patterns.includes(k)))])),
    bearish: metric(rows.filter((row) => row.bearish === true)),
    emaBreaks: metric(rows.filter((row) => row.emaBreak === true)),
    frames, regimes, patternFrames,
    confluence: [...confluence.values()].filter((row) => row.frames.length >= 2)
      .map((row) => ({ ...row, ...metric(rows.filter((item) => (item.confluence || []).some((c) =>
        c.kind === row.kind && c.key === row.key))) })).slice(0, 12),
    blocks:Object.fromEntries(BLOCKS.map(k=>[k,metric(rows.filter(r=>r.block===k))]))};
}
