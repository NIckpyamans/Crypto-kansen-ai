// Live-repetitie van afgesloten papertrades. Pure simulatie: gebruikt het
// echte orderboek en de live kosten/limieten, maar plaatst nooit een order.
import { EXECUTION_COST_RATE, STRESS_COST_RATE } from "./config.js";
import { liveCaps } from "./live.js";
import { parseBookLevels, simulateMarketFill } from "./paper-fill-model.js";

const MAX_TRADES = 8;
const MAX_AVG_SLIPPAGE_PCT = 0.5;
const MAX_WORST_SLIPPAGE_PCT = 2;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const avg = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

const symbolOf = (value) => {
  if (typeof value === "string" && value.trim()) return value.trim().toUpperCase().replace(/EUR$/, "");
  if (value && typeof value === "object" && typeof value.symbol === "string") return value.symbol.trim().toUpperCase();
  return null;
};

function resolveBook(orderBook) {
  const raw = orderBook?.book && typeof orderBook.book === "object" ? orderBook.book : orderBook;
  if (!raw || typeof raw !== "object") return { book: null, available: false, symbol: symbolOf(orderBook) };
  const levels = parseBookLevels(raw);
  const available = levels.asks.length > 0 && levels.bids.length > 0;
  return { book: raw, available, symbol: symbolOf(orderBook) };
}

function closedTrades(ledger, symbol) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  return events
    .filter((event) => event && event.type === "closed")
    .filter((event) => !symbol || symbolOf(event.symbol) === symbol)
    .map((event) => {
      const units = positive(event.units);
      const entry = positive(event.entry);
      const exit = positive(event.price);
      const allocation = positive(event.allocation) ??
        (units !== null && entry !== null ? units * entry * (1 + EXECUTION_COST_RATE) : null);
      if (units === null || entry === null || exit === null || allocation === null) return null;
      return {
        symbol: String(event.symbol || "?").toUpperCase(),
        at: isNum(event.at) ? event.at : null,
        openedAt: isNum(event.openedAt) ? event.openedAt : null,
        entry, exit, units, allocation,
        paperNet: isNum(event.net) ? event.net : null,
        reason: event.reason || null
      };
    })
    .filter(Boolean)
    .slice(-MAX_TRADES);
}

// De orderboekvorm van nu (spread en diepte) wordt toegepast op de historische
// paper in- en uitstapprijs. Zo gebruiken we echte diepte zonder te doen alsof
// het orderboek van toen nog bestaat.
function shiftedBook(book, factor) {
  const levels = parseBookLevels(book);
  const shift = (rows) => rows.map((row) => ({ price: row.price * factor, size: row.size }));
  return { bids: shift(levels.bids), asks: shift(levels.asks) };
}

function bookMid(book) {
  const levels = parseBookLevels(book);
  const bid = levels.bids[0]?.price;
  const ask = levels.asks[0]?.price;
  return isNum(bid) && isNum(ask) && bid > 0 && ask > 0 ? (bid + ask) / 2 : null;
}

function rehearseTrade(trade, book) {
  const mid = bookMid(book);
  if (!isNum(mid)) return { available: false, reason: "book_mid_unavailable", buy: null, sell: null };
  const buyBook = shiftedBook(book, trade.entry / mid);
  const buy = simulateMarketFill({
    side: "buy",
    amountQuote: trade.allocation,
    book: buyBook,
    feeRate: EXECUTION_COST_RATE,
    referencePrice: trade.entry
  });
  if (!buy.available || !buy.filled || !(buy.filledAmount > 0)) {
    return { available: false, reason: buy.reason || "buy_unavailable", buy, sell: null };
  }
  const sellBook = shiftedBook(book, trade.exit / mid);
  const sell = simulateMarketFill({
    side: "sell",
    amount: buy.filledAmount,
    book: sellBook,
    feeRate: EXECUTION_COST_RATE,
    referencePrice: trade.exit
  });
  if (!sell.available || !sell.filled) {
    return { available: false, reason: sell.reason || "sell_unavailable", buy, sell };
  }
  const buyCost = buy.totalCostEur;
  const sellProceeds = sell.filledQuote - sell.feeEur;
  const liveNet = sellProceeds - buyCost;
  const stressCost = trade.allocation * STRESS_COST_RATE;
  const paperNet = trade.paperNet;
  const buySlippage = isNum(buy.slippagePct) ? buy.slippagePct : 0;
  const sellSlippage = isNum(sell.slippagePct) ? sell.slippagePct : 0;
  return {
    available: true,
    buy, sell,
    liveNet: round(liveNet, 6),
    stressNet: round(liveNet - stressCost, 6),
    paperNet: round(paperNet, 6),
    diffEur: isNum(paperNet) ? round(liveNet - paperNet, 6) : null,
    slippagePct: round(buySlippage + sellSlippage, 4),
    stressCostEur: round(stressCost, 6),
    partial: buy.partial || sell.partial
  };
}

