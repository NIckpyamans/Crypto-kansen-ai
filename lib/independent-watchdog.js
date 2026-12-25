// Independent watchdog for the minute planner and open positions. Runs outside
// the planner (GitHub Actions or an external monitor). By default it only
// inspects state and reports; safe recovery actions live in watchdog-actions.js
// and run only with an explicit switch.
import { plannerSummary } from "./cadence.js";
import { unprotectedStopSymbol } from "./dead-man.js";
import { liveBook } from "./live.js";

export function watchdogCheck(state, now = Date.now(), { actionsEnabled = false } = {}) {
  const checks = [];
  const add = (name, status, message, detail = null) => checks.push({ name, status, message, detail });
  const planner = plannerSummary(state?.cadence, now);
  if (planner.lastAt === null) add("planner", "alert", "De minuutplanner heeft nog geen vertrouwde oproep ontvangen.", planner);
  else if (planner.stopped) add("planner", "alert", `Laatste planneroproep is ${Math.round(planner.ageMs / 60000)} min oud.`, planner);
  else if (!planner.alive) add("planner", "warn", `Plannerheartbeat is ${Math.round(planner.ageMs / 60000)} min oud.`, planner);
  else if (!planner.ready) add("planner", "warn", "Planner is aan het herbouwen na een onderbreking.", planner);
  else add("planner", "ok", `Planner leeft; laatste oproep ${Math.round(planner.ageMs / 60000)} min geleden.`, { ready: planner.ready, streak: planner.streak });

  const book = liveBook(state);
  const paperPosition = state?.position || null;
  const livePosition = book.position || null;
  for (const [label, position] of [["paper", paperPosition], ["live", livePosition]]) {
    if (!position) continue;
    const bad = unprotectedStopSymbol(position);
    if (bad) add(`${label}_position`, "alert", `${label === "paper" ? "Papier" : "Live"}positie ${bad}/EUR heeft geen geldige stop.`, { symbol: bad });
    else add(`${label}_position`, "ok", `${label === "paper" ? "Papier" : "Live"}positie ${position.symbol}/EUR heeft een geldige stop.`, { symbol: position.symbol });
  }
  if (!paperPosition && !livePosition) add("positions", "ok", "Geen open posities.");
  if (livePosition && !book.stopOrder) add("live_stop_order", "alert", `Livepositie ${livePosition.symbol}/EUR heeft geen geregistreerde stoporder op de beurs.`, { symbol: livePosition.symbol });
  else if (livePosition) add("live_stop_order", "ok", "Beschermende stoporder is bekend.", { symbol: livePosition.symbol });

  const stop = book.blocked || book.lastStop || null;
  if (book.blocked && book.blocked.auto !== false) add("live_state", "alert", `Livehandel staat automatisch gestopt: ${book.blocked.reason}.`, { reason: book.blocked.reason, at: book.blocked.at || null });
  else add("live_state", "ok", state?.tradingMode === "live" ? "Livehandel staat aan." : "Livehandel staat uit (papier).");

  if (state?.lastCheck?.ok === false) add("market_data", "warn", "De laatste marktcontrole meldde onvolledige data.");
  else add("market_data", "ok", "Marktdata laatst gezond.");
  const pending = book.pendingOrder;
  if (pending) add("pending_order", "warn", "Er loopt een onzekere live order; herstel is nodig.", { orderId: pending.orderId || null, symbol: pending.intent?.symbol || null });

  const worst = checks.some((check) => check.status === "alert") ? "alert" : checks.some((check) => check.status === "warn") ? "warn" : "ok";
  return {
    status: worst, checkedAt: now, checks,
    summary: worst === "alert" ? checks.find((check) => check.status === "alert").message
      : worst === "warn" ? checks.find((check) => check.status === "warn").message : "Planner en posities zijn gezond.",
    actionsEnabled: Boolean(actionsEnabled),
    note: actionsEnabled
      ? "Onafhankelijke buitenwacht: controleert en herstelt veilig binnen de ingestelde grenzen."
      : "Onafhankelijke buitenwacht: controleert alleen en grijpt niet in."
  };
}

// Kleine beveiligde samenvatting voor externe controle. Geen bedragen, geen
// sleutels en geen volledige ledger: alleen status, leeftijd, budgetpercentage,
// meldingskanaal, REGIE-wachtrij en de laatste reservekopie.
export function watchdogBrief(state, now = Date.now()) {
  const full = watchdogCheck(state, now, { actionsEnabled: false });
  const planner = plannerSummary(state?.cadence, now);
  const budget = state?.storageBudget && typeof state.storageBudget === "object"
    && Number(state.storageBudget.limitBytes) > 0
    ? Math.round((Number(state.storageBudget.bytes || 0) / Number(state.storageBudget.limitBytes)) * 1000) / 10 : null;
  const delivery = state?.alertDelivery && typeof state.alertDelivery === "object" ? state.alertDelivery : null;
  const channels = delivery?.channels && typeof delivery.channels === "object" ? delivery.channels : null;
  const bg = state?.regieBackground && typeof state.regieBackground === "object" ? state.regieBackground : null;
  const backup = state?.backup && typeof state.backup === "object" ? state.backup : null;
  return {
    version: 1, at: now, status: full.status, summary: full.summary,
    planner: { lastAt: planner.lastAt, ageMs: planner.ageMs, ready: planner.ready, verdict: planner.verdict },
    dataOk: typeof state?.lastCheck?.ok === "boolean" ? state.lastCheck.ok : null,
    budgetPercent: budget,
    alerts: { configured: channels ? Boolean(channels.webhook || channels.email || channels.ntfy) : null,
      consecutiveFailures: Math.max(0, Math.floor(Number(delivery?.consecutiveFailures) || 0)),
      lastSuccessAt: Number.isFinite(Number(delivery?.lastSuccessAt)) ? Number(delivery.lastSuccessAt) : null },
    regie: { ok: bg ? bg.ok === true && !(Number(bg.pending) > 0) && !(Number(bg.failed) > 0) : null,
      at: Number.isFinite(Number(bg?.at)) ? Number(bg.at) : null,
      pending: Math.max(0, Math.floor(Number(bg?.pending) || 0)), failed: Math.max(0, Math.floor(Number(bg?.failed) || 0)) },
    backup: backup ? { day: backup.day || null, ok: backup.ok === true, at: Number.isFinite(Number(backup.at)) ? Number(backup.at) : null } : null,
    alertChecks: full.checks.filter((check) => check.status === "alert").map((check) => check.name),
    warnChecks: full.checks.filter((check) => check.status === "warn").map((check) => check.name)
  };
}

// External probe for a separate monitor or GitHub Actions workflow.
export async function probeWatchdog({ baseUrl = "https://crypto-kansen-ai.vercel.app", secret, fetcher = fetch, timeoutMs = 10000 } = {}) {
  const url = `${String(baseUrl).replace(/\/$/, "")}/api/status?action=watchdog`;
  const response = await fetcher(url, { method: "GET", redirect: "error", headers: { Accept: "application/json", Authorization: `Bearer ${secret || ""}` },
    signal: AbortSignal.timeout(timeoutMs) });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { httpStatus: response.status, ok: response.ok && data?.status ? true : false, watchdog: data };
}
