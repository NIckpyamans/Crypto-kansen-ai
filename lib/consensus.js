// One reasoned desk conclusion built from the ten read-only bots. It shows
// agreement, disagreement and the first condition that must change. It never
// orders or changes the paper register.
import { STANCE_LABELS } from "./stances.js";

export function buildConsensus(agents, { selected = null } = {}) {
  const list = Array.isArray(agents) ? agents : [];
  const byId = new Map(list.map((agent) => [agent.id, agent]));
  const market = selected || byId.get("exit")?.symbol || byId.get("scout")?.symbol || null;
  const marketLabel = market ? `${market}/EUR` : "de gekozen markt";
  const sides = [];
  const add = (id, stance, text) => {
    const agent = byId.get(id);
    if (!agent || !STANCE_LABELS[stance]) return;
    sides.push({ agentId: id, name: agent.name || id.toUpperCase(), color: agent.color || "#93c5fd",
      stance, text: text || agent.headline || "" });
  };

  const chief = byId.get("chief"), scout = byId.get("scout"), rug = byId.get("rug"), whale = byId.get("whale");
  const sniper = byId.get("sniper"), risk = byId.get("risk"), exit = byId.get("exit");
  const shill = byId.get("shill"), signal = byId.get("signal");

  if (chief?.verdict === "RISK_ON") add("chief", "support");
  else if (chief?.verdict === "RISK_OFF") add("chief", "caution");
  if (scout?.verdict === "KANS") add("scout", "support");
  if (rug?.verdict === "SCHOON") add("rug", "support");
  else if (rug?.verdict === "LET_OP") add("rug", "block");
  else if (rug?.verdict === "WAARSCHUWING") add("rug", "caution");
  if (whale?.verdict === "BID_HEAVY") add("whale", "support");
  else if (whale?.verdict === "ASK_HEAVY") add("whale", "caution");
  if (sniper?.status === "READY") add("sniper", "support");
  else if (["WAITING"].includes(sniper?.status)) add("sniper", "wait");
  if (risk?.status === "OK") add("risk", "support");
  else if (risk?.status === "VETO") add("risk", "block");
  if (exit?.status === "ALERT") add("exit", "block");
  else if (exit?.status === "TARGET") add("exit", "support");
  if (shill?.status === "HYPE_ALERT") add("shill", shill.symbol === market ? "block" : "caution");
  if (signal?.verdict === "KETEN_GEBROKEN") add("signal", "block");
  else if (signal?.verdict === "INBOX_NIET_LEESBAAR") add("signal", "caution");

  const conflicts = [];
  const conflict = (fromId, againstId, text) => conflicts.push({ bots: [fromId, againstId], text });
  const scoutChance = scout?.verdict === "KANS";
  if (scoutChance) {
    const target = scout.symbol;
    if (risk?.status === "VETO") conflict("scout", "risk", `SCOUT ziet een kans op ${target}/EUR, maar RISK blokkeert een nieuwe fictieve instap.`);
    if (rug?.verdict === "LET_OP" && rug?.symbol === target) conflict("scout", "rug", `SCOUT ziet een kans op ${target}/EUR, maar RUG waarschuwt voor kwetsbaarheid.`);
    if (shill?.status === "HYPE_ALERT" && shill?.symbol === target) conflict("scout", "shill", `SCOUT ziet een kans op ${target}/EUR, maar SHILL waarschuwt voor hype.`);
    if (whale?.verdict === "ASK_HEAVY" && target === market) conflict("scout", "whale", `SCOUT ziet een kans op ${target}/EUR, maar WHALE ziet laatdruk.`);
  }
  if (sniper?.status === "READY") {
    if (risk?.status === "VETO") conflict("sniper", "risk", "SNIPER ziet een technische setup, maar RISK blokkeert een nieuwe fictieve instap.");
    if (rug?.verdict === "LET_OP") conflict("sniper", "rug", `SNIPER ziet een technische setup, maar RUG waarschuwt: ${rug.headline}`);
    if (shill?.status === "HYPE_ALERT" && shill?.symbol === market) conflict("sniper", "shill", "SNIPER ziet een technische setup, maar SHILL waarschuwt voor hype.");
  }
  if (whale?.verdict === "BID_HEAVY" && shill?.status === "HYPE_ALERT" && shill?.symbol === market) {
    conflict("whale", "shill", "WHALE ziet bieddruk, maar SHILL waarschuwt voor hype.");
  }
  if (chief?.verdict === "RISK_OFF" && scoutChance) conflict("chief", "scout", "CHIEF ziet een risk-off markt, terwijl SCOUT een kans ziet.");

  const counts = {
    support: sides.filter((side) => side.stance === "support").length,
    block: sides.filter((side) => side.stance === "block").length,
    caution: sides.filter((side) => side.stance === "caution").length,
    wait: sides.filter((side) => side.stance === "wait").length
  };

  const riskVeto = risk?.status === "VETO";
  const chainBroken = signal?.verdict === "KETEN_GEBROKEN";
  const exitAlert = exit?.status === "ALERT";
  const selectedHype = shill?.status === "HYPE_ALERT" && shill?.symbol === market;
  const rugBlocks = rug?.verdict === "LET_OP";
  const riskOff = chief?.verdict === "RISK_OFF";
  // Risk-off onderdrukt koopsignalen in de advieslaag; de officiële
  // paperbotregels en hun eigen marktregime-controle blijven ongewijzigd.
  const confirmed = sniper?.status === "READY" && risk?.status === "OK" && !rugBlocks && !selectedHype && !chainBroken && !exitAlert && !riskOff;
  const concerns = sides.filter((side) => side.stance === "block" || side.stance === "caution");
  let verdict, tone, title, summary, nextStep;

  if (chainBroken) {
    verdict = "ALERT"; tone = "negative";
    title = "Logboek gebroken: vertrouw de signaleninbox niet.";
    summary = "SIGNAL vindt een breuk in de hash-keten van het signalenlogboek. Gebruik de inbox pas weer na controle.";
    nextStep = "Controleer het externe signalenlogboek voordat je een signaal gebruikt.";
  } else if (exitAlert) {
    verdict = "ALERT"; tone = "negative";
    title = exit.headline;
    summary = "EXIT meldt een bestaande positie buiten de grens. De paperbot past de vaste uitstapregel toe; deze desk plaatst geen order.";
    nextStep = "Volg de paperbot en het positieoverzicht; EXIT plaatst zelf geen order.";
  } else if (riskVeto) {
    verdict = "BLOCKED"; tone = "warning";
    title = `Geen nieuwe fictieve instap: ${String(risk.headline || "").replace(/^Nieuwe instap geblokkeerd:\s*/i, "")}`;
    summary = "RISK blokkeert nieuwe fictieve instappen. De andere bots mogen kansen zien, maar zonder ruimte van RISK volgt geen instap.";
    nextStep = risk.nextSteps?.[0] || "Herstel de blokkade van RISK; daarna kan de desk weer verder kijken.";
  } else if (riskOff && (sniper?.status === "READY" || scoutChance)) {
    verdict = "CAUTION"; tone = "warning";
    title = `Risk-off: koopsignalen onderdrukt voor ${marketLabel}`;
    summary = `${chief?.headline || "CHIEF ziet risk-off."} Een technische setup of SCOUT-kans krijgt nu geen koopadvies. De paperbot beslist volgens zijn vaste regels.`;
    nextStep = "Wacht op een risk-on of neutraal regime; dit is nog geen instap.";
  } else if (confirmed) {
    verdict = "CONFIRMED"; tone = "positive";
    title = `Technische setup bevestigd op ${marketLabel}`;
    summary = `SNIPER ziet trend, structuur en volume kloppen en RISK geeft ruimte.${scoutChance && scout.symbol === market ? " SCOUT ziet ook momentum." : ""} De paperbot beslist en publiceert alleen een koopzone bij netto risico-rendement vanaf 1:2.`;
    nextStep = "Volg EXIT en de paperbot voor een eventuele koopzone; deze conclusie is geen order.";
  } else if (sniper?.status === "READY") {
    verdict = "CAUTION"; tone = "warning";
    title = `Setup gezien, maar niet schoon: ${marketLabel}`;
    summary = conflicts[0]?.text || "SNIPER ziet een technische setup, maar een andere bot plaatst nog een bezwaar.";
    nextStep = "Wacht tot het bezwaar is opgelost; dit is nog geen instap.";
  } else if (scoutChance) {
    verdict = "RESEARCH"; tone = "warning";
    title = `Kans in onderzoek: ${scout.symbol}/EUR`;
    summary = `SCOUT ziet een kans, maar SNIPER is nog niet klaar. ${sniper?.headline || "SNIPER wacht op bevestiging."}`;
    nextStep = "Wacht op bevestiging van SNIPER en houd RISK, RUG en SHILL in het oog; dit is nog geen instap.";
  } else {
    verdict = "WAIT"; tone = "neutral";
    title = `Geen bevestigde instap voor ${marketLabel}`;
    summary = `De desk ziet nu geen bevestigde kans. ${sniper?.headline || "SNIPER wacht op een setup."}`;
    nextStep = "Wacht op een bevestigde setup van SNIPER en houd RISK in het oog; dit is nog geen instap.";
  }

  return { verdict, tone, title, summary, nextStep, market, counts, sides, conflicts, concerns: concerns.length };
}
