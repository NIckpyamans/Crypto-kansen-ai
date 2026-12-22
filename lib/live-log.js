// Read-only live trade log and CSV export. This module reads state.live and
// state.events, merges old and new live-trade records, links each trade to the
// mirrored paper trade and builds a spreadsheet-safe CSV. It never calls
// Bitvavo and never changes the ledger.
export const LIVE_LOG_MAX_ITEMS = 100;
export const LIVE_LOG_CSV_COLUMNS = Object.freeze([
  "Tijd", "Dag", "Munt", "Kooporder", "Verkooporder", "Inleg (EUR)", "Opbrengst (EUR)",
  "Resultaat (EUR)", "Resultaat (%)", "Koopkosten", "Verkoopkosten", "Kostenvaluta",
  "Koopkoers", "Verkoopkoers", "Spread bij beslissing (%)", "Duur (s)", "Gedeeltelijk",
  "Paperresultaat (EUR)", "Verschil met papier (EUR)"
]);
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const PAPER_MATCH_TOLERANCE_MS = 30 * 60000;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 8) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, limit = 80) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};
function pickNum(...values) {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}
function combinedCurrency(...values) {
  const list = values.map((value) => clean(value, 12)).filter(Boolean)
    .flatMap((value) => value.split(",").map((part) => part.trim()).filter(Boolean));
  return list.length ? [...new Set(list)].join(",") : null;
}
// Pairs opened/closed paper events into closed paper trades. Old registers may
// store a closed event without a preceding opened event; those keep the fields
// that are present on the closed event itself.
export function pairPaperTrades(events) {
  const list = (Array.isArray(events) ? events : [])
    .filter((event) => event && (event.type === "opened" || event.type === "closed") && Number.isFinite(Number(event.at)))
    .map((event) => ({ ...event, at: Number(event.at) }))
    .sort((a, b) => a.at - b.at);
  let open = null;
  const trades = [];
  for (const event of list) {
    if (event.type === "opened") {
      open = { symbol: clean(event.symbol, 20)?.toUpperCase() || null, openedAt: event.at, entry: pickNum(event.price, event.entry) };
      continue;
    }
    const matching = open && open.symbol === (clean(event.symbol, 20)?.toUpperCase() || null) ? open : null;
    trades.push({
      symbol: clean(event.symbol, 20)?.toUpperCase() || matching?.symbol || null,
      openedAt: matching?.openedAt ?? pickNum(event.openedAt),
      entry: matching?.entry ?? pickNum(event.entry),
      closedAt: event.at,
      exit: pickNum(event.price, event.exit),
      net: pickNum(event.net),
      reason: clean(event.reason, 40)
    });
    open = null;
  }
  return trades;
}

function findPaperTrade(paperTrades, { symbol, at, paperOpenedAt }) {
  const candidates = paperTrades.filter((trade) => trade.symbol === symbol);
  if (!candidates.length) return null;
  let best = null, bestDistance = Infinity;
  for (const trade of candidates) {
    let distance;
    if (paperOpenedAt !== null && trade.openedAt !== null) distance = Math.abs(trade.openedAt - paperOpenedAt);
    else if (trade.closedAt !== null) distance = Math.abs(trade.closedAt - at);
    else continue;
    if (distance < bestDistance) { bestDistance = distance; best = trade; }
  }
  return best && bestDistance <= PAPER_MATCH_TOLERANCE_MS ? best : null;
}

function auditLookup(audit) {
  const map = new Map();
  for (const entry of Array.isArray(audit) ? audit : []) {
    if (!entry || typeof entry !== "object" || !entry.orderId) continue;
    const type = String(entry.type || "");
    const side = type.startsWith("live-sell") ? "sell" : type.startsWith("live-buy") ? "buy" : null;
    if (side) map.set(`${side}|${entry.orderId}`, entry);
  }
  return map;
}

