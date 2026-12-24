// Live AI desk data: public Bitvavo EUR tickers, candles, order book and trades
// plus a read-only view of the paper ledger, signal inbox and bot journal.
// Nothing in this module can place an order or change the paper register.
import { ALLOWED_SYMBOLS, EXECUTION_COST_RATE, MAX_SPREAD_PCT, PROTECTED_SYMBOLS } from "./config.js";
import { initialLedger } from "./paper.js";
import { confirmTechnicalSetup, normalizeCandles } from "./technical.js";
import { governorFromEnv, ledgerGovernor } from "./risk-rules.js";
import { plannerSummary } from "./cadence.js";
import { liveSummary, tradingMode } from "./live.js";
import { verifyInbox } from "./signal-intake.js";
import { readDeskContext, readSource, storageBudgetStatus, storeAvailable, updateSchedulerRegieWatch, writeSource } from "./store.js";
import { AGENT_DATA_SOURCES, agentFlow, buildSpotlight, evaluateAgents, normalizeJournal, summarizeBtcWeek, updateJournal } from "./agents.js";
import { buildConsensus } from "./consensus.js";
import { normalizeTrackRecord, summarizeTrackRecord, updateTrackRecord } from "./track-record.js";
import { budgetSnapshot, marketHealth, runDeskSelfCheck } from "./desk-health.js";
import { normalizeNotifications, regieNotificationItems, updateNotifications } from "./notifications.js";
import { frameTrend, isReviewedTradeEvent, linkReviewOutcomes, summarizeReviewOutcomes } from "./bot-review.js";
import { summarizeShadowPortfolios } from "./shadow-portfolios.js";
import { summarizeEntryBlockers } from "./entry-blockers.js";
import { buildCollaboration } from "./bot-collaboration.js";
import { buildAdvice } from "./bot-advice.js";
import { normalizeScoreboard, summarizeScoreboard, updateScoreboard } from "./advice-scoreboard.js";
import { buildBotHealth } from "./bot-health.js";
import { buildPriceTriggers } from "./price-triggers.js";
import { normalizeRegiePortfolio, summarizeRegiePortfolio, updateRegiePortfolio } from "./regie-portfolio.js";
import { summarizeForensics } from "./trade-forensics.js";
import { normalizeDisagreements, summarizeDisagreements, updateDisagreements } from "./advice-disagreements.js";
import { summarizeLimitOrderTrial } from "./limit-order-trial.js";
import { summarizeMultiPositionTrial } from "./multi-position-trial.js";
import { summarizeScaleOutTrial } from "./scale-out-trial.js";
import { buildWeightedConsensus } from "./weighted-consensus.js";
import { normalizeContextScoreboard, summarizeContextScoreboard, updateContextScoreboard } from "./context-scoreboard.js";
import { summarizeRuleVersions } from "./rule-versions.js";
import { assessAdviceFreshness } from "./advice-freshness.js";
import { roundTripCostModel, breakEvenMovePct } from "./depth-cost-model.js";
import { buildExecutionReport } from "./live-execution-report.js";
import { limitEntrySummary } from "./live-limit-entry.js";
import { summarizeAlertPreferences } from "./alert-preferences.js";
import { deliverAlerts } from "./alert-delivery.js";
import { watchdogCheck } from "./independent-watchdog.js";
import { summarizeBlockerOutcomes } from "./blocker-outcomes.js";
import { summarizeOpsHealth } from "./ops-health.js";
import { crossCheckSymbol } from "./market-crosscheck.js";
import { buildDeskExtras } from "./desk-extras.js";
import { summarizeCoinTime } from "./coin-time-analysis.js";
import { summarizePaperValidation } from "./paper-validation.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const STRIP_SIZE = 6;
const CANDLE_LIMIT = 100;
const DISPLAY_LEVELS = 7;
const TRADE_LIMIT = 30;
const DEFAULT_STOP_PCT = 0.9;
const CONTEXT_TTL_MS = 10 * 60 * 1000;
const MARKET_CACHE_TTL_MS = 10000;
const SCOUT_PICK_LIMIT = 3;
const BTC_WEEK_CANDLE_LIMIT = 14;
const BENCHMARK_SYMBOLS = ["BTC", "ETH", "SOL", "ADA", "LINK", "DOGE"];
const EMPTY_INBOX = { version: 1, updatedAt: null, signals: [], seen: [] };
let contextCache = null;
const marketCache = new Map();

export function clearDeskCache() { contextCache = null; marketCache.clear(); }

async function getJson(url, fetcher = fetch, timeoutMs = 4500) {
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" }
  });
  if (!response?.ok) throw new Error(`bitvavo_http_${response?.status || 0}`);
  const body = await response.json();
  if (body && body.error) throw new Error(`bitvavo_error_${body.errorCode || "unknown"}`);
  return body;
}

const sum = (values) => values.reduce((total, value) => total + value, 0);
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function normalizeMarketRows(tickers, markets = [], now = Date.now()) {
  const statusByMarket = new Map((Array.isArray(markets) ? markets : []).map((m) => [m.market, m]));
  const rows = [];
  for (const item of Array.isArray(tickers) ? tickers : []) {
    const market = String(item?.market || "");
    if (!market.endsWith("-EUR")) continue;
    const symbol = String(item.base || market.slice(0, -4)).toUpperCase();
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) continue;
    const bid = Number(item.bid), ask = Number(item.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    const info = statusByMarket.get(market);
    if (info && info.status !== "trading") continue;
    const mid = (bid + ask) / 2;
    const last = Number(item.last), open = Number(item.open), high = Number(item.high), low = Number(item.low);
    const price = Number.isFinite(last) && last > 0 ? last : mid;
    const timestamp = Number(item.timestamp);
    rows.push({
      symbol, market, bid, ask, mid, price,
      open: Number.isFinite(open) && open > 0 ? open : null,
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      change24h: Number.isFinite(open) && open > 0 ? (price / open - 1) * 100 : null,
      rangePct: Number.isFinite(high) && high > 0 && Number.isFinite(low) && low > 0 ? ((high - low) / low) * 100 : null,
      spreadPct: ((ask - bid) / mid) * 100,
      volumeQuote: Number(item.volumeQuote) || 0,
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      stale: !Number.isFinite(timestamp) || now - timestamp > 5 * 60 * 1000,
      trading: info ? info.status === "trading" : true
    });
  }
  return rows;
}

