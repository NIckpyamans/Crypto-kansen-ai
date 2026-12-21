// Trade mathematics from "The Hidden Math Behind Algo Trading" (Arwaz Az) and
// the case-study numbers of "Gold Algo Trading": measure every trade in R (the
// amount risked from entry to stop), not in euro. Pure functions, no state and
// no network. Research only: nothing here places an order.
export const DAY_MS = 86400000;
const round4 = (value) => (Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : null);

// Abramowitz-Stegun 7.1.26 error function (absolute error below 1.5e-7).
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - poly * Math.exp(-x * x));
}
export function normalCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }

// Acklam's inverse normal distribution (relative error below 1.15e-9).
export function normalInv(p) {
  if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const low = 0.02425, high = 1 - low;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > high) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
function sampleSd(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1));
}

// Break-even win rate for a payoff ratio (average win / average loss) and a
// round-trip cost expressed in R: p* = (1 + c) / (payoff + 1).
export function breakevenWinRate(rewardRisk, costR = 0) {
  if (!(rewardRisk > 0)) return 1;
  return Math.min(1, Math.max(0, (1 + costR) / (rewardRisk + 1)));
}
export function breakevenRewardRisk(winRate) {
  return winRate > 0 && winRate < 1 ? (1 - winRate) / winRate : Infinity;
}
export function expectancyR(winRate, winR, lossR, costR = 0) {
  return winRate * winR - (1 - winRate) * lossR - costR;
}

// Trades needed so the measured mean R is positive at the one-sided 5% level
// with 80% power: n = ((z + z_b) * sd / E)^2.
export function tradesNeeded(expectancy, sd, { z = 1.6449, power = 0.8 } = {}) {
  if (!(expectancy > 0) || !(sd > 0)) return null;
  const zb = normalInv(Math.min(0.999999, Math.max(0.5, power)));
  return Math.ceil(((z + zb) * sd / expectancy) ** 2);
}

export function tStat(returns) {
  if (returns.length < 2) return 0;
  const sd = sampleSd(returns);
  return sd > 0 ? mean(returns) / (sd / Math.sqrt(returns.length)) : 0;
}

// 95% interval of the mean by bootstrap (2.5th and 97.5th percentile).
export function bootstrapMeanCI(returns, { runs = 5000, seed = 42, level = 0.95 } = {}) {
  if (!returns.length) return [0, 0];
  const random = mulberry32(seed), n = returns.length, means = [];
  for (let run = 0; run < runs; run++) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += returns[Math.floor(random() * n)];
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  const at = (q) => means[Math.min(means.length - 1, Math.max(0, Math.floor(q * means.length)))];
  return [at(tail), at(1 - tail)];
}

// Sign-flip p-value: flip the sign of each trade at random and count how often
// the mean is at least as good as the observed mean.
export function signFlipPValue(returns, { runs = 5000, seed = 42 } = {}) {
  if (!returns.length) return 1;
  const random = mulberry32(seed), observed = mean(returns);
  let atLeast = 0;
  for (let run = 0; run < runs; run++) {
    let sum = 0;
    for (const value of returns) sum += random() < 0.5 ? -value : value;
    if (sum / returns.length >= observed) atLeast++;
  }
  return atLeast / runs;
}

// Adjustment coefficient theta for risk of ruin, solved by bisection on
// p*e^(-theta*W) + (1-p)*e^(theta*L) = 1. It exists only with a positive edge.
export function adjustmentCoefficient({ winRate, winR = 1, lossR = 1 } = {}) {
  if (!(winRate > 0 && winRate < 1) || !(winR > 0) || !(lossR > 0)) return 0;
  const f = (theta) => winRate * Math.exp(-theta * winR) + (1 - winRate) * Math.exp(theta * lossR) - 1;
  if (!(winRate * winR > (1 - winRate) * lossR)) return 0;
  let hi = 1;
  while (f(hi) < 0 && hi < 1e6) hi *= 2;
  let lo = 1e-12;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) < 0) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
// Upper bound on the chance of ever falling D R below the start: e^(-theta*D).
export function ruinProbability(theta, depthR) {
  return theta > 0 ? Math.exp(-theta * depthR) : 1;
}
// Cushion in R that keeps the chance of ruin at or below alpha.
export function cushionForRuin(theta, alpha = 0.01) {
  return theta > 0 && alpha > 0 && alpha < 1 ? Math.log(1 / alpha) / theta : Infinity;
}

// Full-Kelly fraction: f* = p - (1 - p) / b. The books advise a quarter to a
// half of this; full Kelly is a drawdown decision, not a target.
export function kellyFraction({ winRate, rewardRisk }) {
  if (!(winRate > 0 && winRate < 1) || !(rewardRisk > 0)) return 0;
  return Math.max(0, winRate - (1 - winRate) / rewardRisk);
}
export function fractionalKelly(fraction, part) { return fraction * part; }
export function volatilityDrag(meanReturn, sd) { return meanReturn - sd * sd / 2; }

