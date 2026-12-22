// Forensiek van afgesloten papertrades: hoeveel gunstige en ongunstige koers
// is er tijdens de positie geweest en hoeveel daarvan is bij de exit verzilverd?
// Alleen-lezen: dit gebruikt de gebeurtenissen uit het papierregister en
// verandert geen positie of order.
export const FORENSICS_MAX_TRADES = 40;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const pctChange = (to, from) => isNum(to) && isNum(from) && from > 0 ? ((to / from) - 1) * 100 : null;

export function tradeForensics(event = {}) {
  if (!event || event.type !== "closed") return null;
  const entry = Number(event.entry), exit = Number(event.price ?? event.exit);
  const at = Number(event.at);
  if (!(isNum(entry) && entry > 0) || !(isNum(exit) && exit > 0) || !isNum(at)) return null;
  const recordedHigh = Number(event.highPrice ?? event.high);
  const recordedLow = Number(event.lowPrice ?? event.low);
  const high = Math.max(entry, exit, isNum(recordedHigh) && recordedHigh > 0 ? recordedHigh : 0);
  const low = Math.min(entry, exit, isNum(recordedLow) && recordedLow > 0 ? recordedLow : entry);
  const mfePct = round(pctChange(high, entry), 4);
  const maePct = round(pctChange(low, entry), 4);
  const upside = high - entry;
  const exitQualityPct = upside > 1e-12 ? round(((exit - entry) / upside) * 100, 1) : null;
  const givebackPct = round(pctChange(exit, high), 4);
  const net = Number(event.net);
  return {
    symbol: String(event.symbol || "").toUpperCase() || null,
    at, openedAt: isNum(Number(event.openedAt)) ? Number(event.openedAt) : null,
    entry, exit, high, low, reason: String(event.reason || "closed"),
    net: isNum(net) ? round(net, 4) : null,
    highPct: round(pctChange(high, entry), 2),
    lowPct: round(pctChange(low, entry), 2),
    mfePct, maePct, exitQualityPct, givebackPct,
    exitQuality: exitQualityPct === null ? "geen gunstige uitslag"
      : exitQualityPct >= 70 ? "goed verzilverd"
        : exitQualityPct >= 35 ? "deels verzilverd" : "veel teruggegeven"
  };
}

// Maakt één samenvatting voor het dashboard: gemiddelde gunstige/ongunstige
// uitslag, exitkwaliteit en de laatste trades met hun hoogste en laagste koers.
export function summarizeForensics(events, { limit = FORENSICS_MAX_TRADES } = {}) {
  const list = Array.isArray(events) ? events : [];
  const trades = list.filter((event) => event?.type === "closed").map(tradeForensics).filter(Boolean);
  const withQuality = trades.filter((trade) => isNum(trade.exitQualityPct));
  const avg = (values) => values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length, 2) : null;
  const byReason = {};
  for (const trade of trades) {
    const bucket = byReason[trade.reason] || (byReason[trade.reason] = { n: 0, sumNet: 0, sumExitQuality: 0, qualityN: 0 });
    bucket.n += 1;
    bucket.sumNet += trade.net || 0;
    if (isNum(trade.exitQualityPct)) { bucket.sumExitQuality += trade.exitQualityPct; bucket.qualityN += 1; }
  }
  const reasonRows = Object.entries(byReason).map(([reason, row]) => ({
    reason, n: row.n, avgNet: round(row.sumNet / row.n, 4),
    avgExitQualityPct: row.qualityN ? round(row.sumExitQuality / row.qualityN, 1) : null
  })).sort((a, b) => b.n - a.n);
  const max = Math.max(0, Math.floor(Number(limit) || FORENSICS_MAX_TRADES));
  return {
    closedTrades: trades.length,
    avgMfePct: avg(trades.map((trade) => trade.mfePct).filter(isNum)),
    avgMaePct: avg(trades.map((trade) => trade.maePct).filter(isNum)),
    avgExitQualityPct: avg(withQuality.map((trade) => trade.exitQualityPct)),
    avgGivebackPct: avg(trades.map((trade) => trade.givebackPct).filter(isNum)),
    avgNetEur: avg(trades.map((trade) => trade.net).filter(isNum)),
    goodExits: withQuality.filter((trade) => trade.exitQualityPct >= 70).length,
    partialExits: withQuality.filter((trade) => trade.exitQualityPct >= 35 && trade.exitQualityPct < 70).length,
    weakExits: withQuality.filter((trade) => trade.exitQualityPct < 35).length,
    byReason: reasonRows,
    recent: [...trades].reverse().slice(0, max),
    note: "Hoogste en laagste biedprijs tijdens de fictieve positie; exitkwaliteit is het deel van de maximale gunstige koersbeweging dat bij de exit is meegenomen."
  };
}
