// REGIE: de alleen-lezen handelsadviseur. Trekt alle informatie van de tien
// bots, het orderboek, de marktdata en het papierregister naar zich toe en
// rangschikt koop- en verkoopadviezen. REGIE plaatst zelf geen echte order en
// wijzigt het papierregister niet; de paperbot blijft de enige beslisser.
import { MAX_SPREAD_PCT } from "./config.js";
import { sideMap, stanceCounts } from "./stances.js";
import { applyDataTrustToAdvice } from "./data-trust.js";
import { REGIE_MAX_POSITIONS } from "./regie-portfolio.js";

export const ADVISOR = Object.freeze({
  id: "regie", name: "REGIE", role: "Handelsadviseur", color: "#f472b6",
  character: "Rustig en beslist. Weegt alle botinformatie, kiest de sterkste koop- en verkoopadviezen en oefent die fictief in de REGIE-proefportefeuille."
});

export const ADVICE_LOG_MAX_POINTS = 60;
export const ADVICE_LOG_MAX_AGE_MS = 7 * 24 * 3600000;
export const ADVICE_REPEAT_COOLDOWN_MS = 10 * 60 * 1000;
const INDICATIVE_STOP_PCT = 0.009;
const INDICATIVE_TARGET_PCT = 0.05;

const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const pctOrDash = (value) => isNum(value) ? `${value > 0 ? "+" : ""}${value.toFixed(2)}%` : "—";
const priceFmt = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 });
const fmtPrice = (value) => isNum(value) ? priceFmt.format(value) : "—";
const lowerFirst = (text) => { const value = String(text || "").trim(); return /^[A-Z][a-z]/.test(value) ? value.charAt(0).toLowerCase() + value.slice(1) : value; };
const AGENT_FIX = Object.freeze({
  rug: "Kies een markt met voldoende diepte en een spread onder 0,3%.",
  shill: "Wacht tot de hype en oververhitting afnemen.",
  whale: "Wacht op meer bieddruk in het orderboek.",
  chief: "Wacht op een risk-on marktregime.",
  exit: "Volg de paperbot; de vaste uitstapregel sluit de positie.",
  signal: "Controleer het externe signalenlogboek."
});
const AGENT_BLOCK_LABEL = Object.freeze({
  rug: "RUG waarschuwt", shill: "SHILL waarschuwt voor hype", whale: "WHALE ziet laatdruk",
  chief: "CHIEF ziet risk-off", exit: "EXIT meldt grens", signal: "SIGNAL waarschuwt"
});

// Vergelijkt het advies met wat de paperbot nu echt doet. De paperbot blijft de
// enige beslisser; dit is uitleg, geen extra signaal.
function paperbotComparison(row, { portfolio, focusSymbol, isCandidate }) {
  const position = portfolio?.position || null;
  const pending = portfolio?.pending || null;
  const pendingHere = Boolean(pending && pending.symbol === row.symbol);
  const positionHere = Boolean(position && position.symbol === row.symbol);
  let label = "Geen koopzone";
  let text = "Paperbot heeft geen open positie en geen actieve koopzone; hij publiceert pas na een bevestigde setup volgens zijn vaste regels.";
  if (position) { label = "Open positie"; text = `Paperbot heeft een open fictieve positie in ${position.symbol}/EUR; EXIT bewaakt stop, doel en 72 uur.`; }
  else if (pending) { label = "Koopzone actief"; text = `Paperbot wacht op ${pending.symbol}/EUR in de koopzone €${fmtPrice(pending.entryLow)}–€${fmtPrice(pending.entry)}; bij raken volgt een fictieve koop.`; }
  let differs = false, reason = null;
  if (isCandidate) {
    label = "Buiten gekozen markt";
    text = `Paperbot handelt alleen op de gekozen markt${focusSymbol ? ` ${focusSymbol}/EUR` : ""}; deze SCOUT-kandidaat valt buiten zijn koopzone.`;
  } else if (row.side === "sell") {
    if (row.advice === "VERKOOP") text = "Paperbot sluit de positie via de vaste uitstapregel (stop, doel, trendbreuk of 72 uur).";
    else if (row.advice === "AANHOUDEN") text = "Paperbot houdt de positie aan; EXIT bewaakt stop, doel en 72 uur.";
    else text = "Paperbot wacht op een verse biedprijs voordat EXIT iets doet.";
  } else if (positionHere) {
    // WACHT-rij terwijl de paperbot deze markt al bezit: eens, geen tweede koop.
  } else if (row.advice === "KOOP") {
    if (position) {
      differs = true;
      reason = `REGIE ziet een koopadvies in ${row.symbol}/EUR, maar de paperbot heeft al een open positie in ${position.symbol}/EUR.`;
    } else if (pending && !pendingHere) {
      differs = true;
      reason = `REGIE ziet een koopadvies in ${row.symbol}/EUR, maar de paperbot wacht al op een koopzone in ${pending.symbol}/EUR.`;
    } else if (!pendingHere) {
      differs = true;
      reason = "REGIE ziet een koopadvies, maar de paperbot heeft nog geen koopzone vrijgegeven.";
    } else {
      text = `Paperbot heeft de koopzone al klaar: ${row.symbol}/EUR tussen €${fmtPrice(pending.entryLow)} en €${fmtPrice(pending.entry)}; bij raken volgt een fictieve koop.`;
    }
  } else if (pendingHere && ["GEBLOKKEERD", "WACHT", "KOOPKANDIDAAT"].includes(row.advice)) {
    differs = true;
    reason = `REGIE geeft ${row.advice}, maar de paperbot heeft al een actieve koopzone in ${row.symbol}/EUR.`;
  } else if (row.advice === "KOOPKANDIDAAT" && (position || pending)) {
    const held = position || pending;
    differs = true;
    reason = `REGIE ziet een koopkandidaat in ${row.symbol}/EUR, maar de paperbot is al bezet door ${held.symbol}/EUR.`;
  }
  return { label, text, differs, basis: "paperregister", ...(reason ? { reason } : {}) };
}

