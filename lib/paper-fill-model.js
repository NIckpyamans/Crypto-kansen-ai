// Realistische simulatie van paper- en schaduwvullingen. Een marktorder loopt
// door de echte orderboekniveaus en kan deels vullen. Een rustende limietorder
// krijgt een wachtrijdeel en een conservatieve vulkans op basis van afstand tot
// de middenkoers en volatiliteit. Puur rekenwerk: geen order en geen opslag.
import { EXECUTION_COST_RATE, MAKER_COST_RATE } from "./config.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const sum = (values) => values.reduce((total, value) => total + value, 0);

function parseSide(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => Array.isArray(row)
    ? { price: Number(row[0]), size: Number(row[1]) }
    : { price: Number(row?.price), size: Number(row?.size) })
    .filter((row) => isNum(row.price) && row.price > 0 && isNum(row.size) && row.size > 0)
    .map((row) => ({ price: row.price, size: row.size, value: row.price * row.size }));
}

// Accepteert zowel het ruwe Bitvavo-boek als de samengevatte weergave met
// {price, size, value, cumulative}. Sorteert bied en laat altijd goed.
export function parseBookLevels(book) {
  const bids = parseSide(book?.bids).sort((a, b) => b.price - a.price);
  const asks = parseSide(book?.asks).sort((a, b) => a.price - b.price);
  return { bids, asks };
}

function referenceOf({ side, levels, referencePrice }) {
  const explicit = positive(referencePrice);
  if (explicit !== null) return explicit;
  const bestBid = levels.bids[0]?.price ?? null;
  const bestAsk = levels.asks[0]?.price ?? null;
  if (bestBid !== null && bestAsk !== null) return (bestBid + bestAsk) / 2;
  return side === "buy" ? bestAsk : bestBid;
}

function emptyMarketResult(side, reason, reference = null, extra = {}) {
  return { available: false, filled: false, partial: false, reason, side,
    requestedQuote: extra.requestedQuote ?? null, requestedAmount: extra.requestedAmount ?? null,
    filledQuote: 0, filledAmount: 0, averagePrice: null, referencePrice: round(reference, 8),
    slippagePct: null, feeEur: 0, totalCostEur: 0, levelsConsumed: 0,
    remainingQuote: extra.requestedQuote ?? null, remainingAmount: extra.requestedAmount ?? null, worstPrice: null };
}