export function emaSeries(values, period) {
  const source = Array.isArray(values) ? values.map(Number) : [];
  const result = [];
  let current = null;
  for (let i = 0; i < source.length; i++) {
    if (i < period - 1 || !Number.isFinite(source[i])) { result.push(null); continue; }
    if (i === period - 1) {
      const seed = source.slice(0, period);
      current = seed.every(Number.isFinite) ? sum(seed) / period : null;
    } else if (current !== null) {
      current = source[i] * (2 / (period + 1)) + current * (1 - 2 / (period + 1));
    }
    result.push(current);
  }
  return result;
}

export function summarizeOrderBook(raw, now = Date.now()) {
  const empty = { available: false, bids: [], asks: [], mid: null, spreadPct: null, bestBid: null, bestAsk: null,
    bidValue: 0, askValue: 0, depth2pct: 0, imbalancePct: 0, largestBid: null, largestAsk: null, levels: 0, updatedAt: now };
  if (!raw || !Array.isArray(raw.bids) || !Array.isArray(raw.asks)) return empty;
  const parse = (list) => list.map((row) => Array.isArray(row)
    ? { price: Number(row[0]), size: Number(row[1]) }
    : { price: Number(row?.price), size: Number(row?.size) })
    .filter((row) => Number.isFinite(row.price) && row.price > 0 && Number.isFinite(row.size) && row.size > 0)
    .map((row) => ({ ...row, value: row.price * row.size }));
  const rawBids = parse(raw.bids).sort((a, b) => b.price - a.price);
  const rawAsks = parse(raw.asks).sort((a, b) => a.price - b.price);
  if (!rawBids.length || !rawAsks.length) return empty;
  const bestBid = rawBids[0].price, bestAsk = rawAsks[0].price;
  if (!(bestAsk >= bestBid)) return empty;
  const mid = (bestBid + bestAsk) / 2;
  const bidValue = sum(rawBids.map((row) => row.value));
  const askValue = sum(rawAsks.map((row) => row.value));
  const depth2pct = sum(rawBids.filter((row) => row.price >= mid * 0.98).map((row) => row.value)) +
    sum(rawAsks.filter((row) => row.price <= mid * 1.02).map((row) => row.value));
  const wall = (list) => {
    const best = list.reduce((top, row) => (!top || row.value > top.value ? row : top), null);
    return best ? { price: best.price, size: best.size, value: best.value } : null;
  };
  const display = (list) => {
    let cumulative = 0;
    return list.slice(0, DISPLAY_LEVELS).map((row) => {
      cumulative += row.value;
      return { price: row.price, size: row.size, value: row.value, cumulative };
    });
  };
  return {
    available: true, bids: display(rawBids), asks: display(rawAsks).reverse(),
    mid, spreadPct: ((bestAsk - bestBid) / mid) * 100, bestBid, bestAsk,
    bidValue, askValue, depth2pct,
    imbalancePct: bidValue + askValue > 0 ? ((bidValue - askValue) / (bidValue + askValue)) * 100 : 0,
    largestBid: wall(rawBids), largestAsk: wall(rawAsks), levels: rawBids.length + rawAsks.length, updatedAt: now
  };
}

export function summarizeTrades(rows, now = Date.now()) {
  const list = (Array.isArray(rows) ? rows : []).map((row) => {
    const price = Number(row?.price), size = Number(row?.amount ?? row?.size), at = Number(row?.timestamp ?? row?.at);
    return { price, size, side: row?.side === "buy" ? "buy" : "sell", at, value: price * size };
  }).filter((trade) => Number.isFinite(trade.price) && trade.price > 0 && Number.isFinite(trade.size) && trade.size > 0 && Number.isFinite(trade.at))
    .sort((a, b) => a.at - b.at).slice(-TRADE_LIMIT);
  const buyValue = sum(list.filter((trade) => trade.side === "buy").map((trade) => trade.value));
  const sellValue = sum(list.filter((trade) => trade.side === "sell").map((trade) => trade.value));
  const largest = list.reduce((top, trade) => (!top || trade.value > top.value ? trade : top), null);
  return {
    available: list.length > 0, trades: [...list].reverse().slice(0, 12), count: list.length,
    buyValue, sellValue, netFlow: buyValue - sellValue,
    largest: largest ? { price: largest.price, size: largest.size, side: largest.side, value: largest.value, at: largest.at } : null,
    lastAt: list.length ? list[list.length - 1].at : null, updatedAt: now
  };
}

export function selectScoutPicks(markets, limit = SCOUT_PICK_LIMIT) {
  return (Array.isArray(markets) ? markets : [])
    .filter((m) => Number.isFinite(m.change24h) && m.change24h > 0.5 && m.change24h < 8 && m.spreadPct <= MAX_SPREAD_PCT && m.volumeQuote >= 250000 && !m.stale)
    .map((m) => ({ ...m, scoutScore: m.change24h * Math.log10(Math.max(10, m.volumeQuote)) }))
    .sort((a, b) => b.scoutScore - a.scoutScore).slice(0, limit);
}

