// Gedeelde, alleen-lezen patroonstatistiek voor opslag, bots en dashboard.
// Geen orders en geen wijziging van officiële paperbotregels.
export const PATTERN_VERSION = "pattern-rules-v2";
export const MIN_PATTERN_SAMPLES = 30;
export const MIN_COVERAGE_PCT = 60;
export const MIN_EDGE_PCT = 0.25;
export const MIN_SHADOW_PAIRS = 10;
export const MIN_PATTERN_COINS = 6;
export const MIN_PATTERN_DAYS = 5;
export const MIN_REGIME_SAMPLES = 10;
export const STALE_DOSSIER_MS = 15 * 60 * 1000;
export const ROLLUP_VERSION = 3;
export const TIMELY_MAX_DELAY_MS = 15 * 60 * 1000;
export const MIN_COIN_DAY_BASELINE = 3;
export const COST_SCENARIOS_PCT = Object.freeze([0.5, 1, 2]);
export const MIN_COVERAGE_GAP_PCT = 15;
export const DRIFT_DROP_PCT = 0.5;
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
  negative: "negatief bewijs", "below-baseline": "onder basislijn", neutral: "neutraal",
  limited: "beperkte data", unconfirmed: "nog niet bevestigd", "regime-conflict": "niet in elk regime"
});
export const REVIEW_ACTIONS = Object.freeze(["continue", "observe", "trial"]);
export const REVIEW_ACTION_LABELS = Object.freeze({ continue: "doorzetten", observe: "alleen observeren",
  trial: "aparte proef starten" });
export const REVIEW_DECISIONS_MAX = 40;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const pct = (value) => isNum(value) ? `${value >= 0 ? "+" : ""}${value.toFixed(2).replace(".", ",")}%` : "—";
const sum = (values) => values.reduce((total, value) => total + (isNum(value) ? value : 0), 0);
const dayKeyFor = (at) => isNum(at) ? new Date(at).toISOString().slice(0, 10) : null;
const coinDayKeyFor = (row) => row?.symbol && isNum(row?.at) ? `${row.symbol}|${dayKeyFor(row.at)}` : null;
export const isTimelyMeasurement = (row, horizon) => {
  const delay = row?.quoteDelays?.["h" + horizon];
  return !isNum(delay) || delay <= TIMELY_MAX_DELAY_MS;
};
export const coinDayKey = coinDayKeyFor;
const uniqueList = (values) => [...new Set(values.filter((value) => typeof value === "string" && value))];
const coinListFor = (rows) => uniqueList((rows || []).map((row) => row?.symbol));
const dayListFor = (rows) => uniqueList((rows || []).map((row) => dayKeyFor(row?.at)));

// Tempo: hoeveel metingen komen er per dag bij en hoeveel dagen zijn er nog
// nodig tot de vaste grens van 30 metingen.
export function paceFor(cell) {
  const samples = Number(cell?.count) || 0;
  const days = Number(cell?.days) || 0;
  const samplesPerDay = days > 0 ? round(samples / days, 2) : null;
  const daysToMinimum = samples >= MIN_PATTERN_SAMPLES ? 0
    : samplesPerDay > 0 ? Math.ceil((MIN_PATTERN_SAMPLES - samples) / samplesPerDay) : null;
  return { days, samples, samplesPerDay, daysToMinimum, needed: Math.max(0, MIN_PATTERN_SAMPLES - samples) };
}

// Bevestiging buiten de meetperiode: de eerste 30 metingen vormen het
// eerste signaal. Alleen latere metingen mogen dat signaal bevestigen.
export function confirmationFor(rows, baselineAvg, prior = null) {
  const measured = (Array.isArray(rows) ? rows : []).filter((row) => isNum(row?.h4) && isTimelyMeasurement(row, 4))
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  let discoveryN = Math.max(0, Number(prior?.discoveryN) || 0);
  let discoverySum = Number(prior?.discoverySum) || 0;
  let laterN = Math.max(0, Number(prior?.laterN) || 0);
  let laterSum = Number(prior?.laterSum) || 0;
  let firstSignalAt = Number(prior?.firstSignalAt) || null;
  for (const row of measured) {
    if (!firstSignalAt) firstSignalAt = row.at;
    if (discoveryN < MIN_PATTERN_SAMPLES) { discoveryN += 1; discoverySum += row.h4; }
    else { laterN += 1; laterSum += row.h4; }
  }
  const samples = laterN;
  const averageNetPct = samples ? round(laterSum / samples, 4) : null;
  const beatsBaseline = samples >= MIN_PATTERN_SAMPLES && isNum(averageNetPct) && averageNetPct > 0
    && (!isNum(baselineAvg) || averageNetPct >= baselineAvg + MIN_EDGE_PCT);
  return { samples, needed: Math.max(0, MIN_PATTERN_SAMPLES - samples), averageNetPct,
    discoverySamples: Math.min(MIN_PATTERN_SAMPLES, discoveryN),
    discoveryN, discoverySum: round(discoverySum, 6), laterN, laterSum: round(laterSum, 6),
    firstSignalAt,
    confirmed: beatsBaseline, sufficient: samples >= MIN_PATTERN_SAMPLES };
}

export function negativeRegimesFor(byRegime) {
  return Object.entries(byRegime || {}).filter(([, cells]) => {
    const cell = cells?.[4] ?? cells?.["4"];
    if (!cell || (Number(cell.count) || 0) < MIN_REGIME_SAMPLES) return false;
    if (cell.status === "negative") return true;
    if (isNum(cell.highPct) && cell.highPct < 0) return true;
    return isNum(cell.averageNetPercent) && isNum(cell.baselinePct)
      && cell.averageNetPercent <= -MIN_EDGE_PCT && cell.averageNetPercent < cell.baselinePct;
  }).map(([regime]) => regime);
}

export function applyRegimeConflict(cell, negativeRegimes) {
  if (!cell || !negativeRegimes.length) return cell;
  const updated = { ...cell, regimeConflict: true };
  if (updated.status === "promising") {
    updated.status = "regime-conflict";
    updated.statusLabel = EVIDENCE_STATUS_LABELS["regime-conflict"];
  }
  return updated;
}

function applyDecisionTone(status, decision) {
  if (decision?.action === "observe") return "neutral";
  if (status === "promising") return "positive";
  if (["negative", "below-baseline"].includes(status)) return "negative";
  if (["insufficient", "low-coverage", "limited", "unconfirmed", "regime-conflict"].includes(status)) return "warning";
  return "neutral";
}

// Bonferroni-achtige grenswaarde voor het aantal groepen dat tegelijk wordt
// getest. Zo wordt "kansrijk bewijs" niet snel toegekend door toeval.
export function adjustedZFor(familySize) {
  const m = Math.max(1, Number(familySize) || 1);
  if (m <= 1) return 1.96;
  if (m <= 5) return 2.576;
  if (m <= 20) return 2.807;
  if (m <= 50) return 3.023;
  return 3.29;
}

function distribution(values) {
  const n = values.length;
  if (!n) return { averageNetPercent: null, medianNetPercent: null, hitRatePct: null,
    lowPct: null, highPct: null, stdevPct: null, winsCount: 0 };
  const average = mean(values);
  const variance = n > 1 ? values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (n - 1) : 0;
  const stdev = Math.sqrt(variance);
  const margin = n > 1 ? 1.96 * stdev / Math.sqrt(n) : 0;
  const wins = values.filter((value) => value > 0).length;
  return {
    averageNetPercent: average, medianNetPercent: median(values),
    hitRatePct: round(wins / n * 100, 1), winsCount: wins,
    lowPct: round(average - margin, 4), highPct: round(average + margin, 4), stdevPct: round(stdev, 4)
  };
}

// Minuten van dezelfde munt op dezelfde dag zijn geen losse waarnemingen.
// De onzekerheidsband gebruikt daarom de spreiding tussen munt-dagclusters.
function clustersFromRows(rows, horizon) {
  const map = new Map();
  for (const row of rows || []) {
    const value = row?.["h" + horizon];
    if (!isNum(value)) continue;
    const key = coinDayKeyFor(row) || `row|${row?.id ?? map.size}`;
    const cluster = map.get(key) || { key, n: 0, sum: 0 };
    cluster.n += 1; cluster.sum += value;
    map.set(key, cluster);
  }
  return [...map.values()].map((row) => ({ ...row, sum: round(row.sum, 8) }));
}

function clustersFromMetric(metric) {
  return (Array.isArray(metric?.clusters) ? metric.clusters : [])
    .filter((row) => row && row.key && row.n > 0 && isNum(row.sum))
    .map((row) => ({ key: String(row.key), n: Number(row.n), sum: Number(row.sum) }));
}

function mergeClusters(lists) {
  const map = new Map();
  for (const list of lists) for (const row of list || []) {
    const current = map.get(row.key) || { key: row.key, n: 0, sum: 0 };
    current.n += row.n; current.sum += row.sum;
    map.set(row.key, current);
  }
  return [...map.values()].map((row) => ({ ...row, sum: round(row.sum, 8) }));
}

