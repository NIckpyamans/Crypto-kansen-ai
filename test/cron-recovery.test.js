import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/cron.js';
import {initialLedger} from '../lib/paper.js';
import {decodeStoredJson} from '../lib/store.js';
import {budgetMock} from './budget-mock.js';

test('trusted cron commits the existing paper ledger and responds while a source is still pending', async () => {
  const requestContext=Symbol.for('@vercel/request-context');
  const previous={fetch:globalThis.fetch,context:globalThis[requestContext]};
  const env={VERCEL:'1',CRON_SECRET:'test',UPSTASH_REDIS_REST_URL:'https://redis.test',UPSTASH_REDIS_REST_TOKEN:'test'};
  const previousEnv=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  const startedAt=Date.now()-60000;
  const key='crypto-kansen-ai:paper-state:v2';
  const event={type:'paper-continued',id:'paper-continuous-2026-10-09',at:startedAt};
  const db=new Map([[key,JSON.stringify({...initialLedger(),startedAt,cash:3.24,realized:-1.76,events:[event]})]]);
  const json=data=>({ok:true,json:async()=>data,text:async()=>JSON.stringify(data)});
  let pending,release;
  const blocked=new Promise(resolve=>{release=resolve;});
  let catalogRequested=false, catalogResolved=false;
  globalThis[requestContext]={get:()=>({waitUntil:promise=>{pending=promise;}})};
  globalThis.fetch=async (url,options)=>{
    if (url==='https://redis.test') {
      const p=JSON.parse(options.body);
      if (p[0]==='EVAL' && p[1].includes('if not prior[1]')) {
        return json({result:JSON.stringify({value:{raw:db.get(key),token:p[8]},budget:{day:'test'}})});
      }
      if (p[0]==='EVAL' && p[2]===2 && !p[1].includes('storage-budget-v1')) {
        db.set(key,p[6]);
        return json({result:1});
      }
      const result=budgetMock(p,db);
      if (result) return json(result);
      if (p[0]==='SET') {db.set(p[1],p[2]);return json({result:'OK'});}
      throw Error('unexpected redis command');
    }
    if (url==='https://api.bitvavo.com/v2/markets') {
      catalogRequested=true;
      await blocked;
      catalogResolved=true;
      return json([{market:'BTC-EUR',base:'BTC',quote:'EUR',status:'trading'}]);
    }
    if (url.endsWith('v2/assets')) return json([{symbol:'BTC',name:'Bitcoin'}]);
    if (url.includes('/ticker/24h') || url.includes('/candles')) return json([]);
    if (url.includes('api.kraken.com')) return json({error:[],result:{}});
    throw Error('optional or fallback provider unavailable in fixture');
  };
  try {
    let code,body;
    const response={status(n){code=n;return this;},json(data){body=data;return this;}};
    await handler({method:'GET',headers:{authorization:'Bearer test','x-paper-scheduler':'1'}},response);
    assert.equal(code,200);
    assert.equal(body.mode,'paper');
    assert.equal(body.trusted,true);
    assert.equal(body.liveTrading,false);
    assert.equal(body.contextRefresh,'queued');
    assert.ok(pending);
    assert.equal(catalogResolved,false);
    const saved=decodeStoredJson(db.get(key));
    assert.equal(saved.cash,3.24);
    assert.equal(saved.realized,-1.76);
    assert.deepEqual(saved.events[0],event);
    assert.equal(saved.position,null);
    assert.equal(saved.cadence.streak,1);
    release();
    await pending;
    assert.equal(catalogRequested,true);
    assert.equal(decodeStoredJson(db.get('crypto-kansen-ai:sources:v1:context')).sources.markets.data[0].market,'BTC-EUR');
  } finally {
    release();
    await pending?.catch(()=>{});
    globalThis.fetch=previous.fetch;
    if (previous.context===undefined) delete globalThis[requestContext];
    else globalThis[requestContext]=previous.context;
    for (const [k,v] of Object.entries(previousEnv)) {
      if (v===undefined) delete process.env[k]; else process.env[k]=v;
    }
  }
});
