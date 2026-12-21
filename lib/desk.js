// Live AI desk data: public Bitvavo EUR tickers, candles, order book and trades
// plus a read-only view of the paper ledger, signal inbox and bot journal.
// Nothing in this module can place an order or change the paper register.
import { ALLOWED_SYMBOLS, EXECUTION_COST_RATE, PROTECTED_SYMBOLS } from "./config.js";
import { initialLedger } from "./paper.js";
import { confirmTechnicalSetup, normalizeCandles } from "./technical.js";
import { governorFromEnv, ledgerGovernor } from "./risk-rules.js";
import { plannerSummary } from "./cadence.js";
import { tradingMode } from "./live.js";
import { verifyInbox } from "./signal-intake.js";
import { readDeskContext, storageBudgetStatus, storeAvailable, writeSource } from "./store.js";
import { buildSpotlight, evaluateAgents, normalizeJournal, updateJournal } from "./agents.js";
import { buildConsensus } from "./consensus.js";
import { normalizeTrackRecord, summarizeTrackRecord, updateTrackRecord } from "./track-record.js";
import { budgetSnapshot, marketHealth, runDeskSelfCheck } from "./desk-health.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const STRIP_SIZE = 6;
const CANDLE_LIMIT = 100;
const DISPLAY_LEVELS = 7;
const TRADE_LIMIT = 30;
const DEFAULT_STOP_PCT = 0.9;
const CONTEXT_TTL_MS = 10 * 60 * 1000;
const EMPTY_INBOX = { version: 1, updatedAt: null, signals: [], seen: [] };
let contextCache = null;

export function clearDeskCache() { contextCache = null; }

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
    recentTrades: closedEvents.slice(-5).reverse().map((event) => ({ symbol: event.symbol, net: event.net, reason: event.reason, at: event.at, price: event.price })),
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
  const tasks = [
    ...symbols.map((s) => getJson(`${BITVAVO}/${s}-EUR/candles?interval=5m&limit=${CANDLE_LIMIT}`, fetcher)),
    ...frames.map((frame) => getJson(`${BITVAVO}/${selected.symbol}-EUR/candles?interval=${frame}&limit=${CANDLE_LIMIT}`, fetcher)),
    getJson(`${BITVAVO}/${selected.symbol}-EUR/book?depth=25`, fetcher),
    getJson(`${BITVAVO}/${selected.symbol}-EUR/trades?limit=${TRADE_LIMIT}`, fetcher)
  ];
  const results = await Promise.allSettled(tasks);
  const value = (index) => results[index]?.status === "fulfilled" ? results[index].value : null;
  const candleRows = Object.fromEntries(symbols.map((s, index) => [s, value(index) || []]));
  const frameStart = symbols.length;
  const technical = confirmTechnicalSetup({
    now,
    fiveMinute: candleRows[selected.symbol] || [],
    fifteenMinute: value(frameStart) || [], oneHour: value(frameStart + 1) || [],
    fourHour: value(frameStart + 2) || [], oneDay: value(frameStart + 3) || []
  });
  const candles = normalizeCandles(candleRows[selected.symbol]).slice(-72);
  const closes = candles.map((candle) => candle.close);
  const markets = strip.map((row) => {
    const sparkline = normalizeCandles(candleRows[row.symbol]).slice(-40).map((candle) => candle.close);
    return publicMarket(row, sparkline, row.symbol === selected.symbol);
  });
  const selectedMarket = markets.find((row) => row.symbol === selected.symbol);
  // Every allowed EUR market is screened by the bots; only the strip carries a
  // sparkline and only the selected market needs candles, book and trades.
  const universeMarkets = ranked.map((row) => publicMarket(row, [], row.symbol === selected.symbol));
  const orderBook = summarizeOrderBook(value(frameStart + 4), now);
  const trades = summarizeTrades(value(frameStart + 5), now);
  const failedCandles = [...symbols.map((_, index) => results[index]), ...frames.map((_, index) => results[frameStart + index])]
    .filter((result) => result?.status !== "fulfilled").length;
  return {
    selectedSymbol: selected.symbol, selectedMarket, markets, universeMarkets, candles,
    chart: { symbol: selected.symbol, interval: "5m", candles, ema20: emaSeries(closes, 20), ema50: emaSeries(closes, 50) },
    technical, orderBook, trades,
    flow: { available: trades.available, count: trades.count, netFlow: trades.netFlow, buyValue: trades.buyValue, sellValue: trades.sellValue },
    quoteBySymbol: quotes, scanned: rows.length,
    health: marketHealth({ tickersOk: tickersResult.status === "fulfilled", marketsOk: marketsResult.status === "fulfilled",
      failedCandles, candleCount: candles.length, orderBookOk: orderBook.available, tradesOk: trades.available,
      orderBookLevels: orderBook.levels, tradeCount: trades.count, tickerAt: selectedMarket?.timestamp ?? null,
      fetchedAt: now, scanned: rows.length })
  };
}

