import test from 'node:test';
import assert from 'node:assert/strict';
import { updateResearch, researchSummary } from '../lib/research.js';
import { prepareWeek } from '../lib/cadence.js';

const t0=Date.parse('2026-09-28T09:00:00Z');
const quote=(at,bid,ask=bid*1.001)=>({symbol:'SOL',at,bid,ask});
const market=(at,bid,technical,mode='position')=>({quotes:{SOL:quote(at,bid)},tracked:{SOL:{technical}},candidates:[],health:{scanMode:mode}});
const frame=(at,close=100,ema20=99)=>({available:true,closedAt:at,close,ema20});
const trend=at=>({fiveMinute:frame(at),fifteenMinute:frame(at)});
const signal={symbol:'SOL',entryLow:99,entry:101,stop:98,target:105,allocation:5,expiresAt:t0+1800000,sourceAt:t0};

test('only prospectively published and filled signals enter the research registry',()=>{
  const previous={events:[]};
  const current={events:[{type:'published',at:t0,signal}],position:null};
  updateResearch(current,previous,market(t0,99,trend(t0)),t0);
  assert.equal(current.research.episodes[0].openedAt,undefined);
  assert.equal(current.research.episodes[0].variants,null);
  const after={...current,events:[...current.events,{type:'opened',at:t0+60000,symbol:'SOL',price:100,units:5/(100*1.005)}],position:{stop:98}};
  updateResearch(after,current,market(t0+60000,100,trend(t0+60000)),t0+60000);
  assert.equal(after.research.episodes[0].observations,0);
  assert.ok(after.research.episodes[0].variants.structuralExit);
});

test('high RSI alone never triggers a structural shadow exit, hard stop remains active',()=>{
  let previous={events:[]};
  let state={events:[{type:'published',at:t0,signal},{type:'opened',at:t0+60000,symbol:'SOL',price:100,units:5/(100*1.005)}],position:{stop:98}};
  updateResearch(state,previous,market(t0+60000,100,trend(t0+60000)),t0+60000);
  previous=structuredClone(state);
  const hot={fiveMinute:{...frame(t0+300000),rsi:84,bullish:false},fifteenMinute:{...frame(t0+300000),rsi:82,bullish:false}};
  updateResearch(state,previous,market(t0+360000,100,hot),t0+360000);
  assert.equal(state.research.episodes[0].variants.structuralExit.closedAt,undefined);
  previous=structuredClone(state);
  updateResearch(state,previous,market(t0+420000,97,hot),t0+420000);
  assert.equal(state.research.episodes[0].variants.structuralExit.reason,'stop');
  assert.ok(state.research.episodes[0].variants.structuralExit.net < 0);
});

test('exit alternatives use future Bitvavo bids and both sides of fees, not old trades',()=>{
  const before={events:[]};
  const state={events:[{type:'published',at:t0,signal},{type:'opened',at:t0+60000,symbol:'SOL',price:100,units:5/(100*1.005)}],position:{stop:98}};
  updateResearch(state,before,market(t0+60000,100,trend(t0+60000)),t0+60000);
  updateResearch(state,structuredClone(state),market(t0+120000,102,trend(t0+120000)),t0+120000);
  const episode=state.research.episodes[0];
  assert.equal(episode.variants.earlyTarget.reason,'target');
  assert.ok(Math.abs(episode.variants.earlyTarget.net-(5/1.005*1.02*.995-5))<1e-10);
  assert.equal(episode.variants.longerTarget.closedAt,undefined);
  const count=episode.observations;
  updateResearch(state,structuredClone(state),market(t0+120001,150,trend(t0+120001)),t0+300000);
  assert.equal(episode.observations,count,'stale bid cannot produce a shadow profit');
});

test('missing observations exclude incomplete comparisons; 2% watches never open trades',()=>{
  const state={events:[]};
  const before={events:[]};
  const candidate={symbol:'SOL',quote:quote(t0,100),change24h:2.5,liquid:true,verticalMove:false,confirmed:false,technical:{fiveMinute:{volumeRatio:2}}};
  updateResearch(state,before,{...market(t0,100,trend(t0),'market'),candidates:[candidate]},t0);
  assert.equal(state.research.watches.length,1);
  assert.equal(state.events.length,0);
  assert.equal(researchSummary(state.research).cohorts['2–5%'].count,0);
});

test('research observations survive a later trial reset without mixing paper balances',()=>{
  const previous={events:[],reviewedAt:t0,mode:'paper',cash:4.2,realized:-0.8,
    research:{version:1,since:t0,episodes:[{symbol:'SOL'}],watches:[]}};
  const next=prepareWeek(previous);
  assert.equal(next.cash,50);
  assert.deepEqual(next.research,previous.research);
  assert.equal(next.previousTrials.length,1);
});