function clusterInterval(values, clusters) {
  const n = values.length;
  if (!n) return { standardErrorPct: null, clusterCount: 0, effectiveSamples: 0 };
  const average = mean(values);
  const variance = n > 1 ? values.reduce((total, value) => total + (value - average) ** 2, 0) / (n - 1) : 0;
  const classicalVar = n > 1 ? variance / n : 0;
  const list = (Array.isArray(clusters) ? clusters : []).filter((row) => row && row.n > 0 && isNum(row.sum));
  const G = list.length;
  let clusterVar = null;
  if (G > 1) {
    const residualSum = list.reduce((total, row) => total + (row.sum - row.n * average) ** 2, 0);
    clusterVar = (G / (G - 1)) * residualSum / (n * n);
  }
  const usedVar = clusterVar !== null ? clusterVar : classicalVar;
  const effectiveSamples = clusterVar !== null && clusterVar > 0
    ? Math.min(n, Math.max(1, Math.round(classicalVar / clusterVar * n)))
    : G === 1 && n > 1 ? 1 : n;
  return { standardErrorPct: round(Math.sqrt(Math.max(0, usedVar)), 4),
    clusterCount: G, effectiveSamples };
}

function distributionWithClusters(values, clusters) {
  const base = distribution(values);
  const interval = clusterInterval(values, clusters);
  const se = interval.standardErrorPct ?? 0;
  const average = base.averageNetPercent;
  const margin = isNum(average) ? 1.96 * se : 0;
  return { ...base,
    lowPct: isNum(average) ? round(average - margin, 4) : null,
    highPct: isNum(average) ? round(average + margin, 4) : null,
    ...interval };
}

function intervalFromSums(count, total, sumSq, clusters) {
  const n = Number(count) || 0;
  if (!n) return { averageNetPercent: null, lowPct: null, highPct: null, stdevPct: null,
    standardErrorPct: null, clusterCount: 0, effectiveSamples: 0 };
  const average = total / n;
  const variance = n > 1 ? Math.max(0, ((Number(sumSq) || 0) - n * average * average) / (n - 1)) : 0;
  const stdev = Math.sqrt(variance);
  const classicalVar = n > 1 ? variance / n : 0;
  const list = (Array.isArray(clusters) ? clusters : []).filter((row) => row && row.n > 0 && isNum(row.sum));
  const G = list.length;
  let clusterVar = null;
  if (G > 1) {
    const residualSum = list.reduce((acc, row) => acc + (row.sum - row.n * average) ** 2, 0);
    clusterVar = (G / (G - 1)) * residualSum / (n * n);
  }
  const usedVar = clusterVar !== null ? clusterVar : classicalVar;
  const se = Math.sqrt(Math.max(0, usedVar));
  const margin = 1.96 * se;
  const effectiveSamples = clusterVar !== null && clusterVar > 0
    ? Math.min(n, Math.max(1, Math.round(classicalVar / clusterVar * n)))
    : G === 1 && n > 1 ? 1 : n;
  return { averageNetPercent: round(average, 6),
    lowPct: round(average - margin, 4), highPct: round(average + margin, 4),
    stdevPct: round(stdev, 4), standardErrorPct: round(se, 4),
    clusterCount: G, effectiveSamples };
}

function lateSummary(rows, horizon) {
  const values = (rows || []).map((row) => row?.["h" + horizon]).filter(isNum);
  if (!values.length) return { count: 0, hits: 0, averageNetPercent: null, hitRatePct: null,
    lowPct: null, highPct: null, stdevPct: null };
  const base = distribution(values);
  return { count: values.length, hits: base.winsCount, averageNetPercent: base.averageNetPercent,
    hitRatePct: base.hitRatePct, lowPct: base.lowPct, highPct: base.highPct, stdevPct: base.stdevPct };
}

function pathSummary(group) {
  const rows = group.filter((row) => row.path && row.path.samples > 0);
  const mfe = rows.map((row) => row.path.mfePct).filter(isNum);
  const mae = rows.map((row) => row.path.maePct).filter(isNum);
  const targetTimes = rows.map((row) => row.path.targetMs).filter(isNum).map((ms) => ms / HOUR);
  const targetFirst = rows.filter((row) => row.path.firstBarrier === "target").length;
  const stopFirst = rows.filter((row) => row.path.firstBarrier === "stop").length;
  const bothFirst = rows.filter((row) => row.path.firstBarrier === "both").length;
  const ruleRows = group.filter((row) => row.rulePath && row.rulePath.samples > 0);
  const ruleMfe = ruleRows.map((row) => row.rulePath.mfeNetPct).filter(isNum);
  const ruleMae = ruleRows.map((row) => row.rulePath.maeNetPct).filter(isNum);
  const ruleTargetNet = ruleRows.map((row) => row.rulePath.targetNetPct).filter(isNum);
  const ruleStopNet = ruleRows.map((row) => row.rulePath.stopNetPct).filter(isNum);
  const ruleTargetTimes = ruleRows.map((row) => row.rulePath.targetMs).filter(isNum).map((ms) => ms / HOUR);
  const ruleTargetFirst = ruleRows.filter((row) => row.rulePath.firstBarrier === "target").length;
  const ruleStopFirst = ruleRows.filter((row) => row.rulePath.firstBarrier === "stop").length;
  const ruleBothFirst = ruleRows.filter((row) => row.rulePath.firstBarrier === "both").length;
  return {
    pathCount: rows.length,
    averageMfePct: mfe.length ? round(mean(mfe), 3) : null,
    averageMaePct: mae.length ? round(mean(mae), 3) : null,
    targetFirstPct: rows.length ? round(targetFirst / rows.length * 100, 1) : null,
    stopFirstPct: rows.length ? round(stopFirst / rows.length * 100, 1) : null,
    bothFirstPct: rows.length ? round(bothFirst / rows.length * 100, 1) : null,
    averageTargetHours: targetTimes.length ? round(mean(targetTimes), 2) : null,
    mfeSum: mfe.length ? sum(mfe) : 0, maeSum: mae.length ? sum(mae) : 0,
    targetFirstCount: targetFirst, stopFirstCount: stopFirst, bothFirstCount: bothFirst,
    targetHoursSum: sum(targetTimes), targetHoursCount: targetTimes.length,
    rulePathCount: ruleRows.length,
    ruleAverageMfeNetPct: ruleMfe.length ? round(mean(ruleMfe), 3) : null,
    ruleAverageMaeNetPct: ruleMae.length ? round(mean(ruleMae), 3) : null,
    ruleTargetFirstPct: ruleRows.length ? round(ruleTargetFirst / ruleRows.length * 100, 1) : null,
    ruleStopFirstPct: ruleRows.length ? round(ruleStopFirst / ruleRows.length * 100, 1) : null,
    ruleBothFirstPct: ruleRows.length ? round(ruleBothFirst / ruleRows.length * 100, 1) : null,
    ruleAverageTargetNetPct: ruleTargetNet.length ? round(mean(ruleTargetNet), 3) : null,
    ruleAverageStopNetPct: ruleStopNet.length ? round(mean(ruleStopNet), 3) : null,
    ruleAverageTargetHours: ruleTargetTimes.length ? round(mean(ruleTargetTimes), 2) : null,
    ruleMfeSum: sum(ruleMfe), ruleMaeSum: sum(ruleMae), ruleTargetNetSum: sum(ruleTargetNet),
    ruleStopNetSum: sum(ruleStopNet), ruleTargetFirstCount: ruleTargetFirst,
    ruleStopFirstCount: ruleStopFirst, ruleBothFirstCount: ruleBothFirst,
    ruleTargetHoursSum: sum(ruleTargetTimes), ruleTargetHoursCount: ruleTargetTimes.length
  };
}

// Eén horizoncel met aantal, ontbrekende peilingen, dekking, mediaan,
// 95%-band en paduitkomsten. `asOf` is het moment van de laatste update.
export function metricFor(group, horizon, asOf) {
  const rows = Array.isArray(group) ? group : [];
  const dueRows = rows.filter((row) => isNum(row?.at) && asOf >= row.at + horizon * HOUR);
  const key = "h" + horizon;
  const measuredRows = rows.filter((row) => isNum(row?.[key]));
  const timelyRows = measuredRows.filter((row) => isTimelyMeasurement(row, horizon));
  const lateRows = measuredRows.filter((row) => !isTimelyMeasurement(row, horizon));
  const values = timelyRows.map((row) => row[key]);
  const missed = rows.filter((row) => row?.[key] === null).length;
  const pending = dueRows.filter((row) => row?.[key] === undefined).length;
  const delays = rows.map((row) => row?.quoteDelays?.[key]).filter(isNum);
  const coinList = coinListFor(timelyRows), dayList = dayListFor(timelyRows);
  const clusters = clustersFromRows(timelyRows, horizon);
  const grossValues = timelyRows.map((row) => row?.gross?.[key]).filter(isNum);
  const late = lateSummary(lateRows, horizon);
  return {
    count: values.length, lateCount: lateRows.length, missed, pending, due: dueRows.length,
    coveragePct: dueRows.length ? round(values.length / dueRows.length * 100, 1) : null,
    measuredCoveragePct: dueRows.length ? round(measuredRows.length / dueRows.length * 100, 1) : null,
    coins: coinList.length, days: dayList.length, coinList, dayList,
    delayed: lateRows.length,
    averageDelayMs: delays.length ? round(mean(delays), 0) : null,
    delaySum: sum(delays), delayCount: delays.length,
    timelyMaxDelayMs: TIMELY_MAX_DELAY_MS,
    ...distributionWithClusters(values, clusters), clusters,
    grossCount: grossValues.length,
    grossAveragePct: grossValues.length ? round(mean(grossValues), 4) : null,
    late, lateHits: Number(late.hits) || 0,
    ...pathSummary(rows),
    quoteMisses: rows.reduce((total, row) => total + (Number.isFinite(row?.misses) ? row.misses : 0), 0)
  };
}

