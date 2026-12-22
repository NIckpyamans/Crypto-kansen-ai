import test from "node:test";
import assert from "node:assert/strict";
import {
  PAPER_VALIDATION_MAX_ITEMS, normalizePaperValidation, summarizePaperValidation, updatePaperValidation
} from "../lib/paper-validation.js";

const T0 = 1_700_000_000_000;
const signal = (overrides = {}) => ({
  symbol: "BTC", entry: 100, entryLow: 99.8, stop: 99, target: 105, allocation: 100,
  expiry: T0 + 1800000, expiresAt: T0 + 1800000, publishedAt: T0, netRiskReward: 4.2, ...overrides
});
const ledgerWith = (events = [], extras = {}) => ({ cash: 1000, pending: null, position: null, events, ...extras });
const coinTime = { symbols: [{ symbol: "BTC", trend: "up", changes: { h1Pct: 1.2, h4Pct: 2.4, h24Pct: 4 } }] };

test("lege of ontbrekende invoer levert een lege, eerlijke controle op", () => {
  const empty = updatePaperValidation(null, { ledger: null, now: T0 });
  assert.equal(empty.version, 1);
  assert.deepEqual(empty.items, []);
  const report = summarizePaperValidation(empty, { now: T0 });
  assert.equal(report.stats.total, 0);
  assert.equal(report.verdict, "geen_data");
  assert.deepEqual(report.items, []);
  assert.match(report.summary, /Nog geen paperbeslissingen/);
  assert.deepEqual(normalizePaperValidation({ items: [{ symbol: "" }, null, 42] }).items, []);
});

test("gepubliceerd signaal krijgt controles op instap, stop, doel, zone en risico-rendement", () => {
  const next = updatePaperValidation(null, {
    ledger: ledgerWith([{ type: "published", at: T0, signal: signal() }]), coinTime, now: T0 + 1000
  });
  assert.equal(next.items.length, 1);
  const item = next.items[0];
  assert.equal(item.status, "pending");
  assert.equal(item.symbol, "BTC");
  assert.equal(item.outcome, "unknown");
  assert.deepEqual(item.checks.map((check) => check.key), ["data", "stop", "target", "entryZone", "riskReward", "coinContext"]);
  assert.ok(item.checks.every((check) => check.ok === true));
  assert.equal(item.coinContext.trend, "up");
  const report = summarizePaperValidation(next, { now: T0 + 2000 });
  assert.equal(report.stats.pending, 1);
  assert.equal(report.checks.failed, 0);
  assert.equal(report.checks.passed, 6);
  assert.equal(report.verdict, "meten");
});

test("stop op of boven instap en zwakke muntcontext laten een controle falen", () => {
  const down = { symbols: [{ symbol: "BTC", trend: "down", changes: { h1Pct: -1.5, h4Pct: -3 } }] };
  const next = updatePaperValidation(null, {
    ledger: ledgerWith([{ type: "published", at: T0, signal: signal({ stop: 100, target: 99.5, netRiskReward: 1 }) }]),
    coinTime: down, now: T0
  });
  const checks = Object.fromEntries(next.items[0].checks.map((check) => [check.key, check]));
  assert.equal(checks.stop.ok, false);
  assert.equal(checks.target.ok, false);
  assert.equal(checks.riskReward.ok, false);
  assert.equal(checks.coinContext.ok, false);
  const report = summarizePaperValidation(next);
  assert.equal(report.verdict, "aandacht");
  assert.ok(report.checks.failed >= 4);
  assert.match(next.items[0].lesson, /Niet alle instapregels kloppen/);
});

