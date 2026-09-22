import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareWeek, heartbeat, scanDue } from '../lib/cadence.js';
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
  state=heartbeat(state,1000000,true);
  assert.equal(state.cadence.ready,false);
  assert.equal(state.cadence.delayed,1);
});
test('idle scans five minutes; pending and open positions one minute', () => {
  const state={lastCheck:{checkedAt:1000}};
  assert.equal(scanDue(state,61000),false);
  assert.equal(scanDue(state,301000),true);
  assert.equal(scanDue({...state,position:{}},61000),true);
  assert.equal(scanDue({...state,pending:{}},61000),true);
});