async function loadDeskContext({ fresh, now }) {
  const empty = () => ({ ledger: initialLedger(), inbox: EMPTY_INBOX, journal: normalizeJournal(null), savedJournalAt: null,
    trackRecord: normalizeTrackRecord(null), budget: null, ledgerReadOk: false });
  if (!storeAvailable()) return { ...empty(), warning: "persistent_store_missing" };
  if (!fresh && contextCache && now - contextCache.at < CONTEXT_TTL_MS) return contextCache.value;
  try {
    const raw = await readDeskContext();
    const storedJournal = normalizeJournal(raw.journal);
    const value = {
      ledger: raw.state || initialLedger(), inbox: raw.inbox && typeof raw.inbox === "object" ? raw.inbox : EMPTY_INBOX,
      journal: storedJournal, savedJournalAt: storedJournal.updatedAt, trackRecord: normalizeTrackRecord(raw.trackRecord),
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
  const live = await fetchDeskMarketData({ symbol, now, fetcher });
  const context = await loadDeskContext({ fresh, now });
  const { ledger, inbox } = context;
  const portfolio = buildPortfolio(ledger, live.quoteBySymbol, now);
  const governor = ledgerGovernor(ledger, governorFromEnv(), now);
  const planner = plannerSummary(ledger?.cadence || {}, now);
  const audit = verifyInbox(inbox);
  const signals = { configured: Boolean(process.env.SIGNAL_WEBHOOK_SECRET), readOk: context.ledgerReadOk, inbox, audit };
  const baseJournal = normalizeJournal(context.journal);
  const agents = evaluateAgents({
    now, selected: live.selectedSymbol, selectedMarket: live.selectedMarket, markets: live.universeMarkets,
    technical: live.technical, orderBook: live.orderBook, flow: live.flow, portfolio, governor, planner,
    ledgerReadOk: context.ledgerReadOk, ledger: { paused: Boolean(ledger?.paused) }, mode: tradingMode(ledger),
    signals, strategyReport, journal: baseJournal,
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
  const warnings = [...new Set([context.warning, journalWarning, trackWarning].filter(Boolean))];
  const warning = warnings[0] || null;
  const budget = budgetSnapshot(context.budget);
  const savedAt = !context.ledgerReadOk ? null : persisted ? journal.updatedAt : (context.savedJournalAt ?? null);
  const health = {
    market: live.health,
    storage: { configured: storageOn, readOk: context.ledgerReadOk, warning: context.warning || null, sourcesBudget: budget },
    journal: { savedAt, updatedAt: journal.updatedAt, total: journal.entries.length, pending: changed.length,
      persisted, writeOk: storageOn ? (!changed || persisted) : false, warning: journalWarning },
    trackRecord: { updatedAt: track.trackRecord.updatedAt, pending: trackSummary.pending, changedCount: track.newCalls.length + track.resolved.length,
      persisted: trackPersisted, writeOk: storageOn ? (!track.changed || trackPersisted) : false, warning: trackWarning }
  };
  let check = null;
  if (selfcheck) {
    check = await runDeskSelfCheck({
      health, journal, strategyReport, storageConfigured: storageOn, startedAt, now, finishedAt: Date.now(),
      writeJournal: (value) => writeSource("agent-journal", value),
      readBudget: storageOn ? () => storageBudgetStatus(now) : null
    });
  }
  return {
    version: 1, generatedAt: new Date(now).toISOString(), now,
    mode: tradingMode(ledger), liveTrading: tradingMode(ledger) === "live", readOnly: true,
    source: "Bitvavo openbare marktdata", warning, warnings,
    ledgerReadOk: context.ledgerReadOk, selected: live.selectedSymbol, scanned: live.scanned,
    markets: live.markets, chart: live.chart, portfolio,
    risk: { governor, planner, hardStopPct: portfolio.hardStopPct },
    orderBook: live.orderBook, trades: live.trades, agents, spotlight, consensus,
    log: [...journal.entries].reverse().slice(0, 40),
    journal: { updatedAt: journal.updatedAt, total: journal.entries.length, persisted, changed: changed.length },
    trackRecord: trackSummary, health, ...(check ? { selfcheck: check } : {})
  };
}