// Vaste, kleine dagcel per patroongroep. Hierdoor blijft historie behouden
// wanneer ruwe rijen uit het archief verdwijnen. Alleen optellingen, geen orders.
export function newRollupCell(id, meta, day, at, regime) {
  return { id, meta: { ...meta }, day, at, regime, n: 0, quoteMisses: 0, coins: [], h: {} };
}

function bucketFor(cell, horizon) {
  const key = String(horizon);
  return cell.h[key] ||= {
    due: 0, count: 0, lateCount: 0, lateSum: 0, lateSq: 0, lateHits: 0,
    missed: 0, pending: 0, sum: 0, sumSq: 0, wins: 0,
    grossSum: 0, grossCount: 0, clusters: {},
    delayed: 0, delaySum: 0, delayCount: 0,
    pathCount: 0, mfeSum: 0, maeSum: 0, targetFirst: 0, stopFirst: 0, bothFirst: 0,
    targetHoursSum: 0, targetHoursCount: 0,
    rulePathCount: 0, ruleMfeSum: 0, ruleMaeSum: 0, ruleTargetNetSum: 0, ruleStopNetSum: 0,
    ruleTargetFirst: 0, ruleStopFirst: 0, ruleBothFirst: 0, ruleTargetHoursSum: 0, ruleTargetHoursCount: 0
  };
}

export function addRowToRollupCell(cell, row) {
  cell.n = (Number(cell.n) || 0) + 1;
  cell.quoteMisses = (Number(cell.quoteMisses) || 0) + (Number.isFinite(row?.misses) ? row.misses : 0);
  if (typeof row?.symbol === "string" && row.symbol) {
    cell.coins = Array.isArray(cell.coins) ? cell.coins : [];
    if (!cell.coins.includes(row.symbol)) cell.coins.push(row.symbol);
  }
  for (const horizon of HORIZON_HOURS) {
    const bucket = bucketFor(cell, horizon);
    bucket.due++;
    const key = "h" + horizon;
    const value = row?.[key];
    if (isNum(value)) {
      const delay = row?.quoteDelays?.[key];
      if (isNum(delay)) {
        bucket.delayCount++; bucket.delaySum += delay;
      }
      if (isTimelyMeasurement(row, horizon)) {
        bucket.count++; bucket.sum += value; bucket.sumSq += value * value; if (value > 0) bucket.wins++;
        const clusterKey = row?.symbol || "unknown";
        bucket.clusters ||= {};
        const cluster = bucket.clusters[clusterKey] ||= { n: 0, sum: 0 };
        cluster.n += 1; cluster.sum += value;
        const gross = row?.gross?.[key];
        if (isNum(gross)) { bucket.grossCount++; bucket.grossSum += gross; }
      } else {
        bucket.lateCount++; bucket.lateSum += value; bucket.lateSq += value * value;
        if (value > 0) bucket.lateHits++;
        bucket.delayed++;
      }
    } else if (value === null) bucket.missed++;
    else bucket.pending++;
  }
  const path = row?.path;
  for (const horizon of HORIZON_HOURS) {
    const bucket = bucketFor(cell, horizon);
    if (path && path.samples > 0) {
      bucket.pathCount++;
      if (isNum(path.mfePct)) bucket.mfeSum += path.mfePct;
      if (isNum(path.maePct)) bucket.maeSum += path.maePct;
      if (path.firstBarrier === "target") bucket.targetFirst++;
      else if (path.firstBarrier === "stop") bucket.stopFirst++;
      else if (path.firstBarrier === "both") bucket.bothFirst++;
      if (isNum(path.targetMs)) { bucket.targetHoursSum += path.targetMs / HOUR; bucket.targetHoursCount++; }
    }
    const rulePath = row?.rulePath;
    if (rulePath && rulePath.samples > 0) {
      bucket.rulePathCount++;
      if (isNum(rulePath.mfeNetPct)) bucket.ruleMfeSum += rulePath.mfeNetPct;
      if (isNum(rulePath.maeNetPct)) bucket.ruleMaeSum += rulePath.maeNetPct;
      if (isNum(rulePath.targetNetPct)) bucket.ruleTargetNetSum += rulePath.targetNetPct;
      if (isNum(rulePath.stopNetPct)) bucket.ruleStopNetSum += rulePath.stopNetPct;
      if (rulePath.firstBarrier === "target") bucket.ruleTargetFirst++;
      else if (rulePath.firstBarrier === "stop") bucket.ruleStopFirst++;
      else if (rulePath.firstBarrier === "both") bucket.ruleBothFirst++;
      if (isNum(rulePath.targetMs)) { bucket.ruleTargetHoursSum += rulePath.targetMs / HOUR; bucket.ruleTargetHoursCount++; }
    }
  }
  return cell;
}

export function metricFromRollup(cell, horizon) {
  const bucket = cell?.h?.[String(horizon)] || bucketFor({ h: {} }, horizon);
  const count = bucket.count;
  const clusters = Object.entries(bucket.clusters || {}).map(([coin, row]) =>
    ({ key: `${coin}|${cell?.day || ""}`, n: Number(row?.n) || 0, sum: Number(row?.sum) || 0 }));
  const interval = intervalFromSums(count, Number(bucket.sum) || 0, Number(bucket.sumSq) || 0, clusters);
  const average = interval.averageNetPercent;
  const lateBase = intervalFromSums(Number(bucket.lateCount) || 0, Number(bucket.lateSum) || 0, Number(bucket.lateSq) || 0, []);
  const pathCount = bucket.pathCount;
  const rulePathCount = bucket.rulePathCount;
  const due = bucket.due;
  const coinList = Array.isArray(cell?.coins) ? cell.coins.filter((value) => typeof value === "string") : [];
  const dayList = typeof cell?.day === "string" && cell.day ? [cell.day] : [];
  return {
    count, lateCount: Number(bucket.lateCount) || 0, missed: bucket.missed, pending: bucket.pending, due,
    coveragePct: due ? round(count / due * 100, 1) : null,
    measuredCoveragePct: due ? round((count + (Number(bucket.lateCount) || 0)) / due * 100, 1) : null,
    coins: coinList.length, days: dayList.length, coinList, dayList,
    delayed: Number(bucket.delayed) || 0,
    averageDelayMs: bucket.delayCount ? round(bucket.delaySum / bucket.delayCount, 0) : null,
    delaySum: bucket.delaySum, delayCount: bucket.delayCount,
    timelyMaxDelayMs: TIMELY_MAX_DELAY_MS,
    averageNetPercent: average, medianNetPercent: null,
    hitRatePct: count ? round(bucket.wins / count * 100, 1) : null, winsCount: bucket.wins,
    lowPct: interval.lowPct, highPct: interval.highPct, stdevPct: interval.stdevPct,
    standardErrorPct: interval.standardErrorPct, clusterCount: interval.clusterCount,
    effectiveSamples: interval.effectiveSamples, clusters,
    grossCount: Number(bucket.grossCount) || 0,
    grossAveragePct: Number(bucket.grossCount) ? round((Number(bucket.grossSum) || 0) / bucket.grossCount, 4) : null,
    lateHits: Number(bucket.lateHits) || 0,
    late: { count: Number(bucket.lateCount) || 0, averageNetPercent: lateBase.averageNetPercent,
      hitRatePct: lateBase.hitRatePct, lowPct: lateBase.lowPct, highPct: lateBase.highPct, stdevPct: lateBase.stdevPct },
    pathCount, averageMfePct: pathCount ? round(bucket.mfeSum / pathCount, 3) : null,
    averageMaePct: pathCount ? round(bucket.maeSum / pathCount, 3) : null,
    targetFirstPct: pathCount ? round(bucket.targetFirst / pathCount * 100, 1) : null,
    stopFirstPct: pathCount ? round(bucket.stopFirst / pathCount * 100, 1) : null,
    bothFirstPct: pathCount ? round(bucket.bothFirst / pathCount * 100, 1) : null,
    averageTargetHours: bucket.targetHoursCount ? round(bucket.targetHoursSum / bucket.targetHoursCount, 2) : null,
    mfeSum: bucket.mfeSum, maeSum: bucket.maeSum, targetFirstCount: bucket.targetFirst,
    stopFirstCount: bucket.stopFirst, bothFirstCount: bucket.bothFirst,
    targetHoursSum: bucket.targetHoursSum, targetHoursCount: bucket.targetHoursCount,
    rulePathCount,
    ruleAverageMfeNetPct: rulePathCount ? round(bucket.ruleMfeSum / rulePathCount, 3) : null,
    ruleAverageMaeNetPct: rulePathCount ? round(bucket.ruleMaeSum / rulePathCount, 3) : null,
    ruleTargetFirstPct: rulePathCount ? round(bucket.ruleTargetFirst / rulePathCount * 100, 1) : null,
    ruleStopFirstPct: rulePathCount ? round(bucket.ruleStopFirst / rulePathCount * 100, 1) : null,
    ruleBothFirstPct: rulePathCount ? round(bucket.ruleBothFirst / rulePathCount * 100, 1) : null,
    ruleAverageTargetNetPct: rulePathCount && isNum(bucket.ruleTargetNetSum) ? round(bucket.ruleTargetNetSum / rulePathCount, 3) : null,
    ruleAverageStopNetPct: rulePathCount && isNum(bucket.ruleStopNetSum) ? round(bucket.ruleStopNetSum / rulePathCount, 3) : null,
    ruleAverageTargetHours: bucket.ruleTargetHoursCount ? round(bucket.ruleTargetHoursSum / bucket.ruleTargetHoursCount, 2) : null,
    ruleMfeSum: bucket.ruleMfeSum, ruleMaeSum: bucket.ruleMaeSum, ruleTargetNetSum: bucket.ruleTargetNetSum,
    ruleStopNetSum: bucket.ruleStopNetSum, ruleTargetFirstCount: bucket.ruleTargetFirst,
    ruleStopFirstCount: bucket.ruleStopFirst, ruleBothFirstCount: bucket.ruleBothFirst,
    ruleTargetHoursSum: bucket.ruleTargetHoursSum, ruleTargetHoursCount: bucket.ruleTargetHoursCount,
    quoteMisses: Number(cell?.quoteMisses) || 0
  };
}