// Standard error of a Sharpe ratio and years until it is two standard errors
// above zero: 4/SR^2 + 2 (SR 1.0 needs six years).
export function sharpeSe(sr, n) {
  return n > 0 ? Math.sqrt((1 + sr * sr / 2) / n) : Infinity;
}
export function yearsToSignificance(srAnnual) {
  return srAnnual > 0 ? 4 / (srAnnual * srAnnual) + 2 : Infinity;
}
// Expected best annual Sharpe from N trials with no skill at all: sqrt(2 ln N).
export function expectedMaxSharpe(trials) {
  return trials > 1 ? Math.sqrt(2 * Math.log(trials)) : 0;
}
// Luck threshold of the Strategy Research Engine book: the expected best Sharpe
// plus a safety margin z (2.0), divided by the square root of the years of data
// T. More attempts raise the bar; more data lowers it.
export function luckThreshold(trials, years, { z = 2 } = {}) {
  const attempts = Math.max(2, trials);
  const span = Math.max(1e-9, years);
  return (Math.sqrt(2 * Math.log(attempts)) + z) / Math.sqrt(span);
}
// Downside deviation ratio of per-trade returns (Sortino over the mean).
export function sortino(returns) {
  if (!returns.length) return 0;
  const downside = Math.sqrt(mean(returns.map((value) => Math.min(0, value) ** 2)));
  return downside > 0 ? mean(returns) / downside : 0;
}

// Probabilistic Sharpe Ratio: chance that the true Sharpe is above sr0.
export function psr(sr, sr0, n, skew = 0, kurt = 3) {
  if (!(n > 1)) return 0;
  const variance = 1 - skew * sr + ((kurt - 1) / 4) * sr * sr;
  if (!(variance > 0)) return 0;
  return normalCdf(((sr - sr0) * Math.sqrt(n - 1)) / Math.sqrt(variance));
}
// Deflated Sharpe Ratio: PSR against the benchmark that the best of `trials`
// searches reaches by luck. srSd is the spread of Sharpe across trials; when
// unknown, the null standard error 1/sqrt(n) is used.
export function dsr(sr, n, { trials = 1, srSd, skew = 0, kurt = 3 } = {}) {
  if (!(n > 1)) return 0;
  const sd = srSd ?? 1 / Math.sqrt(n);
  const count = Math.max(1, Math.floor(trials));
  const gamma = 0.5772156649;
  const sr0 = count > 1
    ? sd * ((1 - gamma) * normalInv(1 - 1 / count) + gamma * normalInv(1 - 1 / (count * Math.E)))
    : 0;
  return psr(sr, sr0, n, skew, kurt);
}

// Annualised Sharpe from per-trade returns and the number of trades per year.
export function annualSharpe(returns, tradesPerYear) {
  const sd = sampleSd(returns);
  if (!returns.length || !(sd > 0) || !(tradesPerYear > 0)) return 0;
  return (mean(returns) / sd) * Math.sqrt(tradesPerYear);
}

// R multiples of closed trades (net result divided by the risk taken).
export function tradeR(trades) {
  return trades.map((trade) => (Number.isFinite(trade.risk) && trade.risk > 0 ? trade.net / trade.risk : 0));
}
export function longestLossRun(returns) {
  let run = 0, worst = 0;
  for (const value of returns) { run = value < 0 ? run + 1 : 0; worst = Math.max(worst, run); }
  return worst;
}

// "How sure?" block for one set of closed trades. Costs are shown in R next to
// the net expectation so the reader sees how much of the edge fees eat.
export function rAudit(trades) {
  const rows = trades.filter((trade) => Number.isFinite(trade.risk) && trade.risk > 0);
  const r = tradeR(rows), n = r.length;
  if (!n) return { tradeCount: 0 };
  const wins = r.filter((x) => x > 0), losses = r.filter((x) => x < 0);
  const avgWinR = wins.length ? mean(wins) : 0;
  const avgLossR = losses.length ? Math.abs(mean(losses)) : 0;
  const payoffRatio = avgLossR > 0 ? avgWinR / avgLossR : 0;
  const costR = mean(rows.map((trade) => (trade.fees || 0) / trade.risk));
  const winRate = wins.length / n;
  const meanR = mean(r), sdR = sampleSd(r);
  const theta = adjustmentCoefficient({ winRate, winR: payoffRatio || 1, lossR: 1 });
  return {
    tradeCount: n,
    meanR: round4(meanR),
    sdR: round4(sdR),
    winRate: round4(winRate),
    avgWinR: round4(avgWinR),
    avgLossR: round4(avgLossR),
    payoffRatio: round4(payoffRatio),
    costR: round4(costR),
    breakEvenWinRate: round4(breakevenWinRate(payoffRatio, costR)),
    breakEvenRewardRisk: round4(breakevenRewardRisk(winRate)),
    tStat: round4(tStat(r)),
    sortino: round4(sortino(r)),
    tradesNeeded: tradesNeeded(meanR, sdR),
    longestLossRun: longestLossRun(r),
    theta: round4(theta),
    cushion1pctR: round4(cushionForRuin(theta, 0.01)),
    kelly: round4(kellyFraction({ winRate, rewardRisk: payoffRatio }))
  };
}
