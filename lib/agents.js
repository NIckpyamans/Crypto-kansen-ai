// Ten read-only analyst bots for the live AI desk. Every bot has its own role,
// character and evidence checks. They read live public market data and never
// place orders, change the paper ledger or call a paid AI service.
import { MAX_SPREAD_PCT } from "./config.js";
import { evidenceCardForItem } from "./pattern-evidence.js";

export const AGENTS = Object.freeze([
  { id: "chief", name: "CHIEF", role: "Coördinator", color: "#a78bfa",
    inputs: ["markets", "planner", "btcWeek", "mode", "selected", "selectedMarket", "coinTime"],
    character: "Kalm en zakelijk. Kijkt naar het grote plaatje en bepaalt of de desk gericht mag zoeken." },
  { id: "scout", name: "SCOUT", role: "Kansenzoeker", color: "#2dd4bf",
    inputs: ["markets", "selected", "coinTime"],
    character: "Snel en nieuwsgierig. Speurt naar nieuwe kansen met volume en momentum." },
  { id: "rug", name: "RUG", role: "Rugcheck", color: "#60a5fa",
    inputs: ["markets", "selectedMarket", "selected", "orderBook"],
    character: "Argwanend. Controleert of een markt dun, wijd of te wild is." },
  { id: "whale", name: "WHALE", role: "Orderboekverkenner", color: "#fbbf24",
    inputs: ["orderBook", "flow", "selected", "coinTime"],
    character: "Geduldig. Leest het orderboek en zoekt grote ordermuren." },
  { id: "sniper", name: "SNIPER", role: "Instaptimer", color: "#fb7185",
    inputs: ["technical", "selectedMarket", "selected", "coinTime"],
    character: "Precies. Wacht op een bevestigde instap en jaagt niet." },
  { id: "risk", name: "RISK", role: "Risicobewaker", color: "#34d399",
    inputs: ["governor", "planner", "selectedMarket", "selected", "storage", "ledgerReadOk", "ledger", "entryGuard", "paperValidation"],
    character: "Streng. Bewaakt verliezen, posities en de minuutplanner." },
  { id: "exit", name: "EXIT", role: "Uitstapbewaker", color: "#c084fc",
    inputs: ["portfolio", "selected", "paperValidation"],
    character: "Strikt. Bewaakt stop, doel en de 72-uurslimiet." },
  { id: "shill", name: "SHILL", role: "Hypefilter", color: "#22d3ee",
    inputs: ["markets", "selectedMarket", "selected", "technical", "coinTime"],
    character: "Luid en sceptisch. Ruikt hype en waarschuwt juist om niet te jagen." },
  { id: "signal", name: "SIGNAL", role: "Seinradar", color: "#fb923c",
    inputs: ["signals", "selected", "coinTime"],
    character: "Oplettend. Leest externe signalen en controleert of het logboek klopt." },
  { id: "journal", name: "JOURNAL", role: "Archivaris", color: "#818cf8",
    inputs: ["portfolio", "strategyReport", "journal", "selected", "coinTime", "paperValidation"],
    character: "Rustig en precies. Legt elke bevinding vast in het journaal." }
]);

// Welke ruwe desk-invoer elke bot echt leest. De evaluate-functie en deze
// lijst worden samen getest, zodat de breinvisualisatie niet kan afwijken.
export const AGENT_DATA_SOURCES = Object.freeze([
  { id: "koersen", label: "Markt & tickers", keys: ["markets", "selected", "selectedMarket", "coinTime"] },
  { id: "kaarsen", label: "Kaarsen & techniek", keys: ["technical", "btcWeek"] },
  { id: "boek", label: "Orderboek & flow", keys: ["orderBook", "flow"] },
  { id: "signalen", label: "Externe signalen", keys: ["signals"] },
  { id: "papier", label: "Papier, plan & risico", keys: ["portfolio", "governor", "ledger", "ledgerReadOk", "mode", "planner", "storage", "entryGuard"] },
  { id: "journaal", label: "Journaal & onderzoek", keys: ["journal", "strategyReport", "paperValidation"] }
]);

export function agentSourceIds(agent) {
  const inputs = new Set(Array.isArray(agent?.inputs) ? agent.inputs : []);
  return AGENT_DATA_SOURCES.filter((source) => source.keys.some((key) => inputs.has(key))).map((source) => source.id);
}

export function agentFlow(agents = []) {
  return (Array.isArray(agents) ? agents : []).map((agent) => ({
    id: agent?.id || "", name: agent?.name || "", color: agent?.color || null,
    inputs: Array.isArray(agent?.inputs) ? [...agent.inputs] : [], sources: agentSourceIds(agent)
  }));
}

export const JOURNAL_MAX_ENTRIES = 60;
// A quick return to the same state is not a new decision. Log the first fresh
// state at once, but do not write the same bot+state again within ten minutes.
export const JOURNAL_REPEAT_COOLDOWN_MS = 10 * 60 * 1000;
const JOURNAL_RECENT_MAX = 80;
export const SPOTLIGHT_PRIORITY = ["risk", "exit", "rug", "shill", "signal", "sniper", "scout", "whale", "chief", "journal"];

