// Data quality report from "The Real Algo Trading Roadmap" (Arwaz Az, ch. 8):
// count errors and warnings, never repair the data silently.

export const VALIDATION_LIMITS = Object.freeze({ maxAbsReturn: 0.25, staleRun: 10 });

export function validateOHLCV(bars, { maxAbsReturn = VALIDATION_LIMITS.maxAbsReturn, staleRun = VALIDATION_LIMITS.staleRun } = {}) {
  const errors = [], warnings = [];
  const list = Array.isArray(bars) ? bars : [];
  if (list.length < 2) errors.push({ code: "too_few_bars", count: list.length });
  let duplicates = 0, outOfOrder = 0, badNumbers = 0, nonPositive = 0, badRange = 0, negativeVolume = 0;
  let bigMoves = 0, staleRuns = 0, staleRunLength = 0, sameCloses = 0;
  let previous = null;
  for (let i = 0; i < list.length; i++) {
    const bar = list[i];
    const numbers = bar && [bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume];
    if (!numbers || !numbers.every((value) => Number.isFinite(value))) { badNumbers++; previous = null; sameCloses = 0; continue; }
    if (previous && bar.timestamp === previous.timestamp) duplicates++;
    if (previous && bar.timestamp < previous.timestamp) outOfOrder++;
    if (!(bar.open > 0 && bar.high > 0 && bar.low > 0 && bar.close > 0)) { nonPositive++; previous = bar; sameCloses = 0; continue; }
    if (bar.volume < 0) negativeVolume++;
    if (bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close) || bar.high < bar.low) badRange++;
    if (previous && previous.close > 0) {
      const move = Math.abs(bar.close / previous.close - 1);
      if (move > maxAbsReturn) bigMoves++;
      if (bar.close === previous.close) {
        sameCloses++;
        if (sameCloses === staleRun) staleRunLength++;
        if (sameCloses >= staleRun) staleRuns = Math.max(staleRuns, sameCloses);
      } else sameCloses = 0;
    }
    previous = bar;
  }
  if (duplicates) errors.push({ code: "duplicate_timestamps", count: duplicates });
  if (outOfOrder) errors.push({ code: "out_of_order_timestamps", count: outOfOrder });
  if (badNumbers) errors.push({ code: "non_finite_values", count: badNumbers });
  if (nonPositive) errors.push({ code: "non_positive_prices", count: nonPositive });
  if (badRange) errors.push({ code: "inconsistent_high_low", count: badRange });
  if (negativeVolume) errors.push({ code: "negative_volume", count: negativeVolume });
  if (bigMoves) warnings.push({ code: "large_one_bar_move", count: bigMoves, limit: maxAbsReturn });
  if (staleRunLength) warnings.push({ code: "stale_price_run", count: staleRunLength, longestRun: staleRuns, limit: staleRun });
  return { bars: list.length, errors, warnings, ok: errors.length === 0 };
}
