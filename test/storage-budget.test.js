import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetRequest, parseBudgetResult, STORAGE_LIMITS, MAX_31_DAY_BYTES, COMMIT_HEADROOM, budgetKey, availableDailyAllowance, SOURCE_REFRESH_COMMAND_RESERVE, SOURCE_REFRESH_COMMAND_COST } from '../lib/storage-budget.js';
import { claimSourceRefresh, releaseSourceRefresh, beginPaperCycle, beginSchedulerTick, commitPaperCycle, commitSchedulerTick, loadState, readSources, writeSource, encodeStoredJson, decodeStoredJson } from '../lib/store.js';
import { redisTestCommand } from './redis-test-client.js';

test('daily limits leave more than 1.5 GB over 31 days; days do not borrow unused allowance',()=>{
  assert.equal(MAX_31_DAY_BYTES,8370000000);
  assert.ok(10000000000-MAX_31_DAY_BYTES>1500000000);
  assert.equal(Object.values(STORAGE_LIMITS).reduce((n,x)=>n+x.commands,0)*31,496000);
  assert.equal(1440*7 + 288*8 + 24*8,12576,'minute heartbeats, five-minute scans and hourly backups');
  assert.ok(12576 < STORAGE_LIMITS.paper.commands,'five-minute scans for every paper state fit every day');
  assert.notEqual(budgetKey(Date.parse('2026-11-02T23:59:59Z')),budgetKey(Date.parse('2026-11-03T00:00:00Z')));
  assert.equal(availableDailyAllowance(24000,Date.parse('2026-11-02T00:00:00Z')),1000);
  assert.equal(availableDailyAllowance(24000,Date.parse('2026-11-02T12:00:00Z')),13000);
  const r=budgetRequest('return true',[],[],{lane:'sources',commands:3});
  assert.ok(r.at(-8)>Buffer.byteLength(JSON.stringify(r)));
  const otherTime=budgetRequest('return true',[],[],{lane:'sources',commands:3,now:Date.now()+5000});
  assert.equal(r[1],otherTime[1],'time-dependent allowances do not generate new Lua scripts');
  assert.throws(()=>parseBudgetResult('{"denied":true}'),/daily_budget_exhausted/);
});

test('a full day of heartbeats and scans fits the paper byte budget with room for a growing ledger',()=>{
  const at=Date.parse('2026-11-02T12:00:00Z');
  const stateBytes=300000,snapshotBytes=2000,contextNewsBytes=25000;
  const tick=budgetRequest('return true',['scheduler','lock'],[],{lane:'paper',commands:7,extraBytes:COMMIT_HEADROOM,now:at});
  const scan=budgetRequest('return true',['state','lock','context','news'],['token'],{lane:'paper',commands:8,extraBytes:COMMIT_HEADROOM,responseCopies:1,now:at});
  const tickBytes=Number(tick.at(-8))+2*snapshotBytes;
  const scanBytes=Number(scan.at(-8))+2*stateBytes+contextNewsBytes;
  const daily=1440*tickBytes+288*scanBytes;
  assert.ok(COMMIT_HEADROOM>=4096&&COMMIT_HEADROOM<=8192,'per-call commit margin is small but present');
  assert.ok(daily+5000000<STORAGE_LIMITS.paper.bytes,`daily ${daily} leaves room for backups, manual checks and ledger growth`);
});

test('hourly source refresh keeps its command reserve until its claim opens ordinary reads',()=>{
  assert.equal(STORAGE_LIMITS.sources.commands,2000,'the source daily limit stays unchanged');
  const at=Date.parse('2026-11-02T12:00:00Z');
  const full=availableDailyAllowance(STORAGE_LIMITS.sources.commands,at);
  const normal=budgetRequest('return true',[],[],{lane:'sources',commands:4,now:at});
  const refresh=budgetRequest('return true',[],[],{lane:'sources',commands:16,reserve:true,reserveTtl:3600,now:at});
  assert.equal(Number(refresh.at(-6)),full);
  assert.equal(Number(normal.at(-6)),full,'normal reads also use the full paced allowance as a base');
  assert.equal(Number(normal.at(-4)),SOURCE_REFRESH_COMMAND_RESERVE,'normal reads hold the reserve while no refresh claim runs');
  assert.equal(Number(normal.at(-3)),SOURCE_REFRESH_COMMAND_COST,'an active claim releases all but the next refresh cost');
  assert.equal(Number(refresh.at(-4)),0);
  assert.equal(Number(refresh.at(-3)),0);
  assert.equal(Number(refresh.at(-1)),3600,'the claim carries its own active window');
  assert.ok(SOURCE_REFRESH_COMMAND_COST>=16&&SOURCE_REFRESH_COMMAND_COST<SOURCE_REFRESH_COMMAND_RESERVE&&SOURCE_REFRESH_COMMAND_RESERVE<STORAGE_LIMITS.sources.commands);
  const paper=budgetRequest('return true',[],[],{lane:'paper',commands:4,now:at});
  assert.equal(Number(paper.at(-6)),availableDailyAllowance(STORAGE_LIMITS.paper.commands,at),'other lanes keep their full allowance');
  assert.equal(Number(paper.at(-4)),0);
});

