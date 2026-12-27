// Paperbudgetbewaking: reserveert dagelijks genoeg ruimte voor de compacte
// minuut-hartslag en een nooduitstap. Een normale vijfminutenscan mag niet
// door de reserve heen gaan; een grens die in de minuutcontrole is geraakt
// (stop, doel, timeout of koopzone) mag dat wel, tot de harde daglimiet.
import { STORAGE_LIMITS } from "./storage-budget.js";

const DAY_MS = 86400000;
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export const PAPER_BUDGET_RESERVE = Object.freeze({
  heartbeatBytesPerMinute: 18000,
  heartbeatCommandsPerMinute: 7,
  emergencyScans: 2,
  emergencyScanBytes: 700000,
  emergencyScanCommands: 30,
  scanBytesEstimate: 600000,
  scanCommandsEstimate: 20,
  sparseScanBytesEstimate: 180000,
  sparseScanCommandsEstimate: 12
});

export function paperReserveFor(now = Date.now(), budget = null) {
  const dayEnd = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
  const minutesLeft = Math.max(1, Math.ceil((dayEnd - now) / 60000));
  const measuredHeartbeat = budget?.lane === "paper" && budget?.component === "heartbeat"
    ? Number(budget.averageComponentBytes) : NaN;
  const heartbeatBytesPerMinute = Number.isFinite(measuredHeartbeat) && measuredHeartbeat > 0
    ? Math.min(measuredHeartbeat, PAPER_BUDGET_RESERVE.heartbeatBytesPerMinute)
    : PAPER_BUDGET_RESERVE.heartbeatBytesPerMinute;
  return {
    minutesLeft, heartbeatBytesPerMinute,
    bytes: minutesLeft * heartbeatBytesPerMinute + PAPER_BUDGET_RESERVE.emergencyScans * PAPER_BUDGET_RESERVE.emergencyScanBytes,
    commands: minutesLeft * PAPER_BUDGET_RESERVE.heartbeatCommandsPerMinute + PAPER_BUDGET_RESERVE.emergencyScans * PAPER_BUDGET_RESERVE.emergencyScanCommands
  };
}

export function paperBudgetStatus(budget, now = Date.now()) {
  if (!budget || typeof budget !== "object") return null;
  const limits = STORAGE_LIMITS.paper;
  const bytes = Math.max(0, Number(budget.bytes) || 0);
  const commands = Math.max(0, Number(budget.commands) || 0);
  const limitBytes = Number(budget.limitBytes) || limits.bytes;
  const limitCommands = Number(budget.limitCommands) || limits.commands;
  const percentBytes = limitBytes > 0 ? (bytes / limitBytes) * 100 : 0;
  const percentCommands = limitCommands > 0 ? (commands / limitCommands) * 100 : 0;
  const percent = Math.max(percentBytes, percentCommands);
  const level = percent >= 95 ? "critical" : percent >= 80 ? "warn" : "ok";
  return {
    day: budget.day || new Date(now).toISOString().slice(0, 10), lane: "paper",
    bytes, commands, limitBytes, limitCommands,
    percentBytes: round(percentBytes, 1), percentCommands: round(percentCommands, 1),
    percent: round(percent, 1), level, nearLimit: percent >= 80, critical: percent >= 95,
    component: budget.component || null, componentBytes: Number.isFinite(Number(budget.componentBytes)) ? Number(budget.componentBytes) : null,
    componentLimitBytes: Number.isFinite(Number(budget.componentLimitBytes)) ? Number(budget.componentLimitBytes) : null,
    componentCalls: Number.isFinite(Number(budget.componentCalls)) ? Number(budget.componentCalls) : null,
    averageComponentBytes: Number.isFinite(Number(budget.averageComponentBytes)) ? Number(budget.averageComponentBytes) : null,
    rollingBytes: Number.isFinite(Number(budget.rollingBytes)) ? Number(budget.rollingBytes) : null,
    rollingLimitBytes: Number.isFinite(Number(budget.rollingLimitBytes)) ? Number(budget.rollingLimitBytes) : null,
    remainingBytes: Math.max(0, limitBytes - bytes), remainingCommands: Math.max(0, limitCommands - commands)
  };
}

// Selectieve spaarmodus: bij matige budgetdruk blijft een compacte scan
// mogelijk voor bestaande posities en nooduitstappen, terwijl nieuwe instappen,
// research en proefvarianten wachten. De reserve voor minuut-hartslagen en
// noodscans blijft altijd beschermd.
export function scanBudgetDecision({ budget, now = Date.now(), urgent = false } = {}) {
  const status = paperBudgetStatus(budget, now);
  if (!status) return { ok: true, mode: "full", reason: null, status: null, reserve: paperReserveFor(now, budget) };
  const reserve = paperReserveFor(now, budget);
  const headroomBytes = status.limitBytes - status.bytes;
  const headroomCommands = status.limitCommands - status.commands;
  const hardEnough = headroomBytes >= PAPER_BUDGET_RESERVE.sparseScanBytesEstimate &&
    headroomCommands >= PAPER_BUDGET_RESERVE.sparseScanCommandsEstimate;
  if (!hardEnough) return { ok: false, mode: null, reason: "paper_budget_hard_limit", urgent, status, reserve, headroomBytes, headroomCommands };
  if (urgent) return { ok: true, mode: "full", reason: null, urgent, status, reserve, headroomBytes, headroomCommands };
  const fullEnough = headroomBytes >= reserve.bytes + PAPER_BUDGET_RESERVE.scanBytesEstimate &&
    headroomCommands >= reserve.commands + PAPER_BUDGET_RESERVE.scanCommandsEstimate;
  if (fullEnough) return { ok: true, mode: "full", reason: null, urgent: false, status, reserve, headroomBytes, headroomCommands };
  const sparseEnough = headroomBytes >= reserve.bytes + PAPER_BUDGET_RESERVE.sparseScanBytesEstimate &&
    headroomCommands >= reserve.commands + PAPER_BUDGET_RESERVE.sparseScanCommandsEstimate;
  if (sparseEnough) return { ok: true, mode: "sparse", reason: "paper_budget_sparse", urgent: false, status, reserve, headroomBytes, headroomCommands };
  return { ok: false, mode: null, reason: "paper_budget_reserve", urgent: false, status, reserve, headroomBytes, headroomCommands };
}
