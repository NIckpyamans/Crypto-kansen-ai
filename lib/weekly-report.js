// Wekelijks leerrapport: één overzicht met resultaat, kosten, gemiste kansen,
// regelafwijkingen, meldingskwaliteit en één voorgestelde volgende proef.
// Alleen-lezen: dit verandert geen regel en plaatst geen order.
import { summarizeAlertQuality } from "./alert-quality.js";
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const eur = (value) => isNum(value) ? `€${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}` : "—";
const pct = (value, digits = 1) => isNum(value) ? `${new Intl.NumberFormat("nl-NL", { signDisplay: "always", maximumFractionDigits: digits }).format(value)}%` : "—";
const text = (value, limit = 500) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
export const WEEKLY_REPORT_INTERVAL_MS = 7 * 24 * 3600000;

export function weekKeyFor(at = Date.now()) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function weeklyReportDue(lastAt, now = Date.now(), intervalMs = WEEKLY_REPORT_INTERVAL_MS) {
  if (!isNum(Number(lastAt)) || Number(lastAt) <= 0) return false;
  const interval = isNum(Number(intervalMs)) && Number(intervalMs) > 0 ? Number(intervalMs) : WEEKLY_REPORT_INTERVAL_MS;
  return now - Number(lastAt) >= interval;
}