test('real Redis: source refresh still runs when ordinary source reads have reached their reserve threshold',
  {skip:!process.env.REDIS_TEST_PORT},async()=>{
    const original=globalThis.fetch,oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL='https://redis.test';process.env.UPSTASH_REDIS_REST_TOKEN='test';
    globalThis.fetch=async(url,options)=>({ok:true,json:async()=>({result:await redisTestCommand(JSON.parse(options.body))})});
    try {
      await redisTestCommand(['FLUSHDB']);
      const now=Date.now(),dayKey=budgetKey(now);
      const full=availableDailyAllowance(STORAGE_LIMITS.sources.commands,now);
      await redisTestCommand(['SET',dayKey,JSON.stringify({sources:{bytes:0,commands:Math.max(0,full-SOURCE_REFRESH_COMMAND_RESERVE)}})]);
      await assert.rejects(readSources(['context']),/daily_budget_exhausted/,'ordinary reads stop below the reserve');
      assert.equal(await claimSourceRefresh('context',3600),true,'the refresh claim can use the reserve');
      await assert.doesNotReject(readSources(['context']),'an active refresh claim opens the reserve for ordinary reads');
      const beforeStuck=JSON.parse(await redisTestCommand(['GET',dayKey])).sources.commands;
      assert.equal(await claimSourceRefresh('context',3600),false,'an existing claim refuses a duplicate');
      assert.equal(JSON.parse(await redisTestCommand(['GET',dayKey])).sources.commands,beforeStuck,'a refused claim spends no extra commands');
      await releaseSourceRefresh('context');
      await assert.rejects(readSources(['context']),/daily_budget_exhausted/,'after the claim ends the reserve protects the next refresh again');
      await redisTestCommand(['SET',dayKey,JSON.stringify({sources:{bytes:0,commands:full-SOURCE_REFRESH_COMMAND_COST,reserveUntil:now+60000}})]);
      await assert.rejects(readSources(['context']),/daily_budget_exhausted/,'while a claim runs, 16 commands stay free for the next refresh');
      await redisTestCommand(['SET',dayKey,JSON.stringify({sources:{bytes:0,commands:full-12}})]);
      await assert.rejects(claimSourceRefresh('context',3600,{charge:16}),/daily_budget_exhausted/,'an atomic refresh claim needs room for the whole refresh');
      await redisTestCommand(['SET',dayKey,JSON.stringify({sources:{bytes:0,commands:full-SOURCE_REFRESH_COMMAND_RESERVE}})]);
      assert.equal(await claimSourceRefresh('context',3600,{charge:16}),true,'a full refresh claim can use the whole reserve');
      await writeSource('context',{data:'fresh'},{reserve:true,prepaid:true});
      assert.deepEqual(await readSources(['context'],{reserve:true,prepaid:true}),[{data:'fresh'}]);
      const meter=JSON.parse(await redisTestCommand(['GET',dayKey]));
      assert.ok(meter.sources.commands<=full,'refresh stays under the paced daily allowance');
      const unchanged=JSON.stringify({sources:{bytes:0,commands:full-SOURCE_REFRESH_COMMAND_RESERVE}});
      await redisTestCommand(['SET',dayKey,unchanged]);
      await assert.rejects(readSources(['context']),/daily_budget_exhausted/);
    } finally {
      globalThis.fetch=original;
      if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
      if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
    }
  });

