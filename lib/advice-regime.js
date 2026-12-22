// Advieskwaliteit per marktregime, direct naast het huidige advies. Gebruikt
// alleen bestaande contextmetingen en toont eerlijk kleine steekproeven.
import { wilsonBand } from "./expected-value.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 1) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const REGIMES = ["risk-on", "neutral", "risk-off", "unknown"];
const LABELS = { "risk-on": "Risk-on", neutral: "Neutraal", "risk-off": "Risk-off", unknown: "Onbekend" };
const SMALL_SAMPLE = 10;
const NEGATIVE_MIN_SAMPLE = 5;

function normalizeRegime(value) {
  const text = String(value || "").toLowerCase();
  return REGIMES.includes(text) ? text : "unknown";
}

function rowsFromContext(contextScoreboard) {
  if (Array.isArray(contextScoreboard?.rows)) return contextScoreboard.rows;
  const stats = contextScoreboard?.stats && typeof contextScoreboard.stats === "object" ? contextScoreboard.stats : null;
  if (!stats) return [];
  return Object.entries(stats).map(([key, row]) => ({
    key, n: Number(row?.n) || 0, hits: Number(row?.hits) || 0,
    hitRatePct: row?.n > 0 ? (Number(row.hits) / Number(row.n)) * 100 : null,
    avgNetPct: row?.n > 0 ? (Number(row.sumNetPct) / Number(row.n)) : null
  }));
}

function parseRow(row) {
  const parts = String(row?.key || "").split("|");
  const scope = parts[0];
  if (!["advice", "score", "regime"].includes(scope)) return null;
  const regime = normalizeRegime(scope === "regime" ? parts[1] : parts[1]);
  const value = scope === "regime" ? null : parts.slice(2).join("|");
  const n = Math.max(0, Math.floor(Number(row?.n) || 0));
  if (!(n > 0)) return null;
  const hits = isNum(Number(row?.hits)) ? Number(row.hits)
    : isNum(Number(row?.hitRatePct)) ? Math.round((Number(row.hitRatePct) / 100) * n)
      : Math.round((Number(row?.hitRate) || 0) * n);
  const band = wilsonBand(hits, n);
  const hitRatePct = isNum(Number(row?.hitRatePct)) ? Number(row.hitRatePct) : n > 0 ? (hits / n) * 100 : null;
  return {
    key: String(row?.key || ""), scope, regime, value,
    label: scope === "regime" ? LABELS[regime] : `${scope === "advice" ? "Advies" : "Score"} ${value || "—"}`,
    n, hits, hitRatePct: round(hitRatePct, 1),
    avgNetPct: round(Number(row?.avgNetPct), 2),
    lowPct: isNum(band.low) ? round(band.low * 100, 1) : null,
    highPct: isNum(band.high) ? round(band.high * 100, 1) : null,
    smallSample: n < SMALL_SAMPLE
  };
}

export function summarizeAdviceRegime({ contextScoreboard = null, advice = null, regime = "unknown", now = Date.now() } = {}) {
  const currentRegime = normalizeRegime(regime);
  const rows = rowsFromContext(contextScoreboard).map(parseRow).filter(Boolean);
  // Bewaar alleen de nieuwste meetwaarden als een samenvatting per ongeluk
  // dubbele sleutels bevat; de bron hoort al uniek te zijn.
  const currentRows = rows.filter((row) => row.regime === currentRegime)
    .sort((a, b) => (a.scope === "advice" ? -1 : 0) - (b.scope === "advice" ? -1 : 0) || b.n - a.n || a.label.localeCompare(b.label));
  const otherMap = new Map();
  for (const row of rows.filter((item) => item.regime !== currentRegime)) {
    const entry = otherMap.get(row.regime) || { regime: row.regime, label: LABELS[row.regime], n: 0, weightedNet: 0, rows: 0 };
    entry.n += row.n;
    entry.rows += 1;
    if (isNum(row.avgNetPct)) entry.weightedNet += row.avgNetPct * row.n;
    otherMap.set(row.regime, entry);
  }
  const otherRows = [...otherMap.values()].map((entry) => ({
    regime: entry.regime, label: entry.label, n: entry.n, rows: entry.rows,
    avgNetPct: entry.n > 0 ? round(entry.weightedNet / entry.n, 2) : null
  })).sort((a, b) => b.n - a.n);

  const snapshot = advice?.advisor && typeof advice.advisor === "object" ? advice.advisor : advice;
  const currentAdvice = {
    verdict: snapshot?.verdict || null, symbol: snapshot?.symbol || null,
    score: isNum(Number(snapshot?.score)) ? Number(snapshot.score) : null
  };
  const warnings = [];
  if (!currentRows.length) {
    warnings.push(`Nog geen afgeronde adviezen in het huidige regime (${LABELS[currentRegime]}).`);
  }
  const small = currentRows.filter((row) => row.smallSample);
  if (small.length) {
    warnings.push(`Kleine steekproef in dit regime: ${small.slice(0, 3).map((row) => `${row.label} ${row.n}/${SMALL_SAMPLE}`).join(", ")}. Behandel dit als indicatie, niet als bewijs.`);
  }
  if (["KOOP", "KOOPKANDIDAAT", "VERKOOP"].includes(currentAdvice.verdict) && currentAdvice.symbol) {
    const matching = currentRows.filter((row) => row.scope === "advice" && row.value === currentAdvice.verdict);
    const negative = matching.find((row) => isNum(row.avgNetPct) && row.avgNetPct < 0 && row.n >= NEGATIVE_MIN_SAMPLE);
    if (negative) {
      warnings.push(`Het huidige regime (${LABELS[currentRegime]}) liet voor ${currentAdvice.verdict} gemiddeld ${negative.avgNetPct}% netto zien over ${negative.n} gevallen. Wees voorzichtig met dit advies.`);
    }
  }
  const bigEnough = currentRows.filter((row) => !row.smallSample);
  const summary = !currentRows.length
    ? `Nog geen gemeten advieskwaliteit voor regime ${LABELS[currentRegime]}.`
    : `${currentRows.length} gemeten reeksen in ${LABELS[currentRegime]}; ${bigEnough.length} met minstens ${SMALL_SAMPLE} gevallen.` +
      (warnings.length ? ` ${warnings[0]}` : " De band toont de onzekerheid rond de gemeten trefkans.");
  return {
    asOf: now, currentRegime, currentRegimeLabel: LABELS[currentRegime],
    currentRows, otherRows, currentAdvice, warnings, summary,
    smallSampleThreshold: SMALL_SAMPLE,
    note: "Advieskwaliteit per marktregime uit bestaande metingen na 4 uur, netto na 0,5% retourkosten. Een hoge trefkans op weinig gevallen is geen bewijs en geen voorspelling; dit advies blijft observatie."
  };
}
