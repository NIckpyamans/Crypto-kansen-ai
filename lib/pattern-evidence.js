// Gedeelde, alleen-lezen patroonstatistiek voor opslag, bots en dashboard.
// Geen orders en geen wijziging van officiële paperbotregels.
export const PATTERN_VERSION = "pattern-rules-v2";
export const MIN_PATTERN_SAMPLES = 30;
export const MIN_COVERAGE_PCT = 60;
export const PATH_TARGET_PCT = 2;
export const PATH_STOP_PCT = -1;
export const HORIZON_HOURS = Object.freeze([1, 4, 24, 72]);
export const SETUP_KEYS = Object.freeze(["trendFollowing", "breakout", "pullback", "meanReversion", "momentum"]);
export const PATTERN_KEYS = Object.freeze(["hammer", "bullishEngulfing", "bearishEngulfing", "threeInsideUp"]);
export const FRAME_KEYS = Object.freeze(["5m", "15m", "1u", "4u"]);
const HOUR = 3600000;

export const SETUP_LABELS = Object.freeze({ trendFollowing: "trendvolgend", breakout: "uitbraak", pullback: "terugtest",
  meanReversion: "mean-reversion", momentum: "momentum" });
export const PATTERN_LABELS = Object.freeze({ hammer: "hamer", bullishEngulfing: "bullish engulfing",
  bearishEngulfing: "bearish engulfing", threeInsideUp: "three inside up" });
export const EVIDENCE_STATUS_LABELS = Object.freeze({
  insufficient: "nog geen bewijs", "low-coverage": "dekking te laag", promising: "kansrijk bewijs",
  negative: "negatief bewijs", "below-baseline": "onder basislijn", neutral: "neutraal"
});

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const pct = (value) => isNum(value) ? `${value >= 0 ? "+" : ""}${value.toFixed(2).replace(".", ",")}%` : "—";

function distribution(values) {
  const n = values.length;
  if (!n) return { averageNetPercent: null, medianNetPercent: null, hitRatePct: null,
    lowPct: null, highPct: null, stdevPct: null };
  const average = mean(values);
  const variance = n > 1 ? values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (n - 1) : 0;
  const stdev = Math.sqrt(variance);
  const margin = n > 1 ? 1.96 * stdev / Math.sqrt(n) : 0;
  return {
    averageNetPercent: average, medianNetPercent: median(values),
    hitRatePct: round(values.filter((value) => value > 0).length / n * 100, 1),
    lowPct: round(average - margin, 4), highPct: round(average + margin, 4), stdevPct: round(stdev, 4)
  };
}

function pathSummary(group) {
  const rows = group.filter((row) => row.path && row.path.samples > 0);
  const mfe = rows.map((row) => row.path.mfePct).filter(isNum);
  const mae = rows.map((row) => row.path.maePct).filter(isNum);
  const targetFirst = rows.filter((row) => row.path.firstBarrier === "target").length;
  const stopFirst = rows.filter((row) => row.path.firstBarrier === "stop").length;
  const bothFirst = rows.filter((row) => row.path.firstBarrier === "both").length;
  const targetTimes = rows.map((row) => row.path.targetMs).filter(isNum).map((ms) => ms / HOUR);
  return {
    pathCount: rows.length,
    averageMfePct: mfe.length ? round(mean(mfe), 3) : null,
    averageMaePct: mae.length ? round(mean(mae), 3) : null,
    targetFirstPct: rows.length ? round(targetFirst / rows.length * 100, 1) : null,
    stopFirstPct: rows.length ? round(stopFirst / rows.length * 100, 1) : null,
    bothFirstPct: rows.length ? round(bothFirst / rows.length * 100, 1) : null,
    averageTargetHours: targetTimes.length ? round(mean(targetTimes), 2) : null
  };
}

