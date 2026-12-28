// Achtergronduitvoering van de fictieve REGIE-proefportefeuille. De minuutcron
// draait dit elke 15 minuten, ook zonder open dashboard. Alleen papieren
// orders: dit gebruikt dezelfde koop- en verkoopadviezen als de desk en dezelfde
// REGIE-regels (maximaal 3 posities, stop, doel, 72 uur, 0,25% kosten).
import { normalizeRegiePortfolio, regieBookSymbols, updateRegiePortfolio } from "./regie-portfolio.js";
import { mergeRegieNotificationArchive, normalizeNotifications, regieNotificationItems } from "./notifications.js";
import { readSource, readSources, writeSource } from "./store.js";
import { deliverAlerts } from "./alert-delivery.js";
import { buildAdvice, normalizeAdviceLog, normalizeAdviceSnapshot } from "./bot-advice.js";
import { buildConsensus } from "./consensus.js";
import { evaluateAgents } from "./agents.js";
import { buildPortfolio } from "./desk.js";
import { governorFromEnv, ledgerGovernor } from "./risk-rules.js";
import { plannerSummary } from "./cadence.js";
import { tradingMode } from "./live.js";
import { verifyInbox } from "./signal-intake.js";
import { summarizeCoinTime } from "./coin-time-analysis.js";
import { summarizeCoinDossiers } from "./coin-dossiers.js";
import { setupStudySummary } from "./setup-study.js";
import { summarizePaperValidation } from "./paper-validation.js";
import { assessDataTrust, applyDataTrustToAdvice } from "./data-trust.js";
import { buildWeightedConsensus } from "./weighted-consensus.js";
import { normalizeTrackRecord, summarizeTrackRecord } from "./track-record.js";

export const REGIE_BACKGROUND_INTERVAL_MS = 15 * 60 * 1000;
// Een recente dashboardsnapshot is exact hetzelfde advies als de desk. Zonder
// recente snapshot rekent de achtergrond het opnieuw met dezelfde bot- en
// adviesregels, zodat er ook zonder geopend dashboard gehandeld kan worden.
export const REGIE_DESK_ADVICE_MAX_AGE_MS = 30 * 60 * 1000;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const EMPTY_INBOX = { version: 1, updatedAt: null, signals: [], seen: [] };
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const upper = (value) => String(value || "").toUpperCase();

function quoteMapFor(quotes) {
  if (quotes instanceof Map) return quotes;
  const map = new Map();
  if (quotes && typeof quotes === "object") {
    for (const [symbol, quote] of Object.entries(quotes)) {
      const clean = upper(symbol);
      if (SYMBOL.test(clean) && quote && typeof quote === "object") map.set(clean, quote);
    }
  }
  return map;
}

function cleanMarketRow(source) {
  if (!source || typeof source !== "object") return null;
  const symbol = upper(source.symbol);
  if (!SYMBOL.test(symbol)) return null;
  const quote = source.quote && typeof source.quote === "object" ? source.quote : {};
  const bid = Number(source.bid ?? quote.bid), ask = Number(source.ask ?? quote.ask);
  const midRaw = Number(source.mid ?? (bid > 0 && ask >= bid ? (bid + ask) / 2 : NaN));
  const mid = isNum(midRaw) && midRaw > 0 ? midRaw : null;
  const priceRaw = Number(source.price ?? source.eurPrice ?? quote.price);
  const price = isNum(priceRaw) && priceRaw > 0 ? priceRaw : mid;
  const changeRaw = Number(source.change24h);
  const spreadRaw = Number(source.spreadPct);
  const volumeRaw = Number(source.volumeQuote ?? quote.volumeQuote);
  const high = Number(source.high), low = Number(source.low);
  const rangeRaw = Number(source.rangePct);
  const rangePct = isNum(rangeRaw) ? rangeRaw
    : isNum(high) && high > 0 && isNum(low) && low > 0 ? ((high - low) / low) * 100 : null;
  return {
    symbol, market: source.market || `${symbol}-EUR`,
    price, bid: isNum(bid) && bid > 0 ? bid : null, ask: isNum(ask) && ask > 0 ? ask : null, mid,
    change24h: isNum(changeRaw) ? changeRaw : null,
    spreadPct: isNum(spreadRaw) ? spreadRaw
      : mid && isNum(bid) && isNum(ask) && bid > 0 && ask >= bid ? ((ask - bid) / mid) * 100 : null,
    volumeQuote: isNum(volumeRaw) ? volumeRaw : null,
    rangePct, stale: source.stale === true
  };
}

