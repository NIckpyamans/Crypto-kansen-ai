import test from 'node:test';
import assert from 'node:assert/strict';
import { bitvavoFallbackCoins } from '../lib/bitvavo-fallback.js';

test('fallback requires fresh exchange windows and recent verified identities', () => {
  const now = Date.UTC(2026,8,29,8);
  const ids = ['bitcoin','ethereum','solana','chainlink','cardano','avalanche-2','polkadot','litecoin','uniswap','aave'];
  const symbols = ['BTC','ETH','SOL','LINK','ADA','AVAX','DOT','LTC','UNI','AAVE'];
  const coinRecord = {fetchedAt:now - 3*86400000,data:ids.map((id,i)=>({id,symbol:symbols[i].toLowerCase(),market_cap:1e9,total_volume:5e7}))};
  const tickers = symbols.map(symbol=>({market:`${symbol}-EUR`,open:'100',last:'103',volumeQuote:'2000000',timestamp:now-1000,startTimestamp:now-86400000}));
  const quotes = Object.fromEntries(symbols.map(symbol=>[symbol,{bid:102,ask:103}]));
  const coins = bitvavoFallbackCoins({coinRecord,tickers,quotes,now});
  assert.equal(coins.length,10);
  assert.ok(Math.abs(coins[0].price_change_percentage_24h-3)<1e-9);
  assert.equal(bitvavoFallbackCoins({coinRecord:{...coinRecord,fetchedAt:now-8*86400000},tickers,quotes,now}),null);
  assert.equal(bitvavoFallbackCoins({coinRecord,tickers:tickers.map(t=>({...t,timestamp:now-360000})),quotes,now}),null);
});
