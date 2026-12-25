// One-minute trigger and independent watch for the Crypto Kansen AI paper
// check. Runs in the owner's own Cloudflare account as a Cron Trigger. It only
// calls the secured owner endpoint and, when configured, an alert webhook; it
// holds no ledger, no order access and no market data.
// Secrets: CRON_SECRET, optional ALERT_WEBHOOK_URL / ALERT_WEBHOOK_TOKEN or
// NTFY_TOPIC (optional NTFY_SERVER).
// Vars: APP_URL, optional ALERT_COOLDOWN_SECONDS.

const HEARTBEAT_STALE_MS = 3 * 60 * 1000;
const DEFAULT_COOLDOWN_SECONDS = 15 * 60;
export const WEEKLY_HEALTH_CRON = "0 8 * * 1";

export function issueKey(issues) {
  return (Array.isArray(issues) ? issues : []).map((issue) => String(issue.code || "unknown")).sort().join(",");
}

async function runCheck(env, { fetcher = fetch, now = Date.now() } = {}) {
  if (!env.APP_URL || !env.CRON_SECRET) {
    return { ok: false, error: "missing_configuration", at: now,
      issues: [{ code: "missing_configuration", message: "APP_URL of CRON_SECRET ontbreekt in de Worker." }] };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetcher(env.APP_URL.replace(/\/+$/, "") + "/api/cron", {
      headers: {
        Authorization: "Bearer " + env.CRON_SECRET,
        "X-Paper-Scheduler": "1",
        "X-Paper-Scheduler-Id": "cloudflare-worker",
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
    const issues = [];
    if (!response.ok) issues.push({ code: `http_${response.status}`, message: `Cron gaf HTTP ${response.status}.` });
    if (body?.error) issues.push({ code: "cron_error", message: `Cronfout: ${String(body.error)}${body.message ? " — " + String(body.message).slice(0, 180) : ""}.` });
    if (body && body.trusted === false) issues.push({ code: "untrusted", message: "De planner gebruikt een ongeldig CRON_SECRET; de hartslag wordt niet bijgewerkt." });
    if (body && body.executionOk === false) issues.push({ code: "execution_failed", message: "De croncontrole meldt executionOk:false." });
    if (body && body.status === "scheduler_conflict") issues.push({ code: "scheduler_conflict", message: "Een andere minuutplanner probeert de cron aan te sturen; deze oproep is geweigerd." });
    if (body && (body.status === "error" || body.status === "unconfigured")) issues.push({ code: `status_${body.status}`, message: `Cronstatus is ${body.status}.` });
    if (body && body.stopOk === false) issues.push({ code: "stop_missing", message: "Een open positie mist een geldige paperstop of beschermende live stop." });
    const lastAt = Number(body?.cadence?.lastAt);
    if (body && body.trusted !== false && (body.executionOk !== false || Number.isFinite(lastAt))) {
      if (!Number.isFinite(lastAt) || now - lastAt > HEARTBEAT_STALE_MS) {
        issues.push({ code: "heartbeat_stale", message: `Laatste hartslag is ${Number.isFinite(lastAt) ? Math.round((now - lastAt) / 1000) + " s" : "onbekend"} oud.` });
      }
    }
    const budget = body?.budget && typeof body.budget === "object" ? body.budget : null;
    const percent = Number(budget?.percent);
    if (Number.isFinite(percent) && percent >= 80) {
      issues.push({ code: percent >= 95 ? "budget_critical" : "budget_warning",
        message: `Paperbudget is ${percent}% gebruikt (${budget.level || "warn"}).` });
    }
    if (body?.budgetGuard) issues.push({ code: "budget_guard", message: `Volledige scan wacht op de budgetreserve (${body.budgetGuard}).` });
    return {
      ok: response.ok && issues.length === 0, status: response.status,
      trusted: body?.trusted ?? null, executionOk: body?.executionOk ?? null,
      cronStatus: body?.status ?? null, cadence: body?.cadence ?? null,
      budget, stopOk: body?.stopOk ?? null, minuteCheck: body?.minuteCheck ?? null,
      issues, at: now
    };
  } catch (error) {
    return { ok: false, error: String(error?.message || error), at: now,
      issues: [{ code: "fetch_failed", message: `Worker kon /api/cron niet bereiken: ${String(error?.message || error).slice(0, 180)}.` }] };
  } finally {
    clearTimeout(timer);
  }
}

async function claimCooldown(env, key, now, cooldownSeconds) {
  const cache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
  if (!cache) return true;
  try {
    const request = new Request(`https://alert-cooldown.invalid/${encodeURIComponent(key)}`);
    const hit = await cache.match(request);
    if (hit) return false;
    await cache.put(request, new Response("1", { headers: { "Cache-Control": `max-age=${cooldownSeconds}` } }));
    return true;
  } catch {
    return true;
  }
}

function cleanNtfyTopic(value) {
  const topic = String(value || "").trim();
  return /^[A-Za-z0-9_-]{3,64}$/.test(topic) ? topic : "";
}

function cleanNtfyServer(value) {
  const server = String(value || "").trim().replace(/\/+$/, "");
  return /^https:\/\//i.test(server) ? server : "https://ntfy.sh";
}

export async function sendAlert(env, result, { fetcher = fetch, now = Date.now() } = {}) {
  if (!result?.issues?.length) return { sent: false, reason: "no_issues" };
  const webhook = /^https:\/\//i.test(String(env.ALERT_WEBHOOK_URL || "").trim()) ? String(env.ALERT_WEBHOOK_URL).trim() : "";
  const ntfyTopic = cleanNtfyTopic(env.NTFY_TOPIC);
  if (!webhook && !ntfyTopic) return { sent: false, reason: "alert_channel_not_configured" };
  const cooldown = Math.max(60, Math.floor(Number(env.ALERT_COOLDOWN_SECONDS) || DEFAULT_COOLDOWN_SECONDS));
  if (!(await claimCooldown(env, issueKey(result.issues), now, cooldown))) return { sent: false, reason: "deduplicated" };
  const text = `Crypto Kansen AI waarschuwing: ${result.issues.map((issue) => issue.message || issue.code).join(" | ")}`;
  const payload = {
    source: "crypto-kansen-ai-worker", at: new Date(now).toISOString(),
    issues: result.issues, executionOk: result.executionOk ?? null, trusted: result.trusted ?? null,
    cronStatus: result.cronStatus ?? null, budget: result.budget ?? null, stopOk: result.stopOk ?? null,
    cadence: result.cadence ? { lastAt: result.cadence.lastAt ?? null, ready: Boolean(result.cadence.ready) } : null,
    text
  };
  const channels = [];
  const failed = [];
  if (webhook) {
    try {
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      if (env.ALERT_WEBHOOK_TOKEN) headers.Authorization = "Bearer " + env.ALERT_WEBHOOK_TOKEN;
      const response = await fetcher(webhook, { method: "POST", headers, body: JSON.stringify(payload) });
      if (response?.ok) channels.push("webhook");
      else failed.push(`webhook_http_${response?.status || "unknown"}`);
    } catch (error) {
      failed.push(`webhook_failed:${String(error?.message || error).slice(0, 120)}`);
    }
  }
  if (ntfyTopic) {
    try {
      const response = await fetcher(`${cleanNtfyServer(env.NTFY_SERVER)}/${encodeURIComponent(ntfyTopic)}`, {
        method: "POST",
        headers: { "Content-Type": "text/plain; charset=utf-8", "Title": "Crypto Kansen AI",
          "Priority": "high", "Tags": "bell" },
        body: `${text}\n\n${new Date(now).toISOString()}`
      });
      if (response?.ok) channels.push("ntfy");
      else failed.push(`ntfy_http_${response?.status || "unknown"}`);
    } catch (error) {
      failed.push(`ntfy_failed:${String(error?.message || error).slice(0, 120)}`);
    }
  }
  if (channels.length) return { sent: true, at: now, channels };
  return { sent: false, reason: failed[0] || "alert_failed" };
}

// Wekelijkse "alles gezond"-melding via dezelfde kanalen. Zo weet de eigenaar
// dat de alarmketen leeft ook als er weken geen storing is. De cron draait
// eenmaal per week; een cooldown van zes dagen voorkomt dubbele pushes.
export async function sendHealthy(env, result, { fetcher = fetch, now = Date.now() } = {}) {
  const webhook = /^https:\/\//i.test(String(env.ALERT_WEBHOOK_URL || "").trim()) ? String(env.ALERT_WEBHOOK_URL).trim() : "";
  const ntfyTopic = cleanNtfyTopic(env.NTFY_TOPIC);
  if (!webhook && !ntfyTopic) return { sent: false, reason: "alert_channel_not_configured" };
  const cooldown = Math.max(60, Math.floor(Number(env.HEALTHY_COOLDOWN_SECONDS) || 6 * 24 * 3600));
  if (!(await claimCooldown(env, "weekly_healthy", now, cooldown))) return { sent: false, reason: "deduplicated" };
  const lastAt = Number(result?.cadence?.lastAt);
  const age = Number.isFinite(lastAt) ? Math.max(0, Math.round((now - lastAt) / 1000)) : null;
  const percent = Number(result?.budget?.percent);
  const text = `Crypto Kansen AI: alles gezond. Planner ${age === null ? "onbekend" : age + " s geleden"}, ` +
    `budget ${Number.isFinite(percent) ? percent + "%" : "onbekend"}, stop ${result?.stopOk === false ? "ontbreekt" : "in orde"}.`;
  const payload = { source: "crypto-kansen-ai-worker", at: new Date(now).toISOString(), healthy: true,
    executionOk: result?.executionOk ?? null, cronStatus: result?.cronStatus ?? null, budget: result?.budget ?? null,
    stopOk: result?.stopOk ?? null, cadence: result?.cadence ? { lastAt: result.cadence.lastAt ?? null, ready: Boolean(result.cadence.ready) } : null, text };
  const channels = [];
  const failed = [];
  if (webhook) {
    try {
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      if (env.ALERT_WEBHOOK_TOKEN) headers.Authorization = "Bearer " + env.ALERT_WEBHOOK_TOKEN;
      const response = await fetcher(webhook, { method: "POST", headers, body: JSON.stringify(payload) });
      if (response?.ok) channels.push("webhook"); else failed.push(`webhook_http_${response?.status || "unknown"}`);
    } catch (error) { failed.push(`webhook_failed:${String(error?.message || error).slice(0, 120)}`); }
  }
  if (ntfyTopic) {
    try {
      const response = await fetcher(`${cleanNtfyServer(env.NTFY_SERVER)}/${encodeURIComponent(ntfyTopic)}`, {
        method: "POST",
        headers: { "Content-Type": "text/plain; charset=utf-8", "Title": "Crypto Kansen AI · alles gezond",
          "Priority": "default", "Tags": "white_check_mark" },
        body: `${text}\n\n${new Date(now).toISOString()}`
      });
      if (response?.ok) channels.push("ntfy"); else failed.push(`ntfy_http_${response?.status || "unknown"}`);
    } catch (error) { failed.push(`ntfy_failed:${String(error?.message || error).slice(0, 120)}`); }
  }
  if (channels.length) return { sent: true, at: now, channels };
  return { sent: false, reason: failed[0] || "alert_failed" };
}

export default {
  async scheduled(event, env, ctx) {
    const result = await runCheck(env);
    if (result.issues?.length) {
      console.error("paper_minute_check_issue", JSON.stringify({ at: result.at, status: result.status, issues: result.issues }));
      const alert = sendAlert(env, result, { now: result.at });
      if (ctx?.waitUntil) ctx.waitUntil(alert);
      else await alert;
    } else if (!result.ok) {
      console.error("paper_minute_check_failed", JSON.stringify({ at: result.at, error: result.error }));
    } else if (event?.cron === WEEKLY_HEALTH_CRON) {
      const healthy = sendHealthy(env, result, { now: result.at });
      if (ctx?.waitUntil) ctx.waitUntil(healthy);
      else await healthy;
    }
  },
  // Nothing to trigger by hand: the Cron Trigger is the only caller.
  async fetch() {
    return new Response("Crypto Kansen AI minuutplanner draait via de cron-trigger.\n", {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
};

export { runCheck };
