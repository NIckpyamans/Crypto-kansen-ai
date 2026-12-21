// Rule card from "The Ultimate Self-Improving Trading Bot": a strategy must be
// machine-readable before it can be tested. The validator refuses vague words,
// rules without numbers, a missing sizing or data section, and filling on the
// same bar that produced the signal. Pure functions; no orders, no network.
export const CARD_FIELDS = ["name", "timeframe", "entry", "exit", "sizing", "fillAssumption", "params", "requiredData", "invalidConditions", "notes"];
export const VAGUE_WORDS = ["oversold", "overbought", "strong", "roughly", "about", "around", "probably", "usually", "maybe", "several", "soon", "big", "small", "good", "bad", "some"];
const NUMBER = /\d/;
const SAME_BAR = /same[-_ ]?bar|signal[-_ ]?close|close of (the )?signal|fills? (at|on) (the )?(signal|entry) close/;

function text(value) { return typeof value === "string" ? value.trim() : ""; }
function vagueReasons(value, field) {
  const lower = text(value).toLowerCase();
  return VAGUE_WORDS.filter((word) => new RegExp(`\\b${word}\\b`).test(lower)).map((word) => `${field}_vague:${word}`);
}

export function validateCard(card) {
  if (!card || typeof card !== "object" || Array.isArray(card)) return { ok: false, reasons: ["not_an_object"] };
  const reasons = [];
  const unknown = Object.keys(card).filter((key) => !CARD_FIELDS.includes(key));
  if (unknown.length) reasons.push(...unknown.map((key) => `unknown_field:${key}`));
  for (const field of ["entry", "exit", "sizing", "fillAssumption"]) {
    if (!text(card[field])) reasons.push(`missing_${field}`);
  }
  if (text(card.entry) && !NUMBER.test(text(card.entry))) reasons.push("entry_without_numbers");
  if (text(card.exit) && !NUMBER.test(text(card.exit))) reasons.push("exit_without_numbers");
  for (const field of ["name", "entry", "exit", "sizing", "fillAssumption", "notes"]) {
    reasons.push(...vagueReasons(card[field], field));
  }
  if (SAME_BAR.test(text(card.fillAssumption).toLowerCase())) reasons.push("same_bar_fill_not_allowed");
  if (!card.params || typeof card.params !== "object" || Array.isArray(card.params) || !Object.keys(card.params).length) {
    reasons.push("missing_params");
  } else {
    for (const [key, value] of Object.entries(card.params)) {
      if (typeof value === "number") {
        if (!Number.isFinite(value)) reasons.push(`invalid_param:${key}`);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const { value: current, min, max } = value;
        if (![current, min, max].every(Number.isFinite) || min > max || current < min || current > max) reasons.push(`param_out_of_range:${key}`);
      } else {
        reasons.push(`invalid_param:${key}`);
      }
    }
  }
  for (const field of ["requiredData", "invalidConditions"]) {
    if (!Array.isArray(card[field]) || !card[field].length || !card[field].every((item) => typeof item === "string" && item.trim())) {
      reasons.push(`missing_${field}`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

// Machine-readable card for one engine configuration. The fill assumption is
// the next bar open, never the close that made the signal.
export function cardFromConfig(config) {
  const params = config.params || {};
  const parameterText = Object.entries(params).map(([key, value]) => `${key} ${value}`).join(", ") || "none";
  const stopPercent = Math.round(config.stop * 1000) / 10;
  const exitText = {
    FIXED_TP_SL: `Exit at a fixed target of 2R or the stop ${stopPercent} percent below entry`,
    ATR_STOP: `Exit at 2 ATR stop or a target of 2R (stop at entry minus 2 ATR)`,
    TRAILING_STOP: `Exit on a trailing stop ${stopPercent} percent below the highest close`,
    MA_EXIT: `Exit when close falls below EMA 20, hard stop ${stopPercent} percent below entry`,
    TIME_EXIT: `Exit after 24 bars in the trade, hard stop ${stopPercent} percent below entry`
  }[config.exit] || `Exit by ${config.exit} with stop ${stopPercent} percent below entry`;
  return {
    name: `${config.entry} ${config.exit} ${config.timeframe}`,
    timeframe: config.timeframe,
    entry: `Enter long at the close when ${config.entry} fires with parameters ${parameterText}`,
    exit: exitText,
    sizing: `${config.sizing} sizing computed from equity, price and stop distance`,
    fillAssumption: "next_bar_open with modelled fee and slippage",
    params,
    requiredData: ["OHLCV candles from the exchange for the timeframe", "reliable volume when the filter or entry uses volume"],
    invalidConditions: ["data validation errors in the series", "fewer bars than the slowest indicator needs", "signal bar missing or stale quote"],
    notes: `filter ${config.filter}; research only, never an order`
  };
}