// Eerste blokkade die een nieuwe instap tegenhoudt, met de eerstvolgende stap.
function buyBlocker({ byId, consensus, sides, advice, reason }) {
  const signal = byId.get("signal"), risk = byId.get("risk"), sniper = byId.get("sniper");
  if (signal?.verdict === "KETEN_GEBROKEN") {
    return { code: "signaal-keten", label: "Signaalketen gebroken", detail: signal.headline || "De hash-keten van het signalenlogboek is gebroken.",
      fix: "Controleer het externe signalenlogboek voordat je een signaal gebruikt." };
  }
  if (risk?.status === "VETO") {
    return { code: "risk-veto", label: "RISK blokkeert", detail: risk.headline || "RISK blokkeert een nieuwe fictieve instap.",
      fix: risk.nextSteps?.[0] || "Herstel de blokkade van RISK." };
  }
  for (const id of ["rug", "shill", "whale", "chief", "exit", "signal"]) {
    const agent = byId.get(id), stance = sides.get(id);
    if (!agent || !["block", "caution"].includes(stance)) continue;
    return { code: `${id}-${stance}`, label: AGENT_BLOCK_LABEL[id] || `${agent.name} waarschuwt`,
      detail: agent.headline || agent.summary || "", fix: agent.nextSteps?.[0] || AGENT_FIX[id] || "Wacht tot dit bezwaar is opgelost." };
  }
  if (sniper && sniper.status !== "READY") {
    return { code: "setup-niet-bevestigd", label: "Setup nog niet bevestigd", detail: sniper.headline || consensus?.summary || "",
      fix: "Wacht tot SNIPER trend, structuur en volume bevestigt." };
  }
  if (consensus?.verdict !== "CONFIRMED") {
    return { code: "geen-bevestigde-setup", label: "Geen bevestigde instap", detail: consensus?.title || reason || "",
      fix: consensus?.nextStep || "Wacht op een schonere combinatie van botstempels." };
  }
  if (advice === "GEBLOKKEERD") {
    return { code: "blokkade", label: "Blokkade actief", detail: consensus?.summary || reason || "",
      fix: risk?.nextSteps?.[0] || consensus?.nextStep || "Herstel de blokkade." };
  }
  return null;
}

function enrichRow(row, { portfolio, focusSymbol, byId, consensus, sides }) {
  const isCandidate = row.evidence === "SCOUT-onderzoek";
  const paperbot = paperbotComparison(row, { portfolio, focusSymbol, isCandidate });
  let blocker = null, needs = "";
  if (isCandidate) {
    const missing = Array.isArray(row.missing) ? row.missing : [];
    blocker = row.advice === "KOOPKANDIDAAT"
      ? { code: "tiende-botcontrole", label: "Tiende-botcontrole ontbreekt",
        detail: "SCOUT-onderzoek is compleet, maar SNIPER, RISK, RUG en SHILL hebben deze markt nog niet bevestigd.",
        fix: "Kies deze markt om de volledige controle van de tien bots te laten lopen." }
      : { code: "onderzoek-onvolledig", label: "SCOUT-onderzoek nog niet klaar",
        detail: missing.length ? `Ontbreekt nog: ${missing.join(", ")}.` : "De SCOUT-controle is nog niet volledig.",
        fix: "Kies deze markt om de volledige controle van de tien bots te laten lopen." };
    needs = `Eerst nodig: kies ${row.symbol}/EUR als gekozen markt voor de volledige tiende-botcontrole.`;
  } else if (row.side === "sell") {
    if (row.advice === "VERKOOP") needs = "Eerst nodig: de paperbot sluit de positie via de vaste uitstapregel (stop, doel, trendbreuk of 72 uur).";
    else if (row.advice === "AANHOUDEN") needs = "Eerst nodig: EXIT blijft stop, doel en 72 uur bewaken; de paperbot houdt de positie aan.";
    else {
      blocker = { code: "geen-verse-koers", label: "Geen verse biedprijs", detail: row.reason || "Nog geen verse biedprijs.",
        fix: "Wacht op een verse bied- en laatprijs voordat EXIT iets doet." };
      needs = `Eerst nodig: ${lowerFirst(blocker.fix)}`;
    }
  } else if (row.advice === "WACHT" && portfolio?.position?.symbol === row.symbol) {
    blocker = { code: "open-positie", label: "Al open positie", detail: row.reason || `Er is al een open positie in ${row.symbol}/EUR.`,
      fix: "Wacht tot EXIT de positie sluit; bijkoopen is uitgesloten." };
    needs = "Eerst nodig: EXIT moet de open positie sluiten voordat een nieuwe instap mogelijk is.";
  } else if (row.advice === "KOOP") {
    if (portfolio?.position) needs = `Eerst nodig: de paperbot moet zijn open positie in ${portfolio.position.symbol}/EUR sluiten voordat een nieuwe instap mogelijk is.`;
    else if (portfolio?.pending?.symbol === row.symbol) needs = "Eerst nodig: de koers moet de koopzone van de paperbot raken; dan volgt een fictieve koop.";
    else if (portfolio?.pending) needs = `Eerst nodig: de paperbot wacht al op ${portfolio.pending.symbol}/EUR; een nieuwe koopzone kan pas daarna.`;
    else needs = "Eerst nodig: de paperbot publiceert een koopzone en de koers moet die zone raken.";
  } else {
    blocker = buyBlocker({ byId, consensus, sides, advice: row.advice, reason: row.reason });
    needs = `Eerst nodig: ${lowerFirst(blocker?.fix || "wacht op een schonere combinatie van botstempels.")}`;
  }
  return { ...row, blocker, needs, paperbot };
}

