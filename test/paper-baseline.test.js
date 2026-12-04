import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startPaper20} from '../lib/paper-baseline.js';
const market = {health:{entryReady:true}};
const state = {mode:'paper',initialCash:5,cash:3.2416504261923493,
  realized:-1.7583495738076507,cadence:{ready:true}, events:[{type:'closed',net:-1.7583495738076507}]};
test('starts exactly at EUR 20 once while retaining the original history', () => {
  const next = startPaper20(state,market,100,true);
  assert.equal(next.cash,20);
  assert.equal(next.realized,state.realized);
  assert.deepEqual(next.events[0],state.events[0]);
  assert.equal(next.events[1].adjustment,20-state.cash);
  assert.equal(startPaper20(next,market,200,true),next);
  assert.equal(state.events.length,1);
});
test('waits for trusted ready cadence, complete entry data, and a flat ledger', () => {
  for (const patch of [{cadence:{ready:false}},{awaitingScheduler:true},{position:{}},{pending:{}},{paused:true},{initialCash:20}]) {
    const candidate = {...state,...patch};
    assert.equal(startPaper20(candidate,market,100,true),candidate);
  }
  assert.equal(startPaper20(state,market,100,false),state);
  assert.equal(startPaper20(state,{health:{entryReady:false}},100,true),state);
});
