// Research engine from "100,000 Trading Strategies with Jev" (Arwaz Az, September
// 2026): deterministic candidate space, local long-only backtester, hard filters,
// ranking and validation. Research only: this module never places orders and
// never changes the official paper-trading state machine.
import { createHash } from "node:crypto";

export const STRATEGY_SPACE_VERSION = "strategy_space_v1";

export const ENTRY_FAMILIES = ["EMA_CROSS", "SMA_CROSS", "RSI_REVERSAL", "BB_REVERSION", "DONCHIAN_BREAKOUT",
  "PRICE_BREAKOUT", "VWAP_DEVIATION", "MOMENTUM", "MA_PULLBACK", "ATR_BREAKOUT"];
export const EXIT_FAMILIES = ["FIXED_TP_SL", "ATR_STOP", "TRAILING_STOP", "MA_EXIT", "TIME_EXIT"];
export const TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h"];
export const STOPS = [0.005, 0.01, 0.015, 0.02];
export const SIZING_FAMILIES = ["FIXED_QTY", "FIXED_CASH", "EQUITY_PERCENT", "VOL_TARGET", "RISK_CAPPED"];
export const FILTER_FAMILIES = ["NONE", "TREND", "RSI", "VOLATILITY", "VOLUME"];
export const TOTAL_COMBINATIONS = ENTRY_FAMILIES.length * EXIT_FAMILIES.length * TIMEFRAMES.length *
  STOPS.length * SIZING_FAMILIES.length * FILTER_FAMILIES.length;
// The book multiplies 10x5x5x4x5x5 and writes 250,000; the product is 25,000.
// Five parameter variants per entry family bring the search space above 100,000
// candidates without inventing new strategy families.
export const PARAMETER_VARIANTS = [0.7, 0.85, 1, 1.2, 1.4];

// Parameter examples follow the book where it names them (EMA 10/50, ATR 14/2,
// RSI filter 45-70). The other families use one fixed, documented set because
// the book leaves the full indicator library to the reader.
const BARS_PER_HOUR = { "5m": 12, "15m": 4, "30m": 2, "1h": 1, "4h": 0.25 };
export function entryParams(entry, timeframe) {
  return {
    EMA_CROSS: { fast: 10, slow: 50 },
    SMA_CROSS: { fast: 20, slow: 50 },
    RSI_REVERSAL: { period: 14, level: 30 },
    BB_REVERSION: { period: 20, mult: 2 },
    DONCHIAN_BREAKOUT: { period: 20 },
    PRICE_BREAKOUT: { period: 20, volumeMultiple: 1.5 },
    VWAP_DEVIATION: { window: Math.max(2, Math.round(24 * (BARS_PER_HOUR[timeframe] || 1))), deviation: 0.01 },
    MOMENTUM: { lookback: 10, threshold: 0.03 },
    MA_PULLBACK: { fast: 20, slow: 50 },
    ATR_BREAKOUT: { period: 14, multiple: 1 }
  }[entry];
}
export const EXIT_PARAMS = {
  FIXED_TP_SL: { rewardRisk: 2 },
  ATR_STOP: { atrMultiple: 2, rewardRisk: 2 },
  TRAILING_STOP: {},
  MA_EXIT: {},
  TIME_EXIT: { bars: 24 }
};

const round4 = (value) => Math.round(value * 1e4) / 1e4;
export function variantParams(entry, timeframe, factor) {
  const out = {};
  for (const [key, value] of Object.entries(entryParams(entry, timeframe))) {
    out[key] = key === "window" ? value : value >= 5 && Number.isInteger(value) ? Math.max(1, Math.round(value * factor)) : round4(value * factor);
  }
  return out;
}

export const COST_MODELS = {
  zero: { fee: 0, slippage: 0 },
  realistic: { fee: 0.0005, slippage: 0.0002 },
  conservative: { fee: 0.001, slippage: 0.0005 },
  stress: { fee: 0.002, slippage: 0.001 }
};
export const POLICY = {
  minTrades: 200, minOosTrades: 50, maxDrawdown: 0.20, minProfitFactor: 1.20,
  minOosProfitFactor: 1.05, minOosReturn: 0, minSensitivity: 0.6
};
export const START_EQUITY = 100000;

const clamp01 = (value) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]));
  return value;
}
export function canonicalConfig(config) {
  const out = {};
  for (const key of Object.keys(config).filter((key) => config[key] !== undefined).sort()) out[key] = canonicalValue(config[key]);
  return out;
}
export const strategyId = (config) =>
  createHash("sha256").update(JSON.stringify(canonicalConfig(config))).digest("hex");