test("winnende trade via doel is rechts en volgt de regels", () => {
  const events = [
    { type: "published", at: T0, signal: signal() },
    { type: "opened", at: T0 + 60_000, symbol: "BTC", price: 99.9, units: 1.001 },
    { type: "closed", at: T0 + 600_000, symbol: "BTC", reason: "target", price: 105, net: 4.72, entry: 99.9, units: 1.001, openedAt: T0 + 60_000 }
  ];
  const next = updatePaperValidation(null, { ledger: ledgerWith(events), now: T0 + 700_000 });
  const item = next.items[0];
  assert.equal(next.items.length, 1);
  assert.equal(item.status, "closed");
  assert.equal(item.outcome, "right");
  assert.equal(item.followedRules, true);
  assert.equal(item.entry, 99.9);
  assert.equal(item.allocation, 100);
  assert.equal(item.net, 4.72);
  assert.ok(Math.abs(item.netPct - 4.72) < 0.01);
  const report = summarizePaperValidation(next);
  assert.equal(report.stats.wins, 1);
  assert.equal(report.stats.losses, 0);
  assert.equal(report.stats.winRatePct, 100);
  assert.equal(report.stats.followedRulesPct, 100);
  assert.equal(report.stats.rightCount, 1);
  assert.equal(report.stats.wrongCount, 0);
  assert.equal(report.stats.netEur, 4.72);
  assert.match(report.summary, /1 goed \/ 0 fout/);
});

test("verlies via stop is een onjuiste uitkomst maar volgt wel de vaste exitregel", () => {
  const events = [
    { type: "published", at: T0, signal: signal() },
    { type: "opened", at: T0 + 60_000, symbol: "BTC", price: 99.9, units: 1.001 },
    { type: "closed", at: T0 + 300_000, symbol: "BTC", reason: "stop", price: 99, net: -1.2, entry: 99.9, units: 1.001 }
  ];
  const next = updatePaperValidation(null, { ledger: ledgerWith(events) });
  const item = next.items[0];
  assert.equal(item.outcome, "wrong");
  assert.equal(item.followedRules, true);
  assert.match(item.lesson, /vaste exitregel gevolgd, uitkomst onjuist/);
  const report = summarizePaperValidation(next);
  assert.equal(report.stats.losses, 1);
  assert.equal(report.stats.winRatePct, 0);
  assert.equal(report.stats.followedRulesPct, 100);
  assert.equal(report.verdict, "meten");
});

test("afsluiten met een onbekende exitreden telt als regel niet gevolgd", () => {
  const events = [
    { type: "published", at: T0, signal: signal() },
    { type: "closed", at: T0 + 300_000, symbol: "BTC", reason: "paniek", price: 101, net: 3, entry: 100 }
  ];
  const next = updatePaperValidation(null, { ledger: ledgerWith(events) });
  const item = next.items[0];
  assert.equal(item.status, "closed");
  assert.equal(item.followedRules, false);
  assert.equal(item.outcome, "right");
  const report = summarizePaperValidation(next);
  assert.equal(report.stats.followedRulesPct, 0);
  assert.equal(report.verdict, "aandacht");
});

test("verlopen en afgewezen signalen worden overgeslagen met reden", () => {
  const events = [
    { type: "published", at: T0, signal: signal() },
    { type: "expired", at: T0 + 1_800_000, symbol: "BTC" },
    { type: "published", at: T0 + 2_000_000, signal: signal({ symbol: "ETH", publishedAt: T0 + 2_000_000 }) },
    { type: "signal-rejected", at: T0 + 2_000_100, symbol: "ETH", reason: "Risicolimiet onvoldoende" },
    { type: "published", at: T0 + 2_100_000, signal: signal({ symbol: "SOL", publishedAt: T0 + 2_100_000 }) },
    { type: "invalidated", at: T0 + 2_200_000, symbol: "SOL" }
  ];
  const next = updatePaperValidation(null, { ledger: ledgerWith(events) });
  const bySymbol = Object.fromEntries(next.items.map((item) => [item.symbol, item]));
  assert.equal(bySymbol.BTC.status, "skipped");
  assert.equal(bySymbol.BTC.reason, "expired");
  assert.equal(bySymbol.BTC.outcome, "unknown");
  assert.equal(bySymbol.ETH.status, "skipped");
  assert.equal(bySymbol.ETH.reason, "Risicolimiet onvoldoende");
  assert.equal(bySymbol.SOL.status, "skipped");
  assert.equal(bySymbol.SOL.reason, "invalidated");
  const report = summarizePaperValidation(next);
  assert.equal(report.stats.skipped, 3);
  assert.equal(report.stats.pending, 0);
  assert.equal(report.stats.closed, 0);
});