test('real Redis: compact scheduler heartbeat updates only its snapshot and reuses the lock for a scan',
  {skip:!process.env.REDIS_TEST_PORT},async()=>{
    const original=globalThis.fetch,oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL='https://redis.test';process.env.UPSTASH_REDIS_REST_TOKEN='test';
    globalThis.fetch=async(url,options)=>({ok:true,json:async()=>({result:await redisTestCommand(JSON.parse(options.body))})});
    const key='crypto-kansen-ai:paper-state:v2',schedulerKey=key+':scheduler',lockKey=key+':lock';
    try {
      await redisTestCommand(['FLUSHDB']);
      const ledger={mode:'paper',initialCash:50,cash:50,position:null,pending:null,events:[],
        cadence:{lastAt:1000,streak:2,ready:false},awaitingScheduler:true};
      const snapshot={version:1,cadence:{lastAt:2000,streak:3,ready:false},awaitingScheduler:true,
        lastCheckAt:1500,lastCheckOk:true,active:false,updatedAt:2000};
      await redisTestCommand(['SET',key,encodeStoredJson(ledger)]);
      await redisTestCommand(['SET',schedulerKey,encodeStoredJson(snapshot)]);
      const ledgerBefore=await redisTestCommand(['GET',key]);
      const now=Date.now();
      const tick=await beginSchedulerTick(now);
      assert.ok(tick,'the first tick obtains the lock');
      assert.deepEqual(tick.snapshot,snapshot,'the compact snapshot is read from real Redis');
      assert.equal(tick.token,await redisTestCommand(['GET',lockKey]));
      assert.ok(await redisTestCommand(['PTTL',lockKey])>0);
      assert.equal(tick.budget.lane,'paper');
      assert.equal(tick.budget.commands,7);
      assert.equal(await beginSchedulerTick(now),null,'a parallel tick cannot take the held lock');
      await assert.rejects(commitSchedulerTick({...snapshot,cadence:{lastAt:9999}},'wrong-token'),/paper_lock_expired/);
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',schedulerKey])),snapshot);
      assert.equal(await redisTestCommand(['GET',lockKey]),tick.token,'a rejected commit keeps the lock');
      const updated={...snapshot,cadence:{lastAt:3000,streak:4,ready:false},awaitingScheduler:false,updatedAt:3000};
      assert.deepEqual(await commitSchedulerTick(updated,tick.token),updated);
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',schedulerKey])),updated);
      assert.equal(await redisTestCommand(['GET',lockKey]),null,'the commit releases the lock');
      await assert.rejects(commitSchedulerTick(updated,tick.token),/paper_lock_expired/);
      assert.equal(await redisTestCommand(['GET',key]),ledgerBefore,'the compact heartbeat leaves the full ledger untouched');
      const merged=await loadState(()=>{throw Error('missing')});
      assert.equal(merged.cadence.lastAt,3000,'readers see the compact heartbeat');
      assert.equal(merged.awaitingScheduler,false);

      const beforeScanTick=JSON.parse(await redisTestCommand(['GET',budgetKey()])).paper.commands;
      const scanTick=await beginSchedulerTick(now+1000);
      assert.deepEqual(scanTick.snapshot,updated,'the next tick reads the updated snapshot');
      assert.equal(await beginPaperCycle(now+1000,{lockToken:'wrong-token'}),null,'a scan must hold the scheduler lock');
      const cycle=await beginPaperCycle(now+1000,{lockToken:scanTick.token});
      assert.ok(cycle,'the scan reuses the scheduler lock token');
      assert.equal(cycle.token,scanTick.token);
      assert.deepEqual(cycle.state,ledger,'the scan reads the full ledger through the existing lock');
      assert.equal(cycle.budget.commands,beforeScanTick+7+8+8,'each tick and scan call reserves its own lane commands');
      const scanned={...ledger,cadence:updated.cadence,awaitingScheduler:false,lastCheck:{checkedAt:now+1000,ok:true}};
      const scannedSnapshot={...updated,lastCheckAt:now+1000,lastCheckOk:true,awaitingScheduler:false,updatedAt:now+1000};
      await commitPaperCycle(scanned,cycle,{schedulerSnapshot:scannedSnapshot});
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',key])),scanned);
      assert.deepEqual(decodeStoredJson(await redisTestCommand(['GET',schedulerKey])),scannedSnapshot,'the scan commits the compact snapshot with the ledger');
      assert.equal(await redisTestCommand(['GET',lockKey]),null,'the scan commit releases the shared lock');
      await assert.rejects(commitSchedulerTick(updated,scanTick.token),/paper_lock_expired/);
      const meter=JSON.parse(await redisTestCommand(['GET',budgetKey()]));
      assert.equal(meter.paper.commands,beforeScanTick+7+8+8);
      assert.ok(meter.paper.bytes>0);
    } finally {
      globalThis.fetch=original;
      if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
      if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
    }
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
      await redisTestCommand(['SET',dayKey,JSON.stringify({paper:{bytes:STORAGE_LIMITS.paper.bytes,commands:0}})]);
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
