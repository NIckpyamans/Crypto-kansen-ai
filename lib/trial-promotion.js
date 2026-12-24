// Fixed promotion and degradation rule for the trial portfolios. The rule is
// written down before the facts and never changes a paperbot rule by itself.
// It only labels a variant as ready to promote, in need of more data, or ready
// to stop. Read-only advice for the owner.
export const PROMOTION_RULE_VERSION = 2;
export const PROMOTION_MIN_TRADES = 30;
export const PROMOTION_MAX_DRAWDOWN_PCT = 15;
export const PROMOTION_STOP_DRAWDOWN_PCT = 20;
export const PROMOTION_RULE = "Vaste regel: minstens 30 afgesloten trades, 95%-band van het gemiddelde netto resultaat per trade boven €0 en gemiddeld netto per trade boven de paperbot, netto bij 0,5% stresskosten positief, grootste daling maximaal 15% en hooguit één marktregime met minstens 3 trades negatief. Bij een bovenkant van de 95%-band onder €0, een daling boven 20% of verlies bij stresskosten stopt de variant. Nooit automatisch; de eigenaar beslist.";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const pickNum = (...values) => {
  for (const value of values) { const n = Number(value); if (Number.isFinite(n)) return n; }
  return null;
};

function rawFor(shadowRaw, id) {
  if (!shadowRaw || typeof shadowRaw !== "object" || !id) return null;
  const items = shadowRaw.items;
  if (!items) return null;
  if (Array.isArray(items)) return items.find((item) => item?.id === id || item?.key === id) || null;
  return typeof items === "object" ? items[id] || null : null;
}

function stressSum(trades) {
  const list = Array.isArray(trades) ? trades : [];
  if (!list.length || list.length < 1) return null;
  const values = list.map((trade) => Number(trade?.netStressFee)).filter(Number.isFinite);
  if (!values.length) return null;
  return round(values.reduce((total, value) => total + value, 0), 4);
}

function negativeRegimeCount(regimes) {
  if (!regimes || typeof regimes !== "object") return 0;
  const rows = Array.isArray(regimes) ? regimes : Object.entries(regimes).map(([key, value]) => ({ key, ...value }));
  return rows.filter((row) => {
    if (!row || typeof row !== "object") return false;
    const n = Number(row.n ?? row.trades ?? row.count) || 0;
    const avg = Number.isFinite(Number(row.avgNet)) ? Number(row.avgNet)
      : Number.isFinite(Number(row.net)) ? Number(row.net) : null;
    return n >= 3 && avg !== null && avg < 0;
  }).length;
}

function criteriaFor({ tradesCount, evaluation, drawdownPct, stressNetPnl, negativeRegimes, baselineMean }) {
  const lower = isNum(evaluation?.lower) ? evaluation.lower : null;
  const upper = isNum(evaluation?.upper) ? evaluation.upper : null;
  const mean = isNum(evaluation?.mean) ? evaluation.mean : null;
  const criteria = [
    { key: "sample", label: `Minstens ${PROMOTION_MIN_TRADES} afgesloten trades`,
      status: tradesCount >= PROMOTION_MIN_TRADES ? "pass" : "fail", detail: `${tradesCount} trades.` },
    { key: "lower_band", label: "95%-onderkant gemiddeld netto boven €0",
      status: lower === null ? "unknown" : lower > 0 ? "pass" : "fail",
      detail: lower === null ? "Nog geen 95%-band." : `onderkant €${round(lower, 4)} · bovenkant €${round(upper, 4)}.` },
    { key: "stress", label: "Netto positief bij 0,5% stresskosten",
      status: stressNetPnl === null ? "unknown" : stressNetPnl > 0 ? "pass" : "fail",
      detail: stressNetPnl === null ? "Stresskosten niet gemeten voor deze variant." : `netto €${stressNetPnl}.` },
    { key: "drawdown", label: `Grootste daling maximaal ${PROMOTION_MAX_DRAWDOWN_PCT}%`,
      status: drawdownPct === null || !isNum(drawdownPct) ? "unknown" : drawdownPct <= PROMOTION_MAX_DRAWDOWN_PCT ? "pass" : "fail",
      detail: isNum(drawdownPct) ? `${round(drawdownPct, 2)}%.` : "Niet gemeten." },
    { key: "regimes", label: "Hooguit één regime met minstens 3 trades negatief",
      status: negativeRegimes <= 1 ? "pass" : "fail", detail: `${negativeRegimes} negatief regime${negativeRegimes === 1 ? "" : "s"}.` }
  ];
  if (baselineMean !== null) {
    criteria.push({ key: "baseline", label: "Gemiddeld netto per trade boven de paperbot",
      status: mean === null ? "unknown" : mean > baselineMean ? "pass" : "fail",
      detail: `variant €${round(mean, 4)} · paperbot €${round(baselineMean, 4)}.` });
  }
  return { criteria, lower, upper, mean };
}

