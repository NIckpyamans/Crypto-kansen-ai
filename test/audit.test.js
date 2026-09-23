import test from 'node:test';
import assert from 'node:assert/strict';
import {paperReview, recordCheck, publicationAudit} from '../lib/review.js';
test('publication audit proves order and does not invent missing publications',()=>{
 assert.deepEqual(publicationAudit([{type:'published',at:10,signal:{symbol:'BTC'}},{type:'opened',at:11,symbol:'BTC'},{type:'opened',at:12,symbol:'ETH'}]).map(r=>r.beforeEntry),[true,false]);
});
test('closing scan is measured against pre-exit minute cadence',()=>{
 const state={diagnostics:null};
 recordCheck(state,{health:{scanMode:'position',ok:true},candidates:[]},181000,{position:{symbol:'BTC'},lastCheck:{checkedAt:1000}});
 assert.equal(state.timingAudit.missed,2);
 assert.equal(state.timingAudit.samples[0].expectedMs,60000);
});
test('review never presents an old heartbeat as ready',()=>{
 const r=paperReview({events:[],cadence:{ready:true,lastAt:1000}},100000);
 assert.equal(r.cadence.ready,false);
});
