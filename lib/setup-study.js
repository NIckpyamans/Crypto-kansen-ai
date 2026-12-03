// Observation only: this module has no order or ledger access.
const BAR = 5 * 60_000;
const HOUR = 60 * 60_000;
const MAX_ROWS = 120;
const FEE = 0.005; // Same model as the existing paper research, not a quoted rate.
const localTime = new Intl.DateTimeFormat('nl-NL', {timeZone:'Europe/Amsterdam', hour:'2-digit', hourCycle:'h23'});
export const SETUPS = ['trendFollowing','breakout','pullback','meanReversion','momentum'];
export const PATTERNS = ['hammer','bullishEngulfing','bearishEngulfing','threeInsideUp'];
export const BLOCKS = ['00–06','06–12','12–18','18–24'];

const mean = xs => xs.reduce((sum,x)=>sum+x,0)/xs.length;
export function classifySetups(raw, technical, now) {
  const cs = (raw || []).filter(c=>c.timestamp + BAR <= now).slice(-21);
  const x = cs.at(-1), y = cs.at(-2), z = cs.at(-3);
  if (cs.length < 21 || now - x.timestamp - BAR >= BAR ||
      cs.some((c,i)=>!['timestamp','low','high','open','close','volume'].every(k=>Number.isFinite(c[k])) || !(c.low>0 && c.high>=Math.max(c.open,c.close) &&
        c.low<=Math.min(c.open,c.close) && c.volume>0) ||
        (i>0 && c.timestamp-cs[i-1].timestamp!==BAR))) return null;
  const prev = cs.slice(0,-1);
  const level = Math.max(...prev.map(c=>c.high));
  const avg = mean(prev.map(c=>c.close));
  const sigma = Math.sqrt(mean(prev.map(c=>(c.close-avg)**2)));
  const volumeRatio = x.volume / mean(prev.map(c=>c.volume));
  const up = x.close>x.open, body=Math.abs(x.close-x.open);
  const five=technical?.fiveMinute, fifteen=technical?.fifteenMinute, hour=technical?.oneHour;
  const trend = Boolean(fifteen?.available && hour?.available && fifteen.ema20>fifteen.ema50 && hour.ema20>hour.ema50);
  const flat = Boolean(fifteen?.available && fifteen.ema50>0 && Math.abs(fifteen.ema20/fifteen.ema50-1)<0.004);
  const setups = {
    trendFollowing: trend && five?.available && x.close>five.ema20 && five.ema20>five.ema50,
    breakout: x.close>=level*1.001 && volumeRatio>=1.5,
    pullback: Boolean(trend && five?.available && five.retest && up),
    meanReversion: flat && sigma>0 && y.close<avg-1.5*sigma && x.close>y.close && up && x.close<avg,
    momentum: x.close/cs.at(-4).close>=1.008 && volumeRatio>=1.5 && up
  };
  const patterns = {
    hammer: up && body>0 && x.high-x.close<=body/2 && x.open-x.low>=2*body && x.close<cs.at(-5).close,
    bullishEngulfing: up && y.close<y.open && x.open<=y.close && x.close>=y.open && body>y.open-y.close,
    bearishEngulfing: x.close<x.open && y.close>y.open && x.open>=y.close && x.close<=y.open && body>y.close-y.open,
    threeInsideUp: z.close<z.open && y.close>y.open && y.open>z.close && y.close<z.open && up && x.close>z.open
  };
  return {closedAt:x.timestamp+BAR, setups:SETUPS.filter(k=>setups[k]),patterns:PATTERNS.filter(k=>patterns[k]),volumeRatio};
}

function fresh(q,now) {
  return Number.isFinite(q?.at) && q.at<=now && now-q.at<=90_000 &&
    Number.isFinite(q.ask) && Number.isFinite(q.bid) && q.bid>0 && q.ask>=q.bid;
}

export function updateSetupStudy(study, market, now) {
  if (!study && !(market.health?.scanMode==='market' && market.health.entryReady===true)) return null;
  study ||= {since:now, observations:[]};
  const rows=study.observations;
  for (const row of rows) {
    for (const h of [1,4,24]) {
      const key='h'+h, due=row.at+h*HOUR, q=market.quotes?.[row.symbol];
      if (row[key] !== undefined || now<due) continue;
      if (now>due+10*60_000) row[key]=null;
      else if (fresh(q,now) && q.at>=due) row[key]=100*(q.bid*(1-FEE)/(row.ask*(1+FEE))-1);
    }
  }
  if (market.health?.scanMode==='market' && market.health.entryReady===true) {
    const hour=Number(localTime.format(new Date(now)));
    for (const c of (market.candidates||[]).slice(0,3)) {
      if (!c.liquid || c.verticalMove || c.externalCheck?.status==='divergent' || !fresh(c.quote,now)) continue;
      const signal=c.setupStudy;
      if (!signal || signal.closedAt>now || now-signal.closedAt>=BAR ||
          rows.some(r=>r.symbol===c.symbol && (r.closedAt===signal.closedAt || now-r.at<12*HOUR))) continue;
      rows.push({symbol:c.symbol,at:now,closedAt:signal.closedAt,ask:c.quote.ask,setups:signal.setups,
        patterns:signal.patterns,
        ruleGroup:c.baselineConfirmed ? (c.confirmed ? 'allowed' : 'blocked') : null,block:BLOCKS[Math.floor(hour/6)],volumeRatio:signal.volumeRatio});
    }
  }
  study.observations=rows.slice(-MAX_ROWS);
  return study;
}

export function setupStudySummary(study) {
  if (!study) return null;
  const rows=study.observations;
  const metric = group => Object.fromEntries([1,4,24].map(h=>{
    const values=group.map(r=>r['h'+h]).filter(Number.isFinite);
    return [h,{count:values.length, missed:group.filter(r=>r['h'+h]===null).length, averageNetPercent:values.length?mean(values):null}];
  }));
  return {count:rows.length,since:study.since,baseline:metric(rows),
    entryComparison:Object.fromEntries(['allowed','blocked'].map(k=>[k,metric(rows.filter(r=>r.ruleGroup===k))])),
    setups:Object.fromEntries(SETUPS.map(k=>[k,metric(rows.filter(r=>r.setups.includes(k)))])),
    patterns:Object.fromEntries(PATTERNS.map(k=>[k,metric(rows.filter(r=>r.patterns.includes(k)))])),
    blocks:Object.fromEntries(BLOCKS.map(k=>[k,metric(rows.filter(r=>r.block===k))]))};
}
