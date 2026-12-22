import test from "node:test";
import assert from "node:assert/strict";
import { buildWeightedConsensus, botWeightFromTrack, PROVEN_MIN_SAMPLE, WEIGHTED_HORIZON } from "../lib/weighted-consensus.js";

const track = (id, { n = 30, lower = 70, label = "boven-kans", hitRate = 60 } = {}) => ({
  agentId: id, rule: "Vaste regel",
  horizons: { [WEIGHTED_HORIZON]: { all: { n, hitRate, calibration: { label, lower } } } }
});
const side = (agentId, name, stance) => ({ agentId, name, stance, color: "#fff", text: "uitleg" });
const consensus = (verdict, sides) => ({ verdict, tone: "positive", title: "basis", sides });

test("a bot weighs 1x unless it has at least 20 cases and a 95% lower bound above chance", () => {
  assert.equal(PROVEN_MIN_SAMPLE, 20);
  const proven = botWeightFromTrack(track("a", { lower: 62.5 }));
  assert.equal(proven.proven, true);
  assert.equal(proven.weight, 1.5);
  assert.equal(botWeightFromTrack(track("b", { lower: 80 })).weight, 2);
  assert.equal(botWeightFromTrack(track("c", { n: 19, lower: 80 })).proven, false);
  assert.equal(botWeightFromTrack(track("d", { lower: 50 })).proven, false);
  assert.equal(botWeightFromTrack(track("e", { label: "onzeker", lower: 80 })).proven, false);
  assert.equal(botWeightFromTrack(null).weight, 1);
});

test("proven support can outweigh more numerous unproven objections", () => {
  const weighted = buildWeightedConsensus({
    consensus: consensus("STEUN", [side("a", "SCOUT", "support"), side("b", "RISK", "block"), side("d", "SIGNAL", "wait")]),
    trackRecord: { bots: [track("a", { lower: 75 })] }
  });
  assert.equal(weighted.readOnly, true);
  assert.equal(weighted.orderPlaced, false);
  assert.equal(weighted.provenCount, 1);
  assert.equal(weighted.speakerCount, 3);
  assert.equal(weighted.counts.support, 2);
  assert.equal(weighted.counts.block, 1);
  assert.equal(weighted.counts.caution, 0);
  assert.equal(weighted.verdict, "STEUN");
  assert.equal(weighted.rows[0].agentId, "a", "the heaviest voice is listed first");
  assert.match(weighted.summary, /1 van 3/);
});

test("objections lead when they match support, and a safety verdict only changes the tone", () => {
  const objection = buildWeightedConsensus({
    consensus: consensus("STEUN", [side("a", "SCOUT", "support"), side("b", "RISK", "block"), side("c", "EXIT", "caution")]),
    trackRecord: null
  });
  assert.equal(objection.verdict, "BEZWAAR");
  assert.equal(objection.tone, "warning");
  assert.match(objection.summary, /alle stemmen wegen nu gelijk/);

  const veto = buildWeightedConsensus({
    consensus: consensus("ALERT", [side("a", "SCOUT", "support"), side("b", "EXIT", "block")]),
    trackRecord: { bots: [track("a", { lower: 80 })] }
  });
  assert.equal(veto.verdict, "STEUN", "the weighted tally stays visible; safety only sets the tone");
  assert.equal(veto.safetyVeto, true);
  assert.equal(veto.tone, "warning");
  assert.match(veto.title, /^Veiligheidsblokkade leidt;/);

  const split = buildWeightedConsensus({
    consensus: consensus("WACHT", [side("a", "SCOUT", "support"), side("b", "RISK", "caution"), side("c", "SIGNAL", "wait")]),
    trackRecord: null
  });
  assert.equal(split.verdict, "VERDEELD");
  assert.equal(split.tone, "neutral");
});