function contribution(stance) {
  return stance === "support" ? "steunt" : stance === "block" ? "bezwaar" : stance === "caution" ? "let op" : "wacht";
}

function indicativeLevels(quote) {
  const entry = isNum(quote?.ask) && quote.ask > 0 ? quote.ask : isNum(quote?.mid) && quote.mid > 0 ? quote.mid : quote?.price;
  if (!isNum(entry) || entry <= 0) return { entry: null, stop: null, target: null, source: "geen verse koers" };
  return {
    entry, stop: round(entry * (1 - INDICATIVE_STOP_PCT), 8), target: round(entry * (1 + INDICATIVE_TARGET_PCT), 8),
    source: "indicatief (0,9% stop, 5% doel zoals de paperbot-startregel)"
  };
}

function levelsFor(symbol, quote, portfolio, { sellSide = false } = {}) {
  const position = portfolio?.position?.symbol === symbol ? portfolio.position : null;
  const pending = portfolio?.pending?.symbol === symbol ? portfolio.pending : null;
  if (sellSide && position) {
    return { entry: position.entry, stop: position.stop, target: position.target,
      entryLow: null, source: "paperbot-positie", mark: position.mark, openPnl: position.openPnl, openPnlPct: position.openPnlPct };
  }
  if (pending && !position) {
    return { entry: pending.entry, entryLow: pending.entryLow, stop: pending.stop, target: pending.target,
      expiresAt: pending.expiresAt, source: "paperbot-koopzone" };
  }
  if (position) return { entry: position.entry, stop: position.stop, target: position.target, entryLow: null, source: "paperbot-positie" };
  return indicativeLevels(quote);
}

// Score voor de gekozen markt op basis van alle tien bots. De score is een
// advieskracht (0-100), geen voorspelling en geen order.
function selectedScore(byId, consensus, sides) {
  let score = 50;
  const chief = byId.get("chief"), scout = byId.get("scout"), rug = byId.get("rug"), whale = byId.get("whale");
  const sniper = byId.get("sniper"), risk = byId.get("risk"), shill = byId.get("shill"), signal = byId.get("signal");
  if (chief?.verdict === "RISK_ON") score += 8;
  if (chief?.verdict === "RISK_OFF") score -= 12;
  if (scout?.verdict === "KANS" && scout.symbol === consensus?.market) score += 8;
  if (rug?.verdict === "SCHOON") score += 6;
  if (rug?.verdict === "WAARSCHUWING") score -= 6;
  if (rug?.verdict === "LET_OP") score -= 25;
  if (whale?.verdict === "BID_HEAVY") score += 8;
  if (whale?.verdict === "ASK_HEAVY") score -= 10;
  if (sniper?.status === "READY") score += 12;
  if (sniper?.status === "WAITING") score -= 4;
  if (risk?.status === "OK") score += 5;
  if (risk?.status === "VETO") score -= 30;
  if (shill?.status === "CALM") score += 4;
  if (shill?.status === "HYPE_ALERT") score -= 16;
  if (signal?.verdict === "KETEN_GEBROKEN") score -= 30;
  if (signal?.verdict === "INBOX_NIET_LEESBAAR") score -= 6;
  const counts = stanceCounts([...byId.keys()], sides);
  score += Math.min(10, counts.support * 2) - Math.min(20, counts.block * 6) - Math.min(10, counts.caution * 3);
  return Math.round(clamp(score));
}

function alignedShare(advice, counts, total) {
  const aligned = advice === "KOOP" ? counts.support
    : advice === "GEBLOKKEERD" ? counts.block + counts.caution
      : advice === "KOOPKANDIDAAT" ? counts.support : counts.wait;
  return total > 0 ? Math.round((aligned / total) * 100) : 0;
}

function sellAdviceFor({ byId, consensus, portfolio, now }) {
  const position = portfolio?.position;
  if (!position) return null;
  const exit = byId.get("exit");
  const label = `${position.symbol}/EUR`;
  const levels = levelsFor(position.symbol, null, portfolio, { sellSide: true });
  const mark = isNum(position.mark) ? position.mark : null;
  let advice = "AANHOUDEN";
  let urgency = "bewaken";
  let reason = exit?.headline || "EXIT bewaakt de open positie.";
  if (exit?.status === "ALERT" || (mark !== null && isNum(position.stop) && mark <= position.stop)) {
    advice = "VERKOOP"; urgency = "nu";
    reason = exit?.status === "ALERT" ? exit.headline : `${label}: biedprijs ${mark} ligt op of onder de stop ${position.stop}.`;
  } else if (exit?.status === "TARGET" || (mark !== null && isNum(position.target) && mark >= position.target)) {
    advice = "VERKOOP"; urgency = "nu";
    reason = exit?.status === "TARGET" ? exit.headline : `${label}: biedprijs ${mark} heeft het doel ${position.target} bereikt.`;
  } else if (mark === null) { advice = "WACHT"; urgency = "wachten"; reason = "Nog geen verse biedprijs; de paperbot sluit nooit op een oude koers.";   } else if (exit?.verdict === "TRENDBRAAK") { advice = "VERKOOP"; urgency = "beschermen"; reason = exit.headline; }
  else if (consensus?.verdict === "ALERT" && consensus?.market === position.symbol) { advice = "VERKOOP"; urgency = "nu"; reason = consensus.title; }
  const score = advice === "VERKOOP" ? 95 : advice === "AANHOUDEN" ? 55 : 30;
  const contributors = [exit, byId.get("risk"), byId.get("shill"), byId.get("whale"), byId.get("chief")]
    .filter(Boolean).map((agent) => ({ id: agent.id, name: agent.name, color: agent.color, status: agent.status, verdict: agent.verdict, headline: agent.headline }));
  return {
    side: "sell", advice, urgency, symbol: position.symbol, price: mark, score, confidence: advice === "VERKOOP" ? 100 : 70,
    levels, reason, summary: consensus?.market === position.symbol ? consensus.summary : "EXIT bewaakt de positie volgens de vaste regels: stop, doel of 72 uur.",
    pnl: isNum(position.openPnl) ? round(position.openPnl, 2) : null,
    pnlPct: isNum(position.openPnlPct) ? round(position.openPnlPct, 2) : null,
    contributors, at: new Date(now).toISOString(),
    note: "Advies voor de paperbot; REGIE plaatst zelf geen order."
  };
}