// Combineert een ruwe cel met één of meer dagrollups tot dezelfde vorm als
// metricFor, zodat 95%-band, dekking en padstatistieken op dezelfde manier
// worden berekend.
export function combineMetricParts(parts) {
  const list = (Array.isArray(parts) ? parts : []).filter(Boolean);
  if (!list.length) return metricFor([], 4, Date.now());
  const combineCount = (key) => list.reduce((total, part) => total + (Number(part[key]) || 0), 0);
  const combineSum = (key) => list.reduce((total, part) => total + (isNum(part[key]) ? part[key] : 0), 0);
  const count = combineCount("count");
  const lateCount = combineCount("lateCount");
  let total = 0, sumSq = 0, lateTotal = 0, lateSqSum = 0, grossSum = 0, grossCount = 0;
  for (const part of list) {
    const n = Number(part.count) || 0;
    const avg = Number(part.averageNetPercent) || 0;
    const stdev = Number(part.stdevPct) || 0;
    total += n * avg;
    sumSq += (n > 1 ? stdev * stdev * (n - 1) : 0) + n * avg * avg;
    const lateN = Number(part.lateCount ?? part.late?.count) || 0;
    const lateAvg = Number(part.late?.averageNetPercent) || 0;
    const lateSd = Number(part.late?.stdevPct) || 0;
    lateTotal += lateN * lateAvg;
    lateSqSum += (lateN > 1 ? lateSd * lateSd * (lateN - 1) : 0) + lateN * lateAvg * lateAvg;
    grossSum += Number(part.grossSum) || (Number(part.grossAveragePct) || 0) * (Number(part.grossCount) || 0);
    grossCount += Number(part.grossCount) || 0;
  }
  const clusters = mergeClusters(list.map(clustersFromMetric));
  const interval = intervalFromSums(count, total, sumSq, clusters);
  const lateBase = intervalFromSums(lateCount, lateTotal, lateSqSum, []);
  const average = interval.averageNetPercent;
  const due = combineCount("due"), missed = combineCount("missed"), pending = combineCount("pending");
  const wins = combineCount("winsCount");
  const pathCount = combineCount("pathCount"), rulePathCount = combineCount("rulePathCount");
  const targetFirst = combineCount("targetFirstCount"), stopFirst = combineCount("stopFirstCount");
  const bothFirst = combineCount("bothFirstCount"), ruleTargetFirst = combineCount("ruleTargetFirstCount");
  const ruleStopFirst = combineCount("ruleStopFirstCount"), ruleBothFirst = combineCount("ruleBothFirstCount");
  const medianNetPercent = list.map((part) => part.medianNetPercent).find(isNum) ?? null;
  const coinList = uniqueList(list.flatMap((part) => Array.isArray(part.coinList) ? part.coinList : []));
  const dayList = uniqueList(list.flatMap((part) => Array.isArray(part.dayList) ? part.dayList : []));
  const delayCount = combineCount("delayCount");
  return {
    count, lateCount, lateHits: combineCount("lateHits"), missed, pending, due,
    coveragePct: due ? round(count / due * 100, 1) : null,
    measuredCoveragePct: due ? round((count + lateCount) / due * 100, 1) : null,
    coins: coinList.length, days: dayList.length, coinList, dayList,
    delayed: combineCount("delayed"),
    averageDelayMs: delayCount ? round(combineSum("delaySum") / delayCount, 0) : null,
    delaySum: combineSum("delaySum"), delayCount,
    timelyMaxDelayMs: TIMELY_MAX_DELAY_MS,
    averageNetPercent: average, medianNetPercent,
    hitRatePct: count ? round(wins / count * 100, 1) : null, winsCount: wins,
    lowPct: interval.lowPct, highPct: interval.highPct, stdevPct: interval.stdevPct,
    standardErrorPct: interval.standardErrorPct, clusterCount: interval.clusterCount,
    effectiveSamples: interval.effectiveSamples, clusters,
    grossCount, grossSum,
    grossAveragePct: grossCount ? round(grossSum / grossCount, 4) : null,
    late: { count: lateCount, averageNetPercent: lateBase.averageNetPercent,
      hitRatePct: lateCount ? round(combineCount("lateHits") / lateCount * 100, 1) : null,
      lowPct: lateBase.lowPct, highPct: lateBase.highPct, stdevPct: lateBase.stdevPct },
    pathCount, averageMfePct: pathCount ? round(combineSum("mfeSum") / pathCount, 3) : null,
    averageMaePct: pathCount ? round(combineSum("maeSum") / pathCount, 3) : null,
    targetFirstPct: pathCount ? round(targetFirst / pathCount * 100, 1) : null,
    stopFirstPct: pathCount ? round(stopFirst / pathCount * 100, 1) : null,
    bothFirstPct: pathCount ? round(bothFirst / pathCount * 100, 1) : null,
    averageTargetHours: combineCount("targetHoursCount") ? round(combineSum("targetHoursSum") / combineCount("targetHoursCount"), 2) : null,
    mfeSum: combineSum("mfeSum"), maeSum: combineSum("maeSum"), targetFirstCount: targetFirst,
    stopFirstCount: stopFirst, bothFirstCount: bothFirst,
    targetHoursSum: combineSum("targetHoursSum"), targetHoursCount: combineCount("targetHoursCount"),
    rulePathCount,
    ruleAverageMfeNetPct: rulePathCount ? round(combineSum("ruleMfeSum") / rulePathCount, 3) : null,
    ruleAverageMaeNetPct: rulePathCount ? round(combineSum("ruleMaeSum") / rulePathCount, 3) : null,
    ruleTargetFirstPct: rulePathCount ? round(ruleTargetFirst / rulePathCount * 100, 1) : null,
    ruleStopFirstPct: rulePathCount ? round(ruleStopFirst / rulePathCount * 100, 1) : null,
    ruleBothFirstPct: rulePathCount ? round(ruleBothFirst / rulePathCount * 100, 1) : null,
    ruleAverageTargetNetPct: rulePathCount ? round(combineSum("ruleTargetNetSum") / rulePathCount, 3) : null,
    ruleAverageStopNetPct: rulePathCount ? round(combineSum("ruleStopNetSum") / rulePathCount, 3) : null,
    ruleAverageTargetHours: combineCount("ruleTargetHoursCount") ? round(combineSum("ruleTargetHoursSum") / combineCount("ruleTargetHoursCount"), 2) : null,
    ruleMfeSum: combineSum("ruleMfeSum"), ruleMaeSum: combineSum("ruleMaeSum"),
    ruleTargetNetSum: combineSum("ruleTargetNetSum"), ruleStopNetSum: combineSum("ruleStopNetSum"),
    ruleTargetFirstCount: ruleTargetFirst, ruleStopFirstCount: ruleStopFirst, ruleBothFirstCount: ruleBothFirst,
    ruleTargetHoursSum: combineSum("ruleTargetHoursSum"), ruleTargetHoursCount: combineCount("ruleTargetHoursCount"),
    quoteMisses: combineCount("quoteMisses")
  };
}

export function evidenceStatus(cell, baseline, options = {}) {
  if (!cell || cell.count < MIN_PATTERN_SAMPLES) return "insufficient";
  if (isNum(cell.coveragePct) && cell.coveragePct < (options.minCoveragePct ?? MIN_COVERAGE_PCT)) return "low-coverage";
  if (cell.biasWarning === true) return "low-coverage";
  if (!isNum(cell.averageNetPercent)) return "insufficient";
  if (isNum(cell.highPct) && cell.highPct < 0) return "negative";
  const edgePct = isNum(cell.averageNetPercent) && isNum(baseline?.averageNetPercent)
    ? cell.averageNetPercent - baseline.averageNetPercent : null;
  const minEdgePct = isNum(options.minEdgePct) ? options.minEdgePct : 0;
  const decisiveLow = isNum(cell.adjustedLowPct) ? cell.adjustedLowPct : cell.lowPct;
  if (isNum(decisiveLow) && decisiveLow > 0 && isNum(edgePct) && edgePct >= minEdgePct
      && cell.averageNetPercent > baseline.averageNetPercent) {
    if (options.limitedData === true || cell.limitedData === true) return "limited";
    if (isNum(cell.coins) && cell.coins < MIN_PATTERN_COINS) return "limited";
    if (isNum(cell.days) && cell.days < MIN_PATTERN_DAYS) return "limited";
    if (options.regimeConflict === true || cell.regimeConflict === true) return "regime-conflict";
    if (options.confirmed === false) return "unconfirmed";
    return "promising";
  }
  if (isNum(edgePct) && cell.averageNetPercent < baseline.averageNetPercent) return "below-baseline";
  return "neutral";
}

