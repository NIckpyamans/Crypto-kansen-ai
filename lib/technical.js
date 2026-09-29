function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function normalizeCandles(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      timestamp: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5])
    }))
    .filter((row) => Object.values(row).every(Number.isFinite))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function ema(values, period) {
  if (values.length < period) return null;
  const multiplier = 2 / (period + 1);
  let value = average(values.slice(0, period));
  for (const current of values.slice(period)) value = current * multiplier + value * (1 - multiplier);
  return value;
}

export function rsi(values, period = 14) {
  if (values.length <= period) return null;
  const changes = values.slice(1).map((value, index) => value - values[index]);
  let gains = average(changes.slice(-period).map((value) => Math.max(value, 0)));
  let losses = average(changes.slice(-period).map((value) => Math.max(-value, 0)));
  if (losses === 0) return 100;
  return 100 - 100 / (1 + gains / losses);
}

export function summarizeTimeFrame(rows, options = {}) {
  const { now, intervalMs } = options;
  const candles = normalizeCandles(rows).filter((row) => !now || !intervalMs || row.timestamp + intervalMs <= now);
  const closes = candles.map((row) => row.close);
  const latest = candles.at(-1);
  if (!latest || candles.length < 50) return { available: false, reason: "insufficient_candles", count: candles.length,
    closedAt: latest ? latest.timestamp + (intervalMs || 0) : null };
  if (now && intervalMs && now - (latest.timestamp + intervalMs) > intervalMs + 90000) {
    return { available: false, reason: "stale_candles", closedAt: latest.timestamp + intervalMs };
  }
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const momentumRsi = rsi(closes);
  const comparison = candles.slice(-21, -1);
  const resistance = Math.max(...comparison.map((row) => row.high));
  const support = Math.min(...comparison.map((row) => row.low));
  const recentVolume = latest.volume;
  const baselineVolume = average(comparison.map((row) => row.volume));
  const volumeRatio = baselineVolume > 0 ? recentVolume / baselineVolume : 0;
  return {
    available: true,
    count: candles.length,
    closedAt: latest.timestamp + (intervalMs || 0),
    close: latest.close,
    ema20,
    ema50,
    rsi: momentumRsi,
    support,
    resistance,
    volumeRatio,
    bullish: latest.close > ema20 && ema20 > ema50 && momentumRsi >= 50 && momentumRsi <= 72,
    breakout: latest.close >= resistance * 1.001,
    retest: comparison.some((c, i) => i >= 17 && c.close > Math.max(...candles.slice(-41, -21).map(r => r.high)) * 1.001) &&
      latest.low <= Math.max(...candles.slice(-41, -21).map(r => r.high)) * 1.003 &&
      latest.close >= Math.max(...candles.slice(-41, -21).map(r => r.high)) &&
      latest.close <= Math.max(...candles.slice(-41, -21).map(r => r.high)) * 1.012
  };
}

export function confirmTechnicalSetup(frames) {
  const now = frames.now || Date.now();
  const oneHour = summarizeTechnical(frames.oneHour, { now, intervalMs: 3600000 });
  const fourHour = summarizeTechnical(frames.fourHour, { now, intervalMs: 4 * 3600000 });
  const oneDay = summarizeTechnical(frames.oneDay, { now, intervalMs: 24 * 3600000 });
  const fiveMinute = summarizeTechnical(frames.fiveMinute, { now, intervalMs: 300000 });
  const fifteenMinute = summarizeTechnical(frames.fifteenMinute, { now, intervalMs: 900000 });
  const available = fiveMinute.available && fifteenMinute.available && oneHour.available && fourHour.available && oneDay.available;
  const aligned = available && fiveMinute.bullish && fifteenMinute.bullish && oneHour.close > oneHour.ema20 && fourHour.close > fourHour.ema20 && oneDay.close > oneDay.ema20;
  const structure = available && (fiveMinute.breakout || fiveMinute.retest) && (fifteenMinute.breakout || fifteenMinute.retest);
  const volumeConfirmed = available && Math.max(fiveMinute.volumeRatio, fifteenMinute.volumeRatio) >= 1.5;
  return { available, aligned, structure, volumeConfirmed, fiveMinute, fifteenMinute, oneHour, fourHour, oneDay };
}

function summarizeTechnical(rows, options) {
  return summarizeTimeFrame(rows, options);
}
