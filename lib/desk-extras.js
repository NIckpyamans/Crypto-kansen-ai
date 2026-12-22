// Nieuwe leesbare analyses voor de AI-desk: datapoort, verwachtingswaarde,
// gevoeligheid, levenscyclus, eerlijke ranglijst, stresstest, volatiliteitsrem,
// beslisbewijs, weekrapport, meldingskwaliteit en eigenaarslogboek. Alles is
// puur berekend uit bestaande samenvattingen en plaatst nooit een order.
import { adviceExpectedValues } from "./expected-value.js";
import { buildAdviceSensitivity } from "./advice-sensitivity.js";
import { benchmarkReturns, buildStrategyLeaderboard } from "./strategy-leaderboard.js";
import { buildAdviceLifecycle } from "./advice-lifecycle.js";
import { summarizeAlertQuality } from "./alert-quality.js";
import { buildWeeklyReport } from "./weekly-report.js";
import { assessDataTrust, applyDataTrustToAdvice } from "./data-trust.js";
import { stressTestPosition } from "./stress-test.js";
import { summarizeVolatilityBrake } from "./volatility-brake.js";
import { replayPresets, summarizeDecisionEvidence } from "./decision-evidence.js";
import { summarizeOwnerActions } from "./owner-actions.js";
import { watchdogActionConfig } from "./watchdog-actions.js";

const sum = (list) => list.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);

function paperStrategy(portfolio, ledger) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const closed = events.filter((event) => event?.type === "closed" && Number.isFinite(event.net));
  const feesPaid = sum(closed.map((event) => (Number.isFinite(event.entryFee) ? event.entryFee : 0) + (Number.isFinite(event.exitFee) ? event.exitFee : 0)));
  return { initialCash: portfolio?.initialCash, equity: portfolio?.equity, netPnl: portfolio?.netPnl, roiPct: portfolio?.roiPct,
    trades: closed.map((event) => ({ net: event.net })), wins: portfolio?.wins, losses: portfolio?.losses,
    curve: portfolio?.curve, feesPaid: Number.isFinite(feesPaid) && feesPaid > 0 ? feesPaid : null };
}

function regieStrategy(summary, raw) {
  if (!summary) return null;
  const trades = Array.isArray(raw?.trades) ? raw.trades : [];
  const feesPaid = sum(trades.map((trade) => Number(trade?.fee) || 0));
  return { initialCash: summary.initialCash, equity: summary.equity, netPnl: summary.netPnl, roiPct: summary.roiPct,
    trades: trades.map((trade) => ({ net: trade?.net })).filter((row) => Number.isFinite(row.net)),
    wins: summary.wins, losses: summary.losses, curve: summary.curve, feesPaid: feesPaid > 0 ? feesPaid : null };
}

function liveStrategy(ledger, live) {
  const trades = Array.isArray(ledger?.live?.trades) ? ledger.live.trades : [];
  if (!trades.length) return null;
  const nets = trades.map((trade) => Number(trade?.pnlEur)).filter(Number.isFinite);
  const feesPaid = sum(trades.map((trade) => Number(trade?.feesEur ?? trade?.feeEur ?? 0)));
  return { trades: nets.map((net) => ({ net })), realized: sum(nets), equity: null,
    initialCash: live?.caps ? null : null, feesPaid: feesPaid > 0 ? feesPaid : null };
}

export function buildDeskExtras({ ledger = null, context = null, portfolio = null, advice = null, agents = [],
  collaboration = null, scoutResearch = null, markets = [], selected = null, selectedMarket = null,
  quote = null, orderBook = null, technical = null, candles = [], btcCandles = [],
  benchmarkCandles = null, externalCheck = null, health = null, scoreboard = null,
  shadowPortfolios = null, regiePortfolio = null, regieRaw = null, priceTriggers = null,
  forensics = null, blockerOutcomes = null, ruleVersions = null, opsHealth = null,
  executionReport = null, depthCost = null, trading = null, env = process.env, now = Date.now() } = {}) {
  const dataTrust = assessDataTrust({ now, symbol: selected, quote, orderBook, health, externalCheck,
    tracked: technical ? { technical } : null });
  const adviceApplied = applyDataTrustToAdvice(advice, dataTrust, { symbol: selected });
  const allocationEur = Number(portfolio?.pending?.allocation) > 0 ? Number(portfolio.pending.allocation) : 25;
  const expectedValue = adviceExpectedValues({ advice, scoreboard, depthCost, allocationEur });
  const adviceSensitivity = buildAdviceSensitivity({ advice, agents, selected, markets, selectedMarket,
    portfolio, scoutResearch, collaboration, now });
  const adviceLifecycle = buildAdviceLifecycle({ advice, adviceLog: context?.advice, ledger,
    portfolio, triggers: priceTriggers, scoreboard, now });
  const benchmarks = benchmarkReturns({ candlesBySymbol: benchmarkCandles || {}, startedAt: ledger?.startedAt, now });
  const leaderboard = buildStrategyLeaderboard({ paper: paperStrategy(portfolio, ledger),
    regie: regieStrategy(regiePortfolio, regieRaw), shadows: shadowPortfolios,
    live: liveStrategy(ledger, trading), benchmarks, startedAt: ledger?.startedAt, now });
  const alertQuality = summarizeAlertQuality(ledger?.alertQuality, { notifications: context?.notifications,
    alertDelivery: ledger?.alertDelivery, now });
  const weeklyReport = buildWeeklyReport({ portfolio, leaderboard, shadowPortfolios, regiePortfolio,
    liveExecutionReport: executionReport, forensics, blockerOutcomes, ruleVersions, opsHealth, alertQuality, now });
  const live = trading?.mode === "live";
  const stressTest = stressTestPosition({ position: portfolio?.position || null, pending: portfolio?.pending || null,
    quote, orderBook, stopOrder: ledger?.live?.stopOrder || null, live, now });
  const volatilityBrake = summarizeVolatilityBrake(ledger?.volatilityBrake);
  const decisionEvidence = summarizeDecisionEvidence(ledger?.decisionEvidence, { now });
  const ruleReplay = replayPresets(ledger?.decisionEvidence);
  const ownerActions = summarizeOwnerActions(ledger);
  const watchdogActions = watchdogActionConfig(env);
  const liveLimits = ledger?.live?.limitOverride && typeof ledger.live.limitOverride === "object" ? ledger.live.limitOverride : {};
  return { advice: adviceApplied.advice, dataTrust, dataTrustAdvice: { blocked: adviceApplied.blocked, note: adviceApplied.note },
    expectedValue, adviceSensitivity, adviceLifecycle, leaderboard, weeklyReport, alertQuality,
    stressTest, volatilityBrake, decisionEvidence, ruleReplay, ownerActions, watchdogActions, liveLimits };
}
