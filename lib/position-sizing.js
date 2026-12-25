// Positiegrootte op basis van risico, stopafstand en werkelijke kosten.
// Puur rekenwerk voor de proefvarianten; de officiële paperbot en de live-laag
// gebruiken dit pas nadat de variant voldoende trades en een betere 95%-band
// heeft laten zien.
import { EXECUTION_COST_RATE } from "./config.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

export function lossRateFor(entry, stop, feeRate = EXECUTION_COST_RATE) {
  const entryN = Number(entry), stopN = Number(stop), fee = Number(feeRate);
  if (!(entryN > 0 && stopN > 0 && stopN < entryN) || !isNum(fee) || fee < 0 || fee >= 1) return null;
  return 1 - (stopN * (1 - fee)) / (entryN * (1 + fee));
}

export function volatilityPositionSize({ cash = 0, entry = null, stop = null, riskPct = 0.02,
  feeRate = EXECUTION_COST_RATE, maxAllocationPct = 1, minAllocation = 0 } = {}) {
  const pot = Number(cash), entryN = Number(entry), stopN = Number(stop);
  const risk = Number(riskPct), capPct = Number(maxAllocationPct), fee = Number(feeRate), floor = Number(minAllocation);
  if (!(pot > 0) || !(entryN > 0 && stopN > 0 && stopN < entryN) || !(risk > 0 && risk < 1) ||
      !(capPct > 0 && capPct <= 1) || !isNum(fee) || fee < 0 || fee >= 1) {
    return { allocation: 0, riskBudgetEur: 0, lossRate: null, stopRate: null, feeRate: fee,
      cappedBy: "invalid_inputs", riskAtStopEur: null };
  }
  const lossRate = lossRateFor(entryN, stopN, fee);
  if (!(lossRate > 0)) return { allocation: 0, riskBudgetEur: pot * risk, lossRate: null, stopRate: null, feeRate: fee,
    cappedBy: "invalid_stop", riskAtStopEur: null };
  const riskBudgetEur = pot * risk;
  const riskSized = riskBudgetEur / lossRate;
  const cashCap = pot * capPct;
  const allocation = Math.max(0, Math.min(cashCap, riskSized));
  const cappedBy = cashCap <= riskSized ? "max_allocation" : "risk";
  const finalAllocation = allocation < floor ? 0 : allocation;
  return {
    allocation: finalAllocation,
    riskBudgetEur,
    lossRate,
    stopRate: 1 - stopN / entryN,
    feeRate: fee,
    cappedBy: finalAllocation === 0 ? "below_minimum" : cappedBy,
    riskAtStopEur: finalAllocation > 0 ? finalAllocation * lossRate : 0
  };
}