// Eén horizoncel met aantal, ontbrekende peilingen, dekking, mediaan,
// 95%-band en paduitkomsten. `asOf` is het moment van de laatste update.
export function metricFor(group, horizon, asOf) {
  const rows = Array.isArray(group) ? group : [];
  const dueRows = rows.filter((row) => isNum(row?.at) && asOf >= row.at + horizon * HOUR);
  const values = rows.map((row) => row?.["h" + horizon]).filter(isNum);
  const missed = rows.filter((row) => row?.["h" + horizon] === null).length;
  const pending = dueRows.filter((row) => row?.["h" + horizon] === undefined).length;
  return {
    count: values.length, missed, pending, due: dueRows.length,
    coveragePct: dueRows.length ? round(values.length / dueRows.length * 100, 1) : null,
    ...distribution(values),
    ...pathSummary(rows),
    quoteMisses: rows.reduce((sum, row) => sum + (Number.isFinite(row?.misses) ? row.misses : 0), 0)
  };
}

export function evidenceStatus(cell, baseline) {
  if (!cell || cell.count < MIN_PATTERN_SAMPLES) return "insufficient";
  if (isNum(cell.coveragePct) && cell.coveragePct < MIN_COVERAGE_PCT) return "low-coverage";
  if (!isNum(cell.averageNetPercent)) return "insufficient";
  if (isNum(cell.highPct) && cell.highPct < 0) return "negative";
  if (isNum(cell.lowPct) && cell.lowPct > 0 && isNum(baseline?.averageNetPercent)
      && cell.averageNetPercent > baseline.averageNetPercent) return "promising";
  if (isNum(baseline?.averageNetPercent) && cell.averageNetPercent < baseline.averageNetPercent) return "below-baseline";
  return "neutral";
}

export function attachEvidence(cell, baseline) {
  const edgePct = isNum(cell?.averageNetPercent) && isNum(baseline?.averageNetPercent)
    ? round(cell.averageNetPercent - baseline.averageNetPercent, 4) : null;
  const status = evidenceStatus(cell, baseline);
  return { ...cell, baselinePct: baseline?.averageNetPercent ?? null, edgePct,
    status, statusLabel: EVIDENCE_STATUS_LABELS[status] };
}

function evidenceLabel(meta) {
  const prefix = meta.fallback ? "terugval " : "";
  if (meta.kind === "bearish") return "bearish patroon";
  if (meta.kind === "emaBreak") return "EMA-breuk";
  const name = SETUP_LABELS[meta.key] || PATTERN_LABELS[meta.key] || meta.key;
  if (meta.kind === "confluence") return `${prefix}${name} samenloop ${(meta.frames || []).join("+")}`;
  return `${prefix}${name}${meta.frame ? ` ${meta.frame}` : " alle frames"}`;
}

function tagsForRow(row) {
  const tags = [];
  const prefix = row.fallback ? "fallback:" : "";
  const frames = Array.isArray(row.frames) ? row.frames : [];
  const add = (id, meta) => tags.push({ id, ...meta });
  for (const frame of frames) {
    const frameKey = frame?.frame;
    if (!FRAME_KEYS.includes(frameKey)) continue;
    for (const key of frame.patterns || []) if (PATTERN_KEYS.includes(key)) {
      add(`${prefix}pattern:${key}:${frameKey}`, { kind: "pattern", key, frame: frameKey, fallback: Boolean(row.fallback) });
    }
    for (const key of frame.setups || []) if (SETUP_KEYS.includes(key)) {
      add(`${prefix}setup:${key}:${frameKey}`, { kind: "setup", key, frame: frameKey, fallback: Boolean(row.fallback) });
    }
  }
  for (const key of row.patterns || []) if (PATTERN_KEYS.includes(key)) {
    add(`${prefix}pattern:${key}:all`, { kind: "pattern", key, frame: null, fallback: Boolean(row.fallback) });
  }
  for (const key of row.setups || []) if (SETUP_KEYS.includes(key)) {
    add(`${prefix}setup:${key}:all`, { kind: "setup", key, frame: null, fallback: Boolean(row.fallback) });
  }
  for (const item of Array.isArray(row.confluence) ? row.confluence : []) {
    if (!item || !item.key || !Array.isArray(item.frames) || item.frames.length < 2) continue;
    const kind = item.kind === "pattern" ? "pattern" : "setup";
    const framesKey = [...item.frames].filter((key) => FRAME_KEYS.includes(key)).sort().join("+");
    if (!framesKey) continue;
    add(`${prefix}confluence:${kind}:${item.key}:${framesKey}`, { kind: "confluence", key: item.key,
      frames: framesKey.split("+"), fallback: Boolean(row.fallback) });
  }
  if (row.bearish === true) add("bearish:all", { kind: "bearish", key: "bearishEngulfing", frame: null, fallback: false });
  if (row.emaBreak === true) add("emaBreak:all", { kind: "emaBreak", key: "emaBreak", frame: null, fallback: false });
  return [...new Map(tags.map((tag) => [tag.id, tag])).values()];
}

