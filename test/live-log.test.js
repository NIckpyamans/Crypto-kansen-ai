import test from "node:test";
import assert from "node:assert/strict";
import { csvCell, liveLogCsv, normalizeLiveLog, pairPaperTrades, summarizeLiveLog } from "../lib/live-log.js";
import { LIVE_LOG_T0 as T0, LIVE_LOG_MIN as MIN, liveLogFixture } from "./live-log-fixture.js";

test("the live log merges old records, audit details and the mirrored paper trade", () => {
  const state = liveLogFixture();
  const items = normalizeLiveLog(state);
  assert.equal(items.length, 2);
  assert.equal(items[0].symbol, "ETH", "newest first");
  assert.equal(items[1].symbol, "BTC");
  const btc = items[1];
  assert.equal(btc.buyFeePaid, 0.025, "fees are read from the matching buy audit entry for old records");
  assert.equal(btc.sellFeePaid, 0.026);
  assert.equal(btc.feesPaid, 0.051);
  assert.equal(btc.buyAveragePrice, 100000);
  assert.equal(btc.sellAveragePrice, 104000);
  assert.equal(btc.units, 0.0001);
  assert.equal(btc.partial, false);
  assert.equal(btc.paperNet, 0.35);
  assert.equal(btc.paperReason, "target");
  assert.ok(Math.abs(btc.differencePnlEur - 0.05) < 1e-9);
  assert.equal(btc.spreadAtDecisionPct, null, "a missing spread is not invented");
  const eth = items[0];
  assert.equal(eth.partial, true);
  assert.equal(eth.feesPaid, 0.08);
  assert.equal(eth.holdMs, 3600000);
  assert.equal(eth.spreadAtDecisionPct, 0.12);
  assert.equal(eth.paperNet, -0.52);
  assert.ok(Math.abs(eth.differencePnlEur - 0.02) < 1e-9);
  const summary = summarizeLiveLog(state);
  assert.equal(summary.count, 2);
  assert.equal(summary.totals.trades, 2);
  assert.ok(Math.abs(summary.totals.pnlEur - (-0.1)) < 1e-9);
  assert.equal(summary.totals.wins, 1);
  assert.equal(summary.totals.losses, 1);
  assert.equal(summary.totals.partialTrades, 1);
  assert.ok(Math.abs(summary.totals.feesPaid - 0.131) < 1e-9);
  assert.equal(summary.updatedAt, T0);
});

test("malformed and missing records are ignored and totals stay empty without trades", () => {
  const empty = summarizeLiveLog({});
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.totals.trades, 0);
  assert.equal(empty.updatedAt, null);
  const dirty = normalizeLiveLog({ live: { trades: [
    null, { symbol: "bad symbol", spentEur: 1, proceedsEur: 1, pnlEur: 0, at: T0 },
    { symbol: "SOL", spentEur: "x", proceedsEur: 1, pnlEur: 0, at: T0 },
    { symbol: "sol", spentEur: 2, proceedsEur: 2.1, pnlEur: 0.1, day: "2026-12-22", at: T0 }
  ] } });
  assert.equal(dirty.length, 1);
  assert.equal(dirty[0].symbol, "SOL");
  assert.equal(summarizeLiveLog(null).count, 0);
});

test("paper trades pair opened and closed events and ignore unpaired opens", () => {
  const trades = pairPaperTrades([
    { type: "opened", symbol: "SOL", at: T0 - 5000, price: 100 },
    { type: "closed", symbol: "SOL", at: T0, price: 102, net: 0.18, reason: "target" },
    { type: "opened", symbol: "ETH", at: T0, price: 2000 },
    { type: "closed", symbol: "OTHER", at: T0 + 1000, price: 1, net: 5 }
  ]);
  assert.equal(trades.length, 2);
  assert.equal(trades[0].symbol, "SOL");
  assert.equal(trades[0].openedAt, T0 - 5000);
  assert.equal(trades[0].entry, 100);
  assert.equal(trades[1].openedAt, null);
  const state = { live: { trades: [{ symbol: "SOL", spentEur: 5, proceedsEur: 5.2, pnlEur: 0.2, at: T0 + 5 * MIN, day: "d" }] },
    events: [{ type: "opened", symbol: "SOL", at: T0 - 5000, price: 100 }, { type: "closed", symbol: "SOL", at: T0, price: 102, net: 0.18 }] };
  assert.equal(normalizeLiveLog(state)[0].paperNet, 0.18);
  const lateState = { live: { trades: [{ symbol: "SOL", spentEur: 5, proceedsEur: 5.2, pnlEur: 0.2, at: T0 + 60 * MIN, day: "d" }] }, events: state.events };
  assert.equal(normalizeLiveLog(lateState)[0].paperNet, null, "a paper trade an hour away is not linked");
});

test("CSV uses semicolons, quotes special characters and neutralises formulas", () => {
  assert.equal(csvCell("gewoon"), "gewoon");
  assert.equal(csvCell("a;b"), '"a;b"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell("a\nb"), '"a\nb"');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("  @cmd"), "'  @cmd");
  assert.equal(csvCell("+SUM(A1)"), "'+SUM(A1)");
  assert.equal(csvCell(-1.25), "-1.25");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(true), "ja");

  const state = {
    live: { trades: [
      { symbol: "BTC", buyOrderId: 'ck;"1"', sellOrderId: "=cmd", spentEur: 10, proceedsEur: 10.5, pnlEur: 0.5,
        day: "2026-12-22", at: T0 + 1000, units: 0.001, partial: false, sellFeePaid: 0.02, feeCurrency: "EUR", holdMs: 65000 },
      { symbol: "ETH", buyOrderId: "b0", sellOrderId: "s0", spentEur: 5, proceedsEur: 4.9, pnlEur: -0.1,
        day: "2026-12-21", at: T0, units: 0.01, partial: true }
    ] }
  };
  const csv = liveLogCsv(state);
  const lines = csv.split("\r\n");
  assert.match(lines[0], /^Tijd;Dag;Munt;Kooporder;Verkooporder;Inleg \(EUR\)/);
  assert.equal(lines[0].split(";").length, 19);
  assert.equal(csv.endsWith("\r\n"), true);
  assert.ok(lines[1].startsWith(new Date(T0).toISOString() + ";2026-12-21;ETH;b0;s0;"), "CSV rows are oldest first");
  const btc = lines[2];
  assert.match(btc, /;"ck;""1""";'=cmd;10;10\.5;0\.5;5;/, "quotes, semicolons and formula characters are neutralised");
  assert.match(btc, /;65;nee;/);
  assert.equal(liveLogCsv({}), liveLogCsv(null));
  assert.equal(liveLogCsv({}).split("\r\n").filter(Boolean).length, 1, "an empty log exports only the header");
});