export function buildPortfolio(ledger, quotes = new Map(), now = Date.now()) {
  const source = ledger && typeof ledger === "object" ? ledger : initialLedger();
  const position = source.position && typeof source.position === "object" ? source.position : null;
  const pending = source.pending && typeof source.pending === "object" ? source.pending : null;
  const initialCash = Number.isFinite(source.initialCash) ? source.initialCash : 0;
  const cash = Number.isFinite(source.cash) ? source.cash : initialCash;
  const realized = Number.isFinite(source.realized) ? source.realized : 0;
  const quote = position ? quotes.get(position.symbol) : null;
  const mark = quote && !quote.stale ? quote.bid : null;
  const positionValue = position ? (mark !== null ? position.units * mark * (1 - EXECUTION_COST_RATE) : position.allocation) : 0;
  const equity = cash + positionValue;
  const openPnl = position ? positionValue - position.allocation : 0;
  const netPnl = equity - initialCash;
  const events = Array.isArray(source.events) ? source.events : [];
  const reviewOutcomeByEvent = linkReviewOutcomes(events);
  const closedEvents = events.filter((event) => event?.type === "closed" && Number.isFinite(event.net));
  let balance = initialCash;
  const curve = [{ at: Number.isFinite(source.startedAt) ? source.startedAt : now, value: balance }];
  for (const event of closedEvents) {
    balance += event.net;
    if (Number.isFinite(event.at)) curve.push({ at: event.at, value: balance });
  }
  if (position && mark !== null) curve.push({ at: now, value: equity });
  if (curve.length === 1) curve.push({ at: now, value: balance });
  const entry = position && position.entry > 0 ? position.entry : null;
  const hardStopPct = position && Number.isFinite(position.stop) && entry ? (1 - position.stop / entry) * 100 : DEFAULT_STOP_PCT;
  return {
    initialCash, cash, equity, realized, netPnl, openPnl,
    roiPct: initialCash > 0 ? (netPnl / initialCash) * 100 : 0,
    stack: position && equity > 0 ? position.allocation / equity : 0,
    hardStopPct, wins: Number(source.wins) || 0, losses: Number(source.losses) || 0,
    closedTrades: closedEvents.length,
    paused: Boolean(source.paused), reviewedAt: Number.isFinite(source.reviewedAt) ? source.reviewedAt : null,
    position: position ? {
      symbol: position.symbol, entry: position.entry, stop: position.stop, target: position.target,
      units: position.units, allocation: position.allocation, openedAt: position.openedAt, publishedAt: position.publishedAt,
      mark, openPnl, openPnlPct: position.allocation > 0 ? (openPnl / position.allocation) * 100 : null
    } : null,
    pending: pending ? {
      symbol: pending.symbol, entryLow: Number.isFinite(pending.entryLow) ? pending.entryLow : pending.entry,
      entry: pending.entry, stop: pending.stop, target: pending.target, allocation: pending.allocation,
      expiresAt: pending.expiresAt, publishedAt: pending.publishedAt
    } : null,
    recentTrades: closedEvents.slice(-5).reverse().map((event) => ({ symbol: event.symbol, net: event.net, reason: event.reason, at: event.at, price: event.price, review: event.botReview || null })),
    tradeReviews: events.filter((event) => event && isReviewedTradeEvent(event.type))
      .slice(-12).reverse().map((event) => {
        const signal = event.signal && typeof event.signal === "object" ? event.signal : {};
        return { type: event.type, at: event.at, symbol: event.symbol || signal.symbol || event.botReview?.symbol || null,
          reason: event.reason || event.botReview?.eventType || null, net: Number.isFinite(event.net) ? event.net : null,
          price: Number.isFinite(event.price) ? event.price : Number.isFinite(signal.entry) ? signal.entry : null,
          review: event.botReview || null, outcome: reviewOutcomeByEvent.get(event) || null };
      }),
    reviewOutcomes: summarizeReviewOutcomes(events),
    curve: curve.slice(-120)
  };
}

function publicMarket(row, sparkline, selected) {
  return {
    symbol: row.symbol, market: row.market, price: row.price, bid: row.bid, ask: row.ask, mid: row.mid,
    change24h: row.change24h, spreadPct: row.spreadPct, volumeQuote: row.volumeQuote,
    open: row.open, high: row.high, low: row.low, rangePct: row.rangePct, timestamp: row.timestamp, stale: row.stale,
    selected, sparkline: sparkline || []
  };
}