function stabilityFor(rows, asOf) {
  const recent = rows.filter((row) => row.at >= asOf - 7 * 24 * HOUR);
  const previous = rows.filter((row) => row.at >= asOf - 14 * 24 * HOUR && row.at < asOf - 7 * 24 * HOUR);
  const recentCell = metricFor(recent, 4, asOf), previousCell = metricFor(previous, 4, asOf);
  const recent4hPct = recentCell.count ? recentCell.averageNetPercent : null;
  const previous4hPct = previousCell.count ? previousCell.averageNetPercent : null;
  return { recent4hPct, previous4hPct, recentCount: recentCell.count, previousCount: previousCell.count,
    deltaPct: isNum(recent4hPct) && isNum(previous4hPct) ? round(recent4hPct - previous4hPct, 4) : null };
}

// Bouwt bewijs per patroon/setup/timeframe/samenloop/terugval, met eigen
// steekproef, dekking, basislijn en 7-daagse stabiliteit. Groepen zonder
// afgeronde peilingen worden weggelaten; de bots tonen dan "nog geen bewijs".
export function buildEvidence(rows, { baseline, baselineByRegime, asOf }) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    for (const tag of tagsForRow(row)) {
      const entry = groups.get(tag.id) || { meta: tag, rows: [] };
      entry.rows.push(row);
      groups.set(tag.id, entry);
    }
  }
  const evidence = {};
  for (const [id, { meta, rows: groupRows }] of groups) {
    const horizons = Object.fromEntries(HORIZON_HOURS.map((horizon) =>
      [horizon, attachEvidence(metricFor(groupRows, horizon, asOf), baseline?.[horizon] || baseline?.[String(horizon)])]));
    if (!Object.values(horizons).some((cell) => cell.due > 0)) continue;
    const regimes = [...new Set(groupRows.map((row) => row.regime || "unknown"))];
    // Bewaar zowel een totaalbeeld als een uitsplitsing per marktregime.
    const byRegime = Object.fromEntries(regimes.map((regime) => {
      const group = groupRows.filter((row) => (row.regime || "unknown") === regime);
      const base = baselineByRegime?.[regime] || baseline;
      return [regime, Object.fromEntries(HORIZON_HOURS.map((horizon) =>
        [horizon, attachEvidence(metricFor(group, horizon, asOf), base?.[horizon] || base?.[String(horizon)])]))];
    }));
    const cell4 = horizons[4];
    const stability = stabilityFor(groupRows, asOf);
    evidence[id] = { id, ...meta, label: evidenceLabel(meta), horizons, byRegime, stability,
      status: cell4.status, statusLabel: cell4.statusLabel, samples: cell4.count, due: cell4.due,
      coveragePct: cell4.coveragePct, net4hPct: cell4.averageNetPercent, edgePct: cell4.edgePct };
  }
  return evidence;
}

