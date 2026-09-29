import test from 'node:test';
import assert from 'node:assert/strict';
import { publicFetch } from '../lib/public-http.js';

test('optional demo key is sent only to CoinGecko', async () => {
  const old=process.env.COINGECKO_DEMO_API_KEY,original=globalThis.fetch,seen=[];
  try {
    process.env.COINGECKO_DEMO_API_KEY='test-key';
    globalThis.fetch=async (url,options)=>{seen.push({url,headers:options.headers});return {ok:true,status:200,text:async()=>'{}'};};
    await publicFetch('https://api.coingecko.com/api/v3/global');
    await publicFetch('https://api.coinpaprika.com/v1/global');
    assert.equal(seen[0].headers['x-cg-demo-api-key'],'test-key');
    assert.equal(seen[1].headers['x-cg-demo-api-key'],undefined);
  } finally {
    globalThis.fetch=original;
    if (old === undefined) delete process.env.COINGECKO_DEMO_API_KEY;
    else process.env.COINGECKO_DEMO_API_KEY=old;
  }
});
