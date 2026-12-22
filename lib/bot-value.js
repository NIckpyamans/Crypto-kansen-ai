// Botwaarde: meet per AI-bot of zijn stem in echte adviespaspoorten en
// proefhandel-controles later klopte met een afgesloten papertrade. Puur
// rekenwerk: zonder bewezen uitkomst blijft een bot eerlijk "te weinig data".
// De huidige aanwezigheid van een bot is bewijs van deelname, niet van waarde.
import { AGENTS } from "./agents.js";

export const BOT_VALUE_VERSION = 1;
const MIN_CHECKS_FOR_VERDICT = 3;
const MATCH_WINDOW_MS = 24 * 3600000;
const BOT_IDS = ["chief", "scout", "rug", "whale", "sniper", "risk", "exit", "shill", "signal", "journal"];

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, limit = 120) => String(value ?? "").trim().slice(0, limit) || null;
const when = (value) => {
  if (isNum(value)) return value;
  if (typeof value === "string" && value.trim()) { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; }
  return null;
};
const pct = (value) => isNum(value) ? round(value, 2) : null;

const BOT_INDEX = new Map(AGENTS.map((agent) => [agent.id, agent]));
const DEFAULT_BOT = (id) => ({ id, name: id.toUpperCase(), role: "Analist" });