const DEF_BY_ID = new Map(AGENTS.map((agent) => [agent.id, agent]));
const eur2 = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eurSigned = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctSigned = new Intl.NumberFormat("nl-NL", { signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctPlain = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimals = (value, digits) => new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

function isNum(value) { return typeof value === "number" && Number.isFinite(value); }

export function formatEuro(value) { return isNum(value) ? eur2.format(value) : "—"; }
export function formatEuroSigned(value) { return isNum(value) ? eurSigned.format(value) : "—"; }
export function formatPct(value, sign = false) {
  if (!isNum(value)) return "—";
  return `${(sign ? pctSigned : pctPlain).format(value)}%`;
}
export function formatPrice(value) {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8;
  return digits === 2 ? decimals(value, 2) : new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(value);
}
export function formatCompactEuro(value) {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `€${decimals(value / 1e9, 2)} mld`;
  if (abs >= 1e6) return `€${decimals(value / 1e6, 1)} mln`;
  if (abs >= 1000) return `€${decimals(value / 1000, 1)}k`;
  return eur2.format(value);
}
function formatNumber(value, digits = 1) { return isNum(value) ? decimals(value, digits) : "—"; }
function symbolLabel(symbol) { return `${symbol || "—"}/EUR`; }

export function plannerLabel(planner) {
  const labels = { healthy: "op schema", rebuilding: "herbouwt de zes controles", late: "te laat", stopped: "gestopt", no_delivery: "nog geen oproepen" };
  return labels[planner?.verdict] || "onbekend";
}

function makeAgent(id, now, fields) {
  const agent = {
    ...DEF_BY_ID.get(id), symbol: fields.symbol || null, status: fields.status, verdict: fields.verdict,
    // Reason is a price-free state label. The journal uses it instead of the
    // headline, so a small price tick does not look like a new decision.
    reason: fields.reason || fields.verdict,
    tone: fields.tone || "neutral", headline: fields.headline, summary: fields.summary,
    findings: fields.findings || [], at: new Date(now).toISOString()
  };
  if (Array.isArray(fields.nextSteps) && fields.nextSteps.length) agent.nextSteps = fields.nextSteps;
  return agent;
}

// Seven-day BTC context from closed daily candles: change over the last seven
// days and the standard deviation of the last seven daily returns.
export function summarizeBtcWeek(candles) {
  const rows = (Array.isArray(candles) ? candles : [])
    .filter((row) => row && [row.timestamp, row.close].every(isNum))
    .sort((a, b) => a.timestamp - b.timestamp);
  const closes = rows.map((row) => row.close).filter((value) => value > 0);
  if (closes.length < 8) return null;
  const last = closes[closes.length - 1], weekAgo = closes[closes.length - 8];
  const returns = [];
  for (let i = closes.length - 7; i < closes.length; i++) returns.push(closes[i] / closes[i - 1] - 1);
  const mean = returns.reduce((total, value) => total + value, 0) / returns.length;
  const variance = returns.reduce((total, value) => total + (value - mean) ** 2, 0) / returns.length;
  return {
    days: 7, changePct: Math.round((last / weekAgo - 1) * 10000) / 100,
    volatilityPct: Math.round(Math.sqrt(variance) * 10000) / 100, samples: returns.length
  };
}

function dossierItems(ctx) {
  const source = ctx.coinDossiers?.items;
  if (Array.isArray(source)) return source;
  if (source && typeof source === "object") return Object.values(source);
  return [];
}

function dossierFor(ctx, symbol) {
  const key = String(symbol || "").toUpperCase();
  if (!key) return null;
  return dossierItems(ctx).find((item) => String(item?.symbol || "").toUpperCase() === key) || null;
}

function patternFindingFor(ctx, symbol, label = "Patronen") {
  const item = dossierFor(ctx, symbol);
  if (!item) return null;
  const bits = [];
  if (item.patterns?.length) bits.push(`patroon: ${item.patterns.join(", ")}`);
  if (item.setups?.length) bits.push(`setup: ${item.setups.join(", ")}`);
  for (const row of item.confluence || []) bits.push(`samenloop ${row.key} (${row.frames.join("+")})`);
  if (item.bearish) bits.push("bearish patroon");
  if (item.emaBreak) bits.push("EMA-breuk");
  if (item.fallback?.used) bits.push(`terugval ${item.fallback.frame} (5m ontbreekt)`);
  if (item.evidence?.shortText && (item.patterns?.length || item.setups?.length)) bits.push(item.evidence.shortText);
  return { key: "patronen", label, value: bits.length ? bits.join(" · ").slice(0, 220) : "geen actief patroon in het dossier",
    tone: item.bearish || item.emaBreak ? "warning" : item.patterns?.length || item.setups?.length ? "positive" : "neutral" };
}

function patternPerformanceFinding(ctx, symbol) {
  const study = ctx.patternStudy;
  const item = dossierFor(ctx, symbol);
  if (!item) return null;
  const card = study ? evidenceCardForItem(item, study) : item.evidence;
  if (!card) return { key: "patroonmeting", label: "Patroonbewijs (prospectief, na kosten)",
    value: "Geen actief patroon in het dossier.", tone: "neutral" };
  const tone = card.status === "promising" ? "positive"
    : ["negative", "below-baseline"].includes(card.status) ? "warning" : "neutral";
  return { key: "patroonmeting", label: "Patroonbewijs (prospectief, na kosten)",
    value: String(card.text).slice(0, 190), tone };
}

function evaluateChief(ctx, now) {
  const markets = ctx.markets || [];
  const btc = markets.find((m) => m.symbol === "BTC");
  const btcChange = isNum(btc?.change24h) ? btc.change24h : null;
  const up = markets.filter((m) => isNum(m.change24h) && m.change24h > 0).length;
  const breadth = markets.length ? (up / markets.length) * 100 : null;
  const planner = ctx.planner || {};
  const plannerText = plannerLabel(planner);
  const week = ctx.btcWeek || null;
  const weekNote = week ? ` BTC bewoog 7 dagen ${formatPct(week.changePct, true)} bij een dagelijkse uitslag van ${formatPct(week.volatilityPct)}.` : "";
  const selectedRow = ctx.selectedMarket || markets.find((m) => m.symbol === ctx.selected) || null;
  const relativeStrength = isNum(selectedRow?.change24h) && isNum(btcChange) ? selectedRow.change24h - btcChange : null;
  const findings = [
    { key: "btc", label: "BTC 24 uur", value: formatPct(btcChange, true), tone: btcChange === null ? "neutral" : btcChange >= 0 ? "positive" : "negative" },
    { key: "breadth", label: "Marktbreedte", value: breadth === null ? "—" : `${formatPct(breadth)} (${up}/${markets.length})` },
    { key: "mode", label: "Handelsmodus", value: ctx.mode === "live" ? "Actief (live)" : "Fictief (papier)" },
    { key: "planner", label: "Minuutplanner", value: plannerText, tone: planner.ready ? "positive" : "warning" },
    { key: "btc7d", label: "BTC 7 dagen", value: week ? formatPct(week.changePct, true) : "—", tone: week ? week.changePct >= 0 ? "positive" : "negative" : "neutral" },
    { key: "btcVol", label: "Volatiliteit 7d", value: week ? `${formatPct(week.volatilityPct)} per dag` : "—", tone: week && week.volatilityPct > 3 ? "warning" : "neutral" },
    { key: "relativeStrength", label: `Relatieve sterkte ${symbolLabel(ctx.selected)}`, value: relativeStrength === null ? "—" : `${formatPct(relativeStrength, true)} t.o.v. BTC`,
      tone: relativeStrength === null ? "neutral" : relativeStrength > 0 ? "positive" : "negative" }
  ];
  if (ctx.coinTime?.botBriefs?.chief) findings.push({ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.chief).slice(0, 180) });
  if (btcChange === null || breadth === null) {
    findings.splice(2, 0, { key: "regime", label: "Regime", value: "onbekend", tone: "warning" });
    return makeAgent("chief", now, { status: "WAITING", verdict: "ONBEKEND", tone: "warning", symbol: ctx.selected,
      headline: "Marktbeeld nog onbekend: de BTC-ticker ontbreekt.", summary: `CHIEF wacht op een volledige BTC-ticker voordat de desk een richting kiest.${weekNote}`, findings });
  }
  const riskOff = btcChange <= -2.5 || breadth < 30;
  const riskOn = btcChange > 1 && breadth > 55;
  const regime = riskOff ? "Risk-off" : riskOn ? "Risk-on" : "Neutraal";
  findings.splice(2, 0, { key: "regime", label: "Regime", value: regime, tone: riskOff ? "negative" : riskOn ? "positive" : "neutral" });
  const headline = riskOff
    ? `Risk-off: BTC ${formatPct(btcChange, true)}, ${formatPct(breadth)} van de markten staat in de plus. Desk blijft voorzichtig.`
    : riskOn
      ? `Risk-on: BTC ${formatPct(btcChange, true)}, ${formatPct(breadth)} van de markten staat in de plus. Desk zoekt gericht.`
      : `Neutraal: BTC ${formatPct(btcChange, true)}, ${formatPct(breadth)} van de markten staat in de plus. Alleen bevestigde setups.`;
  const summary = (riskOff
    ? "CHIEF ziet te veel zwakte voor nieuwe risico's. De desk mag kijken, maar niet jagen."
    : riskOn
      ? "CHIEF ziet een gunstig breed marktbeeld. De desk mag gericht kansen zoeken binnen de paperregels."
      : "CHIEF ziet geen duidelijke windrichting. Alleen bevestigde setups krijgen aandacht.") + weekNote;
  return makeAgent("chief", now, { status: "BRIEFING", verdict: riskOff ? "RISK_OFF" : riskOn ? "RISK_ON" : "NEUTRAAL",
    tone: riskOff ? "negative" : riskOn ? "positive" : "neutral", symbol: ctx.selected, headline, summary, findings });
}

function evaluateScout(ctx, now) {
  const markets = ctx.markets || [];
  const scored = markets
    .filter((m) => isNum(m.change24h) && m.change24h > 0.5 && m.change24h < 8 && m.spreadPct <= MAX_SPREAD_PCT && m.volumeQuote >= 250000)
    .map((m) => ({ ...m, scoutScore: m.change24h * Math.log10(Math.max(10, m.volumeQuote)) }))
    .sort((a, b) => b.scoutScore - a.scoutScore);
  const picks = scored.slice(0, 3);
  const biggest = markets.filter((m) => isNum(m.change24h)).sort((a, b) => b.change24h - a.change24h)[0] || null;
  const btc = markets.find((m) => m.symbol === "BTC");
  const btcChange = isNum(btc?.change24h) ? btc.change24h : null;
  const upCount = markets.filter((m) => isNum(m.change24h) && m.change24h > 0).length;
  const breadth = markets.length ? (upCount / markets.length) * 100 : null;
  const chiefRiskOff = isNum(btcChange) && btcChange <= -2.5 || isNum(breadth) && breadth < 30;
  const selectedDossier = dossierFor(ctx, ctx.selected);
  const findings = [
    { key: "universe", label: "Gescande markten", value: `${markets.length} toegestane EUR-markten` },
    { key: "found", label: "Kansen gevonden", value: `${scored.length}`, tone: scored.length ? "positive" : "neutral" },
    { key: "leader", label: "Grootste stijger", value: biggest ? `${symbolLabel(biggest.symbol)} ${formatPct(biggest.change24h, true)}` : "—" },
    { key: "regime", label: "Marktregime", value: isNum(btcChange) || isNum(breadth)
      ? `${chiefRiskOff ? "Risk-off" : "Niet risk-off"} · BTC ${formatPct(btcChange, true)} · breedte ${breadth === null ? "—" : formatPct(breadth)}`
      : "onbekend", tone: chiefRiskOff ? "negative" : "neutral" }
  ];
  if (selectedDossier) {
    const bits = [];
    if (isNum(selectedDossier.marketContext?.relativeStrengthPct)) bits.push(`relatieve sterkte ${formatPct(selectedDossier.marketContext.relativeStrengthPct, true)}`);
    if (selectedDossier.patterns?.length) bits.push(`patronen ${selectedDossier.patterns.join(", ")}`);
    if (selectedDossier.fallback?.used) bits.push(`terugval ${selectedDossier.fallback.frame}`);
    findings.push({ key: "dossier", label: `Dossier ${symbolLabel(ctx.selected)}`, value: bits.length ? bits.join(" · ").slice(0, 180) : selectedDossier.verdictLabel || selectedDossier.verdict || "geen patroon" });
  }
  if (ctx.coinTime?.botBriefs?.scout) findings.push({ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.scout).slice(0, 180) });
  if (!picks.length) {
    return makeAgent("scout", now, { status: "SCANNING", verdict: "GEEN_KANS", symbol: ctx.selected,
      headline: "Geen nieuwe kans: geen munt met gezonde stijging en volume.",
      summary: "SCOUT zoekt een 24u-stijging tussen 0,5% en 8% met minstens €250k volume en spread onder 0,3%. Nu valt geen markt in dat venster.", findings });
  }
  for (const [index, pick] of picks.entries()) {
    findings.push({ key: `pick${index + 1}`, label: `Kans ${index + 1}`,
      value: `${symbolLabel(pick.symbol)} ${formatPct(pick.change24h, true)} · ${formatCompactEuro(pick.volumeQuote)} volume · spread ${formatPct(pick.spreadPct)}`, tone: "positive" });
  }
  if (chiefRiskOff) {
    return makeAgent("scout", now, { status: "SCANNING", verdict: "ONDERDRUKT", reason: "RISK_OFF", tone: "warning", symbol: picks[0].symbol,
      headline: `Risk-off: koopkansen onderdrukt. ${symbolLabel(picks[0].symbol)} ${formatPct(picks[0].change24h, true)} blijft alleen observatie.`,
      summary: "CHIEF ziet risk-off (BTC zwak of marktbreedte onder 30%). SCOUT noemt de kansen wel, maar onderdrukt het koopsignaal tot het regime herstelt. De paperbotregels blijven ongewijzigd.", findings });
  }
  return makeAgent("scout", now, { status: "SCANNING", verdict: "KANS", tone: "positive", symbol: picks[0].symbol,
    headline: `Kans gezien: ${symbolLabel(picks[0].symbol)} ${formatPct(picks[0].change24h, true)} met ${formatCompactEuro(picks[0].volumeQuote)} volume.`,
    summary: "SCOUT markeert alleen een kans. Een bevestigde technische setup, gezonde risicogrens en de paperbot blijven nodig.", findings });
}

