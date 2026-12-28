import { updateSetupStudy, setupStudySummary } from "./setup-study.js";
// Prospective, read-only strategy research. This module never places orders or
// changes the official paper-trading state machine.
const HOUR = 3600000;
const COST = 0.005;
const MAX_EPISODES = 80;
const MAX_WATCHES = 90;

function fresh(quote, now) {
  return quote && Number.isFinite(quote.at) && quote.at <= now && now - quote.at <= 90000 &&
    Number.isFinite(quote.bid) && Number.isFinite(quote.ask) && quote.bid > 0 && quote.ask >= quote.bid;
}

function netAt(episode, bid, cost = COST) {
  const units = episode.allocation / (episode.entry * (1 + cost));
  return units * bid * (1 - cost) - episode.allocation;
}

function closeVariant(variant, episode, quote, now, reason) {
  variant.closedAt = now;
  variant.price = quote.bid;
  variant.reason = reason;
  variant.net = netAt(episode, quote.bid);
}

function structuralBreak(technical, variant) {
  const five = technical?.fiveMinute;
  const fifteen = technical?.fifteenMinute;
  if (!five?.available || !fifteen?.available) return false;
  if (five.closedAt !== variant.lastCandleAt) {
    variant.lastCandleAt = five.closedAt;
    variant.belowEmaStreak = five.close < five.ema20 ? (variant.belowEmaStreak || 0) + 1 : 0;
  }
  // The hard stop always takes priority. A high RSI alone cannot close this variant.
  return variant.belowEmaStreak >= 2 && fifteen.close < fifteen.ema20;
}

