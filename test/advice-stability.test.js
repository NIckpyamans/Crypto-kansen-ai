import test from "node:test";
import assert from "node:assert/strict";
import {
  ADVICE_STABILITY_MAX_CHANGES, ADVICE_STABILITY_MAX_SYMBOLS,
  normalizeAdviceStability, summarizeAdviceStability, updateAdviceStability
} from "../lib/advice-stability.js";

const T0 = 1_800_000_000_000;
const adviceOf = (rows) => ({ buyAdvices: rows.filter((r) => r.side !== "sell"), sellAdvices: rows.filter((r) => r.side === "sell") });
const row = (symbol, advice, side = "buy", score = 60) => ({ symbol, advice, side, score, at: T0 });

test("eerste waarneming is een nulmeting zonder wijzigingen", () => {
  const result = updateAdviceStability(null, { advice: adviceOf([row("BTC", "KOOP")]), now: T0 });
  assert.equal(result.added, 0);
  assert.equal(result.changed, true);
  assert.equal(result.stability.changes.length, 0);
  assert.equal(result.stability.symbols.BTC.verdict, "KOOP");
  const summary = summarizeAdviceStability(result.stability, { now: T0 });
  assert.equal(summary.verdict, "stabiel");
  assert.equal(summary.counts.symbols, 1);
  assert.equal(summary.items[0].stabilityPct, 100);
});

test("een echte advieswisseling wordt een wijziging", () => {
  const first = updateAdviceStability(null, { advice: adviceOf([row("ETH", "WACHT")]), now: T0 });
  const second = updateAdviceStability(first.stability, { advice: adviceOf([row("ETH", "KOOP")]), now: T0 + 60000 });
  assert.equal(second.added, 1);
  assert.equal(second.stability.changes.length, 1);
  assert.equal(second.stability.changes[0].from, "WACHT");
  assert.equal(second.stability.changes[0].to, "KOOP");
  assert.equal(second.stability.lastChangeAt, T0 + 60000);
});

test("herhaalde polls met dezelfde stand voegen niets toe", () => {
  const first = updateAdviceStability(null, { advice: adviceOf([row("SOL", "KOOPKANDIDAAT")]), now: T0 });
  const a = updateAdviceStability(first.stability, { advice: adviceOf([row("SOL", "KOOPKANDIDAAT")]), now: T0 + 60000 });
  const b = updateAdviceStability(a.stability, { advice: [{ symbol: "SOL", verdict: "KOOPKANDIDAAT", score: 61 }], now: T0 + 120000 });
  assert.equal(a.added, 0);
  assert.equal(b.added, 0);
  assert.equal(b.stability.changes.length, 0);
});

test("drie wisselingen in 24 uur markeren een munt als onrustig", () => {
  let model = null;
  const sequence = ["WACHT", "KOOP", "WACHT", "KOOP"];
  for (let i = 0; i < sequence.length; i++) {
    model = updateAdviceStability(model, { advice: adviceOf([row("ADA", sequence[i])]), now: T0 + i * 3600000 }).stability;
  }
  const summary = summarizeAdviceStability(model, { now: T0 + 4 * 3600000 });
  assert.equal(summary.counts.unstable, 1);
  assert.equal(summary.verdict, "onrustig");
  assert.equal(summary.items[0].changes24h, 3);
  assert.equal(summary.items[0].stabilityPct, 25);
  assert.match(summary.items[0].label, /onrustig/);
});

test("wijzigingen buiten 24 uur tellen niet mee in het venster", () => {
  let model = null;
  for (let i = 0; i < 4; i++) {
    model = updateAdviceStability(model, {
      advice: adviceOf([row("DOT", i % 2 ? "KOOP" : "WACHT")]), now: T0 + i * 3600000
    }).stability;
  }
  const later = T0 + 30 * 3600000;
  const summary = summarizeAdviceStability(model, { now: later });
  assert.equal(summary.counts.changed24h, 0);
  assert.equal(summary.counts.unstable, 0);
  assert.equal(summary.verdict, "stabiel");
  // De volledige geschiedenis blijft wel bewaard, begrensd.
  assert.equal(model.changes.length, 3);
});

test("wijzigingen en munten blijven begrensd", () => {
  const many = Array.from({ length: ADVICE_STABILITY_MAX_SYMBOLS + 15 }, (_, i) => row(`S${i}`, "KOOP"));
  let model = updateAdviceStability(null, { advice: adviceOf(many), now: T0 }).stability;
  assert.equal(Object.keys(model.symbols).length, ADVICE_STABILITY_MAX_SYMBOLS);
  const flipped = many.map((r) => ({ ...r, advice: "WACHT" }));
  model = updateAdviceStability(model, { advice: adviceOf(flipped), now: T0 + 60000, limit: 4 }).stability;
  assert.ok(model.changes.length <= 4);
  // Symbols houden de meest recente waarnemingen vast.
  assert.ok(Object.values(model.symbols).every((s) => s.at === T0 + 60000));
});

test("normalisatie en null-invoer zijn veilig", () => {
  assert.deepEqual(summarizeAdviceStability(null).counts, { symbols: 0, changed24h: 0, unstable: 0 });
  const dirty = normalizeAdviceStability({ symbols: { bad: { verdict: "?" }, BTC: { verdict: "koop", side: "buy", score: 70 } }, changes: [{ at: 1, symbol: "BTC", from: "WACHT", to: "KOOP" }, null, { at: 2, symbol: "BTC", from: "KOOP", to: "KOOP" }] });
  assert.deepEqual(Object.keys(dirty.symbols), ["BTC"]);
  assert.equal(dirty.symbols.BTC.verdict, "KOOP");
  assert.equal(dirty.changes.length, 1);
  const empty = updateAdviceStability(dirty, { advice: null, now: T0 });
  assert.equal(empty.added, 0);
  assert.equal(empty.changed, false);
});