function candidateAdvice(item, quote, portfolio, now) {
  const symbol = item.symbol;
  const market = item.market || quote || {};
  const tech = item.technical || {};
  const hour = tech.hour || {};
  const change = Number(market.change24h);
  const healthyMove = isNum(change) && change > 0.5 && change < 8;
  const trendOk = hour.available === true && hour.trend === true;
  const flowOk = isNum(item.flow?.netFlow) && item.flow.netFlow > 0;
  const bidHeavy = isNum(item.orderBook?.imbalancePct) && item.orderBook.imbalancePct > 10;
  let score = 40 + (item.complete ? 5 : -8) + (trendOk ? 15 : 0) + (hour.aboveEma20 ? 8 : 0)
    + (healthyMove ? 8 : -10) + (flowOk ? 8 : 0) + (bidHeavy ? 7 : 0);
  if (isNum(market.spreadPct) && market.spreadPct > MAX_SPREAD_PCT) score -= 15;
  score = Math.round(clamp(score));
  const advice = item.complete && trendOk && healthyMove ? "KOOPKANDIDAAT" : "VOLGEN";
  const confidence = Math.round(clamp((advice === "KOOPKANDIDAAT" ? 45 : 25) + (trendOk ? 20 : 0) + (flowOk ? 12 : 0) + (bidHeavy ? 10 : 0)));
  const levels = levelsFor(symbol, quote, portfolio);
  const missing = Object.entries(item.checks || {}).filter(([, ok]) => !ok).map(([key]) => key);
  return {
    side: "buy", advice, urgency: advice === "KOOPKANDIDAAT" ? "volgen" : "wachten", symbol,
    price: isNum(quote?.bid) ? quote.bid : market.bid ?? market.price ?? null, score, confidence, levels,
    reason: advice === "KOOPKANDIDAAT"
      ? `SCOUT-kandidaat met ${pctOrDash(change)} 24u en een opwaartse 1u-trend; wacht op volledige tiende-botcontrole.`
      : `SCOUT-kandidaat nog niet klaar${missing.length ? `; ontbreekt: ${missing.join(", ")}` : ""}.`,
    summary: "Alleen SCOUT-onderzoek. De volledige bevestiging van SNIPER, RISK, RUG en SHILL volgt pas als deze markt gekozen wordt.",
    evidence: "SCOUT-onderzoek", missing, contributors: [], at: new Date(now).toISOString(),
    note: "Alleen-lezen observatie; REGIE plaatst zelf geen order."
  };
}

// Compacte momentopname van het laatste REGIE-advies, zodat de achtergrond
// dezelfde koop- en verkooprijen kan gebruiken als de desk. Alleen de velden
// die de proefportefeuille nodig heeft blijven bewaard.
function compactAdviceLevels(levels) {
  const out = {};
  if (!levels || typeof levels !== "object") return out;
  for (const key of ["stop", "target", "entry", "entryLow", "expiresAt"]) {
    const value = Number(levels[key]);
    if (isNum(value)) out[key] = value;
  }
  return out;
}

function compactAdviceRow(row) {
  if (!row || typeof row !== "object") return null;
  const symbol = String(row.symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}$/.test(symbol)) return null;
  const clean = { symbol, advice: typeof row.advice === "string" ? row.advice : "WACHT" };
  const score = Number(row.score);
  if (isNum(score)) clean.score = score;
  const levels = compactAdviceLevels(row.levels);
  if (Object.keys(levels).length) clean.levels = levels;
  return clean;
}

export function compactAdviceSnapshot(advice, { selected = null, now = Date.now() } = {}) {
  if (!advice || typeof advice !== "object") return null;
  const selectedSymbol = String(selected || "").toUpperCase();
  const symbol = String(advice.symbol || "").toUpperCase();
  return {
    version: 1, at: isNum(now) ? now : Date.now(),
    selected: /^[A-Z0-9]{2,15}$/.test(selectedSymbol) ? selectedSymbol : null,
    verdict: typeof advice.verdict === "string" ? advice.verdict : "WACHT",
    symbol: /^[A-Z0-9]{2,15}$/.test(symbol) ? symbol : null,
    buyAdvices: (Array.isArray(advice.buyAdvices) ? advice.buyAdvices : []).map(compactAdviceRow).filter(Boolean),
    sellAdvices: (Array.isArray(advice.sellAdvices) ? advice.sellAdvices : []).map(compactAdviceRow).filter(Boolean)
  };
}

export function normalizeAdviceSnapshot(value) {
  if (!value || typeof value !== "object" || !isNum(Number(value.at))) return null;
  return compactAdviceSnapshot(value, { selected: value.selected, now: Number(value.at) });
}

