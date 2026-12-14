// One-minute trigger for the Crypto Kansen AI paper check.
// Runs in the owner's own Cloudflare account as a Cron Trigger, as an
// alternative to cron-job.org. It only calls the secured owner endpoint; it
// holds no ledger, no order access and no market data.
// Secrets: CRON_SECRET (wrangler secret put). Var: APP_URL.

async function runCheck(env) {
  if (!env.APP_URL || !env.CRON_SECRET) return { ok: false, error: "missing_configuration" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(env.APP_URL.replace(/\/+$/, "") + "/api/cron", {
      headers: {
        Authorization: "Bearer " + env.CRON_SECRET,
        "X-Paper-Scheduler": "1",
        Accept: "application/json"
      },
      signal: controller.signal,
      redirect: "manual"
    });
    // The endpoint answers HTTP 200 for runtime failures on purpose, so the
    // trigger is never auto-disabled. It keeps 401 for a wrong secret.
    // A stale secret still returns 200, but the body says trusted:false and no
    // minute heartbeat is recorded, which freezes the planner without an error.
    const body = await response.json().catch(() => null);
    return { ok: response.ok && body?.trusted !== false, status: response.status, trusted: body?.trusted ?? null };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async scheduled(_event, env, ctx) {
    const result = await runCheck(env);
    if (!result.ok) console.error("paper_minute_check_failed", JSON.stringify(result));
    else if (result.trusted === false) console.error("paper_minute_check_untrusted", JSON.stringify(result));
  },
  // Nothing to trigger by hand: the Cron Trigger is the only caller.
  async fetch() {
    return new Response("Crypto Kansen AI minuutplanner draait via de cron-trigger.\n", {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
};