// Fingerprint of the gate thresholds (Strategy Research Engine book): a report
// can prove which gates judged it, and a changed threshold shows up in the hash.
export const POLICY_HASH = createHash("sha256").update(JSON.stringify(canonicalConfig(POLICY))).digest("hex");

// Logical combinations the book rejects: a 24-hour VWAP deviation has no meaning
// on a 4h bar series, and a volume-based rule needs reliable volume.
export function validConfig(config, { reliableVolume = true } = {}) {
  if (!ENTRY_FAMILIES.includes(config.entry) || !EXIT_FAMILIES.includes(config.exit)) return false;
  if (!TIMEFRAMES.includes(config.timeframe) || !STOPS.includes(config.stop)) return false;
  if (!SIZING_FAMILIES.includes(config.sizing) || !FILTER_FAMILIES.includes(config.filter)) return false;
  if (config.entry === "VWAP_DEVIATION" && config.timeframe === "4h") return false;
  if ((config.filter === "VOLUME" || config.entry === "PRICE_BREAKOUT") && !reliableVolume) return false;
  return true;
}

// Deterministic subset: sort the valid space by strategy id and take the first
// `limit`. No random order and no dependence on the machine.
export function generateCandidates({ limit = 100000, reliableVolume = true, space = STRATEGY_SPACE_VERSION, variants = PARAMETER_VARIANTS } = {}) {
  const rows = [];
  for (const entry of ENTRY_FAMILIES) for (const exit of EXIT_FAMILIES) for (const timeframe of TIMEFRAMES)
    for (const stop of STOPS) for (const sizing of SIZING_FAMILIES) for (const filter of FILTER_FAMILIES) {
      const base = { entry, exit, timeframe, stop, sizing, filter };
      if (!validConfig(base, { reliableVolume })) continue;
      for (const factor of variants) {
        const config = canonicalConfig({ ...base, params: variantParams(entry, timeframe, factor) });
        rows.push({ id: strategyId(config), config });
      }
    }
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { space, validSpace: rows.length, candidates: rows.slice(0, limit).map((row) => ({ ...row, space })) };
}

// ---------- indicators (all causal: bar i uses only bars <= i) ----------
function average(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN; }
const wholePeriod = (period) => (Number.isFinite(Number(period)) ? Math.floor(Number(period)) : 0);
function emaSeries(values, period) {
  const out = new Float64Array(values.length).fill(NaN);
  period = wholePeriod(period);
  if (period < 1 || values.length < period) return out;
  const k = 2 / (period + 1);
  let value = average(values.slice(0, period));
  out[period - 1] = value;
  for (let i = period; i < values.length; i++) { value = values[i] * k + value * (1 - k); out[i] = value; }
  return out;
}
function smaSeries(values, period) {
  const out = new Float64Array(values.length).fill(NaN);
  period = wholePeriod(period);
  if (period < 1) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}
function rsiSeries(values, period) {
  const out = new Float64Array(values.length).fill(NaN);
  period = wholePeriod(period);
  for (let i = period; i < values.length; i++) {
    let gains = 0, losses = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const change = values[j] - values[j - 1];
      if (change > 0) gains += change; else losses -= change;
    }
    out[i] = losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
  }
  return out;
}
function atrSeries(bars, period) {
  const out = new Float64Array(bars.length).fill(NaN);
  period = wholePeriod(period);
  for (let i = period; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const high = bars[j].high, low = bars[j].low, previous = bars[j - 1].close;
      sum += Math.max(high - low, Math.abs(high - previous), Math.abs(low - previous));
    }
    out[i] = sum / period;
  }
  return out;
}
function priorRolling(values, period, fn) {
  const out = new Float64Array(values.length).fill(NaN);
  period = wholePeriod(period);
  if (period < 1) return out;
  for (let i = period; i < values.length; i++) out[i] = fn(values.slice(i - period, i));
  return out;
}
function rollingVwap(bars, window) {
  const out = new Float64Array(bars.length).fill(NaN);
  window = wholePeriod(window);
  for (let i = window - 1; i < bars.length; i++) {
    let pv = 0, vol = 0;
    for (let j = i - window + 1; j <= i; j++) { pv += bars[j].close * bars[j].volume; vol += bars[j].volume; }
    out[i] = vol > 0 ? pv / vol : NaN;
  }
  return out;
}