export function reviewFromEvidence(evidence) {
  const entries = Object.values(evidence || {});
  const readyGroups = entries.filter((entry) => {
    const cell = entry.horizons?.[4];
    return cell && cell.count >= MIN_PATTERN_SAMPLES
      && (cell.coveragePct === null || cell.coveragePct >= MIN_COVERAGE_PCT);
  }).map((entry) => ({
    id: entry.id, label: entry.label, samples: entry.samples, coveragePct: entry.coveragePct,
    status: entry.status, statusLabel: entry.statusLabel, net4hPct: entry.net4hPct, edgePct: entry.edgePct,
    lowPct: entry.horizons?.[4]?.lowPct ?? null, highPct: entry.horizons?.[4]?.highPct ?? null,
    fallback: entry.fallback === true
  })).sort((a, b) => (a.status === "promising" ? -1 : 0) - (b.status === "promising" ? -1 : 0)
    || b.samples - a.samples);
  const candidates = entries.filter((entry) => (entry.due || 0) > 0 && (entry.samples || 0) < MIN_PATTERN_SAMPLES)
    .sort((a, b) => (b.samples || 0) - (a.samples || 0));
  const next = candidates[0] ? { id: candidates[0].id, label: candidates[0].label,
    samples: candidates[0].samples || 0, needed: MIN_PATTERN_SAMPLES - (candidates[0].samples || 0),
    coveragePct: candidates[0].coveragePct } : null;
  return { version: PATTERN_VERSION, minimumSamples: MIN_PATTERN_SAMPLES, minimumCoveragePct: MIN_COVERAGE_PCT,
    readyCount: readyGroups.length, readyGroups: readyGroups.slice(0, 12), next };
}

export function evidenceCell(entry, regime, horizon = 4) {
  const cell = entry?.byRegime?.[regime]?.[horizon] || entry?.byRegime?.[regime]?.[String(horizon)];
  return cell || entry?.horizons?.[horizon] || entry?.horizons?.[String(horizon)] || null;
}

export function evidenceCardForItem(item, study) {
  if (!item || typeof item !== "object") return null;
  const evidence = study?.evidence && typeof study.evidence === "object" ? study.evidence : {};
  const fallback = item.fallback?.used === true;
  const primary = item.primaryFrame || item.fallback?.frame || "5m";
  const candidates = [];
  const prefixes = fallback ? ["fallback:", ""] : [""];
  const add = (kind, key, frame, frames) => {
    for (const prefix of prefixes) {
      if (kind === "confluence") candidates.push({ id: `${prefix}confluence:${key.kind}:${key.key}:${key.frames.join("+")}`, kind: "confluence", key: key.key, frame: null, frames: key.frames, fallback });
      else {
        if (frame) candidates.push({ id: `${prefix}${kind}:${key}:${frame}`, kind, key, frame, fallback });
        candidates.push({ id: `${prefix}${kind}:${key}:all`, kind, key, frame: null, fallback });
      }
    }
  };
  for (const row of item.confluence || []) {
    if (!row?.key || !Array.isArray(row.frames) || row.frames.length < 2) continue;
    add("confluence", { kind: row.kind === "pattern" ? "pattern" : "setup", key: row.key,
      frames: [...row.frames].sort() }, null, null);
  }
  for (const key of item.patterns || []) add("pattern", key, primary, null);
  for (const key of item.setups || []) add("setup", key, primary, null);
  for (const key of item.patterns || []) add("pattern", key, null, null);
  for (const key of item.setups || []) add("setup", key, null, null);
  const seen = new Set();
  const ordered = candidates.filter((candidate) => !seen.has(candidate.id) && seen.add(candidate.id));
  if (!ordered.length) return null;
  const selected = ordered.map((candidate) => ({ candidate, entry: evidence[candidate.id] }))
    .find((row) => row.entry && (row.entry.due > 0 || row.entry.samples > 0));
  const meta = selected?.candidate || ordered[0];
  const entry = selected?.entry || null;
  const regime = item.marketContext?.regime || "unknown";
  const cell = entry ? evidenceCell(entry, regime, 4) : null;
  const status = cell?.status || "insufficient";
  const samples = cell?.count || 0;
  const coveragePct = cell?.coveragePct ?? null;
  const label = entry?.label || evidenceLabel(meta);
  const contrary = [];
  if (item.bearish) contrary.push("bearish patroon");
  if (item.emaBreak) contrary.push("EMA-breuk");
  if (cell?.status === "negative") contrary.push("negatief bewijs");
  if (isNum(cell?.edgePct) && cell.edgePct < 0) contrary.push("onder basislijn");
  const coverageText = isNum(coveragePct) ? ` · dekking ${coveragePct.toFixed(0)}%` : "";
  const baseText = status === "insufficient" || status === "low-coverage"
    ? `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}/${MIN_PATTERN_SAMPLES} metingen${coverageText})`
    : `${label}: ${EVIDENCE_STATUS_LABELS[status]} · 4u ${pct(cell.averageNetPercent)} netto (${samples}×, band ${pct(cell.lowPct)} tot ${pct(cell.highPct)}${isNum(cell.edgePct) ? `, ${cell.edgePct >= 0 ? "+" : ""}${cell.edgePct.toFixed(2)}% t.o.v. basis` : ""})${coverageText}`;
  const text = `${baseText}${contrary.length ? ` · tegensignaal: ${contrary.join(", ")}` : ""}`;
  return { tagId: entry?.id || meta.id || null, label, regime, frame: meta.frame || null,
    fallback: meta.fallback === true, status, statusLabel: EVIDENCE_STATUS_LABELS[status],
    samples, due: cell?.due || 0, minimumSamples: MIN_PATTERN_SAMPLES, coveragePct,
    net4hPct: cell?.averageNetPercent ?? null, edgePct: cell?.edgePct ?? null,
    lowPct: cell?.lowPct ?? null, highPct: cell?.highPct ?? null,
    mfePct: cell?.averageMfePct ?? null, maePct: cell?.averageMaePct ?? null,
    targetFirstPct: cell?.targetFirstPct ?? null, contrary, text: text.slice(0, 220),
    shortText: (['insufficient', 'low-coverage'].includes(status)
      ? `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}/${MIN_PATTERN_SAMPLES})`
      : `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}×, 4u ${pct(cell.averageNetPercent)})`).slice(0, 140) };
}

