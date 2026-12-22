import test from 'node:test';
import assert from 'node:assert/strict';
import { advancePaperTrial } from '../lib/engine.js';
import { initialLedger, observe, publish, startTrial } from '../lib/paper.js';

const now = 1000000;
const signal = {symbol:'BTC',entry:100,entryLow:99.6,stop:99.1,target:105,allocation:5,expiresAt:now+60000,confirmed:true};
const state = () => ({...publish(startTrial(initialLedger(),now),signal,now),cadence:{ready:true}});
const market = (at, entryReady=true) => ({regime:'risk-on',health:{entryReady},
  quotes:{BTC:{symbol:'BTC',at,bid:99.7,ask:99.8}},candidates:[],
  tracked:{BTC:{eligible:true,technical:{available:true,fiveMinute:{bullish:true},fifteenMinute:{bullish:true}}}}});

test('a pending paper buy cannot fill when either market data or trusted cadence is unavailable', () => {
  const at=now+1000;
  for (const [s,m] of [[state(),market(at,false)],[{...state(),awaitingScheduler:true},market(at)],[{...state(),cadence:{ready:false}},market(at)]]) {
    const next=advancePaperTrial(s,m,at);
    assert.equal(next.position,null);
    assert.ok(next.pending);
    assert.equal(next.cash,50);
  }
  assert.ok(advancePaperTrial(state(),market(at),at).position);
});

test('a pending order expires without a quote and never fills when quotes return', () => {
  const at=signal.expiresAt;
  const next=advancePaperTrial(state(),{...market(at),quotes:{}},at);
  assert.equal(next.pending,null);
  assert.equal(next.events.at(-1).type,'expired');
  assert.equal(advancePaperTrial(next,market(at+1000),at+1000).position,null);
});

test('an open position still has a hard stop when entry is disabled; the entry quote cannot close it', () => {
  const entered=advancePaperTrial(state(),market(now+1000),now+1000);
  const old={symbol:'BTC',bid:98,ask:98.1,at:now+1000};
  assert.ok(observe(entered,old,now+2000).position);
  const at=now+3000;
  const next=advancePaperTrial({...entered,awaitingScheduler:true},
    {...market(at,false),quotes:{BTC:{...old,at}}},at);
  assert.equal(next.position,null);
  assert.equal(next.events.at(-1).reason,'stop');
  assert.equal(next.events.at(-1).price,98);
});