const cache = new WeakMap();
function indicators(bars, timeframe) {
  let byTimeframe = cache.get(bars);
  if (!byTimeframe) cache.set(bars, (byTimeframe = new Map()));
  const key = `ind:${timeframe}`;
  if (byTimeframe.has(key)) return byTimeframe.get(key);
  const close = bars.map((b) => b.close), high = bars.map((b) => b.high), low = bars.map((b) => b.low);
  const volume = bars.map((b) => b.volume), open = bars.map((b) => b.open);
  const memo = new Map();
  const series = (name, build) => { if (!memo.has(name)) memo.set(name, build()); return memo.get(name); };
  const ind = {
    open, high, low, close, volume,
    ema: (period) => series(`ema:${period}`, () => emaSeries(close, period)),
    sma: (period) => series(`sma:${period}`, () => smaSeries(close, period)),
    rsi: (period) => series(`rsi:${period}`, () => rsiSeries(close, period)),
    atr: (period) => series(`atr:${period}`, () => atrSeries(bars, period)),
    volumeAvg: (period) => series(`vol:${period}`, () => priorRolling(volume, period, average)),
    priorHigh: (period) => series(`high:${period}`, () => priorRolling(high, period, (xs) => Math.max(...xs))),
    bbLower: (period, mult) => series(`bb:${period}:${mult}`, () => {
      period = wholePeriod(period);
      const mid = smaSeries(close, period);
      const out = new Float64Array(close.length).fill(NaN);
      for (let i = period - 1; i < close.length; i++) {
        let variance = 0;
        for (let j = i - period + 1; j <= i; j++) variance += (close[j] - mid[i]) ** 2;
        out[i] = mid[i] - mult * Math.sqrt(variance / period);
      }
      return out;
    }),
    vwap: (window) => series(`vwap:${window}`, () => rollingVwap(bars, window))
  };
  byTimeframe.set(key, ind);
  return ind;
}

// ---------- registry: entry, filter and exit families ----------
const ENTRY_FUNCTIONS = {
  EMA_CROSS: (ind, i, p) => { const f = ind.ema(p.fast), s = ind.ema(p.slow); return f[i] > s[i] && f[i - 1] <= s[i - 1]; },
  SMA_CROSS: (ind, i, p) => { const f = ind.sma(p.fast), s = ind.sma(p.slow); return f[i] > s[i] && f[i - 1] <= s[i - 1]; },
  RSI_REVERSAL: (ind, i, p) => { const r = ind.rsi(p.period); return r[i] > p.level && r[i - 1] <= p.level; },
  BB_REVERSION: (ind, i, p) => { const lower = ind.bbLower(p.period, p.mult); return ind.close[i] > lower[i] && ind.close[i - 1] <= lower[i - 1]; },
  DONCHIAN_BREAKOUT: (ind, i, p) => ind.close[i] > ind.priorHigh(p.period)[i],
  PRICE_BREAKOUT: (ind, i, p) => ind.close[i] >= ind.priorHigh(p.period)[i] * 1.001 && ind.volume[i] >= p.volumeMultiple * ind.volumeAvg(20)[i],
  VWAP_DEVIATION: (ind, i, p) => { const v = ind.vwap(p.window); return ind.close[i] > v[i] * (1 - p.deviation) && ind.close[i - 1] <= v[i] * (1 - p.deviation); },
  MOMENTUM: (ind, i, p) => ind.close[i] / ind.close[i - p.lookback] - 1 >= p.threshold,
  MA_PULLBACK: (ind, i, p) => {
    const fast = ind.ema(p.fast), slow = ind.ema(p.slow);
    return fast[i] > slow[i] && ind.low[i] <= fast[i] && ind.close[i] > fast[i] && ind.close[i] > ind.open[i];
  },
  ATR_BREAKOUT: (ind, i, p) => ind.close[i] > ind.close[i - 1] + ind.atr(p.period)[i] * p.multiple
};
const FILTER_FUNCTIONS = {
  NONE: () => true,
  TREND: (ind, i) => { const fast = ind.ema(20), slow = ind.ema(50); return fast[i] > slow[i] && ind.close[i] > slow[i]; },
  RSI: (ind, i) => { const r = ind.rsi(14)[i]; return r >= 45 && r <= 70; },
  VOLATILITY: (ind, i) => ind.atr(14)[i] / ind.close[i] <= 0.03,
  VOLUME: (ind, i) => ind.volume[i] >= 1.5 * ind.volumeAvg(20)[i]
};

// Entry indices per entry family, parameter set and filter. The cache lets
// 100,000 candidates share a few hundred signal scans.
function entryIndices(bars, config, params) {
  const byTimeframe = cache.get(bars);
  const key = `sig:${config.timeframe}:${config.entry}:${config.filter}:${JSON.stringify(params)}`;
  if (byTimeframe.has(key)) return byTimeframe.get(key);
  const ind = indicators(bars, config.timeframe);
  const entryFn = ENTRY_FUNCTIONS[config.entry], filterFn = FILTER_FUNCTIONS[config.filter];
  const out = [];
  for (let i = 1; i < bars.length; i++) {
    if (entryFn(ind, i, params) && filterFn(ind, i)) out.push(i);
  }
  const indices = Int32Array.from(out);
  byTimeframe.set(key, indices);
  return indices;
}