function evaluateRug(ctx, now) {
  const markets = ctx.markets || [];
  const selected = ctx.selectedMarket || markets.find((m) => m.symbol === ctx.selected) || {};
  const label = symbolLabel(selected.symbol || ctx.selected);
  const flagsFor = (market, includeBook) => {
    const flags = [];
    if (!market || !isNum(market.spreadPct)) return flags;
    if (market.spreadPct > 1) flags.push("zeer wijde spread");
    else if (market.spreadPct > MAX_SPREAD_PCT) flags.push("wijde spread");
    if (isNum(market.volumeQuote) && market.volumeQuote < 100000) flags.push("dun volume");
    if (isNum(market.rangePct) && market.rangePct > 25) flags.push("zeer ruime 24u-range");
    if (market.stale) flags.push("verouderde koers");
    if (includeBook && ctx.orderBook?.available && ctx.orderBook.depth2pct < 5000) flags.push("dun orderboek");
    return flags;
  };
  const selectedFlags = flagsFor(selected, true);
  const flagged = markets.map((m) => ({ symbol: m.symbol, flags: flagsFor(m, m.symbol === selected.symbol) })).filter((row) => row.flags.length);
  const spread = isNum(selected.spreadPct) ? selected.spreadPct : null;
  const range = isNum(selected.rangePct) ? selected.rangePct : null;
  const depth = ctx.orderBook?.available ? ctx.orderBook.depth2pct : null;
  const findings = [
    { key: "spread", label: `Spread ${label}`, value: formatPct(spread), tone: spread === null ? "neutral" : spread > 1 ? "negative" : spread > MAX_SPREAD_PCT ? "warning" : "positive" },
    { key: "depth", label: "Diepte binnen 2%", value: depth === null ? "—" : formatCompactEuro(depth), tone: depth === null ? "neutral" : depth < 5000 ? "warning" : "positive" },
    { key: "range", label: "24u-range", value: formatPct(range), tone: range !== null && range > 25 ? "warning" : "neutral" },
    { key: "flagged", label: "Gewaarschuwde markten", value: `${flagged.length} van ${markets.length}`, tone: flagged.length ? "warning" : "positive" }
  ];
  if (flagged.length) {
    findings.push({ key: "flags", label: "Eerste signalen", value: flagged.slice(0, 3).map((row) => `${row.symbol}: ${row.flags[0]}`).join(" · "), tone: "warning" });
  }
  if (!selected.symbol) {
    return makeAgent("rug", now, { status: "WAITING", verdict: "GEEN_MARKT", tone: "warning", symbol: ctx.selected,
      headline: "Geen markt gekozen om op spread en diepte te controleren.", summary: "RUG wacht op een geldige EUR-markt.", findings });
  }
  if (selectedFlags.length) {
    return makeAgent("rug", now, { status: "ALERT", verdict: "LET_OP", reason: selectedFlags.join("|"), tone: "warning", symbol: selected.symbol,
      headline: `Let op: ${label} heeft ${selectedFlags.join(" en ")}.`,
      summary: "RUG controleert spread, volume, 24u-range en orderboekdiepte op waarneembare kwetsbaarheid. Dit is geen bewijs van fraude, wel een reden om voorzichtig te zijn.", findings });
  }
  if (flagged.length) {
    return makeAgent("rug", now, { status: "CHECKING", verdict: "WAARSCHUWING", tone: "warning", symbol: selected.symbol,
      headline: `${flagged.length} van ${markets.length} markten ${flagged.length === 1 ? "geeft" : "geven"} een waarschuwing; ${label} is schoon.`,
      summary: `RUG zag vooral ${flagged[0].symbol}: ${flagged[0].flags.join(", ")}. ${label} zelf heeft geen rood vlag.`, findings });
  }
  return makeAgent("rug", now, { status: "CHECKING", verdict: "SCHOON", tone: "positive", symbol: selected.symbol,
    headline: `Schoon: ${label} heeft gezonde spread, diepte en range.`,
    summary: "RUG vindt geen tekenen van dunne liquiditeit of een extreme uitschieter in de toegestane markten.", findings });
}

