// Dead-man observation: warns when the minute planner or the live position
// stops reporting. It never sends an order or touches the exchange; the
// dashboard, the preflight and notifications use this status.
import { plannerSummary } from "./cadence.js";

export const DEAD_MAN_IDLE_MS = 5 * 60 * 1000;
export const DEAD_MAN_POSITION_MS = 2 * 60 * 1000;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const ageText = (ms) => ms === null ? "onbekend" : ms < 3600000
  ? `${Math.max(1, Math.round(ms / 60000))} min`
  : `${(ms / 3600000).toFixed(1).replace(".", ",")} uur`;
const validStop = (position) => Number(position?.stop) > 0 && Number(position?.entry) > 0 && Number(position.stop) < Number(position.entry);

// Returns the symbol when an open position has no valid stop below its entry,
// or null when the stop is valid. Shared by dead-man, notifications and alerts.
export function unprotectedStopSymbol(position) {
  if (!position || typeof position !== "object") return null;
  if (validStop(position)) return null;
  return /^[A-Z0-9]{2,15}$/.test(String(position.symbol || "")) ? String(position.symbol) : "live";
}

export function deadManStatus({ ledger = null, live = null, planner = null, now = Date.now() } = {}) {
  const source = planner && typeof planner === "object" ? planner : plannerSummary(ledger?.cadence || {}, now);
  const ageMs = isNum(source.ageMs) ? Math.max(0, source.ageMs) : isNum(source.lastAt) ? Math.max(0, now - source.lastAt) : null;
  const book = live && typeof live === "object" ? live : ledger?.live && typeof ledger.live === "object" ? ledger.live : {};
  const tracked = book.position && typeof book.position === "object" ? book.position : null;
  const paperPosition = ledger?.position && typeof ledger.position === "object" ? ledger.position : null;
  const livePositionOpen = Boolean(tracked);
  const paperOpen = Boolean(paperPosition || ledger?.pending);
  const thresholdMs = livePositionOpen || paperOpen ? DEAD_MAN_POSITION_MS : DEAD_MAN_IDLE_MS;
  const plannerStale = ageMs === null || ageMs > thresholdMs;
  const livePositionWithoutStop = livePositionOpen && !validStop(tracked);
  const paperPositionWithoutStop = Boolean(paperPosition) && !validStop(paperPosition);
  const alerts = [];
  if (plannerStale) {
    alerts.push({ code: "planner_stale",
      message: `De minuutplanner is ${ageText(ageMs)} stil (grens ${Math.round(thresholdMs / 60000)} min). ${livePositionOpen || paperOpen ? "Een open positie heeft dan geen actieve stop." : "Nieuwe instappen wachten tot de planner terug is."}` });
  }
  if (livePositionWithoutStop || paperPositionWithoutStop) {
    const symbol = tracked?.symbol || paperPosition?.symbol;
    alerts.push({ code: "live_position_unprotected",
      message: `De open positie${symbol ? ` in ${symbol}/EUR` : ""} heeft geen geldige stop onder de instap.` });
  }
  return {
    ok: alerts.length === 0, checkedAt: now,
    mode: ledger?.tradingMode === "live" ? "live" : "paper",
    plannerVerdict: source.verdict || null,
    plannerLastAt: isNum(source.lastAt) ? source.lastAt : null,
    plannerAgeMs: ageMs, thresholdMs, plannerStale,
    livePositionOpen, paperPositionOpen: Boolean(paperPosition),
    livePositionWithoutStop: livePositionWithoutStop || paperPositionWithoutStop,
    alerts
  };
}
