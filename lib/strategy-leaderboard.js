// Eerlijke ranglijst van alle strategieën: paperbot, REGIE-proef, de zeven
// proefportfolio's en echt handelen, naast contant, BTC en een gelijk gewogen
// mandje. Alleen-lezen: dit plaatst geen order en wijzigt geen register.
export const LEADERBOARD_MIN_TRADES = 30;
export const LEADERBOARD_EXTRA_COST_RATE = 0.0025;
// Eén vooraf vastgelegde hoofdtoets. Alleen deze toets telt als bewijs;
// proefportefeuilles en extra checks zijn verkenning en bewijs apart.
export const PRIMARY_TEST = Object.freeze({
  id: "stress-net-mean-above-zero",
  hypothesis: "Na 0,25% extra kosten per kant is het gemiddelde netto resultaat per afgesloten trade hoger dan nul.",
  minTrades: LEADERBOARD_MIN_TRADES,
  extraCostRate: LEADERBOARD_EXTRA_COST_RATE,
  confidencePct: 95,
  role: "bevestigend",
  rule: "Alleen de paperbot en REGIE doen mee aan de hoofdtoets. Proefportfolio's en losse varianten zijn verkenning en tellen niet als bewijs."
});
const Z = 1.96;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const num = (value) => value !== null && value !== undefined && value !== "" && isNum(Number(value)) ? Number(value) : null;
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const eur = (value) => isNum(value) ? `€${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}` : "—";

