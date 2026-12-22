import test from 'node:test';
import assert from 'node:assert/strict';
import {initialLedger} from '../lib/paper.js';
import {decodeStoredJson} from '../lib/store.js';
import {STATE_KEY,withCronFixture} from './cron-harness.js';

test('trusted cron commits the existing paper ledger and responds while a source is still pending', async () => {
  const startedAt=Date.now()-60000;
  const event={type:'paper-continued',id:'paper-continuous-2026-10-09',at:startedAt};
  const db=new Map([[STATE_KEY,JSON.stringify({...initialLedger(),startedAt,cash:3.24,realized:-1.76,events:[event]})]]);
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  let catalogRequested=false, catalogResolved=false;
  await withCronFixture({
    db,
    markets:async()=>{
      catalogRequested=true;
      await blocked;
      catalogResolved=true;
      return [{market:'BTC-EUR',base:'BTC',quote:'EUR',status:'trading'}];
    }
  },async({run,done,hasPending})=>{
    try {
      const {code,body}=await run();
      assert.equal(code,200);
      assert.equal(body.mode,'paper');
      assert.equal(body.trusted,true);
      assert.equal(body.liveTrading,false);
      assert.equal(body.contextRefresh,'queued');
      assert.equal(hasPending(),true);
      assert.equal(catalogResolved,false);
      const saved=decodeStoredJson(db.get(STATE_KEY));
      assert.equal(saved.cash,3.24);
      assert.equal(saved.realized,-1.76);
      assert.deepEqual(saved.events[0],event);
      assert.equal(saved.position,null);
      assert.equal(saved.cadence.streak,1);
      release();
      await done();
      assert.equal(catalogRequested,true);
      assert.equal(decodeStoredJson(db.get('crypto-kansen-ai:sources:v1:context')).sources.markets.data[0].market,'BTC-EUR');
    } finally {
      release();
    }
  });
});