export function costSensitivityFor(cell) {
  if (!cell || !isNum(cell.grossAveragePct) || !(cell.count > 0)) return null;
  const se = isNum(cell.standardErrorPct) ? cell.standardErrorPct
    : isNum(cell.stdevPct) ? cell.stdevPct / Math.sqrt(cell.count) : 0;
  const gross = cell.grossAveragePct;
  return {
    breakEvenCostPct: round(gross, 4), grossAveragePct: round(gross, 4),
    scenarios: COST_SCENARIOS_PCT.map((costPct) => {
      const averageNetPct = round(gross - costPct, 4);
      const lowPct = round(averageNetPct - 1.96 * se, 4);
      const highPct = round(averageNetPct + 1.96 * se, 4);
      return { costPct, averageNetPct, lowPct, highPct, positiveLow: lowPct > 0 };
    }),
    note: "Netto na spread en round-tripkosten. Het omslagpunt is de gemiddelde bruto beweging."
  };
}

export function attachEvidence(cell, baseline, options = {}) {
  const edgePct = isNum(cell?.averageNetPercent) && isNum(baseline?.averageNetPercent)
    ? round(cell.averageNetPercent - baseline.averageNetPercent, 4) : null;
  const adjustedZ = options.adjustedZ;
  const se = cell && isNum(cell.averageNetPercent) && (cell.count || 0) > 0
    ? isNum(cell.standardErrorPct) ? cell.standardErrorPct
      : isNum(cell.stdevPct) ? cell.stdevPct / Math.sqrt(cell.count) : 0 : 0;
  const adjustedLowPct = cell && isNum(cell.averageNetPercent) && (cell.count || 0) > 0
    ? (adjustedZ ? round(cell.averageNetPercent - adjustedZ * se, 4) : cell.lowPct)
    : cell?.lowPct ?? null;
  const adjustedHighPct = cell && isNum(cell.averageNetPercent) && (cell.count || 0) > 0
    ? (adjustedZ ? round(cell.averageNetPercent + adjustedZ * se, 4) : cell.highPct)
    : cell?.highPct ?? null;
  const withInterval = { ...cell, adjustedLowPct, adjustedHighPct,
    costSensitivity: costSensitivityFor(cell),
    limitedData: options.limitedData === true || cell?.limitedData === true,
    regimeConflict: options.regimeConflict === true || cell?.regimeConflict === true };
  const status = evidenceStatus(withInterval, baseline, options);
  return { ...withInterval, baselinePct: baseline?.averageNetPercent ?? null, edgePct,
    matchedCoinDayPct: baseline?.matchedCoinDayPct ?? null,
    status, statusLabel: EVIDENCE_STATUS_LABELS[status],
    minEdgePct: isNum(options.minEdgePct) ? options.minEdgePct : 0,
    familySize: isNum(options.familySize) ? options.familySize : null,
    adjustedZ: isNum(adjustedZ) ? adjustedZ : null };
}

function evidenceLabel(meta) {
  const prefix = meta.fallback ? "terugval " : "";
  if (meta.kind === "bearish") return "bearish patroon";
  if (meta.kind === "emaBreak") return "EMA-breuk";
  const name = SETUP_LABELS[meta.key] || PATTERN_LABELS[meta.key] || meta.key;
  if (meta.kind === "confluence") return `${prefix}${name} samenloop ${(meta.frames || []).join("+")}`;
  return `${prefix}${name}${meta.frame ? ` ${meta.frame}` : " alle frames"}`;
}

export function tagsForRow(row) {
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

// Vergelijkt een groep met een basislijn uit dezelfde marktregimes en dezelfde
// meetperiode, gewogen naar de samenstelling van de groep.
export function matchedBaselineFor(groupRows, horizon, baselineByRegime, baseline, baselineByCoinDay = null) {
  const regimeWeights = new Map(), coinDayWeights = new Map();
  const own = new Map();
  for (const row of groupRows || []) {
    const key = coinDayKeyFor(row);
    if (!key || !isNum(row?.["h" + horizon]) || !isTimelyMeasurement(row, horizon)) continue;
    const part = own.get(key) || { n: 0, sum: 0 };
    part.n += 1; part.sum += row["h" + horizon];
    own.set(key, part);
  }
  const restCell = (key) => {
    const raw = baselineByCoinDay?.[key]?.[horizon] ?? baselineByCoinDay?.[key]?.[String(horizon)];
    if (!raw || !isNum(raw.averageNetPercent)) return null;
    const n = Number(raw.count) || 0, part = own.get(key) || { n: 0, sum: 0 };
    const restN = n - part.n, restSum = raw.averageNetPercent * n - part.sum;
    if (!(restN >= MIN_COIN_DAY_BASELINE) || !isNum(restSum)) return null;
    return { ...raw, count: restN, averageNetPercent: restSum / restN };
  };
  for (const row of groupRows || []) {
    const weight = isNum(row?.["h" + horizon]) && isTimelyMeasurement(row, horizon) ? 1 : 0.25;
    const key = coinDayKeyFor(row);
    const matched = key ? restCell(key) : null;
    if (matched) {
      coinDayWeights.set(key, (coinDayWeights.get(key) || 0) + weight);
    } else {
      const regime = row?.regime || "unknown";
      regimeWeights.set(regime, (regimeWeights.get(regime) || 0) + weight);
    }
  }
  const sumPart = (weights, pick) => {
    let total = 0, avg = 0, cov = 0, covW = 0;
    for (const [key, weight] of weights) {
      const cell = pick(key);
      if (cell && isNum(cell.averageNetPercent)) { total += weight; avg += weight * cell.averageNetPercent; }
      if (cell && isNum(cell.coveragePct)) { covW += weight; cov += weight * cell.coveragePct; }
    }
    return { weight: total, average: total ? avg / total : null, coverage: covW ? cov / covW : null };
  };
  const coinDay = sumPart(coinDayWeights, (key) => restCell(key));
  const regimePart = sumPart(regimeWeights, (regime) => baselineByRegime?.[regime]?.[horizon] ?? baselineByRegime?.[regime]?.[String(horizon)]);
  const fallback = baseline?.[horizon] ?? baseline?.[String(horizon)] ?? {};
  const totalWeight = coinDay.weight + regimePart.weight;
  const averageNetPercent = totalWeight > 0
    ? ((coinDay.weight * (coinDay.average ?? 0)) + (regimePart.weight * (regimePart.average ?? 0))) / totalWeight
    : fallback.averageNetPercent ?? null;
  const covWeight = coinDay.coverage !== null && regimePart.coverage === null ? coinDay.weight
    : regimePart.coverage !== null && coinDay.coverage === null ? regimePart.weight : totalWeight;
  const coveragePct = covWeight > 0
    ? ((coinDay.weight * (coinDay.coverage ?? 0)) + (regimePart.weight * (regimePart.coverage ?? 0))) / covWeight
    : fallback.coveragePct ?? null;
  return {
    ...fallback,
    averageNetPercent: isNum(averageNetPercent) ? averageNetPercent : null,
    coveragePct: isNum(coveragePct) ? coveragePct : null,
    matched: true,
    matchedCoinDayPct: totalWeight > 0 ? round(coinDay.weight / totalWeight * 100, 1) : 0
  };
}

// Bouwt bewijs per patroon/setup/timeframe/samenloop/terugval, met eigen
// steekproef, dekking, basislijn en 7-daagse stabiliteit. Groepen zonder
// afgeronde peilingen worden weggelaten; de bots tonen dan "nog geen bewijs".
export function buildEvidence(rows, { baseline, baselineByRegime, baselineByCoinDay = null, asOf }) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    for (const tag of tagsForRow(row)) {
      const entry = groups.get(tag.id) || { meta: tag, rows: [] };
      entry.rows.push(row);
      groups.set(tag.id, entry);
    }
  }
  const familySize = groups.size;
  const options = { minEdgePct: MIN_EDGE_PCT, adjustedZ: adjustedZFor(familySize), familySize };
  const evidence = {};
  for (const [id, { meta, rows: groupRows }] of groups) {
    const baseByHorizon = {}, rawByHorizon = {};
    for (const horizon of HORIZON_HOURS) {
      baseByHorizon[horizon] = matchedBaselineFor(groupRows, horizon, baselineByRegime, baseline, baselineByCoinDay);
      rawByHorizon[horizon] = metricFor(groupRows, horizon, asOf);
    }
    const confirmation = confirmationFor(groupRows, baseByHorizon[4]?.averageNetPercent);
    const groupOptions = { ...options, limitedData: meta.fallback === true, confirmed: confirmation.confirmed };
    const horizons = {};
    for (const horizon of HORIZON_HOURS) {
      const base = baseByHorizon[horizon];
      const rawCell = rawByHorizon[horizon];
      const coverageGapPct = isNum(rawCell.coveragePct) && isNum(base.coveragePct)
        ? round(rawCell.coveragePct - base.coveragePct, 1) : null;
      const cell = { ...rawCell, baselineCoveragePct: base.coveragePct, coverageGapPct,
        biasWarning: isNum(coverageGapPct) && coverageGapPct <= -MIN_COVERAGE_GAP_PCT };
      horizons[horizon] = attachEvidence(cell, base, groupOptions);
    }
    if (!Object.values(horizons).some((cell) => cell.due > 0)) continue;
    const regimes = [...new Set(groupRows.map((row) => row.regime || "unknown"))];
    // Bewaar zowel een totaalbeeld als een uitsplitsing per marktregime.
    const byRegime = Object.fromEntries(regimes.map((regime) => {
      const group = groupRows.filter((row) => (row.regime || "unknown") === regime);
      const base = baselineByRegime?.[regime] || baseline;
      return [regime, Object.fromEntries(HORIZON_HOURS.map((horizon) =>
        [horizon, attachEvidence(metricFor(group, horizon, asOf), base?.[horizon] || base?.[String(horizon)], groupOptions)]))];
    }));
    const negativeRegimes = negativeRegimesFor(byRegime);
    if (negativeRegimes.length) {
      for (const horizon of HORIZON_HOURS) horizons[horizon] = applyRegimeConflict(horizons[horizon], negativeRegimes);
    }
    const cell4 = horizons[4];
    const stability = stabilityFor(groupRows, asOf);
    const pace = paceFor(cell4);
    evidence[id] = { id, ...meta, label: evidenceLabel(meta), horizons, byRegime, stability,
      confirmation, confirmed: confirmation.confirmed, pace, coins: cell4.coins, days: cell4.days,
      limitedData: meta.fallback === true, regimeConflict: negativeRegimes.length > 0, negativeRegimes,
      status: cell4.status, statusLabel: cell4.statusLabel, samples: cell4.count, due: cell4.due,
      coveragePct: cell4.coveragePct, net4hPct: cell4.averageNetPercent, edgePct: cell4.edgePct,
      minEdgePct: MIN_EDGE_PCT, familySize, baselineMatched: true,
      baselineBasis: cell4.matchedCoinDayPct > 0 ? "munt+dag, anders regime" : "regime" };
  }
  return evidence;
}