async function fetchDeskMarketData({ symbol, now, fetcher = fetch }) {
  const [tickersResult, marketsResult] = await Promise.allSettled([
    getJson(`${BITVAVO}/ticker/24h`, fetcher), getJson(`${BITVAVO}/markets`, fetcher)
  ]);
  if (tickersResult.status !== "fulfilled" || !Array.isArray(tickersResult.value)) throw new Error("ticker_unavailable");
  const rows = normalizeMarketRows(tickersResult.value, marketsResult.status === "fulfilled" ? marketsResult.value : [], now);
  const quotes = new Map(rows.map((row) => [row.symbol, row]));
  const ranked = rows.filter((row) => ALLOWED_SYMBOLS.has(row.symbol) && !PROTECTED_SYMBOLS.has(row.symbol) && !row.stale)
    .sort((a, b) => b.volumeQuote - a.volumeQuote);
  if (!ranked.length) throw new Error("no_allowed_eur_markets");
  const requested = String(symbol || "").toUpperCase();
  const selected = ranked.find((row) => row.symbol === requested) || ranked.find((row) => row.symbol === "BTC") || ranked[0];
  const strip = ranked.slice(0, STRIP_SIZE);
  if (!strip.some((row) => row.symbol === selected.symbol)) strip[strip.length - 1] = selected;
  const symbols = [...new Set([...strip.map((row) => row.symbol), selected.symbol])];
  const frames = ["15m", "1h", "4h", "1d"];
  const pickMarkets = ranked.map((row) => publicMarket(row, [], row.symbol === selected.symbol));
  const picks = selectScoutPicks(pickMarkets, SCOUT_PICK_LIMIT);

  // One deduplicated request list: the selected market, the strip and the three
  // SCOUT candidates share any candle, book or trade call they have in common.
  const urlIndex = new Map();
  const urls = [];
  const requestUrl = (url) => { if (!urlIndex.has(url)) { urlIndex.set(url, urls.length); urls.push(url); } return url; };
  const fiveUrl = (s) => `${BITVAVO}/${s}-EUR/candles?interval=5m&limit=${CANDLE_LIMIT}`;
  const frameUrl = (s, frame) => `${BITVAVO}/${s}-EUR/candles?interval=${frame}&limit=${CANDLE_LIMIT}`;
  const bookUrl = (s) => `${BITVAVO}/${s}-EUR/book?depth=25`;
  const tradesUrl = (s) => `${BITVAVO}/${s}-EUR/trades?limit=${TRADE_LIMIT}`;
  const coreCandleUrls = [];
  for (const s of symbols) coreCandleUrls.push(requestUrl(fiveUrl(s)));
  for (const frame of frames) coreCandleUrls.push(requestUrl(frameUrl(selected.symbol, frame)));
  requestUrl(bookUrl(selected.symbol)); requestUrl(tradesUrl(selected.symbol));
  const pickUrls = picks.map((pick) => {
    const s = pick.symbol;
    const five = requestUrl(fiveUrl(s));
    const frameList = Object.fromEntries(frames.map((frame) => [frame, requestUrl(frameUrl(s, frame))]));
    return { symbol: s, five, frames: frameList, book: requestUrl(bookUrl(s)), trades: requestUrl(tradesUrl(s)) };
  });
  const selectedDailyUrl = frameUrl(selected.symbol, "1d");
  const btcDailyUrl = selected.symbol === "BTC" ? selectedDailyUrl : requestUrl(`${BITVAVO}/BTC-EUR/candles?interval=1d&limit=${BTC_WEEK_CANDLE_LIMIT}`);
  const btcFiveUrl = requestUrl(fiveUrl("BTC"));
  const benchmarkUrls = Object.fromEntries(BENCHMARK_SYMBOLS.map((s) => [s, requestUrl(`${BITVAVO}/${s}-EUR/candles?interval=1d&limit=14`)]));
  const crossCheckPromise = crossCheckSymbol({ symbol: selected.symbol, quote: quotes.get(selected.symbol), fetcher, now });
  const results = await Promise.allSettled(urls.map((url) => getJson(url, fetcher)));
  const externalCheck = await crossCheckPromise;
  const valueFor = (url) => { const index = urlIndex.get(url); return results[index]?.status === "fulfilled" ? results[index].value : null; };
  const okFor = (url) => { const index = urlIndex.get(url); return results[index]?.status === "fulfilled"; };
  const technical = confirmTechnicalSetup({
    now, fiveMinute: valueFor(fiveUrl(selected.symbol)) || [], fifteenMinute: valueFor(frameUrl(selected.symbol, "15m")) || [],
    oneHour: valueFor(frameUrl(selected.symbol, "1h")) || [], fourHour: valueFor(frameUrl(selected.symbol, "4h")) || [],
    oneDay: valueFor(selectedDailyUrl) || []
  });
  const candles = normalizeCandles(valueFor(fiveUrl(selected.symbol))).slice(-72);
  const closes = candles.map((candle) => candle.close);
  const markets = strip.map((row) => {
    const sparkline = normalizeCandles(valueFor(fiveUrl(row.symbol))).slice(-40).map((candle) => candle.close);
    return publicMarket(row, sparkline, row.symbol === selected.symbol);
  });
  const selectedMarket = markets.find((row) => row.symbol === selected.symbol);
  // Every allowed EUR market is screened by the bots; the strip carries a
  // sparkline and only the selected market needs full chart data.
  const universeMarkets = ranked.map((row) => publicMarket(row, [], row.symbol === selected.symbol));
  const orderBook = summarizeOrderBook(valueFor(bookUrl(selected.symbol)), now);
  const trades = summarizeTrades(valueFor(tradesUrl(selected.symbol)), now);
  const failedCandles = coreCandleUrls.filter((url) => !okFor(url)).length;

  // Deeper research for the top three SCOUT candidates: order book, recent
  // trades and 15m/1h/4h/1d candles (5m is included for RSI and volume).
  const researchItems = picks.map((pick, index) => {
    const urlsForPick = pickUrls[index];
    const pickTech = confirmTechnicalSetup({
      now, fiveMinute: valueFor(urlsForPick.five) || [], fifteenMinute: valueFor(urlsForPick.frames["15m"]) || [],
      oneHour: valueFor(urlsForPick.frames["1h"]) || [], fourHour: valueFor(urlsForPick.frames["4h"]) || [],
      oneDay: valueFor(urlsForPick.frames["1d"]) || []
    });
    const book = summarizeOrderBook(valueFor(urlsForPick.book), now);
    const pickFlow = summarizeTrades(valueFor(urlsForPick.trades), now);
    const checks = {
      orderboek: book.available, trades: pickFlow.available,
      "5m": pickTech.fiveMinute?.available === true, "15m": pickTech.fifteenMinute?.available === true,
      "1u": pickTech.oneHour?.available === true, "4u": pickTech.fourHour?.available === true, "1d": pickTech.oneDay?.available === true
    };
    const volumeRatios = [pickTech.fiveMinute, pickTech.fifteenMinute].filter((frame) => frame?.available)
      .map((frame) => Number(frame.volumeRatio) || 0);
    return {
      rank: index + 1, symbol: pick.symbol, market: pick, checks, complete: Object.values(checks).every(Boolean),
      orderBook: book.available ? { available: true, spreadPct: round(book.spreadPct, 4), depth2pct: round(book.depth2pct, 2),
        imbalancePct: round(book.imbalancePct, 2), bidValue: round(book.bidValue, 2), askValue: round(book.askValue, 2),
        largestBid: book.largestBid, largestAsk: book.largestAsk, levels: book.levels } : { available: false },
      flow: { available: pickFlow.available, count: pickFlow.count, netFlow: round(pickFlow.netFlow, 2),
        buyValue: round(pickFlow.buyValue, 2), sellValue: round(pickFlow.sellValue, 2), largest: pickFlow.largest },
      technical: { available: pickTech.available, aligned: pickTech.aligned, structure: pickTech.structure,
        volumeConfirmed: pickTech.volumeConfirmed, rsi5m: round(pickTech.fiveMinute?.rsi, 1),
        volumeRatio: volumeRatios.length ? round(Math.max(...volumeRatios), 2) : null,
        hour: frameTrend(pickTech.oneHour), fourHour: frameTrend(pickTech.fourHour), day: frameTrend(pickTech.oneDay) }
    };
  });
  const researchHealth = {
    candidates: researchItems.length, complete: researchItems.filter((item) => item.complete).length,
    failedFields: researchItems.reduce((total, item) => total + Object.values(item.checks).filter((ok) => !ok).length, 0),
    symbols: picks.map((pick) => pick.symbol)
  };
  const btcDaily = normalizeCandles(valueFor(btcDailyUrl)).filter((candle) => candle.timestamp + 24 * 3600000 <= now);
  const btcWeek = summarizeBtcWeek(btcDaily);
  const btcCandles = normalizeCandles(valueFor(btcFiveUrl)).slice(-72);
  const benchmarkCandles = Object.fromEntries(BENCHMARK_SYMBOLS.filter((s) => quotes.has(s))
    .map((s) => [s, normalizeCandles(valueFor(benchmarkUrls[s])).filter((candle) => candle.timestamp + 86400000 <= now)]));
  return {
    benchmarkCandles, btcCandles, externalCheck, tracked: { technical },
    selectedSymbol: selected.symbol, selectedMarket, markets, universeMarkets, candles, btcWeek,
    chart: { symbol: selected.symbol, interval: "5m", candles, ema20: emaSeries(closes, 20), ema50: emaSeries(closes, 50) },
    technical, orderBook, trades, scoutResearch: { items: researchItems, health: researchHealth },
    flow: { available: trades.available, count: trades.count, netFlow: trades.netFlow, buyValue: trades.buyValue, sellValue: trades.sellValue },
    quoteBySymbol: quotes, scanned: rows.length,
    health: marketHealth({ tickersOk: tickersResult.status === "fulfilled", marketsOk: marketsResult.status === "fulfilled",
      failedCandles, candleCount: candles.length, orderBookOk: orderBook.available, tradesOk: trades.available,
      orderBookLevels: orderBook.levels, tradeCount: trades.count, tickerAt: selectedMarket?.timestamp ?? null,
      fetchedAt: now, scanned: rows.length, cacheTtlMs: MARKET_CACHE_TTL_MS, cached: false })
  };
}

