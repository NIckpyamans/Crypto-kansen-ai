import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareWeek, continuePaper, extendCurrentTrial, heartbeat, scanDue, plannerSummary, schedulerDay } from '../lib/cadence.js';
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
  assert.equal(scanDue({...state,shadowPortfolios:{items:{early:{position:{symbol:'SOL'}}}}},61000),true);
  assert.equal(scanDue({...state,shadowPortfolios:{items:{early:{finishedAt:1}}}},61000),false);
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

test('continuous paper resumes only the known €5 ledger without reset or retroactive trades', () => {
  const end=Date.parse('2026-10-06T12:11:07.512Z');
  const now=end+3*86400000;
  const prior={...initialLedger(),startedAt:end-14*86400000,endsAt:end,reviewedAt:end,
    paused:true,cash:3.58,realized:-1.42,wins:0,losses:29,strategyVersion:'fast-paper-1',
    events:[{type:'published',at:end-1000,signal:{symbol:'SUI'}}]};
  const continued=continuePaper(prior,now);
  assert.equal(continued.endsAt,null); assert.equal(continued.cash,prior.cash);
  assert.equal(continued.losses,29); assert.equal(continued.paused,false);
  assert.equal(continued.awaitingScheduler,true);
  assert.deepEqual(continued.events[0],prior.events[0]);
  assert.equal(continued.events[1].at,now);
  assert.deepEqual(continuePaper(continued,now+60000),continued);
  assert.deepEqual(prior.events,[{type:'published',at:end-1000,signal:{symbol:'SUI'}}]);
});
test('normal one-minute scheduler jitter never invents missing minutes', () => {
  let state = initialLedger();
  let at = Date.parse('2026-12-08T08:00:00Z');
  state = heartbeat(state, at, true);
  for (let i = 1; i <= 30; i++) {
    // Alternate a late and an early delivery around the 60s target.
    at += i % 2 ? 76000 : 44000;
    state = heartbeat(state, at, true);
  }
  const day = state.cadence.daily[schedulerDay(at)];
  assert.equal(day.calls, 31);
  assert.equal(day.expected, 31);
  assert.equal(day.missed, 0);
  assert.equal(day.delayed, 0);
  assert.equal(day.coveragePercent, 100);
});

test('missing minute deliveries are counted once and the planner summary stays honest', () => {
  const at = Date.parse('2026-12-08T08:00:00Z');
  let state = initialLedger();
  for (let i = 0; i <= 5; i++) state = heartbeat(state, at + i * 60000, true);
  state = heartbeat(state, at + 8 * 60000, true); // minutes 6 and 7 never arrived
  const day = state.cadence.daily[schedulerDay(at)];
  assert.equal(day.calls, 7);
  assert.equal(day.expected, 9);
  assert.equal(day.missed, 2);
  const current = plannerSummary(state.cadence, at + 8 * 60000 + 30000);
  assert.equal(current.verdict, 'rebuilding');
  assert.equal(current.received, 7);
  assert.equal(current.expected, 9);
  assert.equal(current.missing, 2);
  assert.equal(current.alert, null);
  assert.equal(plannerSummary(state.cadence, at + 40 * 60000).verdict, 'stopped');
  assert.equal(plannerSummary(null).verdict, 'no_delivery');
  assert.equal(plannerSummary(null).expected, null);
});

test('wrong or absent paper register fails closed', () => {
  assert.throws(() => continuePaper(initialLedger(),Date.now()), /paper_state_unrecognized/);
  assert.throws(() => continuePaper({...initialLedger(),initialCash:20,startedAt:1,endsAt:Date.parse('2026-10-06T12:11:07.512Z')},Date.now()), /paper_state_unrecognized/);
  assert.throws(() => continuePaper({...initialLedger(),startedAt:1,endsAt:2},Date.now()), /paper_continuation_unrecognized/);
});