export function updateResearch(state, before, market, now) {
  const research = state.research ||= { version: 1, since: now, episodes: [], watches: [], quoteChecks: 0, missingQuotes: 0 };
  const events = Array.isArray(state.events) ? state.events : [];
  // Optional analyses can run less often than scans. Remember the newest
  // processed event time so events from the skipped scans are not lost, and
  // events that were already processed are not counted twice.
  const freshEvents = Number.isFinite(research.lastEventAt)
    ? events.filter((event) => Number(event?.at || 0) > research.lastEventAt)
    : events.slice((before?.events || []).length);
  for (const event of freshEvents) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'published') {
      research.episodes.push({symbol:event.signal.symbol,publishedAt:event.at,referenceAsk:market.quotes?.[event.signal.symbol]?.ask ?? null,
        entryZone:[event.signal.entryLow,event.signal.entry],stop:event.signal.stop,target:event.signal.target,
        allocation:event.signal.allocation,expiresAt:event.signal.expiresAt,observations:0,missing:0,variants:null});
    }
    const episode = [...research.episodes].reverse().find(e=>e.symbol===event.symbol && !e.finishedAt);
    if (!episode) continue;
    if (event.type === 'opened') {
      episode.openedAt=event.at; episode.entry=event.price; episode.allocation=event.units * event.price * (1+COST);
      episode.stop=state.position?.stop ?? episode.stop;
      episode.variants={earlyTarget:{},fivePercentTarget:{},structuralExit:{},longerTarget:{}};
    }
    if (event.type === 'closed') {
      episode.actual={closedAt:event.at,price:event.price,net:event.net,reason:event.reason,
        feeHalfRateNet:netAt(episode,event.price,0.0025)};
    }
    if (['expired','invalidated','cancelled'].includes(event.type)) episode.finishedAt=event.at;
  }
  if (freshEvents.length || Number.isFinite(research.lastEventAt)) {
    research.lastEventAt = freshEvents.reduce((latest, event) => {
      const at = Number(event?.at);
      return Number.isFinite(at) ? Math.max(latest, at) : latest;
    }, Number.isFinite(research.lastEventAt) ? research.lastEventAt : 0);
  }
  // Record only new confirmed public observations, never reconstruct historical fills.
  for (const episode of research.episodes) {
    if (episode.finishedAt || !episode.openedAt || now <= episode.openedAt) continue;
    const quote = market.quotes?.[episode.symbol];
    if (!fresh(quote,now)) { episode.missing++; research.missingQuotes++; continue; }
    if (episode.lastAt && now - episode.lastAt > (episode.actual ? 11*60000 : 150000)) episode.gaps=(episode.gaps||0)+1;
    if (episode.lastQuoteAt === quote.at) continue;
    episode.lastAt=now; episode.lastQuoteAt=quote.at; episode.observations++; research.quoteChecks++;
    const technical=market.tracked?.[episode.symbol]?.technical;
    if (!episode.variants?.structuralExit?.closedAt &&
        (!technical?.fiveMinute?.available || !technical?.fifteenMinute?.available))
      episode.structuralMissing=(episode.structuralMissing||0)+1;
    for (const [name, variant] of Object.entries(episode.variants || {})) {
      if (variant.closedAt) continue;
      const target = name==='earlyTarget' ? episode.entry*1.02 : name==='fivePercentTarget' ? episode.entry*1.05 : name==='longerTarget' ? episode.entry*1.08 : episode.target;
      const reason=quote.bid<=episode.stop?'stop':quote.bid>=target?'target':now-episode.openedAt>=72*HOUR?'timeout':
        name==='structuralExit'&&structuralBreak(technical,variant)?'structural-break':null;
      if (reason) closeVariant(variant,episode,quote,now,reason);
    }
    if (Object.values(episode.variants||{}).every(v=>v.closedAt)) episode.finishedAt=now;
  }
  // A watch is an observation of a prospective setup, not an entry or a trade.
  for (const watch of research.watches) {
    if (watch.finishedAt) continue;
    const quote=market.quotes?.[watch.symbol];
    if (!fresh(quote,now)) {watch.missing=(watch.missing||0)+1;continue;}
    for (const hours of [1,4,24]) {
      const key=`after${hours}h`;
      if (!watch[key] && now>=watch.at+hours*HOUR) watch[key]={at:now,
        late:now>watch.at+hours*HOUR+10*60000,
        netPercent:100*((quote.bid*(1-COST))/(watch.ask*(1+COST))-1)};
    }
    if (watch.after24h) watch.finishedAt=now;
  }
  if (market.health?.scanMode==='market') {
    for (const candidate of market.candidates||[]) {
      const quote=candidate.quote;
      if (!fresh(quote,now) || candidate.verticalMove || !candidate.liquid ||
        !(candidate.change24h>=2 && candidate.change24h<8) ||
        research.watches.some(w=>w.symbol===candidate.symbol && now-w.at<12*HOUR)) continue;
      research.watches.push({symbol:candidate.symbol,at:now,ask:quote.ask,change24h:candidate.change24h,
        cohort:candidate.change24h<5?'2–5%':'5–8%',confirmed:Boolean(candidate.confirmed),
        volumeRatio:Math.max(candidate.technical?.fiveMinute?.volumeRatio||0,candidate.technical?.fifteenMinute?.volumeRatio||0),
        spreadPercent:100*(quote.ask-quote.bid)/quote.ask});
    }
  }
  const setupStudy = updateSetupStudy(research.setupStudy, market, now);
  if (setupStudy) research.setupStudy = setupStudy;
  research.episodes=research.episodes.slice(-MAX_EPISODES);
  research.watches=research.watches.slice(-MAX_WATCHES);
  return state;
}

// Licht pad- en horizonbijwerk voor een analyseronde die verder wordt
// overgeslagen. Alleen bestaande metingen; maakt geen nieuwe studierijen aan
// wanneer de scan niet geldig is.
export function refreshSetupStudy(state, market, now) {
  const study = state?.research?.setupStudy;
  if (!study) return false;
  const updated = updateSetupStudy(study, market, now);
  if (!updated) return false;
  state.research.setupStudy = updated;
  return true;
}