function reviewSnapshotMismatch(entry, decision) {
  const snapshot = decision?.snapshot;
  if (!snapshot || typeof snapshot !== "object") return [];
  const diffs = [];
  if (snapshot.confirmed === true && entry.confirmed !== true) diffs.push("bevestiging verloren");
  if (snapshot.status && snapshot.status !== entry.status) {
    diffs.push(`status ${EVIDENCE_STATUS_LABELS[snapshot.status] || snapshot.status} → ${EVIDENCE_STATUS_LABELS[entry.status] || entry.status}`);
  }
  return diffs;
}

export function reviewFromEvidence(evidence, { coverage = null, reviewDecisions = [] } = {}) {
  const entries = Object.values(evidence || {});
  const readyGroups = entries.filter((entry) => {
    const cell = entry.horizons?.[4];
    return cell && cell.count >= MIN_PATTERN_SAMPLES
      && (cell.coveragePct === null || cell.coveragePct >= MIN_COVERAGE_PCT) && cell.biasWarning !== true
      && entry.confirmed === true && (cell.coins === undefined || cell.coins >= MIN_PATTERN_COINS)
      && (cell.days === undefined || cell.days >= MIN_PATTERN_DAYS)
      && !["limited", "unconfirmed", "regime-conflict"].includes(entry.status);
  }).map((entry) => {
    const decision = latestReviewDecision(reviewDecisions, entry.id, entry.patternVersion || PATTERN_VERSION);
    return {
      id: entry.id, label: entry.label, samples: entry.samples, coveragePct: entry.coveragePct,
      status: entry.status, statusLabel: entry.statusLabel, net4hPct: entry.net4hPct, edgePct: entry.edgePct,
      lowPct: entry.horizons?.[4]?.lowPct ?? null, highPct: entry.horizons?.[4]?.highPct ?? null,
      adjustedLowPct: entry.horizons?.[4]?.adjustedLowPct ?? null, adjustedHighPct: entry.horizons?.[4]?.adjustedHighPct ?? null,
      familySize: entry.familySize ?? null, minEdgePct: entry.minEdgePct ?? MIN_EDGE_PCT,
      stabilityDeltaPct: entry.stability?.deltaPct ?? null, fallback: entry.fallback === true,
      coins: entry.coins ?? null, days: entry.days ?? null, pace: entry.pace || null,
      confirmed: entry.confirmed === true, confirmation: entry.confirmation || null,
      decision: decision ? { action: decision.action, actionLabel: decision.actionLabel, at: decision.at,
        snapshot: decision.snapshot || null } : null,
      tone: applyDecisionTone(entry.status, decision)
    };
  }).sort((a, b) => (a.status === "promising" ? -1 : 0) - (b.status === "promising" ? -1 : 0)
    || b.samples - a.samples);
  const candidates = entries.filter((entry) => (entry.due || 0) > 0 && (entry.samples || 0) < MIN_PATTERN_SAMPLES)
    .sort((a, b) => (b.samples || 0) - (a.samples || 0));
  const next = candidates[0] ? { id: candidates[0].id, label: candidates[0].label,
    samples: candidates[0].samples || 0, needed: MIN_PATTERN_SAMPLES - (candidates[0].samples || 0),
    coveragePct: candidates[0].coveragePct } : null;
  const driftItems = entries.filter((entry) => (entry.samples || 0) >= 10
      && (entry.stability?.recentCount || 0) >= 5 && (entry.stability?.previousCount || 0) >= 5
      && isNum(entry.stability?.deltaPct) && entry.stability.deltaPct <= -DRIFT_DROP_PCT)
    .map((entry) => ({ id: entry.id, label: entry.label, kind: "stability",
      detail: `7d ${pct(entry.stability.recent4hPct)} vs vorige 7d ${pct(entry.stability.previous4hPct)}`,
      deltaPct: entry.stability.deltaPct, samples: entry.samples }));
  if (coverage && isNum(coverage.coverage72Pct) && (coverage.due72 || 0) >= 10
      && coverage.coverage72Pct < MIN_COVERAGE_PCT && !driftItems.some((item) => item.kind === "coverage")) {
    driftItems.push({ id: "coverage:72u", label: "dekking 72u", kind: "coverage",
      detail: `${coverage.measured72 || 0}/${coverage.due72 || 0} gemeten (${pct(coverage.coverage72Pct)})`,
      deltaPct: null, samples: coverage.measured72 || 0 });
  }
  const attention = [];
  const readyIds = new Set(readyGroups.map((row) => row.id));
  for (const entry of entries) {
    const decision = latestReviewDecision(reviewDecisions, entry.id, entry.patternVersion || PATTERN_VERSION);
    const mismatches = reviewSnapshotMismatch(entry, decision);
    if (decision && mismatches.length) {
      attention.push({ kind: "reassess", groupId: entry.id, label: entry.label || entry.id, severity: "warning",
        detail: `besluit ${decision.actionLabel || decision.action} past niet meer: ${mismatches.join(", ")}`,
        action: decision.action, at: decision.at, samples: entry.samples || 0 });
    }
    if (["negative", "below-baseline"].includes(entry.status) && (entry.samples || 0) >= 10) {
      attention.push({ kind: "negative", groupId: entry.id, label: entry.label || entry.id, severity: "critical",
        detail: `${entry.statusLabel || entry.status} (${entry.samples || 0}×)`, samples: entry.samples || 0 });
    }
    if (readyIds.has(entry.id) && !decision) {
      attention.push({ kind: "ready", groupId: entry.id, label: entry.label || entry.id, severity: "warning",
        detail: `review-gereed, nog geen besluit (${entry.samples || 0}×${isNum(entry.net4hPct) ? `, 4u ${pct(entry.net4hPct)}` : ""})`,
        samples: entry.samples || 0 });
    }
    if (entry.status === "unconfirmed" && (entry.samples || 0) >= MIN_PATTERN_SAMPLES) {
      attention.push({ kind: "unconfirmed", groupId: entry.id, label: entry.label || entry.id, severity: "warning",
        detail: `nog niet bevestigd (${entry.confirmation?.samples || 0}/${MIN_PATTERN_SAMPLES})`, samples: entry.samples || 0 });
    }
  }
  for (const item of driftItems) attention.push({ kind: "drift", groupId: item.id, label: item.label || item.id,
    severity: "warning", detail: `drift: ${item.detail}`, samples: item.samples || 0 });
  const severityRank = { critical: 0, warning: 1, info: 2 };
  attention.sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3)
    || (b.samples || 0) - (a.samples || 0) || String(a.label).localeCompare(String(b.label)));
  return { version: PATTERN_VERSION, minimumSamples: MIN_PATTERN_SAMPLES, minimumCoveragePct: MIN_COVERAGE_PCT,
    readyCount: readyGroups.length, readyGroups: readyGroups.slice(0, 12), next,
    attention: { count: attention.length, items: attention.slice(0, 8) },
    drift: { count: driftItems.length, items: driftItems.slice(0, 5), thresholdPct: DRIFT_DROP_PCT } };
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
  const regime = item.marketContext?.regime || "unknown";
  const statusOrder = { promising: 0, neutral: 1, "regime-conflict": 2, unconfirmed: 3, limited: 4,
    negative: 5, "below-baseline": 6, "low-coverage": 7, insufficient: 8 };
  const relevance = (candidate) => candidate.kind === "confluence" ? 3
    : candidate.frame && candidate.frame === primary ? 2 : candidate.frame ? 1 : 0;
  const scored = ordered.map((candidate, index) => {
    const entry = evidence[candidate.id];
    if (!entry || !(entry.due > 0 || entry.samples > 0)) return null;
    const cell = evidenceCell(entry, regime, 4);
    const effectiveStatus = cell?.status || entry.status || "insufficient";
    return { candidate, entry, cell, index, effectiveStatus,
      rank: statusOrder[effectiveStatus] ?? 9, relevance: relevance(candidate) };
  }).filter(Boolean).sort((a, b) => a.rank - b.rank || (b.cell?.count || 0) - (a.cell?.count || 0)
    || b.relevance - a.relevance || (Number(b.cell?.edgePct) || 0) - (Number(a.cell?.edgePct) || 0)
    || a.index - b.index);
  const selected = scored[0] || null;
  const meta = selected?.candidate || ordered[0];
  const entry = selected?.entry || null;
  const cell = selected?.cell || (entry ? evidenceCell(entry, regime, 4) : null);
  const alternatives = scored.slice(1, 5).map((row) => ({
    tagId: row.entry.id, label: row.entry.label || evidenceLabel(row.candidate),
    status: row.effectiveStatus, statusLabel: EVIDENCE_STATUS_LABELS[row.effectiveStatus],
    samples: row.cell?.count || 0, net4hPct: row.cell?.averageNetPercent ?? null, edgePct: row.cell?.edgePct ?? null
  }));
  const limitedReasons = [];
  if (item.fallback?.used === true || meta.fallback === true || entry?.limitedData === true) limitedReasons.push("terugval timeframe");
  const qualityStatus = item.dataQuality?.status;
  if (qualityStatus && qualityStatus !== "compleet") limitedReasons.push(qualityStatus === "geen-data" ? "geen data" : "datagat");
  const observedAt = Number(item.at ?? item.observedAt);
  const referenceAt = isNum(Number(study?.asOf)) ? Number(study.asOf) : null;
  if (item.fresh === false || (isNum(observedAt) && referenceAt !== null && referenceAt - observedAt > STALE_DOSSIER_MS)) limitedReasons.push("verouderd dossier");
  if (entry && ((cell?.coins ?? entry.coins ?? 0) < MIN_PATTERN_COINS)) limitedReasons.push("te weinig munten");
  if (entry && ((cell?.days ?? entry.days ?? 0) < MIN_PATTERN_DAYS)) limitedReasons.push("te weinig dagen");
  const uniqueReasons = [...new Set(limitedReasons)];
  let status = cell?.status || "insufficient";
  if (status === "promising" && uniqueReasons.length) status = "limited";
  if (status === "limited" && !uniqueReasons.length) uniqueReasons.push("beperkte meetbasis");
  const samples = cell?.count || 0;
  const coveragePct = cell?.coveragePct ?? null;
  const label = entry?.label || evidenceLabel(meta);
  const decision = latestReviewDecision(study?.reviewDecisions, entry?.id || meta.id, study?.patternVersion || PATTERN_VERSION);
  const confirmation = entry?.confirmation || null;
  const pace = entry?.pace || paceFor({ ...cell, coins: cell?.coins, days: cell?.days });
  const contrary = [];
  if (item.bearish) contrary.push("bearish patroon");
  if (item.emaBreak) contrary.push("EMA-breuk");
  if (cell?.status === "negative") contrary.push("negatief bewijs");
  if (isNum(cell?.edgePct) && cell.edgePct < 0) contrary.push("onder basislijn");
  for (const alt of alternatives) if (["negative", "below-baseline"].includes(alt.status)) contrary.push(`ook negatief: ${alt.label}`);
  const coverageText = isNum(coveragePct) ? ` · dekking ${coveragePct.toFixed(0)}%` : "";
  const reasonText = uniqueReasons.length ? ` · ${uniqueReasons.join(", ")}` : "";
  const confirmationText = status === "unconfirmed"
    ? ` · bevestiging ${confirmation?.samples || 0}/${MIN_PATTERN_SAMPLES} na eerste signaal` : "";
  const explainOnly = ["insufficient", "low-coverage", "limited", "unconfirmed", "regime-conflict"].includes(status);
  const countText = status === "insufficient" ? `${samples}/${MIN_PATTERN_SAMPLES} metingen` : `${samples} metingen`;
  const baseText = explainOnly
    ? `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${countText}${coverageText}${reasonText}${confirmationText})`
    : `${label}: ${EVIDENCE_STATUS_LABELS[status]} · 4u ${pct(cell.averageNetPercent)} netto (${samples}×, band ${pct(cell.lowPct)} tot ${pct(cell.highPct)}${isNum(cell.edgePct) ? `, ${cell.edgePct >= 0 ? "+" : ""}${cell.edgePct.toFixed(2)}% t.o.v. basis` : ""})${coverageText}${reasonText}`;
  const paceText = pace?.samplesPerDay && samples < MIN_PATTERN_SAMPLES
    ? ` · tempo ${pace.samplesPerDay}/dag${Number.isFinite(pace.daysToMinimum) ? `, nog ${pace.daysToMinimum} dagen tot ${MIN_PATTERN_SAMPLES}` : ""}` : "";
  const decisionText = decision?.action === "observe" ? " · besluit: alleen observeren"
    : decision?.action === "trial" ? ` · verwijzing: aparte proef${decision.note ? ` (${decision.note})` : ""}` : "";
  const pathText = cell && (cell.rulePathCount > 0 || cell.pathCount > 0)
    ? (cell.rulePathCount > 0
      ? ` · paperbotpad ${cell.rulePathCount}× netto: hoog ${pct(cell.ruleAverageMfeNetPct)} / laag ${pct(cell.ruleAverageMaeNetPct)} · doel eerst ${pct(cell.ruleTargetFirstPct)}`
      : ` · pad +2%/−1% bruto ${cell.pathCount}×: hoog ${pct(cell.averageMfePct)} / laag ${pct(cell.averageMaePct)} · doel eerst ${pct(cell.targetFirstPct)}`)
    : "";
  const cost = cell?.costSensitivity;
  const worstCost = (cost?.scenarios || []).find((row) => row.costPct === 2)?.averageNetPct ?? (isNum(cost?.grossAveragePct) ? cost.grossAveragePct - 2 : null);
  const costText = cost && isNum(cost.breakEvenCostPct)
    ? ` · omslagpunt kosten ${cost.breakEvenCostPct.toFixed(2)}% · bij 2% kosten ${pct(worstCost, true)} netto` : "";
  const text = `${baseText}${paceText}${decisionText}${pathText}${costText}${contrary.length ? ` · tegensignaal: ${contrary.join(", ")}` : ""}`;
  const shortBase = ["insufficient", "low-coverage"].includes(status)
    ? `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}/${MIN_PATTERN_SAMPLES})`
    : ["limited", "unconfirmed", "regime-conflict"].includes(status)
      ? `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}×${reasonText})`
      : `${label}: ${EVIDENCE_STATUS_LABELS[status]} (${samples}×, 4u ${pct(cell.averageNetPercent)})`;
  return { tagId: entry?.id || meta.id || null, label, regime, frame: meta.frame || null,
    fallback: meta.fallback === true, status, statusLabel: EVIDENCE_STATUS_LABELS[status],
    tone: applyDecisionTone(status, decision), samples, due: cell?.due || 0,
    minimumSamples: MIN_PATTERN_SAMPLES, coveragePct, limitedReasons: uniqueReasons,
    alternatives, clusterCount: cell?.clusterCount ?? null, effectiveSamples: cell?.effectiveSamples ?? null,
    lateCount: cell?.lateCount ?? 0, lateCoveragePct: cell?.measuredCoveragePct ?? null,
    baselineBasis: entry?.baselineBasis || "regime", costSensitivity: cost || null,
    confirmed: entry?.confirmed === true, confirmation, pace,
    samplesPerDay: pace?.samplesPerDay ?? null, daysToMinimum: pace?.daysToMinimum ?? null,
    decision: decision ? { action: decision.action, actionLabel: decision.actionLabel,
      note: decision.note || null, at: decision.at } : null,
    net4hPct: cell?.averageNetPercent ?? null, edgePct: cell?.edgePct ?? null,
    lowPct: cell?.lowPct ?? null, highPct: cell?.highPct ?? null,
    adjustedLowPct: cell?.adjustedLowPct ?? null, adjustedHighPct: cell?.adjustedHighPct ?? null,
    mfePct: cell?.averageMfePct ?? null, maePct: cell?.averageMaePct ?? null,
    targetFirstPct: cell?.targetFirstPct ?? null,
    rulePathCount: cell?.rulePathCount ?? 0, ruleAverageMfeNetPct: cell?.ruleAverageMfeNetPct ?? null,
    ruleAverageMaeNetPct: cell?.ruleAverageMaeNetPct ?? null, ruleTargetFirstPct: cell?.ruleTargetFirstPct ?? null,
    ruleAverageTargetNetPct: cell?.ruleAverageTargetNetPct ?? null,
    ruleAverageStopNetPct: cell?.ruleAverageStopNetPct ?? null,
    contrary, text: text.slice(0, 260),
    shortText: `${shortBase}${decisionText}`.slice(0, 140) };
}

