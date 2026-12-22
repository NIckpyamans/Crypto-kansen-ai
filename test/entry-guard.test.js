import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEntryGuard,
  CONCENTRATION_MAX_GROUP_PCT,
  CONCENTRATION_MAX_SYMBOL_PCT,
  ENTRY_GUARD_RULE
} from "../lib/entry-guard.js";

const quote = (bid) => ({ bid, ask: bid * 1.001, at: 1_700_000_000_000 });

test("constanten en regeltekst staan vast", () => {
  assert.equal(CONCENTRATION_MAX_GROUP_PCT, 35);
  assert.equal(CONCENTRATION_MAX_SYMBOL_PCT, 25);
  assert.match(ENTRY_GUARD_RULE, /35%/);
  assert.match(ENTRY_GUARD_RULE, /25%/);
});

test("eerste instap binnen de grenzen is toegestaan", () => {
  const result = buildEntryGuard({
    ledger: { cash: 100, initialCash: 100, position: null },
    candidate: { symbol: "SOL", allocation: 20, quote: quote(20) },
    market: { quotes: { SOL: quote(20) } }
  });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.exposure.equity, 100);
  assert.equal(result.exposure.candidateSymbolPct, 20);
  assert.equal(result.exposure.candidateGroupPct, 20);
  assert.equal(result.readOnly, true);
  assert.equal(result.orderPlaced, false);
});

test("extra instap in dezelfde correlatiegroep boven 35% wordt geblokkeerd", () => {
  const result = buildEntryGuard({
    ledger: {
      cash: 75,
      initialCash: 100,
      position: { symbol: "SOL", allocation: 25, units: 1, entry: 25 }
    },
    market: { quotes: { SOL: quote(25), AVAX: quote(15) } },
    candidate: { symbol: "AVAX", allocation: 15, quote: quote(15) }
  });
  assert.equal(result.allowed, false);
  assert.equal(result.exposure.equity, 100);
  assert.equal(result.exposure.candidateGroup, "l1");
  assert.equal(result.exposure.candidateGroupPct, 40);
  assert.ok(result.blockers.some((row) => row.code === "group_concentration"));
  assert.ok(!result.blockers.some((row) => row.code === "symbol_concentration"));
  const l1 = result.exposure.groups.find((row) => row.group === "l1");
  assert.equal(l1.valueAfter, 40);
  assert.equal(l1.pctAfter, 40);
});

test("dezelfde munt boven 25% wordt geblokkeerd zonder groepsblokkade", () => {
  const result = buildEntryGuard({
    ledger: {
      cash: 80,
      initialCash: 100,
      position: { symbol: "BTC", allocation: 20, units: 0.001, entry: 20000 }
    },
    market: { quotes: { BTC: quote(20000) } },
    portfolio: { cash: 80, equity: 100 },
    candidate: { symbol: "BTC", allocation: 10, quote: quote(20000) }
  });
  assert.equal(result.allowed, false);
  assert.equal(result.exposure.equity, 100);
  assert.equal(result.exposure.candidateSymbolPct, 30);
  assert.ok(result.blockers.some((row) => row.code === "symbol_concentration"));
  assert.ok(!result.blockers.some((row) => row.code === "group_concentration"));
});

test("grens exact halen is toegestaan", () => {
  const result = buildEntryGuard({
    ledger: {
      cash: 75,
      initialCash: 100,
      position: { symbol: "SOL", allocation: 25, units: 1, entry: 25 }
    },
    market: { quotes: { SOL: quote(25) } },
    candidate: { symbol: "AVAX", allocation: 10, quote: quote(10) }
  });
  assert.equal(result.allowed, true);
  assert.equal(result.exposure.candidateGroupPct, 35);
});

test("lege of kleinere portefeuille blijft toegestaan", () => {
  const result = buildEntryGuard({
    ledger: { cash: 500, position: null },
    candidate: { symbol: "DOGE", allocation: 10, quote: quote(0.1) },
    market: { quotes: { DOGE: quote(0.1) } }
  });
  assert.equal(result.allowed, true);
  assert.equal(result.exposure.candidateSymbolPct, 2);
  assert.equal(result.exposure.candidateGroupPct, 2);
});

test("onbekende koers valt terug op allocatie en geeft alleen een waarschuwing", () => {
  const result = buildEntryGuard({
    ledger: {
      cash: 80,
      initialCash: 100,
      position: { symbol: "SOL", allocation: 20, units: 1, entry: 20 }
    },
    candidate: { symbol: "AVAX", allocation: 10 },
    market: { quotes: {} }
  });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.blockers, []);
  assert.ok(result.warnings.some((row) => row.includes("terugvalwaarde")));
  assert.equal(result.exposure.positionValue, 20);
  assert.equal(result.exposure.groups.find((row) => row.group === "l1").valueAfter, 30);
});

test("aangenomen allocatie zonder data blokkeert niet maar waarschuwt", () => {
  const result = buildEntryGuard({
    ledger: {
      cash: 75,
      initialCash: 100,
      position: { symbol: "SOL", allocation: 25, units: 1, entry: 25 }
    },
    candidate: { symbol: "AVAX" },
    market: { quotes: { SOL: quote(25), AVAX: quote(15) } }
  });
  assert.equal(result.exposure.assumedAllocation, true);
  assert.equal(result.exposure.candidateAllocation, 10);
  assert.equal(result.allowed, true);
  assert.deepEqual(result.blockers, []);
  assert.ok(result.warnings.some((row) => row.includes("aangenomen inzet")));
});

test("onbekende of ontbrekende kandidaat geeft geen blokkade en geen NaN", () => {
  const result = buildEntryGuard({ ledger: null, portfolio: null, candidate: null, market: null });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.exposure.candidateSymbol, null);
  assert.ok(result.warnings.length > 0);
  for (const value of [result.exposure.equity, result.exposure.cash, result.exposure.positionValue,
    result.exposure.candidateAllocation, result.exposure.candidateSymbolPct, result.exposure.candidateGroupPct]) {
    assert.ok(Number.isFinite(value), `waarde moet eindig zijn: ${value}`);
  }
  assert.ok(result.exposure.equity >= 0);
  assert.ok(result.exposure.cash >= 0);
});

test("negatieve en kapotte invoer levert eindige niet-negatieve waarden", () => {
  const result = buildEntryGuard({
    ledger: { cash: -50, position: { symbol: "SOL", allocation: -10, units: -2, entry: -1 } },
    candidate: { symbol: "AVAX", allocation: -5 },
    market: { quotes: { SOL: { bid: -1 }, AVAX: { bid: "stuk" } } }
  });
  assert.equal(result.allowed, true);
  assert.ok(result.warnings.length > 0);
  const e = result.exposure;
  for (const value of [e.equity, e.cash, e.positionValue, e.candidateAllocation, e.candidateSymbolPct, e.candidateGroupPct]) {
    assert.ok(Number.isFinite(value));
    assert.ok(value >= 0);
  }
  assert.ok(e.groups.every((row) => Number.isFinite(row.pct) && row.pct >= 0));
});
