// Cost model based on real order-book depth. A market order walks the book, so
// the effective entry and exit price differ from the mid. This module combines
// slippage from the book with the taker fees on both sides. Pure arithmetic.
import { EXECUTION_COST_RATE } from "./config.js";
import { depthCheck, orderBookLevels, maxSlippagePct } from "./depth-check.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

// Cost estimate for a full round trip of a buy sized `amountQuote` euro and a
// sell of the bought units. `targetPercent` is the projected move from mid.
export function roundTripCostModel({ book = null, amountQuote = null, side = "buy", targetPercent = 0.05,
  feeRate = EXECUTION_COST_RATE, maxSlippage = maxSlippagePct() } = {}) {
  const entry = depthCheck({ book, side, amountQuote, maxSlippagePct: maxSlippage });
  if (!entry.available) {
    return { available: false, ok: false, reason: entry.reason || "book_unavailable", feeRate,
      note: "Geen orderboekdiepte beschikbaar; kosten niet te schatten." };
  }
  const levels = orderBookLevels(book);
  const units = isNum(entry.filledAmount) ? entry.filledAmount : 0;
  const targetBid = isNum(levels.mid) && isNum(targetPercent) ? levels.mid * (1 + targetPercent) : null;
  const exit = units > 0 && targetBid ? depthCheck({ book, side: "sell", amount: units, referencePrice: targetBid, maxSlippagePct: 100 }) : null;
  const entryFee = isNum(entry.filledQuote) ? entry.filledQuote * feeRate : null;
  const exitValue = exit?.proceedsQuote ?? exit?.filledQuote ?? null;
  const exitFee = isNum(exitValue) ? exitValue * feeRate : null;
  const fees = isNum(entryFee) && isNum(exitFee) ? entryFee + exitFee : null;
  const gross = isNum(exitValue) && isNum(entry.filledQuote) ? exitValue - entry.filledQuote : null;
  const net = isNum(gross) && isNum(fees) ? gross - fees : null;
  // Kostensleep = ideale beweging vanaf middenkoers naar het doeldoel minus het
  // werkelijke netto resultaat. Bevat spread, slippage op beide zijden en fees.
  const idealGross = units > 0 && isNum(targetBid) && isNum(entry.mid) ? units * (targetBid - entry.mid) : null;
  const totalCost = isNum(idealGross) && isNum(net) ? idealGross - net : fees;
  const entrySlippagePct = isNum(entry.slippagePct) ? entry.slippagePct : 0;
  const exitSlippagePct = isNum(exit?.slippagePct) ? Math.max(0, exit.slippagePct) : 0;
  const costPct = isNum(totalCost) && isNum(entry.filledQuote) && entry.filledQuote > 0 ? (totalCost / entry.filledQuote) * 100 : null;
  return {
    available: true, ok: Boolean(entry.ok) && isNum(exitValue), reason: !entry.ok ? entry.reason : !exitValue ? "exit_depth_unknown" : null,
    side, amountQuote: round(amountQuote, 2), filledQuote: entry.filledQuote, units: round(units, 8),
    averageEntry: entry.averagePrice, mid: entry.mid,
    entrySlippagePct: round(entrySlippagePct, 4), exitSlippagePct: round(exitSlippagePct, 4),
    slippageCostEur: isNum(idealGross) && isNum(gross) ? round(idealGross - gross, 4) : null,
    feeRate, fees: round(fees, 4), entryFee: round(entryFee, 4), exitFee: round(exitFee, 4),
    gross: round(gross, 4), totalCost: round(totalCost, 4), net: round(net, 4), costPct: round(costPct, 3),
    exitAverage: exit?.averagePrice ?? null, levelsUsed: entry.levelsUsed,
    note: "Kosten geschat uit de werkelijke orderboekniveaus plus 0,25% takerkosten per kant."
  };
}

// Break-even move from mid needed to cover fees and both sides of the spread.
export function breakEvenMovePct({ book = null, amountQuote = null, feeRate = EXECUTION_COST_RATE } = {}) {
  const model = roundTripCostModel({ book, amountQuote, targetPercent: 0, feeRate });
  if (!model?.available || !isNum(model.filledQuote) || !isNum(model.units) || !isNum(model.mid) || model.filledQuote <= 0) return null;
  const proceedsAtMid = model.units * model.mid * (1 - feeRate);
  const lossAtMid = model.filledQuote - proceedsAtMid;
  return round((lossAtMid / model.filledQuote) * 100, 3);
}
