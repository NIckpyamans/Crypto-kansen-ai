// Concentratierem als instapregel. Puur rekenwerk: leest alleen de paperstand
// en huidige koersen en plaatst nooit een order of wijzigt geen positie.
import { PAPER_BUDGET_EUR } from "./config.js";
import { correlationGroup } from "./portfolio-risk.js";

export const CONCENTRATION_MAX_GROUP_PCT = 35;
export const CONCENTRATION_MAX_SYMBOL_PCT = 25;
export const ENTRY_GUARD_RULE = "Concentratierem vóór instap: een nieuwe paperinstap mag pas als de inzet per correlatiegroep na instap maximaal 35% en per munt maximaal 25% van het papervermogen is. Onbekende koers- of portefeuilledata blokkeert niet, maar geeft een waarschuwing.";

const GROUP_LABELS = Object.freeze({ btc: "BTC", eth: "ETH", l1: "Laag 1", defi: "DeFi", meme: "Meme", payments: "Betaalmunten", other: "Overig" });
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const positive = (value) => {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
};
const nonNegative = (value) => {
  const n = num(value);
  return n !== null && n >= 0 ? n : null;
};
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : 0;
const pct = (value, equity) => equity > 0 && isNum(value) ? round((value / equity) * 100, 2) : 0;
const upper = (value) => String(value || "").trim().toUpperCase();
const cleanLimit = (value, fallback) => {
  const n = num(value);
  return n !== null && n > 0 && n <= 100 ? n : fallback;
};

function quoteFrom(source, symbol) {
  if (!symbol || !source) return null;
  const quotes = source.quotes ?? source;
  if (quotes instanceof Map) return quotes.get(symbol) || null;
  if (typeof quotes !== "object") return null;
  return quotes[symbol] || null;
}

function priceFromQuote(quote) {
  const bid = positive(quote?.bid);
  if (bid !== null) return bid;
  const price = positive(quote?.price ?? quote?.mid ?? quote?.ask);
  return price;
}

function markPrice(symbol, { market, candidate, position }) {
  const fromMarket = priceFromQuote(quoteFrom(market, symbol));
  if (fromMarket !== null) return { price: fromMarket, source: "market" };
  if (candidate && upper(candidate.symbol) === symbol) {
    const fromCandidate = priceFromQuote(candidate.quote ?? candidate);
    if (fromCandidate !== null) return { price: fromCandidate, source: "candidate" };
  }
  const own = positive(position?.mark) ?? positive(position?.price) ?? positive(position?.lastPrice);
  if (own !== null) return { price: own, source: "position" };
  return { price: null, source: null };
}

function existingPositions({ ledger, portfolio }) {
  const raw = [];
  if (ledger && typeof ledger.position === "object" && ledger.position) raw.push(ledger.position);
  if (portfolio && typeof portfolio.position === "object" && portfolio.position) raw.push(portfolio.position);
  if (portfolio && Array.isArray(portfolio.positions)) raw.push(...portfolio.positions);
  if (ledger && Array.isArray(ledger.positions)) raw.push(...ledger.positions);
  const seen = new Set();
  const rows = [];
  for (const position of raw) {
    if (!position || typeof position !== "object") continue;
    const symbol = upper(position.symbol);
    if (!symbol) continue;
    const allocation = nonNegative(position.allocation ?? position.allocationEur ?? position.invested) ?? 0;
    const units = nonNegative(position.units ?? position.amount) ?? 0;
    const entry = positive(position.entry ?? position.avgPrice);
    const key = [symbol, round(allocation, 8), round(units, 8), round(entry ?? 0, 8)].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ symbol, allocation, units, entry, raw: position });
  }
  return rows;
}

function normalizePosition(row, context, warnings) {
  const { symbol, allocation, units, entry, raw } = row;
  const mark = markPrice(symbol, { ...context, position: raw });
  const fallbackAllocation = allocation > 0 ? allocation : (entry !== null && units > 0 ? entry * units : 0);
  let value = fallbackAllocation;
  let valueSource = fallbackAllocation > 0 ? "allocation" : "none";
  if (units > 0 && mark.price !== null) {
    value = units * mark.price;
    valueSource = mark.source;
  } else if (allocation <= 0 && entry !== null && units > 0 && mark.price === null) {
    value = entry * units;
    valueSource = "entry";
  }
  if (allocation > 0 && units > 0 && mark.price === null) {
    warnings.push(`Koers voor ${symbol}/EUR ontbreekt; de bestaande inzet gebruikt de allocatie als terugvalwaarde.`);
  }
  if (!(value >= 0)) value = 0;
  return { symbol, group: correlationGroup(symbol), value, allocation: fallbackAllocation, valueSource };
}