// ---------- backtester ----------
function unitsFor(sizing, equity, price, stopRate, atrRate) {
  const cap = equity / price;
  let units;
  if (sizing === "FIXED_QTY") units = 1;
  else if (sizing === "FIXED_CASH") units = 1000 / price;
  else if (sizing === "EQUITY_PERCENT") units = cap * 0.25;
  else if (sizing === "VOL_TARGET") units = cap * Math.max(0.05, Math.min(1, 0.01 / Math.max(atrRate, 1e-6)));
  else units = cap * Math.min(1, 0.01 / Math.max(stopRate, 1e-6)); // RISK_CAPPED: 1% equity at risk
  return Math.min(units, cap);
}

// Long-only, one position at a time. Entry at the close of the signal bar with
// slippage. A stop or target inside a bar exits at the level; when both fit the
// same bar the stop wins (conservative, as the book requires).
export function evaluateConfig(bars, config, { costs = COST_MODELS.realistic, from = 0, to = bars.length, initialEquity = START_EQUITY, params, entryDelay = 0, fillAtNextOpen = false, fillJitter = 0 } = {}) {
  const entryParam = params || config.params || entryParams(config.entry, config.timeframe);
  const ind = indicators(bars, config.timeframe);
  const indices = entryIndices(bars, config, entryParam);
  const ema20 = ind.ema(20);
  const { fee, slippage } = costs;
  const exitParams = EXIT_PARAMS[config.exit];
  const trades = [];
  let equity = initialEquity, cursor = 0, i = 0;
  while (i < indices.length && indices[i] < from) i++;
  while (i < indices.length) {
    const entryIndex = indices[i];
    if (entryIndex >= to) break;
    if (entryIndex < cursor) { i++; continue; }
    // Next-open fill is the conservative default of the roadmap and Jev books:
    // a delayed fill still uses no information from after the fill bar.
    const fillIndex = entryIndex + Math.max(0, Math.floor(entryDelay) || 0) + (fillAtNextOpen ? 1 : 0);
    if (fillIndex >= to) break;
    const entryPrice = (fillAtNextOpen ? ind.open[fillIndex] : ind.close[fillIndex]) * (1 + slippage + fillJitter);
    const atrAtEntry = ind.atr(exitParams.atrPeriod || 14)[entryIndex];
    let stop = config.exit === "ATR_STOP" && Number.isFinite(atrAtEntry)
      ? entryPrice - exitParams.atrMultiple * atrAtEntry : entryPrice * (1 - config.stop);
    const target = config.exit === "TRAILING_STOP" || config.exit === "MA_EXIT" ? Infinity
      : config.exit === "ATR_STOP" || config.exit === "FIXED_TP_SL"
        ? entryPrice + exitParams.rewardRisk * (entryPrice - stop)
        : entryPrice * (1 + 2 * config.stop);
    const atrRate = Number.isFinite(atrAtEntry) ? atrAtEntry / entryPrice : config.stop;
    const units = unitsFor(config.sizing, equity, entryPrice, (entryPrice - stop) / entryPrice, atrRate);
    // Risk in euro at entry (units times the initial stop distance). The Gold
    // case studies measure every trade against this amount (R).
    const risk = units * Math.max(0, entryPrice - stop);
    let exitIndex = -1, exitPrice = NaN, reason = "";
    for (let j = fillIndex + 1; j < to; j++) {
      const bar = bars[j];
      if (config.exit === "TRAILING_STOP") stop = Math.max(stop, ind.close[j] * (1 - config.stop));
      // A gap through the stop fills at the open, not at the stop price; a gap
      // through the target fills at the open too (Gold case studies: both ways).
      if (bar.low <= stop) { exitIndex = j; exitPrice = (bar.open <= stop ? bar.open : stop) * (1 - slippage); reason = "stop"; break; }
      if (bar.high >= target) { exitIndex = j; exitPrice = (bar.open >= target ? bar.open : target) * (1 - slippage); reason = "target"; break; }
      if (config.exit === "MA_EXIT" && ind.close[j] < ema20[j]) { exitIndex = j; exitPrice = ind.close[j] * (1 - slippage); reason = "ma"; break; }
      if (config.exit === "TIME_EXIT" && j - fillIndex >= exitParams.bars) { exitIndex = j; exitPrice = ind.close[j] * (1 - slippage); reason = "time"; break; }
    }
    if (exitIndex < 0) break; // still open at the end of the range: not a closed trade
    const fees = units * entryPrice * fee + units * exitPrice * fee;
    const net = units * (exitPrice - entryPrice) - fees;
    equity += net;
    trades.push({ entryIndex: fillIndex, exitIndex, entryPrice, exitPrice, units, fees, net, reason, risk, r: risk > 0 ? net / risk : 0 });
    cursor = exitIndex + 1;
    while (i < indices.length && indices[i] < cursor) i++;
  }
  return { metrics: metricsFrom(trades, equity, initialEquity), trades };
}