function normalizeTrade(source, auditByOrderId, paperTrades) {
  if (!source || typeof source !== "object") return null;
  const symbol = clean(source.symbol, 20)?.toUpperCase() || "";
  const at = pickNum(source.at);
  const spentEur = pickNum(source.spentEur);
  const proceedsEur = pickNum(source.proceedsEur);
  const pnlEur = pickNum(source.pnlEur);
  if (!SYMBOL.test(symbol) || [at, spentEur, proceedsEur, pnlEur].some((value) => value === null)) return null;
  const buyOrderId = clean(source.buyOrderId, 80);
  const sellOrderId = clean(source.sellOrderId, 80);
  const buyAudit = buyOrderId ? auditByOrderId.get(`buy|${buyOrderId}`) || null : null;
  const sellAudit = sellOrderId ? auditByOrderId.get(`sell|${sellOrderId}`) || null : null;
  const buyFeePaid = pickNum(source.buyFeePaid, source.buyFeeEur, buyAudit?.feePaid);
  const sellFeePaid = pickNum(source.sellFeePaid, source.sellFeeEur, sellAudit?.feePaid);
  const feesPaid = buyFeePaid === null && sellFeePaid === null ? null
    : round((buyFeePaid || 0) + (sellFeePaid || 0), 8);
  const feeCurrency = combinedCurrency(source.feeCurrency, source.buyFeeCurrency, source.sellFeeCurrency,
    buyAudit?.feeCurrency, sellAudit?.feeCurrency);
  const buyAveragePrice = pickNum(source.buyAveragePrice, buyAudit?.averagePrice);
  const sellAveragePrice = pickNum(source.sellAveragePrice, sellAudit?.averagePrice);
  const spreadAtDecisionPct = pickNum(source.spreadAtDecisionPct, buyAudit?.spreadAtDecisionPct);
  const holdMs = pickNum(source.holdMs);
  const units = pickNum(source.units, source.filledAmount, buyAudit?.filledAmount, sellAudit?.filledAmount);
  const partial = source.partial === true;
  const paperOpenedAt = pickNum(source.paperOpenedAt, source.paperTradeAt);
  const paper = findPaperTrade(paperTrades, { symbol, at, paperOpenedAt });
  const paperNet = paper ? paper.net : null;
  return {
    symbol, at, day: clean(source.day, 20), buyOrderId, sellOrderId,
    spentEur, proceedsEur, pnlEur, pnlPct: spentEur > 0 ? round((pnlEur / spentEur) * 100, 4) : null,
    units, partial,
    buyFeePaid, sellFeePaid, feesPaid, feeCurrency,
    buyAveragePrice, sellAveragePrice, spreadAtDecisionPct, holdMs,
    paperNet, paperEntry: paper ? paper.entry : null, paperExit: paper ? paper.exit : null,
    paperClosedAt: paper ? paper.closedAt : null, paperReason: paper ? paper.reason : null,
    differencePnlEur: paperNet !== null ? round(pnlEur - paperNet, 4) : null,
    source: "live"
  };
}

// Returns normalized live trades, newest first. Old records that only contain
// symbol, order ids, amounts, pnl, day and time stay valid; missing details
// stay null instead of being invented.
export function normalizeLiveLog(state) {
  const book = state?.live && typeof state.live === "object" ? state.live : state && typeof state === "object" ? state : {};
  const trades = Array.isArray(book.trades) ? book.trades : [];
  const auditByOrderId = auditLookup(book.audit);
  const paperTrades = pairPaperTrades(state?.events);
  return trades
    .map((trade, index) => ({ item: normalizeTrade(trade, auditByOrderId, paperTrades), index }))
    .filter((row) => row.item)
    .sort((a, b) => b.item.at - a.item.at || b.index - a.index)
    .slice(0, LIVE_LOG_MAX_ITEMS)
    .map((row) => row.item);
}

export function summarizeLiveLog(state) {
  const items = normalizeLiveLog(state);
  let pnlEur = 0, feesPaid = 0, wins = 0, losses = 0, partialTrades = 0, feesOtherCurrencyCount = 0;
  for (const item of items) {
    pnlEur += item.pnlEur;
    if (item.pnlEur > 0) wins += 1;
    else if (item.pnlEur < 0) losses += 1;
    if (item.partial) partialTrades += 1;
    if (item.feesPaid !== null) {
      const currencies = String(item.feeCurrency || "EUR").split(",");
      if (currencies.every((currency) => currency === "EUR")) feesPaid += item.feesPaid;
      else feesOtherCurrencyCount += 1;
    }
  }
  return {
    source: "live-log", count: items.length, items,
    totals: { trades: items.length, pnlEur: round(pnlEur, 8) || 0, wins, losses, partialTrades,
      feesPaid: round(feesPaid, 8) || 0, feesOtherCurrencyCount },
    updatedAt: items.length ? items[0].at : null
  };
}

// Spreadsheet-safe cell. Text that starts with a formula character is prefixed
// with an apostrophe so Excel does not execute it. Delimiter is a semicolon for
// Dutch Excel; fields with a semicolon, quote or newline are quoted.
export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(round(value, 8)) : "";
  if (typeof value === "boolean") return value ? "ja" : "nee";
  let text = String(value);
  if (/^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = "'" + text;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function liveLogCsv(state) {
  const items = normalizeLiveLog(state).slice().reverse();
  const lines = [LIVE_LOG_CSV_COLUMNS.map(csvCell).join(";")];
  for (const item of items) {
    lines.push([
      isNum(item.at) ? new Date(item.at).toISOString() : "", item.day || "", item.symbol,
      item.buyOrderId || "", item.sellOrderId || "", item.spentEur, item.proceedsEur,
      item.pnlEur, item.pnlPct, item.buyFeePaid, item.sellFeePaid, item.feeCurrency || "",
      item.buyAveragePrice, item.sellAveragePrice, item.spreadAtDecisionPct,
      isNum(item.holdMs) ? round(item.holdMs / 1000, 3) : null,
      item.partial, item.paperNet, item.differencePnlEur
    ].map(csvCell).join(";"));
  }
  return lines.join("\r\n") + "\r\n";
}
