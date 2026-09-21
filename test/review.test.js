import test from 'node:test';
import assert from 'node:assert/strict';
import { paperReview, recordCheck } from '../lib/review.js';
import { saveState } from '../lib/store.js';
test('review counts actual events without turning a published zone into a trade', () => {
  const state={cash:5,realized:0,events:[{type:'published'},{type:'expired'}]};
  const r=paperReview(state);
  assert.equal(r.counts.opened,undefined);
  assert.equal(r.historicalReasonsAvailable,false);
  recordCheck(state,{health:{ok:false},regime:'unknown',candidates:[]},1000);
  assert.equal(state.diagnostics.since,1000);
  assert.equal(state.diagnostics.incomplete,1);
});
test('expired lock cannot overwrite the ledger', async () => {
  const original=globalThis.fetch;
  const oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL='https://example.invalid';process.env.UPSTASH_REDIS_REST_TOKEN='test';
  let command;
  globalThis.fetch=async (_url,init)=>{command=JSON.parse(init.body);return {ok:true,json:async()=>({result:0})};};
  try {
    await assert.rejects(saveState({cash:5},'expired'),/paper_lock_expired/);
    assert.equal(command[0],'EVAL');assert.ok(command[1].includes("GET"));
  } finally {
    globalThis.fetch=original;
    if(oldUrl===undefined) delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
    if(oldToken===undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
  }
});
