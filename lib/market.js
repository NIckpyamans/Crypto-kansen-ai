import { ALLOWED_SYMBOLS, PAPER_BUDGET_EUR, PROTECTED_SYMBOLS } from "./config.js";
import { assessPaperEntry, ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { classifyTimeframes } from "./setup-study.js";
import { buildMarketAssessment, calculatePlan, quoteEconomics } from "./analyzer.js";
import { readContext, sourceFresh } from "./source-context.js";
import { discoverUniverse, EXCLUDED_CATEGORY } from "./universe.js";
import { compareKraken, krakenTickers } from "./kraken.js";
import { confirmTechnicalSetup, normalizeCandles } from "./technical.js";
import { classifyMarketHealth } from "./health.js";
import { bitvavoFallbackCoins } from "./bitvavo-fallback.js";
import { buildCoinDossiers } from "./coin-dossiers.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const TRACK_CONCURRENCY = 15;

const timeoutFetch = async (url, timeoutMs = 9000) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" } });
    if (!response.ok) throw new Error(`${new URL(url).hostname}_http_${response.status}`);
    return await response.json();
  } finally { clearTimeout(timeout); }
};

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export function quotesFromTickers(tickers, now) {
  const quotes = {};
  for (const item of Array.isArray(tickers) ? tickers : []) {
    if (!String(item.market || "").endsWith("-EUR")) continue;
    const symbol = item.market.slice(0, -4);
    const bid = Number(item.bid);
    const ask = Number(item.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    quotes[symbol] = { symbol, bid, ask, volumeQuote: Number(item.volumeQuote || 0), at: Number(item.timestamp) || now };
  }
  return quotes;
}

// Zelfde marktrijen als de desk gebruikt, zonder extra netwerkoproepen. De
// achtergrond-REGIE rekent hiermee dezelfde koop- en verkoopadviezen uit.
export function marketRowsFromTickers(tickers, exchangeMarkets, now = Date.now()) {
  const statusByMarket = new Map((Array.isArray(exchangeMarkets) ? exchangeMarkets : []).map((row) => [row?.market, row]));
  const rows = [];
  for (const item of Array.isArray(tickers) ? tickers : []) {
    const market = String(item?.market || "");
    if (!market.endsWith("-EUR")) continue;
    const symbol = String(item.base || market.slice(0, -4)).toUpperCase();
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) continue;
    const bid = Number(item.bid), ask = Number(item.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    const info = statusByMarket.get(market);
    if (info && info.status !== "trading") continue;
    const mid = (bid + ask) / 2;
    const last = Number(item.last), open = Number(item.open), high = Number(item.high), low = Number(item.low);
    const price = Number.isFinite(last) && last > 0 ? last : mid;
    const timestamp = Number(item.timestamp);
    rows.push({
      symbol, market, price, bid, ask, mid,
      change24h: Number.isFinite(open) && open > 0 ? (price / open - 1) * 100 : null,
      spreadPct: ((ask - bid) / mid) * 100,
      volumeQuote: Number(item.volumeQuote) || 0,
      open: Number.isFinite(open) && open > 0 ? open : null,
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      rangePct: Number.isFinite(high) && high > 0 && Number.isFinite(low) && low > 0 ? ((high - low) / low) * 100 : null,
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      stale: !Number.isFinite(timestamp) || now - timestamp > 5 * 60 * 1000,
      trading: info ? info.status === "trading" : true
    });
  }
  return rows;
}

async function technicalFor(symbol, now) {
  const market = `${symbol}-EUR`;
  const specs = [["fiveMinute", "5m"], ["fifteenMinute", "15m"], ["oneHour", "1h"], ["fourHour", "4h"], ["oneDay", "1d"]];
  const urlFor = (interval) => `${BITVAVO}/${market}/candles?interval=${interval}&limit=100`;
  const results = await Promise.allSettled(specs.map(([, interval]) => timeoutFetch(urlFor(interval))));
  // Gerichte herhaling: alleen ontbrekende of lege kaarsreeksen worden één
  // keer extra opgevraagd. Een geslaagde reeks kost dus geen extra oproep.
  const retried = [], recovered = [], failedRetry = [];
  const missing = results.map((result, i) => (result.status === "rejected" || !(Array.isArray(result.value) && result.value.length) ? i : -1)).filter((i) => i >= 0);
  await Promise.all(missing.map(async (i) => {
    const [name, interval] = specs[i];
    retried.push(name);
    try {
      const value = await timeoutFetch(urlFor(interval), 5000);
      if (Array.isArray(value) && value.length) { results[i] = { status: "fulfilled", value }; recovered.push(name); }
      else failedRetry.push(name);
    } catch { failedRetry.push(name); }
  }));
  const frames = { now };
  results.forEach((result, i) => { frames[specs[i][0]] = result.status === "fulfilled" ? result.value : []; });
  const technical = confirmTechnicalSetup(frames);
  results.forEach((result, i) => {
    if (result.status === "rejected") technical[specs[i][0]] = {
      available: false, reason: "source_unavailable",
      error: String(result.reason?.message || result.reason?.name || "unknown").slice(0, 120)
    };
  });
  technical.retry = { attempted: missing.length > 0, frames: retried, recovered, failed: failedRetry };
  const candles = normalizeCandles(frames.fiveMinute).filter(c => c.timestamp + 300000 <= now).slice(-60);
  const candlesByFrame = Object.fromEntries(specs.map(([name]) => [name, normalizeCandles(frames[name])]));
  // 15m, 1u en 4u leveren patronen en samenloop; valt 5m weg, dan nemen de
  // hogere timeframes de lezing over zonder de officiële 5m-instapregel te wijzigen.
  return { technical, candles, setupStudy: classifyTimeframes(candlesByFrame, technical, now) };
}

export async function collectMarket(now = Date.now(), trackedSymbols = [], { trackedOnly = false, researchSymbols = [], storageLane = 'dashboard', contextSnapshot } = {}) {
  const results = await Promise.allSettled([contextSnapshot === undefined ? readContext({lane:storageLane}) : Promise.resolve(contextSnapshot), timeoutFetch(`${BITVAVO}/ticker/24h`, 3500), krakenTickers()]);
  const [context, tickers, kraken] = results.map(r => r.status === 'fulfilled' ? r.value : null);
  const fetchErrors = Object.fromEntries(results.flatMap((result, i) => result.status === 'rejected'
    ? [[['context','bitvavoQuotes','kraken'][i], String(result.reason?.message || result.reason?.name || 'unknown').slice(0,120)]] : []));
  const records = context?.sources || {};
  const value = key => sourceFresh(records[key], now) ? records[key].data : null;
  const global = value('global') || value('coinpaprikaGlobal');
  const currentCoins = value('coins'), paprikaCoins = !currentCoins?.length ? value('coinpaprikaCoins') : null;
  const markets = value('markets'), assets = value('assets');
  const quotes = quotesFromTickers(tickers, now);
  const fallbackCoins = !currentCoins?.length && !paprikaCoins?.length && global && markets?.length && assets?.length && tickers?.length
    ? bitvavoFallbackCoins({coinRecord:records.coins,tickers,quotes,now}) : null;
  const coins = currentCoins?.length ? currentCoins : paprikaCoins?.length ? paprikaCoins : fallbackCoins;
  const sourceFallback = paprikaCoins ? 'coinpaprika_verified_bitvavo_eur' : fallbackCoins ? 'bitvavo_24h_verified_coingecko_identity' : null;
  const sourcesHealthy = Boolean(global && coins?.length && markets?.some(m=>m.status==='trading') && assets?.length && tickers?.length);
  const prices = Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => [symbol, (quote.bid + quote.ask) / 2]));
  const universe = discoverUniverse({coins:coins||[],markets:markets||[],assets:assets||[],metadata:context?.metadata||{},quotes,now});
  const universeMarkets = marketRowsFromTickers(tickers, markets, now)
    .filter((row) => ALLOWED_SYMBOLS.has(row.symbol) && !PROTECTED_SYMBOLS.has(row.symbol) && !row.stale)
    .sort((a, b) => b.volumeQuote - a.volumeQuote);
  const assessment = sourcesHealthy ? buildMarketAssessment({ global, coins, bitvavoPrices:prices, eligibleIds:universe.eligibleIds })
    : { regime:'unknown',candidates:[],btcChange:null,breadth:null };
  const btcData = coins?.find(c=>c.id==='bitcoin');
  if (!Number.isFinite(btcData?.price_change_percentage_24h)) assessment.regime='unknown';
  const shortlist = trackedOnly ? [] : assessment.candidates.slice(0,12);
  // Elke munt die de bots volgen krijgt alle vijf kaarsreeksen. Een volledige
  // marktscan dekt zo de hele toegestane EUR-markt; een positiecontrole blijft
  // licht en bekijkt alleen de expliciet gevolgde symbolen.
  const watchSymbols = trackedOnly ? [] : universeMarkets.map((row) => row.symbol);
  const symbols = [...new Set([...shortlist.map(c=>c.symbol),...watchSymbols,...trackedSymbols,'BTC',...researchSymbols])];
  const tracked = Object.fromEntries(await mapLimit(symbols, TRACK_CONCURRENCY, async symbol => {
    const data=await technicalFor(symbol,now);
    const externalCheck=compareKraken(symbol,quotes[symbol],value('krakenPairs'),kraken,now);
    return [symbol,{symbol,...data,externalCheck,eligible:universe.decisions.some(d=>d.symbol===symbol&&!d.reasons.length)}];
  }));
  const candidates=shortlist.map(candidate=>{
    const {technical,externalCheck,setupStudy,candles}=tracked[candidate.symbol], quote=quotes[candidate.symbol];
    const plan=quote?calculatePlan({price:quote.ask,pot:PAPER_BUDGET_EUR}):null;
    const baselineConfirmed=assessment.regime!=='risk-off' && assessment.regime!=='unknown' && candidate.momentumAligned && !candidate.verticalMove &&
      technical.aligned===true && technical.structure===true && technical.volumeConfirmed===true && plan?.valid===true && externalCheck.status!=='divergent';
    const entryRule=assessPaperEntry({candles,technical,quote,verticalMove:candidate.verticalMove,now});
    const confirmed=baselineConfirmed && entryRule.action==='allow';
    return {...candidate,technical,setupStudy,entryRule,baselineConfirmed,plan,quote,economics:quoteEconomics(quote,plan?.allocation),externalCheck,confirmed,status:confirmed?'confirmed-watch':'watchlist'};
  });
  const chartSymbol=trackedSymbols[0]||candidates[0]?.symbol||'BTC';
  const coreReady=sourcesHealthy && assessment.regime!=='unknown' && tracked.BTC?.technical.available && Boolean(quotes.BTC);
  const healthClassification=classifyMarketHealth({coreReady,tracked,quotes,trackedSymbols,shortlist});
  const entryBlockers = [
    !context && 'source_cache_missing',
    !markets?.some(m=>m.status==='trading') && 'bitvavo_eur_catalog_unavailable',
    !assets?.length && 'bitvavo_assets_unavailable',
    (!global || !coins?.length) && 'market_breadth_unavailable',
    !tickers?.length && 'bitvavo_quotes_unavailable',
    !tracked.BTC?.technical.available && 'btc_candles_unavailable',
    !quotes.BTC && 'btc_quote_unavailable',
    sourcesHealthy && assessment.regime==='unknown' && 'market_regime_unknown'
  ].filter(Boolean);
  const rankedCandidates=candidates.sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||b.score-a.score);
  const market = {...assessment,entryPolicyVersion:ENTRY_RULE_VERSION,generatedAt:new Date(now).toISOString(),universe,universeMarkets,
    // The official paperbot keeps its top-3 shortlist. Shadow entry variants
    // may inspect the full evaluated pool without changing that shortlist.
    candidates:rankedCandidates.slice(0,3),candidatePool:rankedCandidates,quotes,tracked,
    context:{attemptedAt:context?.attemptedAt||null,trending:(value('trending')||[]).filter(c=>universe.eligibleIds.includes(c.id)),sectors:(value('sectors')||[]).filter(c=>c.volume24h>=25000000&&!EXCLUDED_CATEGORY.test(c.name)),news:context?.news||[],
      sources:Object.fromEntries(Object.entries(records).map(([key,r])=>[key,{fetchedAt:r.fetchedAt,attemptedAt:r.attemptedAt,error:r.error,fresh:sourceFresh(r,now),
        fallback:key==='coins'&&!currentCoins?.length?(paprikaCoins?'coinpaprikaCoins':fallbackCoins?'bitvavo_24h':null):
          key==='global'&&!value('global')&&value('coinpaprikaGlobal')?'coinpaprikaGlobal':null}])),
      coingeckoBudget:context?.coingeckoBudget},
    chart:{symbol:chartSymbol,interval:'5m',candles:tracked[chartSymbol]?.candles||[]},
    health:{checkedAt:now,scanMode:trackedOnly?'position':'market',
      ...healthClassification,entryBlockers,
      sourceFallback,
      researchSymbols:researchSymbols.filter(s=>!shortlist.some(c=>c.symbol===s)&&!trackedSymbols.includes(s)&&s!=='BTC'),
      sources:{coingeckoGlobal:Boolean(value('global')),coingeckoMarkets:Boolean(currentCoins?.length),coinpaprikaGlobal:Boolean(value('coinpaprikaGlobal')),coinpaprikaCoins:Boolean(value('coinpaprikaCoins')?.length),bitvavoMarkets:Boolean(markets?.length),bitvavoQuotes:Object.keys(quotes).length>0,kraken:Boolean(kraken)},
      fetchErrors,
      contextAt:context?.attemptedAt||null,universe:{activeEurMarkets:universe.activeEurMarkets,eligibleCount:universe.eligibleCount,matchedCoins:universe.matchedCoins},
      externalChecks:Object.fromEntries(symbols.map(s=>[s,tracked[s].externalCheck])),
      frames:Object.fromEntries(symbols.map(s=>[s,Object.fromEntries(['fiveMinute','fifteenMinute','oneHour','fourHour','oneDay'].map(key=>{
        const frame=tracked[s].technical[key];
        return [key,{available:frame.available,reason:frame.reason||null,error:frame.error||null,
          closedAt:frame.closedAt??null,ageMs:frame.closedAt==null?null:now-frame.closedAt,count:frame.count??null}];
      }))]))},
    sources:{coingecko:'https://www.coingecko.com/',bitvavo:'https://bitvavo.com/',kraken:'https://www.kraken.com/'}};
  market.coinDossiers = buildCoinDossiers({ market, now, source: trackedOnly ? "position-scan" : "scan" });
  return market;
}

