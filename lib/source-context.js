import { publicFetch } from './public-http.js';
import { readSources, writeSource, claimSourceRefresh, releaseSourceRefresh, storeAvailable } from './store.js';
import { SOURCE_REFRESH_COMMAND_COST } from './storage-budget.js';
import { COIN_IDS, EXCLUDED_CATEGORY } from './universe.js';
import { NEWS_FEEDS, parseNews } from './news.js';
import { coinpaprikaGlobal, coinpaprikaCoins } from './coinpaprika.js';
const CG = 'https://api.coingecko.com/api/v3';
const HOUR = 3600000;
// Nieuwe claimnamen voor de contextverversing: een oudere claim die vóór deze
// budgetreserve is gezet, mag de eerste herpoging niet een uur blokkeren.
const CONTEXT_CLAIM = 'context-v2';
const NEWS_RETRY_CLAIM = 'news-retry-v2';
export const sourceFresh = (record, now, age = 2 * HOUR) => Boolean(record?.data && Number.isFinite(record.fetchedAt) && record.fetchedAt <= now && now-record.fetchedAt <= age);
export async function readContext({lane='dashboard', reserve=false, prepaid=false} = {}) {
  if (!storeAvailable()) return null;
  try {
    const component = lane === 'sources' ? 'context' : lane === 'dashboard' && reserve ? 'context' : 'review';
    const [context,news] = await readSources(['context','news'],{lane,reserve,prepaid,component});
    if (context && news?.[0]?.checkedAt > (context.news?.[0]?.checkedAt || 0)) context.news=news;
    return context;
  } catch (error) { if(error.budget) throw error; return null; }
}
export async function refreshContext(now = Date.now()) {
  if (!storeAvailable()) return { status: 'storage_unavailable' };
  // Shared hourly claim also survives failed provider refreshes: no retry storm
  // or API bill. A budget refusal before any provider work releases the claim,
  // so the next scan can retry as soon as the reserved room is available.
  if (!await claimSourceRefresh(CONTEXT_CLAIM, 3600, { charge: SOURCE_REFRESH_COMMAND_COST })) {
    // Only read the large context once per hour for the optional news retry.
    // Each intervening minute still saves its trusted paper heartbeat.
    if (await claimSourceRefresh(NEWS_RETRY_CLAIM, 3600, { charge: 12 })) {
      try {
        const cached=await readContext({lane:'sources', reserve:true, prepaid:true});
        if (cached?.news?.some(n=>!n.ok)) {
          await writeSource('news',await fetchNews(now),{reserve:true, prepaid:true});
          return {status:'news_retried'};
        }
      } catch (error) {
        if (error?.budget) await releaseSourceRefresh(NEWS_RETRY_CLAIM);
        throw error;
      }
    }
    return { status: 'not_due', reason:'shared_hourly_claim_active' };
  }
  let previous;
  const sources = {};
  const useCoinGecko = Boolean(process.env.COINGECKO_DEMO_API_KEY);
  const tasks = [
    ['global', `${CG}/global`, d => { if (!Number.isFinite(d?.data?.market_cap_change_percentage_24h_usd)) throw Error('invalid_global'); return d.data; }],
    ['coins', `${CG}/coins/markets?vs_currency=eur&order=market_cap_desc&per_page=250&page=1&sparkline=false&price_change_percentage=24h`, d => { if (!Array.isArray(d) || !d.some(c => c.id==='bitcoin')) throw Error('invalid_coins'); return d.map(c => ({id:c.id,symbol:c.symbol,name:c.name,market_cap:c.market_cap,total_volume:c.total_volume,price_change_percentage_24h:c.price_change_percentage_24h})); }],
    ['trending', `${CG}/search/trending`, d => { if (!Array.isArray(d.coins)) throw Error('invalid_trending'); return d.coins.map(c => ({id:c.item.id,name:c.item.name,symbol:c.item.symbol})).slice(0,15); }],
    ['sectors', `${CG}/coins/categories`, d => { if (!Array.isArray(d)) throw Error('invalid_categories'); return d.filter(c=>c.market_cap>=500000000 && c.volume_24h>=25000000 && !EXCLUDED_CATEGORY.test(c.name)).map(c=>({id:c.id,name:c.name,change24h:c.market_cap_change_24h,volume24h:c.volume_24h})).sort((a,b)=>(b.change24h||0)-(a.change24h||0)).slice(0,12); }],
    ['markets', 'https://api.bitvavo.com/v2/markets', d => { if (!Array.isArray(d)) throw Error('invalid_markets'); const rows=d.filter(m=>m.quote==='EUR' && typeof m.base==='string' && m.market===m.base+'-EUR'); if (!rows.some(m=>m.status==='trading')) throw Error('no_active_eur_markets'); return rows.map(m=>({market:m.market,base:m.base,quote:m.quote,status:m.status})); }],
    ['assets', 'https://api.bitvavo.com/v2/assets', d => { if (!Array.isArray(d)||!d.length) throw Error('invalid_assets'); return d.map(a=>({symbol:a.symbol,name:a.name})); }],
    ['krakenPairs', 'https://api.kraken.com/0/public/AssetPairs', d => { if (d.error?.length || !d.result) throw Error('invalid_kraken_pairs'); return Object.fromEntries(Object.entries(d.result).filter(([,p])=>String(p.wsname||'').endsWith('/EUR')).map(([key,p])=>[key,{wsname:p.wsname,status:p.status,altname:p.altname}])); }],
    ['coinpaprikaGlobal', 'https://api.coinpaprika.com/v1/global', d => coinpaprikaGlobal(d,now)]
  ];
  try {
    previous = await readContext({lane:'sources', reserve:true, prepaid:true});
  } catch (error) {
    if (error?.budget) await releaseSourceRefresh(CONTEXT_CLAIM);
    throw error;
  }
  previous = previous || {};
  Object.assign(sources, previous.sources || {});
  const optionalKeys = new Set(['trending','sectors','krakenPairs']);
  const fetchTask = async ([key,url,parse]) => {
    try {
      const data=parse(await publicFetch(url));
      sources[key] = { data, fetchedAt:key==='coinpaprikaGlobal'?data.observedAt:now, attemptedAt: now, error: null, url };
    }
    catch(error) { sources[key] = { ...sources[key], attemptedAt: now, error: error.message, url }; }
  };
  const enabled = tasks.filter(([key]) => useCoinGecko || !['global','coins','trending','sectors'].includes(key));
  await Promise.all(enabled.filter(([key]) => !optionalKeys.has(key)).map(fetchTask));
  if (!useCoinGecko) for (const key of ['global','coins','trending','sectors']) {
    sources[key] = { ...sources[key], error:'optional_disabled_no_key', attemptedAt:sources[key]?.attemptedAt||null };
  }
  // Fetch only when CoinGecko's list is unavailable. One request per hourly
  // refresh, with a validated and bounded result cached for subsequent scans.
  if (!sourceFresh(sources.coins,now)) {
    const key='coinpaprikaCoins',url='https://api.coinpaprika.com/v1/tickers?quotes=EUR';
    try {
      const assets=sourceFresh(sources.assets,now) ? sources.assets.data : null;
      const data=coinpaprikaCoins(await publicFetch(url,{timeoutMs:9000}),assets,now);
      sources[key]={data,fetchedAt:Math.min(...data.map(c=>c.observedAt)),attemptedAt:now,error:null,url};
    } catch(error) { sources[key]={...sources[key],attemptedAt:now,error:error.message,url}; }
  }
  const metadata = { ...(previous.metadata || {}) };
  const context = { version:'sources-1',attemptedAt:now,sources,metadata,news:previous.news || [],
    policy: 'Context only; no news-driven orders; Bitvavo is the only paper execution price source.',
    coingeckoBudget: { maxCallsPerRefresh:8,intervalMinutes:60,estimatedMaxCalls30Days:5760 },
    coinpaprikaBudget:{maxCallsPerRefresh:2,intervalMinutes:60,estimatedMaxCalls30Days:1440} };
  // Persist the validated market inputs before optional news and enrichment.
  // An optional timeout cannot roll back the cache already used by the bot.
  try {
    await writeSource('context',context,{reserve:true, prepaid:true});
  } catch (error) {
    if (error?.budget) await releaseSourceRefresh(CONTEXT_CLAIM);
    throw error;
  }
  const optional = Promise.all(enabled.filter(([key]) => optionalKeys.has(key)).map(fetchTask));
  const candidates = (useCoinGecko ? sources.coins?.data || [] : []).filter(c => !COIN_IDS[c.id] && c.market_cap >= 500000000 && c.total_volume >= 25000000 &&
    sources.assets?.data?.some(a => a.symbol === c.symbol?.toUpperCase()) && (!metadata[c.id] || now-metadata[c.id].attemptedAt >= 7*24*HOUR)).slice(0,4);
  await Promise.all(candidates.map(async c => {
    try {
      const d = await publicFetch(`${CG}/coins/${encodeURIComponent(c.id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`);
      if (d.id!==c.id || !Array.isArray(d.categories)) throw Error('invalid_identity');
      metadata[c.id] = { id:d.id,symbol:String(d.symbol).toUpperCase(),name:d.name,categories:d.categories,checkedAt:now,attemptedAt:now };
    } catch(error) { metadata[c.id] = { ...metadata[c.id], attemptedAt:now,error:error.message }; }
  }));
  const [news] = await Promise.all([fetchNews(now), optional]);
  context.news = news;
  let enrichmentError = null;
  try { await writeSource('context',context,{reserve:true, prepaid:true}); }
  catch (error) { enrichmentError = error.message; }
  return {status:'refreshed',at:now,enrichmentError,sources:Object.fromEntries(Object.entries(sources).map(([k,v])=>[k,{ok:sourceFresh(v,now)&&!v.error,fetchedAt:v.fetchedAt,error:v.error}]))};
}

async function fetchNews(now) {
  return await Promise.all(NEWS_FEEDS.map(async feed => {
    try { return { name:feed.name,url:feed.url,checkedAt:now,ok:true,items:parseNews(await publicFetch(feed.url,{text:true}),feed,now) }; }
    catch(error) { return {name:feed.name,url:feed.url,checkedAt:now,ok:false,error:error.message,items:[]}; }
  }));
}

