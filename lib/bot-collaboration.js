// Samenwerkingsonderzoek en ORKEST: de coördinerende, alleen-lezen bot die de
// informatie van de tien analisten verzamelt, groepeert en omzet in grafiekdata.
// Geen orders, geen wijziging aan het papierregister en geen betaalde AI-dienst.
import { AGENTS } from "./agents.js";

export const COORDINATOR = Object.freeze({
  id: "orkest", name: "ORKEST", role: "Samenwerkingsbot", color: "#e2b714",
  character: "Overzichtelijk en verbindend. Haalt de stempels van de tien bots op, groepeert ze per team en maakt de samenwerking zichtbaar in grafieken."
});

// De indeling komt uit een rol- en afhankelijkheidsanalyse: bots die in dezelfde
// beslissing elkaars invoer nodig hebben, staan in één team. Bots die een
// onafhankelijk oordeel of alleen een administratie leveren, blijven los.
export const TEAMS = Object.freeze([
  { id: "markt", name: "Marktfilter", botIds: ["chief", "rug", "shill"],
    why: "CHIEF bepaalt het marktregime. RUG en SHILL toetsen daarna of een markt dun, wijd of te heet is." },
  { id: "kans", name: "Kans en instap", botIds: ["scout", "whale", "sniper"],
    why: "SCOUT vindt een kandidaat, WHALE leest het orderboek en SNIPER bevestigt de technische instap." },
  { id: "risico", name: "Risico en uitstap", botIds: ["risk", "exit"],
    why: "RISK bewaakt de instapgrens en verliezen. EXIT bewaakt stop, doel en looptijd van de open positie." }
]);

export const SOLO_BOTS = Object.freeze([
  { id: "signal", why: "SIGNAL toetst externe signalen en de hash-keten. Dat oordeel moet los blijven, anders telt een extern signaal dubbel als bevestiging." },
  { id: "journal", why: "JOURNAL legt vast en geeft geen richting. Meewegen in een team zou administratie als bevestiging tellen." }
]);

