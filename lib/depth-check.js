// Diepte- en slippagecontrole vóór een echte order. Puur rekenwerk op een
// Bitvavo-orderboek; er wordt niets verstuurd of opgeslagen. Een marktorder
// loopt door meerdere niveaus en krijgt zo een gemiddelde prijs. De controle
// vergelijkt die prijs met de middenkoers en weigert een te grote afwijking.
export const DEFAULT_MAX_SLIPPAGE_PCT = 1;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function maxSlippagePct(env = process.env) {
  const raw = Number(env?.LIVE_MAX_SLIPPAGE_PCT);
  return Number.isFinite(raw) && raw > 0 && raw <= 100 ? raw : DEFAULT_MAX_SLIPPAGE_PCT;
}

function parseLevels(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => Array.isArray(row)
    ? { price: Number(row[0]), size: Number(row[1]) }
    : { price: Number(row?.price), size: Number(row?.size) })
    .filter((row) => isNum(row.price) && row.price > 0 && isNum(row.size) && row.size > 0);
}

export function orderBookLevels(book) {
  const bids = parseLevels(book?.bids).sort((a, b) => b.price - a.price);
  const asks = parseLevels(book?.asks).sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  return { bids, asks, bestBid, bestAsk, mid };
}

// side "buy" gebruikt amountQuote in euro; side "sell" gebruikt amount in
// munten. De teruggegeven slippage is positief wanneer de order slechter
// uitkomt dan de referentieprijs (middenkoers, of een opgegeven referentie).
export function depthCheck({ book = null, side = "buy", amountQuote = null, amount = null,
  maxSlippagePct: limit = DEFAULT_MAX_SLIPPAGE_PCT, referencePrice = null } = {}) {
  const normalizedSide = side === "sell" ? "sell" : side === "buy" ? "buy" : null;
  const max = isNum(Number(limit)) && Number(limit) > 0 ? Number(limit) : DEFAULT_MAX_SLIPPAGE_PCT;
  if (!normalizedSide) return { ok: false, available: false, side, reason: "invalid_side", maxSlippagePct: max };
  const levels = orderBookLevels(book);
  if (!levels.asks.length || !levels.bids.length) {
    return { ok: false, available: false, side: normalizedSide, reason: "book_unavailable",
      maxSlippagePct: max, bestBid: levels.bestBid, bestAsk: levels.bestAsk, mid: round(levels.mid, 8) };
  }
  const reference = Number(referencePrice) > 0 ? Number(referencePrice) : (levels.mid || (normalizedSide === "buy" ? levels.bestAsk : levels.bestBid));
  if (normalizedSide === "buy") {
    const requestedQuote = Number(amountQuote);
    if (!(isNum(requestedQuote) && requestedQuote > 0)) {
      return { ok: false, available: false, side: normalizedSide, reason: "amount_missing", maxSlippagePct: max, reference: round(reference, 8) };
    }
    let remaining = requestedQuote, spent = 0, units = 0, levelsUsed = 0;
    for (const level of levels.asks) {
      if (remaining <= 1e-9) break;
      const levelValue = level.price * level.size;
      const take = Math.min(levelValue, remaining);
      spent += take; units += take / level.price; remaining -= take; levelsUsed += 1;
    }
    const insufficient = remaining > Math.max(1e-6, requestedQuote * 1e-6);
    const averagePrice = units > 0 ? spent / units : null;
    const slippagePct = averagePrice !== null && reference > 0 ? ((averagePrice / reference) - 1) * 100 : null;
    const ok = !insufficient && isNum(slippagePct) && slippagePct <= max + 1e-9;
    return {
      ok, available: true, side: "buy", maxSlippagePct: max,
      requestedQuote: round(requestedQuote, 2), filledQuote: round(spent, 2), filledAmount: round(units, 8),
      insufficient, levelsUsed, bestBid: round(levels.bestBid, 8), bestAsk: round(levels.bestAsk, 8),
      mid: round(levels.mid, 8), reference: round(reference, 8), averagePrice: round(averagePrice, 8),
      slippagePct: round(slippagePct, 4),
      remainingQuote: round(remaining, 2),
      reason: insufficient ? "insufficient_depth" : !ok ? "slippage_too_high" : null
    };
  }
  const requestedAmount = Number(amount);
  if (!(isNum(requestedAmount) && requestedAmount > 0)) {
    return { ok: false, available: false, side: "sell", reason: "amount_missing", maxSlippagePct: max, reference: round(reference, 8) };
  }
  let remaining = requestedAmount, proceeds = 0, sold = 0, levelsUsed = 0;
  for (const level of levels.bids) {
    if (remaining <= 1e-12) break;
    const take = Math.min(level.size, remaining);
    sold += take; proceeds += take * level.price; remaining -= take; levelsUsed += 1;
  }
  const insufficient = remaining > Math.max(1e-12, requestedAmount * 1e-8);
  const averagePrice = sold > 0 ? proceeds / sold : null;
  const slippagePct = averagePrice !== null && reference > 0 ? ((reference / averagePrice) - 1) * 100 : null;
  const ok = !insufficient && isNum(slippagePct) && slippagePct <= max + 1e-9;
  return {
    ok, available: true, side: "sell", maxSlippagePct: max,
    requestedAmount: round(requestedAmount, 8), filledAmount: round(sold, 8), proceedsQuote: round(proceeds, 2),
    insufficient, levelsUsed, bestBid: round(levels.bestBid, 8), bestAsk: round(levels.bestAsk, 8),
    mid: round(levels.mid, 8), reference: round(reference, 8), averagePrice: round(averagePrice, 8),
    slippagePct: round(slippagePct, 4),
    remainingAmount: round(remaining, 8),
    reason: insufficient ? "insufficient_depth" : !ok ? "slippage_too_high" : null
  };
}

export function depthBlocker(result) {
  if (!result || result.ok || !result.available) return null;
  if (result.reason === "insufficient_depth") return "insufficient_depth";
  if (result.reason === "slippage_too_high") return "slippage_too_high";
  return result.reason || "depth_check_failed";
}