function evaluateWhale(ctx, now) {
  const book = ctx.orderBook || {};
  const flow = ctx.flow || {};
  const label = symbolLabel(ctx.selected);
  const coinFindings = ctx.coinTime?.botBriefs?.whale ? [{ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.whale).slice(0, 180) }] : [];
  if (!book.available) {
    return makeAgent("whale", now, { status: "WAITING", verdict: "GEEN_ORDERBOEK", tone: "warning", symbol: ctx.selected,
      headline: `Orderboek van ${label} is niet beschikbaar.`, summary: "WHALE kan nu geen bied- en laatdruk lezen. Zonder orderboek geen uitspraak over ordermuren.", findings: coinFindings });
  }
  const imbalance = isNum(book.imbalancePct) ? book.imbalancePct : 0;
  const verdict = imbalance > 10 ? "BID_HEAVY" : imbalance < -10 ? "ASK_HEAVY" : "BALANCED";
  const tone = verdict === "BID_HEAVY" ? "positive" : verdict === "ASK_HEAVY" ? "negative" : "neutral";
  const headline = verdict === "BID_HEAVY"
    ? `Kopers zwaarder: bied ${formatCompactEuro(book.bidValue)} tegen laat ${formatCompactEuro(book.askValue)}.`
    : verdict === "ASK_HEAVY"
      ? `Verkopers zwaarder: laat ${formatCompactEuro(book.askValue)} tegen bied ${formatCompactEuro(book.bidValue)}.`
      : `Orderboek in balans: bied ${formatCompactEuro(book.bidValue)} tegen laat ${formatCompactEuro(book.askValue)}.`;
  const wallSide = (book.largestBid?.value || 0) >= (book.largestAsk?.value || 0) ? "bied" : "laat";
  const wall = (book.largestBid?.value || 0) >= (book.largestAsk?.value || 0) ? book.largestBid : book.largestAsk;
  const findings = [
    { key: "imbalance", label: "Bieddruk (top 25)", value: formatPct(imbalance, true), tone },
    { key: "bid", label: "Biedwaarde", value: formatCompactEuro(book.bidValue) },
    { key: "ask", label: "Vraagwaarde", value: formatCompactEuro(book.askValue) },
    { key: "wall", label: "Grootste muur", value: wall ? `${wallSide} ${formatCompactEuro(wall.value)} @ ${formatPrice(wall.price)}` : "—" },
    { key: "flow", label: `Netto stroom (${flow.count || 0} trades)`, value: flow.available ? formatEuroSigned(flow.netFlow) : "—", tone: flow.available ? flow.netFlow >= 0 ? "positive" : "negative" : "neutral" },
    ...coinFindings
  ];
  return makeAgent("whale", now, { status: "READING", verdict, tone, symbol: ctx.selected, headline,
    summary: `WHALE leest de bovenste 25 niveaus en de laatste 30 trades van ${label}. Dit is een momentopname en geen voorspelling.`, findings });
}

function evaluateSniper(ctx, now) {
  const tech = ctx.technical || {};
  const selected = ctx.selectedMarket || {};
  const label = symbolLabel(ctx.selected);
  const coinFindings = ctx.coinTime?.botBriefs?.sniper ? [{ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.sniper).slice(0, 180) }] : [];
  const selectedDossier = dossierFor(ctx, ctx.selected);
  const dossierPatterns = patternFindingFor(ctx, ctx.selected);
  const dossierPerformance = patternPerformanceFinding(ctx, ctx.selected);
  const dossierFindings = [dossierPatterns, dossierPerformance, selectedDossier?.readout
    ? { key: "dossierlezing", label: "Muntdossier (SNIPER)", value: String(selectedDossier.readout).slice(0, 180) } : null].filter(Boolean);
  if (!tech.available) {
    return makeAgent("sniper", now, { status: "WAITING", verdict: "GEEN_KAARSEN", tone: "warning", symbol: ctx.selected,
      headline: `Onvoldoende kaarsen voor een instapcheck op ${label}.`,
      summary: "SNIPER heeft gesloten 5m-, 15m-, 1u-, 4u- en 1d-kaarsen nodig. Ontbrekende data betekent wachten, niet gokken.", findings: coinFindings });
  }
  const five = tech.fiveMinute || {};
  const hour = tech.oneHour || {};
  const volumeRatio = Math.max(isNum(five.volumeRatio) ? five.volumeRatio : 0, isNum(tech.fifteenMinute?.volumeRatio) ? tech.fifteenMinute.volumeRatio : 0);
  const missing = [];
  const missingCodes = [];
  if (!tech.aligned) { missing.push("tijdframes niet uitgelijnd"); missingCodes.push("frames"); }
  if (!tech.structure) { missing.push("geen bevestigde uitbraak of retest"); missingCodes.push("structure"); }
  if (!tech.volumeConfirmed) { missing.push("volume onder 1,5× gemiddelde"); missingCodes.push("volume"); }
  if (isNum(selected.spreadPct) && selected.spreadPct > MAX_SPREAD_PCT) { missing.push("spread boven 0,3%"); missingCodes.push("spread"); }
  if (selectedDossier?.bearish === true || selectedDossier?.emaBreak === true) {
    missing.push(selectedDossier.bearish ? "bearish patroon in het dossier" : "EMA-breuk in het dossier"); missingCodes.push("bearish");
  }
  const findings = [
    { key: "rsi", label: "5m RSI", value: formatNumber(five.rsi, 1), tone: isNum(five.rsi) && five.rsi > 72 ? "warning" : isNum(five.rsi) && five.rsi >= 50 ? "positive" : "neutral" },
    { key: "trend", label: "5m trend", value: five.bullish ? "boven EMA20 en EMA50" : "niet bevestigd", tone: five.bullish ? "positive" : "neutral" },
    { key: "hour", label: "1u boven EMA20", value: hour.available ? (hour.close > hour.ema20 ? "ja" : "nee") : "onbekend", tone: hour.available && hour.close > hour.ema20 ? "positive" : "neutral" },
    { key: "structure", label: "Structuur", value: tech.structure ? "uitbraak of retest" : "nog geen", tone: tech.structure ? "positive" : "neutral" },
    { key: "volume", label: "Volume", value: `${formatNumber(volumeRatio, 1)}× gemiddelde`, tone: tech.volumeConfirmed ? "positive" : "neutral" },
    ...dossierFindings, ...coinFindings
  ];
  if (missing.length) {
    return makeAgent("sniper", now, { status: "WAITING", verdict: "WACHTEN", reason: missingCodes.join("+") || "WACHTEN", tone: missing.length > 2 ? "neutral" : "warning", symbol: ctx.selected,
      headline: `Nog wachten: ${missing.join(", ")}.`, summary: "SNIPER wacht op vijf bevestigingen tegelijk: trend, structuur, volume, tijd en een gezonde spread. Zonder bevestiging geen instap.", findings });
  }
  return makeAgent("sniper", now, { status: "READY", verdict: "SETUP_KLAAR", tone: "positive", symbol: ctx.selected,
    headline: `Setup bevestigd in ${label}: trend, structuur en volume kloppen.`,
    summary: "SNIPER ziet een technisch bevestigde setup. De paperbot publiceert pas een koopzone als ook het netto risico-rendement minstens 1:2 is. Dit is geen order.", findings });
}

