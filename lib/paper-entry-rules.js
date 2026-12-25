// Confirmations for the paper engine only. No account credentials or order submission.
import { MAX_SPREAD_RATE } from "./config.js";
const BAR=300_000;
const VOLUME=1.5;
const MAX_SPREAD=MAX_SPREAD_RATE; // Relative to the ask; same ceiling as the EUR-universe filter.
export const ENTRY_RULE_VERSION='paper-combinations-2';
const wait=reason=>({action:'wait',reason});
const skip=reason=>({action:'skip',reason});
function closedBars(rows,now){
  const bars=(rows||[]).filter(r=>r.timestamp+BAR<=now).slice(-25);
  if(bars.length<25||now-bars.at(-1).timestamp-BAR>=BAR||bars.some((r,i)=>
    ![r.timestamp,r.open,r.high,r.low,r.close,r.volume].every(Number.isFinite)||
    r.low<=0 || r.low>Math.min(r.open,r.close)||r.high<Math.max(r.open,r.close)||r.volume<=0||
    (i>0&&r.timestamp-bars[i-1].timestamp!==BAR))) return null;
  return bars;
}
function quoteCheck(q,now){
  if(![q?.at,q?.bid,q?.ask].every(Number.isFinite)||q.at>now||now-q.at>90_000||q.bid<=0||q.ask<q.bid)
    return 'quote-not-fresh';
  if((q.ask-q.bid)/q.ask>MAX_SPREAD) return 'wide-spread';
  return null;
}
function breakoutAt(bars,i){
  const candle=bars[i], prior=bars.slice(i-20,i);
  const level=Math.max(...prior.map(r=>r.high));
  const relativeVolume=candle.volume/(prior.reduce((sum,r)=>sum+r.volume,0)/20);
  return {candle,level,relativeVolume,confirmed:candle.close>=level*1.001};
}
function downHour(technical){
  const h=technical?.oneHour;
  return h?.available&&(h.close<=h.ema20||h.ema20<=h.ema50);
}
function alignedFor(technical,{requireHour=true,requireSlowTrend=true}={}){
  if(requireHour&&requireSlowTrend) return technical?.aligned===true;
  if(!technical?.available) return false;
  const five=technical.fiveMinute, fifteen=technical.fifteenMinute;
  const hourOk=!requireHour||(Number.isFinite(technical.oneHour?.close)&&Number.isFinite(technical.oneHour?.ema20)&&
    technical.oneHour.close>technical.oneHour.ema20);
  const slowOk=!requireSlowTrend||(['fourHour','oneDay'].every(key=>
    Number.isFinite(technical[key]?.close)&&Number.isFinite(technical[key]?.ema20)&&technical[key].close>technical[key].ema20));
  return five?.bullish===true&&fifteen?.bullish===true&&hourOk&&slowOk;
}
// Shared technical checks. Defaults keep the official paperbot rules identical;
// shadow entry variants can switch off one condition at a time.
export function entryTechnicalState(technical,options={}){
  const minRelativeVolume=options.minRelativeVolume??VOLUME;
  const available=technical?.available===true;
  const five=technical?.fiveMinute, fifteen=technical?.fifteenMinute;
  return {
    aligned:available&&alignedFor(technical,options),
    structure:available&&(five?.breakout===true||five?.retest===true)&&(fifteen?.breakout===true||fifteen?.retest===true),
    volumeConfirmed:available&&Math.max(Number(five?.volumeRatio)||0,Number(fifteen?.volumeRatio)||0)>=minRelativeVolume
  };
}
export function assessPaperEntry({candles,technical,quote,verticalMove,now,...entryOptions}){
  if(verticalMove) return skip('vertical-spike');
  const q=quoteCheck(quote,now);
  if(q) return q==='wide-spread'?skip(q):wait(q);
  const bars=closedBars(candles,now);
  if(!bars||!technical?.available) return wait('candles-missing');
  if(entryOptions.requireHour!==false&&downHour(technical)) return wait('hour-conflict');
  const minVolume=entryOptions.minRelativeVolume??VOLUME;
  if(!entryTechnicalState(technical,entryOptions).aligned) return wait('trend-unconfirmed');
  const last=bars.at(-1), current=breakoutAt(bars,24);
  // A recent high-volume break may be retested, but a close back under the level
  // defeats that retest. Never infer a successful retest from a wick alone.
  for(let i=23;i>=21;i--){
    const past=breakoutAt(bars,i);
    if(!past.confirmed||past.relativeVolume<minVolume) continue;
    if(bars.slice(i+1).some(r=>r.close<past.level)) return skip('failed-retest');
    if(last.low<=past.level*1.003 && last.close>=past.level && last.close>last.open){
      if(quote.ask>past.level*1.012) return wait('too-far-from-level');
      if(quote.bid<past.level) return wait('level-not-held');
      return {action:'allow',reason:'successful-retest',level:past.level,closedAt:last.timestamp+BAR,relativeVolume:past.relativeVolume};
    }
  }
  if(last.high>current.level && last.close<current.level) return skip('false-breakout');
  if(!current.confirmed) return wait('no-confirmed-break');
  if(current.relativeVolume<minVolume) return wait('low-breakout-volume');
  if(quote.ask>current.level*1.012) return wait('too-far-from-level');
  if(quote.bid<current.level) return wait('level-not-held');
  return {action:'allow',reason:'volume-breakout',level:current.level,closedAt:last.timestamp+BAR,relativeVolume:current.relativeVolume};
}
export function checkPendingEntry(rule,candidate,quote,now,entryOptions={}){
  // Undefined postpones a simulated fill. False invalidates the simulated signal.
  if(quoteCheck(quote,now)) return undefined;
  const bars=closedBars(candidate?.candles,now);
  if(!bars||!candidate?.technical?.available||!(rule?.level>0)) return undefined;
  const last=bars.at(-1);
  const aligned=entryTechnicalState(candidate.technical,entryOptions).aligned;
  if((entryOptions.requireHour!==false&&downHour(candidate.technical))||last.close<rule.level||
    (last.timestamp+BAR>rule.closedAt && candidate.setupStudy?.patterns?.includes('bearishEngulfing'))) return false;
  if(quote.bid<rule.level || !aligned) return undefined;
  return true;
}