// Het schaduwadvies vergelijkt de officiële papierbotbeslissing met een
// hypothetische beslissing die patroonbewijs zwaarder of lichter weegt.
// Beide blijven observatie; er wordt nooit een order geplaatst.
function avg4(rows) {
  const values = rows.map((row) => row.s4).filter(isNum);
  return { count: rows.length, resolved: values.length, averageNet4hPct: values.length ? round(mean(values), 4) : null };
}

function pairedStatsFor(list, pick, now) {
  const resolved = list.filter((row) => isNum(row.s4));
  const decisions = list.map((row) => pick(row));
  const officialBuys = list.filter((row) => row.official === "KOOP");
  const variantBuys = list.filter((row, index) => decisions[index] === "KOOP");
  const added = list.filter((row, index) => row.official !== "KOOP" && decisions[index] === "KOOP");
  const avoided = list.filter((row, index) => row.official === "KOOP" && decisions[index] !== "KOOP");
  const official = avg4(officialBuys), variant = avg4(variantBuys);
  const deltaPct = isNum(official.averageNet4hPct) && isNum(variant.averageNet4hPct)
    ? round(variant.averageNet4hPct - official.averageNet4hPct, 4) : null;
  const differences = list.filter((row, index) => row.official !== decisions[index]).length;
  const discordant = list.map((row, index) => ({ row, decision: decisions[index] }))
    .filter(({ row, decision }) => isNum(row.s4) && (row.official === "KOOP") !== (decision === "KOOP"));
  const pairedDiffs = discordant.map(({ row, decision }) =>
    (decision === "KOOP" ? row.s4 : 0) - (row.official === "KOOP" ? row.s4 : 0));
  const pairedDeltaPct = pairedDiffs.length ? round(mean(pairedDiffs), 4) : null;
  const variance = pairedDiffs.length > 1 ? pairedDiffs.reduce((total, value) => total + (value - pairedDeltaPct) ** 2, 0) / (pairedDiffs.length - 1) : 0;
  const margin = pairedDiffs.length > 1 ? 1.96 * Math.sqrt(variance) / Math.sqrt(pairedDiffs.length) : 0;
  const pairedLowPct = isNum(pairedDeltaPct) ? round(pairedDeltaPct - margin, 4) : null;
  const pairedHighPct = isNum(pairedDeltaPct) ? round(pairedDeltaPct + margin, 4) : null;
  const minimumPairs = MIN_SHADOW_PAIRS;
  const status = pairedDiffs.length < minimumPairs ? "te weinig paren"
    : pairedLowPct > 0 ? "schaduw beter"
      : pairedHighPct < 0 ? "schaduw niet beter" : "geen duidelijk verschil";
  const times = list.map((row) => Number(row.at)).filter((at) => isNum(at) && at > 0);
  const firstAt = times.length ? Math.min(...times) : null;
  const observedDays = firstAt !== null && isNum(now) ? Math.max(0, (now - firstAt) / 86400000) : null;
  const pairsPerDay = observedDays > 0 ? round(pairedDiffs.length / observedDays, 3) : null;
  const remainingPairs = Math.max(0, minimumPairs - pairedDiffs.length);
  const estimatedDays = remainingPairs === 0 ? 0 : pairsPerDay > 0 ? round(remainingPairs / pairsPerDay, 1) : null;
  return { status, differences, officialBuys: official, buys: variant, deltaPct,
    paired: { count: pairedDiffs.length, minimumPairs, deltaPct: pairedDeltaPct,
      lowPct: pairedLowPct, highPct: pairedHighPct, stdevPct: round(Math.sqrt(variance), 4),
      researched: pairedDiffs.length,
      note: "Gepaarde vergelijking op dezelfde munt, hetzelfde moment en dezelfde horizon; niet-kopers tellen als 0% blootstelling." },
    added: { ...avg4(added), label: "variant koopt, papierbot wacht" },
    avoided: { ...avg4(avoided), label: "variant slaat over, papierbot koopt" },
    wait: { pairs: pairedDiffs.length, minimumPairs, remainingPairs, observedDays,
      pairsPerDay, estimatedDays },
    discordantCount: discordant.length };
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
  const loose = pairedStatsFor(list, (row) => row.variants?.loose ?? row.shadow, now);
  const fixedVariants = [
    { key: "strict", label: "strikt: blokkeer bij tegensignaal", pick: (row) => row.variants?.strict ?? row.shadow },
    { key: "loose", label: "soepel: patroongewogen", pick: (row) => row.variants?.loose ?? row.shadow },
    { key: "evidenceGate", label: "alleen bij bevestigd bewijs", pick: (row) => row.variants?.evidenceGate ?? row.shadow }
  ].map((item) => ({ key: item.key, label: item.label, ...pairedStatsFor(list, item.pick, now) }));
  const statusText = { "schaduw beter": "patroonvariant beter", "schaduw niet beter": "patroonvariant niet beter",
    "geen duidelijk verschil": "geen duidelijk verschil", "te weinig paren": "te weinig paren" };
  return { version: 3, count: list.length, resolved4h: resolved.length, differences,
    officialBuys: official, shadowBuys: shadow, deltaPct, status: loose.status,
    statusLabel: statusText[loose.status] || loose.status,
    paired: loose.paired, shadowAdded: { ...avg4(added), label: "schaduw koopt, papierbot wacht" },
    shadowAvoided: { ...avg4(avoided), label: "schaduw slaat over, papierbot koopt" },
    variants: fixedVariants, wait: loose.wait, minimumPairs: MIN_SHADOW_PAIRS,
    recent: list.filter((row) => row.official !== row.shadow).slice(-5).reverse().map((row) => ({
      symbol: row.symbol, at: row.at, official: row.official, shadow: row.shadow,
      strict: row.variants?.strict ?? null, evidenceGate: row.variants?.evidenceGate ?? null,
      status: row.status || null, net4hPct: isNum(row.s4) ? row.s4 : null, basis: row.basis || null
    })),
    note: "Schaduwbeslissing op basis van patroonbewijs. Geen uitgevoerde order en geen wijziging van de officiële paperbotregels.",
    at: now };
}

