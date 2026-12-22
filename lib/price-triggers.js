// Prijstriggers: zet elk REGIE-advies om in een papieren voorwaardelijke order
// ("koop alleen als de koers de koopzone raakt", "verkoop bij stop of doel") en
// laat zien hoe dicht de koers bij de trigger is. Alleen-lezen: dit plaatst
// nooit een order en wijzigt het papierregister niet.
export const TRIGGER_NEAR_PCT = 0.5;

const priceFmt = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 });
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const fmtPrice = (value) => isNum(value) ? priceFmt.format(value) : "—";
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;

function freshQuote(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  const mid = positive(quote.mid) ?? positive(quote.price) ?? (bid > 0 && ask >= bid ? (bid + ask) / 2 : null);
  if (mid === null) return null;
  return { bid: bid > 0 ? bid : mid, ask: ask >= bid && ask > 0 ? ask : mid, mid };
}

function publicQuote(quote) {
  return quote ? { bid: round(quote.bid, 8), mid: round(quote.mid, 8), ask: round(quote.ask, 8) } : null;
}

function levelFields(levels) {
  return {
    entry: positive(levels?.entry), entryLow: positive(levels?.entryLow) ?? positive(levels?.entry),
    stop: positive(levels?.stop), target: positive(levels?.target),
    expiresAt: isNum(levels?.expiresAt) ? levels.expiresAt : null
  };
}

function buyTrigger({ symbol, levels, quote, origin, advice, source, expiresAt }) {
  const { entry, entryLow, stop, target } = levelFields(levels);
  const base = { origin, symbol, side: "buy", advice: advice || null, entry, entryLow, stop, target,
    source: source || levels?.source || "REGIE", expiresAt: expiresAt ?? (isNum(levels?.expiresAt) ? levels.expiresAt : null) };
  if (entry === null) {
    return { ...base, triggerText: "Nog geen koopzone beschikbaar.", status: "geen-niveaus", distancePct: null, near: false, quote: publicQuote(quote) };
  }
  const zoneLow = entryLow ?? entry;
  const lead = origin === "paperbot" ? "Paperbot: koop alleen" : "Koop alleen";
  const triggerText = zoneLow < entry
    ? `${lead} als de koers de koopzone €${fmtPrice(zoneLow)}–€${fmtPrice(entry)} raakt.`
    : `${lead} als de koers €${fmtPrice(entry)} raakt.`;
  if (!quote) return { ...base, triggerText, status: "geen-koers", distancePct: null, near: false, quote: null };
  const price = quote.ask;
  let status, distancePct;
  if (price >= zoneLow && price <= entry) { status = "in-zone"; distancePct = 0; }
  else if (price > entry) { status = "wacht"; distancePct = round(((price - entry) / entry) * 100, 2); }
  else { status = "wacht"; distancePct = round(((zoneLow - price) / price) * 100, 2); }
  const near = status === "in-zone" || (distancePct !== null && distancePct <= TRIGGER_NEAR_PCT);
  return { ...base, triggerText, status, distancePct, near, quote: publicQuote(quote) };
}

function sellTrigger({ symbol, levels, quote, origin, advice, source, expiresAt }) {
  const { entry, entryLow, stop, target } = levelFields(levels);
  const base = { origin, symbol, side: "sell", advice: advice || null, entry, entryLow, stop, target,
    source: source || levels?.source || "REGIE", expiresAt: expiresAt ?? (isNum(levels?.expiresAt) ? levels.expiresAt : null) };
  if (stop === null && target === null) {
    return { ...base, triggerText: "Nog geen stop of doel beschikbaar.", status: "geen-niveaus", distancePct: null, near: false, quote: publicQuote(quote) };
  }
  const lead = origin === "paperbot" ? "Paperbot: verkoop" : "Verkoop";
  const triggerText = stop !== null && target !== null ? `${lead} bij stop €${fmtPrice(stop)} of doel €${fmtPrice(target)}.`
    : stop !== null ? `${lead} bij stop €${fmtPrice(stop)}.` : `${lead} bij doel €${fmtPrice(target)}.`;
  if (!quote) return { ...base, triggerText, status: "geen-koers", distancePct: null, near: false, quote: null };
  const price = quote.bid;
  let status = "wacht", distancePct = null;
  if (stop !== null && price <= stop) status = "verkoop-bij-stop";
  else if (target !== null && price >= target) status = "verkoop-bij-doel";
  if (status === "wacht") {
    const gaps = [];
    if (stop !== null && price > stop) gaps.push(((price - stop) / price) * 100);
    if (target !== null && price < target) gaps.push(((target - price) / target) * 100);
    distancePct = gaps.length ? round(Math.min(...gaps), 2) : null;
  } else distancePct = 0;
  const near = status !== "wacht" || (distancePct !== null && distancePct <= TRIGGER_NEAR_PCT);
  return { ...base, triggerText, status, distancePct, near, quote: publicQuote(quote) };
}

// Bouwt de papieren voorwaardelijke orders uit de REGIE-adviezen en, als die er
// zijn, uit de koopzone of open positie van de paperbot zelf.
export function buildPriceTriggers({ advice = null, markets = [], portfolio = null, now = Date.now() } = {}) {
  const quoteBySymbol = new Map();
  for (const row of Array.isArray(markets) ? markets : []) {
    if (row?.symbol) quoteBySymbol.set(String(row.symbol).toUpperCase(), row);
  }
  const items = [];
  const addLeg = (row) => {
    const symbol = String(row?.symbol || "").toUpperCase();
    if (!symbol) return;
    const quote = freshQuote(quoteBySymbol, symbol);
    const levels = row.levels || {};
    const args = { symbol, levels, quote, origin: "regie", advice: row.advice, source: levels.source || "REGIE", expiresAt: levels.expiresAt };
    items.push(row.side === "sell" ? sellTrigger(args) : buyTrigger(args));
  };
  for (const row of Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : []) addLeg(row);
  for (const row of Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : []) addLeg(row);
  const pending = portfolio?.pending, position = portfolio?.position;
  if (pending?.symbol) {
    const symbol = String(pending.symbol).toUpperCase();
    items.push(buyTrigger({ symbol, levels: pending, quote: freshQuote(quoteBySymbol, symbol),
      origin: "paperbot", advice: null, source: "paperbot-koopzone", expiresAt: pending.expiresAt }));
  }
  if (position?.symbol) {
    const symbol = String(position.symbol).toUpperCase();
    items.push(sellTrigger({ symbol, levels: position, quote: freshQuote(quoteBySymbol, symbol),
      origin: "paperbot", advice: null, source: "paperbot-positie", expiresAt: null }));
  }
  return { items, nearCount: items.filter((item) => item.near).length, now };
}
