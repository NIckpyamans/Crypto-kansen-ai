// Shared stance vocabulary for the ten read-only bots. Consensus, ORKEST and
// REGIE all read the same consensus sides, so they use one mapping and count.
export const STANCE_LABELS = Object.freeze({
  support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht"
});

export function sideMap(consensus) {
  const map = new Map();
  for (const side of Array.isArray(consensus?.sides) ? consensus.sides : []) {
    if (side?.agentId && STANCE_LABELS[side.stance]) map.set(side.agentId, side.stance);
  }
  return map;
}

export function stanceCounts(agentIds, sides) {
  const counts = { support: 0, block: 0, caution: 0, wait: 0 };
  for (const id of agentIds) counts[sides.get(id) || "wait"] += 1;
  return counts;
}
