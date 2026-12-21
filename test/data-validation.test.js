import test from "node:test";
import assert from "node:assert/strict";
import { validateOHLCV } from "../lib/data-validation.js";

const bar = (i, extra = {}) => ({ timestamp: i * 60000, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 10, ...extra });

test("clean rising bars pass without warnings and input is never changed", () => {
  const bars = Array.from({ length: 20 }, (_, i) => bar(i));
  const copy = JSON.parse(JSON.stringify(bars));
  const report = validateOHLCV(bars);
  assert.deepEqual(report, { bars: 20, errors: [], warnings: [], ok: true });
  assert.deepEqual(bars, copy);
});

test("errors: duplicates, order, NaN, negative prices, broken high/low, negative volume", () => {
  const bars = [bar(0), bar(1), bar(1), bar(2, { open: -1, close: -1 }), bar(3, { high: 1, low: 500 }), bar(4, { volume: -5 }), bar(5, { close: NaN })];
  const report = validateOHLCV(bars);
  const codes = report.errors.map((row) => row.code);
  assert.equal(report.ok, false);
  for (const code of ["duplicate_timestamps", "non_positive_prices", "inconsistent_high_low", "negative_volume", "non_finite_values"])
    assert.ok(codes.includes(code), code);
  const reversed = validateOHLCV([bar(5), bar(3), bar(4)]);
  assert.ok(reversed.errors.some((row) => row.code === "out_of_order_timestamps"));
  assert.equal(validateOHLCV([bar(0)]).ok, false);
  assert.equal(validateOHLCV(null).ok, false);
});

test("warnings: a 30% one-bar move and ten identical closes count but do not fail", () => {
  const jump = Array.from({ length: 5 }, (_, i) => bar(i));
  jump.push({ ...bar(5), open: 105, high: 140, low: 104, close: 135 });
  const report = validateOHLCV(jump);
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((row) => row.code === "large_one_bar_move" && row.count === 1));
  const flat = Array.from({ length: 14 }, (_, i) => ({ timestamp: i * 60000, open: 100, high: 100.5, low: 99.5, close: 100, volume: 5 }));
  const stale = validateOHLCV(flat);
  assert.equal(stale.ok, true);
  assert.ok(stale.warnings.some((row) => row.code === "stale_price_run"));
});
