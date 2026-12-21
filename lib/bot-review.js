// Compact bot review attached to a paper trade event at the moment it happens.
// Only bots that the paperbot actually consulted are listed; WHALE and SIGNAL
// are not part of the paper entry rules and are named as not evaluated.
const NAMES = Object.freeze({
  chief: "CHIEF", scout: "SCOUT", sniper: "SNIPER", risk: "RISK", rug: "RUG", shill: "SHILL", exit: "EXIT"
});
const REVIEW_TYPES = new Set(["published", "opened", "closed", "expired", "invalidated", "cancelled", "signal-rejected"]);
const EXIT_REASONS = Object.freeze({
  stop: "harde stop geraakt", target: "winstdoel bereikt", timeout: "72-uurslimiet bereikt", "trend-break": "trend gebroken"
});
const CLOSE_REASONS = Object.freeze({
  expired: "koopzone verlopen", invalidated: "koopzone ongeldig", cancelled: "koopzone geannuleerd"
});

export function isReviewedTradeEvent(type) { return REVIEW_TYPES.has(type); }

function merge(list) {
  const byId = new Map();
  for (const item of list) {
    if (!item?.id || !item.reason) continue;
    const existing = byId.get(item.id);
    if (existing) { if (!existing.reason.includes(item.reason)) existing.reason += ` · ${item.reason}`; }
    else byId.set(item.id, { id: item.id, name: NAMES[item.id] || item.id.toUpperCase(), reason: item.reason });
  }
  return [...byId.values()];
}

function frameTrend(frame) {
  if (!frame?.available) return { available: false, trend: false, aboveEma20: false, bullish: false, rsi: null };
  return {
    available: true,
    trend: frame.close > frame.ema20 && frame.ema20 > frame.ema50,
    aboveEma20: frame.close > frame.ema20,
    bullish: frame.bullish === true,
    rsi: Number.isFinite(frame.rsi) ? Math.round(frame.rsi * 10) / 10 : null
  };
}

// A snapshot for one event. Earlier outcomes are reused for open/close events,
// so the stored review keeps the entry-time supporters and adds the exit rule.
export function buildBotReview({ eventType = "published", symbol = null, reason = null, candidate = null,
  market = {}, state = {}, previous = null, at = Date.now() } = {}) {
  candidate ||= (market?.candidates || []).find((item) => item.symbol === symbol) || null;
  const supporters = [];
  const blockers = [];
  const addSupport = (id, text) => supporters.push({ id, reason: text });
  const addBlock = (id, text) => blockers.push({ id, reason: text });

  if (["closed", "expired", "invalidated", "cancelled"].includes(eventType)) {
    for (const item of previous?.supporters || []) addSupport(item.id, item.reason);
    for (const item of previous?.blockers || []) addBlock(item.id, item.reason);
    const label = eventType === "closed"
      ? `uitstapregel: ${EXIT_REASONS[reason] || reason || "gesloten"}`
      : CLOSE_REASONS[eventType] || eventType;
    addSupport("exit", label);
    return finish({ eventType, symbol, at, supporters, blockers });
  }

  const regime = market?.regime;
  if (regime === "risk-off" || regime === "unknown") addBlock("chief", `marktregime ${regime === "unknown" ? "onbekend" : "risk-off"}`);
  else if (regime) addSupport("chief", `marktregime ${regime === "risk-on" ? "risk-on" : "neutraal"}`);

  if (candidate?.verticalMove === true) addBlock("shill", "verticale sprong vanaf 8%");
  else if (candidate?.verticalMove === false) addSupport("shill", "geen verticale sprong");

  if (candidate?.momentumAligned === true) addSupport("scout", "momentum binnen het venster");
  else if (candidate?.momentumAligned === false) addBlock("scout", "momentum niet in lijn");

  const technical = candidate?.technical || market?.tracked?.[symbol]?.technical || null;
  if (technical?.available) {
    const missing = [];
    if (!technical.aligned) missing.push("tijdframes niet uitgelijnd");
    if (!technical.structure) missing.push("geen uitbraak of retest");
    if (!technical.volumeConfirmed) missing.push("volume onder 1,5× gemiddelde");
    if (missing.length) addBlock("sniper", missing.join(", "));
    else addSupport("sniper", "trend, structuur en volume bevestigd");
  } else if (technical) addBlock("sniper", "onvoldoende kaarsen");

  const external = candidate?.externalCheck || market?.tracked?.[symbol]?.externalCheck || null;
  if (external) {
    if (external.status === "divergent") addBlock("rug", "Kraken wijkt af");
    else addSupport("rug", "geen koersafwijking met Kraken");
  }

  if (candidate?.entryRule) {
    if (candidate.entryRule.action === "allow") addSupport("risk", `instapregel: ${candidate.entryRule.reason || "toegestaan"}`);
    else addBlock("risk", `instapregel: ${candidate.entryRule.reason || candidate.entryRule.action}`);
  }
  if (candidate?.plan?.valid === true) addSupport("risk", "risico en netto opbrengst binnen grens");
  else if (candidate?.plan?.valid === false) addBlock("risk", "risico of netto opbrengst niet binnen grens");
  if (state?.paused) addBlock("risk", "paperproef staat gepauzeerd");
  if (eventType === "signal-rejected" && reason) addBlock("risk", `signaal afgewezen: ${reason}`);

  if (!supporters.length && !blockers.length) addSupport("journal", "papierregel bevestigd");
  return finish({ eventType, symbol, at, supporters, blockers });
}

function finish({ eventType, symbol, at, supporters, blockers }) {
  const cleanSymbol = symbol ? String(symbol).toUpperCase() : null;
  return {
    version: 1, eventType, symbol: cleanSymbol, at,
    supporters: merge(supporters), blockers: merge(blockers),
    notEvaluated: ["WHALE", "SIGNAL"]
  };
}

export function attachTradeReviews(previousEvents = [], events = [], market = {}, state = {}, now = Date.now()) {
  const start = Array.isArray(previousEvents) ? previousEvents.length : 0;
  if (!Array.isArray(events)) return;
  for (let index = start; index < events.length; index++) {
    const event = events[index];
    if (!event || !isReviewedTradeEvent(event.type) || event.botReview) continue;
    const symbol = String(event.symbol || event.signal?.symbol || "").toUpperCase() || null;
    let previous = null;
    for (let back = index - 1; back >= 0; back--) {
      const prior = events[back];
      if (prior?.botReview && prior.botReview.symbol === symbol) { previous = prior.botReview; break; }
    }
    const candidate = (market?.candidates || []).find((item) => item.symbol === symbol) || null;
    event.botReview = buildBotReview({
      eventType: event.type, symbol, reason: event.reason || null, candidate, market, state, previous,
      at: Number.isFinite(event.at) ? event.at : now
    });
  }
}

export { frameTrend, CLOSE_REASONS };