function evaluateRisk(ctx, now) {
  const governor = ctx.governor || {};
  const planner = ctx.planner || {};
  const selected = ctx.selectedMarket || {};
  const label = symbolLabel(ctx.selected);
  const blockers = [];
  const storageConfigured = ctx.storage?.configured !== false;
  const addBlocker = (code, text, step) => blockers.push({ code, text, step });
  if (!ctx.ledgerReadOk) addBlocker("register_onleesbaar", "papierregister niet leesbaar",
    storageConfigured
      ? "Het papierregister is tijdelijk niet leesbaar. Controleer de opslagkoppeling en het dagbudget; RISK deblokkeert zodra het register weer leesbaar is."
      : "Koppel Upstash Redis in Vercel (UPSTASH_REDIS_REST_URL en UPSTASH_REDIS_REST_TOKEN). Zonder leesbaar papierregister blijft RISK blokkeren.");
  if (ctx.ledger?.paused) addBlocker("paper_gepauzeerd", "paperproef staat gepauzeerd",
    "De paperproef staat gepauzeerd. Een nieuwe fictieve instap kan pas weer als de proef loopt.");
  if (governor.allowed === false) {
    const reasons = { daily_loss_limit: "dagverliesgrens bereikt", total_loss_limit: "totaalverliesgrens bereikt", max_positions: "maximaal aantal posities bereikt" };
    const steps = {
      daily_loss_limit: "De dagverliesgrens is bereikt. RISK opent pas weer als de dagelijkse telling onder de grens zakt.",
      total_loss_limit: "De totale verliesgrens is bereikt. Alleen een nieuwe paperproef heft deze blokkade op.",
      max_positions: "Het maximale aantal posities is open. Wacht tot EXIT of de paperbot de open positie sluit."
    };
    addBlocker(governor.reason || "risicogrens", reasons[governor.reason] || "risicogrens bereikt",
      steps[governor.reason] || "Wacht tot de risicogrens weer ruimte geeft.");
  }
  if (!planner.ready) {
    const streak = Number.isFinite(planner.streak) ? planner.streak : 0;
    const step = planner.verdict === "no_delivery" || planner.lastAt === null || planner.lastAt === undefined
      ? "Er is nog geen vertrouwde minuutoproep. Controleer de minuutplanner (cron-job.org of Cloudflare Worker)."
      : streak < 6
        ? `Nog ${6 - streak} vertrouwde minuutoproep${6 - streak === 1 ? "" : "en"} nodig; de planner heeft er ${streak} van 6.`
        : "De laatste vertrouwde minuutoproep is te oud. Controleer of de minuutplanner nog loopt.";
    addBlocker("planner_niet_klaar", "minuutplanner nog niet klaar", step);
  }
  if (isNum(selected.spreadPct) && selected.spreadPct > MAX_SPREAD_PCT) addBlocker("spread_te_wijd", `spread van ${label} te wijd (${formatPct(selected.spreadPct)})`,
    `Kies een markt met spread onder 0,3% of wacht tot de spread van ${label} daalt (nu ${formatPct(selected.spreadPct)}).`);
  const dailyPct = isNum(governor.dailyLoss) ? governor.dailyLoss * 100 : null;
  const totalPct = isNum(governor.totalLoss) ? governor.totalLoss * 100 : null;
  const rules = governor.rules || {};
  const findings = [
    { key: "daily", label: "Dagverlies", value: dailyPct === null ? "—" : `${formatPct(dailyPct)} van max ${formatPct(isNum(rules.maxDailyLoss) ? rules.maxDailyLoss * 100 : null)}`, tone: governor.checks?.dailyLoss === false ? "negative" : "positive" },
    { key: "total", label: "Totaalverlies", value: totalPct === null ? "—" : `${formatPct(totalPct)} van max ${formatPct(isNum(rules.maxTotalLoss) ? rules.maxTotalLoss * 100 : null)}`, tone: governor.checks?.totalLoss === false ? "negative" : "positive" },
    { key: "positions", label: "Open posities", value: isNum(rules.maxPositions) ? `${governor.openPositions || 0} van max ${rules.maxPositions}` : "—", tone: governor.checks?.maxPositions === false ? "negative" : "positive" },
    { key: "planner", label: "Minuutplanner", value: planner.ready ? plannerLabel(planner) : `${plannerLabel(planner)} (${Number.isFinite(planner.streak) ? planner.streak : 0}/6)`, tone: planner.ready ? "positive" : "warning" },
    { key: "spread", label: `Spread ${label}`, value: formatPct(selected.spreadPct), tone: isNum(selected.spreadPct) && selected.spreadPct > MAX_SPREAD_PCT ? "warning" : "positive" }
  ];
  if (ctx.entryGuard?.summary) findings.push({ key: "concentratie", label: "Concentratierem", value: String(ctx.entryGuard.summary).slice(0, 180), tone: ctx.entryGuard.allowed === false ? "warning" : "positive" });
  if (ctx.paperValidation?.summary) findings.push({ key: "proefhandel", label: "Proefhandel-controle", value: String(ctx.paperValidation.summary).slice(0, 180) });
  if (blockers.length) {
    return makeAgent("risk", now, { status: "VETO", verdict: "VETO", reason: blockers.map((blocker) => blocker.code).join("+"), tone: "warning", symbol: ctx.selected,
      headline: `Nieuwe instap geblokkeerd: ${blockers[0].text}${blockers.length > 1 ? ` (+${blockers.length - 1} meer)` : ""}.`,
      summary: "RISK is streng: zonder leesbaar papierregister, gezonde minuutplanner, gezonde spread en binnen de verliesgrenzen geen nieuwe fictieve instap. Deze bot plaatst zelf geen order.",
      findings, nextSteps: blockers.map((blocker) => blocker.step).slice(0, 4) });
  }
  return makeAgent("risk", now, { status: "OK", verdict: "BINNEN_GRENS", tone: "positive", symbol: ctx.selected,
    headline: `Binnen grenzen: ${governor.openPositions || 0} van ${rules.maxPositions ?? 1} posities, dagverlies ${formatPct(dailyPct ?? 0)}.`,
    summary: "RISK ziet geen blokkade voor een nieuwe fictieve instap. De paperbot en zijn eigen controle blijven de enige beslisser.", findings });
}

