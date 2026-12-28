import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { classifySetups, updateSetupStudy, setupStudySummary } from '../lib/setup-study.js';
import { updateResearch, researchSummary } from '../lib/research.js';

const BAR=300_000,HOUR=3_600_000, now=Date.parse('2026-07-12T10:00:00Z');
const rows=()=>Array.from({length:21},(_,i)=>({timestamp:now-(21-i)*BAR,open:100,close:100,high:101,low:99,volume:10}));
const frame={available:true,ema20:99,ema50:98};
const technical={fiveMinute:frame,fifteenMinute:frame,oneHour:frame};
const market=(at=now)=>({health:{entryReady:true,scanMode:'market'}, quotes:{BTC:{at,bid:99,ask:100}},
  candidates:[{symbol:'BTC',liquid:true,quote:{at,bid:99,ask:100},setupStudy:{closedAt:at,setups:['breakout'],patterns:['hammer'],volumeRatio:2}}]});

test('labels only fresh, valid, complete 5m bars; flags breakout, trend and momentum',()=>{
  const bars=rows();
  Object.assign(bars.at(-1),{open:100,high:103,close:102,volume:18});
  const result=classifySetups([...bars,{...bars.at(-1),timestamp:now,close:1000}],technical,now);
  assert.deepEqual(result.setups,['trendFollowing','breakout','momentum']);
  assert.equal(result.closedAt,now);
  assert.equal(classifySetups(bars,technical,now+BAR),null);
  assert.equal(classifySetups(bars.filter((_,i)=>i!==4),technical,now),null);
  bars[2].volume=Infinity;
  assert.equal(classifySetups(bars,technical,now),null);
});

test('distinguishes bearish engulfing, hammer, pullback and mean reversion on synthetic bars',()=>{
  let bars=rows();
  Object.assign(bars.at(-2),{open:99,close:100});
  Object.assign(bars.at(-1),{open:101,close:98,low:97,high:102});
  assert.ok(classifySetups(bars,technical,now).patterns.includes('bearishEngulfing'));
  bars=rows(); Object.assign(bars.at(-1),{open:98,close:99,low:95,high:99.2});
  assert.ok(classifySetups(bars,{...technical,fiveMinute:{...frame,retest:true}},now).patterns.includes('hammer'));
  assert.ok(classifySetups(bars,{...technical,fiveMinute:{...frame,retest:true}},now).setups.includes('pullback'));
  Object.assign(bars.at(-2),{open:97,close:97,low:95});
  assert.ok(classifySetups(bars,{...technical,fifteenMinute:{available:true,ema20:100,ema50:100}},now).setups.includes('meanReversion'));
});

test('gates entries on healthy market scans and deduplicates without requiring a positive label',()=>{
  const m=market();
  for(const health of [{entryReady:false,scanMode:'market'},{entryReady:true,scanMode:'position'}]) {
    assert.equal(updateSetupStudy(null,{...m,health},now),null);
  }
  m.candidates[0].setupStudy.setups=[];
  const out=updateSetupStudy(null,m,now);
  updateSetupStudy(out,market(now+BAR),now+BAR);
  assert.equal(out.observations.length,1);
  assert.equal(out.observations[0].block,'12–18'); // Amsterdam daylight saving; 10 UTC.
  assert.equal(setupStudySummary(out).setups.breakout[1].count,0);
});

test('uses later fresh bids, subtracts modeled costs, and excludes unobserved horizons',()=>{
  const state=updateSetupStudy(null,market(),now);
  updateSetupStudy(state,{quotes:{BTC:{at:now+HOUR-100,bid:200,ask:201}}},now+HOUR);
  assert.equal(state.observations[0].h1,undefined);
  updateSetupStudy(state,{quotes:{BTC:{at:now+HOUR+100,bid:101,ask:102}}},now+HOUR+100);
  updateSetupStudy(state,{quotes:{}},now+4*HOUR+3*HOUR+31*60000);
  const study=setupStudySummary(state);
  assert.equal(study.baseline[1].count,1);
  assert.ok(Math.abs(study.setups.breakout[1].averageNetPercent - 100*(101*.995/(100*1.005)-1))<1e-10);
  assert.equal(study.patterns.hammer[4].count,0);
  assert.equal(study.patterns.hammer[4].missed,1);
  assert.equal(study.patterns.hammer[4].averageNetPercent,null);
});

test('caps storage and records alongside untouched account state and old research',()=>{
  const state={cash:3.24,events:[],trades:[{symbol:'ABC'}],position:null,research:{since:now,episodes:[],watches:[]}};
  const input=structuredClone(state);
  updateResearch(state,input,market(),now);
  assert.deepEqual({...state,research:input.research},input);
  assert.equal(researchSummary(state.research).setupStudy.count,1);
  const study={since:now,observations:Array.from({length:140},()=>({...state.research.setupStudy.observations[0]}))};
  assert.equal(updateSetupStudy(study,{},now).observations.length,120);
});

test('dashboard renders study even without any published trades',()=>{
  const src=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const html={};
  const context={document:{querySelector(k){return html[k]||=( {} );}}, pct:new Intl.NumberFormat('nl-NL'),
    euro:new Intl.NumberFormat('nl-NL'), dateTime:String,escapeHtml:String};
  const s=researchSummary({since:now,episodes:[],watches:[],setupStudy:updateSetupStudy(null,market(),now)});
  vm.runInNewContext(src.slice(src.indexOf('function renderSetupStudy'),src.indexOf("document.querySelectorAll('[data-view]')"))+"\nrenderResearch(summary)",{...context,summary:s});
  assert.match(html['#research-results'].innerHTML,/Trend volgen/);
  assert.match(html['#research-results'].innerHTML,/12–18 uur/);
});
