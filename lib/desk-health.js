// Compact health data for the live desk and an owner-triggered self-check.
// The normal desk build adds no extra Redis commands; only the explicit
// self-check writes the current journal back and reads the storage meter.
import { STORAGE_LIMITS } from "./storage-budget.js";

const round = (value, digits) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function budgetSnapshot(budget) {
  if (!budget || !Number.isFinite(budget.bytes) || !Number.isFinite(budget.limitBytes)) return null;
  return {
    day: budget.day || null, lane: budget.lane || "sources",
    usedBytes: budget.bytes, limitBytes: budget.limitBytes,
    usedCommands: Number.isFinite(budget.commands) ? budget.commands : 0,
    limitCommands: Number.isFinite(budget.limitCommands) ? budget.limitCommands : null,
    percentBytes: budget.limitBytes > 0 ? round((budget.bytes / budget.limitBytes) * 100, 1) : null,
    percentCommands: Number.isFinite(budget.limitCommands) && budget.limitCommands > 0
      ? round((budget.commands / budget.limitCommands) * 100, 1) : null
  };
}

export function marketHealth({ tickersOk, marketsOk, failedCandles = 0, candleCount = 0, orderBookOk, tradesOk,
  orderBookLevels = 0, tradeCount = 0, tickerAt = null, fetchedAt = null, scanned = 0, cacheTtlMs = 0, cached = false }) {
  return {
    tickersOk: Boolean(tickersOk), marketsOk: Boolean(marketsOk),
    candlesOk: tickersOk && failedCandles === 0 && candleCount > 0,
    failedCandles, candleCount, orderBookOk: Boolean(orderBookOk), tradesOk: Boolean(tradesOk),
    orderBookLevels, tradeCount, scanned, tickerAt, fetchedAt, cacheTtlMs, cached
  };
}

function overallBudgetCheck(status) {
  const used = status?.used && typeof status.used === "object" ? status.used : {};
  const parts = Object.entries(STORAGE_LIMITS).map(([lane, limits]) => {
    const row = used[lane] || { bytes: 0, commands: 0 };
    return { lane, percentBytes: round((row.bytes / limits.bytes) * 100, 1), percentCommands: round((row.commands / limits.commands) * 100, 1) };
  });
  const highest = parts.reduce((top, row) => !top || Math.max(row.percentBytes, row.percentCommands) > Math.max(top.percentBytes, top.percentCommands) ? row : top, null);
  return { parts, highest, ok: Boolean(highest) && highest.percentBytes < 95 && highest.percentCommands < 95 };
}

// Optional dependencies keep this testable without Redis or the network.
export async function runDeskSelfCheck({ health, journal, strategyReport = null, storageConfigured,
  writeJournal, readBudget, startedAt = Date.now(), now = Date.now(), finishedAt } = {}) {
  const checks = [];
  const add = (id, label, ok, detail, optional = false) => checks.push({ id, label, ok: Boolean(ok), detail, optional });
  const market = health?.market || {};
  add("markt", "Bitvavo-marktdata", market.tickersOk && market.candlesOk,
    `${market.scanned || 0} tickers, ${market.candleCount || 0} kaarsen, ${market.failedCandles || 0} mislukte reeksen`);
  add("orderboek", "Orderboek", market.orderBookOk, `${market.orderBookLevels || 0} niveaus gelezen`);
  add("trades", "Markttrades", market.tradesOk, `${market.tradeCount || 0} recente trades gelezen`);
  const storageOk = Boolean(storageConfigured) && Boolean(health?.storage?.readOk);
  add("opslag", "Opslag lezen", storageOk, storageOk ? "Papierregister, inbox en journaal zijn leesbaar."
    : storageConfigured ? "De opslag is gekoppeld, maar lezen lukte nu niet." : "Geen blijvende opslag gekoppeld.");

  let journalOk = false, journalDetail = "Geen blijvende opslag gekoppeld.";
  if (storageConfigured && typeof writeJournal === "function") {
    try {
      await writeJournal(journal);
      journalOk = true;
      journalDetail = "Het journaal is naar de opslag geschreven.";
    } catch (error) {
      journalDetail = error?.budget ? "Het dagbudget voor opslag is bereikt." : "Schrijven naar de opslag is mislukt.";
    }
  }
  add("journaal", "Journaal opslaan", journalOk, journalDetail);

  let budgetOk = false, budgetDetail = "Opslagbudget is niet gelezen.";
  if (typeof readBudget === "function") {
    try {
      const status = await readBudget();
      const summary = overallBudgetCheck(status);
      budgetOk = summary.ok;
      budgetDetail = summary.highest
        ? `Hoogste gebruik: ${summary.highest.lane} ${summary.highest.percentBytes}% bytes en ${summary.highest.percentCommands}% opdrachten.`
        : "Nog geen opslagverbruik vandaag.";
      if (status?.unavailable) { budgetOk = false; budgetDetail = "Opslagbudget is nu niet leesbaar."; }
    } catch (error) {
      budgetDetail = error?.budget ? "Het dagbudget voor de statuslezing is bereikt." : "Opslagbudget is nu niet leesbaar.";
    }
  }
  add("budget", "Opslagbudget", budgetOk, budgetDetail, true);
  const research = health?.research || null;
  const researchOk = !research || !research.candidates || research.complete === research.candidates;
  add("onderzoek", "SCOUT-onderzoek", researchOk,
    !research || !research.candidates ? "Geen SCOUT-kandidaat deze ronde." :
      `${research.complete} van ${research.candidates} kandidaten volledig gelezen${research.failedFields ? `; ${research.failedFields} onderdelen ontbreken` : ""}.`, true);
  add("strategie", "Strategierapport", Boolean(strategyReport),
    strategyReport ? "Strategierapport gevonden." : "Geen strategierapport gevonden; JOURNAL meldt geen run.", true);

  return {
    checkedAt: now, durationMs: Math.max(0, (Number.isFinite(finishedAt) ? finishedAt : Date.now()) - startedAt),
    ok: checks.filter((check) => !check.optional).every((check) => check.ok), checks
  };
}