// Wilson 95% interval for a win rate: fifty-four trades prove very little.
export function wilsonInterval(wins, n, z = 1.96) {
  if (!(n > 0) || !Number.isFinite(wins)) return [0, 1];
  const p = wins / n, d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function metricsFrom(trades, finalEquity, initialEquity = START_EQUITY) {
  const count = trades.length;
  const wins = trades.filter((t) => t.net > 0), losses = trades.filter((t) => t.net < 0);
  const grossWin = wins.reduce((s, t) => s + t.net, 0), grossLoss = -losses.reduce((s, t) => s + t.net, 0);
  const net = trades.reduce((s, t) => s + t.net, 0);
  let peak = initialEquity, equity = initialEquity, maxDrawdown = 0;
  for (const trade of trades) {
    equity += trade.net;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
  }
  const chunk = Math.max(1, Math.min(20, Math.floor(count / 2) || 1));
  let positiveChunks = 0, chunks = 0;
  for (let start = 0; start < count; start += chunk) {
    const sum = trades.slice(start, start + chunk).reduce((s, t) => s + t.net, 0);
    chunks++; if (sum > 0) positiveChunks++;
  }
  return {
    tradeCount: count,
    winRate: count ? wins.length / count : 0,
    netResult: net,
    netReturn: initialEquity > 0 ? finalEquity / initialEquity - 1 : 0,
    maxDrawdown,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (!count ? 0 : grossWin > 0 ? 9.99 : 0),
    expectancy: count ? net / count : 0,
    stability: chunks ? positiveChunks / chunks : 0,
    winRateInterval95: wilsonInterval(wins.length, count),
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    payoffRatio: losses.length && grossLoss > 0 ? (grossWin / wins.length) / (grossLoss / losses.length) : 0,
    breakEvenWinRate: wins.length && losses.length && grossLoss > 0 ? 1 / (1 + (grossWin / wins.length) / (grossLoss / losses.length)) : 1,
    finalEquity
  };
}

// ---------- filtering and ranking ----------
export function passesHardFilters(metrics, policy = POLICY) {
  const reasons = [];
  if (metrics.tradeCount < policy.minTrades) reasons.push("LOW_TRADE_COUNT");
  if (metrics.maxDrawdown > policy.maxDrawdown) reasons.push("HIGH_DRAWDOWN");
  if (metrics.profitFactor < policy.minProfitFactor) reasons.push("LOW_PROFIT_FACTOR");
  if (!(metrics.expectancy > 0)) reasons.push("NEGATIVE_EXPECTANCY");
  return { pass: reasons.length === 0, reasons };
}

// research_score = 0.30*OOS return + 0.25*profit factor + 0.20*expectancy
//                + 0.15*stability + 0.10*trade count, each clamped to 0..1.
export function researchScore(metrics, { oosReturn = metrics.netReturn } = {}) {
  return 0.30 * clamp01(oosReturn / 0.25) + 0.25 * clamp01((metrics.profitFactor - 1) / 2) +
    0.20 * clamp01(metrics.expectancy / (START_EQUITY * 0.005)) + 0.15 * clamp01(metrics.stability) +
    0.10 * clamp01(metrics.tradeCount / 200);
}

// ---------- validation ----------
export function walkForward(bars, config, { folds = 3, costs = COST_MODELS.realistic } = {}) {
  const size = Math.floor(bars.length / (folds + 1));
  const result = [];
  for (let fold = 1; fold <= folds; fold++) {
    const from = fold * size, to = fold === folds ? bars.length : (fold + 1) * size;
    const { metrics } = evaluateConfig(bars, config, { costs, from, to });
    result.push({ fold, from, to, metrics });
  }
  return result;
}

// Neighbouring parameter regions: a stable edge survives small changes, a spike
// does not.
export function parameterSensitivity(bars, config, { costs = COST_MODELS.realistic, adjustments = [0.9, 1.1] } = {}) {
  const base = config.params || entryParams(config.entry, config.timeframe);
  const numeric = Object.keys(base).filter((key) => key !== "window");
  let tested = 0, positive = 0;
  for (const key of numeric) for (const adjust of adjustments) {
    const raw = base[key] * adjust;
    const value = Number.isInteger(base[key]) && base[key] >= 5 ? Math.max(1, Math.round(raw)) : Math.max(0.0001, Math.round(raw * 1e4) / 1e4);
    const { metrics } = evaluateConfig(bars, config, { costs, params: { ...base, [key]: value } });
    tested++; if (metrics.netResult > 0) positive++;
  }
  return { tested, positive, score: tested ? positive / tested : 1 };
}

// Robustness checks from the prop-firm and Bank Nifty guides: one assumption
// changes at a time (more slippage, a later fill) and the result must not flip.
export function robustness(bars, config, { costs = COST_MODELS.realistic, from = 0, to = bars.length } = {}) {
  const base = evaluateConfig(bars, config, { costs, from, to });
  const variants = [
    { test: "slippage_x1.5", costs: { fee: costs.fee, slippage: costs.slippage * 1.5 } },
    { test: "slippage_x2", costs: { fee: costs.fee, slippage: costs.slippage * 2 } },
    { test: "entry_delay_1_bar", entryDelay: 1 },
    { test: "entry_delay_2_bars", entryDelay: 2 },
    { test: "next_bar_open", fillAtNextOpen: true }
  ];
  const tests = variants.map((variant) => {
    const { metrics } = evaluateConfig(bars, config, { costs: variant.costs || costs, entryDelay: variant.entryDelay || 0, fillAtNextOpen: variant.fillAtNextOpen === true, from, to });
    return { test: variant.test, tradeCount: metrics.tradeCount, netReturn: metrics.netReturn, positive: metrics.netReturn > 0 };
  });
  // Drop the best 5% of trades: profit that only rests on a few lucky trades is
  // not robust.
  tests.push({ test: "drop_best_5pct", tradeCount: base.metrics.tradeCount, netReturn: dropBestTrades(base.trades, 0.05).netReturn, positive: dropBestTrades(base.trades, 0.05).netReturn > 0 });
  return tests;
}

// Fragility check from The Ultimate Self-Improving Trading Bot: perturb the fill
// price five times around the modelled price and require at least four of the
// five results to stay positive.
export function fragility(bars, config, { costs = COST_MODELS.realistic, from = 0, to = bars.length, jitters = [-0.0005, -0.00025, 0, 0.00025, 0.0005] } = {}) {
  const returns = jitters.map((jitter) => evaluateConfig(bars, config, { costs, from, to, fillJitter: jitter }).metrics.netReturn);
  const positive = returns.filter((value) => value > 0).length;
  return { tested: jitters.length, positive, pass: positive >= Math.max(1, Math.ceil(jitters.length * 0.8)) };
}

// Look-ahead nudge from the Self-Improving Bot and the ML pipeline books: change
// the price of one bar and check that every trade which closed before that bar
// stays byte-for-byte the same. A causal engine can only act on the changed bar.
export function lookaheadNudge(bars, config, { costs = COST_MODELS.realistic } = {}) {
  if (bars.length < 40) return { cuts: 0, checked: 0, identical: true };
  const base = evaluateConfig(bars, config, { costs }).trades;
  const cuts = [Math.floor(bars.length * 0.4), Math.floor(bars.length * 0.7)];
  let checked = 0, identical = true;
  for (const cut of cuts) {
    const nudged = bars.map((bar, index) => (index === cut
      ? { ...bar, close: bar.close * 1.05, high: Math.max(bar.high, bar.close * 1.05), low: Math.min(bar.low, bar.close * 1.05) }
      : bar));
    const changed = evaluateConfig(nudged, config, { costs }).trades;
    const before = base.filter((trade) => trade.exitIndex < cut), after = changed.filter((trade) => trade.exitIndex < cut);
    checked += before.length;
    if (before.length !== after.length) { identical = false; continue; }
    for (let i = 0; i < before.length; i++) {
      const a = before[i], b = after[i];
      if (a.entryIndex !== b.entryIndex || a.exitIndex !== b.exitIndex || Math.abs(a.entryPrice - b.entryPrice) > 1e-12 || Math.abs(a.exitPrice - b.exitPrice) > 1e-12 || Math.abs(a.net - b.net) > 1e-9) { identical = false; break; }
    }
  }
  return { cuts: cuts.length, checked, identical };
}

// Net result without the best `fraction` of trades (default 5%).
export function dropBestTrades(trades, fraction = 0.05, initialEquity = START_EQUITY) {
  const sorted = [...trades].sort((a, b) => a.net - b.net);
  const drop = Math.floor(sorted.length * fraction);
  const kept = drop > 0 ? sorted.slice(0, sorted.length - drop) : sorted;
  const netResult = kept.reduce((sum, trade) => sum + trade.net, 0);
  return { dropped: sorted.length - kept.length, kept: kept.length, netResult, netReturn: initialEquity > 0 ? netResult / initialEquity : 0 };
}

// Bootstrap Monte Carlo: resample trade returns WITH replacement. Shuffling
// keeps every trade once; bootstrapping also shows the spread of a smaller or
// luckier sample (95th percentile drawdown, chance of ending below start).
export function bootstrapMonteCarlo(tradeReturns, { runs = 5000, seed = 42, initialEquity = START_EQUITY } = {}) {
  if (!tradeReturns.length) return { runs: 0, seed, p05: initialEquity, p50: initialEquity, p95: initialEquity, worstDrawdown95: 0, worstLossStreak95: 0, probabilityBelowStart: 0 };
  const random = mulberry32(seed);
  const endings = [], drawdowns = [], streaks = [];
  const n = tradeReturns.length;
  for (let run = 0; run < runs; run++) {
    let equity = initialEquity, peak = initialEquity, maxDrawdown = 0, streak = 0, worstStreak = 0;
    for (let k = 0; k < n; k++) {
      const value = tradeReturns[Math.floor(random() * n)];
      equity *= 1 + value;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
      streak = value < 0 ? streak + 1 : 0;
      worstStreak = Math.max(worstStreak, streak);
    }
    endings.push(equity); drawdowns.push(maxDrawdown); streaks.push(worstStreak);
  }
  const quantile = (values, q) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]; };
  return {
    runs, seed, p05: quantile(endings, 0.05), p50: quantile(endings, 0.5), p95: quantile(endings, 0.95),
    worstDrawdown95: quantile(drawdowns, 0.95), worstLossStreak95: quantile(streaks, 0.95),
    probabilityBelowStart: endings.filter((value) => value < initialEquity).length / runs
  };
}

