import test from "node:test";
import assert from "node:assert/strict";
import { cardFromConfig, validateCard } from "../lib/rule-card.js";
import {
  ENTRY_FAMILIES, EXIT_FAMILIES, TIMEFRAMES, entryParams, validConfig
} from "../lib/strategy-engine.js";

test("every engine configuration becomes a valid machine-readable rule card", () => {
  let checked = 0;
  for (const entry of ENTRY_FAMILIES) for (const exit of EXIT_FAMILIES) for (const timeframe of TIMEFRAMES) {
    const base = { entry, exit, timeframe, stop: 0.015, sizing: "RISK_CAPPED", filter: "NONE" };
    if (!validConfig(base)) continue;
    const card = cardFromConfig({ ...base, params: entryParams(entry, timeframe) });
    const verdict = validateCard(card);
    assert.equal(verdict.ok, true, `${entry}/${exit}/${timeframe}: ${verdict.reasons.join(", ")}`);
    assert.equal(card.fillAssumption.startsWith("next_bar_open"), true);
    checked++;
  }
  assert.ok(checked > 200);
  assert.deepEqual(validateCard(cardFromConfig({
    entry: "EMA_CROSS", exit: "FIXED_TP_SL", timeframe: "1h", stop: 0.01, sizing: "FIXED_CASH", filter: "NONE",
    params: { fast: 10, slow: 50 }
  })), { ok: true, reasons: [] });
});

test("the rule card refuses vague text, rules without numbers, same-bar fills and unknown fields", () => {
  const base = {
    name: "Breakout", timeframe: "1h", entry: "Buy when close breaks above 20 bar high",
    exit: "Sell at 2R target or stop 1 percent below entry", sizing: "Risk 1 percent of equity",
    fillAssumption: "next_bar_open", params: { period: 20 }, requiredData: ["OHLCV candles"],
    invalidConditions: ["data validation errors"]
  };
  assert.equal(validateCard(base).ok, true);
  const check = (patch, reason) => {
    const result = validateCard({ ...base, ...patch });
    assert.equal(result.ok, false, reason);
    assert.ok(result.reasons.some((item) => item === reason || item.startsWith(reason)), `${result.reasons.join(",")} should include ${reason}`);
  };
  check({ entry: "Buy when the market is strong" }, "entry_vague:strong");
  check({ entry: "Buy when it looks oversold" }, "entry_without_numbers");
  check({ exit: "Sell when momentum fades" }, "exit_without_numbers");
  check({ fillAssumption: "fill at the close of the signal bar" }, "same_bar_fill_not_allowed");
  check({ fillAssumption: "same_bar close" }, "same_bar_fill_not_allowed");
  check({ params: {} }, "missing_params");
  check({ params: { period: { value: 90, min: 5, max: 50 } } }, "param_out_of_range:period");
  check({ params: { period: "twenty" } }, "invalid_param:period");
  check({ requiredData: [] }, "missing_requiredData");
  check({ invalidConditions: [] }, "missing_invalidConditions");
  check({ sizing: "" }, "missing_sizing");
  check({ override_risk: true }, "unknown_field:override_risk");
  assert.deepEqual(validateCard(null), { ok: false, reasons: ["not_an_object"] });
  assert.deepEqual(validateCard([]), { ok: false, reasons: ["not_an_object"] });
});
