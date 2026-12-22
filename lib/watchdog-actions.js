// Veilige herstelacties voor de onafhankelijke buitenwacht. Standaard staat dit
// uit: de buitenwacht controleert dan alleen. Met WATCHDOG_ACTIONS=1 plaatst zij
// een ontbrekende beschermende stop, annuleert een verlopen limietorder of start
// na een ingestelde planneruitval een nooduitstap. Elke actie gaat via de
// bestaande orderlaag en wordt gelogd; er wordt nooit een tweede order verstuurd.
import { plannerSummary } from "./cadence.js";
import { liveCaps, placeProtectiveStop } from "./live.js";
import { cancelOrder } from "./bitvavo-order.js";
import { emergencyExitLive } from "./live-actions.js";

const AUDIT_LIMIT = 50;
const ACTION_LOG_LIMIT = 20;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const bookOf = (state) => state?.live && typeof state.live === "object" ? state.live : {};

export function watchdogActionConfig(env = process.env) {
  const minutes = Number(env.WATCHDOG_EXIT_AFTER_MIN);
  return {
    enabled: String(env.WATCHDOG_ACTIONS || "").trim() === "1",
    exitAfterMs: isNum(minutes) && minutes >= 0 ? minutes * 60000 : 30 * 60000
  };
}

export function planWatchdogActions(state, { env = process.env, now = Date.now() } = {}) {
  const config = watchdogActionConfig(env);
  if (!config.enabled) return [];
  const book = bookOf(state);
  const actions = [];
  const position = book.position && Number(book.position.units) > 0 ? book.position : null;
  if (position && !book.stopOrder) {
    actions.push({ type: "place_stop", symbol: position.symbol || null,
      reason: "protective_stop_missing", detail: "Livepositie zonder geregistreerde stoporder; de buitenwacht plaatst de beschermende stop." });
  }
  const pending = book.pendingLimit && typeof book.pendingLimit === "object" ? book.pendingLimit : null;
  if (pending) {
    const paperClosed = !state?.position || state.position.symbol !== pending.symbol;
    const expired = now >= Number(pending.expiresAt);
    if (expired || paperClosed) {
      actions.push({ type: "cancel_pending_limit", symbol: pending.symbol || null, orderId: pending.orderId || null,
        reason: paperClosed ? "limit_paper_closed" : "limit_expired",
        detail: paperClosed ? "De paperpositie is weg; de limietorder wordt geannuleerd." : "De limietorder is verlopen en wordt geannuleerd." });
    }
  }
  if (position && config.exitAfterMs > 0) {
    const planner = plannerSummary(state?.cadence, now);
    if (planner.stopped && isNum(planner.ageMs) && planner.ageMs >= config.exitAfterMs) {
      actions.push({ type: "emergency_exit", symbol: position.symbol || null, reason: "planner_stopped_watchdog",
        detail: `De minuutplanner is ${Math.round(planner.ageMs / 60000)} min stil; de buitenwacht start de nooduitstap.` });
    }
  }
  return actions;
}

function recordActionLog(state, entry) {
  state.watchdogActions = [...(Array.isArray(state.watchdogActions) ? state.watchdogActions : []), entry].slice(-ACTION_LOG_LIMIT);
}

function recordLimitCanceled(book, pending, now, log) {
  const trial = book.limitEntry && typeof book.limitEntry === "object" ? book.limitEntry : { uses: 0, items: [] };
  trial.uses = (Number(trial.uses) || 0) + 1;
  trial.items = [...(Array.isArray(trial.items) ? trial.items : []),
    { ...pending, outcome: "cancelled_watchdog", at: now }].slice(-10);
  book.limitEntry = trial;
}

export async function runWatchdogActions(state, { env = process.env, fetcher = fetch, now = Date.now(), deps = null } = {}) {
  const config = watchdogActionConfig(env);
  const planned = planWatchdogActions(state, { env, now });
  const actions = [];
  if (!config.enabled) return { enabled: false, planned, actions, state };
  const book = bookOf(state);
  const caps = (deps?.liveCaps || liveCaps)(env, state?.live?.limitOverride || null);
  const log = (entry) => { book.audit = [...(Array.isArray(book.audit) ? book.audit : []), { ...entry, at: now }].slice(-AUDIT_LIMIT); };
  const runPlaceStop = deps?.placeProtectiveStop || placeProtectiveStop;
  const runCancel = deps?.cancelOrder || cancelOrder;
  const runExit = deps?.emergencyExitLive || emergencyExitLive;
  for (const action of planned) {
    let result;
    try {
      if (action.type === "place_stop") {
        const placed = await runPlaceStop({ state, book, caps, position: book.position, env, fetcher, now, log });
        result = placed ? { status: "ok", detail: `Stoporder geplaatst op ${book.position?.stop}.` }
          : { status: "failed", detail: state.live?.blocked?.reason || "stop_order_failed" };
      } else if (action.type === "cancel_pending_limit") {
        const pending = book.pendingLimit;
        if (!pending) result = { status: "skipped", detail: "Geen open limietorder meer." };
        else {
          const canceled = await runCancel({ market: pending.market, orderId: pending.orderId,
            operatorId: pending.operatorId || undefined, env, fetcher, now });
          if (canceled?.filledAmount > 0) {
            result = { status: "failed", detail: "De limietorder bleek (deels) gevuld; controleer de positie." };
          } else {
            recordLimitCanceled(book, pending, now, log);
            delete book.pendingLimit;
            log({ type: "live-limit-canceled-watchdog", symbol: pending.symbol || null, orderId: pending.orderId || null });
            result = { status: "ok", detail: "Verlopen limietorder geannuleerd." };
          }
        }
      } else if (action.type === "emergency_exit") {
        const exited = await runExit(state, { env, fetcher, now });
        result = exited?.status === "ok" ? { status: "ok", detail: "Nooduitstap uitgevoerd; livehandel staat uit." }
          : { status: "failed", detail: exited?.reason || exited?.status || "emergency_exit_failed" };
      } else {
        result = { status: "skipped", detail: "Onbekende actie." };
      }
    } catch (error) {
      result = { status: "failed", detail: String(error?.message || "watchdog_action_failed").slice(0, 120) };
    }
    const entry = { type: action.type, symbol: action.symbol || null, orderId: action.orderId || null,
      status: result.status, detail: result.detail, reason: action.reason, at: now };
    actions.push(entry);
    log({ type: `watchdog-${action.type}`, symbol: action.symbol || null, status: result.status, detail: result.detail });
    recordActionLog(state, entry);
  }
  return { enabled: true, planned, actions, state };
}