function universeMarketsFor(market) {
  const map = new Map();
  const add = (row) => {
    const clean = cleanMarketRow(row);
    if (clean && !map.has(clean.symbol)) map.set(clean.symbol, clean);
  };
  const source = Array.isArray(market?.universeMarkets) ? market.universeMarkets
    : Array.isArray(market?.markets) ? market.markets : [];
  for (const row of source) add(row);
  for (const candidate of Array.isArray(market?.candidates) ? market.candidates : []) {
    if (!candidate || typeof candidate !== "object") continue;
    add({ ...candidate, ...(candidate.quote && typeof candidate.quote === "object" ? candidate.quote : {}),
      symbol: candidate.symbol });
  }
  const quotes = market?.quotes;
  const entries = quotes instanceof Map ? [...quotes.entries()] : Object.entries(quotes && typeof quotes === "object" ? quotes : {});
  for (const [symbol, quote] of entries) {
    add({ ...(quote && typeof quote === "object" ? quote : {}), symbol });
  }
  return [...map.values()];
}

function pickSelected({ market, ledger, markets, deskAdvice }) {
  const tracked = market?.tracked && typeof market.tracked === "object" ? market.tracked : {};
  const trackedPresent = Object.keys(tracked).length > 0;
  const hasTechnical = (symbol) => Boolean(tracked?.[symbol]?.technical ||
    (Array.isArray(market?.candidates) && market.candidates.some((candidate) =>
      upper(candidate?.symbol) === symbol && candidate?.technical)));
  const candidates = [
    deskAdvice?.selected, ledger?.position?.symbol, ledger?.pending?.symbol,
    ...(Array.isArray(market?.candidates) ? market.candidates.map((row) => row?.symbol) : []),
    ...markets.map((row) => row.symbol), "BTC"
  ].map(upper).filter((symbol) => SYMBOL.test(symbol));
  return candidates.find((symbol) => !trackedPresent || hasTechnical(symbol)) || candidates[0] || "BTC";
}

function applyEntryGate(advice, entryAllowed) {
  if (entryAllowed) return advice;
  const buyAdvices = (Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [])
    .map((row) => row?.advice === "KOOP" ? { ...row, advice: "WACHT" } : row);
  return { ...advice, buyAdvices, verdict: advice?.verdict === "KOOP" ? "WACHT" : advice?.verdict };
}

function dataTrustFor({ market = {}, symbol = null, now = Date.now(), quote = null } = {}) {
  const clean = upper(symbol);
  if (!SYMBOL.test(clean)) return null;
  const quotes = quoteMapFor(market?.quotes);
  const tracked = market?.tracked?.[clean] || null;
  return assessDataTrust({ now, symbol: clean, quote: quote || quotes.get(clean) || null,
    orderBook: market?.orderBook?.available ? market.orderBook : null,
    health: market?.health || null,
    externalCheck: tracked?.externalCheck || market?.health?.externalChecks?.[clean] || market?.externalCheck || null,
    tracked });
}

