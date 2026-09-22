// Public GET diagnostics only; no accounts, secrets, state mutation or orders.
import {publicFetch} from '../lib/public-http.js';
import {NEWS_FEEDS,parseNews} from '../lib/news.js';
const sources=[['Bitvavo markets','https://api.bitvavo.com/v2/markets'],['Bitvavo assets','https://api.bitvavo.com/v2/assets'],['Kraken pairs','https://api.kraken.com/0/public/AssetPairs'],['Kraken prices','https://api.kraken.com/0/public/Ticker']];
await Promise.all(sources.map(async([name,url])=>{
 try {const d=await publicFetch(url,{timeoutMs:8000});if(d.error?.length)throw Error(d.error.join(','));console.log(JSON.stringify({name,ok:true,count:Array.isArray(d)?d.length:Object.keys(d.result||{}).length}));}
 catch(error){console.log(JSON.stringify({name,ok:false,error:error.message}));process.exitCode=1;}
}));
await Promise.all(NEWS_FEEDS.map(async feed=>{
 try {const items=parseNews(await publicFetch(feed.url,{text:true,timeoutMs:8000}),feed,Date.now());console.log(JSON.stringify({name:feed.name,ok:true,items:items.length,latest:items[0]||null}));}
 catch(error){console.log(JSON.stringify({name:feed.name,ok:false,error:error.message}));process.exitCode=1;}
}));
