import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareWeek, extendCurrentTrial, heartbeat, scanDue } from '../lib/cadence.js';
import { initialLedger } from '../lib/paper.js';
import { advancePaperTrial } from '../lib/engine.js';

test('archive old trial once, preserve history and wait for scheduler', () => {
  const old={...initialLedger(),reviewedAt:100,paused:true,events:[{type:'trial-finished'}]};
  const next=prepareWeek(old);
  assert.equal(next.cash,5);assert.equal(next.startedAt,null);assert.equal(next.awaitingScheduler,true);
  assert.deepEqual(next.previousTrials[0].events,old.events);
  assert.deepEqual(prepareWeek(next),next);
  const blocked=advancePaperTrial(next,{regime:'neutral',candidates:[],quotes:{}},1000);
  assert.equal(blocked.startedAt,null);
});
test('only spaced authenticated server heartbeats qualify; long gap blocks entries again', () => {
  let state=prepareWeek({...initialLedger(),reviewedAt:1});
  for(let i=1;i<=6;i++) state=heartbeat(state,i*60000,false);
  assert.equal(state.cadence.ready,false);
  for(let i=1;i<=6;i++) state=heartbeat(state,i*60000,true);
  assert.equal(state.cadence.ready,true);
  assert.equal(state.awaitingScheduler,true); // health must separately pass
  state.awaitingScheduler=false; // simulate a running trial after prior recovery
  state=heartbeat(state,1000000,true);
  assert.equal(state.cadence.ready,false);
  assert.equal(state.cadence.delayed,1);
  assert.equal(state.awaitingScheduler,true); // a new long gap must re-arm the gate
});
test('observed 80s then 40s scheduler jitter keeps six distinct trusted calls; missed minute resets', () => {
  let state=prepareWeek({...initialLedger(),reviewedAt:1});
  for(const at of [100000,160000,220000,300000,340000,402000]) state=heartbeat(state,at,true);
  assert.equal(state.cadence.streak,6);
  assert.equal(state.cadence.ready,true);
  assert.equal(state.cadence.delayed,0);
  assert.equal(state.cadence.recentLongGaps[0].gapMs,80000);
  state=heartbeat(state,422000,true); // retry too soon cannot manufacture a heartbeat
  assert.equal(state.cadence.checks,6);
  state=heartbeat(state,522000,true); // actual missed minute still blocks new entries
  assert.equal(state.cadence.streak,1);
  assert.equal(state.cadence.ready,false);
  assert.equal(state.cadence.delayed,1);
  assert.equal(state.cadence.recentLongGaps.at(-1).gapMs,120000);
});
test('idle scans five minutes; pending and open positions one minute', () => {
  const state={lastCheck:{checkedAt:1000}};
  assert.equal(scanDue(state,61000),false);
  assert.equal(scanDue(state,301000),true);
  assert.equal(scanDue({...state,position:{}},61000),true);
  assert.equal(scanDue({...state,pending:{}},61000),true);
});

test('approved extra week is idempotent and preserves the live €5 ledger', () => {
  const originalEnd=Date.parse('2026-09-29T12:11:07.512Z');
  const original={...initialLedger(),startedAt:Date.parse('2026-09-22T12:11:07.512Z'),endsAt:originalEnd,cash:4.49,realized:-0.51,wins:0,losses:8,events:[{type:'opened',symbol:'BTC'}]};
  const extended=extendCurrentTrial(original,Date.parse('2026-09-26T15:20:00Z'));
  assert.equal(extended.endsAt,Date.parse('2026-10-06T12:11:07.512Z'));
  assert.equal(extended.cash,original.cash);
  assert.equal(extended.realized,original.realized);
  assert.equal(extended.losses,8);
  assert.deepEqual(extended.events[0],original.events[0]);
  assert.equal(extended.events[1].type,'trial-extended');
  assert.deepEqual(extendCurrentTrial(extended,Date.now()),extended);
  assert.equal(original.endsAt,originalEnd);
  assert.equal(extendCurrentTrial({...original,endsAt:originalEnd+1},Date.now()).endsAt,originalEnd+1);
});