function buildDeskLikeAdvice({ market, ledger, now, env, signalsInbox, previous, deskAdvice, trackRecord = null, regiePositions = 0 }) {
  const quotes = quoteMapFor(market?.quotes);
  const markets = universeMarketsFor(market);
  const selected = pickSelected({ market, ledger, markets, deskAdvice });
  const tracked = market?.tracked && typeof market.tracked === "object" ? market.tracked : {};
  const candidate = (Array.isArray(market?.candidates) ? market.candidates : [])
    .find((row) => upper(row?.symbol) === selected) || null;
  let selectedMarket = markets.find((row) => row.symbol === selected) || null;
  if (!selectedMarket) {
    selectedMarket = cleanMarketRow({ ...(candidate || {}), ...(candidate?.quote || {}), symbol: selected })
      || cleanMarketRow({ ...(quotes.get(selected) || {}), symbol: selected });
    if (selectedMarket) markets.unshift(selectedMarket);
  }
  const technical = tracked[selected]?.technical || candidate?.technical || market?.technical || {};
  const portfolio = buildPortfolio(ledger || null, quotes, now);
  const inbox = signalsInbox && typeof signalsInbox === "object" ? signalsInbox : EMPTY_INBOX;
  const patternStudy = setupStudySummary(ledger?.research?.setupStudy);
  const coinDossiers = summarizeCoinDossiers(ledger?.coinDossiers, { now, patternStudy });
  const agents = evaluateAgents({
    now, selected, selectedMarket, markets,
    coinTime: summarizeCoinTime(ledger?.coinTime, { quotes, now }),
    coinDossiers, patternStudy,
    paperValidation: summarizePaperValidation(ledger?.paperValidation, { now }),
    entryGuard: ledger?.entryGuard || null, technical,
    orderBook: market?.orderBook?.available ? market.orderBook : { available: false },
    flow: market?.flow?.available ? market.flow : { available: false, count: 0, netFlow: 0 },
    portfolio, governor: ledgerGovernor(ledger || {}, governorFromEnv(env), now),
    planner: plannerSummary(ledger?.cadence || {}, now),
    ledgerReadOk: true, ledger: { paused: Boolean(ledger?.paused) }, mode: tradingMode(ledger),
    signals: { configured: Boolean(env?.SIGNAL_WEBHOOK_SECRET), readOk: true, inbox, audit: verifyInbox(inbox) },
    strategyReport: null, journal: null, btcWeek: null, storage: { configured: true, warning: null }
  });
  const consensus = buildConsensus(agents, { selected });
  const weightedConsensus = buildWeightedConsensus({ consensus, trackRecord });
  const trust = dataTrustFor({ market, symbol: selected, now, quote: quotes.get(selected) || selectedMarket });
  const result = buildAdvice({ agents, consensus, markets, selectedMarket, selected, portfolio,
    scoutResearch: null, collaboration: null, previous, now, weightedConsensus, dataTrust: trust, regiePositions });
  return { ...result.advice, selected };
}

// Gebruikt een recente dashboardsnapshot als die er is. Anders rekent hij het
// advies met dezelfde tien bots, consensus en bouwer als de desk uit.
export function buildRegieBackgroundAdvice({ market = {}, ledger = null, now = Date.now(),
  env = process.env, signalsInbox = null, previous = null, deskAdvice = null,
  entryAllowed = true, trackRecord = null, regiePositions = 0 } = {}) {
  const snapshot = normalizeAdviceSnapshot(deskAdvice);
  const age = snapshot ? now - snapshot.at : Infinity;
  const fresh = snapshot && age >= -60000 && age <= REGIE_DESK_ADVICE_MAX_AGE_MS;
  if (fresh) {
    const markets = universeMarketsFor(market);
    const selected = pickSelected({ market, ledger, markets, deskAdvice: snapshot });
    const trustSymbol = snapshot.symbol || selected;
    const trust = dataTrustFor({ market, symbol: trustSymbol, now });
    const trusted = trust ? applyDataTrustToAdvice(snapshot, trust, { symbol: trustSymbol }) : { advice: snapshot };
    return { advice: applyEntryGate(trusted.advice, entryAllowed), source: "desk" };
  }
  const advice = buildDeskLikeAdvice({ market, ledger, now, env, signalsInbox, previous, deskAdvice: null,
    trackRecord, regiePositions });
  return { advice: applyEntryGate(advice, entryAllowed), source: "berekend" };
}

async function readKeys(keys, { read, readMany } = {}) {
  if (typeof readMany === "function") return await readMany(keys);
  if (typeof read === "function") {
    return Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await read(key)])));
  }
  const values = await readSources(keys);
  return Object.fromEntries(keys.map((key, index) => [key, values[index]]));
}