export function formatEvidenceCard(card) {
  return card ? String(card.text || card.shortText || "").slice(0, 200) : "";
}

function cleanDecisionSnapshot(raw) {
  if (!raw || typeof raw !== "object") return null;
  const number = (value) => isNum(Number(value)) ? round(Number(value), 4) : null;
  const status = String(raw.status || "");
  return {
    status: Object.prototype.hasOwnProperty.call(EVIDENCE_STATUS_LABELS, status) ? status : null,
    statusLabel: EVIDENCE_STATUS_LABELS[status] || null,
    samples: Math.max(0, Math.floor(Number(raw.samples) || 0)),
    coins: number(raw.coins), days: number(raw.days), coveragePct: number(raw.coveragePct),
    net4hPct: number(raw.net4hPct), edgePct: number(raw.edgePct),
    lowPct: number(raw.lowPct), highPct: number(raw.highPct),
    confirmed: raw.confirmed === true
  };
}

export function normalizePatternReviewDecisions(value) {
  const seen = new Set();
  const list = (Array.isArray(value) ? value : []).map((row) => {
    if (!row || typeof row !== "object") return null;
    const groupId = String(row.groupId || "").trim().slice(0, 120);
    const action = String(row.action || "").trim().toLowerCase();
    const at = Number(row.at);
    if (!groupId || !REVIEW_ACTIONS.includes(action) || !isNum(at) || at <= 0) return null;
    return { groupId, label: String(row.label || groupId).slice(0, 80), version: String(row.version || PATTERN_VERSION).slice(0, 40),
      action, actionLabel: REVIEW_ACTION_LABELS[action], note: row.note ? String(row.note).slice(0, 160) : null,
      snapshot: cleanDecisionSnapshot(row.snapshot),
      origin: row.origin ? String(row.origin).slice(0, 64) : null, at };
  }).filter(Boolean).sort((a, b) => a.at - b.at);
  const kept = [];
  for (const row of list.slice(-REVIEW_DECISIONS_MAX)) {
    const key = `${row.version}|${row.groupId}|${row.action}|${row.at}`;
    if (seen.has(key)) continue;
    seen.add(key); kept.push(row);
  }
  return kept;
}

export function addPatternReviewDecision(existing, decision) {
  const clean = normalizePatternReviewDecisions([...(Array.isArray(existing) ? existing : []), decision]);
  return clean.slice(-REVIEW_DECISIONS_MAX);
}

export function latestReviewDecision(decisions, groupId, version = PATTERN_VERSION) {
  const list = normalizePatternReviewDecisions(decisions)
    .filter((row) => row.groupId === groupId && row.version === version);
  return list.at(-1) || null;
}

export const patternEvidenceInternals = { distribution, pathSummary, stabilityFor, tagsForRow, mean };