function evaluateExit(ctx, now) {
  const portfolio = ctx.portfolio || {};
  const position = portfolio.position;
  const pending = portfolio.pending;
  const paperFindings = ctx.paperValidation?.summary ? [{ key: "proefhandel", label: "Proefhandel-controle", value: String(ctx.paperValidation.summary).slice(0, 180) }] : [];
  if (position) {
    const label = symbolLabel(position.symbol);
    const mark = position.mark;
    const remainingHours = isNum(position.openedAt) ? Math.max(0, 72 - (now - position.openedAt) / 3600000) : null;
    const positionDossier = dossierFor(ctx, position.symbol);
    const bearish = positionDossier?.bearish === true || positionDossier?.emaBreak === true || positionDossier?.patterns?.includes("bearishEngulfing") === true;
    const inProfit = isNum(position.openPnlPct) && position.openPnlPct > 0;
    const patternFindings = [patternFindingFor(ctx, position.symbol, "Patronen positie"), patternPerformanceFinding(ctx, position.symbol)].filter(Boolean);
    const findings = [
      { key: "entry", label: "Instap", value: formatEuro(position.entry) },
      { key: "stop", label: "Stop", value: formatEuro(position.stop), tone: "warning" },
      { key: "target", label: "Doel", value: formatEuro(position.target), tone: "positive" },
      { key: "mark", label: "Huidige biedprijs", value: mark === null ? "—" : formatEuro(mark) },
      { key: "pnl", label: "Open resultaat", value: isNum(position.openPnlPct) ? formatPct(position.openPnlPct, true) : "—", tone: isNum(position.openPnlPct) ? position.openPnlPct >= 0 ? "positive" : "negative" : "neutral" },
      { key: "time", label: "Resterende tijd", value: remainingHours === null ? "—" : `${formatNumber(remainingHours, 1)} uur` },
      ...patternFindings,
      ...paperFindings
    ];
    if (mark === null) {
      return makeAgent("exit", now, { status: "WAITING", verdict: "GEEN_KOERS", tone: "warning", symbol: position.symbol,
        headline: `${label}: nog geen biedprijs om de uitstap te bewaken.`, summary: "EXIT wacht op een geldige biedprijs. De paperbot gebruikt alleen verse koersen en sluit nooit op een oude prijs.", findings });
    }
    if (mark <= position.stop) {
      return makeAgent("exit", now, { status: "ALERT", verdict: "STOP_ZONE", tone: "negative", symbol: position.symbol,
        headline: `${label}: biedprijs ${formatEuro(mark)} ligt op of onder de stop ${formatEuro(position.stop)}.`, summary: "EXIT meldt de stopzone. De paperbot sluit de fictieve positie volgens de vaste regel; deze bot plaatst zelf niets.", findings });
    }
    if (mark >= position.target) {
      return makeAgent("exit", now, { status: "TARGET", verdict: "DOEL_BEREIKT", tone: "positive", symbol: position.symbol,
        headline: `${label}: biedprijs ${formatEuro(mark)} heeft het doel ${formatEuro(position.target)} bereikt.`, summary: "EXIT meldt het winstdoel. De paperbot neemt de fictieve winst volgens de vaste regel; deze bot plaatst zelf niets.", findings });
    }
    const aboveStop = (mark / position.stop - 1) * 100;
    if (bearish && inProfit) {
      return makeAgent("exit", now, { status: "WATCHING", verdict: "TRENDBRAAK", tone: "warning", symbol: position.symbol,
        headline: `${label}: winst ${formatPct(position.openPnlPct, true)} onder druk door ${positionDossier?.bearish ? "bearish patroon" : "EMA-breuk"}; overweeg winstbescherming.`,
        summary: "EXIT ziet een bearish patroon of EMA-breuk terwijl de fictieve positie in de winst staat. Dit is een verkoopadvies aan REGIE; de paperbot sluit alleen volgens zijn vaste uitstapregel (stop, doel of 72 uur).", findings });
    }
    return makeAgent("exit", now, { status: "WATCHING", verdict: "BEWAKEN", symbol: position.symbol,
      headline: `${label}: ${formatPct(aboveStop)} boven stop${remainingHours === null ? "" : `, ${formatNumber(remainingHours, 1)} uur tot de tijdslimiet`}.`,
      summary: "EXIT bewaakt de open fictieve positie: harde stop, winstdoel en maximaal 72 uur. De paperbot blijft de enige beslisser.", findings });
  }
  if (pending) {
    const label = symbolLabel(pending.symbol);
    const remainingMinutes = isNum(pending.expiresAt) ? Math.max(0, (pending.expiresAt - now) / 60000) : null;
    const low = isNum(pending.entryLow) ? pending.entryLow : pending.entry;
    const findings = [
      { key: "zone", label: "Koopzone", value: `${formatEuro(low)} – ${formatEuro(pending.entry)}` },
      { key: "stop", label: "Stop", value: formatEuro(pending.stop) },
      { key: "target", label: "Doel", value: formatEuro(pending.target) },
      { key: "expiry", label: "Resterende geldigheid", value: remainingMinutes === null ? "—" : `${formatNumber(remainingMinutes, 0)} min` },
      ...paperFindings
    ];
    return makeAgent("exit", now, { status: "WATCHING", verdict: "KOOPZONE", tone: "warning", symbol: pending.symbol,
      headline: `${label}: koopzone ${formatEuro(low)} – ${formatEuro(pending.entry)} wacht op instap.`,
      summary: "EXIT bewaakt de geldigheid van de koopzone. Alleen de paperbot opent de positie als de zone echt wordt geraakt.", findings });
  }
  return makeAgent("exit", now, { status: "IDLE", verdict: "GEEN_POSITIE", symbol: ctx.selected,
    headline: "Geen open positie; niets te bewaken.",
    summary: "EXIT kijkt alleen naar een open fictieve positie of actieve koopzone. Er is er nu geen. De regels blijven klaar: stop, doel of 72 uur.",
    findings: [
      { key: "position", label: "Open positie", value: "geen" },
      { key: "pending", label: "Koopzone", value: "geen" },
      { key: "rule", label: "Uitstapregel", value: "stop, doel of 72 uur" },
      ...paperFindings
    ] });
}

function evaluateShill(ctx, now) {
  const markets = ctx.markets || [];
  const selected = ctx.selectedMarket || {};
  const label = symbolLabel(ctx.selected);
  const withChange = markets.filter((m) => isNum(m.change24h));
  const gainer = [...withChange].sort((a, b) => b.change24h - a.change24h)[0] || null;
  const loser = [...withChange].sort((a, b) => a.change24h - b.change24h)[0] || null;
  const hot = withChange.filter((m) => m.change24h >= 8).sort((a, b) => b.change24h - a.change24h);
  const rsi = ctx.technical?.fiveMinute?.rsi;
  const selectedHot = isNum(selected.change24h) && selected.change24h >= 8;
  const unusualRange = isNum(selected.rangePct) && selected.rangePct >= 25 && isNum(selected.change24h) && selected.change24h > 5;
  const overbought = isNum(rsi) && rsi > 75;
  const findings = [
    { key: "gainer", label: "Grootste stijger", value: gainer ? `${symbolLabel(gainer.symbol)} ${formatPct(gainer.change24h, true)}` : "—", tone: gainer && gainer.change24h >= 8 ? "warning" : "neutral" },
    { key: "loser", label: "Grootste daler", value: loser ? `${symbolLabel(loser.symbol)} ${formatPct(loser.change24h, true)}` : "—", tone: loser && loser.change24h <= -8 ? "negative" : "neutral" },
    { key: "hot", label: "Stijgers van 8% of meer", value: `${hot.length} van ${markets.length}`, tone: hot.length ? "warning" : "positive" },
    { key: "selected", label: `${label} 24 uur`, value: formatPct(selected.change24h, true), tone: isNum(selected.change24h) && selected.change24h >= 8 ? "warning" : "neutral" },
    { key: "rsi", label: `${label} 5m RSI`, value: formatNumber(rsi, 1), tone: overbought ? "warning" : "neutral" }
  ];
  if (ctx.coinTime?.botBriefs?.shill) findings.push({ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.shill).slice(0, 180) });
  if (!withChange.length) {
    return makeAgent("shill", now, { status: "WAITING", verdict: "GEEN_DATA", tone: "warning", symbol: ctx.selected,
      headline: "Geen 24u-koersen om op hype te controleren.", summary: "SHILL wacht op marktdata.", findings });
  }
  const hype = selectedHot || unusualRange || overbought || hot.length > 0;
  if (hype) {
    const reason = selectedHot
      ? `${label} staat ${formatPct(selected.change24h, true)} in 24 uur`
      : unusualRange
        ? `${label} heeft een 24u-range van ${formatPct(selected.rangePct)}`
        : overbought
          ? `${label} heeft een 5m RSI van ${formatNumber(rsi, 1)}`
          : `${hot.length} munt${hot.length === 1 ? " staat" : "en staan"} 8% of meer hoger`;
    return makeAgent("shill", now, { status: "HYPE_ALERT", verdict: "HYPE_ALERT", reason: selectedHot ? "HYPE_SELECTED" : unusualRange ? "HYPE_RANGE" : overbought ? "HYPE_RSI" : "HYPE_MARKET", tone: "warning", symbol: selectedHot || unusualRange || overbought ? ctx.selected : hot[0].symbol,
      headline: `Hype-alarm: ${reason}. Niet najagen.`,
      summary: "SHILL is luid en sceptisch: een snelle stijging is geen koopreden. De paperregels blokkeren verticale sprongen vanaf +8% en jagen nooit op een overdreven koers.", findings });
  }
  return makeAgent("shill", now, { status: "CALM", verdict: "GEEN_HYPE", tone: "positive", symbol: ctx.selected,
    headline: `Geen hype: grootste stijger ${symbolLabel(gainer.symbol)} ${formatPct(gainer.change24h, true)}, binnen de norm.`,
    summary: "SHILL ziet geen overdreven beweging om voor te waarschuwen. Rustig blijven is nu het juiste signaal.", findings });
}