// Leest portefeuille, laatste advies en signaleninbox in één bronverzoek. Een
// leesfout of budgetfout laat de bestaande stand ongemoeid en gooit door naar
// de aanroeper, die de fout logt zonder de papercyclus te stoppen.
export async function updateBackgroundRegie({ market = {}, ledger = null, now = Date.now(),
  entryAllowed = true, env = process.env, fetcher = fetch,
  read = undefined, readMany = undefined, preloaded = null, write = writeSource, deliver = deliverAlerts,
  retryDelaysMs = undefined, sleep = undefined, readBook = null } = {}) {
  const sources = preloaded && typeof preloaded === "object"
    ? preloaded
    : await readKeys(["regie-portfolio", "agent-advice", "signals-inbox", "agent-notifications", "agent-track-record"], { read, readMany });
  const base = normalizeRegiePortfolio(sources["regie-portfolio"]);
  const adviceLog = normalizeAdviceLog(sources["agent-advice"]);
  const trackRecord = summarizeTrackRecord(normalizeTrackRecord(sources["agent-track-record"]));
  const adviceResult = buildRegieBackgroundAdvice({ market, ledger, now, env,
    signalsInbox: sources["signals-inbox"], previous: adviceLog, deskAdvice: adviceLog.latestAdvice, entryAllowed,
    trackRecord, regiePositions: base.positions.length });
  // Orderboekdiepte alleen ophalen voor posities en koopkandidaten. Een
  // mislukte lezing valt terug op ask/bid en blokkeert REGIE nooit.
  const orderBooks = new Map();
  if (typeof readBook === "function") {
    const symbols = regieBookSymbols(base, adviceResult.advice);
    const results = await Promise.allSettled(symbols.map(async (symbol) => [symbol, await readBook(symbol, now)]));
    for (const result of results) {
      if (result.status === "fulfilled" && result.value?.[1] && typeof result.value[1] === "object") {
        orderBooks.set(result.value[0], result.value[1]);
      }
    }
  }
  const state = updateRegiePortfolio(base, { advice: adviceResult.advice,
    quotes: market?.quotes || new Map(), now, orderBooks: orderBooks.size ? orderBooks : null,
    adviceSource: adviceResult.source });
  const pendingKey = (event) => `${event.type}|${event.symbol}|${event.at}`;
  const mergedPending = [...base.pendingAlerts];
  const seenPending = new Set(mergedPending.map(pendingKey));
  for (const event of state.events) {
    if (seenPending.has(pendingKey(event))) continue;
    seenPending.add(pendingKey(event));
    mergedPending.push(event);
  }
  const pendingAlerts = mergedPending.slice(-20);
  const pendingChanged = pendingAlerts.length !== base.pendingAlerts.length ||
    pendingAlerts.some((event, index) => pendingKey(event) !== pendingKey(base.pendingAlerts[index] || {}));
  state.portfolio.pendingAlerts = pendingAlerts;
  let portfolio = state.portfolio;
  let persisted = false;
  if (state.changed || pendingChanged) {
    await write("regie-portfolio", portfolio);
    persisted = true;
  }
  let added = [];
  let addedItems = [];
  let delivery = null;
  const pendingItems = regieNotificationItems(pendingAlerts);
  if (pendingItems.length) {
    const rawNotifications = sources["agent-notifications"];
    const notificationResult = mergeRegieNotificationArchive(normalizeNotifications(rawNotifications), pendingItems, { now });
    if (notificationResult.changed) await write("agent-notifications", notificationResult.notifications);
    added = notificationResult.added;
    addedItems = pendingItems;
    const options = { items: pendingItems, env, fetcher, now };
    if (Array.isArray(retryDelaysMs)) options.retryDelaysMs = retryDelaysMs;
    if (typeof sleep === "function") options.sleep = sleep;
    delivery = await deliver(options);
    if (!delivery?.failed?.length) {
      portfolio = { ...portfolio, pendingAlerts: [] };
      await write("regie-portfolio", portfolio);
      persisted = true;
    }
  }
  return { changed: state.changed, opened: state.opened, closed: state.closed,
    openedCount: state.openedPositions.length, closedCount: state.closedTrades.length,
    events: state.events.length, added: added.length, delivered: addedItems.length, pending: portfolio.pendingAlerts.length,
    addedItems, deliveredItems: addedItems, persisted, delivery, portfolio,
    adviceSource: adviceResult.source, adviceVerdict: adviceResult.advice.verdict };
}
