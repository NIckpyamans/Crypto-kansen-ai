import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeat} from '../lib/cadence.js';
import {summarizeTimeFrame} from '../lib/technical.js';
import {updateResearch,researchSummary} from '../lib/research.js';
import {quoteEconomics} from '../lib/analyzer.js';

test('trusted scheduler gaps are counted separately by Amsterdam day',()=>{
  let state={};
  const start=Date.parse('2026-09-29T00:00:00Z');
  state=heartbeat(state,start,true);
  state=heartbeat(state,start+60000,true);
  state=heartbeat(state,start+181000,true);
  state=heartbeat(state,start+242000,false);
  const day=state.cadence.daily['2026-09-29'];
  assert.equal(day.calls,3);
  assert.equal(day.missed,1);
  assert.equal(day.longestGapMs,121000);
  assert.equal(day.delayed,1);
  state=heartbeat(state,start+302000,true);
  assert.equal(state.cadence.alert?.reason,'scheduler_delivery_gaps');
});

test('bid/ask cost preview explains gross and net before publication',()=>{
  const preview=quoteEconomics({ask:100,bid:99.8,at:123},5);
  assert.ok(preview.gross>preview.net);
  assert.ok(preview.spreadEurAtSize>0);
  assert.ok(Math.abs(preview.gross-preview.net-preview.fees)<1e-8);
});

test('insufficient closed candles retain last close time for diagnostic age',()=>{
  const now=Date.parse('2026-09-29T00:10:00Z');
  const frame=summarizeTimeFrame([[now-600000,1,2,1,2,100]],{now,intervalMs:300000});
  assert.equal(frame.reason,'insufficient_candles');
  assert.equal(frame.closedAt,now-300000);
});

test('new published entries prospectively compare +2 and +5 exits with costs',()=>{
  const now=Date.parse('2026-09-29T00:00:00Z');
  const signal={symbol:'BTC',entryLow:99,entry:100,stop:96,target:106,allocation:5,expiresAt:now+3600000};
  const before={events:[]};
  const state={events:[{type:'published',at:now,signal},{type:'opened',at:now+1,symbol:'BTC',price:100,units:5/(100*1.005)}],position:{stop:96}};
  updateResearch(state,before,{quotes:{BTC:{ask:100,bid:100,at:now+1}},health:{}},now+1);
  const episode=state.research.episodes[0];
  assert.deepEqual(Object.keys(episode.variants),['earlyTarget','fivePercentTarget','structuralExit','longerTarget']);
  updateResearch(state,state,{quotes:{BTC:{ask:105.5,bid:105,at:now+60000}},tracked:{BTC:{technical:{}}},health:{}},now+60000);
  assert.equal(episode.variants.earlyTarget.reason,'target');
  assert.equal(episode.variants.fivePercentTarget.reason,'target');
  assert.ok(episode.variants.fivePercentTarget.net>0);
  assert.equal(researchSummary(state.research).completed,0);
});