// Regime split with causal features only: trend (close vs EMA200) and an
// expanding volatility percentile that needs at least 120 earlier values.
const regimeCache = new WeakMap();
function regimeContext(bars) {
  if (regimeCache.has(bars)) return regimeCache.get(bars);
  const closes = bars.map((bar) => bar.close);
  const ema200 = emaSeries(closes, 200);
  const logReturns = closes.map((close, i) => (i ? Math.log(close / closes[i - 1]) : NaN));
  const vol20 = new Float64Array(bars.length).fill(NaN);
  for (let i = 20; i < bars.length; i++) {
    let sum = 0, squares = 0;
    for (let j = i - 19; j <= i; j++) { sum += logReturns[j]; squares += logReturns[j] ** 2; }
    const mean = sum / 20;
    vol20[i] = Math.sqrt(Math.max(0, squares / 20 - mean * mean));
  }
  const rank = new Float64Array(bars.length).fill(NaN);
  for (let i = 21; i < bars.length; i++) {
    if (!Number.isFinite(vol20[i])) continue;
    let seen = 0, less = 0;
    for (let j = 21; j < i; j++) { if (Number.isFinite(vol20[j])) { seen++; if (vol20[j] <= vol20[i]) less++; } }
    if (seen >= 120) rank[i] = less / seen;
  }
  const context = { closes, ema200, rank };
  regimeCache.set(bars, context);
  return context;
}
export function regimeReport(bars, trades) {
  const { closes, ema200, rank } = regimeContext(bars);
  const regimes = {};
  const add = (name, net) => {
    const row = regimes[name] ||= { tradeCount: 0, wins: 0, netResult: 0 };
    row.tradeCount++; row.netResult += net; if (net > 0) row.wins++;
  };
  for (const trade of trades) {
    const i = trade.entryIndex;
    if (!Number.isFinite(ema200[i]) || !Number.isFinite(rank[i])) continue;
    const trend = closes[i] > ema200[i] ? "trend_up" : "trend_down";
    const volatility = rank[i] > 0.8 ? "high_vol" : rank[i] < 0.2 ? "low_vol" : "mid_vol";
    add(trend, trade.net); add(volatility, trade.net); add(`${trend}:${volatility}`, trade.net);
  }
  for (const row of Object.values(regimes)) {
    row.winRate = row.tradeCount ? row.wins / row.tradeCount : 0;
    row.netReturn = row.netResult / START_EQUITY;
  }
  return regimes;
}

