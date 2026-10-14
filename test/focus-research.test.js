import test from 'node:test';
import assert from 'node:assert/strict';
import { updateFocusResearch, focusResearchSummary } from '../lib/focus-research.js';

const start=Date.parse('2026-10-15T10:00:00Z');
const quote=(symbol,at,bid,ask=bid*1.002)=>({symbol,at,bid,ask,volumeQuote:1000000});
const market=(at,sol,confirmed=false)=>({
  quotes:{SOL:quote('SOL',at,sol),SUI:quote('SUI',at,1)},
  tracked:{SOL:{technical:{available:true}},SUI:{technical:{available:true}}},
  candidates:confirmed?[{symbol:'SOL',confirmed:true}]:[],
  health:{scanMode:'market',entryReady:true}
});
test('prospective focus observations never touch official paper cash or events',()=>{
  const state={mode:'paper',cash:5,events:[{type:'opened'}],
    cadence:{ready:true},awaitingScheduler:false};
  updateFocusResearch(state,market(start,100,true),start);
  assert.equal(state.cash,5);
  assert.deepEqual(state.events,[{type:'opened'}]);
  assert.equal(state.focusResearch.signals.length,1);
  const signal=state.focusResearch.signals[0];
  assert.equal(signal.after1h,undefined);
  updateFocusResearch(state,market(start+3600000,102),start+3600000);
  assert.ok(signal.after1h.netEur>0);
  assert.equal(signal.after1h.bid,102);
  assert.equal(state.focusResearch.signals.length,1);
});
test('stale quotes cannot create signals or future profits; outages remain visible',()=>{
  const state={cadence:{ready:true},awaitingScheduler:false};
  updateFocusResearch(state,market(start-180000,100,true),start);
  assert.equal(state.focusResearch.signals.length,0);
  assert.equal(state.focusResearch.days[Object.keys(state.focusResearch.days)[0]].SOL.missingQuotes,1);
  updateFocusResearch(state,market(start+300000,100,true),start+300000);
  updateFocusResearch(state,market(start+3600000-180000,150),start+3600000);
  const signal=state.focusResearch.signals[0];
  assert.equal(signal.after1h,undefined);
  assert.ok(signal.missing>0);
});
test('missing candles and scheduler gate do not produce a confirmed shadow signal',()=>{
  const state={cadence:{ready:false},awaitingScheduler:true};
  const data=market(start,100,true);
  data.tracked.SOL.technical.available=false;
  updateFocusResearch(state,data,start);
  const summary=focusResearchSummary(state.focusResearch);
  assert.equal(summary.signals,0);
  assert.equal(summary.days[Object.keys(summary.days)[0]].SOL.missingFrames,1);
  assert.equal(summary.days[Object.keys(summary.days)[0]].SOL.notConfirmed,1);
});