// A ten-second in-memory cache with shared in-flight requests saves duplicate
// Bitvavo calls from quick reloads, self-checks and parallel owner tabs.
async function loadMarketData(args) {
  const key = String(args.symbol || "").toUpperCase();
  const nowReal = Date.now();
  const hit = marketCache.get(key);
  if (hit && nowReal - hit.at < MARKET_CACHE_TTL_MS) {
    const value = await (hit.value || hit.promise);
    return { ...value, health: { ...value.health, cached: true } };
  }
  const promise = fetchDeskMarketData(args);
  marketCache.set(key, { at: nowReal, promise });
  try {
    const value = await promise;
    const stamp = Date.now();
    marketCache.set(key, { at: stamp, value });
    // An automatic choice (no symbol yet) is also reusable when the browser
    // saves the selected symbol in the URL and asks for it a moment later.
    if (value.selectedSymbol && value.selectedSymbol !== key) marketCache.set(value.selectedSymbol, { at: stamp, value });
    while (marketCache.size > 10) marketCache.delete(marketCache.keys().next().value);
    return value;
  } catch (error) {
    marketCache.delete(key);
    throw error;
  }
}

async function loadDeskContext({ fresh, now }) {
  const empty = () => ({ ledger: initialLedger(), inbox: EMPTY_INBOX, journal: normalizeJournal(null), savedJournalAt: null,
    trackRecord: normalizeTrackRecord(null), notifications: normalizeNotifications(null), advice: null,
    scoreboard: normalizeScoreboard(null), regiePortfolio: normalizeRegiePortfolio(null),
    disagreements: normalizeDisagreements(null), adviceContext: normalizeContextScoreboard(null),
    orderJournal: null, advicePassports: null, adviceStability: null, budget: null, ledgerReadOk: false });
  if (!storeAvailable()) return { ...empty(), warning: "persistent_store_missing" };
  if (!fresh && contextCache && now - contextCache.at < CONTEXT_TTL_MS) return contextCache.value;
  try {
    const raw = await readDeskContext();
    const storedJournal = normalizeJournal(raw.journal);
    const value = {
      ledger: raw.state || initialLedger(), inbox: raw.inbox && typeof raw.inbox === "object" ? raw.inbox : EMPTY_INBOX,
      journal: storedJournal, savedJournalAt: storedJournal.updatedAt, trackRecord: normalizeTrackRecord(raw.trackRecord),
      notifications: normalizeNotifications(raw.notifications), advice: raw.advice && typeof raw.advice === "object" ? raw.advice : null,
      scoreboard: normalizeScoreboard(raw.scoreboard), regiePortfolio: normalizeRegiePortfolio(raw.regiePortfolio),
      disagreements: normalizeDisagreements(raw.disagreements),
      adviceContext: normalizeContextScoreboard(raw.adviceContext),
      orderJournal: raw.orderJournal && typeof raw.orderJournal === "object" ? raw.orderJournal : null,
      advicePassports: raw.advicePassports && typeof raw.advicePassports === "object" ? raw.advicePassports : null,
      adviceStability: raw.adviceStability && typeof raw.adviceStability === "object" ? raw.adviceStability : null,
      budget: raw.budget || null, ledgerReadOk: true, warning: null
    };
    contextCache = { at: now, value };
    return value;
  } catch (error) {
    const warning = error?.budget ? "budget_exhausted" : "persistent_store_unavailable";
    if (contextCache?.value) return { ...contextCache.value, ledgerReadOk: false, warning };
    return { ...empty(), warning };
  }
}

