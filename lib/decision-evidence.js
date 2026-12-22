// Bewijs bij elke afgesloten paper- en livebeslissing en een rustige
// herberekening van regelwijzigingen op die vaste momentopnamen. Alleen-lezen
// voor de handel: dit plaatst geen order en wijzigt geen positie of regel.
export const DECISION_EVIDENCE_MAX = 80;
export const DECISION_EVIDENCE_COST_PCT = 0.5;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const toNumber = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const cleanText = (value, limit = 40) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
};
const positive = (value) => {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
};

function cleanItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const source = raw.source === "live" ? "live" : raw.source === "paper" ? "paper" : null;
  const symbol = String(raw.symbol || "").trim().toUpperCase();
  const at = toNumber(raw.at);
  const entry = positive(raw.entry);
  if (!source || !SYMBOL.test(symbol) || at === null || entry === null) return null;
  const item = {
    id: cleanText(raw.id, 120) || `${source}|${symbol}|${at}`, source, symbol, at, entry,
    exit: positive(raw.exit), high: positive(raw.high), low: positive(raw.low),
    net: toNumber(raw.net), allocation: positive(raw.allocation), units: positive(raw.units),
    stop: positive(raw.stop), target: positive(raw.target)
  };
  const openedAt = toNumber(raw.openedAt);
  if (openedAt !== null) item.openedAt = openedAt;
  const reason = cleanText(raw.reason, 40);
  if (reason) item.reason = reason;
  const score = toNumber(raw.score ?? raw.confidence);
  if (score !== null) item.score = score;
  const confidence = toNumber(raw.confidence);
  if (confidence !== null) item.confidence = confidence;
  return item;
}

export function normalizeDecisionEvidence(value) {
  const base = { version: 1, updatedAt: null, items: [] };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = toNumber(value.updatedAt);
  const seen = new Set();
  base.items = (Array.isArray(value.items) ? value.items : []).map(cleanItem).filter((item) => {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  }).sort((a, b) => a.at - b.at).slice(-DECISION_EVIDENCE_MAX);
  return base;
}

function publishedSignalFor(events, closeEvent) {
  const symbol = String(closeEvent.symbol || "").toUpperCase();
  const publishedAt = toNumber(closeEvent.publishedAt);
  const at = toNumber(closeEvent.at);
  let best = null;
  for (const event of events) {
    if (!event || event.type !== "published" || !event.signal || typeof event.signal !== "object") continue;
    const signal = event.signal;
    if (String(signal.symbol || "").toUpperCase() !== symbol) continue;
    const signalAt = toNumber(signal.publishedAt) ?? toNumber(event.at);
    if (signalAt === null || (at !== null && signalAt > at + 1)) continue;
    if (publishedAt !== null && signalAt === publishedAt) return signal;
    if (!best || signalAt >= best.at) best = { at: signalAt, signal };
  }
  return best?.signal || null;
}

export function updateDecisionEvidence(previous, { state = null, now = Date.now() } = {}) {
  const base = normalizeDecisionEvidence(previous);
  const seen = new Set(base.items.map((item) => item.id));
  const additions = [];
  const events = Array.isArray(state?.events) ? state.events : [];
  for (const event of events) {
    if (!event || event.type !== "closed" || !isNum(Number(event.net))) continue;
    const symbol = String(event.symbol || "").toUpperCase();
    const at = toNumber(event.at);
    const entry = positive(event.entry);
    if (!SYMBOL.test(symbol) || at === null || entry === null) continue;
    const id = `paper|${symbol}|${at}|${entry}`;
    if (seen.has(id)) continue;
    const signal = publishedSignalFor(events, event);
    const units = positive(event.units);
    const allocation = positive(signal?.allocation) ?? (units ? round(units * entry * 1.0025, 8) : null);
    const item = cleanItem({
      id, source: "paper", symbol, at, entry, exit: positive(event.price),
      high: positive(event.highPrice), low: positive(event.lowPrice),
      net: toNumber(event.net), allocation, units, stop: positive(signal?.stop), target: positive(signal?.target),
      openedAt: toNumber(event.openedAt), reason: event.reason, score: signal?.score, confidence: signal?.confidence
    });
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    additions.push(item);
  }
  const liveTrades = Array.isArray(state?.live?.trades) ? state.live.trades : [];
  for (const trade of liveTrades) {
    if (!trade || typeof trade !== "object") continue;
    const symbol = String(trade.symbol || "").toUpperCase();
    const at = toNumber(trade.at);
    const net = toNumber(trade.pnlEur);
    if (!SYMBOL.test(symbol) || at === null || net === null) continue;
    const id = `live|${symbol}|${at}`;
    if (seen.has(id)) continue;
    const units = positive(trade.units);
    const allocation = positive(trade.spentEur);
    const entry = positive(trade.buyAveragePrice) ?? (units && allocation ? round(allocation / units, 8) : null);
    const exit = positive(trade.sellAveragePrice) ?? (units && positive(trade.proceedsEur) ? round(positive(trade.proceedsEur) / units, 8) : null);
    if (entry === null) continue;
    const item = cleanItem({ id, source: "live", symbol, at, entry, exit, net, allocation, units, reason: "live" });
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    additions.push(item);
  }
  if (!additions.length) return { decisionEvidence: base, added: 0, changed: false };
  const items = [...base.items, ...additions].sort((a, b) => a.at - b.at).slice(-DECISION_EVIDENCE_MAX);
  return {
    decisionEvidence: { version: 1, updatedAt: now, items }, added: additions.length, changed: true
  };
}

function listOf(evidence) {
  if (Array.isArray(evidence)) return normalizeDecisionEvidence({ items: evidence }).items;
  return normalizeDecisionEvidence(evidence).items;
}

