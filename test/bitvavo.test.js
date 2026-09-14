import test from "node:test";
import assert from "node:assert/strict";
import { readPrivate, accountSnapshot, signRead } from "../lib/bitvavo-account.js";
import { createHmac } from "node:crypto";
test("private client only signs allowlisted GET requests and never forwards redirects", async () => {
  const options = {env:{BITVAVO_API_KEY:"key", BITVAVO_API_SECRET:"secret"}, now:()=>123,
    fetcher:async (url, init) => {
      assert.equal(url,"https://api.bitvavo.com/v2/balance");
      assert.equal(init.method,"GET"); assert.equal(init.redirect,"error");
      assert.equal(init.headers["Bitvavo-Access-Signature"],createHmac("sha256","secret").update("123GET/v2/balance").digest("hex"));
      return {ok:true,json:async()=>[]};
    }};
  await readPrivate("/v2/balance", options);
  await assert.rejects(readPrivate("/v2/order",options),/not_allowed/);
});
test("balance stays available when orders are denied and raw errors never leak",async()=>{
  const data=await accountSnapshot({env:{BITVAVO_API_KEY:"key",BITVAVO_API_SECRET:"secret"},
    fetcher:async url=>url.endsWith("/balance") ? {ok:true,json:async()=>[{symbol:"EUR",available:"5",inOrder:"0"}]} :
    {ok:false,status:403,json:async()=>({errorCode:303,error:"sensitive upstream detail"})}});
  assert.equal(data.connected,true);assert.equal(data.orders,null);assert.equal(data.ordersError,"bitvavo_error_303");
  assert.equal(data.liveTrading,false);
});