export function buildLiveRehearsal({ ledger = null, portfolio = null, orderBook = null, quote = null,
  coinTime = null, env = null, now = Date.now() } = {}) {
  const sourceEnv = env && typeof env === "object" ? env : {};
  const liveAllowed = String(sourceEnv.LIVE_TRADING_ENABLED || "").trim() === "1";
  const caps = liveCaps(sourceEnv);
  const resolved = resolveBook(orderBook);
  const targetSymbol = resolved.symbol || symbolOf(quote) || symbolOf(portfolio?.position);
  const trades = closedTrades(ledger, targetSymbol);
  const minOrderQuote = positive(orderBook?.marketInfo?.minOrderInQuoteAsset) ??
    positive(orderBook?.minOrderInQuoteAsset) ?? positive(orderBook?.minOrderQuote) ?? null;

  const rows = trades.map((trade) => {
    const base = {
      symbol: trade.symbol,
      at: trade.at,
      allocation: round(trade.allocation, 6),
      paperNet: trade.paperNet === null ? null : round(trade.paperNet, 6),
      liveNet: null,
      diffEur: null,
      slippagePct: null,
      stressNet: null,
      status: "onbeschikbaar",
      detail: ""
    };
    if (!resolved.available) {
      return { ...base, detail: "Geen bruikbaar orderboek; live vulling is niet nagebootst." };
    }
    const result = rehearseTrade(trade, resolved.book);
    if (!result.available) {
      return { ...base, detail: `Orderboek onvoldoende voor de repetitie (${result.reason}).` };
    }
    return {
      ...base,
      liveNet: result.liveNet,
      diffEur: result.diffEur,
      slippagePct: result.slippagePct,
      stressNet: result.stressNet,
      stressCostEur: result.stressCostEur,
      status: result.partial ? "gedeeltelijk" : "nagebootst",
      detail: `Orderboekvorm toegepast op paper entry € ${round(trade.entry, 4)} en exit € ${round(trade.exit, 4)}, met ${round(EXECUTION_COST_RATE * 100, 2)}% per kant en ${round(STRESS_COST_RATE * 100, 1)}% stresskosten` +
        `${result.partial ? "; orderboek gaf geen volledige vulling" : ""}.`
    };
  });

  const done = rows.filter((row) => row.status !== "onbeschikbaar");
  const slippages = done.map((row) => row.slippagePct).filter(isNum);
  const sum = (key, list = done) => list.reduce((total, row) => total + (isNum(row[key]) ? row[key] : 0), 0);
  const paperNetEur = sum("paperNet");
  const rehearsalNetEur = sum("liveNet");
  const stressNetEur = sum("stressNet");
  const totals = {
    n: rows.length,
    rehearsed: done.length,
    unavailable: rows.length - done.length,
    paperNetEur: round(paperNetEur, 6),
    rehearsalNetEur: round(rehearsalNetEur, 6),
    diffEur: round(rehearsalNetEur - paperNetEur, 6),
    avgSlippagePct: round(avg(slippages), 4),
    worstSlippagePct: slippages.length ? round(Math.max(...slippages), 4) : null,
    stressNetEur: round(stressNetEur, 6)
  };
  const minAllocation = rows.length ? Math.min(...rows.map((row) => row.allocation)) : null;
  const limits = {
    liveAllowed,
    maxOrderEur: caps.maxOrderEur,
    riskPerTradePct: caps.riskPerTradePct,
    maxExposurePct: caps.maxExposurePct,
    maxConsecutiveLosses: caps.maxConsecutiveLosses,
    minOrderQuote: minOrderQuote === null ? null : round(minOrderQuote, 4),
    feeRatePct: round(EXECUTION_COST_RATE * 100, 4),
    stressRatePct: round(STRESS_COST_RATE * 100, 4),
    maxAvgSlippagePct: MAX_AVG_SLIPPAGE_PCT,
    maxWorstSlippagePct: MAX_WORST_SLIPPAGE_PCT,
    stressCostPct: round(STRESS_COST_RATE * 100, 2),
    checkedAt: now
  };

  const enoughData = rows.length > 0 && done.length > 0;
  const bookOk = done.length > 0 && done.every((row) => row.status !== "onbeschikbaar");
  const minOrderOk = minOrderQuote === null || minAllocation === null ? null : minAllocation >= minOrderQuote;
  const slippageOk = enoughData && isNum(totals.avgSlippagePct) && totals.avgSlippagePct <= MAX_AVG_SLIPPAGE_PCT &&
    isNum(totals.worstSlippagePct) && totals.worstSlippagePct <= MAX_WORST_SLIPPAGE_PCT;
  const stressOk = enoughData && stressNetEur > 0;
  const orderCapOk = caps.maxOrderEur === null || (minAllocation !== null && minAllocation <= caps.maxOrderEur)
    ? (caps.maxOrderEur === null || rows.every((row) => row.allocation <= caps.maxOrderEur)) : false;

  const checks = [
    { id: "master", label: "Hoofdschakelaar livehandel",
      ok: liveAllowed, detail: liveAllowed ? "LIVE_TRADING_ENABLED=1 is ingesteld; de repetitie plaatst zelf geen order."
        : "LIVE_TRADING_ENABLED staat niet op 1; echte handel blijft geblokkeerd." },
    { id: "data", label: "Papertrades om na te bootsen",
      ok: rows.length > 0, detail: rows.length ? `${rows.length} afgesloten papertrade(s) gevonden${targetSymbol ? ` voor ${targetSymbol}` : ""}.`
        : "Geen afgesloten papertrades gevonden om na te bootsen." },
    { id: "book", label: "Orderboekdiepte",
      ok: bookOk, detail: done.length ? `${done.length} van ${rows.length} trade(s) konden tegen het orderboek worden gevuld.`
        : "Geen bruikbaar orderboek; er is niets verzonnen." },
    { id: "min_order", label: "Minimum ordergrootte",
      ok: minOrderOk === null ? true : minOrderOk,
      detail: minOrderOk === null ? "Minimum ordergrootte onbekend; niet gecontroleerd."
        : minOrderOk ? `Kleinste inzet € ${round(minAllocation, 2)} voldoet aan het minimum van € ${round(minOrderQuote, 2)}.`
          : `Kleinste inzet € ${round(minAllocation, 2)} ligt onder het minimum van € ${round(minOrderQuote, 2)}.` },
    { id: "order_cap", label: "Eigen orderplafond",
      ok: orderCapOk, detail: caps.maxOrderEur === null ? "Geen vast LIVE_MAX_ORDER_EUR ingesteld; de inzet volgt het risicobedrag."
        : orderCapOk ? `Alle inzetten blijven binnen € ${round(caps.maxOrderEur, 2)}.`
          : `Een inzet is groter dan LIVE_MAX_ORDER_EUR € ${round(caps.maxOrderEur, 2)}.` },
    { id: "slippage", label: "Slippage in de repetitie",
      ok: slippageOk, detail: enoughData ? `Gemiddeld ${round(totals.avgSlippagePct, 2)}%, slechtst ${round(totals.worstSlippagePct, 2)}% (grens ${MAX_AVG_SLIPPAGE_PCT}% gemiddeld en ${MAX_WORST_SLIPPAGE_PCT}% slechtst).`
        : "Geen nagebootste trades om slippage te meten." },
    { id: "stress", label: "Resultaat bij extra stresskosten",
      ok: stressOk, detail: enoughData ? `Netto na ${round(STRESS_COST_RATE * 100, 1)}% extra kosten: € ${round(stressNetEur, 4)}.`
        : "Geen nagebootste trades om stresskosten te berekenen." }
  ];

  let verdict;
  let ready = false;
  if (!rows.length) verdict = "onvoldoende_data";
  else if (!done.length) verdict = "onvoldoende_data";
  else if (!liveAllowed) verdict = "geblokkeerd";
  else if (minOrderOk === false || lastFalse(orderCapOk)) verdict = "geblokkeerd";
  else if (stressOk && slippageOk && bookOk) { verdict = "geslaagd"; ready = true; }
  else verdict = "aandacht";

  const summary = verdict === "onvoldoende_data" ? "Nog te weinig bruikbare papertrades of orderboekdata voor een live-repetitie."
    : verdict === "geblokkeerd" ? (liveAllowed ? "De repetitie loopt tegen een live beperking aan; handel blijft geblokkeerd."
      : "Livehandel staat uit; de repetitie is wel doorgerekend maar niet vrijgegeven.")
      : verdict === "geslaagd" ? `Live-repetitie geslaagd: ${done.length} trade(s) blijven ook na kosten en stress positief.`
        : "Live-repetitie vraagt aandacht: slippage of het stressresultaat valt buiten de grens.";
  return {
    ready,
    verdict,
    summary,
    checks,
    trades: rows,
    totals,
    limits,
    liveAllowed,
    orderPlaced: false,
    readOnly: true,
    coinTimeUsed: Boolean(coinTime),
    note: "Live-repetitie simuleert de laatste papertrades tegen het huidige orderboek met live kosten en 0,5% extra stresskosten. Dit is geen order, geen garantie en verandert geen handelsregel."
  };
}

function lastFalse(value) {
  return value === false;
}