function candidateDetails(candidate, explicitAllocation) {
  const source = candidate && typeof candidate === "object" ? candidate : {};
  const symbol = upper(source.symbol ?? source.asset ?? source.signal?.symbol ?? (typeof candidate === "string" ? candidate : ""));
  const rawAllocation = positive(source.allocation) ?? positive(source.allocationEur)
    ?? positive(source.position?.allocation) ?? positive(source.position?.allocationEur)
    ?? positive(explicitAllocation);
  const assumed = rawAllocation === null;
  const allocation = rawAllocation ?? PAPER_BUDGET_EUR * 0.2;
  return { symbol, allocation, assumed };
}

export function buildEntryGuard({
  ledger = null,
  portfolio = null,
  candidate = null,
  market = null,
  now = Date.now(),
  maxGroupPct = CONCENTRATION_MAX_GROUP_PCT,
  maxSymbolPct = CONCENTRATION_MAX_SYMBOL_PCT,
  allocation: explicitAllocation = null,
  singleAsset = false
} = {}) {
  const groupLimit = cleanLimit(maxGroupPct, CONCENTRATION_MAX_GROUP_PCT);
  const symbolLimit = cleanLimit(maxSymbolPct, CONCENTRATION_MAX_SYMBOL_PCT);
  const warnings = [];
  const blockers = [];
  const normalized = candidateDetails(candidate, explicitAllocation);
  const candidateSymbol = normalized.symbol;
  const candidateGroup = candidateSymbol ? correlationGroup(candidateSymbol) : null;
  const context = { market, candidate };

  const rows = existingPositions({ ledger, portfolio });
  const positions = rows.map((row) => normalizePosition(row, context, warnings));
  const positionValue = round(positions.reduce((total, row) => total + row.value, 0), 6);

  let cash = nonNegative(ledger?.cash);
  if (cash === null) cash = nonNegative(portfolio?.cash);
  let assumedEquity = false;
  if (cash === null) {
    const suppliedEquity = positive(portfolio?.equity ?? portfolio?.totalEquity);
    if (suppliedEquity !== null) cash = Math.max(0, suppliedEquity - positionValue);
    else {
      cash = Math.max(0, PAPER_BUDGET_EUR - positionValue);
      assumedEquity = true;
      warnings.push("Cash en papervermogen ontbreken; het startsaldo is als terugvalwaarde gebruikt.");
    }
  }
  let equity = round(cash + positionValue, 6);
  if (!(equity > 0)) {
    const fallback = positive(portfolio?.equity) ?? positive(ledger?.initialCash) ?? PAPER_BUDGET_EUR;
    equity = round(fallback, 6);
    assumedEquity = true;
    warnings.push("Het papervermogen is niet positief bekend; het startsaldo is als terugvalwaarde gebruikt.");
  }

  if (!candidateSymbol) warnings.push("Kandidaat heeft geen munt; de concentratierem kan niet volledig worden getoetst.");
  if (normalized.assumed) {
    warnings.push(`Allocatie voor ${candidateSymbol || "de kandidaat"} ontbreekt; gerekend met een aangenomen inzet van 20% van het paperbudget (€${round(normalized.allocation)}).`);
  }
  if (isNum(now) === false) warnings.push("Tijdstip ontbreekt; de concentratierem gebruikt alleen de paperstand.");
  if (positions.some((row) => row.symbol === "XRP" || row.symbol === "ONDO")) {
    warnings.push("Een uitgesloten munt staat nog in de paperstand; dit blokkeert de concentratiecontrole niet.");
  }

  const candidateAllocation = round(normalized.assumed ? normalized.allocation : positive(normalized.allocation) ?? normalized.allocation, 6);
  const groups = new Map();
  for (const row of positions) {
    const entry = groups.get(row.group) || { group: row.group, label: GROUP_LABELS[row.group] || row.group, value: 0, symbols: new Set() };
    entry.value += row.value;
    entry.symbols.add(row.symbol);
    groups.set(row.group, entry);
  }
  const existingSymbol = positions.filter((row) => row.symbol === candidateSymbol).reduce((total, row) => total + row.value, 0);
  const existingGroup = candidateGroup
    ? positions.filter((row) => row.group === candidateGroup).reduce((total, row) => total + row.value, 0)
    : 0;
  if (candidateGroup && !groups.has(candidateGroup)) {
    groups.set(candidateGroup, { group: candidateGroup, label: GROUP_LABELS[candidateGroup] || candidateGroup, value: 0, symbols: new Set() });
  }

  const symbolValueAfter = round(existingSymbol + candidateAllocation, 6);
  const groupValueAfter = round(existingGroup + candidateAllocation, 6);
  const symbolPctAfter = pct(symbolValueAfter, equity);
  const groupPctAfter = pct(groupValueAfter, equity);
  const symbolBreach = candidateSymbol !== "" && symbolPctAfter > symbolLimit + 1e-9;
  const groupBreach = candidateGroup !== null && groupPctAfter > groupLimit + 1e-9;
  const dataBacked = candidateSymbol !== "" && !normalized.assumed && !assumedEquity;
  // De hoofdbot werkt met één positie en zet daarbij al het papiergeld in.
  // Die eerste positie is geen optelsom van concentraties; de rem grijpt pas
  // aan zodra bestaande posities in dezelfde munt of groep bijkomen.
  const soloSingleAsset = singleAsset === true && positions.length === 0;

  if (symbolBreach) {
    const detail = `${candidateSymbol}/EUR komt na instap op ${symbolPctAfter}% van het papervermogen (€${round(symbolValueAfter)} van €${round(equity)}); de grens is ${symbolLimit}%.`;
    if (dataBacked && !soloSingleAsset) blockers.push({ code: "symbol_concentration", label: "Muntconcentratie te hoog", detail });
    else warnings.push(`${soloSingleAsset ? "Eenmuntstrategie: " : "Projectie: "}${detail} ${soloSingleAsset ? "Toegestaan als eerste en enige positie; bij een bestaande positie in dezelfde munt of groep blokkeert de rem." : "Dit is nog geen blokkade omdat de inzet of het vermogen een aanname is."}`);
  }
  if (groupBreach) {
    const label = GROUP_LABELS[candidateGroup] || candidateGroup;
    const detail = `Groep ${label} komt na instap op ${groupPctAfter}% van het papervermogen (€${round(groupValueAfter)} van €${round(equity)}); de grens is ${groupLimit}%.`;
    if (dataBacked && !soloSingleAsset) blockers.push({ code: "group_concentration", label: "Groepsconcentratie te hoog", detail });
    else warnings.push(`${soloSingleAsset ? "Eenmuntstrategie: " : "Projectie: "}${detail} ${soloSingleAsset ? "Toegestaan als eerste en enige positie; bij een bestaande positie in dezelfde groep blokkeert de rem." : "Dit is nog geen blokkade omdat de inzet of het vermogen een aanname is."}`);
  }
  if (!normalized.assumed && candidateAllocation > cash + 1e-9) {
    warnings.push(`De kandidaatinzet (€${round(candidateAllocation)}) is groter dan de beschikbare papercash (€${round(cash)}).`);
  }

  const exposureGroups = [...groups.values()]
    .map((row) => {
      const value = round(row.value, 6);
      const afterValue = row.group === candidateGroup ? round(row.value + candidateAllocation, 6) : value;
      return {
        group: row.group,
        label: row.label,
        symbols: [...row.symbols].sort(),
        value,
        pct: pct(value, equity),
        valueAfter: afterValue,
        pctAfter: pct(afterValue, equity)
      };
    })
    .sort((a, b) => b.valueAfter - a.valueAfter || b.value - a.value || a.group.localeCompare(b.group));

  const allowed = blockers.length === 0;
  const summary = candidateSymbol
    ? allowed
      ? `${candidateSymbol}/EUR mag volgens de concentratierem: ${symbolPctAfter}% munt (grens ${symbolLimit}%) en ${groupPctAfter}% groep ${GROUP_LABELS[candidateGroup] || candidateGroup} (grens ${groupLimit}%).`
      : `${candidateSymbol}/EUR wordt tegengehouden door de concentratierem: ${blockers.map((row) => row.label.toLowerCase()).join(" en ")}.`
    : "Geen kandidaat om te toetsen; de concentratierem geeft alleen een waarschuwing.";

  return {
    allowed,
    blockers,
    warnings,
    singleAsset: soloSingleAsset,
    rule: ENTRY_GUARD_RULE,
    limit: { maxGroupPct: groupLimit, maxSymbolPct: symbolLimit },
    exposure: {
      equity: round(equity),
      cash: round(cash),
      positionValue: round(positionValue),
      candidateAllocation: round(candidateAllocation),
      candidateSymbol: candidateSymbol || null,
      candidateGroup,
      candidateSymbolPct: symbolPctAfter,
      candidateGroupPct: groupPctAfter,
      assumedAllocation: normalized.assumed,
      assumedEquity,
      positions: positions.map((row) => ({ symbol: row.symbol, group: row.group, value: round(row.value), valueSource: row.valueSource })),
      groups: exposureGroups
    },
    summary,
    readOnly: true,
    orderPlaced: false,
    note: `${ENTRY_GUARD_RULE} Alleen-lezen controle vóór publicatie; onbekende data blokkeert niet.`
  };
}
