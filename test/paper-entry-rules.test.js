import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPaperEntry, checkPendingEntry, ENTRY_RULE_VERSION } from '../lib/paper-entry-rules.js';
import { advancePaperTrial } from '../lib/engine.js';
import { initialLedger } from '../lib/paper.js';

const BAR=300_000, now=Date.parse('2026-12-03T13:00:00Z');
const bars=()=>Array.from({length:25},(_,i)=>({timestamp:now-(25-i)*BAR,open:99,high:100,low:98.5,close:99.5,volume:10}));
const frame={available:true,close:102,ema20:100,ema50:99,bullish:true};
const tech={available:true,aligned:true,oneHour:frame,fiveMinute:frame,fifteenMinute:frame};
const quote=(at=now)=>({symbol:'BTC',at,bid:100.35,ask:100.45});
const breakout=()=>{const c=bars();Object.assign(c.at(-1),{open:99.6,high:100.8,close:100.5,volume:20});return c;};
const check=(candles,overrides={})=>assessPaperEntry({candles,technical:tech,quote:quote(),now,...overrides});

test('allows an above-level volume breakout; postpones identical breakout on low volume',()=>{
  let cs=breakout();
  assert.equal(check(cs).reason,'volume-breakout');
  cs.at(-1).volume=11;
  assert.deepEqual(check(cs),{action:'wait',reason:'low-breakout-volume'});
});
test('distinguishes held retest, failed retest and wick-only false breakout',()=>{
  const cs=bars();
  Object.assign(cs[22],{open:99.6,low:99.4,high:100.8,close:100.6,volume:20});
  Object.assign(cs[23],{open:100.6,low:100.3,high:100.7,close:100.4});
  Object.assign(cs[24],{open:100.1,low:99.99,high:100.6,close:100.4});
  assert.equal(check(cs).reason,'successful-retest');
  cs[24].close=99.99;
  assert.equal(check(cs).reason,'failed-retest');
  const bs=bars();bs.at(-1).high=101;
  assert.equal(check(bs).reason,'false-breakout');
});
test('rejects gaps, stale quotes, wide spread and vertical spikes; waits on conflicting trend and chase',()=>{
  const c=breakout();
  assert.equal(check(c.filter((_,i)=>i!==4)).reason,'candles-missing');
  assert.equal(check(c,{quote:quote(now-90_001)}).reason,'quote-not-fresh');
  assert.equal(check(c,{quote:{...quote(),bid:100}}).reason,'wide-spread');
  assert.equal(check(c,{verticalMove:true}).reason,'vertical-spike');
  assert.equal(check(c,{technical:{...tech,oneHour:{...frame,ema20:99,ema50:100}}}).reason,'hour-conflict');
  assert.equal(check(c,{quote:{...quote(),bid:102,ask:102.05}}).reason,'too-far-from-level');
});
test('a later broken level invalidates the simulated signal; missing data pauses',()=>{
  const c=breakout(), rule=check(c);
  const later=now+1000, q=quote(later);
  assert.equal(checkPendingEntry(rule,{candles:c,technical:tech},q,later),true);
  assert.equal(checkPendingEntry(rule,{candles:[],technical:tech},q,later),undefined);
  assert.equal(checkPendingEntry(rule,{candles:bars(),technical:tech},q,later),false);
  assert.equal(checkPendingEntry(rule,{candles:c,technical:tech},{...q,bid:100},later),undefined);
});
test('new paper policy publishes and fills only confirmed combinations, preserving stop and the original ledger',()=>{
  const state={...initialLedger(),cash:3.24,awaitingScheduler:false,cadence:{ready:true}};
  const c=breakout(), rule=check(c), market={regime:'risk-on',entryPolicyVersion:ENTRY_RULE_VERSION,
    health:{entryReady:true},quotes:{BTC:quote()},tracked:{BTC:{candles:c,technical:tech,eligible:true}}};
  const base={confirmed:true,quote:quote(),symbol:'BTC'};
  assert.equal(advancePaperTrial(state,{...market,candidates:[{...base,entryRule:{action:'wait'}}]},now).pending,null);
  assert.equal(advancePaperTrial({...state,cash:0.80},{...market,candidates:[{...base,entryRule:rule}]},now).pending,null);
  const signal=advancePaperTrial(state,{...market,candidates:[{...base,entryRule:rule}]},now);
  assert.equal(signal.pending.entryRule.reason,'volume-breakout');
  assert.equal(signal.cash,state.cash);
  const later={...market,candidates:[],quotes:{BTC:quote(now+1000)}};
  assert.equal(advancePaperTrial(signal,{...later,health:{entryReady:false}},now+1000).position,null);
  const fill=advancePaperTrial(signal,later,now+1000);
  assert.equal(fill.position.symbol,'BTC');
  const stopped=advancePaperTrial(fill,{...later,health:{entryReady:false},quotes:{BTC:{...quote(now+2000),bid:98,ask:98.1}}},now+2000);
  assert.equal(stopped.position,null);
  assert.equal(stopped.events.at(-1).reason,'stop');
  assert.equal(state.cash,3.24);
});