function candleRows(candles) {
  return (Array.isArray(candles) ? candles : []).map((row) => {
    if (Array.isArray(row)) return { timestamp: Number(row[0]), close: Number(row[4]) };
    return { timestamp: Number(row?.timestamp ?? row?.at), close: Number(row?.close) };
  }).filter((row) => isNum(row.timestamp) && isNum(row.close) && row.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
}

// Buy-and-hold rendement tussen twee momenten, uit bestaande dagkaarsen.
export function benchmarkReturns({ candlesBySymbol = {}, startedAt = null, now = Date.now() } = {}) {
  const symbols = [];
  const returns = [];
  const entries = Object.entries(candlesBySymbol && typeof candlesBySymbol === "object" ? candlesBySymbol : {});
  for (const [symbol, candles] of entries) {
    const rows = candleRows(candles);
    const start = isNum(startedAt) ? startedAt : rows[0]?.timestamp ?? null;
    if (!isNum(start)) continue;
    const first = rows.find((row) => row.timestamp >= start) || rows[0];
    const usable = rows.filter((row) => row.timestamp <= now);
    const last = usable[usable.length - 1];
    if (!first || !last || !(first.timestamp < last.timestamp)) continue;
    returns.push((last.close / first.close - 1) * 100);
    symbols.push(String(symbol).toUpperCase());
  }
  const btcRow = candlesBySymbol?.BTC || candlesBySymbol?.btc;
  let btcPct = null;
  if (btcRow) {
    const rows = candleRows(btcRow);
    const start = isNum(startedAt) ? startedAt : rows[0]?.timestamp ?? null;
    const first = rows.find((row) => row.timestamp >= start) || rows[0];
    const last = rows.filter((row) => row.timestamp <= now).pop();
    if (first && last && first.timestamp < last.timestamp) btcPct = round((last.close / first.close - 1) * 100, 2);
  }
  const basketPct = returns.length >= 2 ? round(mean(returns), 2) : null;
  return { btcPct, basketPct, symbols,
    note: "BTC en het mandje zijn buy-and-hold vanaf de start van de proef, uit dagkaarsen, zonder kosten." };
}

function tradeNets(trades) {
  return (Array.isArray(trades) ? trades : []).map((trade) => {
    if (isNum(Number(trade))) return Number(trade);
    return isNum(Number(trade?.net)) ? Number(trade.net) : null;
  }).filter(isNum);
}

// Stresstest: elk afgesloten trade betaalt 0,25% extra per kant. Gebruik de
// bekende kosten of een schatting uit inleg/omvang; ohne gegevens blijft de
// uitkomst gelijk en telt de trade niet als volledig gestrest.
function stressNetsFor(trades) {
  let covered = 0;
  const nets = (Array.isArray(trades) ? trades : []).map((trade) => {
    const net = isNum(Number(trade)) ? Number(trade) : isNum(Number(trade?.net)) ? Number(trade.net) : null;
    if (net === null) return null;
    let extra = isNum(Number(trade?.stressCost)) && Number(trade.stressCost) >= 0 ? Number(trade.stressCost) : null;
    if (extra === null && isNum(Number(trade?.fee)) && Number(trade.fee) >= 0) extra = Number(trade.fee);
    if (extra === null) {
      const allocation = isNum(Number(trade?.allocation)) ? Number(trade.allocation) : null;
      const principal = allocation ?? (isNum(Number(trade?.units)) && isNum(Number(trade?.entry))
        ? Number(trade.units) * Number(trade.entry) : null);
      if (principal !== null) extra = 2 * LEADERBOARD_EXTRA_COST_RATE * principal;
    }
    if (extra === null) return net;
    covered += 1;
    return net - Math.max(0, extra);
  }).filter(isNum);
  return { nets, covered };
}

function ciBand(nets) {
  const n = nets.length;
  if (n < 2) return { n, avg: n ? nets[0] : null, low: null, high: null };
  const avg = mean(nets);
  const variance = nets.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (n - 1);
  const margin = Z * Math.sqrt(variance / n);
  return { n, avg, low: avg - margin, high: avg + margin };
}

function drawdown(curve, nets, initialCash) {
  const points = (Array.isArray(curve) ? curve : []).map((point) => Number(point?.value ?? point)).filter(isNum);
  if (points.length < 2) {
    if (!nets.length || !(Number(initialCash) > 0)) return null;
    let value = Number(initialCash), peak = value, worst = 0;
    for (const net of nets) {
      value += net;
      peak = Math.max(peak, value);
      if (peak > 0) worst = Math.max(worst, ((peak - value) / peak) * 100);
    }
    return round(worst, 2);
  }
  let peak = -Infinity, worst = 0;
  for (const value of points) {
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.max(worst, ((peak - value) / peak) * 100);
  }
  return round(worst, 2);
}

function verdictFor(n, low, high) {
  if (n < LEADERBOARD_MIN_TRADES || low === null || high === null) return "te weinig trades";
  if (low > 0) return "beter na kosten";
  if (high < 0) return "slechter na kosten";
  return "onbeslist";
}

function strategyRow({ id, name, kind, initialCash = null, equity = null, netPnl = null, roiPct = null,
  trades = [], wins = 0, losses = 0, curve = null, drawdownPct = null, avgNet = null, low = null, high = null,
  feesPaid = null, benchmarks = {}, note = "" }) {
  const nets = tradeNets(trades);
  const n = isNum(Number(trades?.length)) && typeof trades?.length === "number" && Array.isArray(trades) && trades.length
    ? trades.length : Math.max(nets.length, Number(trades?.length) || 0);
  const band = ciBand(nets);
  const stress = stressNetsFor(trades);
  const stressBand = ciBand(stress.nets);
  const stressPnl = stress.nets.length ? stress.nets.reduce((sum, value) => sum + value, 0) : null;
  const avg = num(avgNet) ?? band.avg;
  const ciLow = num(low) ?? band.low;
  const ciHigh = num(high) ?? band.high;
  const base = num(initialCash) !== null && num(initialCash) > 0 ? num(initialCash) : null;
  const pnl = num(netPnl) ?? (nets.length ? nets.reduce((sum, value) => sum + value, 0) : null);
  const roi = num(roiPct) ?? (pnl !== null && base ? (pnl / base) * 100 : null);
  const fees = num(feesPaid);
  const btc = num(benchmarks.btcPct);
  const basket = num(benchmarks.basketPct);
  const tradeCount = Math.max(band.n, Number(n) || 0);
  const stressRoi = stressPnl !== null && base ? (stressPnl / base) * 100 : null;
  const evidenceRole = kind === "paper" || kind === "regie" ? "bevestigend" : kind === "shadow" ? "verkennend" : kind === "live" ? "werkelijk" : "overig";
  return {
    id, name, kind: kind || "strategy", evidenceRole,
    initialCash: base === null ? null : round(base), equity: num(equity) === null ? null : round(num(equity)),
    netPnl: pnl === null ? null : round(pnl, 2), roiPct: roi === null ? null : round(roi, 2),
    trades: tradeCount, wins: Number(wins) || 0, losses: Number(losses) || 0,
    maxDrawdownPct: num(drawdownPct) !== null ? round(num(drawdownPct), 2) : drawdown(curve, nets, base),
    avgNetPerTrade: num(avg) === null ? null : round(num(avg), 4),
    ciLow: num(ciLow) === null ? null : round(num(ciLow), 4),
    ciHigh: num(ciHigh) === null ? null : round(num(ciHigh), 4),
    verdict: verdictFor(tradeCount, num(ciLow), num(ciHigh)),
    stressExtraCostPctPerSide: round(LEADERBOARD_EXTRA_COST_RATE * 100, 2),
    stressComplete: tradeCount > 0 && stress.covered >= tradeCount,
    stressNetPnl: stressPnl === null ? null : round(stressPnl, 2),
    stressRoiPct: stressRoi === null ? null : round(stressRoi, 2),
    stressCiLow: stressBand.low === null ? null : round(stressBand.low, 4),
    stressCiHigh: stressBand.high === null ? null : round(stressBand.high, 4),
    stressVerdict: verdictFor(tradeCount, stressBand.low, stressBand.high),
    noCostNetPnl: fees !== null && pnl !== null ? round(pnl + fees, 2) : null,
    costDragPct: fees !== null && base ? round((fees / base) * 100, 3) : null,
    vsCashPct: roi === null ? null : round(roi, 2),
    vsBtcPct: roi !== null && btc !== null ? round(roi - btc, 2) : null,
    vsBasketPct: roi !== null && basket !== null ? round(roi - basket, 2) : null,
    rank: null, note
  };
}

// Bouwt de ranglijst uit de samenvattingen die de desk al berekent.
export function buildStrategyLeaderboard({ paper = null, regie = null, shadows = null, live = null,
  benchmarks = null, startedAt = null, now = Date.now() } = {}) {
  const bench = {
    btcPct: num(benchmarks?.btcPct) === null ? null : round(num(benchmarks.btcPct), 2),
    basketPct: num(benchmarks?.basketPct) === null ? null : round(num(benchmarks.basketPct), 2)
  };
  const strategies = [];
  if (paper && typeof paper === "object") {
    strategies.push(strategyRow({ id: "paperbot", name: "Paperbot", kind: "paper",
      initialCash: paper.initialCash, equity: paper.equity, netPnl: paper.netPnl, roiPct: paper.roiPct,
      trades: paper.trades || [], wins: paper.wins, losses: paper.losses, curve: paper.curve,
      feesPaid: paper.feesPaid ?? null, benchmarks: bench,
      note: "De officiële fictieve paperbot; enige beslisser." }));
  }
  if (regie && typeof regie === "object") {
    strategies.push(strategyRow({ id: "regie-portfolio", name: "REGIE-proef", kind: "regie",
      initialCash: regie.initialCash, equity: regie.equity, netPnl: regie.netPnl, roiPct: regie.roiPct,
      trades: regie.trades || [], wins: regie.wins, losses: regie.losses, curve: regie.curve,
      feesPaid: regie.feesPaid ?? null, benchmarks: bench,
      note: "Alleen op KOOP-adviezen van REGIE; fictief, max 2% risico." }));
  }
  for (const item of Array.isArray(shadows?.items) ? shadows.items : []) {
    if (!item || typeof item !== "object") continue;
    const evaluation = item.evaluation && typeof item.evaluation === "object" ? item.evaluation : {};
    strategies.push(strategyRow({ id: `shadow-${item.id || item.name}`, name: item.name || item.id || "Proefportfolio",
      kind: "shadow", initialCash: item.initialCash, equity: item.equity, netPnl: item.netPnl, roiPct: item.roiPct,
      trades: item.trades || [], wins: item.wins, losses: item.losses, curve: item.curve, drawdownPct: item.drawdownPct,
      avgNet: evaluation.mean, low: evaluation.lower, high: evaluation.upper, benchmarks: bench,
      note: item.rule || "Fictieve proefvariant met vaste regels." }));
  }
  if (live && typeof live === "object" && Array.isArray(live.trades) && live.trades.length) {
    const nets = live.trades.map((trade) => Number(trade?.pnlEur)).filter(isNum);
    const pnl = num(live.realized) ?? nets.reduce((sum, value) => sum + value, 0);
    const base = num(live.initialCash) !== null && num(live.initialCash) > 0 ? num(live.initialCash) : null;
    const curve = []; let running = base ?? 0;
    if (base !== null) curve.push({ value: running });
    for (const net of nets) { running += net; curve.push({ value: running }); }
    strategies.push(strategyRow({ id: "live", name: "Echt handelen", kind: "live",
      initialCash: base, equity: num(live.equity), netPnl: pnl,
      roiPct: base ? (pnl / base) * 100 : null, trades: nets.map((net) => ({ net })),
      wins: nets.filter((net) => net > 0).length, losses: nets.filter((net) => net < 0).length,
      curve: base !== null ? curve : null, feesPaid: live.feesPaid ?? null, benchmarks: bench,
      note: "Werkelijke Bitvavo-uitvoering; alleen getoond als er echte trades zijn." }));
  }
  const sorted = [...strategies].sort((a, b) => {
    const left = isNum(a.roiPct) ? a.roiPct : -Infinity;
    const right = isNum(b.roiPct) ? b.roiPct : -Infinity;
    return right - left || (b.netPnl ?? -Infinity) - (a.netPnl ?? -Infinity);
  });
  const ranking = sorted.map((item, index) => ({ ...item, rank: index + 1 }));
  const benchmarkRows = [
    { id: "cash", name: "Contant", kind: "benchmark", rank: null, roiPct: 0, netPnl: 0, trades: 0, verdict: "ijkpunt",
      note: "Nulmeting: niets doen." },
    { id: "btc", name: "BTC buy-and-hold", kind: "benchmark", rank: null, roiPct: bench.btcPct, netPnl: null, trades: 1,
      verdict: "ijkpunt", note: "BTC aanhouden over dezelfde periode, zonder kosten." },
    { id: "basket", name: "Gelijk gewogen mandje", kind: "benchmark", rank: null, roiPct: bench.basketPct, netPnl: null,
      trades: 1, verdict: "ijkpunt", note: "Gemiddelde buy-and-hold van de gevolgde grote munten, zonder kosten." }
  ];
  return {
    items: [...ranking, ...benchmarkRows], ranking,
    benchmarks: { cashPct: 0, btcPct: bench.btcPct, basketPct: bench.basketPct },
    startedAt: isNum(startedAt) ? startedAt : null, generatedAt: now,
    minTrades: LEADERBOARD_MIN_TRADES, primaryTest: PRIMARY_TEST, proofCandidates: ["paperbot", "regie-portfolio"],
    note: `Ranglijst op netto rendement na kosten. Alleen de paperbot en REGIE doen mee aan de vooraf vastgelegde hoofdtoets; proefportefeuilles zijn verkenning. De hoofdtoets vraagt ${LEADERBOARD_MIN_TRADES} trades en een 95%-band van het gemiddelde netto per trade na ${round(LEADERBOARD_EXTRA_COST_RATE * 100, 2)}% extra kosten per kant die boven nul ligt. BTC, het mandje en contant zijn ijkpunten en tellen niet mee in de rang.`
  };
}

// Eén vooraf vastgelegde hoofdtoets voor paperbot en REGIE. De toets is
// eenvoudig: na extra kosten ligt de 95%-band van het gemiddelde netto per
// trade boven nul. Genoeg trades en vastgezette regels zijn voorwaarden vóór
// de toets. Beter dan BTC en positief rendement zijn aparte aandachtspunten,
// geen extra hoofdtoetsen.
export function buildValidationSummary({ leaderboard = null, ruleVersions = null, startedAt = null, now = Date.now() } = {}) {
  const ranking = Array.isArray(leaderboard?.ranking) ? leaderboard.ranking : [];
  const btcPct = num(leaderboard?.benchmarks?.btcPct);
  const ruleSince = isNum(Number(ruleVersions?.since)) ? Number(ruleVersions.since) : null;
  const ruleChanged = ruleVersions?.changedSincePinned !== false;
  const rulesFrozen = Boolean(ruleSince !== null && !ruleChanged && (!isNum(Number(startedAt)) || ruleSince <= Number(startedAt)));
  const items = ["paperbot", "regie-portfolio"].map((id) => ranking.find((row) => row.id === id)).filter(Boolean).map((row) => {
    const reasons = [];
    const attention = [];
    const trades = Math.max(0, Math.floor(Number(row.trades) || 0));
    if (trades < LEADERBOARD_MIN_TRADES) reasons.push(`Minder dan ${LEADERBOARD_MIN_TRADES} afgesloten trades (${trades}).`);
    if (!row.stressComplete) reasons.push("Kosten per trade ontbreken voor het stresstestscenario.");
    if (!rulesFrozen) {
      reasons.push(ruleSince === null ? "De regels zijn nog niet vastgezet."
        : ruleChanged ? "De regels zijn sinds het vastzetten gewijzigd."
          : "De regels zijn pas na de start van de proef vastgezet.");
    }
    if (row.stressComplete && !(num(row.stressCiLow) > 0)) {
      reasons.push("De hoofdtoets faalt: de 95%-band na extra kosten ligt niet boven nul.");
    }
    if (!(num(row.stressRoiPct) > 0)) attention.push("Het rendement na extra kosten is niet positief.");
    if (btcPct === null) attention.push("Het BTC-ijkpunt ontbreekt.");
    else if (isNum(Number(row.stressRoiPct)) && Number(row.stressRoiPct) <= btcPct) {
      attention.push("Het rendement na extra kosten verslaat BTC aanhouden niet.");
    }
    const passed = reasons.length === 0;
    return { id: row.id, name: row.name, role: "bevestigend", evidenceRole: row.evidenceRole || "bevestigend",
      primaryTestId: PRIMARY_TEST.id, trades, roiPct: row.roiPct, stressRoiPct: row.stressRoiPct,
      stressCiLow: row.stressCiLow, stressCiHigh: row.stressCiHigh,
      stressVerdict: row.stressVerdict, stressComplete: row.stressComplete, vsBtcPct: row.vsBtcPct,
      benchmarkBtcPct: btcPct, rulesFrozen, passed,
      verdict: passed ? "voldoet" : "nog niet", reasons, attention };
  });
  const exploratory = ranking.filter((row) => !["paperbot", "regie-portfolio", "live"].includes(row.id) && row.kind !== "benchmark")
    .map((row) => ({ id: row.id, name: row.name, evidenceRole: row.evidenceRole || "verkennend",
      trades: Math.max(0, Math.floor(Number(row.trades) || 0)), roiPct: row.roiPct,
      note: "Verkenning; telt niet als bewijs voor de hoofdtoets." }));
  return {
    minTrades: LEADERBOARD_MIN_TRADES, extraCostPctPerSide: round(LEADERBOARD_EXTRA_COST_RATE * 100, 2),
    benchmarkBtcPct: btcPct, ruleSince, rulesFrozen, primaryTest: PRIMARY_TEST,
    items, exploratory, generatedAt: now,
    note: `Vooraf vastgelegde hoofdtoets: ${PRIMARY_TEST.hypothesis} Minimaal ${LEADERBOARD_MIN_TRADES} afgesloten trades en vastgezette regels zijn voorwaarden. Alleen de paperbot en REGIE doen mee; proefportfolio's blijven verkenning.`
  };
}

// Eerlijke vergelijking op dezelfde periode. De paperbot startte eerder dan
// REGIE; alleen trades die in het gemeenschappelijke tijdvak zijn gesloten
// tellen mee. De adviesbron en het verschil in beslismoment staan er expliciet
// bij, zodat een timing- of bronvoordeel niet als bewijs doorgaat.
export function buildFairComparison({ paperTrades = [], regieTrades = [], paperStartedAt = null, regieStartedAt = null,
  initialCash = null, now = Date.now() } = {}) {
  const clean = (list) => (Array.isArray(list) ? list : []).filter((trade) => trade && isNum(Number(trade.net)) && !trade.open)
    .map((trade) => ({ ...trade, net: Number(trade.net), closedAt: num(trade.closedAt), openedAt: num(trade.openedAt),
      adviceSource: trade.adviceSource ? String(trade.adviceSource).slice(0, 30) : null }));
  const paper = clean(paperTrades), regie = clean(regieTrades);
  const pStart = num(paperStartedAt) ?? (paper.length ? Math.min(...paper.map((t) => t.openedAt ?? t.closedAt).filter(isNum)) : null);
  const rStart = num(regieStartedAt) ?? (regie.length ? Math.min(...regie.map((t) => t.openedAt ?? t.closedAt).filter(isNum)) : null);
  const paperStart = num(pStart), regieStart = num(rStart);
  const commonFrom = paperStart !== null && regieStart !== null ? Math.max(paperStart, regieStart) : null;
  const timingComplete = commonFrom !== null && [...paper, ...regie].every((trade) => isNum(trade.closedAt));
  const inWindow = (trade) => commonFrom !== null && isNum(trade.closedAt) && trade.closedAt >= commonFrom && trade.closedAt <= now;
  const paperWindow = timingComplete ? paper.filter(inWindow) : paper;
  const regieWindow = timingComplete ? regie.filter(inWindow) : regie;
  const summarize = (rows) => {
    const net = rows.reduce((sum, trade) => sum + trade.net, 0);
    return { trades: rows.length, netPnl: round(net, 4), avgNet: rows.length ? round(net / rows.length, 4) : null,
      roiPct: num(initialCash) !== null && Number(initialCash) > 0 ? round((net / Number(initialCash)) * 100, 2) : null };
  };
  const p = summarize(paperWindow), r = summarize(regieWindow);
  const sources = {};
  for (const trade of regieWindow) {
    const key = trade.adviceSource || "onbekend";
    sources[key] = (sources[key] || 0) + 1;
  }
  const comparable = timingComplete && p.trades > 0 && r.trades > 0;
  const winner = !comparable ? null : r.netPnl > p.netPnl ? "REGIE-proef" : p.netPnl > r.netPnl ? "Paperbot" : "gelijk";
  const adviceSources = [{ id: "paperbot", label: "Eigen paperregels", trades: p.trades },
    { id: "regie", label: "REGIE-advies", trades: r.trades, byOrigin: sources }];
  return {
    comparable, timingComplete, commonFrom, paperStartedAt: paperStart, regieStartedAt: regieStart,
    paper: { ...p, id: "paperbot", name: "Paperbot" }, regie: { ...r, id: "regie-portfolio", name: "REGIE-proef" },
    differenceNetPnl: round(r.netPnl - p.netPnl, 4), winner, adviceSources, generatedAt: now,
    timing: { paperBot: "Elke 5 minuten, eigen paperregels", regie: "Dashboard of elke 15 min, REGIE-advies",
      note: "Beide strategyën worden alleen vergeleken over de periode dat ze allebei bestonden. Open posities en trades van vóór die periode tellen niet mee." },
    advice: { note: "De paperbot handelt op eigen regels; REGIE op zijn eigen adviesbron. Een verschil komt dus deels door de bron en het beslismoment, niet alleen door de regels." },
    note: !timingComplete ? "Nog geen volledige timing vastgelegd; deze vergelijking is nog niet eerlijk."
      : !comparable ? "Nog te weinig gesloten trades van beide in dezelfde periode."
        : `Zelfde periode vanaf ${new Date(commonFrom).toISOString()}: paperbot ${eur(p.netPnl)} netto, REGIE ${eur(r.netPnl)} netto.`
  };
}