function evaluateSignal(ctx, now) {
  const signalCtx = ctx.signals || {};
  const inbox = signalCtx.inbox || {};
  const audit = signalCtx.audit || { ok: true, entries: 0, brokenAt: null };
  const signals = Array.isArray(inbox.signals) ? inbox.signals : [];
  const findings = [
    { key: "webhook", label: "Webhook", value: signalCtx.configured ? "actief" : "uit", tone: signalCtx.configured ? "positive" : "neutral" },
    { key: "audit", label: "Logboekcontrole", value: audit.ok ? "ok" : `gebroken bij regel ${audit.brokenAt}`, tone: audit.ok ? "positive" : "negative" },
    { key: "inbox", label: "Signalen in inbox", value: `${signals.length}`, tone: signals.length ? "warning" : "neutral" },
    { key: "policy", label: "Actiebeleid", value: "alleen WATCH of NO_ACTION" }
  ];
  if (ctx.coinTime?.botBriefs?.signal) findings.push({ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.signal).slice(0, 180) });
  if (!signalCtx.configured) {
    return makeAgent("signal", now, { status: "IDLE", verdict: "WEBHOOK_UIT", symbol: ctx.selected,
      headline: "Webhook staat uit; geen externe signalen.",
      summary: "SIGNAL luistert naar POST /api/signal. Zonder SIGNAL_WEBHOOK_SECRET blijft de webhook dicht en verandert er niets aan het papierregister.", findings });
  }
  if (signalCtx.readOk === false) {
    return makeAgent("signal", now, { status: "WAITING", verdict: "INBOX_NIET_LEESBAAR", tone: "warning", symbol: ctx.selected,
      headline: "Signaleninbox niet leesbaar; externe signalen niet gecontroleerd.",
      summary: "SIGNAL kan de opgeslagen inbox nu niet lezen. De webhook is wel ingesteld, maar zonder leesbare inbox geeft SIGNAL geen oordeel over signalen.",
      findings: [
        { key: "webhook", label: "Webhook", value: "actief", tone: "positive" },
        { key: "audit", label: "Logboekcontrole", value: "niet gecontroleerd", tone: "warning" },
        { key: "inbox", label: "Signalen in inbox", value: "niet leesbaar", tone: "warning" },
        { key: "policy", label: "Actiebeleid", value: "alleen WATCH of NO_ACTION" }
      ] });
  }
  if (!audit.ok) {
    return makeAgent("signal", now, { status: "ALERT", verdict: "KETEN_GEBROKEN", tone: "negative", symbol: ctx.selected,
      headline: `Logboekcontrole mislukt: de hash-keten is gebroken bij regel ${audit.brokenAt}.`,
      summary: "SIGNAL vertrouwt de inbox niet. Controleer het externe signalenlogboek voordat je een signaal gebruikt. Deze bot plaatst geen order.", findings });
  }
  if (!signals.length) {
    return makeAgent("signal", now, { status: "LISTENING", verdict: "GEEN_SIGNALEN", symbol: ctx.selected,
      headline: "Webhook actief; nog geen externe signalen ontvangen.",
      summary: "SIGNAL staat klaar. Elk geaccepteerd signaal blijft observatie met actie WATCH; er volgt nooit automatisch een order.", findings });
  }
  const latest = signals[signals.length - 1];
  const statusText = latest.status === "ACCEPTED" ? "geaccepteerd" : `geweigerd (${latest.reason || "onbekend"})`;
  const latestReason = `${latest.status}:${latest.event_id || latest.strategy || ""}:${latest.direction || ""}`;
  findings.push({ key: "latest", label: "Laatste signaal", value: `${latest.symbol || "—"} ${latest.direction || ""} via ${latest.strategy || "onbekend"}`.trim(), tone: latest.status === "ACCEPTED" ? "warning" : "neutral" });
  findings.push({ key: "latestStatus", label: "Beoordeling", value: statusText, tone: latest.status === "ACCEPTED" ? "warning" : "neutral" });
  return makeAgent("signal", now, { status: "WATCHING", verdict: latest.status === "ACCEPTED" ? "WATCH" : "GEWEIGERD", reason: latestReason, tone: latest.status === "ACCEPTED" ? "warning" : "neutral",
    symbol: latest.symbol || ctx.selected,
    headline: `Laatste signaal: ${latest.symbol || "—"} ${latest.direction || ""} via ${latest.strategy || "onbekend"} → ${latest.action || "NO_ACTION"}.`,
    summary: "Een extern signaal blijft observatie: de actie is altijd WATCH of NO_ACTION en raakt het papierregister niet. SIGNAL controleert alleen of het logboek intact is.", findings });
}