export function normalizeAdviceLog(value) {
  if (!value || typeof value !== "object") return { version: 1, updatedAt: null, points: [], last: null, latestAdvice: null };
  const points = Array.isArray(value.points) ? value.points
    .filter((point) => point && isNum(point.at) && typeof point.verdict === "string")
    .map((point) => ({ at: point.at, verdict: point.verdict, side: point.side === "sell" ? "sell" : point.side === "buy" ? "buy" : null,
      symbol: typeof point.symbol === "string" ? point.symbol : null,
      score: isNum(point.score) ? Math.round(point.score) : null, confidence: isNum(point.confidence) ? Math.round(point.confidence) : null }))
    .slice(-ADVICE_LOG_MAX_POINTS) : [];
  return {
    version: 1, updatedAt: isNum(value.updatedAt) ? value.updatedAt : null, points,
    last: value.last && typeof value.last === "object" ? { ...value.last } : null,
    latestAdvice: normalizeAdviceSnapshot(value.latestAdvice)
  };
}

// Bewaart alleen een nieuw punt bij een andere uitkomst of een duidelijk andere
// score. Zo blijft de geschiedenis compact en telt een prijstik niet als advies.
export function updateAdviceLog(previous, snapshot, now = Date.now()) {
  const base = normalizeAdviceLog(previous);
  const key = [snapshot.verdict, snapshot.side || "", snapshot.symbol || ""].join("|");
  const lastPoint = base.points[base.points.length - 1];
  const scoreMoved = !lastPoint || Math.abs((lastPoint.score ?? 0) - snapshot.score) >= 10;
  const cooled = !isNum(base.last?.at) || now - base.last.at >= ADVICE_REPEAT_COOLDOWN_MS;
  if (base.last?.key === key && !(scoreMoved && cooled)) return { log: base, changed: false };
  const points = [...base.points, { ...snapshot, at: now }]
    .filter((point) => now - point.at <= ADVICE_LOG_MAX_AGE_MS)
    .slice(-ADVICE_LOG_MAX_POINTS);
  return { log: { version: 1, updatedAt: now, points, last: { key, at: now } }, changed: true };
}

