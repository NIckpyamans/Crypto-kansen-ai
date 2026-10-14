// Prospective SOL/SUI observations inside the original paper register.
// No cash, position, order, or risk-rule mutation.
import { schedulerDay } from './cadence.js';
import { EXECUTION_COST_RATE } from './config.js';

export const FOCUS_SYMBOLS = Object.freeze(['SOL', 'SUI']);
const DAY = 86400000;
const HOUR = 3600000;
const FEE = EXECUTION_COST_RATE;
const fresh = (q, now) => q && Number.isFinite(q.at) && q.at <= now &&
  now - q.at <= 90000 && Number.isFinite(q.bid) && Number.isFinite(q.ask) &&
  q.bid > 0 && q.ask >= q.bid;
const net = (ask, bid) => 20 / (ask * (1 + FEE)) * bid * (1 - FEE) - 20;

export function updateFocusResearch(state, market, now) {
  const focus = state.focusResearch ||= {version:1,since:now,symbols:FOCUS_SYMBOLS,days:{},signals:[]};
  const day = schedulerDay(now);
  const row = focus.days[day] ||= Object.fromEntries(FOCUS_SYMBOLS.map(s =>
    [s,{samples:0,missingQuotes:0,missingFrames:0,confirmed:0,notConfirmed:0,
      notShortlisted:0,minBid:null,maxAsk:null,spreadSum:0,volumeQuoteSum:0}]));
  for (const signal of focus.signals) {
    if (signal.complete) continue;
    const q = market.quotes?.[signal.symbol];
    if (!fresh(q,now)) { signal.missing++; continue; }
    for (const hours of [1,4,24]) {
      const key = 'after' + hours + 'h';
      if (!signal[key] && now >= signal.at + hours*HOUR) {
        signal[key] = {at:now,bid:q.bid,netEur:net(signal.ask,q.bid),
          late:now > signal.at + hours*HOUR + 10*60000,
          gap:signal.missing > 0};
      }
    }
    if (signal.after24h) signal.complete = true;
  }
  for (const symbol of FOCUS_SYMBOLS) {
    const data = row[symbol], q = market.quotes?.[symbol];
    if (!fresh(q,now)) { data.missingQuotes++; continue; }
    if (data.lastQuoteAt === q.at) continue;
    data.lastQuoteAt=q.at;data.samples++;
    data.minBid=data.minBid===null?q.bid:Math.min(data.minBid,q.bid);
    data.maxAsk=data.maxAsk===null?q.ask:Math.max(data.maxAsk,q.ask);
    data.spreadSum+=(q.ask-q.bid)/((q.ask+q.bid)/2);
    data.volumeQuoteSum+=Number.isFinite(q.volumeQuote)?q.volumeQuote:0;
    if (market.health?.scanMode !== 'market') continue;
    const technical=market.tracked?.[symbol]?.technical;
    if (!technical?.available) data.missingFrames++;
    const candidate=market.candidates?.find(c=>c.symbol===symbol);
    if (!candidate) {data.notShortlisted++;continue;}
    if (!candidate.confirmed || !technical?.available || market.health?.entryReady === false ||
        state.awaitingScheduler || state.cadence?.ready !== true) {
      data.notConfirmed++;continue;
    }
    data.confirmed++;
    if (focus.signals.some(s=>s.symbol===symbol && now-s.at<12*HOUR)) continue;
    focus.signals.push({symbol,at:now,ask:q.ask,bid:q.bid,
      spreadPercent:100*(q.ask-q.bid)/((q.ask+q.bid)/2),feeRate:FEE,
      allocationEur:20,volumeQuote:q.volumeQuote,source:'Bitvavo-EUR',
      signal:'existing-confirmed-watch',missing:0,complete:false});
  }
  for (const key of Object.keys(focus.days).sort().slice(0,-28)) delete focus.days[key];
  focus.signals=focus.signals.slice(-90);
  return state;
}

export function focusResearchSummary(focus) {
  if (!focus) return {status:'awaiting-first-observation',symbols:FOCUS_SYMBOLS};
  const completed=focus.signals.filter(s=>s.after24h && !s.after24h.late &&
    !s.after24h.gap && !s.after4h?.late && !s.after1h?.late);
  return {status:'prospective-shadow-only',since:focus.since,symbols:FOCUS_SYMBOLS,
    days:focus.days,signals:focus.signals.length,complete:completed.length,
    bySymbol:Object.fromEntries(FOCUS_SYMBOLS.map(symbol=>{
      const rows=completed.filter(s=>s.symbol===symbol);
      return [symbol,{complete:rows.length,average24hNetEur:rows.length?
        rows.reduce((sum,s)=>sum+s.after24h.netEur,0)/rows.length:null}];
    })),
    recent:focus.signals.slice(-12),
    note:'Geen orders of uitgevoerde fills; latere biedkoersen, kosten en spread zijn indicatief. Werkelijke slippage is onbekend.'};
}
