import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetRequest, parseBudgetResult, STORAGE_LIMITS, MAX_31_DAY_BYTES, budgetKey, availableDailyAllowance } from '../lib/storage-budget.js';
import { claimSourceRefresh, beginPaperCycle, commitPaperCycle, loadState, readSources, writeSource, encodeStoredJson, decodeStoredJson } from '../lib/store.js';
import { redisTestCommand } from './redis-test-client.js';

test('daily limits leave 2.25 GB over 31 days; days do not borrow unused allowance',()=>{
  assert.equal(MAX_31_DAY_BYTES,7750000000);
  assert.equal(Object.values(STORAGE_LIMITS).reduce((n,x)=>n+x.commands,0)*31,496000);
  assert.ok((1440+24)*8 < STORAGE_LIMITS.paper.commands,'full minute scheduler plus hourly backup fits every day');
  assert.notEqual(budgetKey(Date.parse('2026-11-02T23:59:59Z')),budgetKey(Date.parse('2026-11-03T00:00:00Z')));
  assert.equal(availableDailyAllowance(24000,Date.parse('2026-11-02T00:00:00Z')),1000);
  assert.equal(availableDailyAllowance(24000,Date.parse('2026-11-02T12:00:00Z')),13000);
  const r=budgetRequest('return true',[],[],{lane:'sources',commands:3});
  assert.ok(r.at(-4)>Buffer.byteLength(JSON.stringify(r)));
  const otherTime=budgetRequest('return true',[],[],{lane:'sources',commands:3,now:Date.now()+5000});
  assert.equal(r[1],otherTime[1],'time-dependent allowances do not generate new Lua scripts');
  assert.throws(()=>parseBudgetResult('{"denied":true}'),/daily_budget_exhausted/);
});

test('real Redis: atomic daily budgets, concurrent calls, locked lossless updates and no oversized uploads',
  {skip:!process.env.REDIS_TEST_PORT},async()=>{
    const original=globalThis.fetch, oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL='https://redis.test';process.env.UPSTASH_REDIS_REST_TOKEN='test';
    const calls=[];
    globalThis.fetch=async(url,options)=>{
      assert.equal(url,'https://redis.test');const parts=JSON.parse(options.body);calls.push(parts);
      return {ok:true,json:async()=>({result:await redisTestCommand(parts)})};
    };
    try {
      await redisTestCommand(['FLUSHDB']);
      // Redis status replies are {ok:'OK'} inside Lua, not a JSON string.
      assert.deepEqual(JSON.parse(await redisTestCommand(['EVAL',
        "return cjson.encode(redis.call('SET',KEYS[1],'1','NX','EX',60))",1,'status-probe'])),{ok:'OK'});
      assert.equal(await claimSourceRefresh('context',3600),true,'first claim must start the refresh');
      assert.equal(await claimSourceRefresh('context',3600),false,'shared claim prevents duplicate refreshes');
      await redisTestCommand(['DEL','crypto-kansen-ai:sources:v1:refresh:context']);
      assert.equal(await claimSourceRefresh('context',3600),true,'refresh can resume after expiry/removal');

      const key='crypto-kansen-ai:paper-state:v2';
      const state={mode:'paper',initialCash:5,cash:4.28,position:null,events:[{type:'old',note:'history'.repeat(1000)}]};
      await redisTestCommand(['SET',key,JSON.stringify(state)]);
      assert.deepEqual(await loadState(()=>{throw Error('missing')}),state);
      const cycle=await beginPaperCycle();assert.deepEqual(cycle.state,state);
      assert.equal(await beginPaperCycle(),null,'parallel worker never obtains the same lock');
      await commitPaperCycle(state,cycle);
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',key])),state);
      assert.equal(await redisTestCommand(['GET',key+':lock']),null);
      await assert.rejects(commitPaperCycle({...state,cash:99},cycle),/paper_lock_expired/);
      const stamp=Date.parse('2026-11-03T23:59:59Z');
      await redisTestCommand(['SET',budgetKey(stamp),JSON.stringify({dashboard:{bytes:9900000,commands:0}})]);
      const request=()=>budgetRequest('return true',[],[],{lane:'dashboard',commands:3,extraBytes:60000,now:stamp});
      const results=await Promise.all(Array.from({length:8},()=>redisTestCommand(request()).then(JSON.parse)));
      assert.equal(results.filter(x=>!x.denied).length,1,'parallel callers share one counter');
      const next=await redisTestCommand(budgetRequest('return true',[],[],{lane:'dashboard',commands:3,now:stamp+86400000}));
      assert.equal(JSON.parse(next).denied,undefined,'next day receives only its own fixed allowance');
      await writeSource('context',{data:'abc'.repeat(10000)});
      assert.deepEqual(await readSources(['context','missing']),[{data:'abc'.repeat(10000)},null]);
      const sourceBefore=JSON.parse(await redisTestCommand(['GET',budgetKey()])).sources.commands;
      for(let i=0;i<6;i++){
        const minute=await beginPaperCycle();
        assert.deepEqual(minute.context,{data:'abc'.repeat(10000)});
        await commitPaperCycle(state,minute);
      }
      const meter=JSON.parse(await redisTestCommand(['GET',budgetKey()]));
      assert.equal(meter.sources.commands,sourceBefore,'six tracked minute cycles use no separate source-lane reads');
      const dayKey=budgetKey();
      await redisTestCommand(['SET',dayKey,JSON.stringify({sources:{bytes:40000000,commands:0},paper:{bytes:0,commands:0},dashboard:{bytes:0,commands:0}})]);
      const before=calls.length;
      await assert.rejects(writeSource('news',{data:'large'.repeat(200000)}),/daily_budget_exhausted/);
      assert.equal(calls.length,before+1);
      assert.ok(Buffer.byteLength(JSON.stringify(calls.at(-1)))<10000,'denied write sends only small preflight');
      const essential=await beginPaperCycle();assert.ok(essential,'source exhaustion preserves paper lane');
      await commitPaperCycle(state,essential);
      await redisTestCommand(['SET',dayKey,JSON.stringify({paper:{bytes:200000000,commands:0}})]);
      const unchanged=await redisTestCommand(['GET',key]);
      await assert.rejects(beginPaperCycle(),/daily_budget_exhausted/);
      assert.equal(await redisTestCommand(['GET',key]),unchanged);
      assert.equal(await redisTestCommand(['GET',key+':lock']),null);
      await redisTestCommand(['SET',dayKey,JSON.stringify({dashboard:{bytes:0,commands:500}})]);
      await assert.rejects(loadState(()=>{throw Error('must not manufacture state')}),/daily_budget_exhausted/);
      await redisTestCommand(['SET',dayKey,'{}']);
      await redisTestCommand(['SET',key,encodeStoredJson(state)]);
      const growth=await beginPaperCycle();const grown={...state,events:[...state.events,{data:Array.from({length:30000},(_,i)=>String(i*7919)).join(',')}]};
      await commitPaperCycle(grown,growth);
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',key])),grown,'larger writes preflight growth without losing events');
    } finally {
      globalThis.fetch=original;
      if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
      if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
    }
  });