// ---------- Monte Carlo trade-order test (seeded, reproducible) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function monteCarlo(tradeReturns, { runs = 5000, seed = 42, initialEquity = START_EQUITY } = {}) {
  if (!tradeReturns.length) return { runs: 0, p05: initialEquity, p50: initialEquity, p95: initialEquity, worstDrawdown95: 0, worstLossStreak95: 0 };
  const random = mulberry32(seed);
  const endings = [], drawdowns = [], streaks = [];
  const order = tradeReturns.map((_, i) => i);
  for (let run = 0; run < runs; run++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    let equity = initialEquity, peak = initialEquity, maxDrawdown = 0, streak = 0, worstStreak = 0;
    for (const index of order) {
      equity *= 1 + tradeReturns[index];
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
      streak = tradeReturns[index] < 0 ? streak + 1 : 0;
      worstStreak = Math.max(worstStreak, streak);
    }
    endings.push(equity); drawdowns.push(maxDrawdown); streaks.push(worstStreak);
  }
  const quantile = (xs, q) => { const sorted = [...xs].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]; };
  return {
    runs, seed, p05: quantile(endings, 0.05), p50: quantile(endings, 0.5), p95: quantile(endings, 0.95),
    worstDrawdown95: quantile(drawdowns, 0.95), worstLossStreak95: quantile(streaks, 0.95)
  };
}

