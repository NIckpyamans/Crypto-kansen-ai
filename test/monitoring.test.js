import test from 'node:test';
import assert from 'node:assert/strict';
import { initialLedger, publish, observe, startTrial } from '../lib/paper.js';
import { advancePaperTrial } from '../lib/engine.js';
import { summarizeTimeFrame } from '../lib/technical.js';
import { quotesFromTickers, collectMarket } from '../lib/market.js';

const signal = {symbol:'BTC',entry:100,entryLow:99.6,stop:99.1,target:105,allocation:5,expiresAt:1000000,confirmed:true};
test('unknown trend cannot fill; tracked coin outside ranking can fill and close net of costs', () => {
  let state = publish(startTrial(initialLedger(),1000),signal,1000);
  const market = {regime:'neutral',candidates:[],quotes:{BTC:{symbol:'BTC',bid:99.7,ask:99.8,at:2000}}};
  state = advancePaperTrial(state,market,2000);
  assert.equal(state.position,null);
  assert.ok(state.pending);
  market.tracked = {BTC:{technical:{available:true,fiveMinute:{bullish:true},fifteenMinute:{bullish:true},oneHour:{bullish:true},fourHour:{bullish:true}}}};
  market.quotes.BTC.at=3000;
  state=advancePaperTrial(state,market,3000);
  assert.ok(state.position);
  const units=state.position.units;
  market.regime='unknown';market.tracked={};market.quotes.BTC={symbol:'BTC',bid:105,ask:105.1,at:4000};
  state=advancePaperTrial(state,market,4000);
  assert.equal(state.position,null);
  assert.ok(Math.abs(state.realized-(units*105*.9975-5))<1e-9);
  assert.equal(state.wins,1);
});
test('missing trends do not prevent price-stop execution', () => {
  let state=observe(publish(initialLedger(),signal,1000),{symbol:'BTC',bid:99.7,ask:99.8,at:2000,valid:true},2000);
  state=advancePaperTrial(state,{regime:'unknown',candidates:[],quotes:{BTC:{symbol:'BTC',bid:98.9,ask:99,at:3000}}},3000);
  assert.equal(state.position,null);
  assert.equal(state.events.find(e=>e.type==='closed').reason,'stop');
});
test('stale candles and last-price-only quotes are not executable data', () => {
  const rows=Array.from({length:60},(_,i)=>[i*3600000,100,101,99,100,5]);
  assert.equal(summarizeTimeFrame(rows,{now:100*3600000,intervalMs:3600000}).reason,'stale_candles');
  assert.deepEqual(quotesFromTickers([{market:'BTC-EUR',last:'100'}],1000),{});
});
test('CoinGecko outage retains Bitvavo quotes and explicit per-frame errors', async () => {
  const original=globalThis.fetch;
  globalThis.fetch=async url=> {
    if(url.includes('/ticker/24h')) return {ok:true,json:async()=>[{market:'BTC-EUR',bid:'99',ask:'100',timestamp:1000}]};
    throw Error('source down');
  };
  try {
    const market=await collectMarket(1000,['BTC']);
    assert.equal(market.regime,'unknown');assert.equal(market.health.ok,false);
    assert.equal(market.quotes.BTC.bid,99);
    assert.equal(market.health.frames.BTC.oneHour.reason,'source_unavailable');
    assert.equal(market.candidates.length,0);
  } finally {globalThis.fetch=original;}
});