// Volledig rapport voor het dashboard, uit de samenvattingen die de desk al
// berekent. Onbekende onderdelen worden overgeslagen zonder te falen.
export function buildWeeklyReport({ portfolio = null, leaderboard = null, shadowPortfolios = null, regiePortfolio = null,
  liveExecutionReport = null, forensics = null, blockerOutcomes = null, ruleVersions = null, opsHealth = null,
  alertQuality = null, now = Date.now() } = {}) {
  const weekKey = weekKeyFor(now);
  const from = now - WEEKLY_REPORT_INTERVAL_MS;
  const sections = [];
  const highlights = [];

  const resultLines = [];
  if (portfolio) {
    resultLines.push(`Paperbot: vermogen ${eur(Number(portfolio.equity))}, netto ${eur(Number(portfolio.netPnl))} (${pct(Number(portfolio.roiPct))}), ${Number(portfolio.closedTrades) || 0} afgesloten trades (${Number(portfolio.wins) || 0} winst / ${Number(portfolio.losses) || 0} verlies).`);
    highlights.push(`Paperbot netto ${eur(Number(portfolio.netPnl))} (${pct(Number(portfolio.roiPct))}).`);
  }
  const ranking = Array.isArray(leaderboard?.ranking) ? leaderboard.ranking : [];
  if (ranking.length) {
    const top = ranking[0];
    resultLines.push(`Beste strategie: ${top.name} met ${pct(top.roiPct)}${top.trades !== undefined ? ` (${top.trades} trades)` : ""}.`);
    for (const row of ranking.slice(0, 4)) {
      resultLines.push(`${row.rank}. ${row.name}: ${pct(row.roiPct)} · ${eur(row.netPnl)} · ${row.trades} trades · ${row.verdict}.`);
    }
    const bench = leaderboard.benchmarks || {};
    if (isNum(Number(bench.btcPct)) || isNum(Number(bench.basketPct))) {
      resultLines.push(`IJkpunten: contant 0,0%, BTC ${pct(Number(bench.btcPct))}, mandje ${pct(Number(bench.basketPct))}.`);
    }
  } else if (shadowPortfolios?.items?.length) {
    resultLines.push(`${shadowPortfolios.items.length} proefportfolio's lopen mee.`);
  }
  if (liveExecutionReport?.count) {
    resultLines.push(`Live: ${liveExecutionReport.count} echte trades, gemiddeld verschil met papier ${eur(Number(liveExecutionReport.totals?.avgDifferenceEur))}, spread bij besluit ${pct(Number(liveExecutionReport.totals?.avgEntrySpreadPct), 2)}.`);
  }
  if (resultLines.length) sections.push({ key: "resultaat", title: "Resultaat", lines: resultLines });

  const fair = leaderboard?.fairComparison || null;
  const fairLines = [];
  if (fair) {
    fairLines.push(fair.note);
    if (fair.timing?.note) fairLines.push(`Timing: ${fair.timing.note}`);
    if (fair.advice?.note) fairLines.push(`Adviesbron: ${fair.advice.note}`);
  }
  const primary = leaderboard?.validation?.primaryTest || null;
  if (primary) fairLines.push(`Hoofdtoets: ${primary.hypothesis} Alleen paperbot en REGIE tellen als bewijs; proefportfolio's zijn verkenning.`);
  if (fairLines.length) sections.push({ key: "eerlijk", title: "Eerlijke vergelijking", lines: fairLines });

  const costLines = [];
  if (isNum(Number(leaderboard?.ranking?.[0]?.costDragPct))) {
    costLines.push(`Kosten vertegenwoordigen ${pct(Number(leaderboard.ranking[0].costDragPct), 2)} van het startvermogen bij de paperbot.`);
  }
  if (isNum(Number(liveExecutionReport?.totals?.avgEntrySpreadPct))) {
    costLines.push(`Gemiddelde spread bij een live besluit: ${pct(Number(liveExecutionReport.totals.avgEntrySpreadPct), 2)}.`);
  }
  if (isNum(Number(liveExecutionReport?.totals?.avgDifferenceEur))) {
    costLines.push(`Gemiddeld uitvoeringsverschil live versus papier: ${eur(Number(liveExecutionReport.totals.avgDifferenceEur))} per trade.`);
  }
  if (isNum(Number(forensics?.avgExitQualityPct))) {
    costLines.push(`Exitkwaliteit paperbot: ${pct(Number(forensics.avgExitQualityPct))} van de gunstige beweging verzilverd.`);
  }
  if (costLines.length) sections.push({ key: "kosten", title: "Kosten en uitvoering", lines: costLines });

  const blockerLines = [];
  for (const row of (Array.isArray(blockerOutcomes?.items) ? blockerOutcomes.items : []).slice(0, 3)) {
    if (!row) continue;
    blockerLines.push(`${row.label || row.code || "Blokkade"}: ${row.verdict || "onbeslist"}${isNum(Number(row.meanNetPct)) ? ` (${pct(Number(row.meanNetPct))} netto)` : ""}.`);
  }
  if (blockerLines.length) sections.push({ key: "gemist", title: "Gemiste kansen en blokkades", lines: blockerLines });

  const ruleLines = [];
  if (ruleVersions) {
    ruleLines.push(ruleVersions.id ? `Vastgezette regelversie: ${ruleVersions.id}.` : "Regelversie is nog niet vastgezet.");
    if (ruleVersions.changedSincePinned) ruleLines.push(`Let op: de huidige regels wijken af van de vastgezette versie. ${text(ruleVersions.note, 200)}`);
    else ruleLines.push("Geen afwijking tussen code en vastgezette regelversie.");
  }
  if (ruleLines.length) sections.push({ key: "regels", title: "Regelversie", lines: ruleLines });

  const alertLines = [];
  const alerts = opsHealth?.alerts || null;
  if (alerts) {
    alertLines.push(`Meldingsaflevering: status ${alerts.status || "onbekend"}${alerts.deadLetterCount ? `, ${alerts.deadLetterCount} definitief mislukt` : ""}${alerts.consecutiveFailures ? `, ${alerts.consecutiveFailures} opeenvolgende fouten` : ""}.`);
  }
  if (alertQuality) {
    const totals = alertQuality.totals || {};
    if (totals.total) {
      alertLines.push(`Meldingen beoordeeld: ${totals.total}× (${totals.opened || 0} bekeken, ${totals.acted || 0} nuttig, ${totals.dismissed || 0} weggeklikt; ${pct(Number(totals.usefulRatePct))} nuttig).`);
    } else alertLines.push("Nog geen beoordelingen van meldingen ontvangen.");
    if (alertQuality.autoMuted?.length) alertLines.push(`Automatisch gedempt: ${alertQuality.autoMuted.join(", ")}.`);
    if (alertQuality.deprioritized?.length) alertLines.push(`Prioriteit verlaagd: ${alertQuality.deprioritized.join(", ")}.`);
  }
  if (alertLines.length) sections.push({ key: "meldingen", title: "Meldingen", lines: alertLines });

  let experiment = "Blijf meten met dezelfde regels; er is nog te weinig bewijs voor een wijziging.";
  if (ranking.some((row) => row.kind === "paper" && row.verdict === "slechter na kosten")) {
    experiment = "Test één regelwijziging (stop, doel of instapfilter) eerst in een aparte proefportefeuille en vergelijk met de paperbot.";
  } else if (ranking.some((row) => row.kind === "paper" && row.verdict === "beter na kosten")) {
    experiment = "Houd de bewezen regel vast en test alleen nog kleine kosten- of uitvoeringsverbeteringen in een proefportefeuille.";
  }
  sections.push({ key: "volgende", title: "Volgende proef", lines: [experiment] });

  const title = `Weekoverzicht Crypto Kansen AI · ${weekKey}`;
  return { weekKey, from, to: now, generatedAt: now, title, highlights, sections,
    experiment, text: text(highlights.join(" ") || "Nog geen resultaten deze week.", 500),
    note: "Automatisch weekoverzicht uit bestaande metingen. Het wijzigt geen regel en plaatst geen order." };
}