// Deterministic gate that stands in for the optional AI routing layer. A KEEP
// can never override a failed numeric check, exactly as the book requires.
// Buy-and-hold benchmark over the same window: the test period starts at the
// open of the first bar and ends at the close of the last bar.
export function buyAndHoldReturn(bars, from = 0, to = bars.length) {
  if (!bars.length || to - from < 2) return 0;
  const first = bars[Math.max(0, from)], last = bars[Math.min(bars.length - 1, to - 1)];
  return first.open > 0 ? last.close / first.open - 1 : 0;
}

export function classify(input, policy = POLICY) {
  const { inSample, outOfSample, stress, sensitivity, robustness: robust, bootstrap, luck, fragility: fillFragility, lookahead, card } = input;
  const reasons = [];
  if (!inSample || inSample.tradeCount < policy.minTrades) reasons.push("LOW_TRADE_COUNT");
  if (!inSample || inSample.maxDrawdown > policy.maxDrawdown) reasons.push("HIGH_DRAWDOWN");
  if (!inSample || inSample.profitFactor < policy.minProfitFactor) reasons.push("LOW_PROFIT_FACTOR");
  if (!inSample || !(inSample.expectancy > 0)) reasons.push("NEGATIVE_EXPECTANCY");
  if (!outOfSample || outOfSample.tradeCount < policy.minOosTrades) reasons.push("LOW_OOS_TRADES");
  if (!outOfSample || outOfSample.profitFactor < policy.minOosProfitFactor) reasons.push("WEAK_OOS");
  if (!outOfSample || !(outOfSample.netReturn > policy.minOosReturn)) reasons.push("NEGATIVE_OOS_RETURN");
  if (!stress || !(stress.netReturn > 0)) reasons.push("HIGH_COST_SENSITIVITY");
  if (bootstrap && !(bootstrap.p05 > START_EQUITY)) reasons.push("NEGATIVE_BOOTSTRAP_P05");
  if (lookahead && lookahead.checked > 0 && !lookahead.identical) reasons.push("LOOKAHEAD_DETECTED");
  if (reasons.length) return { decision: "REJECT", reasons };
  if (!sensitivity || sensitivity.tested === 0) return { decision: "REVIEW", reasons: ["PARAMETER_SENSITIVITY_UNTESTED"] };
  if (sensitivity.score < policy.minSensitivity) return { decision: "REVIEW", reasons: ["PARAMETER_FRAGILITY"] };
  if (robust && robust.some((test) => !test.positive)) return { decision: "REVIEW", reasons: ["FRAGILE_UNDER_SLIPPAGE_OR_DELAY"] };
  if (fillFragility && !fillFragility.pass) return { decision: "REVIEW", reasons: ["FRAGILE_FILL_JITTER"] };
  if (card && !card.ok) return { decision: "REVIEW", reasons: ["RULE_CARD_INVALID"] };
  if (bootstrap && bootstrap.worstDrawdown95 > policy.maxDrawdown) return { decision: "REVIEW", reasons: ["HIGH_BOOTSTRAP_DRAWDOWN"] };
  // Luck bar from the experiment journal: the best Sharpe expected from this
  // many attempts with no skill at all. Below it, a result is not yet evidence.
  if (luck && !(luck.sharpeAnnual > luck.luckBar)) return { decision: "REVIEW", reasons: ["BELOW_LUCK_BAR"] };
  return { decision: "KEEP", reasons: [] };
}

// One representative per (entry, exit) family pair keeps the finalist list
// readable instead of ten near-identical neighbours.
export function dedupeFinalists(finalists, max = 30) {
  const seen = new Set(), out = [];
  for (const row of [...finalists].sort((a, b) => b.score - a.score)) {
    const key = `${row.config.entry}:${row.config.exit}`;
    if (seen.has(key)) continue;
    seen.add(key); out.push(row);
    if (out.length >= max) break;
  }
  return out;
}

export { ENTRY_FUNCTIONS, FILTER_FUNCTIONS, indicators as strategyIndicators };
