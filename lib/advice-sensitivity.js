// Gevoeligheidsanalyse van het REGIE-advies: wat zou er gebeuren als één bot
// een gunstiger oordeel gaf? Puur een illustratie met dezelfde regels en de
// huidige invoer; er wordt niets opgeslagen, geadviseerd of geordend.
import { buildAdvice } from "./bot-advice.js";
import { buildConsensus } from "./consensus.js";

const SCENARIOS = Object.freeze([
  { key: "chief_risk_on", bot: "chief", label: "Als CHIEF risk-on was",
    apply: () => ({ verdict: "RISK_ON", headline: "CHIEF ziet een risk-on markt." }) },
  { key: "risk_ok", bot: "risk", label: "Als RISK geen veto gaf",
    apply: () => ({ status: "OK", verdict: "OK", headline: "RISK geeft ruimte voor een nieuwe instap." }) },
  { key: "rug_schoon", bot: "rug", label: "Als RUG de markt schoon vond",
    apply: () => ({ verdict: "SCHOON", headline: "RUG ziet een schone markt." }) },
  { key: "shill_calm", bot: "shill", label: "Als SHILL geen hype zag",
    apply: () => ({ status: "CALM", verdict: "CALM", headline: "SHILL ziet geen oververhitting." }) },
  { key: "sniper_ready", bot: "sniper", label: "Als SNIPER een bevestigde setup zag",
    apply: () => ({ status: "READY", verdict: "READY", headline: "SNIPER ziet een bevestigde setup." }) },
  { key: "whale_bid", bot: "whale", label: "Als WHALE bieddruk zag",
    apply: () => ({ verdict: "BID_HEAVY", headline: "WHALE ziet bieddruk in het orderboek." }) },
  { key: "signal_ok", bot: "signal", label: "Als SIGNAL geen ketenbreuk zag",
    apply: () => ({ status: "OK", verdict: "OK", headline: "SIGNAL ziet een gezonde keten." }) }
]);

export function buildAdviceSensitivity({ advice = null, agents = [], selected = null, markets = [], selectedMarket = null,
  portfolio = null, scoutResearch = null, collaboration = null, now = Date.now() } = {}) {
  const note = "Illustratie: dezelfde regels, één aangepaste botinvoer. De andere invoer blijft gelijk; dit is geen voorspelling en geen order.";
  if (!advice || !Array.isArray(agents) || !agents.length) return { items: [], note };
  const before = advice.verdict || null;
  const items = [];
  for (const scenario of SCENARIOS) {
    const original = agents.find((agent) => agent?.id === scenario.bot);
    if (!original) continue;
    let after = before, symbol = advice.symbol || null, side = advice.side || null, error = null;
    try {
      const modified = agents.map((agent) => agent?.id === scenario.bot
        ? { ...structuredClone(agent), ...scenario.apply(agent) }
        : agent);
      const consensus = buildConsensus(modified, { selected: selected || advice.symbol || null });
      const result = buildAdvice({ agents: modified, consensus, markets, selectedMarket, selected: selected || advice.symbol || null,
        portfolio, scoutResearch, collaboration, previous: null, now });
      after = result?.advice?.verdict || null;
      symbol = result?.advice?.symbol || symbol;
      side = result?.advice?.side || side;
    } catch (caught) {
      error = String(caught?.message || "scenario_failed").slice(0, 120);
    }
    const changed = Boolean(after && after !== before);
    items.push({ key: scenario.key, bot: scenario.bot, label: scenario.label, change: scenario.key,
      changed, before, after, symbol: symbol || null, side: side || null, ...(error ? { error } : {}) });
  }
  items.sort((left, right) => Number(right.changed) - Number(left.changed));
  return { items, note };
}
