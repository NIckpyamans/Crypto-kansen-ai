// Run on an always-on Node 22+ host, using its secret manager.
// Never use exchange API credentials. The endpoint only changes the paper ledger.
const base = process.env.PAPER_BASE_URL || 'https://crypto-kansen-ai.vercel.app';
if (new URL(base).origin !== 'https://crypto-kansen-ai.vercel.app') throw Error('unexpected_origin');
if (!process.env.CRON_SECRET) throw Error('CRON_SECRET required');
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const response = await fetch(`${base}/api/cron`, { redirect:'error', signal:AbortSignal.timeout(50000),
      headers:{Authorization:`Bearer ${process.env.CRON_SECRET}`, 'X-Paper-Scheduler':'1'} });
    const data = await response.json();
    if (data.mode !== 'paper' || data.liveTrading !== false) throw Error('unexpected_response');
    console.log(JSON.stringify({ at:new Date().toISOString(), status:response.status, ready:data.cadence?.ready, awaitingScheduler:data.awaitingScheduler, dataHealthy:data.dataHealthy, skipped:data.skipped || false }));
  } catch { console.error(JSON.stringify({at:new Date().toISOString(),error:'paper_check_failed'})); }
  finally { busy = false; }
}
await tick();
setInterval(tick, 60000);
