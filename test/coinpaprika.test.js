import test from 'node:test';
import assert from 'node:assert/strict';
import { coinpaprikaGlobal, coinpaprikaCoins } from '../lib/coinpaprika.js';

test('independent market source requires recent data, identity and liquid coverage', () => {
  const now=Date.UTC(2026,8,29,8),ids=['Bitcoin','Ethereum','Solana','Chainlink','Cardano','Avalanche','Polkadot','Litecoin','Uniswap','Aave'];
  const symbols=['BTC','ETH','SOL','LINK','ADA','AVAX','DOT','LTC','UNI','AAVE'];
  const assets=ids.map((name,i)=>({name,symbol:symbols[i]}));
  const rows=ids.map((name,i)=>({id:`${symbols[i].toLowerCase()}-${name.toLowerCase()}`,name,symbol:symbols[i],rank:i+1,
    last_updated:new Date(now-300000).toISOString(),quotes:{EUR:{market_cap:1e9,volume_24h:5e7,percent_change_24h:2}}}));
  assert.equal(coinpaprikaCoins(rows,assets,now).length,10);
  assert.equal(coinpaprikaGlobal({last_updated:(now-300000)/1000,market_cap_usd:3e12,market_cap_change_24h:-1,bitcoin_dominance_percentage:55},now).market_cap_change_percentage_24h_usd,-1);
  assert.throws(()=>coinpaprikaCoins(rows.map(r=>({...r,last_updated:new Date(now-3*3600000).toISOString()})),assets,now),/coverage_insufficient/);
  assert.throws(()=>coinpaprikaCoins(rows,assets.map(a=>({...a,name:'Wrong'})),now),/coverage_insufficient/);
  assert.throws(()=>coinpaprikaGlobal({last_updated:(now-3*3600000)/1000,market_cap_usd:3e12,market_cap_change_24h:1},now),/stale_or_invalid/);
});

test('symbol collisions cannot introduce an unverified candidate', () => {
  const now=Date.UTC(2026,8,29,8);
  const rows=[{id:'btc-bitcoin',name:'Bitcoin',symbol:'BTC',rank:1,last_updated:new Date(now).toISOString(),
    quotes:{EUR:{market_cap:1e12,volume_24h:1e9,percent_change_24h:1}}}];
  assert.throws(()=>coinpaprikaCoins([...rows,{...rows[0],id:'another-bitcoin'}],[{symbol:'BTC',name:'Bitcoin'}],now),/coverage_insufficient/);
});