// Compacte melding voor externe kanalen, alleen wanneer een week vol is.
export function cronWeeklyReportItem(state, { now = Date.now(), env = process.env } = {}) {
  const previous = isNum(Number(state?.weeklyReportAt)) && Number(state.weeklyReportAt) > 0
    ? Number(state.weeklyReportAt) : isNum(Number(state?.startedAt)) && Number(state.startedAt) > 0 ? Number(state.startedAt) : null;
  if (previous === null || !weeklyReportDue(previous, now)) return null;
  const events = Array.isArray(state?.events) ? state.events : [];
  const closed = events.filter((event) => event?.type === "closed" && isNum(Number(event.net)));
  const realized = isNum(Number(state?.realized)) ? Number(state.realized) : closed.reduce((sum, event) => sum + Number(event.net), 0);
  const wins = Math.max(0, Math.floor(Number(state?.wins) || 0));
  const losses = Math.max(0, Math.floor(Number(state?.losses) || 0));
  const liveTrades = Array.isArray(state?.live?.trades) ? state.live.trades : [];
  const livePnl = liveTrades.reduce((sum, trade) => sum + (isNum(Number(trade?.pnlEur)) ? Number(trade.pnlEur) : 0), 0);
  const deadLetters = Array.isArray(state?.alertDelivery?.deadLetters) ? state.alertDelivery.deadLetters.length : 0;
  const autoMuted = state?.alertQuality && typeof state.alertQuality === "object"
    ? summarizeAlertQuality(state.alertQuality, { now }).autoMuted : [];
  const parts = [
    `Paperbot netto ${eur(realized)} (${wins} winst / ${losses} verlies, ${closed.length} trades).`,
    liveTrades.length ? `Echt: ${liveTrades.length} trades, netto ${eur(livePnl)}.` : "Echt: nog geen trades.",
    deadLetters ? `${deadLetters} melding(en) definitief mislukt.` : "Geen mislukte meldingen.",
    autoMuted.length ? `Automatisch gedempt: ${autoMuted.join(", ")}.` : null,
    "Details in de AI-desk."
  ].filter(Boolean);
  return { id: `weekly_report|${weekKeyFor(now)}`, kind: "weekly_report", priority: 3, tone: "neutral",
    title: "Weekoverzicht Crypto Kansen AI", text: text(parts.join(" "), 340), symbol: null, at: now };
}

export { text as weeklyText };
