// Volatiliteitsrem: pauzeert nieuwe échte instappen bij een plotselinge sprong
// in de 5m-volatiliteit of in BTC. De rem wordt eerst in papier getest: elke
// keer dat de rem een paperinstap zou hebben tegengehouden, wordt de koers na
// 1 en 4 uur gemeten. Alleen met LIVE_VOLATILITY_BRAKE=1 blokkeert de rem live.
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 3) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const positive = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const HOUR = 3600000;
const MAX_ITEMS = 20;

export function volatilityConfig(env = process.env) {
  const ratio = Number(env.VOLATILITY_ATR_RATIO);
  const btc = Number(env.VOLATILITY_BTC_MOVE_PCT);
  const cap = Number(env.VOLATILITY_ATR_PCT);
  return {
    liveEnabled: ["1", "true"].includes(String(env.LIVE_VOLATILITY_BRAKE || "").trim().toLowerCase()),
    atrRatioLimit: isNum(ratio) && ratio > 0 ? ratio : 2,
    btcMovePctLimit: isNum(btc) && btc > 0 ? btc : 2.5,
    atrPctCap: isNum(cap) && cap > 0 ? cap : 1.5
  };
}

function parts(candle) {
  if (Array.isArray(candle)) {
    const [timestamp, open, high, low, close] = candle.map(Number);
    return [timestamp, open, high, low, close].every(Number.isFinite) ? { timestamp, open, high, low, close } : null;
  }
  if (!candle || typeof candle !== "object") return null;
  const timestamp = Number(candle.timestamp ?? candle.t ?? candle[0]);
  const open = Number(candle.open ?? candle.o);
  const high = Number(candle.high ?? candle.h);
  const low = Number(candle.low ?? candle.l);
  const close = Number(candle.close ?? candle.c);
  if (![timestamp, high, low, close].every(Number.isFinite) || !(high > 0 && low > 0 && close > 0)) return null;
  return { timestamp, open: Number.isFinite(open) ? open : close, high, low, close };
}

function trueRanges(candles) {
  const list = (Array.isArray(candles) ? candles : []).map(parts).filter(Boolean)
    .sort((a, b) => a.timestamp - b.timestamp);
  const ranges = [];
  for (let index = 1; index < list.length; index++) {
    const current = list[index], previous = list[index - 1];
    ranges.push(Math.max(current.high - current.low, Math.abs(current.high - previous.close), Math.abs(current.low - previous.close)));
  }
  return { list, ranges };
}

export function atrPctFromCandles(candles, period = 14) {
  const { list, ranges } = trueRanges(candles);
  const size = Math.max(1, Math.floor(Number(period) || 14));
  if (list.length < size + 1 || ranges.length < size) return null;
  const last = list[list.length - 1];
  const recent = ranges.slice(-size);
  const atr = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  return (atr / last.close) * 100;
}

export function volatilityState({ candles = [], btcCandles = [], env = process.env } = {}) {
  const config = volatilityConfig(env);
  const { list, ranges } = trueRanges(candles);
  const period = 14;
  const notes = [];
  let atrPct = null, baselineAtrPct = null, ratio = null;
  if (list.length >= period + 2 && ranges.length >= period) {
    atrPct = (ranges.slice(-period).reduce((sum, value) => sum + value, 0) / period) / list[list.length - 1].close * 100;
    const prior = ranges.slice(-(2 * period), -period);
    if (prior.length === period) {
      const baselineClose = list[list.length - 1 - period]?.close || list[list.length - 1].close;
      baselineAtrPct = (prior.reduce((sum, value) => sum + value, 0) / prior.length) / baselineClose * 100;
      ratio = baselineAtrPct > 0 ? atrPct / baselineAtrPct : null;
    }
  } else notes.push("onvoldoende_kaarsen");
  const btcList = (Array.isArray(btcCandles) ? btcCandles : []).map(parts).filter(Boolean).sort((a, b) => a.timestamp - b.timestamp);
  const btcMovePct = btcList.length >= 2 ? (btcList[btcList.length - 1].close / btcList[btcList.length - 2].close - 1) * 100 : null;
  const reasons = [];
  if (ratio !== null && ratio >= config.atrRatioLimit) reasons.push(`atr_ratio_${round(ratio, 2)}`);
  if (atrPct !== null && atrPct >= config.atrPctCap) reasons.push(`atr_hoog_${round(atrPct, 2)}`);
  if (btcMovePct !== null && Math.abs(btcMovePct) >= config.btcMovePctLimit) reasons.push(`btc_sprong_${round(btcMovePct, 2)}`);
  const available = atrPct !== null || btcMovePct !== null;
  const spike = reasons.length > 0;
  return {
    available, spike, reasons, liveEnabled: config.liveEnabled,
    checks: { atrPct: round(atrPct), baselineAtrPct: round(baselineAtrPct), atrRatio: round(ratio, 2), btcMovePct: round(btcMovePct, 2),
      limits: { atrRatio: config.atrRatioLimit, atrPct: config.atrPctCap, btcMovePct: config.btcMovePctLimit } },
    note: !available ? "Te weinig kaarsen voor de volatiliteitsrem; de rem blokkeert niet."
      : spike ? `Volatiliteitssprong: ${reasons.join(", ")}.` : "Volatiliteit is normaal."
  };
}

const maybeNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export function normalizeVolatilityBrake(value) {
  const source = value && typeof value === "object" ? value : {};
  const count = (raw) => Math.max(0, Math.floor(Number(raw) || 0));
  const items = (Array.isArray(source.items) ? source.items : []).map((item) => {
    if (!item || typeof item !== "object" || !isNum(Number(item.at)) || !(Number(item.price) > 0) || !item.symbol) return null;
    const horizons = item.horizons && typeof item.horizons === "object" ? item.horizons : {};
    return { signature: String(item.signature || `${item.symbol}|${item.at}`), symbol: String(item.symbol).toUpperCase(),
      at: Number(item.at), price: Number(item.price), reasons: Array.isArray(item.reasons) ? item.reasons.map(String).slice(0, 4) : [],
      horizons: { "1h": maybeNumber(horizons["1h"]), "4h": maybeNumber(horizons["4h"]) },
      verdict: ["voorkomen", "gemist", "onbeslist"].includes(item.verdict) ? item.verdict : null };
  }).filter(Boolean).slice(-MAX_ITEMS);
  return {
    version: 1, updatedAt: isNum(Number(source.updatedAt)) ? Number(source.updatedAt) : null,
    checks: count(source.checks), spikes: count(source.spikes), wouldBlocked: count(source.wouldBlocked),
    resolved: count(source.resolved), avoided: count(source.avoided), missed: count(source.missed),
    lastAt: isNum(Number(source.lastAt)) ? Number(source.lastAt) : null,
    lastReasons: Array.isArray(source.lastReasons) ? source.lastReasons.map(String).slice(0, 4) : [],
    items
  };
}

function quotePrice(quote) {
  return positive(quote?.ask) ?? positive(quote?.mid) ?? positive(quote?.bid) ?? positive(quote?.price);
}

// Werkt de papermeting bij. Een nieuwe paperinstap tijdens een sprong wordt
// één keer vastgelegd; daarna wordt de koers na 1 en 4 uur gemeten, netto na
// 0,5% retourkosten. Een daling betekent voorkomen verlies.
export function updateVolatilityBrake(previous, { market = null, state = null, now = Date.now(), env = process.env } = {}) {
  const base = normalizeVolatilityBrake(previous);
  const focus = state?.position?.symbol || state?.pending?.symbol || null;
  if (!focus) return { volatilityBrake: base, changed: false, state: volatilityState({ env }) };
  const tracked = market?.tracked?.[focus] || null;
  const candles = tracked?.candles || market?.candles || [];
  const btcCandles = market?.tracked?.BTC?.candles || [];
  const current = volatilityState({ candles, btcCandles, env });
  const next = { ...base, checks: base.checks + 1, updatedAt: now, lastAt: now, lastReasons: current.reasons };
  let changed = true;
  if (current.spike) next.spikes += 1;

  const anchor = state?.position ? Number(state.position.openedAt) : Number(state.pending?.publishedAt);
  const fresh = isNum(anchor) && anchor > 0 && now >= anchor && now - anchor <= 6 * 60000;
  const signature = `${focus}|${isNum(anchor) ? anchor : 0}`;
  if (current.spike && fresh && !next.items.some((item) => item.signature === signature)) {
    const price = quotePrice(market?.quotes?.[focus]);
    if (price) {
      next.items = [...next.items, { signature, symbol: focus, at: now, price, reasons: current.reasons,
        horizons: { "1h": null, "4h": null }, verdict: null }].slice(-MAX_ITEMS);
      next.wouldBlocked += 1;
    }
  }

  let resolvedCount = 0, avoided = 0, missed = 0;
  next.items = next.items.map((item) => {
    const priceNow = quotePrice(market?.quotes?.[item.symbol]);
    if (!priceNow) return item;
    const elapsed = now - item.at;
    const horizons = { ...item.horizons };
    let touched = false;
    if (elapsed >= HOUR && horizons["1h"] === null) {
      horizons["1h"] = round((priceNow / item.price - 1) * 100 - 0.5, 3);
      touched = true;
    }
    if (elapsed >= 4 * HOUR && horizons["4h"] === null) {
      horizons["4h"] = round((priceNow / item.price - 1) * 100 - 0.5, 3);
      touched = true;
    }
    let verdict = item.verdict;
    if (!verdict && horizons["4h"] !== null) {
      const move = horizons["4h"];
      verdict = move < -0.1 ? "voorkomen" : move > 0.1 ? "gemist" : "onbeslist";
      resolvedCount += 1;
      if (verdict === "voorkomen") avoided += 1;
      if (verdict === "gemist") missed += 1;
      touched = true;
    }
    return touched ? { ...item, horizons, verdict } : item;
  });
  if (resolvedCount) {
    next.resolved += resolvedCount; next.avoided += avoided; next.missed += missed;
  }
  return { volatilityBrake: next, changed, state: current };
}

export function summarizeVolatilityBrake(value) {
  const base = normalizeVolatilityBrake(value);
  const recent = [...base.items].reverse().slice(0, 10).map((item) => ({ ...item }));
  return {
    checks: base.checks, spikes: base.spikes, wouldBlocked: base.wouldBlocked,
    resolved: base.resolved, avoided: base.avoided, missed: base.missed,
    lastAt: base.lastAt, lastReasons: base.lastReasons, items: recent,
    liveEnabled: volatilityConfig(process.env).liveEnabled,
    note: "Paperproef van de volatiliteitsrem; blokkeert live pas met LIVE_VOLATILITY_BRAKE=1. Een sprong in 5m-ATR of BTC pauzeert nieuwe instappen; verkopen worden nooit geblokkeerd."
  };
}
