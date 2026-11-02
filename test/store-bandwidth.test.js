import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetMock } from './budget-mock.js';
import { encodeStoredJson, decodeStoredJson, storedPayloadBytes, loadState, saveState, readSource, writeSource, acquirePaperLock, releasePaperLock } from '../lib/store.js';

const ledger = {
  mode:'paper', initialCash:5, cash:5, position:null, pending:null,
  events:[{type:'paper-continued',at:1791500000000}],
  timingAudit:{samples:Array.from({length:3000},(_,i)=>({at:1791500000000+i*300000,mode:'market',expectedMs:300000,gapMs:300000,missed:0,healthy:true,durationMs:640}))}
};

test('large ledger is compressed without losing any history or changing the logical state',()=>{
  const encoded=encodeStoredJson(ledger);
  assert.ok(encoded.startsWith('gzip:v1:'));
  assert.deepEqual(decodeStoredJson(encoded),ledger);
  assert.deepEqual(decodeStoredJson(JSON.stringify(ledger)),ledger);
  assert.ok(storedPayloadBytes(ledger)<Buffer.byteLength(JSON.stringify(ledger))/4);
  assert.equal(encodeStoredJson({cash:5}),JSON.stringify({cash:5}));
  assert.throws(()=>decodeStoredJson('gzip:v1:broken'));
});

test('same ledger and source keys survive a legacy read and compressed write under the lock',async()=>{
  const oldFetch=globalThis.fetch;
  const oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL='https://redis.test';
  process.env.UPSTASH_REDIS_REST_TOKEN='test';
  const key='crypto-kansen-ai:paper-state:v2';
  const data=new Map([[key,JSON.stringify(ledger)]]);
  const calls=[];
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://redis.test');
    const parts=JSON.parse(options.body);
    calls.push(parts);
    const budget=budgetMock(parts,data);
    if(budget)return {ok:true,json:async()=>budget};
    const [op,k,value]=parts;
    let result;
    if(op==='GET') result=data.get(k)||null;
    else if(op==='SET') {
      result=parts.includes('NX')&&data.has(k)?null:'OK';
      if(result) data.set(k,value);
    } else if(op==='EVAL') {
      if(parts[1].includes("redis.call('SET'")) {
        result=data.get(parts[3])===parts[5]?1:0;
        if(result) data.set(parts[4],parts[6]);
      } else {
        result=data.get(parts[3])===parts[4]?1:0;
        if(result) data.delete(parts[3]);
      }
    } else throw Error(op);
    return {ok:true,json:async()=>({result})};
  };
  try {
    assert.deepEqual(await loadState(()=>{throw Error('unexpected_missing');}),ledger);
    const lock=await acquirePaperLock();
    assert.ok(lock);
    const next={...ledger,cash:4.75};
    await saveState(next,lock);
    assert.ok(data.get(key).startsWith('gzip:v1:'));
    assert.deepEqual(await loadState(()=>{throw Error('unexpected_missing');}),next);
    await writeSource('context',{data:ledger.timingAudit});
    assert.deepEqual(await readSource('context'),{data:ledger.timingAudit});
    assert.ok(data.get('crypto-kansen-ai:sources:v1:context').startsWith('gzip:v1:'));
    await releasePaperLock(lock);
    assert.equal(data.has(key+':lock'),false);
    assert.equal(calls.filter(parts=>parts[0]==='SET'&&parts[1]===key).length,0);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldUrl===undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
    if(oldToken===undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
  }
});