// side "buy" gebruikt amountQuote als bruto eurobudget inclusief kosten en
// loopt door de laatniveaus. side "sell" gebruikt amount als muntbedrag en
// loopt door de biedniveaus. Slippage is positief wanneer de vulling slechter
// uitkomt dan de referentieprijs.
export function simulateMarketFill({ side = "buy", amountQuote = null, amount = null, book = null,
  feeRate = EXECUTION_COST_RATE, referencePrice = null } = {}) {
  const normalizedSide = side === "sell" ? "sell" : "buy";
  const levels = parseBookLevels(book);
  const reference = referenceOf({ side: normalizedSide, levels, referencePrice });
  const fee = isNum(Number(feeRate)) && Number(feeRate) >= 0 ? Number(feeRate) : EXECUTION_COST_RATE;
  if (normalizedSide === "buy") {
    const requested = positive(amountQuote);
    if (requested === null) return emptyMarketResult("buy", "amount_missing", reference);
    if (!levels.asks.length) return emptyMarketResult("buy", "book_unavailable", reference, { requestedQuote: requested });
    // Het eurobudget is inclusief kosten: het deel dat naar de munt gaat is
    // amountQuote / (1 + fee). Zo past de simulatie bij de papermotor.
    const quoteBudget = requested / (1 + fee);
    let remaining = quoteBudget, spent = 0, units = 0, levelsConsumed = 0, worstPrice = null;
    for (const level of levels.asks) {
      if (remaining <= 1e-12) break;
      const take = Math.min(level.value, remaining);
      if (!(take > 0)) continue;
      spent += take; units += take / level.price; remaining -= take;
      levelsConsumed += 1; worstPrice = level.price;
    }
    const filled = units > 0;
    const partial = remaining > Math.max(1e-6, quoteBudget * 1e-6);
    const feeEur = spent * fee;
    const averagePrice = units > 0 ? spent / units : null;
    const slippagePct = averagePrice !== null && reference > 0 ? ((averagePrice / reference) - 1) * 100 : null;
    return {
      available: true, filled, partial, reason: !filled ? "no_liquidity" : partial ? "insufficient_depth" : null, side: "buy",
      requestedQuote: round(requested, 6), requestedAmount: null,
      filledQuote: round(spent, 6), filledAmount: round(units, 8), averagePrice: round(averagePrice, 8),
      referencePrice: round(reference, 8), slippagePct: round(slippagePct, 4),
      feeEur: round(feeEur, 6), totalCostEur: round(spent + feeEur, 6),
      levelsConsumed, remainingQuote: round(requested - (spent + feeEur), 6), remainingAmount: null,
      worstPrice: round(worstPrice, 8)
    };
  }
  const requested = positive(amount);
  if (requested === null) return emptyMarketResult("sell", "amount_missing", reference);
  if (!levels.bids.length) return emptyMarketResult("sell", "book_unavailable", reference, { requestedAmount: requested });
  let remaining = requested, proceeds = 0, sold = 0, levelsConsumed = 0, worstPrice = null;
  for (const level of levels.bids) {
    if (remaining <= 1e-12) break;
    const take = Math.min(level.size, remaining);
    if (!(take > 0)) continue;
    sold += take; proceeds += take * level.price; remaining -= take;
    levelsConsumed += 1; worstPrice = level.price;
  }
  const filled = sold > 0;
  const partial = remaining > Math.max(1e-12, requested * 1e-8);
  const feeEur = proceeds * fee;
  const averagePrice = sold > 0 ? proceeds / sold : null;
  const slippagePct = averagePrice !== null && reference > 0 ? ((reference / averagePrice) - 1) * 100 : null;
  return {
    available: true, filled, partial, reason: !filled ? "no_liquidity" : partial ? "insufficient_depth" : null, side: "sell",
    requestedQuote: null, requestedAmount: round(requested, 8),
    filledQuote: round(proceeds, 6), filledAmount: round(sold, 8), averagePrice: round(averagePrice, 8),
    referencePrice: round(reference, 8), slippagePct: round(slippagePct, 4),
    feeEur: round(feeEur, 6), totalCostEur: round(proceeds - feeEur, 6),
    levelsConsumed, remainingQuote: null, remainingAmount: round(remaining, 8),
    worstPrice: round(worstPrice, 8)
  };
}

function walkImmediateLimit({ side, price, requested, levels, fee, reference }) {
  if (side === "buy") {
    const quoteBudget = requested / (1 + fee);
    let remaining = quoteBudget, spent = 0, units = 0, levelsConsumed = 0, worstPrice = null;
    for (const level of levels.asks) {
      if (remaining <= 1e-12 || level.price > price + 1e-12) break;
      const take = Math.min(level.value, remaining);
      spent += take; units += take / level.price; remaining -= take;
      levelsConsumed += 1; worstPrice = level.price;
    }
    const averagePrice = units > 0 ? spent / units : null;
    const feeEur = spent * fee;
    return {
      filledQuote: spent, filledAmount: units, averagePrice, feeEur, totalCostEur: spent + feeEur,
      levelsConsumed, worstPrice, remainingQuote: round(requested - (spent + feeEur), 6),
      remainingAmount: null, partial: remaining > Math.max(1e-6, quoteBudget * 1e-6),
      slippagePct: averagePrice !== null && reference > 0 ? ((averagePrice / reference) - 1) * 100 : null
    };
  }
  let remaining = requested, proceeds = 0, sold = 0, levelsConsumed = 0, worstPrice = null;
  for (const level of levels.bids) {
    if (remaining <= 1e-12 || level.price < price - 1e-12) break;
    const take = Math.min(level.size, remaining);
    sold += take; proceeds += take * level.price; remaining -= take;
    levelsConsumed += 1; worstPrice = level.price;
  }
  const averagePrice = sold > 0 ? proceeds / sold : null;
  const feeEur = proceeds * fee;
  return {
    filledQuote: proceeds, filledAmount: sold, averagePrice, feeEur, totalCostEur: proceeds - feeEur,
    levelsConsumed, worstPrice, remainingQuote: null, remainingAmount: round(remaining, 8),
    partial: remaining > Math.max(1e-12, requested * 1e-8),
    slippagePct: averagePrice !== null && reference > 0 ? ((reference / averagePrice) - 1) * 100 : null
  };
}