export async function buildDesk({ symbol, fresh = false, now = Date.now(), strategyReport = null, fetcher = fetch, selfcheck = false } = {}) {
  const startedAt = Date.now();
  const live = await loadMarketData({ symbol, now, fetcher });
  const context = await loadDeskContext({ fresh, now });
  const { ledger, inbox } = context;
  const portfolio = buildPortfolio(ledger, live.quoteBySymbol, now);
  const forensics = summarizeForensics(ledger?.events);
  const governor = ledgerGovernor(ledger, governorFromEnv(), now);
  const planner = plannerSummary(ledger?.cadence || {}, now);
  const audit = verifyInbox(inbox);
  const signals = { configured: Boolean(process.env.SIGNAL_WEBHOOK_SECRET), readOk: context.ledgerReadOk, inbox, audit };
  const baseJournal = normalizeJournal(context.journal);
  const coinTime = summarizeCoinTime(ledger?.coinTime, { quotes: live.quoteBySymbol, now });
  const paperValidation = summarizePaperValidation(ledger?.paperValidation, { now });
  const agents = evaluateAgents({
    now, selected: live.selectedSymbol, selectedMarket: live.selectedMarket, markets: live.universeMarkets, coinTime, paperValidation,
    entryGuard: ledger?.entryGuard || null,
    technical: live.technical, orderBook: live.orderBook, flow: live.flow, portfolio, governor, planner,
    ledgerReadOk: context.ledgerReadOk, ledger: { paused: Boolean(ledger?.paused) }, mode: tradingMode(ledger),
    signals, strategyReport, journal: baseJournal, btcWeek: live.btcWeek,
    storage: { configured: storeAvailable(), warning: context.warning || null }
  });
  const { journal, changed } = updateJournal(baseJournal, agents, now);
  const storageOn = storeAvailable();
  let persisted = false;
  let journalWarning = null;
  if (changed && storageOn) {
    try { await writeSource("agent-journal", journal); persisted = true; }
    catch (error) { journalWarning = error?.budget ? "budget_exhausted" : "journal_write_failed"; }
  }
  // Keep the warm snapshot in sync even if a write was refused, so a poll does
  // not retry the same journal write. A cold start retries at most once.
  if (changed && contextCache?.value) contextCache.value.journal = journal;
  if (persisted && contextCache?.value) contextCache.value.savedJournalAt = journal.updatedAt;
  // Health per bot: fresh data, complete candles, no endless same verdict and
  // no silent bot. Observation only; it changes no bot judgement.
  const botHealth = buildBotHealth({ agents, journal, health: { market: live.health }, now });
  const botHealthById = new Map(botHealth.bots.map((bot) => [bot.id, bot]));
  for (const agent of agents) agent.health = botHealthById.get(agent.id) || null;

  // Without persistent storage every measurement would vanish on reload, so do
  // not show a track record that cannot be saved or resolved later.
  const track = storageOn
    ? updateTrackRecord(context.trackRecord, { agents, quotes: live.quoteBySymbol, now })
    : { trackRecord: normalizeTrackRecord(null), changed: false, newCalls: [], resolved: [] };
  let trackPersisted = false;
  let trackWarning = null;
  if (track.changed && storageOn) {
    try { await writeSource("agent-track-record", track.trackRecord); trackPersisted = true; }
    catch (error) { trackWarning = error?.budget ? "budget_exhausted" : "track_record_write_failed"; }
  }
  if (track.changed && contextCache?.value) contextCache.value.trackRecord = track.trackRecord;
  const trackSummary = summarizeTrackRecord(track.trackRecord);

  const journalAgent = agents.find((agent) => agent.id === "journal");
  if (journalAgent) {
    journalAgent.findings = journalAgent.findings.map((finding) =>
      finding.key === "journal" ? { ...finding, value: `${journal.entries.length} regels` } : finding);
    journalAgent.findings.push({ key: "track", label: "Staat van dienst",
      value: `${trackSummary.pending} open · ${track.newCalls.length ? `${track.newCalls.length} nieuw` : "geen nieuwe oproep"}` });
  }
  const spotlight = buildSpotlight(agents);
  const consensus = buildConsensus(agents, { selected: live.selectedSymbol });
  const weightedConsensus = buildWeightedConsensus({ consensus, trackRecord: trackSummary });
  // ORKEST bundles the team signals into charts; REGIE ranks buy and sell
  // advice from the same ten bot opinions. Both stay read-only.
  const collaboration = buildCollaboration({ agents, consensus, journal, trackRecord: trackSummary,
    review: portfolio.reviewOutcomes, now });
  const adviceResult = buildAdvice({ agents, consensus, markets: live.universeMarkets, selectedMarket: live.selectedMarket,
    selected: live.selectedSymbol, portfolio, scoutResearch: live.scoutResearch, collaboration, previous: context.advice, now });
  let advicePersisted = false;
  let adviceWarning = null;
  if (adviceResult.changed && storageOn) {
    try { await writeSource("agent-advice", adviceResult.log); advicePersisted = true; }
    catch (error) { adviceWarning = error?.budget ? "budget_exhausted" : "advice_write_failed"; }
  }
  if (adviceResult.changed && contextCache?.value) contextCache.value.advice = adviceResult.log;
  for (const row of adviceResult.advice.inputs || []) row.health = botHealthById.get(row.id) || null;
  // Paper conditional orders from REGIE advice and the paperbot itself, plus a
  // practice portfolio that trades only on REGIE advice (same costs and rules).
  const priceTriggers = buildPriceTriggers({ advice: adviceResult.advice, markets: live.universeMarkets, portfolio, now });
  let regieState = storageOn && context.ledgerReadOk
    ? updateRegiePortfolio(context.regiePortfolio, { advice: adviceResult.advice, quotes: live.quoteBySymbol, now })
    : { portfolio: normalizeRegiePortfolio(context.regiePortfolio), changed: false, opened: false, closed: false, events: [] };
  // De minuutcron kan de proefportefeuille intussen hebben bijgewerkt. Lees
  // alleen vers voordat de desk zelf iets zou wegschrijven, zodat een oude
  // dashboardcache geen achtergrondtrade overschrijft.
  if (storageOn && context.ledgerReadOk && regieState.changed) {
    try {
      const fresh = normalizeRegiePortfolio(await readSource("regie-portfolio"));
      regieState = updateRegiePortfolio(fresh, { advice: adviceResult.advice, quotes: live.quoteBySymbol, now });
    } catch { /* gebruik de lokale stand; de schrijfactie hieronder meldt een budgetfout */ }
  }
  let regiePersisted = false;
  let regieWarning = null;
  const regieItems = regieNotificationItems(regieState.events || []);
  if (regieState.changed && storageOn && context.ledgerReadOk) {
    const pending = [...(regieState.portfolio.pendingAlerts || [])];
    const keys = new Set(pending.map((event) => `${event.type}|${event.symbol}|${event.at}`));
    for (const event of regieState.events || []) {
      const key = `${event.type}|${event.symbol}|${event.at}`;
      if (keys.has(key)) continue;
      keys.add(key);
      pending.push(event);
    }
    regieState.portfolio.pendingAlerts = pending.slice(-20);
    try { await writeSource("regie-portfolio", regieState.portfolio); regiePersisted = true; }
    catch (error) { regieWarning = error?.budget ? "budget_exhausted" : "regie_portfolio_write_failed"; }
    if (regiePersisted && regieState.events?.length) {
      try { await updateSchedulerRegieWatch(regieState.portfolio.positions, now); }
      catch { /* de volgende volledige scan leest de actuele portefeuille opnieuw */ }
    }
  }
  if (regieState.changed && contextCache?.value) contextCache.value.regiePortfolio = regieState.portfolio;
  // Scorebord: capture REGIE advice rows and ORKEST team directions, then
  // resolve their 15m/1h/4h/24h price outcomes from fresh public quotes.
  const scoreboardResult = storageOn && context.ledgerReadOk
    ? updateScoreboard(context.scoreboard, { advice: adviceResult.advice, collaboration, quotes: live.quoteBySymbol, selected: live.selectedSymbol, now })
    : { scoreboard: normalizeScoreboard(context.scoreboard), changed: false, added: 0, resolved: 0 };
  let scoreboardPersisted = false;
  let scoreboardWarning = null;
  if (scoreboardResult.changed && storageOn && context.ledgerReadOk) {
    try { await writeSource("advice-scoreboard", scoreboardResult.scoreboard); scoreboardPersisted = true; }
    catch (error) { scoreboardWarning = error?.budget ? "budget_exhausted" : "scoreboard_write_failed"; }
  }
  if (scoreboardResult.changed && contextCache?.value) contextCache.value.scoreboard = scoreboardResult.scoreboard;
  // Meningsverschillen tussen REGIE en paperbot worden apart vastgelegd en na
  // vier uur gescoord. Alleen observatie; geen order en geen wijziging van het register.
  const disagreementResult = storageOn && context.ledgerReadOk
    ? updateDisagreements(context.disagreements, { advice: adviceResult.advice, quotes: live.quoteBySymbol, now })
    : { disagreements: normalizeDisagreements(context.disagreements), changed: false, added: 0, scored: 0 };
  let disagreementsPersisted = false;
  let disagreementsWarning = null;
  if (disagreementResult.changed && storageOn && context.ledgerReadOk) {
    try { await writeSource("advice-disagreements", disagreementResult.disagreements); disagreementsPersisted = true; }
    catch (error) { disagreementsWarning = error?.budget ? "budget_exhausted" : "disagreements_write_failed"; }
  }
  if (disagreementResult.changed && contextCache?.value) contextCache.value.disagreements = disagreementResult.disagreements;
  // Advieskwaliteit per context: marktregime uit CHIEF en de adviesscore.
  const chiefVerdict = agents.find((agent) => agent.id === "chief")?.verdict;
  const contextRegime = chiefVerdict === "RISK_ON" ? "risk-on" : chiefVerdict === "RISK_OFF" ? "risk-off" : "neutral";
  const contextResult = storageOn && context.ledgerReadOk
    ? updateContextScoreboard(context.adviceContext, { advice: adviceResult.advice, regime: contextRegime, quotes: live.quoteBySymbol, now })
    : { scoreboard: normalizeContextScoreboard(context.adviceContext), changed: false, added: 0, resolved: 0 };
  if (contextResult.changed && storageOn && context.ledgerReadOk) {
    try { await writeSource("advice-context", contextResult.scoreboard); } catch { /* budget of schrijffout: meting blijft lokaal */ }
  }
  if (contextResult.changed && contextCache?.value) contextCache.value.adviceContext = contextResult.scoreboard;
  // Notifications are only compared against a readable archive. A temporary
  // read failure never resets the baseline or overwrites earlier alerts.
  const trading = liveSummary(ledger, null, process.env, now);
  const notificationArgs = { agents, portfolio, ledger, now, planner, live: trading,
    advice: adviceResult.advice, triggers: priceTriggers, regieEvents: regieState.events || [], digest: true };
  let notificationResult = storageOn && context.ledgerReadOk
    ? updateNotifications(context.notifications, notificationArgs)
    : { notifications: normalizeNotifications(null), changed: false, added: [] };
  if (notificationResult.changed && storageOn && context.ledgerReadOk) {
    try {
      const freshNotifications = normalizeNotifications(await readSource("agent-notifications"));
      if (freshNotifications.initialized) notificationResult = updateNotifications(freshNotifications, notificationArgs);
    } catch { /* behoud de lokale meldingsstand */ }
  }
  let notificationsPersisted = false;
  let notificationWarning = null;
  if (notificationResult.changed && storageOn && context.ledgerReadOk) {
    try { await writeSource("agent-notifications", notificationResult.notifications); notificationsPersisted = true; }
    catch (error) { notificationWarning = error?.budget ? "budget_exhausted" : "notifications_write_failed"; }
  }
  if (notificationResult.changed && contextCache?.value) contextCache.value.notifications = notificationResult.notifications;
  let notificationDelivery = null;
  if (notificationResult.added.length) notificationDelivery = await deliverAlerts({ items: notificationResult.added, env: process.env, now });
  const regieNotified = regieItems.length > 0 && regieItems.every((item) => notificationResult.added.some((added) => added.id === item.id));
  if (regieNotified && regiePersisted && storageOn && context.ledgerReadOk
      && notificationDelivery && !notificationDelivery.failed?.length
      && (!notificationResult.changed || notificationsPersisted)) {
    const cleared = { ...regieState.portfolio, pendingAlerts: [] };
    try {
      await writeSource("regie-portfolio", cleared);
      regieState.portfolio = cleared;
      if (contextCache?.value) contextCache.value.regiePortfolio = cleared;
    } catch { /* de wachtrij blijft staan en wordt later opnieuw geprobeerd */ }
  }
  const notificationItems = notificationResult.notifications.items;
  const notifications = { items: notificationItems, updatedAt: notificationResult.notifications.updatedAt,
    latestId: notificationItems[0]?.id || null, persistent: Boolean(storageOn && context.ledgerReadOk) };
  const warnings = [...new Set([context.warning, journalWarning, trackWarning, notificationWarning, adviceWarning, scoreboardWarning, regieWarning, disagreementsWarning].filter(Boolean))];
  const warning = warnings[0] || null;
  const budget = budgetSnapshot(context.budget);
  const savedAt = !context.ledgerReadOk ? null : persisted ? journal.updatedAt : (context.savedJournalAt ?? null);
  const health = {
    market: live.health, research: live.scoutResearch.health,
    storage: { configured: storageOn, readOk: context.ledgerReadOk, warning: context.warning || null, sourcesBudget: budget },
    journal: { savedAt, updatedAt: journal.updatedAt, total: journal.entries.length, pending: changed.length,
      persisted, writeOk: storageOn ? (!changed || persisted) : false, warning: journalWarning },
    trackRecord: { updatedAt: track.trackRecord.updatedAt, pending: trackSummary.pending, changedCount: track.newCalls.length + track.resolved.length,
      persisted: trackPersisted, writeOk: storageOn ? (!track.changed || trackPersisted) : false, warning: trackWarning },
    notifications: { updatedAt: notificationResult.notifications.updatedAt, count: notificationItems.length,
      changedCount: notificationResult.added.length, persisted: notificationsPersisted,
      writeOk: storageOn && context.ledgerReadOk ? (!notificationResult.changed || notificationsPersisted) : false, warning: notificationWarning },
    advice: { updatedAt: adviceResult.log.updatedAt, changed: adviceResult.changed, persisted: advicePersisted,
      writeOk: storageOn ? (!adviceResult.changed || advicePersisted) : false, warning: adviceWarning },
    scoreboard: { updatedAt: scoreboardResult.scoreboard.updatedAt, pending: scoreboardResult.scoreboard.pending.length,
      changedCount: scoreboardResult.added + scoreboardResult.resolved, persisted: scoreboardPersisted,
      writeOk: storageOn && context.ledgerReadOk ? (!scoreboardResult.changed || scoreboardPersisted) : false, warning: scoreboardWarning },
    botHealth: { ok: botHealth.ok, warningCount: botHealth.warningCount },
    regiePortfolio: { updatedAt: regieState.portfolio.updatedAt, changed: regieState.changed, persisted: regiePersisted,
      writeOk: storageOn && context.ledgerReadOk ? (!regieState.changed || regiePersisted) : false, warning: regieWarning },
    disagreements: { updatedAt: disagreementResult.disagreements.updatedAt, pending: disagreementResult.disagreements.pending.length,
      changedCount: disagreementResult.added + disagreementResult.scored, persisted: disagreementsPersisted,
      writeOk: storageOn && context.ledgerReadOk ? (!disagreementResult.changed || disagreementsPersisted) : false,
      warning: disagreementsWarning },
    deadMan: trading.deadMan
  };
  const costAllocation = Number(portfolio?.pending?.allocation) > 0 ? Number(portfolio.pending.allocation) : 25;
  const depthModel = roundTripCostModel({ book: live.orderBook, amountQuote: costAllocation, maxSlippage: 100 });
  const depthCost = { ...depthModel, breakEvenMovePct: breakEvenMovePct({ book: live.orderBook, amountQuote: costAllocation }) };
  const executionReport = buildExecutionReport(ledger, now);
  const alertPreferences = summarizeAlertPreferences(ledger?.alertPreferences, now);
  const opsHealth = summarizeOpsHealth({ ledger, sourcesBudget: context.budget, cycleBudget: ledger?.storageBudget, now });
  let check = null;
  if (selfcheck) {
    check = await runDeskSelfCheck({
      health, journal, strategyReport, storageConfigured: storageOn, startedAt, now, finishedAt: Date.now(),
      writeJournal: (value) => writeSource("agent-journal", value),
      readBudget: storageOn ? () => storageBudgetStatus(now) : null
    });
  }
  const scoreboardSummary = summarizeScoreboard(scoreboardResult.scoreboard);
  const shadowSummary = summarizeShadowPortfolios(ledger?.shadowPortfolios, live.quoteBySymbol, now);
  const regieSummary = { ...summarizeRegiePortfolio(regieState.portfolio, { quotes: live.quoteBySymbol, paperPortfolio: portfolio, now }),
    persistent: Boolean(storageOn && context.ledgerReadOk) };
  const extras = buildDeskExtras({ ledger, context, portfolio, advice: adviceResult.advice, agents, collaboration,
    adviceStabilitySource: context.adviceStability,
    scoutResearch: live.scoutResearch, markets: live.universeMarkets, selected: live.selectedSymbol, selectedMarket: live.selectedMarket,
    quote: live.quoteBySymbol.get(live.selectedSymbol) || null, orderBook: live.orderBook, technical: live.technical,
    candles: live.candles, btcCandles: live.btcCandles, benchmarkCandles: live.benchmarkCandles,
    externalCheck: live.externalCheck, health: live.health, scoreboard: scoreboardSummary, shadowPortfolios: shadowSummary,
    regiePortfolio: regieSummary, regieRaw: regieState.portfolio, priceTriggers, forensics,
    blockerOutcomes: summarizeBlockerOutcomes(ledger?.blockerOutcomes), ruleVersions: summarizeRuleVersions(ledger?.ruleVersions, now),
    opsHealth, executionReport, depthCost, trading, contextRegime, planner, quotes: live.quoteBySymbol, env: process.env, now });
  if (extras.advicePassportUpdate) {
    if (storageOn && context.ledgerReadOk) await writeSource("advice-passports", extras.advicePassportUpdate.passports).catch(() => {});
    if (contextCache?.value) contextCache.value.advicePassports = extras.advicePassportUpdate.passports;
    delete extras.advicePassportUpdate;
  }
  if (extras.adviceStabilityUpdate) {
    if (storageOn && context.ledgerReadOk) await writeSource("advice-stability", extras.adviceStabilityUpdate).catch(() => {});
    if (contextCache?.value) contextCache.value.adviceStability = extras.adviceStabilityUpdate;
    delete extras.adviceStabilityUpdate;
  }
  return {
    ...extras,
    version: 1, generatedAt: new Date(now).toISOString(), now,
    mode: tradingMode(ledger), liveTrading: tradingMode(ledger) === "live", readOnly: true,
    source: "Bitvavo openbare marktdata", warning, warnings,
    ledgerReadOk: context.ledgerReadOk, selected: live.selectedSymbol, scanned: live.scanned,
    markets: live.markets, chart: live.chart, portfolio,
    risk: { governor, planner, hardStopPct: portfolio.hardStopPct },
    orderBook: live.orderBook, trades: live.trades, agents, spotlight, consensus,
    agentFlow: agentFlow(agents), agentSources: AGENT_DATA_SOURCES.map(({ id, label }) => ({ id, label })),
    collaboration, scoreboard: scoreboardSummary,
    weightedConsensus,
    forensics, disagreements: summarizeDisagreements(disagreementResult.disagreements, { now }),
    limitOrderTrial: summarizeLimitOrderTrial(ledger?.limitOrderTrial, { quotes: live.quoteBySymbol, now }),
    multiPositionTrial: summarizeMultiPositionTrial(ledger?.multiPositionTrial, { quotes: live.quoteBySymbol, now }),
    scaleOutTrial: summarizeScaleOutTrial(ledger?.scaleOutTrial, { quotes: live.quoteBySymbol, now }),
    opsHealth, priceTriggers, botHealth,
    regiePortfolio: regieSummary,
    live: { mode: trading.mode, caps: trading.caps, blocked: trading.blocked, lastStop: trading.lastStop,
      pauseUntil: trading.pauseUntil, budget: trading.budget, deadMan: trading.deadMan, riskPreview: trading.riskPreview },
    scoutResearch: live.scoutResearch, notifications,
    shadowPortfolios: shadowSummary,
    ruleVersions: summarizeRuleVersions(ledger?.ruleVersions, now),
    contextScoreboard: summarizeContextScoreboard(contextResult.scoreboard, { now }),
    adviceFreshness: assessAdviceFreshness(adviceResult.advice, { quotes: live.quoteBySymbol, now }),
    depthCost, executionReport, limitEntry: limitEntrySummary(ledger?.live, now),
    alertPreferences, watchdog: watchdogCheck(ledger, now),
    entryBlockers: summarizeEntryBlockers(ledger?.entryBlockerStats),
    blockerOutcomes: summarizeBlockerOutcomes(ledger?.blockerOutcomes),
    log: [...journal.entries].reverse().slice(0, 40),
    journal: { updatedAt: journal.updatedAt, total: journal.entries.length, persisted, changed: changed.length },
    trackRecord: trackSummary, health, ...(check ? { selfcheck: check } : {})
  };
}