export function researchSummary(research) {
  if (!research) return {status:'Nog geen prospectieve metingen',episodes:0,completed:0};
  const completed=research.episodes.filter(e=>e.actual && Object.values(e.variants||{}).length===4 &&
    Object.values(e.variants).every(v=>v.closedAt) && !(e.gaps||e.missing||e.structuralMissing));
  const variants=Object.fromEntries(['earlyTarget','fivePercentTarget','structuralExit','longerTarget'].map(name=>[name,{
    count:completed.length,net:completed.reduce((sum,e)=>sum+e.variants[name].net,0),
    differenceFromActual:completed.reduce((sum,e)=>sum+e.variants[name].net-e.actual.net,0)}]));
  const grossAt=(e,price)=>e.allocation/(1+COST)/e.entry*(price-e.entry);
  const actualGross=completed.reduce((sum,e)=>sum+grossAt(e,e.actual.price),0);
  const measuredDays=completed.length>1 ? (Math.max(...completed.map(e=>e.openedAt))-Math.min(...completed.map(e=>e.openedAt)))/86400000 : 0;
  const reviewReady=completed.length>=30 && measuredDays>=7;
  for (const [name,row] of Object.entries(variants)) {
    row.gross=completed.reduce((sum,e)=>sum+grossAt(e,e.variants[name].price),0);
    row.costDrag=row.gross-row.net;
    row.positiveGrossNegativeNet=completed.filter(e=>grossAt(e,e.variants[name].price)>0&&e.variants[name].net<0).length;
  }
  const cohorts=Object.fromEntries(['2–5%','5–8%'].map(name=>{
    const rows=research.watches.filter(w=>w.cohort===name && w.after24h && !w.after24h.late && !w.missing);
    return [name,{count:rows.length,average24hNetPercent:rows.length?rows.reduce((s,w)=>s+w.after24h.netPercent,0)/rows.length:null}];
  }));
  return {status:reviewReady?'Voldoende complete observaties voor handmatige beoordeling; geen automatische strategieaanpassing':'Verkennende meting; geen automatische strategieaanpassing',
    since:research.since,episodes:research.episodes.length,completed:completed.length,
    measuredDays,reviewReady,minimumCompleted:30,minimumDays:7,
    incomplete:research.episodes.filter(e=>e.openedAt && (e.gaps||e.missing||e.structuralMissing)).length,
    quoteChecks:research.quoteChecks,missingQuotes:research.missingQuotes,
    actualNet:completed.reduce((s,e)=>s+e.actual.net,0),actualGross,
    actualCostDrag:actualGross-completed.reduce((s,e)=>s+e.actual.net,0),
    actualPositiveGrossNegativeNet:completed.filter(e=>grossAt(e,e.actual.price)>0&&e.actual.net<0).length,
    variants,cohorts,setupStudy:setupStudySummary(research.setupStudy),
    feeHalfRateDifference:completed.reduce((s,e)=>s+e.actual.feeHalfRateNet-e.actual.net,0),
    lastEpisodes:research.episodes.slice(-8).map(e=>({symbol:e.symbol,publishedAt:e.publishedAt,openedAt:e.openedAt,
      actual:e.actual,variants:e.variants,observations:e.observations,gaps:e.gaps||0,missing:e.missing,
      structuralMissing:e.structuralMissing||0})),
    insights:!reviewReady ? ['Nog te weinig volledige, over minimaal zeven dagen verdeelde vergelijkingen om uitstapregels te wijzigen.',
      'Een +2% dagbeweging of nieuwe notering is op zichzelf geen koopbevestiging.'] :
      Object.entries(variants).filter(([,v])=>v.differenceFromActual>0).map(([name,v])=>`${name}: bij dezelfde ${v.count} gepubliceerde instappen ${v.differenceFromActual.toFixed(3)} EUR meer in de schaduwberekening; controleer stabiliteit op meer marktperioden.`),
    warning:'Alternatieven zijn schaduwberekeningen op later waargenomen Bitvavo-biedprijzen; geen uitgevoerde orders, winstgarantie of causale backtest.'};
}
