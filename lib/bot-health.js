// Gezondheid van elke bot: is de invoer vers, zijn de kaarsen compleet en
// zegt de bot niet al uren hetzelfde of is hij stil? Pure observatie, zonder
// netwerk of opslag. Dit verandert geen oordeel en plaatst geen order.
export const BOT_HEALTH_LIMITS = Object.freeze({
  dataStaleMs: 15 * 60 * 1000,
  silentAfterMs: 30 * 60 * 1000,
  sameVerdictMs: 4 * 3600 * 1000,
  silentJournalMs: 24 * 3600 * 1000
});

const MIN = 60000;
const HOUR = 3600000;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const parseAt = (value) => {
  if (isNum(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

function ageText(ms) {
  if (!isNum(ms) || ms < 0) return "onbekend";
  if (ms >= 2 * HOUR) return `${(ms / HOUR).toFixed(1).replace(".", ",")} uur`;
  if (ms >= HOUR) return "1 uur";
  return `${Math.max(1, Math.round(ms / MIN))} min`;
}

function marketIssues(health, now) {
  const market = health?.market && typeof health.market === "object" ? health.market : health && typeof health === "object" ? health : {};
  const tickerAt = parseAt(market.tickerAt);
  const fetchedAt = parseAt(market.fetchedAt);
  const at = tickerAt ?? fetchedAt;
  const dataAgeMs = at === null ? null : Math.max(0, now - at);
  const failed = Number(market.failedCandles);
  const missingCandles = Number.isFinite(failed) && failed > 0 ? Math.floor(failed) : 0;
  const issues = [];
  if (dataAgeMs !== null && dataAgeMs > BOT_HEALTH_LIMITS.dataStaleMs) {
    issues.push({ code: "data_stale", text: `Marktdata is ${ageText(dataAgeMs)} oud.` });
  }
  if (missingCandles > 0 || market.candlesOk === false) {
    issues.push({
      code: "candles_missing",
      text: missingCandles > 0 ? `Ontbrekende kaarsen: ${missingCandles} reeks(en) niet gelezen.` : "Koerskaarsen zijn onvolledig of ontbreken."
    });
  }
  return { dataAgeMs, missingCandles, issues };
}

function lastDecisionFor(agent, journal) {
  let latest = null;
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  for (const entry of entries) {
    if (!entry || entry.agentId !== agent.id) continue;
    const at = parseAt(entry.at);
    if (at !== null && (latest === null || at > latest)) latest = at;
  }
  const lastAt = parseAt(journal?.last?.[agent.id]?.at);
  if (lastAt !== null && (latest === null || lastAt > latest)) latest = lastAt;
  const hasJournal = latest !== null;
  const agentAt = parseAt(agent.at);
  const lastDecisionAt = hasJournal ? latest : agentAt;
  return { lastDecisionAt, hasJournal, agentAt };
}

export function buildBotHealth({ agents = [], journal = null, health = null, now = Date.now() } = {}) {
  const stamp = isNum(now) ? now : Date.now();
  const market = marketIssues(health, stamp);
  const bots = (Array.isArray(agents) ? agents : []).filter((agent) => agent && typeof agent === "object" && agent.id).map((agent) => {
    const { lastDecisionAt, hasJournal, agentAt } = lastDecisionFor(agent, journal);
    const sameForMs = lastDecisionAt === null ? null : Math.max(0, stamp - lastDecisionAt);
    const issues = market.issues.map((issue) => ({ ...issue }));
    let silent = false;
    if (hasJournal) {
      if (sameForMs !== null && sameForMs > BOT_HEALTH_LIMITS.silentJournalMs) {
        silent = true;
        issues.push({ code: "silent", text: `Laatste journaalregel is ${ageText(sameForMs)} oud.` });
      }
    } else if (agentAt !== null && stamp - agentAt > BOT_HEALTH_LIMITS.silentAfterMs) {
      silent = true;
      issues.push({ code: "silent", text: `Geen journaalregel en laatste oordeel is ${ageText(Math.max(0, stamp - agentAt))} oud.` });
    }
    if (sameForMs !== null && sameForMs >= BOT_HEALTH_LIMITS.sameVerdictMs) {
      issues.push({ code: "same_verdict_long", text: `Deze bot zegt al ${Math.floor(sameForMs / HOUR)} uur hetzelfde.` });
    }
    const dataStale = issues.some((issue) => issue.code === "data_stale");
    let status = "ok";
    if (silent) status = "silent";
    else if (dataStale) status = "stale";
    else if (issues.length > 0) status = "warning";
    const label = status === "silent" ? "stil" : status === "stale" ? "data verouderd" : status === "warning" ? "let op" : "gezond";
    return {
      id: agent.id, name: String(agent.name || agent.id), status, label,
      lastDecisionAt, sameForMs, dataAgeMs: market.dataAgeMs, missingCandles: market.missingCandles, issues
    };
  });
  const warningCount = bots.filter((bot) => bot.status !== "ok").length;
  return { ok: warningCount === 0, warningCount, bots };
}
