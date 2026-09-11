import test from 'node:test';
import assert from 'node:assert/strict';
import {initialLedger,publish,observe} from '../lib/paper.js';
const signal={symbol:'BTC',entry:100,stop:98,target:110,allocation:10,expiresAt:100000,confirmed:true};
test('paused and protected holdings cannot open',()=>{assert.throws(()=>publish(initialLedger(),signal,1000));assert.throws(()=>publish({...initialLedger(),paused:false},{...signal,symbol:'XRP'},1000));});
test('no retrospective fill, stale quote or unconfirmed activation',()=>{const s=publish({...initialLedger(),paused:false},signal,1000);assert.equal(observe(s,{symbol:'BTC',at:1000,bid:99,ask:100,valid:true},1001).position,null);assert.equal(observe(s,{symbol:'BTC',at:1001,bid:99,ask:100,valid:true},90000).position,null);assert.equal(observe(s,{symbol:'BTC',at:1001,bid:99,ask:100,valid:false},1001).pending,null);});
test('gap loss uses current bid, exit is idempotent',()=>{let s=publish({...initialLedger(),paused:false},signal,1000);s=observe(s,{symbol:'BTC',at:2000,bid:99.9,ask:100,valid:true},2000);assert.ok(s.position);s=observe(s,{symbol:'BTC',at:3000,bid:90,ask:91,valid:true},3000);assert.ok(s.realized<-.4);assert.equal(s.losses,1);assert.deepEqual(observe(s,{symbol:'BTC',at:4000,bid:90,ask:91,valid:true},4000),s);});