// Ondergrens van de 95%-Wilsonband. Bij weinig controles blijft de score laag;
// zo kan één toevallige treffer een bot niet als winnaar wegzetten.
export function wilsonLowerPct(hits, n, z = 1.96) {
  if (!isNum(hits) || !isNum(n) || n <= 0) return null;
  const p = Math.min(1, Math.max(0, hits / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return round(Math.max(0, (centre - margin) / denom) * 100, 1);
}

// Alleen een duidelijke stem telt mee: steunen, bezwaar of waarschuwing.
// "wacht" is geen richting en wordt daarom niet als prestatie geteld.
function stanceOf(vote) {
  const raw = clean(vote?.stance || vote?.contribution, 24)?.toLowerCase();
  const verdict = clean(vote?.verdict, 40)?.toLowerCase() || "";
  if (["support", "steunt", "steun", "voor"].includes(raw)) return "support";
  if (["block", "bezwaar", "blok", "blocked"].includes(raw)) return "block";
  if (["caution", "let op", "waarschuwing", "warn"].includes(raw)) return "caution";
  if (raw === "wacht" || raw === "wait") return null;
  if (["koop", "kans", "confirmed", "instappen"].includes(verdict)) return "support";
  if (["geblokkeerd", "blokkeer", "risico", "alert"].includes(verdict)) return "block";
  if (["hype_alert", "waarschuwing"].includes(verdict)) return "caution";
  return null;
}

function isHitFor(stance, netPct, netEur) {
  const result = isNum(netPct) ? netPct : netEur;
  if (!isNum(result)) return null;
  if (stance === "support") return result > 0;
  if (stance === "block" || stance === "caution") return result <= 0;
  return null;
}

function emptyMetrics() {
  return { adviceCount: 0, checks: 0, closedTrades: 0, hitRatePct: null, avgNetPct: null, evidenceCount: 0 };
}

function closedTradesFrom(ledger, forensics) {
  const rows = [];
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  for (const event of events) {
    if (!event || event.type !== "closed") continue;
    const at = when(event.at);
    if (at === null) continue;
    rows.push({
      symbol: clean(event.symbol, 15)?.toUpperCase() || null,
      openedAt: when(event.openedAt), closedAt: at,
      netEur: isNum(Number(event.net)) ? Number(event.net) : null,
      netPct: isNum(Number(event.returnPct)) ? Number(event.returnPct)
        : (positive(event.entry) !== null && isNum(Number(event.price)) ? (Number(event.price) / Number(event.entry) - 1) * 100 : null),
      allocation: positive(event.allocation)
    });
  }
  const rawItems = Array.isArray(forensics?.items) ? forensics.items
    : Array.isArray(forensics?.trades) ? forensics.trades : [];
  for (const row of rawItems) {
    if (!row || !clean(row.symbol, 15)) continue;
    const closedAt = when(row.closedAt ?? row.at ?? row.exitAt);
    if (closedAt === null) continue;
    rows.push({
      symbol: String(row.symbol).toUpperCase(),
      openedAt: when(row.openedAt ?? row.entryAt), closedAt,
      netEur: isNum(Number(row.netEur ?? row.net)) ? Number(row.netEur ?? row.net) : null,
      netPct: isNum(Number(row.netPct ?? row.returnPct)) ? Number(row.netPct ?? row.returnPct)
        : (positive(row.entry) !== null && isNum(Number(row.exit ?? row.price)) ? (Number(row.exit ?? row.price) / Number(row.entry) - 1) * 100 : null),
      allocation: positive(row.allocation)
    });
  }
  // Dubbele forensiek- en ledgerevents voor dezelfde trade tellen één keer.
  const seen = new Set();
  return rows.filter((row) => {
    const key = `${row.symbol}|${row.closedAt}|${row.openedAt ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return row.netEur !== null || row.netPct !== null;
  });
}

function netPctOf(trade) {
  if (isNum(trade.netPct)) return trade.netPct;
  if (isNum(trade.netEur) && isNum(trade.allocation) && trade.allocation > 0) return (trade.netEur / trade.allocation) * 100;
  return null;
}

function votesFrom(list) {
  const raw = Array.isArray(list) ? list : [];
  const votes = [];
  for (const vote of raw) {
    const id = clean(vote?.id || vote?.botId || vote?.agentId || vote?.name, 24)?.toLowerCase();
    if (!id || !BOT_IDS.includes(id)) continue;
    votes.push({ id, stance: stanceOf(vote) });
  }
  return votes;
}

// Koppelt elk buy-paspoort aan de eerstvolgende afgesloten papertrade in
// dezelfde munt. Alleen passpoorten van maximaal 24 uur voor de opening tellen;
// anders zou een oude stem op een latere, losse trade worden geplakt.
function collectEvidence({ ledger, advicePassports, paperValidation, forensics }) {
  const trades = closedTradesFrom(ledger, forensics);
  const buckets = new Map(BOT_IDS.map((id) => [id, []]));
  const seenSnapshots = new Set();
  const items = Array.isArray(advicePassports?.items) ? advicePassports.items : [];
  for (const item of items) {
    if (!item || String(item.side || "").toLowerCase() !== "buy") continue;
    const symbol = clean(item.symbol, 15)?.toUpperCase();
    const at = when(item.at);
    if (!symbol || at === null) continue;
    const votes = votesFrom(item.botVotes);
    const snapshotKey = `${item.key || symbol}|${at}`;
    if (seenSnapshots.has(snapshotKey)) continue;
    seenSnapshots.add(snapshotKey);
    for (const vote of votes) {
      buckets.get(vote.id).push({ vote, snapshot: { symbol, at } });
    }
  }
  // Proefhandel-controles kunnen zelf een stem per bot en een resultaat
  // bevatten. Die zijn directe attributie en hebben geen paspoortjoin nodig.
  const validations = Array.isArray(paperValidation?.items) ? paperValidation.items : [];
  for (const item of validations) {
    if (!item || typeof item !== "object") continue;
    const resultPct = isNum(Number(item.netPct ?? item.returnPct)) ? Number(item.netPct ?? item.returnPct) : null;
    const resultEur = isNum(Number(item.netEur ?? item.net)) ? Number(item.netEur ?? item.net) : null;
    if (resultPct === null && resultEur === null) continue;
    if (!["closed", "gesloten", "geëvalueerd", "evaluated"].includes(String(item.status || "").toLowerCase())) continue;
    const votes = votesFrom(item.botVotes || item.agentVotes || item.agents);
    if (!votes.length) continue;
    const key = `validation|${item.id || item.symbol || ""}|${item.closedAt || item.at || ""}`;
    if (seenSnapshots.has(key)) continue;
    seenSnapshots.add(key);
    for (const vote of votes) buckets.get(vote.id).push({ vote, result: { netPct: resultPct, netEur: resultEur,
      symbol: clean(item.symbol, 15)?.toUpperCase() || null, id: clean(item.id, 80) || null,
      closedAt: when(item.closedAt ?? item.at) } });
  }
  return { buckets, trades };
}

function matchTrade(evidence, trades) {
  if (evidence.result) return evidence.result;
  const { symbol, at } = evidence.snapshot || {};
  if (!symbol) return null;
  let best = null;
  for (const trade of trades) {
    if (trade.symbol !== symbol) continue;
    if (trade.openedAt !== null && (trade.openedAt < at || trade.openedAt - at > MATCH_WINDOW_MS)) continue;
    if (trade.openedAt === null && trade.closedAt < at) continue;
    if (!best || (trade.openedAt ?? trade.closedAt) < (best.openedAt ?? best.closedAt)) best = trade;
  }
  return best;
}

export function buildBotValue({ ledger = null, agents = null, advicePassports = null, paperValidation = null,
  coinTime = null, forensics = null, now = Date.now() } = {}) {
  const { buckets, trades } = collectEvidence({ ledger, advicePassports, paperValidation, forensics });
  const currentById = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent?.id, agent]));
  const items = BOT_IDS.map((id) => {
    const def = BOT_INDEX.get(id) || DEFAULT_BOT(id);
    const current = currentById.get(id);
    const list = buckets.get(id) || [];
    const metrics = emptyMetrics();
    metrics.adviceCount = list.length;
    metrics.evidenceCount = list.filter((row) => row.vote.stance !== null).length;
    const tradeKeys = new Set();
    let hits = 0, checks = 0, sumPct = 0, pctCount = 0;
    for (const evidence of list) {
      if (!evidence.vote.stance) continue;
      const outcome = matchTrade(evidence, trades);
      if (!outcome) continue;
      const tradeKey = outcome.symbol || outcome.id
        ? `${outcome.symbol || ""}|${outcome.closedAt ?? outcome.openedAt ?? outcome.id ?? ""}`
        : null;
      // Meerdere paspoortmomentopnamen voor dezelfde trade zijn één controle.
      if (tradeKey && tradeKeys.has(tradeKey)) continue;
      const netPct = isNum(Number(outcome.netPct)) ? Number(outcome.netPct) : netPctOf(outcome);
      const hit = isHitFor(evidence.vote.stance, netPct, outcome.netEur);
      if (hit === null) continue;
      if (tradeKey) tradeKeys.add(tradeKey);
      checks += 1;
      if (hit) hits += 1;
      if (isNum(netPct)) { sumPct += netPct; pctCount += 1; }
    }
    metrics.checks = checks;
    metrics.closedTrades = tradeKeys.size;
    metrics.hitRatePct = checks > 0 ? round((hits / checks) * 100, 1) : null;
    metrics.avgNetPct = pctCount > 0 ? round(sumPct / pctCount, 2) : null;
    let verdict, tone, valueScore = null, detail, note;
    if (checks === 0) {
      verdict = "te weinig data"; tone = "neutral";
      detail = "Geen richtingstem gekoppeld aan een afgesloten papertrade.";
      note = "Alleen huidige aanwezigheid of losse adviezen; dat is geen prestatiemeting.";
    } else {
      valueScore = checks >= MIN_CHECKS_FOR_VERDICT ? wilsonLowerPct(hits, checks) : null;
      if (checks < MIN_CHECKS_FOR_VERDICT) {
        verdict = "te weinig data"; tone = "neutral";
        detail = `${hits} van ${checks} gecontroleerde stemmen klopte; minimaal ${MIN_CHECKS_FOR_VERDICT} nodig voor een oordeel.`;
        note = "De ruwe treffers zijn zichtbaar, maar de Wilson-ondergrens is nog niet betekenisvol.";
      } else if (valueScore >= 55) {
        verdict = "voegt waarde toe"; tone = "positive";
        detail = `${hits} van ${checks} richtingstemmen klopte (${metrics.hitRatePct}%); Wilson-ondergrens ${valueScore}%.`;
        note = "Gemeten op gekoppelde afgesloten papertrades; geen bewijs voor live rendement.";
      } else if (valueScore < 40) {
        verdict = "trekt waarde omlaag"; tone = "negative";
        detail = `${hits} van ${checks} richtingstemmen klopte (${metrics.hitRatePct}%); Wilson-ondergrens ${valueScore}%.`;
        note = "De stem was vaker ongelijk dan gelijk op gecontroleerde trades.";
      } else {
        verdict = "neutraal"; tone = "neutral";
        detail = `${hits} van ${checks} richtingstemmen klopte (${metrics.hitRatePct}%); Wilson-ondergrens ${valueScore}%.`;
        note = "De stem voegt op basis van deze steekproef geen aantoonbare waarde toe.";
      }
    }
    void now;
    return {
      id, label: def.name || id.toUpperCase(), role: def.role || "Analist", verdict, tone, valueScore,
      metrics, detail, note,
      current: current ? { status: clean(current.status, 40), verdict: clean(current.verdict, 40), present: true } : { present: false }
    };
  });
  const counts = { valuable: 0, neutral: 0, negative: 0, insufficient: 0 };
  for (const item of items) {
    if (item.verdict === "voegt waarde toe") counts.valuable += 1;
    else if (item.verdict === "trekt waarde omlaag") counts.negative += 1;
    else if (item.verdict === "neutraal") counts.neutral += 1;
    else counts.insufficient += 1;
  }
  const ranked = items.filter((item) => item.valueScore !== null)
    .sort((a, b) => b.valueScore - a.valueScore || b.metrics.checks - a.metrics.checks || a.label.localeCompare(b.label))
    .map((item) => item.id);
  const measured = items.filter((item) => item.metrics.checks > 0).length;
  const summary = measured
    ? `${counts.valuable} bot(s) voegen meetbaar waarde toe, ${counts.negative} trekken waarde omlaag en ${counts.insufficient} hebben nog te weinig gecontroleerde trades.`
    : "Nog geen botwaarde meetbaar: er zijn geen richtingstemmen gekoppeld aan afgesloten papertrades.";
  return {
    version: BOT_VALUE_VERSION, updatedAt: now, items, ranked, counts, summary,
    note: "Waarde = of een steun-, bezwaar- of waarschuwingsstem in het adviespaspoort of de proefhandel-controle achteraf klopte op een afgesloten papertrade. Alleen-lezen; beïnvloedt geen botregel of order. Huidige aanwezigheid telt niet als prestatie."
  };
}