test("lopende positie zonder gebeurtenissen wordt als open controlepunt opgenomen", () => {
  const ledger = ledgerWith([], {
    position: {
      symbol: "ADA", entry: 0.5, entryLow: 0.499, stop: 0.495, target: 0.525, allocation: 100,
      units: 199, publishedAt: T0, openedAt: T0 + 60_000, netRiskReward: 4.1
    }
  });
  const next = updatePaperValidation(null, { ledger, now: T0 + 600_000 });
  assert.equal(next.items.length, 1);
  const item = next.items[0];
  assert.equal(item.symbol, "ADA");
  assert.equal(item.status, "open");
  assert.equal(item.outcome, "open");
  assert.equal(item.openedAt, T0 + 60_000);
  assert.ok(item.checks.length >= 4);
  assert.ok(item.checks.every((check) => check.ok));
  const report = summarizePaperValidation(next);
  assert.equal(report.stats.open, 1);
  assert.match(report.summary, /1 open/);
  // Nog een ronde met dezelfde positie maakt geen dubbel controlepunt.
  const again = updatePaperValidation(next, { ledger, now: T0 + 660_000 });
  assert.equal(again.items.length, 1);
});

test("herhaald bijwerken dedupliceert gebeurtenissen en houdt dezelfde kaart", () => {
  const events = [
    { type: "published", at: T0, signal: signal() },
    { type: "opened", at: T0 + 60_000, symbol: "BTC", price: 99.9, units: 1.001 },
    { type: "closed", at: T0 + 300_000, symbol: "BTC", reason: "stop", price: 99, net: -1.2, entry: 99.9, units: 1.001 }
  ];
  const ledger = ledgerWith(events);
  const first = updatePaperValidation(null, { ledger, now: T0 + 400_000 });
  const second = updatePaperValidation(first, { ledger, now: T0 + 500_000 });
  const third = updatePaperValidation(second, { ledger, now: T0 + 600_000 });
  assert.equal(first.items.length, 1);
  assert.equal(second.items.length, 1);
  assert.equal(third.items.length, 1);
  assert.equal(third.items[0].id, first.items[0].id);
  assert.equal(third.items[0].status, "closed");
  assert.equal(third.items[0].closedAt, T0 + 300_000);
  assert.equal(third.updatedAt, T0 + 600_000);
});

test("nieuwe gebeurtenissen na een eerdere ronde worden toegevoegd zonder oude te verliezen", () => {
  const first = updatePaperValidation(null, {
    ledger: ledgerWith([{ type: "published", at: T0, signal: signal() }]), now: T0
  });
  const openedLedger = ledgerWith([
    { type: "published", at: T0, signal: signal() },
    { type: "opened", at: T0 + 60_000, symbol: "BTC", price: 99.9, units: 1.001 }
  ], { position: { symbol: "BTC", entry: 99.9, entryLow: 99.8, stop: 99, target: 105, allocation: 100, units: 1.001, openedAt: T0 + 60_000, publishedAt: T0 } });
  const second = updatePaperValidation(first, { ledger: openedLedger, now: T0 + 70_000 });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].status, "open");
  assert.equal(second.items[0].openedAt, T0 + 60_000);
});

test("maximaal tachtig controlepunten, nieuwste blijven bewaard", () => {
  const events = Array.from({ length: 95 }, (_, index) => ({
    type: "published", at: T0 + index * 1000,
    signal: signal({ symbol: `C${index}`, publishedAt: T0 + index * 1000 })
  }));
  const next = updatePaperValidation(null, { ledger: ledgerWith(events), now: T0 + 200_000 });
  assert.equal(next.items.length, PAPER_VALIDATION_MAX_ITEMS);
  assert.equal(next.items.at(-1).symbol, "C94");
  assert.equal(next.items[0].symbol, "C15");
  assert.ok(!next.items.some((item) => item.symbol === "C0"));
  const again = normalizePaperValidation({ items: [...next.items, ...next.items] });
  assert.equal(again.items.length, PAPER_VALIDATION_MAX_ITEMS);
  assert.equal(summarizePaperValidation(next).items.length, 20);
});
