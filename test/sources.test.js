import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetMock } from './budget-mock.js';
import {discoverUniverse} from '../lib/universe.js';
import {compareKraken} from '../lib/kraken.js';
import {parseNews,NEWS_FEEDS} from '../lib/news.js';
import {sourceFresh,refreshContext,readContext} from '../lib/source-context.js';
import {collectMarket} from '../lib/market.js';
import {initialLedger,publish} from '../lib/paper.js';
const now=1790080000000;
const coin={id:'aptos',symbol:'apt',name:'Aptos',market_cap:1e9,total_volume:5e7,price_change_percentage_24h:2};
const base={coins:[coin],markets:[{market:'APT-EUR',base:'APT',quote:'EUR',status:'trading'}],assets:[{symbol:'APT',name:'Aptos'}],
 metadata:{aptos:{id:'aptos',symbol:'APT',name:'Aptos',categories:['Layer 1'],checkedAt:now}},quotes:{APT:{bid:10,ask:10.01,volumeQuote:2e5}},now};
test('dynamic universe requires identity, excludes memes/collisions/protected and bad EUR markets',()=>{
 assert.deepEqual(discoverUniverse(base).eligibleIds,['aptos']);
 for(const change of [
  {metadata:{}}, {coins:[coin,{...coin,id:'other-apt'}]},
  {metadata:{aptos:{...base.metadata.aptos,categories:['Meme']}}},
  {metadata:{aptos:{...base.metadata.aptos,checkedAt:now-8*86400000}}},
  {assets:[{symbol:'APT',name:'Different token'}]},
  {markets:[{...base.markets[0],status:'halted'}]},
  {quotes:{APT:{bid:10,ask:11,volumeQuote:2e5}}},
  {quotes:{APT:{bid:10,ask:10.01,volumeQuote:1}}}
 ]) assert.equal(discoverUniverse({...base,...change}).eligibleIds.length,0);
 const signal={symbol:'APT',entry:100,stop:99.1,target:105,allocation:5,expiresAt:now+60000,confirmed:true};
 assert.throws(()=>publish(initialLedger(),signal,now));
 assert.ok(publish(initialLedger(),signal,now,new Set(['APT'])).pending);
 assert.throws(()=>publish(initialLedger(),{...signal,symbol:'XRP'},now,new Set(['XRP'])));
});
test('Kraken uses explicit EUR pair mapping, reports divergence and never replaces execution quote',()=>{
 const pairs={XXBTZEUR:{wsname:'XBT/EUR',status:'online',altname:'XBTEUR'}};
 const q={bid:100,ask:100.1};
 assert.equal(compareKraken('BTC',q,pairs,{XXBTZEUR:{b:['110'],a:['111']}},now).status,'divergent');
 assert.equal(compareKraken('BTC',q,pairs,{},now).status,'unavailable');
 assert.equal(compareKraken('APT',q,pairs,{},now).status,'not_covered');
 assert.deepEqual(q,{bid:100,ask:100.1});
});
test('news rejects HTML error pages, external links and future dates, deduplicates posts',()=>{
 assert.throws(()=>parseNews('<html>Site Unavailable</html>',NEWS_FEEDS[0],now));
 const item=url=>`<item><title><![CDATA[<b>Update</b>]]></title><link>${url}</link><pubDate>${new Date(now-60000).toUTCString()}</pubDate></item>`;
 const rows=parseNews('<rss>'+item('https://blog.kraken.com/news/update')+item('javascript:alert(1)')+item('https://evil.test')+item('https://blog.kraken.com/news/update')+'</rss>',NEWS_FEEDS[0],now);
 assert.equal(rows.length,1);assert.equal(rows[0].title,'Update');assert.equal(rows[0].role,'context_only');
});
test('stale context cannot acquire a fresh timestamp or approve entry',()=>{
 assert.equal(sourceFresh({data:{},fetchedAt:now-3*3600000},now),false);
 assert.equal(sourceFresh({data:{},fetchedAt:now+1},now),false);
});
test('shared refresh claim bounds provider calls and scan does not fetch news or CoinGecko',async()=>{
 const original=globalThis.fetch, env={url:process.env.UPSTASH_REDIS_REST_URL,token:process.env.UPSTASH_REDIS_REST_TOKEN};
 process.env.UPSTASH_REDIS_REST_URL='https://redis.test';process.env.UPSTASH_REDIS_REST_TOKEN='test';
 const db=new Map(), calls=[], redisCalls=[];
 let coreWasSavedBeforeNews=false;
 const json=d=>({ok:true,json:async()=>d,text:async()=>JSON.stringify(d)});
 globalThis.fetch=async(url,options={})=>{
  calls.push(url);
  if(url==='https://redis.test') {
   const parts=JSON.parse(options.body);
   const budget=budgetMock(parts,db);if(budget)return json(budget);
   const [op,key,value,...rest]=parts;
   redisCalls.push([op,key]);
   if(op==='GET')return json({result:db.get(key)||null});
   if(op==='SET'){if(rest.includes('NX')&&db.has(key))return json({result:null});db.set(key,value);return json({result:'OK'});}
   throw Error(op);
  }
  if(url.includes('/coins/markets'))return json([{...coin,id:'bitcoin',symbol:'btc',name:'Bitcoin'},coin]);
  if(url.endsWith('/global'))return json({data:{market_cap_change_percentage_24h_usd:1}});
  if(url.endsWith('/assets'))return json(base.assets);
  if(url.endsWith('/markets'))return json(base.markets);
  if(url.endsWith('/search/trending'))return json({coins:[]});
  if(url.endsWith('/coins/categories'))return json([]);
  if(url.includes('/coins/aptos?'))return json({id:'aptos',symbol:'apt',name:'Aptos',categories:['Layer 1']});
  if(url.includes('/AssetPairs')||url.includes('/Ticker'))return json({error:[],result:{}});
  if(url.includes('/ticker/24h'))return json([{market:'BTC-EUR',bid:'99',ask:'100',volumeQuote:'1000000',timestamp:now}]);
  if(url.includes('/candles'))return json([]);
  if (NEWS_FEEDS.some(feed=>feed.url===url)) {
   coreWasSavedBeforeNews=db.has('crypto-kansen-ai:sources:v1:context');
   throw Error('news_temporarily_unavailable');
  }
  return {ok:true,text:async()=>'<rss></rss>'};
 };
 try {
  assert.equal((await refreshContext(now)).status,'refreshed');
  assert.equal(coreWasSavedBeforeNews,true);
  assert.equal((await readContext()).sources.markets.data[0].market,'APT-EUR');
  const cached=db.get('crypto-kansen-ai:sources:v1:context');
  const {decodeStoredJson,encodeStoredJson}=await import('../lib/store.js');
  db.set('crypto-kansen-ai:sources:v1:context',encodeStoredJson({...decodeStoredJson(cached),news:[]}));
  db.set('crypto-kansen-ai:sources:v1:news','not valid json');
  assert.equal((await readContext()).sources.markets.data[0].market,'APT-EUR');
  const count=calls.filter(u=>u.includes('coingecko')).length;
  assert.ok(count<=8);
  assert.equal((await refreshContext(now+1)).status,'not_due');
  const readsAfterFirstIdle=redisCalls.filter(([op])=>op==='GET').length;
  assert.equal((await refreshContext(now+2)).status,'not_due');
  assert.equal(redisCalls.filter(([op])=>op==='GET').length,readsAfterFirstIdle,
    'a later idle heartbeat must not download the context or news cache again');
  assert.equal(calls.filter(u=>u.includes('coingecko')).length,count);
  calls.length=0;
  const market=await collectMarket(now,['BTC']);
  assert.ok(!calls.some(u=>u.includes('coingecko')||u.includes('blog.')));
  assert.equal(market.quotes.BTC.bid,99);assert.equal(market.health.entryReady,false);
  assert.ok(market.health.entryBlockers.includes('market_breadth_unavailable'));
 } finally {
  globalThis.fetch=original;
  if(env.url===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=env.url;
  if(env.token===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=env.token;
 }
});

test('public feed redirects stay on the configured origin',async()=>{
 const {publicFetch}=await import('../lib/public-http.js');
 const original=globalThis.fetch;let calls=0;
 try {
  globalThis.fetch=async()=> ++calls===1?{status:301,headers:{get:()=>'/en/feed.xml'}}:{status:200,ok:true,text:async()=>'<rss></rss>'};
  assert.equal(await publicFetch('https://blog.ethereum.org/feed.xml',{text:true}),'<rss></rss>');
  globalThis.fetch=async()=>({status:302,headers:{get:()=> 'https://other.test/feed'}});
  await assert.rejects(publicFetch('https://blog.ethereum.org/feed.xml',{text:true}),/cross_origin_redirect/);
 } finally{globalThis.fetch=original;}
});