// Conservatief limietmodel. Bij een directe kruising vult de order tegen de
// best beschikbare niveaus tot de limietprijs. Rust de order in het boek, dan
// bepalen afstand tot de middenkoers, volatiliteit en wachtrij een vulkans en
// een verwacht deelvolume. Dit is een schatting, geen garantie.
export function simulateLimitFill({ side = "buy", price = null, amountQuote = null, amount = null, book = null,
  feeRate = MAKER_COST_RATE, queueAheadPct = 0.35, volatilityPct = null, ttlMinutes = 30, referencePrice = null } = {}) {
  const normalizedSide = side === "sell" ? "sell" : "buy";
  const limit = positive(price);
  const levels = parseBookLevels(book);
  const reference = referenceOf({ side: normalizedSide, levels, referencePrice });
  const fee = isNum(Number(feeRate)) && Number(feeRate) >= 0 ? Number(feeRate) : MAKER_COST_RATE;
  const queue = clamp(isNum(Number(queueAheadPct)) ? Number(queueAheadPct) : 0.35, 0, 1);
  const ttl = isNum(Number(ttlMinutes)) && Number(ttlMinutes) > 0 ? Math.min(Number(ttlMinutes), 240) : 30;
  const requested = normalizedSide === "buy" ? positive(amountQuote) : positive(amount);
  const base = { available: false, immediate: false, fillProbabilityPct: 0, expectedFillFraction: 0,
    expectedFillQuote: 0, expectedFillAmount: 0, expectedAveragePrice: null, feeEur: 0, totalCostEur: 0,
    queueAheadPct: queue, ttlMinutes: ttl, referencePrice: round(reference, 8), savingsVsMarket: null,
    liquidityAtPriceQuote: 0, partial: false };
  if (limit === null) return { ...base, reason: "price_missing" };
  if (requested === null) return { ...base, reason: "amount_missing" };
  if (!levels.bids.length || !levels.asks.length) return { ...base, reason: "book_unavailable" };
  const bestBid = levels.bids[0].price, bestAsk = levels.asks[0].price;
  const mid = (bestBid + bestAsk) / 2;
  const immediate = normalizedSide === "buy" ? limit >= bestAsk - 1e-12 : limit <= bestBid + 1e-12;
  const liquidityAtPriceQuote = normalizedSide === "buy"
    ? sum(levels.asks.filter((row) => row.price <= limit + 1e-12).map((row) => row.value))
    : sum(levels.bids.filter((row) => row.price >= limit - 1e-12).map((row) => row.value));
  if (immediate) {
    const fill = walkImmediateLimit({ side: normalizedSide, price: limit, requested, levels, fee, reference });
    const fullRequested = normalizedSide === "buy" ? requested / (1 + fee) : requested;
    const filledPart = normalizedSide === "buy" ? fill.filledQuote : fill.filledAmount;
    const fraction = fullRequested > 0 ? clamp(filledPart / fullRequested, 0, 1) : 0;
    return { ...base, available: true, immediate: true,
      fillProbabilityPct: 100, expectedFillFraction: round(fraction, 6),
      expectedFillQuote: round(fill.filledQuote, 6), expectedFillAmount: round(fill.filledAmount, 8),
      expectedAveragePrice: round(fill.averagePrice, 8), feeEur: round(fill.feeEur, 6),
      totalCostEur: round(fill.totalCostEur, 6), liquidityAtPriceQuote: round(liquidityAtPriceQuote, 4),
      levelsConsumed: fill.levelsConsumed, worstPrice: round(fill.worstPrice, 8),
      remainingQuote: fill.remainingQuote, remainingAmount: fill.remainingAmount,
      partial: fill.partial, reason: fill.partial ? "partial_at_price" : null,
      slippagePct: round(fill.slippagePct, 4) };
  }
  // Rustende order: afstand tot de middenkoers in procenten. Een buy onder de
  // markt en een sell boven de markt krijgen zo een lagere vulkans.
  const distancePct = normalizedSide === "buy"
    ? Math.max(0, ((mid - limit) / mid) * 100)
    : Math.max(0, ((limit - mid) / mid) * 100);
  const vol = Math.max(Math.abs(Number(volatilityPct) || 0), 0.05);
  const probability = clamp(100 - (distancePct / vol) * 50 - queue * 20, 5, 95);
  const expectedFraction = clamp((1 - queue) * (probability / 100), 0.05, 1);
  const visibleDepth = normalizedSide === "buy"
    ? sum(levels.asks.map((row) => row.value))
    : sum(levels.bids.map((row) => row.value));
  // Gebruik eerst de zichtbare liquiditeit op of door de limietprijs. Bij een
  // rustende order buiten de spread is die er nog niet; dan dient de totale
  // zichtbare tegenovergestelde diepte als conservatieve bovengrens.
  const capQuote = liquidityAtPriceQuote > 0 ? liquidityAtPriceQuote : visibleDepth;
  if (normalizedSide === "buy") {
    const expectedQuote = Math.min(requested / (1 + fee), capQuote, (requested / (1 + fee)) * expectedFraction);
    const expectedAmount = limit > 0 ? expectedQuote / limit : 0;
    const feeEur = expectedQuote * fee;
    return { ...base, available: true, immediate: false,
      fillProbabilityPct: round(probability, 1), expectedFillFraction: round(expectedFraction, 6),
      expectedFillQuote: round(expectedQuote, 6), expectedFillAmount: round(expectedAmount, 8),
      expectedAveragePrice: round(limit, 8), feeEur: round(feeEur, 6),
      totalCostEur: round(expectedQuote + feeEur, 6),
      liquidityAtPriceQuote: round(liquidityAtPriceQuote, 4),
      partial: expectedQuote < requested / (1 + fee) - 1e-9,
      reason: expectedQuote > 0 ? "resting_limit" : "no_expected_fill",
      slippagePct: reference > 0 ? round(((limit / reference) - 1) * 100, 4) : null };
  }
  const expectedAmount = Math.min(requested, capQuote / limit, requested * expectedFraction);
  const expectedQuote = expectedAmount * limit;
  const feeEur = expectedQuote * fee;
  return { ...base, available: true, immediate: false,
        fillProbabilityPct: round(probability, 1), expectedFillFraction: round(expectedFraction, 6),
      expectedFillQuote: round(expectedQuote, 6), expectedFillAmount: round(expectedAmount, 8),
      expectedAveragePrice: round(limit, 8), feeEur: round(feeEur, 6),
      totalCostEur: round(expectedQuote - feeEur, 6), levelsConsumed: 0, worstPrice: round(limit, 8),
      remainingQuote: null, remainingAmount: round(requested - expectedAmount, 8),
    liquidityAtPriceQuote: round(liquidityAtPriceQuote, 4),
    partial: expectedAmount < requested - 1e-9,
    reason: expectedAmount > 0 ? "resting_limit" : "no_expected_fill",
    slippagePct: reference > 0 ? round(((reference / limit) - 1) * 100, 4) : null };
}