// Het schaduwadvies vergelijkt de officiële papierbotbeslissing met een
// hypothetische beslissing die patroonbewijs zwaarder of lichter weegt.
// Beide blijven observatie; er wordt nooit een order geplaatst.
function avg4(rows) {
  const values = rows.map((row) => row.s4).filter(isNum);
  return { count: rows.length, resolved: values.length, averageNet4hPct: values.length ? round(mean(values), 4) : null };
}

export function summarizeShadow(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows : [];
  const resolved = list.filter((row) => isNum(row.s4));
  const officialBuys = list.filter((row) => row.official === "KOOP");
  const shadowBuys = list.filter((row) => row.shadow === "KOOP");
  const added = list.filter((row) => row.official !== "KOOP" && row.shadow === "KOOP");
  const avoided = list.filter((row) => row.official === "KOOP" && row.shadow !== "KOOP");
  const official = avg4(officialBuys), shadow = avg4(shadowBuys);
  const deltaPct = isNum(official.averageNet4hPct) && isNum(shadow.averageNet4hPct)
    ? round(shadow.averageNet4hPct - official.averageNet4hPct, 4) : null;
  const differences = list.filter((row) => row.official !== row.shadow).length;
  const status = resolved.length < 10 ? "te weinig data" : deltaPct > 0 ? "schaduw beter" : "schaduw niet beter";
  return { version: 1, count: list.length, resolved4h: resolved.length, differences,
    officialBuys: official, shadowBuys: shadow, deltaPct, status,
    shadowAdded: { ...avg4(added), label: "schaduw koopt, papierbot wacht" },
    shadowAvoided: { ...avg4(avoided), label: "schaduw slaat over, papierbot koopt" },
    recent: list.filter((row) => row.official !== row.shadow).slice(-5).reverse().map((row) => ({
      symbol: row.symbol, at: row.at, official: row.official, shadow: row.shadow,
      status: row.status || null, net4hPct: isNum(row.s4) ? row.s4 : null, basis: row.basis || null
    })),
    note: "Schaduwbeslissing op basis van patroonbewijs. Geen uitgevoerde order en geen wijziging van de officiële paperbotregels.",
    at: now };
}

export function formatEvidenceCard(card) {
  return card ? String(card.text || card.shortText || "").slice(0, 200) : "";
}

export const patternEvidenceInternals = { distribution, pathSummary, stabilityFor, tagsForRow, mean };
