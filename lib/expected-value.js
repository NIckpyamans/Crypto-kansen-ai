// Verwachte waarde na kosten voor REGIE-adviezen en een echte instap. Puur
// rekenwerk op gemeten trefkansen en niveaus; dit plaatst nooit een order en
// past geen regel aan. Een schatting is geen garantie.
export const EXPECTED_VALUE_MIN_SAMPLE = 20;
export const LIVE_EV_MIN_SAMPLE = 10;
export const DEFAULT_ROUND_TRIP_COST_PCT = 0.5;
const Z_95 = 1.96;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

// Wilson 95%-band voor een kans (0..1). Bij nul waarnemingen is de band leeg.
export function wilsonBand(hits, n, z = Z_95) {
  const total = Math.max(0, Math.floor(Number(n) || 0));
  if (!(total > 0)) return { low: null, high: null };
  const cleanHits = Math.min(total, Math.max(0, Number(hits) || 0));
  const p = cleanHits / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

function parseLevels(levels, fallbackPrice = null) {
  const entry = positive(levels?.entry) ?? positive(fallbackPrice);
  const stop = positive(levels?.stop);
  const target = positive(levels?.target);
  if (entry === null || stop === null || target === null) return null;
  if (!(stop < entry && entry < target)) return null;
  return { entry, stop, target };
}

// Trefkans uit de ijking per adviesscoregroep (netto na kosten, 4 uur). Zonder
// scoregroep of met te weinig metingen valt het advies terug op de adviesrij.
function calibrationFor({ scoreboard, row, minSample }) {
  const calibration = Array.isArray(scoreboard?.calibration) ? scoreboard.calibration : [];
  const group = isNum(Number(row?.score))
    ? calibration.find((item) => isNum(Number(item?.min)) && isNum(Number(item?.max))
      && Number(row.score) >= Number(item.min) && Number(row.score) <= Number(item.max))
    : null;
  const fromGroup = group?.horizons?.["4h"];
  if (fromGroup && isNum(Number(fromGroup.n)) && Number(fromGroup.n) > 0) {
    return { n: Math.floor(Number(fromGroup.n)), hitRate: isNum(Number(fromGroup.hitRate)) ? Number(fromGroup.hitRate) : null,
      source: `scoregroep ${group.id || group.label || ""}`.trim(), minSample };
  }
  const adviceKey = row?.advice;
  const adviceRow = (scoreboard?.net?.advice || []).find((item) => item?.key === adviceKey);
  const fromAdvice = adviceRow?.horizons?.["4h"];
  if (fromAdvice && isNum(Number(fromAdvice.n)) && Number(fromAdvice.n) > 0 && isNum(Number(fromAdvice.hitRate))) {
    return { n: Math.floor(Number(fromAdvice.n)), hitRate: Number(fromAdvice.hitRate),
      source: `advies ${adviceKey}`, minSample };
  }
  return { n: fromAdvice && isNum(Number(fromAdvice.n)) ? Math.floor(Number(fromAdvice.n)) : 0,
    hitRate: null, source: "geen ijking", minSample };
}

function verdictFromBand({ sample, minSample, hitRatePct, netLowPct, netHighPct }) {
  if (!isNum(sample) || sample < minSample || !isNum(hitRatePct)) return "onvoldoende_data";
  if (netLowPct > 0) return "positief";
  if (netHighPct < 0) return "negatief";
  return "onbeslist";
}

function calculateNet({ hitRatePct, lowPct, highPct, rewardPct, riskPct, costPct, allocationEur }) {
  const p = hitRatePct / 100, pLow = lowPct / 100, pHigh = highPct / 100;
  const grossPct = p * rewardPct + (1 - p) * riskPct;
  const lowGross = pLow * rewardPct + (1 - pLow) * riskPct;
  const highGross = pHigh * rewardPct + (1 - pHigh) * riskPct;
  const netPct = grossPct - costPct;
  const netLowPct = lowGross - costPct;
  const netHighPct = highGross - costPct;
  const allocation = positive(allocationEur) ?? 25;
  return {
    grossPct: round(grossPct, 4), costPct: round(costPct, 4),
    netPct: round(netPct, 4), netLowPct: round(netLowPct, 4), netHighPct: round(netHighPct, 4),
    netEur: round((allocation * netPct) / 100, 2), netLowEur: round((allocation * netLowPct) / 100, 2),
    netHighEur: round((allocation * netHighPct) / 100, 2)
  };
}

export function expectedValueForAdvice({ row, scoreboard = null, allocationEur = 25, costPct = null, minSample = EXPECTED_VALUE_MIN_SAMPLE } = {}) {
  const base = { available: false, symbol: row?.symbol || null, advice: row?.advice || null, side: row?.side || "buy",
    sample: 0, hitRatePct: null, hitLowPct: null, hitHighPct: null, rewardPct: null, riskPct: null,
    grossPct: null, costPct: null, netPct: null, netLowPct: null, netHighPct: null,
    netEur: null, netLowEur: null, netHighEur: null, verdict: "onvoldoende_data",
    note: "Nog geen verwachtingswaarde beschikbaar." };
  if (!row || row.side !== "buy") return { ...base, note: "Verwachtingswaarde wordt alleen voor koopadviezen berekend." };
  const levels = parseLevels(row.levels, row.price);
  if (!levels) return { ...base, note: "Geen geldige instap, stop en doel; verwachtingswaarde niet te berekenen." };
  const cleanCost = costPct !== null && costPct !== undefined && isNum(Number(costPct)) && Number(costPct) >= 0 ? Number(costPct)
    : isNum(Number(scoreboard?.costPct)) ? Number(scoreboard.costPct) : DEFAULT_ROUND_TRIP_COST_PCT;
  const calibration = calibrationFor({ scoreboard, row, minSample });
  const rewardPct = ((levels.target / levels.entry) - 1) * 100;
  const riskPct = ((levels.stop / levels.entry) - 1) * 100;
  const band = wilsonBand(calibration.hitRate === null ? 0 : (calibration.hitRate / 100) * calibration.n, calibration.n);
  const hitRatePct = calibration.hitRate;
  const hadBand = calibration.n > 0 && calibration.hitRate !== null && isNum(band.low) && isNum(band.high);
  const pLow = hadBand ? band.low * 100 : 0, pHigh = hadBand ? band.high * 100 : 100;
  const metrics = calculateNet({ hitRatePct: isNum(hitRatePct) ? hitRatePct : 0, lowPct: pLow, highPct: pHigh,
    rewardPct, riskPct, costPct: cleanCost, allocationEur });
  const verdict = verdictFromBand({ sample: calibration.n, minSample, hitRatePct, netLowPct: metrics.netLowPct, netHighPct: metrics.netHighPct });
  const note = verdict === "onvoldoende_data"
    ? `Nog te weinig metingen (${calibration.n} van ${minSample}) om een verwachtingswaarde te tonen.`
    : `Schatting op gemeten trefkans (${calibration.source}, ${calibration.n} metingen), netto na ${round(cleanCost, 2)}% kosten. Geen garantie en geen order.`;
  return { ...base, available: true, sample: calibration.n, hitRatePct: round(hitRatePct, 1),
    hitLowPct: hadBand ? round(pLow, 1) : null, hitHighPct: hadBand ? round(pHigh, 1) : null,
    rewardPct: round(rewardPct, 3), riskPct: round(riskPct, 3), ...metrics, verdict, note };
}

export function adviceExpectedValues({ advice = null, scoreboard = null, depthCost = null, allocationEur = 25, minSample = EXPECTED_VALUE_MIN_SAMPLE } = {}) {
  const rows = Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [];
  const costPct = depthCost?.available && isNum(Number(depthCost.costPct))
    ? Number(depthCost.costPct)
    : isNum(Number(scoreboard?.costPct)) ? Number(scoreboard.costPct) : DEFAULT_ROUND_TRIP_COST_PCT;
  const allocation = positive(allocationEur) ?? 25;
  const items = rows.map((row) => expectedValueForAdvice({ row, scoreboard, allocationEur: allocation, costPct, minSample }));
  const selected = items.find((item) => item.side === "buy" && advice?.symbol && item.symbol === advice.symbol) || items[0] || null;
  const measured = items.filter((item) => item.verdict !== "onvoldoende_data" && item.available);
  const negativeItems = measured.filter((item) => item.verdict === "negatief");
  const positiveItems = measured.filter((item) => item.verdict === "positief");
  const summary = !items.length ? "Geen koopadviezen om te wegen."
    : !measured.length ? `Nog geen verwachtingswaarde: alle ${items.length} koopadviezen hebben minder dan ${minSample} metingen.`
      : negativeItems.length ? `${negativeItems.length} van ${measured.length} gemeten koopadviezen hebben een negatieve verwachting na kosten.`
        : positiveItems.length ? `${positiveItems.length} van ${measured.length} gemeten koopadviezen hebben een positieve verwachting na kosten.`
          : `${measured.length} gemeten koopadviezen zijn onbeslist na kosten.`;
  return { items, selected, summary, costPct: round(costPct, 3), allocationEur: allocation,
    note: "Verwachtingswaarde = gemeten trefkans × winst bij doel + kans op verlies × verlies bij stop, min kosten uit het dieptemodel of 0,5% retourkosten. Een band toont de onzekerheid. Geen garantie en geen order." };
}

export function expectedValueForLiveEntry({ state = null, position = null, orderEur = null, costPct = null, minSample = LIVE_EV_MIN_SAMPLE } = {}) {
  const base = { available: false, sample: 0, hitRatePct: null, hitLowPct: null, hitHighPct: null,
    rewardPct: null, riskPct: null, costPct: round(cleanCost(costPct), 4), netPct: null, netLowPct: null,
    netHighPct: null, netEur: null, netLowEur: null, netHighEur: null,
    verdict: "onvoldoende_data", blocker: null,
    note: "Nog geen verwachtingswaarde voor deze instap." };
  const levels = parseLevels(position, position?.entry);
  if (!levels) return base;
  const events = Array.isArray(state?.events) ? state.events : [];
  const closed = events.filter((event) => event?.type === "closed" && isNum(Number(event.net)));
  const sample = closed.length;
  const hits = closed.filter((event) => Number(event.net) > 0).length;
  const hitRatePct = sample > 0 ? (hits / sample) * 100 : null;
  const band = wilsonBand(hits, sample);
  const hadBand = sample > 0 && isNum(band.low) && isNum(band.high);
  const rewardPct = ((levels.target / levels.entry) - 1) * 100;
  const riskPct = ((levels.stop / levels.entry) - 1) * 100;
  const clean = cleanCost(costPct);
  const metrics = calculateNet({ hitRatePct: isNum(hitRatePct) ? hitRatePct : 0,
    lowPct: hadBand ? band.low * 100 : 0, highPct: hadBand ? band.high * 100 : 100,
    rewardPct, riskPct, costPct: clean, allocationEur: orderEur });
  const verdict = verdictFromBand({ sample, minSample, hitRatePct, netLowPct: metrics.netLowPct, netHighPct: metrics.netHighPct });
  const blocker = verdict === "negatief"
    ? { code: "negative_expected_value", message: `Verwachte waarde van deze instap is negatief na kosten (${(sample)} papertrades, band ${metrics.netLowPct}% tot ${metrics.netHighPct}%).` }
    : null;
  const note = verdict === "onvoldoende_data"
    ? `Nog te weinig afgesloten papertrades (${sample} van ${minSample}) voor een verwachtingswaarde.`
    : `Verwachte waarde op basis van ${sample} afgesloten papertrades en ${round(clean, 2)}% retourkosten. Geen garantie.`;
  return { ...base, available: true, sample, hitRatePct: round(hitRatePct, 1),
    hitLowPct: hadBand ? round(band.low * 100, 1) : null, hitHighPct: hadBand ? round(band.high * 100, 1) : null,
    rewardPct: round(rewardPct, 3), riskPct: round(riskPct, 3), ...metrics, verdict, blocker, note };
}

function cleanCost(costPct) {
  const value = Number(costPct);
  if (isNum(value) && value > 0) return Math.max(0.5, value);
  return DEFAULT_ROUND_TRIP_COST_PCT;
}