// Herberekent een voorgestelde uitstapregel op de vastgelegde trades. De volgorde
// van hoogste en laagste koers is onbekend; de stop telt daarom eerst. Zo is de
// uitkomst een voorzichtige illustratie en geen backtestgarantie.
export function replayRuleChange(evidence, change = {}) {
  const items = listOf(evidence);
  const stopPct = positive(change?.stopPct);
  const targetPct = positive(change?.targetPct);
  const minScore = toNumber(change?.minScore);
  const minConfidence = toNumber(change?.minConfidence);
  const exitsChanged = stopPct !== null || targetPct !== null;
  let n = 0, skipped = 0, skippedEntries = 0, changedExits = 0;
  let baselineNet = 0, alternativeNet = 0, improved = 0, worsened = 0, unchanged = 0;
  for (const item of items) {
    const allocation = item.allocation ?? (item.units && item.entry ? round(item.units * item.entry * 1.0025, 8) : null);
    if (!(allocation > 0)) { skipped += 1; continue; }
    const originalPct = isNum(item.net) ? (item.net / allocation) * 100
      : (item.exit && item.entry ? (item.exit / item.entry - 1) * 100 - DECISION_EVIDENCE_COST_PCT : null);
    if (originalPct === null) { skipped += 1; continue; }
    const baseNet = isNum(item.net) ? item.net : allocation * originalPct / 100;
    const thresholdScore = minScore !== null && isNum(item.score) && item.score < minScore;
    const thresholdConfidence = minConfidence !== null && isNum(item.confidence) && item.confidence < minConfidence;
    if (thresholdScore || thresholdConfidence) {
      n += 1; skippedEntries += 1; baselineNet += baseNet;
      continue;
    }
    let alternativePct = originalPct;
    if (exitsChanged) {
      if (!isNum(item.high) || !isNum(item.low)) { skipped += 1; continue; }
      const altStop = stopPct !== null ? item.entry * (1 - stopPct / 100) : item.stop;
      const altTarget = targetPct !== null ? item.entry * (1 + targetPct / 100) : item.target;
      let exitPrice = item.exit;
      let usedRule = false;
      if (isNum(altStop) && altStop > 0 && item.low <= altStop) { exitPrice = altStop; usedRule = true; }
      else if (isNum(altTarget) && altTarget > 0 && item.high >= altTarget) { exitPrice = altTarget; usedRule = true; }
      if (usedRule) alternativePct = (exitPrice / item.entry - 1) * 100 - DECISION_EVIDENCE_COST_PCT;
    }
    n += 1;
    baselineNet += baseNet;
    alternativeNet += allocation * alternativePct / 100;
    if (Math.abs(alternativePct - originalPct) > 1e-6) {
      changedExits += 1;
      if (alternativePct > originalPct) improved += 1;
      else worsened += 1;
    } else unchanged += 1;
  }
  const deltaNet = round(alternativeNet - baselineNet, 4) ?? 0;
  const roundedBase = round(baselineNet, 4) ?? 0;
  return {
    change: { ...(stopPct !== null ? { stopPct } : {}), ...(targetPct !== null ? { targetPct } : {}),
      ...(minScore !== null ? { minScore } : {}), ...(minConfidence !== null ? { minConfidence } : {}) },
    n, skipped, skippedEntries, baselineNet: roundedBase, alternativeNet: round(alternativeNet, 4) ?? 0,
    deltaNet, deltaPct: roundedBase !== 0 ? round((deltaNet / Math.abs(roundedBase)) * 100, 2) : null,
    improved, worsened, unchanged, changedExits,
    note: "Illustratie op vastgelegde trades. Aannames: stop telt eerst, vaste 0,5% retourkosten en geen nieuwe instap."
  };
}

export function replayPresets(evidence) {
  const presets = [
    { id: "baseline", label: "Huidige regels (nulmeting)", change: {} },
    { id: "stop_0_7", label: "Stop 0,7%", change: { stopPct: 0.7 } },
    { id: "stop_1_2", label: "Stop 1,2%", change: { stopPct: 1.2 } },
    { id: "target_4", label: "Doel 4%", change: { targetPct: 4 } },
    { id: "target_6", label: "Doel 6%", change: { targetPct: 6 } },
    { id: "stop_1_2_target_6", label: "Stop 1,2% en doel 6%", change: { stopPct: 1.2, targetPct: 6 } }
  ];
  const items = presets.map((preset) => ({ id: preset.id, label: preset.label, ...replayRuleChange(evidence, preset.change) }))
    .filter((row) => row.n > 0);
  return {
    items,
    note: "Wat als de uitstapregel anders was? Elke rij rekent dezelfde vastgelegde trades opnieuw door. Een nieuwe regel hoort daarna eerst in een proefportefeuille."
  };
}

export function summarizeDecisionEvidence(evidence, { now = Date.now() } = {}) {
  const base = normalizeDecisionEvidence(evidence);
  const paper = base.items.filter((item) => item.source === "paper").length;
  const live = base.items.filter((item) => item.source === "live").length;
  const hasExcursions = base.items.some((item) => isNum(item.high) && isNum(item.low));
  return {
    count: base.items.length, paper, live, hasExcursions, lastAt: base.items.at(-1)?.at ?? null,
    note: base.items.length
      ? "Bij elke afgesloten trade is een compacte momentopname bewaard: instap, uitstap, hoogste en laagste koers en de gebruikte niveaus. Zo kan een regelwijziging op oude trades worden nagerekend."
      : `Nog geen vastgelegde trades. De komende afgesloten paper- en livetrades komen hier automatisch bij (nu ${now ? "actief" : "wachtend"}).`
  };
}
