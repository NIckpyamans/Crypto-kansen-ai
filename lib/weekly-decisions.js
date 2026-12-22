// Wekelijkse beslisreview: vertaalt echte signalen uit de desk naar hooguit
// drie concrete keuzes voor de eigenaar. Alleen-lezen advies en een lokaal
// beslisdagboek; deze module plaatst nooit een order en wijzigt geen regel.
import { correlationGroup } from "./portfolio-risk.js";

export const WEEKLY_REVIEW_VERSION = 1;
export const MAX_WEEKLY_CHOICES = 3;
export const MAX_WEEKLY_DECISIONS = 12;
const MAX_OPTIONS = 5;
const MAX_EVIDENCE = 5;
const MAX_SINGLE_CONCENTRATION_PCT = 25;
const MAX_GROUP_CONCENTRATION_PCT = 35;
const MOVERS_MIN_ABS_PCT = 5;
const WEEK_RE = /^\d{4}-W\d{2}$/;
const TONES = new Set(["negative", "warning", "positive", "neutral"]);
const NOTE = "De wekelijkse beslisreview toont maximaal drie keuzes op basis van echte signalen. Een keuze vastleggen is alleen een notitie in het beslisdagboek: er wordt geen order geplaatst en geen handelsregel automatisch gewijzigd.";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const cleanText = (value, limit = 240) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const cleanId = (value) => {
  const id = cleanText(value, 60).toLowerCase();
  return /^[a-z0-9][a-z0-9_-]*$/.test(id) ? id : null;
};
const defaultLabel = (id) => {
  const text = String(id || "").replace(/_/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "Onbekend";
};
const unique = (list) => [...new Set(list.filter(Boolean))];
const eur = (value) => isNum(value) ? `€${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}` : "€—";
const pct = (value, sign = false) => isNum(value)
  ? `${sign && value > 0 ? "+" : ""}${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 2 }).format(value)}%` : "—%";

function validWeekKey(value) {
  const text = cleanText(value, 10);
  return WEEK_RE.test(text) ? text : null;
}

// ISO-weeknummer in UTC, gelijk aan de weekindeling van het weekrapport.
export function weeklyKey(at = Date.now()) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function normalizeTone(value) {
  const tone = cleanText(value, 20).toLowerCase();
  if (tone === "critical") return "negative";
  if (tone === "info") return "neutral";
  if (tone === "ok") return "positive";
  if (tone === "aandacht") return "warning";
  return TONES.has(tone) ? tone : "neutral";
}

function normalizeOptions(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const options = [];
  const seen = new Set();
  for (const entry of list) {
    const id = cleanId(typeof entry === "string" ? entry : entry?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = cleanText(typeof entry === "object" ? entry?.label : "", 80) || defaultLabel(id);
    options.push({ id, label });
    if (options.length >= MAX_OPTIONS) break;
  }
  if (!seen.has("geen_wijziging")) {
    if (options.length >= MAX_OPTIONS) options[options.length - 1] = { id: "geen_wijziging", label: "Geen wijziging" };
    else options.push({ id: "geen_wijziging", label: "Geen wijziging" });
  }
  return options;
}

function normalizeChoice(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  const title = cleanText(raw.title, 120) || defaultLabel(id);
  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .map((row) => cleanText(row, 200)).filter(Boolean).slice(0, MAX_EVIDENCE);
  return {
    id, title,
    detail: cleanText(raw.detail, 300) || "Geen toelichting beschikbaar.",
    tone: normalizeTone(raw.tone),
    recommendation: cleanText(raw.recommendation, 300) || "Bekijk het signaal en kies bewust; er wijzigt niets automatisch.",
    options: normalizeOptions(raw.options),
    evidence
  };
}

function normalizeDecision(raw) {
  if (!raw || typeof raw !== "object") return null;
  const choiceId = cleanId(raw.choiceId);
  const option = cleanId(raw.option);
  const at = Number(raw.at);
  if (!choiceId || !option || !isNum(at) || at <= 0) return null;
  const label = cleanText(raw.label, 80) || defaultLabel(option);
  const note = cleanText(raw.note, 240) || null;
  const weekKey = validWeekKey(raw.weekKey);
  return { choiceId, option, label, note, at, weekKey };
}

// Begrenst en herstelt een review uit state of een oudere versie. Beslissingen
// blijven staan als notities, maar choices en beslissingen zijn altijd begrensd.
export function normalizeWeeklyReview(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const weekKey = validWeekKey(source.weekKey);
  const generatedAt = isNum(Number(source.generatedAt)) && Number(source.generatedAt) > 0 ? Number(source.generatedAt) : null;
  const choices = (Array.isArray(source.choices) ? source.choices : [])
    .map(normalizeChoice).filter(Boolean).slice(0, MAX_WEEKLY_CHOICES);
  const decisions = (Array.isArray(source.decisions) ? source.decisions : [])
    .map(normalizeDecision).filter(Boolean).slice(-MAX_WEEKLY_DECISIONS);
  const decidedChoiceIds = unique(decisions.map((row) => row.choiceId));
  const summary = cleanText(source.summary, 500) || (choices.length
    ? `${choices.length} besliskeuze${choices.length === 1 ? "" : "s"} deze week.`
    : "Geen wijziging deze week: er zijn geen concrete signalen die om een besliskeuze vragen.");
  return {
    version: WEEKLY_REVIEW_VERSION, weekKey, generatedAt, summary,
    choices, decisions, decidedChoiceIds, note: NOTE
  };
}

function makeChoice(id, { title, detail, tone, recommendation, options, evidence }) {
  return normalizeChoice({
    id, title, detail, tone, recommendation, options: options.map(([optionId, label]) => ({ id: optionId, label })),
    evidence: (evidence || []).map((row) => cleanText(row, 200)).filter(Boolean).slice(0, MAX_EVIDENCE)
  });
}

function recoveryChoice({ recoveryWizard, actionCenter }) {
  const wizard = recoveryWizard && typeof recoveryWizard === "object" ? recoveryWizard : null;
  const wizardItems = (Array.isArray(wizard?.items) ? wizard.items : [])
    .filter((item) => item && typeof item === "object");
  const activeWizard = wizardItems.filter((item) => item.blocked === true || ["critical", "warning"].includes(item.severity));
  const counts = wizard?.counts && typeof wizard.counts === "object" ? wizard.counts : {};
  const declaredCritical = Math.max(0, Number(counts.critical) || 0);
  const declaredWarning = Math.max(0, Number(counts.warning) || 0);
  const centerItems = Array.isArray(actionCenter?.items) ? actionCenter.items : [];
  const centerIds = new Set(["live-stop-missing", "live-order-uncertain", "order-journal-quarantine", "paper-stop-invalid", "pending-stop-invalid", "live-blocked"]);
  const centerHits = centerItems.filter((item) => item && typeof item === "object" &&
    (centerIds.has(item.id) || (item.severity === "critical" && /order|stop|quarantaine|herstel|positie/i.test(`${item.title || ""} ${item.detail || ""}`))));
  const critical = Math.max(declaredCritical, activeWizard.filter((item) => item.severity === "critical").length);
  const warning = Math.max(declaredWarning, activeWizard.filter((item) => item.severity === "warning").length);
  if (!activeWizard.length && !centerHits.length && !(wizard?.needed === true && (critical + warning > 0))) return null;
  const evidence = unique([
    ...activeWizard.map((item) => item.symbol ? `${item.symbol}: ${item.title || item.detail || "herstel nodig"}` : item.title || item.detail),
    ...centerHits.map((item) => item.symbol ? `${item.symbol}: ${item.title || item.detail || "herstel nodig"}` : item.title || item.detail)
  ]).slice(0, MAX_EVIDENCE);
  const detail = critical + warning > 0
    ? `${critical} kritiek en ${warning} aandachtspunt${warning === 1 ? "" : "en"} voor vastgelopen orders of ontbrekende stops.`
    : `${centerHits.length} actie${centerHits.length === 1 ? "" : "s"} voor vastgelopen orders of ontbrekende stops.`;
  return makeChoice("herstel", {
    title: "Herstel vastgelopen orders en ontbrekende stops",
    detail, tone: critical > 0 ? "negative" : "warning",
    recommendation: "Gebruik de herstelwizard en herstel alleen na bevestiging; onzekere orders worden nooit automatisch opnieuw verstuurd.",
    options: [["herstel_eerst", "Herstel eerst"], ["uitstellen", "Uitstellen"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function drillChoice(orderDrills) {
  if (!orderDrills || typeof orderDrills !== "object") return null;
  const results = Array.isArray(orderDrills.results) ? orderDrills.results.filter((row) => row && typeof row === "object") : [];
  const failedRows = results.filter((row) => row.ok === false);
  const failed = results.length ? failedRows.length : Math.max(0, Number(orderDrills.failed) || 0);
  const total = results.length || Math.max(0, Number(orderDrills.total) || 0);
  if (failed <= 0 || total <= 0) return null;
  const passed = results.length ? total - failedRows.length : Math.max(0, Number(orderDrills.passed) || 0);
  const evidence = failedRows.slice(0, MAX_EVIDENCE).map((row) => `${row.label || row.id || "Storingstest"}: ${row.detail || "niet geslaagd"}`);
  if (!evidence.length) evidence.push(cleanText(orderDrills.summary, 200) || `${failed} van ${total} storingstests niet geslaagd.`);
  return makeChoice("orderbeheer", {
    title: "Storingstests in orderbeheer niet geslaagd",
    detail: `${passed} van ${total} storingstest${total === 1 ? "" : "en"} geslaagd; ${failed} mislukt.`,
    tone: "negative",
    recommendation: "Los de mislukte storingstest op voordat je op het orderbeheer vertrouwt; de tests versturen zelf geen echte orders.",
    options: [["eerst_oplossen", "Eerst oplossen"], ["opnieuw_testen", "Opnieuw testen"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function rehearsalChoice(liveRehearsal) {
  if (!liveRehearsal || typeof liveRehearsal !== "object") return null;
  const verdict = cleanText(liveRehearsal.verdict, 30).toLowerCase();
  if (!["geblokkeerd", "aandacht"].includes(verdict)) return null;
  const checks = Array.isArray(liveRehearsal.checks) ? liveRehearsal.checks.filter((row) => row && row.ok === false) : [];
  const evidence = checks.slice(0, MAX_EVIDENCE).map((row) => `${row.label || row.id || "Controle"}: ${row.detail || "niet gehaald"}`);
  const summary = cleanText(liveRehearsal.summary, 200);
  if (!evidence.length && summary) evidence.push(summary);
  return makeChoice("live_repetitie", {
    title: verdict === "geblokkeerd" ? "Live-repetitie is geblokkeerd" : "Live-repetitie vraagt aandacht",
    detail: summary || `${checks.length} controle${checks.length === 1 ? "" : "s"} niet gehaald bij de live-repetitie.`,
    tone: verdict === "geblokkeerd" ? "negative" : "warning",
    recommendation: "Los eerst de gemelde kosten-, slippage- of limietblokkade op en laat de repetitie daarna opnieuw lopen; er is geen live order geplaatst.",
    options: [["repetitie_oplossen", "Repetitie oplossen"], ["blijven_oefenen", "Blijven oefenen"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function promotionChoice(trialPromotion) {
  if (!trialPromotion || typeof trialPromotion !== "object") return null;
  const rows = Array.isArray(trialPromotion.items) ? trialPromotion.items.filter((row) => row && typeof row === "object") : [];
  const readyRows = rows.filter((row) => row.verdict === "promoot_kandidaat" ||
    (row.ready === true && !["meer_meten", "onbeslist", "stop"].includes(row.verdict)));
  let candidate = trialPromotion.candidate && typeof trialPromotion.candidate === "object" ? trialPromotion.candidate : null;
  if (candidate && !(trialPromotion.ready === true || candidate.ready === true || candidate.verdict === "promoot_kandidaat")) candidate = null;
  if (!readyRows.length && !candidate) return null;
  const names = unique([candidate?.name || candidate?.id, ...readyRows.map((row) => row.name || row.id)]);
  const reasons = unique([
    ...(Array.isArray(candidate?.reasons) ? candidate.reasons : []),
    ...readyRows.flatMap((row) => Array.isArray(row.reasons) ? row.reasons : [])
  ]).slice(0, MAX_EVIDENCE);
  return makeChoice("proefoverdracht", {
    title: "Proefwinnaar klaar voor veilige proefoverdracht",
    detail: `${names.join(", ")} haalt de vaste promotieregel${names.length === 1 ? "" : "en"}.`,
    tone: "positive",
    recommendation: "Start alleen in papierstand de aparte proefoverdracht; de officiële paperregels wijzigen niet automatisch en livehandel blijft uitgesloten.",
    options: [["proefoverdracht_starten", "Proefoverdracht starten"], ["meer_meten", "Meer meten"], ["geen_wijziging", "Geen wijziging"]],
    evidence: reasons.length ? reasons : [`${names[0]} heeft verdict promoot_kandidaat.`]
  });
}

function botValueChoice(botValue) {
  if (!botValue || typeof botValue !== "object") return null;
  const items = Array.isArray(botValue.items) ? botValue.items.filter((row) => row && typeof row === "object") : [];
  const negative = items.filter((row) => row.verdict === "trekt waarde omlaag");
  const valuable = items.filter((row) => row.verdict === "voegt waarde toe");
  if (!negative.length && !valuable.length) return null;
  const selected = negative.length ? negative : valuable;
  const names = unique(selected.map((row) => row.label || row.id));
  const evidence = selected.slice(0, MAX_EVIDENCE).map((row) => `${row.label || row.id}: ${row.verdict}${isNum(Number(row.valueScore)) ? ` (score ${row.valueScore}%)` : ""}`);
  const hasNegative = negative.length > 0;
  return makeChoice("botwaarde", {
    title: hasNegative ? "Botwaarde: beoordeel negatief gemeten bots" : "Botwaarde: behoud bewezen sterke bots",
    detail: hasNegative
      ? `${negative.length} bot${negative.length === 1 ? "" : "s"} trok waarde omlaag (${names.join(", ")}); ${valuable.length} voegde aantoonbaar waarde toe.`
      : `${valuable.length} bot${valuable.length === 1 ? "" : "s"} voegt aantoonbaar waarde toe (${names.join(", ")}).`,
    tone: hasNegative ? "warning" : "positive",
    recommendation: hasNegative
      ? "Beoordeel de negatief gemeten bot(s) apart; pas nog geen officiële regel aan zonder weekreview."
      : "Behoud de bewezen bijdrage en blijf meten; huidige aanwezigheid alleen is geen bewijs van waarde.",
    options: hasNegative
      ? [["bots_herbeoordelen", "Bots herbeoordelen"], ["geen_wijziging", "Geen wijziging"], ["uitstellen", "Uitstellen"]]
      : [["bots_behouden", "Bots behouden"], ["meer_meten", "Meer meten"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function stabilityChoice(adviceStability) {
  if (!adviceStability || typeof adviceStability !== "object") return null;
  const items = Array.isArray(adviceStability.items) ? adviceStability.items.filter((row) => row && typeof row === "object") : [];
  const unstableRows = items.filter((row) => Number(row.changes24h) >= 2 || ["onrustig", "wisselend"].includes(row.label) || row.unstable === true);
  const declared = Math.max(0, Number(adviceStability.counts?.unstable) || 0);
  if (!unstableRows.length && declared <= 0) return null;
  const n = Math.max(unstableRows.length, declared);
  const evidence = unstableRows.slice(0, MAX_EVIDENCE).map((row) => {
    const changes = Number(row.changes24h);
    const label = cleanText(row.label, 40);
    return `${row.symbol || "Munt"}: ${isNum(changes) ? `${changes} wisseling${changes === 1 ? "" : "en"} in 24 uur` : "wisselend advies"}${label ? ` (${label})` : ""}`;
  });
  if (!evidence.length && cleanText(adviceStability.summary, 200)) evidence.push(cleanText(adviceStability.summary, 200));
  return makeChoice("advies_stabiliteit", {
    title: "Adviesstabiliteit beoordelen",
    detail: cleanText(adviceStability.summary, 240) || `${n} munt${n === 1 ? "" : "en"} wisselde vaak van advies in de afgelopen 24 uur.`,
    tone: "warning",
    recommendation: "Wacht op stabielere bevestiging voordat je een regel wijzigt en beoordeel de wisselende adviezen in de tab.",
    options: [["stabiliteit_afwachten", "Stabiliteit afwachten"], ["adviezen_herzien", "Adviezen herzien"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function positionsOf(portfolio) {
  if (!portfolio || typeof portfolio !== "object") return [];
  const list = [];
  if (portfolio.position && typeof portfolio.position === "object") list.push(portfolio.position);
  for (const key of ["positions", "openPositions"]) {
    if (Array.isArray(portfolio[key])) list.push(...portfolio[key].filter((row) => row && typeof row === "object"));
  }
  return list;
}

function concentrationChoice({ portfolio, ledger }) {
  const positions = positionsOf(portfolio);
  const equity = positive(portfolio?.equity) ?? positive(portfolio?.initialCash) ?? positive(ledger?.initialCash);
  if (!positions.length || equity === null) return null;
  const bySymbol = new Map();
  const byGroup = new Map();
  for (const position of positions) {
    const symbol = cleanText(position?.symbol, 20).toUpperCase();
    if (!symbol) continue;
    const allocation = positive(position.allocation) ?? positive(position.exposureEur) ??
      (positive(position.units) && positive(position.entry) ? positive(position.units) * positive(position.entry) : null);
    if (allocation === null) continue;
    bySymbol.set(symbol, (bySymbol.get(symbol) || 0) + allocation);
    const group = correlationGroup(symbol);
    const row = byGroup.get(group) || { total: 0, symbols: new Set() };
    row.total += allocation;
    row.symbols.add(symbol);
    byGroup.set(group, row);
  }
  if (!bySymbol.size) return null;
  const symbolRows = [...bySymbol.entries()].map(([symbol, amount]) => ({ symbol, amount, sharePct: (amount / equity) * 100 }))
    .sort((a, b) => b.sharePct - a.sharePct);
  const groupRows = [...byGroup.entries()].map(([group, row]) => ({
    group, amount: row.total, symbols: [...row.symbols], sharePct: (row.total / equity) * 100
  })).sort((a, b) => b.sharePct - a.sharePct);
  const topSymbol = symbolRows[0];
  const topGroup = groupRows[0];
  const symbolOver = topSymbol && topSymbol.sharePct > MAX_SINGLE_CONCENTRATION_PCT;
  const groupOver = topGroup && topGroup.sharePct > MAX_GROUP_CONCENTRATION_PCT;
  if (!symbolOver && !groupOver) return null;
  const evidence = [];
  if (symbolOver) evidence.push(`${topSymbol.symbol}: ${pct(topSymbol.sharePct)} van het vermogen (grens ${MAX_SINGLE_CONCENTRATION_PCT}%).`);
  if (groupOver) evidence.push(`Groep ${topGroup.group}: ${pct(topGroup.sharePct)} van het vermogen via ${topGroup.symbols.join(", ")} (grens ${MAX_GROUP_CONCENTRATION_PCT}%).`);
  return makeChoice("concentratie", {
    title: "Concentratie in de portefeuille beoordelen",
    detail: `Grootste positie ${topSymbol.symbol} ${pct(topSymbol.sharePct)}; grootste groep ${topGroup.group} ${pct(topGroup.sharePct)} van het vermogen.`,
    tone: "warning",
    recommendation: "Beperk nieuwe instappen in dezelfde munt of groep tot de concentratie weer onder de grens ligt.",
    options: [["concentratie_beperken", "Concentratie beperken"], ["uitstellen", "Uitstellen"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function extractMove(row) {
  if (!row || typeof row !== "object") return null;
  const nested = row.changePct && typeof row.changePct === "object" ? row.changePct
    : row.changes && typeof row.changes === "object" ? row.changes : null;
  const window = cleanText(row.window || row._window || row.period || row.timeframe, 12);
  const windowLabel = { m30: "30m", h1: "1u", h4: "4u", h24: "24u" }[window] || window;
  if (nested) {
    if (window && isNum(Number(nested[window]))) return { pct: Number(nested[window]), period: windowLabel };
    const fieldList = [["1u", nested.h1], ["1u", nested.m1h], ["1u", nested.hour1], ["4u", nested.h4],
      ["24u", nested.h24], ["24u", nested.day], ["30m", nested.m30]];
    let best = null;
    for (const [period, value] of fieldList) {
      const number = Number(value);
      if (value !== null && value !== undefined && Number.isFinite(number) && (!best || Math.abs(number) > Math.abs(best.pct))) {
        best = { pct: number, period };
      }
    }
    return best;
  }
  if (typeof row.changePct === "number" && Number.isFinite(row.changePct)) {
    return { pct: row.changePct, period: windowLabel || "24u" };
  }
  const direct = [["1u", row.change1hPct ?? row.h1Pct ?? row.changeH1], ["4u", row.change4hPct ?? row.h4Pct ?? row.changeH4],
    ["24u", row.change24hPct ?? row.h24Pct ?? row.change24h], ["24u", row.pct ?? row.change]];
  let best = null;
  for (const [period, value] of direct) {
    const number = Number(value);
    if (value !== null && value !== undefined && Number.isFinite(number) && (!best || Math.abs(number) > Math.abs(best.pct))) {
      best = { pct: number, period };
    }
  }
  return best;
}

function moverChoice(coinTime) {
  if (!coinTime || typeof coinTime !== "object") return null;
  const rows = [];
  for (const key of ["movers", "topMovers", "strongMoves", "topGainers", "topLosers"]) {
    if (Array.isArray(coinTime[key])) rows.push(...coinTime[key].filter((row) => row && typeof row === "object"));
  }
  if (Array.isArray(coinTime.items)) rows.push(...coinTime.items.filter((row) => row && typeof row === "object"));
  if (Array.isArray(coinTime.symbols)) rows.push(...coinTime.symbols.filter((row) => row && typeof row === "object"));
  const bySymbol = new Map();
  for (const row of rows) {
    const symbol = cleanText(row.symbol || row.market, 20).toUpperCase();
    const move = extractMove(row);
    if (!symbol || !move || Math.abs(move.pct) < MOVERS_MIN_ABS_PCT) continue;
    const current = bySymbol.get(symbol);
    if (!current || Math.abs(move.pct) > Math.abs(current.pct)) bySymbol.set(symbol, { symbol, ...move });
  }
  const movers = [...bySymbol.values()].sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 3);
  if (!movers.length) return null;
  const evidence = movers.map((row) => `${row.symbol}: ${pct(row.pct, true)} in ${row.period}`);
  const summary = cleanText(coinTime.summary, 200);
  return makeChoice("muntbeweging", {
    title: "Sterke muntbeweging beoordelen",
    detail: summary && /bewoog|bewogen|stijger|daler|mover/i.test(summary)
      ? summary : `${movers.length} munt${movers.length === 1 ? "" : "en"} bewogen minstens ${MOVERS_MIN_ABS_PCT}% in de geanalyseerde periode.`,
    tone: "warning",
    recommendation: "Bekijk de beweging per tijd in de muntanalyse; claim geen oorzaak en pas geen regel aan zonder herhaalde meting.",
    options: [["analyse_bekijken", "Analyse bekijken"], ["meer_meten", "Meer meten"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function trialMeterChoice(trialPromotion) {
  if (!trialPromotion || typeof trialPromotion !== "object") return null;
  const rows = Array.isArray(trialPromotion.items) ? trialPromotion.items.filter((row) => row && typeof row === "object") : [];
  const waiting = rows.filter((row) => ["meer_meten", "onbeslist"].includes(row.verdict));
  if (!waiting.length) return null;
  const names = unique(waiting.map((row) => row.name || row.id));
  const evidence = waiting.slice(0, MAX_EVIDENCE).map((row) =>
    `${row.name || row.id}: ${row.verdict || "meer meten"}${Number.isFinite(Number(row.tradesCount)) ? ` (${Number(row.tradesCount)} trades)` : ""}${Array.isArray(row.reasons) && row.reasons[0] ? ` — ${row.reasons[0]}` : ""}`);
  return makeChoice("proefmeting", {
    title: "Proefmetingen voortzetten",
    detail: `${waiting.length} proefportfolio${waiting.length === 1 ? "" : "'s"} heeft nog niet alle vaste promotiecriteria gehaald.`,
    tone: "neutral",
    recommendation: "Laat de proeven doorlopen en wijzig geen officiële regel zonder de vaste promotieregel.",
    options: [["proef_voortzetten", "Proef voortzetten"], ["uitstellen", "Uitstellen"], ["geen_wijziging", "Geen wijziging"]],
    evidence
  });
}

function paperResultChoice({ ledger, portfolio }) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const closedEvents = events.filter((event) => event && event.type === "closed");
  const ledgerClosed = closedEvents.length;
  const portfolioClosed = Math.max(0, Number(portfolio?.closedTrades) || 0);
  if (ledgerClosed <= 0 && portfolioClosed <= 0) return null;
  const closed = Math.max(ledgerClosed, portfolioClosed);
  const netPnl = isNum(Number(portfolio?.netPnl)) ? Number(portfolio.netPnl)
    : isNum(Number(ledger?.realized)) ? Number(ledger.realized) : null;
  const evidence = [];
  if (isNum(netPnl)) evidence.push(`Netto resultaat: ${eur(netPnl)}.`);
  evidence.push(`${closed} afgesloten papertrade${closed === 1 ? "" : "s"} vastgelegd.`);
  if (isNum(Number(portfolio?.roiPct))) evidence.push(`Rendement: ${pct(Number(portfolio.roiPct), true)}.`);
  if (isNum(Number(portfolio?.winRatePct))) evidence.push(`Trefferpercentage: ${pct(Number(portfolio.winRatePct))}.`);
  return makeChoice("papierresultaat", {
    title: "Papierresultaat beoordelen",
    detail: `De paperbot sloot ${closed} trade${closed === 1 ? "" : "s"} af${isNum(netPnl) ? ` met netto ${eur(netPnl)}` : ""}.`,
    tone: isNum(netPnl) ? (netPnl < 0 ? "warning" : "neutral") : "neutral",
    recommendation: "Beoordeel resultaat, kosten en gemiste kansen; wijzig geen officiële regel zonder voldoende trades.",
    options: [["resultaat_beoordelen", "Resultaat beoordelen"], ["meer_meten", "Meer meten"], ["geen_wijziging", "Geen wijziging"]],
    evidence: evidence.slice(0, MAX_EVIDENCE)
  });
}

function fallbackChoice() {
  return makeChoice("geen_wijziging", {
    title: "Geen wijziging deze week",
    detail: "Er zijn geen concrete signalen die om een besliskeuze vragen.",
    tone: "neutral",
    recommendation: "Handhaaf de vaste regels en meet verder.",
    options: [["geen_wijziging", "Geen wijziging"]],
    evidence: []
  });
}

export function buildWeeklyReview({ ledger = null, portfolio = null, actionCenter = null, trialPromotion = null,
  botValue = null, adviceStability = null, liveRehearsal = null, orderDrills = null, coinTime = null,
  recoveryWizard = null, previousReview = null, now = Date.now() } = {}) {
  const at = isNum(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const week = weeklyKey(at);
  const previous = normalizeWeeklyReview(previousReview);
  const priorDecisions = previous.weekKey && previous.weekKey === week ? previous.decisions : [];
  const candidates = [];
  const add = (choice) => {
    if (choice && !candidates.some((row) => row.id === choice.id)) candidates.push(choice);
  };

  // Prioriteit: veiligheid en herstel eerst, daarna uitvoering en proeven.
  add(recoveryChoice({ recoveryWizard, actionCenter }));
  add(drillChoice(orderDrills));
  add(rehearsalChoice(liveRehearsal));
  add(promotionChoice(trialPromotion));
  add(botValueChoice(botValue));
  add(stabilityChoice(adviceStability));
  add(concentrationChoice({ portfolio, ledger }));
  add(moverChoice(coinTime));

  if (candidates.length < MAX_WEEKLY_CHOICES) add(paperResultChoice({ ledger, portfolio }));
  if (candidates.length < MAX_WEEKLY_CHOICES) add(trialMeterChoice(trialPromotion));

  let choices = candidates.slice(0, MAX_WEEKLY_CHOICES);
  if (!choices.length) choices = [fallbackChoice()];
  const base = normalizeWeeklyReview({ version: WEEKLY_REVIEW_VERSION, weekKey: week, generatedAt: at,
    choices, decisions: priorDecisions, note: NOTE });
  const realCount = base.choices.filter((choice) => choice.id !== "geen_wijziging").length;
  const decided = base.decisions.length;
  const summary = realCount
    ? `${realCount} besliskeuze${realCount === 1 ? "" : "s"} deze week: ${base.choices.map((choice) => choice.title.toLowerCase()).join("; ")}.${decided ? ` ${decided} vastgelegd.` : ""}`
    : `Geen wijziging deze week: er zijn geen concrete signalen die om een besliskeuze vragen.${decided ? ` ${decided} vastgelegd.` : ""}`;
  return normalizeWeeklyReview({ ...base, summary });
}

// Legt alleen een expliciete eigenaarskeuze vast in het beslisdagboek. De
// keuze moet bestaan in de huidige review en het gekozen optie-id moet daar
// echt bij horen; er wordt niets uitgevoerd en niets aan regels veranderd.
export function applyWeeklyDecision(previousReview, { choiceId = null, option = "geen_wijziging", note = "", now = Date.now() } = {}) {
  const review = normalizeWeeklyReview(previousReview);
  const wantedChoice = cleanId(choiceId);
  const wantedOption = cleanId(option) || "geen_wijziging";
  const choice = review.choices.find((row) => row.id === wantedChoice);
  if (!choice) return { ok: false, error: "unknown_choice", review, choice: null, decision: null };
  const selected = choice.options.find((row) => row.id === wantedOption);
  if (!selected) return { ok: false, error: "unknown_option", review, choice, decision: null };
  const at = isNum(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const decision = { choiceId: choice.id, option: selected.id, label: selected.label,
    note: cleanText(note, 240) || null, at, weekKey: review.weekKey };
  // Eén beslissing per keuze per week; een latere keuze vervangt de eerdere.
  const decisions = review.decisions
    .filter((row) => !(row.choiceId === choice.id && row.weekKey === review.weekKey))
    .concat(decision).slice(-MAX_WEEKLY_DECISIONS);
  const next = normalizeWeeklyReview({ ...review, decisions });
  return { ok: true, error: null, review: next, choice: next.choices.find((row) => row.id === choice.id) || choice,
    decision: next.decisions.find((row) => row.choiceId === choice.id && row.at === decision.at) || decision };
}
