// Tweede, alleen-lezen consensusoordeel naast het gewone oordeel. Bots met een
// bewezen staat van dienst (minstens 20 gevallen en de onderkant van hun 95%-
// band boven kans) wegen zwaarder. Dit verandert geen bot, geen advies en geen
// papertrade; het maakt alleen zichtbaar wat de geschiedenis met de stemmen doet.
export const PROVEN_MIN_SAMPLE = 20;
export const WEIGHTED_HORIZON = "4h";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function botWeightFromTrack(bot) {
  const cell = bot?.horizons?.[WEIGHTED_HORIZON]?.all || null;
  const calibration = cell?.calibration || null;
  const n = Number(cell?.n) || 0;
  const lower = Number(calibration?.lower);
  const proven = n >= PROVEN_MIN_SAMPLE && calibration?.label === "boven-kans" && isNum(lower) && lower > 50;
  const weight = proven ? round(1 + clamp((lower - 50) / 25, 0, 1), 2) : 1;
  return { proven, weight, n, lower: isNum(lower) ? lower : null,
    hitRate: isNum(Number(cell?.hitRate)) ? Number(cell.hitRate) : null };
}

export function buildWeightedConsensus({ consensus = null, trackRecord = null } = {}) {
  const sides = Array.isArray(consensus?.sides) ? consensus.sides : [];
  const trackById = new Map((Array.isArray(trackRecord?.bots) ? trackRecord.bots : []).map((bot) => [bot.agentId, bot]));
  const totals = { support: 0, block: 0, caution: 0, wait: 0 };
  const rows = sides.map((side) => {
    const track = trackById.get(side.agentId);
    const info = track ? botWeightFromTrack(track) : { proven: false, weight: 1, n: 0, lower: null, hitRate: null };
    const stance = ["support", "block", "caution", "wait"].includes(side.stance) ? side.stance : "wait";
    totals[stance] = round(totals[stance] + info.weight, 4);
    return { agentId: side.agentId, name: side.name, color: side.color, stance, text: side.text,
      rule: track?.rule || null, ...info };
  });
  const proven = rows.filter((row) => row.proven);
  const safetyVeto = ["ALERT", "BLOCKED"].includes(consensus?.verdict);
  let verdict, tone, title;
  if (totals.block > 0 && totals.block + totals.caution * 0.5 >= totals.support) {
    verdict = "BEZWAAR"; tone = "warning";
    title = "Gewogen oordeel: bezwaar overheerst";
  } else if (totals.support > totals.block + totals.caution) {
    verdict = "STEUN"; tone = "positive";
    title = "Gewogen oordeel: steun overheerst";
  } else {
    verdict = "VERDEELD"; tone = "neutral";
    title = "Gewogen oordeel: stemmen verdeeld";
  }
  if (safetyVeto) {
    tone = "warning";
    title = "Veiligheidsblokkade leidt; " + title.charAt(0).toLowerCase() + title.slice(1);
  }
  const summary = proven.length
    ? `${proven.length} van ${rows.length} stemmende bots heeft een bewezen staat van dienst op ${WEIGHTED_HORIZON === "4h" ? "4 uur" : WEIGHTED_HORIZON} en weegt zwaarder (1–2×). Onbewezen bots wegen 1×.`
    : `Nog geen stemmende bot heeft minstens ${PROVEN_MIN_SAMPLE} gevallen met de onderkant van de 95%-band boven kans; alle stemmen wegen nu gelijk.`;
  return {
    version: 1, readOnly: true, orderPlaced: false, horizon: WEIGHTED_HORIZON,
    minSample: PROVEN_MIN_SAMPLE, verdict, tone, title, summary,
    safetyVeto, baseVerdict: consensus?.verdict || null, baseTone: consensus?.tone || null,
    provenCount: proven.length, speakerCount: rows.length,
    counts: { support: round(totals.support, 2), block: round(totals.block, 2),
      caution: round(totals.caution, 2), wait: round(totals.wait, 2) },
    rows: rows.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)),
    note: "Alleen observatie. Het gewone consensusoordeel, REGIE en de paperbot blijven leidend."
  };
}
