import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDisagreements, updateDisagreements } from "../lib/advice-disagreements.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60000, HOUR = 3600000;
const quotesAt = (mid) => new Map([["SOL", { symbol: "SOL", bid: mid - 0.01, ask: mid + 0.01, mid, at: T0, stale: false }]]);
const advice = { disagreements: [
  { symbol: "SOL", side: "buy", advice: "KOOP", paperbot: "Geen koopzone" },
  { symbol: "SOL", side: "sell", advice: "AANHOUDEN", paperbot: "Open positie" }
] };

test("REGIE-versus-paperbot disagreements are recorded once and scored after four hours", () => {
  const first = updateDisagreements(null, { advice, quotes: quotesAt(100), now: T0 });
  assert.equal(first.added, 1, "only the directional KOOP disagreement is recorded");
  assert.equal(first.disagreements.pending.length, 1);
  assert.equal(first.disagreements.pending[0].direction, "up");
  assert.equal(first.disagreements.pending[0].paperAction, "Geen koopzone");

  const repeated = updateDisagreements(first.disagreements, { advice, quotes: quotesAt(100), now: T0 + 5 * MIN });
  assert.equal(repeated.added, 0);
  assert.equal(repeated.changed, false);

  const early = updateDisagreements(first.disagreements, { quotes: quotesAt(104), now: T0 + HOUR });
  assert.equal(early.scored, 0);
  assert.equal(early.disagreements.pending.length, 1);

  const resolved = updateDisagreements(first.disagreements, { quotes: quotesAt(102), now: T0 + 4 * HOUR + MIN });
  assert.equal(resolved.scored, 1);
  assert.equal(resolved.disagreements.pending.length, 0);
  assert.equal(resolved.disagreements.resolved[0].winner, "regie");
  assert.equal(resolved.disagreements.resolved[0].returnPct, 2);
  const summary = summarizeDisagreements(resolved.disagreements, { now: T0 + 4 * HOUR + MIN });
  assert.equal(summary.resolved, 1);
  assert.equal(summary.regieRight, 1);
  assert.equal(summary.paperbotRight, 0);
  assert.equal(summary.regieHitRatePct, 100);
  assert.equal(summary.avgRegieReturnPct, 1.5, "2% price move minus 0.5% round-trip costs");
});

test("a falling price rewards the paperbot and a small move is a draw", () => {
  const first = updateDisagreements(null, { advice, quotes: quotesAt(100), now: T0 });
  const down = updateDisagreements(first.disagreements, { quotes: quotesAt(97), now: T0 + 4 * HOUR + MIN });
  assert.equal(down.disagreements.resolved[0].winner, "paperbot");

  const second = updateDisagreements(null, { advice, quotes: quotesAt(100), now: T0 });
  const flat = updateDisagreements(second.disagreements, { quotes: quotesAt(100.2), now: T0 + 4 * HOUR + MIN });
  assert.equal(flat.disagreements.resolved[0].winner, "draw");
  assert.equal(summarizeDisagreements(flat.disagreements).draws, 1);
  assert.equal(summarizeDisagreements(null).pending, 0);
});