function evaluateJournal(ctx, now) {
  const portfolio = ctx.portfolio || {};
  const report = ctx.strategyReport || null;
  const funnel = report?.funnel || {};
  const trials = report?.experiment?.trialsTotal;
  const entries = Array.isArray(ctx.journal?.entries) ? ctx.journal.entries.length : 0;
  const findings = [
    { key: "trades", label: "Papertrades", value: `${portfolio.closedTrades || 0} (${portfolio.wins || 0} winst / ${portfolio.losses || 0} verlies)`, tone: "neutral" },
    { key: "result", label: "Gerealiseerd resultaat", value: formatEuroSigned(portfolio.realized), tone: isNum(portfolio.realized) ? portfolio.realized >= 0 ? "positive" : "negative" : "neutral" },
    { key: "trials", label: "Onderzoeksproeven", value: isNum(trials) ? decimals(trials, 0) : "geen run" },
    { key: "gate", label: "Strategie-gate", value: report?.series ? `${funnel.kept || 0} KEEP / ${funnel.review || 0} REVIEW / ${funnel.rejected || 0} REJECT` : "—" },
    { key: "holdout", label: "Holdout", value: report?.holdout ? `${report.holdout.examined || 0} strategieën` : "—" },
    { key: "journal", label: "Journaalregels", value: `${entries}` }
  ];
  if (ctx.coinTime?.botBriefs?.journal) findings.push({ key: "munt-tijd", label: "Munt-tijdanalyse", value: String(ctx.coinTime.botBriefs.journal).slice(0, 180) });
  if (ctx.paperValidation?.summary) findings.push({ key: "proefhandel", label: "Proefhandel-controle", value: String(ctx.paperValidation.summary).slice(0, 180) });
  const headline = report?.generatedAt
    ? `Journaal actief: ${portfolio.closedTrades || 0} papertrades en ${isNum(trials) ? decimals(trials, 0) : "0"} proeven vastgelegd.`
    : `Journaal actief: ${portfolio.closedTrades || 0} papertrades vastgelegd; nog geen strategie-run.`;
  return makeAgent("journal", now, { status: "RECORDING", verdict: "VASTGELEGD", symbol: ctx.selected, headline,
    summary: "JOURNAL legt vast wat de andere bots vinden en wat het onderzoek heeft getest. Alleen observatie: geen order en geen wijziging aan het papierregister.", findings });
}

export function evaluateAgents(ctx) {
  const now = ctx.now || Date.now();
  const checks = { chief: evaluateChief, scout: evaluateScout, rug: evaluateRug, whale: evaluateWhale, sniper: evaluateSniper,
    risk: evaluateRisk, exit: evaluateExit, shill: evaluateShill, signal: evaluateSignal, journal: evaluateJournal };
  const agents = AGENTS.map((agent) => checks[agent.id](ctx, now));
  // Het muntdossier van SNIPER is een gedeelde briefing: elke bot krijgt de
  // korte samenvatting van alle geanalyseerde munten als observatie. Het
  // oordeel en de paperbotregels veranderen daardoor niet.
  const briefs = ctx.coinDossiers?.botBriefs || {};
  const packets = ctx.coinDossiers?.botEvidencePackets || {};
  for (const agent of agents) {
    const brief = briefs[agent.id];
    if (brief) agent.findings.push({ key: "muntdossier", label: "Muntdossier (SNIPER)", value: String(brief).slice(0, 180) });
    const packet = packets[agent.id];
    if (packet) {
      agent.findings.push({ key: "patroonbewijs", label: "Patroonbewijs (versie · tijd · dekking)",
        value: String(packet.text || "").slice(0, 200), tone: packet.tone === "warning" ? "warning" : packet.tone === "positive" ? "positive" : "neutral" });
      agent.evidencePacket = { version: packet.version, packetId: packet.packetId || null,
        patternVersion: packet.patternVersion || null, asOf: packet.asOf || null,
        coveragePct: packet.coveragePct ?? null, neutral: packet.neutral === true, tone: packet.tone || "neutral",
        criterion: packet.criterion || null, focusSymbol: packet.focusSymbol || null,
        evidenceState: packet.evidenceState || null, support: packet.support === true,
        contra: packet.contra === true, noEvidence: packet.noEvidence === true,
        tagId: packet.group?.tagId || null, label: packet.group?.label || null, status: packet.group?.status || packet.status || null,
        decision: packet.decision || null, reference: packet.reference || null,
        shortText: packet.shortText || null, text: packet.text || "" };
    }
  }
  return agents;
}

// The desk heading shows the most urgent speaker, not the newest price tick.
export function buildSpotlight(agents) {
  const byId = new Map((agents || []).map((agent) => [agent.id, agent]));
  const pick = (id, when = () => false) => { const agent = byId.get(id); return agent && when(agent) ? agent : null; };
  const chosen = pick("risk", (a) => a.status === "VETO") || pick("exit", (a) => ["ALERT", "TARGET"].includes(a.status)) ||
    pick("rug", (a) => a.status === "ALERT") || pick("shill", (a) => a.status === "HYPE_ALERT") ||
    pick("signal", (a) => a.verdict === "KETEN_GEBROKEN") || pick("sniper", (a) => a.status === "READY") ||
    pick("scout", (a) => a.verdict === "KANS") || pick("whale") || pick("chief") || byId.get((agents || [])[0]?.id) || null;
  return chosen ? { id: chosen.id, name: chosen.name, color: chosen.color, status: chosen.status, headline: chosen.headline, at: chosen.at } : null;
}

// Hash-chained style journal: keep one compact ring buffer of bot findings in
// Redis (`sources/agent-journal`). Only transitions add a line, so a calm market
// does not write on every poll.
export function normalizeJournal(value) {
  if (!value || typeof value !== "object") return { version: 1, updatedAt: null, entries: [], last: {}, recent: {} };
  const recent = {};
  for (const [key, at] of Object.entries(value.recent && typeof value.recent === "object" ? value.recent : {})) {
    if (isNum(at)) recent[key] = at;
  }
  return {
    version: 1,
    updatedAt: isNum(value.updatedAt) ? value.updatedAt : null,
    entries: Array.isArray(value.entries) ? value.entries.filter((entry) => entry && typeof entry.text === "string").slice(-JOURNAL_MAX_ENTRIES) : [],
    last: value.last && typeof value.last === "object" ? { ...value.last } : {},
    recent
  };
}

// One compact line of evidence belongs to each decision, separate from the
// headline, so the log keeps the numbers even when the headline changes later.
function journalEvidence(findings) {
  return (Array.isArray(findings) ? findings : []).slice(0, 4)
    .map((finding) => `${finding.label}: ${finding.value}`).join(" · ").slice(0, 240);
}

// Only a real decision change adds a line: verdict, status, symbol and a
// price-free reason. A changed headline with new prices is not a new decision.
export function updateJournal(previous, agents, now) {
  const base = normalizeJournal(previous);
  const entries = [...base.entries];
  const last = { ...base.last };
  const recent = {};
  for (const [key, at] of Object.entries(base.recent)) if (now - at <= 24 * 3600000) recent[key] = at;
  const changes = [];
  for (const agent of agents || []) {
    const key = [agent.verdict, agent.status, agent.symbol || "", agent.reason || agent.verdict].join("|");
    if (last[agent.id]?.key === key) continue;
    const fullKey = `${agent.id}|${key}`;
    if (isNum(recent[fullKey]) && now - recent[fullKey] < JOURNAL_REPEAT_COOLDOWN_MS) continue;
    const packet = agent.evidencePacket || null;
    const baseEvidence = journalEvidence(agent.findings);
    const packetText = packet ? `Patroonbewijs ${packet.patternVersion || "onbekend"}: ${packet.shortText || "geen bewijs"}` : "";
    const entry = {
      at: now, agentId: agent.id, name: agent.name, color: agent.color, text: agent.headline,
      kind: agent.verdict, reason: agent.reason || agent.verdict, symbol: agent.symbol || null,
      evidence: [baseEvidence, packetText].filter(Boolean).join(" · ").slice(0, 240),
      packetId: packet?.packetId || null,
      patternEvidence: packet
    };
    entries.push(entry);
    changes.push(entry);
    recent[fullKey] = now;
    last[agent.id] = { key, at: now, verdict: agent.verdict, reason: agent.reason || agent.verdict };
  }
  const keptRecent = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, JOURNAL_RECENT_MAX);
  const journal = {
    version: 1, updatedAt: changes.length ? now : base.updatedAt,
    entries: entries.slice(-JOURNAL_MAX_ENTRIES), last, recent: Object.fromEntries(keptRecent)
  };
  return { journal, changes, changed: changes.length > 0 };
}