export function buildAdvice({ agents, consensus, markets = [], selectedMarket = null, selected = null, portfolio = null,
  scoutResearch = null, collaboration = null, previous = null, now = Date.now(),
  weightedConsensus = null, dataTrust = null, regiePositions = 0 } = {}) {
  const agentList = Array.isArray(agents) ? agents : [];
  const byId = new Map(agentList.map((agent) => [agent.id, agent]));
  const sides = sideMap(consensus);
  const counts = stanceCounts(agentList.map((agent) => agent.id), sides);
  const quoteBySymbol = new Map();
  for (const row of Array.isArray(markets) ? markets : []) if (row?.symbol) quoteBySymbol.set(row.symbol, row);
  const focusSymbol = String(selected || selectedMarket?.symbol || consensus?.market || "").toUpperCase() || null;
  const focusQuote = quoteBySymbol.get(focusSymbol) || selectedMarket || null;
  const risk = byId.get("risk"), signal = byId.get("signal"), sniper = byId.get("sniper");
  const rug = byId.get("rug"), shill = byId.get("shill"), exit = byId.get("exit");
  const chainBroken = signal?.verdict === "KETEN_GEBROKEN";
  const riskVeto = risk?.status === "VETO";
  const positionSymbol = portfolio?.position?.symbol || null;
  const regieCount = Number.isFinite(Number(regiePositions)) ? Math.max(0, Math.floor(Number(regiePositions))) : 0;
  const riskReason = String(risk?.reason || "");
  const riskOff = byId.get("chief")?.verdict === "RISK_OFF";
  // De paperbot heeft één positie; de REGIE-proef heeft er maximaal drie. Een
  // RISK-veto dat alleen op het paperbot-positiemaximum rust, blokkeert de
  // eigen REGIE-proef niet zolang die nog ruimte heeft.
  const paperbotPositionOnlyVeto = riskVeto && riskReason !== "" &&
    riskReason.split("+").every((code) => code === "max_positions") && regieCount < REGIE_MAX_POSITIONS;
  const riskAllowedForRegie = !riskVeto || paperbotPositionOnlyVeto;
  // De gewogen staat van dienst (bewezen bots) telt mee in de REGIE-score en
  // kan een KOOP naar KOOPKANDIDAAT terugzetten. De paperbotregels blijven vast.
  const provenWeighted = weightedConsensus && Number(weightedConsensus.provenCount) > 0 ? weightedConsensus : null;
  const weightedCounts = provenWeighted?.counts || {};
  const weightedSupport = Number(weightedCounts.support) || 0;
  const weightedOppose = (Number(weightedCounts.block) || 0) + 0.5 * (Number(weightedCounts.caution) || 0);
  const learningAdjust = provenWeighted
    ? provenWeighted.verdict === "STEUN" ? Math.min(8, Math.max(2, Math.round((weightedSupport - weightedOppose) * 2)))
      : provenWeighted.verdict === "BEZWAAR" ? -Math.min(12, Math.max(4, Math.round((weightedOppose - weightedSupport) * 2))) : -2
    : 0;

  // --- Koopadviezen ---
  const buyAdvices = [];
  if (focusSymbol) {
    if (positionSymbol === focusSymbol) {
      buyAdvices.push({ side: "buy", advice: "WACHT", urgency: "wachten", symbol: focusSymbol,
        price: isNum(focusQuote?.bid) ? focusQuote.bid : null, score: 40, confidence: 0,
        levels: levelsFor(focusSymbol, focusQuote, portfolio),
        reason: `Er is al een open positie in ${focusSymbol}/EUR. Bijkoopen is uitgesloten; EXIT bewaakt de uitstap.`,
        summary: "De paperbot houdt één positie tegelijk aan.", evidence: "paperregister", contributors: [],
        at: new Date(now).toISOString(), note: "Alleen-lezen observatie; REGIE plaatst zelf geen order." });
    } else {
      // Zelfde bevestigingsvoorwaarden als het gewone consensusoordeel, zonder
      // het paperbot-positiemaximum als dat het enige RISK-bezwaar is.
      const regieConfirmed = sniper?.status === "READY" && riskAllowedForRegie && rug?.verdict !== "LET_OP" &&
        !(shill?.status === "HYPE_ALERT" && shill?.symbol === focusSymbol) && !chainBroken && exit?.status !== "ALERT" && !riskOff;
      const confirmed = consensus?.verdict === "CONFIRMED" || (paperbotPositionOnlyVeto && regieConfirmed);
      let advice = "WACHT";
      if (chainBroken || !riskAllowedForRegie) advice = "GEBLOKKEERD";
      else if (confirmed) advice = "KOOP";
      else if (consensus?.verdict === "RESEARCH" || (byId.get("scout")?.verdict === "KANS" && byId.get("scout")?.symbol === focusSymbol)) advice = "KOOPKANDIDAAT";
      let score = selectedScore(byId, consensus, sides);
      if (paperbotPositionOnlyVeto) score = Math.min(100, score + 36);
      score = Math.round(clamp(score + learningAdjust));
      const riskOffDowngrade = Boolean(riskOff && advice === "KOOP");
      if (riskOffDowngrade) advice = "WACHT";
      const learningDowngrade = Boolean(provenWeighted?.verdict === "BEZWAAR" && advice === "KOOP");
      if (learningDowngrade) advice = "KOOPKANDIDAAT";
      if (advice === "GEBLOKKEERD") score = Math.min(score, 35);
      if (advice === "KOOP") score = Math.max(score, 65);
      if (advice === "KOOPKANDIDAAT") score = Math.min(Math.max(score, 45), 64);
      const confidence = alignedShare(advice, counts, agentList.length);
      const supporters = agentList.filter((agent) => sides.get(agent.id) === "support").map((agent) => ({ id: agent.id, name: agent.name, color: agent.color, headline: agent.headline }));
      const blockers = agentList.filter((agent) => ["block", "caution"].includes(sides.get(agent.id))).map((agent) => ({ id: agent.id, name: agent.name, color: agent.color, stance: sides.get(agent.id), headline: agent.headline }));
      let reason = advice === "KOOP" ? (consensus?.title || "Technische setup bevestigd.") + " " + (consensus?.summary || "")
        : advice === "KOOPKANDIDAAT" ? (consensus?.summary || (byId.get("scout")?.headline || "Kans gezien; wacht op bevestiging."))
          : advice === "GEBLOKKEERD" ? (consensus?.title || risk?.headline || "Een blokkade verhindert een nieuwe instap.")
            : (consensus?.title || "Nog geen bevestigde instap.");
      if (riskOffDowngrade || riskOff) reason += " Risk-off: CHIEF onderdrukt het koopsignaal; de paperbotregels blijven ongewijzigd.";
      if (learningDowngrade) reason += " De gewogen staat van dienst weegt zwaar tegen; daarom alleen een koopkandidaat.";
      else if (provenWeighted && learningAdjust) reason += ` Gewogen staat van dienst: ${learningAdjust > 0 ? "+" : ""}${learningAdjust} op de advieskracht.`;
      if (paperbotPositionOnlyVeto) reason += ` RISK blokkeert alleen de paperbot (maximale positie); de REGIE-proef heeft nog ${REGIE_MAX_POSITIONS - regieCount} van ${REGIE_MAX_POSITIONS} posities vrij.`;
      buyAdvices.push({
        side: "buy", advice, urgency: advice === "KOOP" ? "nu" : advice === "KOOPKANDIDAAT" ? "volgen" : "wachten",
        symbol: focusSymbol, price: isNum(focusQuote?.bid) ? focusQuote.bid : null, score, confidence,
        levels: levelsFor(focusSymbol, focusQuote, portfolio), reason, summary: consensus?.summary || "",
        evidence: "tien bots", contributors: supporters, blockers,
        ...(riskOff ? { regime: { riskOff: true, effect: "koopsignaal onderdrukt" } } : {}),
        ...(provenWeighted ? { learning: { verdict: provenWeighted.verdict, provenCount: provenWeighted.provenCount,
          scoreAdjustment: learningAdjust, downgraded: learningDowngrade, horizon: provenWeighted.horizon || null } } : {}),
        at: new Date(now).toISOString(), note: advice === "KOOP"
          ? "Koopadvies aan de paperbot; REGIE plaatst zelf geen order en de paperbot beslist."
          : "Alleen-lezen observatie; REGIE plaatst zelf geen order."
      });
    }
  }
  for (const item of Array.isArray(scoutResearch?.items) ? scoutResearch.items : []) {
    const symbol = String(item?.symbol || "").toUpperCase();
    if (!symbol || symbol === focusSymbol || symbol === positionSymbol) continue;
    if (buyAdvices.some((row) => row.symbol === symbol)) continue;
    const candidateRow = candidateAdvice(item, quoteBySymbol.get(symbol) || item.market, portfolio, now);
    if (riskOff && candidateRow.advice === "KOOPKANDIDAAT") {
      candidateRow.advice = "VOLGEN"; candidateRow.urgency = "wachten"; candidateRow.score = Math.max(0, candidateRow.score - 15);
      candidateRow.reason += " Risk-off: CHIEF onderdrukt het koopsignaal.";
      candidateRow.regime = { riskOff: true, effect: "koopsignaal onderdrukt" };
    }
    buyAdvices.push(candidateRow);
  }
  const rank = { KOOP: 0, KOOPKANDIDAAT: 1, VOLGEN: 2, WACHT: 3, GEBLOKKEERD: 4 };
  buyAdvices.sort((a, b) => (rank[a.advice] ?? 9) - (rank[b.advice] ?? 9) || b.score - a.score);

  // --- Verkoopadviezen ---
  const sellAdvices = [];
  const sell = sellAdviceFor({ byId, consensus, portfolio, now });
  if (sell) sellAdvices.push(sell);
  const sellNote = sell ? "Advies voor de open positie; de paperbot voert de vaste uitstapregel uit."
    : portfolio?.pending ? `Geen open positie. ${portfolio.pending.symbol}/EUR heeft een actieve koopzone; daar hoort nog geen verkoopadvies bij.`
      : "Geen open positie; er is nu geen verkoopadvies.";

  // Elke adviesregel krijgt de belangrijkste blokkade, de eerstvolgende stap en
  // het verschil met wat de paperbot nu doet.
  const enrichCtx = { portfolio, focusSymbol, byId, consensus, sides };
  for (let index = 0; index < buyAdvices.length; index++) buyAdvices[index] = enrichRow(buyAdvices[index], enrichCtx);
  for (let index = 0; index < sellAdvices.length; index++) sellAdvices[index] = enrichRow(sellAdvices[index], enrichCtx);

  // --- Samenvattend advies ---
  const topBuy = buyAdvices[0] || null;
  const topSell = sellAdvices.find((row) => row.advice === "VERKOOP") || sellAdvices[0] || null;
  let verdict, side = null, symbol = null, score = 50, confidence = 0, headline;
  if (topSell?.advice === "VERKOOP") {
    verdict = "VERKOOP"; side = "sell"; symbol = topSell.symbol; score = topSell.score; confidence = topSell.confidence;
    headline = `REGIE: verkoopadvies voor ${symbol}/EUR. ${topSell.reason}`;
  } else if (topBuy?.advice === "KOOP") {
    verdict = "KOOP"; side = "buy"; symbol = topBuy.symbol; score = topBuy.score; confidence = topBuy.confidence;
    headline = `REGIE: koopadvies voor ${symbol}/EUR met ${confidence}% overeenstemming. ${topBuy.reason}`;
  } else if (topBuy?.advice === "KOOPKANDIDAAT") {
    verdict = "KOOPKANDIDAAT"; side = "buy"; symbol = topBuy.symbol; score = topBuy.score; confidence = topBuy.confidence;
    headline = `REGIE: beste koopkandidaat is ${symbol}/EUR; wacht op volledige bevestiging.`;
  } else if (topBuy?.advice === "GEBLOKKEERD") {
    verdict = "GEBLOKKEERD"; side = "buy"; symbol = topBuy.symbol; score = topBuy.score; confidence = topBuy.confidence;
    headline = `REGIE: geen koopadvies voor ${symbol}/EUR. ${topBuy.reason}`;
  } else {
    verdict = "WACHT"; side = topBuy ? "buy" : null; symbol = topBuy?.symbol || focusSymbol;
    score = topBuy?.score ?? 50; confidence = topBuy?.confidence ?? 0;
    headline = topBuy ? `REGIE: nog geen koop- of verkoopadvies voor ${topBuy.symbol}/EUR.` : "REGIE: nog geen koop- of verkoopadvies.";
  }
  const sideName = side === "sell" ? "verkoop" : side === "buy" ? "koop" : "wacht";
  const marketRegime = { riskOff, label: riskOff ? "Risk-off: koopsignalen onderdrukt" : "Regime laat koopsignalen toe", source: "CHIEF" };
  const primaryBlocker = verdict === "VERKOOP" ? (topSell?.blocker || null) : (topBuy?.blocker || topSell?.blocker || null);
  const primaryNeeds = verdict === "VERKOOP" ? (topSell?.needs || null) : (topBuy?.needs || topSell?.needs || null);
  const disagreements = [...buyAdvices, ...sellAdvices].filter((row) => row.paperbot?.differs).slice(0, 4)
    .map((row) => ({ symbol: row.symbol, side: row.side, advice: row.advice, paperbot: row.paperbot.label,
      text: row.paperbot.reason || row.paperbot.text }));
  const summary = "REGIE trekt alle informatie van de tien bots, het orderboek, de marktdata en het papierregister samen. De adviezen zijn observatie; REGIE oefent ze fictief in een eigen proefportefeuille. De paperbot blijft de officiële beslisser en echte orders staan uit.";
  const nextStep = topSell?.advice === "VERKOOP"
    ? (portfolio?.position ? "Volg EXIT en de paperbot; de vaste uitstapregel sluit de positie." : "Volg EXIT en de paperbot.")
    : riskOff && topBuy?.advice !== "KOOPKANDIDAAT" ? "Wacht op een risk-on of neutraal regime; CHIEF onderdrukt koopsignalen."
    : topBuy?.advice === "KOOP" ? (consensus?.nextStep || "Volg de paperbot; een koopzone volgt pas na de vaste papierregels.")
      : topBuy?.advice === "KOOPKANDIDAAT" ? "Wacht op bevestiging van SNIPER, RISK, RUG en SHILL voordat dit een koopadvies wordt."
        : (risk?.nextSteps?.[0] || consensus?.nextStep || "Wacht op een schonere combinatie van botstempels.");

  const inputs = agentList.map((agent) => {
    const stance = sides.get(agent.id) || "wait";
    return { id: agent.id, name: agent.name, color: agent.color, role: agent.role,
      stance, contribution: contribution(stance), status: agent.status, verdict: agent.verdict,
      symbol: agent.symbol || null, headline: agent.headline };
  });
  const totals = counts;
  const collaborationLine = collaboration?.coordinator
    ? { verdict: collaboration.coordinator.verdict, headline: collaboration.coordinator.headline }
    : null;
  const learning = provenWeighted ? { verdict: provenWeighted.verdict, provenCount: provenWeighted.provenCount,
    scoreAdjustment: learningAdjust, downgraded: buyAdvices.some((row) => row?.learning?.downgraded === true),
    horizon: provenWeighted.horizon || null } : null;
  const toneFor = (value) => value === "VERKOOP" ? "warning" : value === "KOOP" ? "positive" : value === "GEBLOKKEERD" ? "warning" : "neutral";
  const baseSnapshot = { verdict, side, symbol: symbol || null, score: Math.round(clamp(score)), confidence: Math.round(clamp(confidence)) };
  let advice = {
    advisor: { ...ADVISOR, status: "ADVISEERT", verdict, tone: toneFor(verdict),
      side: sideName, symbol: symbol || null, score: baseSnapshot.score, confidence: baseSnapshot.confidence,
      headline, summary, nextStep, at: new Date(now).toISOString(), readOnly: true, orderPlaced: false,
      findings: [] },
    verdict, tone: toneFor(verdict), side: sideName, symbol: symbol || null, score: baseSnapshot.score, confidence: baseSnapshot.confidence,
    headline, summary, nextStep, orderPlaced: false, readOnly: true,
    blocker: primaryBlocker, needs: primaryNeeds, disagreements,
    buyAdvices, sellAdvices, sellNote, inputs,
    inputsNote: focusSymbol ? `Stemmen van de tien bots over ${focusSymbol}/EUR. Kandidaten buiten de gekozen markt komen alleen uit het SCOUT-onderzoek.` : "",
    collaboration: collaborationLine, learning, marketRegime,
    regieRisk: { paperbotPositionOnlyVeto, regiePositions: regieCount, maxPositions: REGIE_MAX_POSITIONS },
    history: [], historyUpdatedAt: null, snapshot: baseSnapshot
  };
  // Datapoort: één plek waar een blokkade het koopadvies raakt, voordat het
  // advies in het logboek of in de REGIE-proefportefeuille terechtkomt.
  if (dataTrust) {
    const trusted = applyDataTrustToAdvice(advice, dataTrust, { symbol: focusSymbol });
    advice = trusted.advice;
    advice.dataTrustBlocked = trusted.blocked;
    advice.disagreements = [...advice.buyAdvices, ...advice.sellAdvices].filter((row) => row.paperbot?.differs).slice(0, 4)
      .map((row) => ({ symbol: row.symbol, side: row.side, advice: row.advice, paperbot: row.paperbot.label,
        text: row.paperbot.reason || row.paperbot.text }));
  }
  const snapshot = { verdict: advice.verdict,
    side: advice.verdict === "VERKOOP" ? "sell" : advice.side === "koop" ? "buy" : advice.side === "verkoop" ? "sell" : null,
    symbol: advice.symbol || null, score: Math.round(clamp(Number(advice.score) || 0)), confidence: Math.round(clamp(Number(advice.confidence) || 0)) };
  const finalTone = toneFor(snapshot.verdict);
  advice.score = snapshot.score;
  advice.confidence = snapshot.confidence;
  advice.tone = finalTone;
  advice.snapshot = snapshot;
  advice.advisor = { ...advice.advisor, score: snapshot.score, confidence: snapshot.confidence, tone: finalTone,
    snapshot, findings: [
      { key: "side", label: "Advies", value: snapshot.verdict, tone: snapshot.verdict === "KOOP" ? "positive" : snapshot.verdict === "VERKOOP" || snapshot.verdict === "GEBLOKKEERD" ? "warning" : "neutral" },
      { key: "symbol", label: "Markt", value: snapshot.symbol ? `${snapshot.symbol}/EUR` : "—" },
      { key: "score", label: "Advieskracht", value: `${snapshot.score}/100`, tone: snapshot.score >= 65 ? "positive" : snapshot.score < 40 ? "warning" : "neutral" },
      { key: "confidence", label: "Overeenstemming", value: `${snapshot.confidence}%` },
      { key: "support", label: "Steun / bezwaar", value: `${totals.support} steunen · ${totals.block} bezwaar · ${totals.caution} let op · ${totals.wait} wacht` },
      { key: "regime", label: "Marktregime", value: marketRegime.label, tone: marketRegime.riskOff ? "warning" : "positive" },
      { key: "leren", label: "Gewogen staat van dienst", value: learning ? `${learning.provenCount} bewezen bot(s): ${String(learning.verdict).toLowerCase()}${learning.scoreAdjustment ? ` (${learning.scoreAdjustment > 0 ? "+" : ""}${learning.scoreAdjustment} score)` : ""}${learning.downgraded ? ", KOOP verlaagd naar KOOPKANDIDAAT" : ""}` : "Nog geen bewezen staat van dienst; stemmen wegen gelijk" },
      { key: "mode", label: "Uitvoering", value: "alleen advies; paperbot beslist" }
    ] };
  const previousLog = normalizeAdviceLog(previous);
  const updated = updateAdviceLog(previous, snapshot, now);
  advice.history = updated.log.points;
  advice.historyUpdatedAt = updated.log.updatedAt;
  const latestAdvice = updated.changed
    ? compactAdviceSnapshot(advice, { selected: focusSymbol, now })
    : previousLog.latestAdvice;
  return { advice, log: { ...updated.log, latestAdvice }, changed: updated.changed };
}