export function evaluateTrialCandidate(row, { raw = null, kind = "experiment", baseline = null, now = Date.now() } = {}) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id || row.name || "onbekend");
  const name = String(row.name || id);
  const rawTrades = Array.isArray(raw?.trades) ? raw.trades : null;
  const allTrades = rawTrades || (Array.isArray(row.trades) ? row.trades : []);
  const evaluation = row.evaluation && typeof row.evaluation === "object" ? row.evaluation : {};
  // A variant must beat the baseline on average net per trade, on top of the
  // 95% lower band above zero, before it can be a promotion candidate.
  const tradesCount = Math.max(0, Number(row.tradesCount) || Number(evaluation.n) || 0);
  const netPnl = isNum(Number(row.netPnl)) ? Number(row.netPnl) : null;
  const roiPct = isNum(Number(row.roiPct)) ? Number(row.roiPct) : null;
  const drawdownPct = row.drawdownPct === null || row.drawdownPct === undefined ? null : Number(row.drawdownPct);
  const stressNetPnl = stressSum(allTrades) ?? (isNum(Number(row.stressNetPnl)) ? Number(row.stressNetPnl) : null);
  const negativeRegimes = negativeRegimeCount(row.regimes);
  const baselineMean = isNum(Number(baseline?.evaluation?.mean)) ? Number(baseline.evaluation.mean) : null;
  const { criteria, lower, upper, mean } = criteriaFor({ tradesCount, evaluation, drawdownPct: isNum(drawdownPct) ? drawdownPct : null, stressNetPnl, negativeRegimes, baselineMean });
  const stopReason = (isNum(upper) && upper < 0) || (isNum(drawdownPct) && drawdownPct > PROMOTION_STOP_DRAWDOWN_PCT)
    || (stressNetPnl !== null && stressNetPnl < 0);
  const beatsBaseline = baselineMean === null || (mean !== null && mean > baselineMean);
  let verdict;
  if (stopReason) verdict = "stop";
  else if (tradesCount < PROMOTION_MIN_TRADES) verdict = "meer_meten";
  else if (!isNum(lower)) verdict = "onbeslist";
  else if (lower > 0 && beatsBaseline && (isNum(drawdownPct) ? drawdownPct <= PROMOTION_MAX_DRAWDOWN_PCT : true)
    && (stressNetPnl === null || stressNetPnl > 0) && negativeRegimes <= 1) verdict = "promoot_kandidaat";
  else verdict = "meer_meten";
  const action = verdict === "promoot_kandidaat" ? "Klaar voor een aparte promotieproef; wijzig nog geen officiële regel."
    : verdict === "stop" ? "Degradeer: stop deze variant volgens de vaste stopregel."
      : verdict === "onbeslist" ? "Onbeslist: wacht op een volledige 95%-band."
        : "Meer meten: de vaste promotieregel is nog niet gehaald.";
  const reasons = [];
  if (isNum(upper) && upper < 0) reasons.push(`De 95%-band ligt onder €0 (bovenkant €${round(upper, 4)}).`);
  if (isNum(drawdownPct) && drawdownPct > PROMOTION_STOP_DRAWDOWN_PCT) reasons.push(`Grootste daling ${round(drawdownPct, 2)}% is boven ${PROMOTION_STOP_DRAWDOWN_PCT}%.`);
  if (stressNetPnl !== null && stressNetPnl < 0) reasons.push(`Netto bij 0,5% stresskosten is negatief (€${stressNetPnl}).`);
  if (verdict === "meer_meten") {
    if (tradesCount < PROMOTION_MIN_TRADES) reasons.push(`Nog ${PROMOTION_MIN_TRADES - tradesCount} trades nodig.`);
    if (isNum(lower) && lower <= 0) reasons.push("De 95%-onderkant ligt niet boven €0.");
    if (baselineMean !== null && !beatsBaseline) reasons.push("Het gemiddelde netto per trade is niet beter dan de paperbot.");
    if (isNum(drawdownPct) && drawdownPct > PROMOTION_MAX_DRAWDOWN_PCT) reasons.push(`Grootste daling boven ${PROMOTION_MAX_DRAWDOWN_PCT}%.`);
    if (negativeRegimes > 1) reasons.push(`${negativeRegimes} regimes met minstens 3 trades zijn negatief.`);
  }
  if (verdict === "promoot_kandidaat") reasons.push("Alle vaste promotiecriteria zijn gehaald.");
  return { id, name, kind, verdict, action, tradesCount, netPnl: round(netPnl), roiPct: round(roiPct),
    drawdownPct: isNum(drawdownPct) ? round(drawdownPct, 2) : null, stressNetPnl: round(stressNetPnl, 4),
    negativeRegimes, evaluation: { n: evaluation.n ?? tradesCount, mean: evaluation.mean ?? null, lower: evaluation.lower ?? null,
      upper: evaluation.upper ?? null, verdict: evaluation.verdict || evaluation.status || null },
    criteria, reasons, evaluatedAt: now };
}