// Vergelijkt een directe marktorder met een limietorder op dezelfde snapshot.
// De limietreferentie is standaard de bestaande bied- of laatprijs.
export function simulatePolicyComparison({ side = "buy", amountQuote = null, amount = null, book = null, quote = null,
  feeRateTaker = EXECUTION_COST_RATE, feeRateMaker = MAKER_COST_RATE, limitPrice = null, volatilityPct = null } = {}) {
  const normalizedSide = side === "sell" ? "sell" : "buy";
  const levels = parseBookLevels(book);
  const quoteBid = positive(quote?.bid), quoteAsk = positive(quote?.ask);
  const bestBid = quoteBid ?? levels.bids[0]?.price ?? null;
  const bestAsk = quoteAsk ?? levels.asks[0]?.price ?? null;
  const referencePrice = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : (quote?.mid ?? null);
  const fallbackLimit = normalizedSide === "buy" ? (bestBid ?? bestAsk) : (bestAsk ?? bestBid);
  const limit = positive(limitPrice) ?? fallbackLimit;
  const market = simulateMarketFill({ side: normalizedSide, amountQuote, amount, book, feeRate: feeRateTaker, referencePrice });
  const limitSim = simulateLimitFill({ side: normalizedSide, price: limit, amountQuote, amount, book, feeRate: feeRateMaker,
    volatilityPct, referencePrice });
  return { side: normalizedSide, amountQuote: positive(amountQuote), amount: positive(amount),
    limitPrice: limit, market, limit: limitSim };
}