const STANCE_LABELS = Object.freeze({ support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht" });
const STANCE_POLARITY = Object.freeze({ support: 1, block: -1, caution: -1, wait: 0 });
const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const round = (value, digits = 1) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const DAY_MS = 24 * 3600000;

const DEF_BY_ID = new Map(AGENTS.map((agent) => [agent.id, agent]));
const AGENT_ORDER = AGENTS.map((agent) => agent.id);
const TEAM_BY_BOT = new Map();
for (const team of TEAMS) for (const id of team.botIds) TEAM_BY_BOT.set(id, team.id);

function sideMap(consensus) {
  const map = new Map();
  for (const side of Array.isArray(consensus?.sides) ? consensus.sides : []) {
    if (side?.agentId && STANCE_LABELS[side.stance]) map.set(side.agentId, side.stance);
  }
  return map;
}

function countsFor(ids, stances) {
  const counts = { support: 0, block: 0, caution: 0, wait: 0 };
  for (const id of ids) counts[stances.get(id) || "wait"] += 1;
  return counts;
}

function teamScore(counts, members) {
  const active = counts.support + counts.block + counts.caution;
  if (!active) return 50;
  const raw = (counts.support - counts.block - 0.5 * counts.caution) / Math.max(active, members);
  return Math.round(clamp(50 + raw * 50));
}

function teamTone(counts) {
  if (counts.block > 0) return "warning";
  if (counts.support > 0 && counts.caution === 0) return "positive";
  return "neutral";
}

function pairCell(a, b, stances) {
  const first = STANCE_POLARITY[stances.get(a) || "wait"] || 0;
  const second = STANCE_POLARITY[stances.get(b) || "wait"] || 0;
  if (!first || !second) return null;
  return first === second ? 1 : 0;
}

function groupSummary(counts, members, name) {
  if (!counts.support && !counts.block && !counts.caution) {
    return `${name}: nog geen actieve stempels; ORKEST wacht op meningen van de teamleden.`;
  }
  return `${name}: ${counts.support} van ${members} steunen, ${counts.block} bezwaar, ${counts.caution} aandachtspunt en ${counts.wait} wachten.`;
}

function trackLine(trackRecord, id) {
  const bot = (trackRecord?.bots || []).find((row) => row.agentId === id || row.id === id);
  const cell = bot?.horizons?.["1h"]?.all;
  if (!cell?.n) return null;
  return { n: cell.n, hitRate: round(cell.hitRate, 1), calibration: cell.calibration?.label || null };
}

function reviewLine(review, id) {
  const bot = (review?.bots || []).find((row) => row.id === id);
  if (!bot) return null;
  const supported = bot.supported || { n: 0, right: 0, wrong: 0, neutral: 0 };
  const blocked = bot.blocked || { n: 0, right: 0, wrong: 0, neutral: 0 };
  return { supported, blocked };
}

function activityFor(entries, now) {
  const rows = new Map(AGENT_ORDER.map((id) => [id, { total: 0, recent24h: 0, lastAt: null }]));
  for (const entry of entries) {
    const row = rows.get(entry?.agentId);
    if (!row) continue;
    row.total += 1;
    const at = Number(entry.at);
    if (Number.isFinite(at)) {
      row.lastAt = row.lastAt === null ? at : Math.max(row.lastAt, at);
      if (now - at <= DAY_MS) row.recent24h += 1;
    }
  }
  return rows;
}

function botRows(stances, activity, trackRecord, review) {
  return AGENTS.map((agent) => {
    const counts = activity.get(agent.id) || { total: 0, recent24h: 0, lastAt: null };
    const stance = stances.get(agent.id) || "wait";
    const teamId = TEAM_BY_BOT.get(agent.id) || "solo";
    return {
      id: agent.id, name: agent.name, color: agent.color, role: agent.role,
      mode: teamId === "solo" ? "solo" : "team", groupId: teamId,
      stance, stanceLabel: STANCE_LABELS[stance],
      activity: { total: counts.total, recent24h: counts.recent24h, lastAt: counts.lastAt },
      track: trackLine(trackRecord, agent.id), review: reviewLine(review, agent.id)
    };
  });
}

// Bouwt het samenwerkingsonderzoek en de ORKEST-grafiekdata uit de live bots.
export function buildCollaboration({ agents, consensus, journal, trackRecord = null, review = null, now = Date.now() } = {}) {
  const agentList = Array.isArray(agents) ? agents : [];
  const stances = sideMap(consensus);
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  const activity = activityFor(entries, now);
  const rows = botRows(stances, activity, trackRecord, review);
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const teams = TEAMS.map((team) => {
    const counts = countsFor(team.botIds, stances);
    const members = team.botIds.map((id) => {
      const def = DEF_BY_ID.get(id) || {};
      const agent = agentList.find((item) => item.id === id);
      return {
        id, name: def.name || id.toUpperCase(), color: def.color || "#93c5fd", role: def.role || "",
        stance: stances.get(id) || "wait", status: agent?.status || null, verdict: agent?.verdict || null,
        headline: agent?.headline || ""
      };
    });
    const internalPairs = [];
    for (let i = 0; i < team.botIds.length; i++) for (let j = i + 1; j < team.botIds.length; j++) {
      const value = pairCell(team.botIds[i], team.botIds[j], stances);
      if (value !== null) internalPairs.push(value);
    }
    const cohesion = internalPairs.length
      ? Math.round((internalPairs.reduce((sum, value) => sum + value, 0) / internalPairs.length) * 100) : null;
    return {
      id: team.id, name: team.name, why: team.why, botIds: [...team.botIds], members,
      counts, score: teamScore(counts, team.botIds.length), cohesion,
      tone: teamTone(counts), summary: groupSummary(counts, team.botIds.length, team.name)
    };
  });

  const solo = SOLO_BOTS.map((def) => {
    const bot = DEF_BY_ID.get(def.id) || {};
    const agent = agentList.find((item) => item.id === def.id);
    const counts = countsFor([def.id], stances);
    return {
      id: def.id, name: bot.name || def.id.toUpperCase(), color: bot.color || "#93c5fd", role: bot.role || "",
      why: def.why, botIds: [def.id], counts, score: teamScore(counts, 1), cohesion: null,
      tone: teamTone(counts), summary: groupSummary(counts, 1, bot.name || def.id.toUpperCase()),
      member: { id: def.id, name: bot.name || def.id.toUpperCase(), color: bot.color || "#93c5fd",
        stance: stances.get(def.id) || "wait", status: agent?.status || null, verdict: agent?.verdict || null,
        headline: agent?.headline || "" }
    };
  });

  const assignments = rows.map((row) => {
    const team = TEAMS.find((item) => item.id === row.groupId);
    const soloDef = SOLO_BOTS.find((item) => item.id === row.id);
    const def = DEF_BY_ID.get(row.id) || {};
    return { ...row, role: def.role || row.role,
      reason: team ? team.why : soloDef?.why || "",
      decision: team ? `Samen in team ${team.name}` : "Los blijven" };
  });

  const totals = countsFor(AGENT_ORDER, stances);
  const matrix = [];
  for (let i = 0; i < AGENT_ORDER.length; i++) {
    for (let j = i + 1; j < AGENT_ORDER.length; j++) {
      matrix.push({ a: AGENT_ORDER[i], b: AGENT_ORDER[j], agreement: pairCell(AGENT_ORDER[i], AGENT_ORDER[j], stances) });
    }
  }
  const compared = matrix.filter((cell) => cell.agreement !== null);
  const agreementPct = compared.length
    ? Math.round((compared.reduce((sum, cell) => sum + cell.agreement, 0) / compared.length) * 100) : null;

  const consensusVerdict = consensus?.verdict || null;
  const verdict = consensusVerdict === "CONFIRMED" ? "SAMEN_KLAAR"
    : totals.block > 0 ? "SAMEN_LET_OP"
      : totals.support > 0 ? "SAMEN_OP_WEG" : "SAMEN_WACHT";
  const tone = verdict === "SAMEN_KLAAR" ? "positive" : verdict === "SAMEN_LET_OP" ? "warning" : "neutral";
  const headline = verdict === "SAMEN_KLAAR"
    ? `ORKEST: de teams wijzen dezelfde kant op op ${consensus?.market ? `${consensus.market}/EUR` : "de gekozen markt"}.`
    : verdict === "SAMEN_LET_OP"
      ? `ORKEST: ${totals.block} bezwaar en ${totals.caution} aandachtspunt remmen de teams.`
      : verdict === "SAMEN_OP_WEG"
        ? `ORKEST: ${totals.support} steun, nog geen bevestigd samenspel.`
        : "ORKEST: nog geen actieve stempels om te bundelen.";
  const summary = "ORKEST haalt de stempels van de tien bots op, groepeert ze volgens het samenwerkingsonderzoek en zet de stemming om in grafieken. Alleen observatie: geen order en geen wijziging aan het papierregister.";
  const findings = [
    { key: "teams", label: "Samenwerkingsgroepen", value: `${TEAMS.length} teams · ${TEAMS.reduce((sum, team) => sum + team.botIds.length, 0)} bots`, tone: "neutral" },
    { key: "solo", label: "Losse bots", value: SOLO_BOTS.map((bot) => DEF_BY_ID.get(bot.id)?.name || bot.id).join(", "), tone: "neutral" },
    { key: "support", label: "Steun", value: `${totals.support}`, tone: totals.support ? "positive" : "neutral" },
    { key: "block", label: "Bezwaar", value: `${totals.block}`, tone: totals.block ? "negative" : "positive" },
    { key: "caution", label: "Let op", value: `${totals.caution}`, tone: totals.caution ? "warning" : "positive" },
    { key: "wait", label: "Wachten", value: `${totals.wait}`, tone: "neutral" },
    { key: "agreement", label: "Eens onder actieve stemmen", value: agreementPct === null ? "geen actieve stemmen" : `${agreementPct}%`, tone: "neutral" }
  ];

  const research = {
    version: 1, generatedAt: new Date(now).toISOString(),
    question: "Welke van de tien bots moeten samenwerken en welke moeten los blijven?",
    method: "Rol- en afhankelijkheidsanalyse van de tien bots, aangevuld met hun activiteit in het journaal, de richting uit de staat van dienst en de papertrade-review. De indeling zelf is vast en deterministisch; de gemeten cijfers werken mee bij iedere scan.",
    counts: { teams: TEAMS.length, solo: SOLO_BOTS.length,
      botsInTeams: TEAMS.reduce((sum, team) => sum + team.botIds.length, 0), botsSolo: SOLO_BOTS.length },
    teams: TEAMS.map((team) => ({ id: team.id, name: team.name, botIds: [...team.botIds], why: team.why })),
    solo: SOLO_BOTS.map((bot) => ({ id: bot.id, why: bot.why })),
    assignments,
    conclusion: {
      together: TEAMS.map((team) => ({ id: team.id, name: team.name,
        names: team.botIds.map((id) => DEF_BY_ID.get(id)?.name || id.toUpperCase()), why: team.why })),
      alone: SOLO_BOTS.map((bot) => ({ id: bot.id, name: DEF_BY_ID.get(bot.id)?.name || bot.id.toUpperCase(), why: bot.why }))
    }
  };

  const charts = {
    activity: rows.map((row) => ({ id: row.id, name: row.name, color: row.color,
      total: row.activity.total, recent24h: row.activity.recent24h, lastAt: row.activity.lastAt })),
    stance: totals,
    groups: [...teams.map((team) => ({ id: team.id, name: team.name, kind: "team", score: team.score, counts: team.counts })),
      ...solo.map((bot) => ({ id: bot.id, name: bot.name, kind: "solo", score: bot.score, counts: bot.counts }))],
    matrix: { bots: rows.map((row) => ({ id: row.id, name: row.name, color: row.color })), cells: matrix },
    stanceLabels: STANCE_LABELS
  };

  return {
    coordinator: { ...COORDINATOR, status: "COÖRDINEERT", verdict, tone, headline, summary, findings,
      at: new Date(now).toISOString() },
    research, teams, solo, assignments, totals, charts, verdict, tone
  };
}