export function paperBaselineFor(ledger) {
  const nets = (Array.isArray(ledger?.events) ? ledger.events : [])
    .filter((event) => event?.type === "closed" && isNum(Number(event.net))).map((event) => Number(event.net));
  if (!nets.length) return null;
  const mean = nets.reduce((total, value) => total + value, 0) / nets.length;
  return { evaluation: { n: nets.length, mean: round(mean, 4) } };
}

export function buildTrialPromotion({ shadowPortfolios = null, shadowRaw = null, experimentalTrials = [], paperBaseline = null, now = Date.now() } = {}) {
  const items = [];
  const shadowItems = Array.isArray(shadowPortfolios?.items) ? shadowPortfolios.items : [];
  const controlRow = shadowItems.find((row) => row?.id === "control") || null;
  for (const row of shadowItems) {
    const baseline = row?.id === "control" ? null : controlRow;
    const evaluated = evaluateTrialCandidate(row, { raw: rawFor(shadowRaw, row?.id), kind: "shadow", baseline, now });
    if (evaluated) items.push(evaluated);
  }
  const experimentBaseline = paperBaseline || controlRow;
  for (const row of Array.isArray(experimentalTrials) ? experimentalTrials : []) {
    const evaluated = evaluateTrialCandidate(row, { kind: "experiment", baseline: experimentBaseline, now });
    if (evaluated) items.push(evaluated);
  }
  const counts = { promote: 0, measure: 0, stop: 0, unknown: 0 };
  for (const item of items) {
    if (item.verdict === "promoot_kandidaat") counts.promote += 1;
    else if (item.verdict === "stop") counts.stop += 1;
    else if (item.verdict === "onbeslist") counts.unknown += 1;
    else counts.measure += 1;
  }
  const order = { promoot_kandidaat: 0, stop: 1, meer_meten: 2, onbeslist: 3 };
  items.sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9) || b.tradesCount - a.tradesCount || a.name.localeCompare(b.name));
  const summary = !items.length ? "Nog geen proefportfolio's om te beoordelen."
    : `${counts.promote} klaar voor promotie · ${counts.measure} meer meten · ${counts.stop} stop · ${counts.unknown} onbeslist.`;
  return { version: 1, ruleVersion: PROMOTION_RULE_VERSION, evaluatedAt: now, rule: PROMOTION_RULE,
    minTrades: PROMOTION_MIN_TRADES, maxDrawdownPct: PROMOTION_MAX_DRAWDOWN_PCT, stopDrawdownPct: PROMOTION_STOP_DRAWDOWN_PCT,
    items, counts, summary, readOnly: true, orderPlaced: false, autoChange: false,
    note: "Vaste promotie- en degradatieregel. De uitkomst is advies aan de eigenaar; geen enkele proef of officiële regel wordt automatisch aangepast of gepromoveerd." };
}
