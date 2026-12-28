// Nieuwe leesbare analyses voor de AI-desk: datapoort, verwachtingswaarde,
// gevoeligheid, levenscyclus, eerlijke ranglijst, stresstest, volatiliteitsrem,
// beslisbewijs, weekrapport, meldingskwaliteit en eigenaarslogboek. Alles is
// puur berekend uit bestaande samenvattingen en plaatst nooit een order.
import { EXECUTION_COST_RATE } from "./config.js";
import { adviceExpectedValues } from "./expected-value.js";
import { buildAdviceSensitivity } from "./advice-sensitivity.js";
import { benchmarkReturns, buildFairComparison, buildStrategyLeaderboard, buildValidationSummary } from "./strategy-leaderboard.js";
import { buildAdviceLifecycle } from "./advice-lifecycle.js";
import { summarizeAlertQuality } from "./alert-quality.js";
import { buildWeeklyReport } from "./weekly-report.js";
import { assessDataTrust, applyDataTrustToAdvice } from "./data-trust.js";
import { stressTestPosition } from "./stress-test.js";
import { summarizeVolatilityBrake } from "./volatility-brake.js";
import { replayPresets, summarizeDecisionEvidence } from "./decision-evidence.js";
import { summarizeOwnerActions } from "./owner-actions.js";
import { watchdogActionConfig } from "./watchdog-actions.js";
import { summarizeOrderJournal } from "./order-state-machine.js";
import { chooseExecution, summarizeExecutionPolicyTrial } from "./execution-chooser.js";
import { buildTradePlanner } from "./trade-planner.js";
import { summarizeAdvicePassports, updateAdvicePassports } from "./advice-passport.js";
import { summarizeAdviceRegime } from "./advice-regime.js";
import { buildPortfolioRisk } from "./portfolio-risk.js";
import { buildTrialPromotion, paperBaselineFor } from "./trial-promotion.js";
import { buildActionCenter } from "./action-center.js";
import { summarizeLimitOrderTrial } from "./limit-order-trial.js";
import { summarizeMultiPositionTrial } from "./multi-position-trial.js";
import { summarizeScaleOutTrial } from "./scale-out-trial.js";
import { summarizeCoinTime } from "./coin-time-analysis.js";
import { summarizePaperValidation } from "./paper-validation.js";
import { buildCandidateTimeline } from "./candidate-timeline.js";
import { buildLiveRehearsal } from "./live-rehearsal.js";
import { buildRecoveryWizard } from "./recovery-wizard.js";
import { buildPromotionPlan } from "./trial-promotion-plan.js";
import { runOrderDrills, summarizeOrderDrills } from "./order-drills.js";
import { buildBotValue } from "./bot-value.js";
import { buildEntryGuard } from "./entry-guard.js";
import { updateAdviceStability, summarizeAdviceStability } from "./advice-stability.js";
import { buildWeeklyReview } from "./weekly-decisions.js";

const sum = (list) => list.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);

function paperStrategy(portfolio, ledger) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const closed = events.filter((event) => event?.type === "closed" && Number.isFinite(event.net));
  const feesPaid = sum(closed.map((event) => (Number.isFinite(event.entryFee) ? event.entryFee : 0) + (Number.isFinite(event.exitFee) ? event.exitFee : 0)));
  const trades = closed.map((event) => {
    const fee = [event.entryFee, event.exitFee].every(Number.isFinite) ? Number(event.entryFee) + Number(event.exitFee)
      : Number.isFinite(event.units) && Number.isFinite(event.entry)
        ? event.units * event.entry * EXECUTION_COST_RATE * 2 : null;
    return { net: event.net, stressCost: fee, closedAt: event.at, openedAt: event.openedAt, symbol: event.symbol, reason: event.reason };
  });
  return { initialCash: portfolio?.initialCash, equity: portfolio?.equity, netPnl: portfolio?.netPnl, roiPct: portfolio?.roiPct,
    trades, wins: portfolio?.wins, losses: portfolio?.losses,
    curve: portfolio?.curve, feesPaid: Number.isFinite(feesPaid) && feesPaid > 0 ? feesPaid : null };
}

function regieStrategy(summary, raw) {
  if (!summary) return null;
  const trades = Array.isArray(raw?.trades) ? raw.trades : [];
  const feesPaid = sum(trades.map((trade) => Number(trade?.fee) || 0));
  return { initialCash: summary.initialCash, equity: summary.equity, netPnl: summary.netPnl, roiPct: summary.roiPct,
    trades: trades.map((trade) => ({ net: trade?.net, stressCost: Number.isFinite(trade?.fee) ? Number(trade.fee) : null,
      allocation: Number.isFinite(trade?.allocation) ? Number(trade.allocation) : null, units: trade?.units, entry: trade?.entry,
      openedAt: trade?.openedAt, closedAt: trade?.closedAt, symbol: trade?.symbol, reason: trade?.reason,
      adviceSource: trade?.adviceSource || null }))
      .filter((row) => Number.isFinite(row.net)),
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
  executionReport = null, depthCost = null, trading = null, contextRegime = "unknown", planner = null,
  quotes = null, env = process.env, adviceStabilitySource = null, dataTrust = null,
  patternStudy = null, scanChecklist = null, now = Date.now() } = {}) {
  const trust = dataTrust || assessDataTrust({ now, symbol: selected, quote, orderBook, health, externalCheck,
    tracked: technical ? { technical } : null });
  const adviceApplied = applyDataTrustToAdvice(advice, trust, { symbol: selected });
  const allocationEur = Number(portfolio?.pending?.allocation) > 0 ? Number(portfolio.pending.allocation) : 25;
  const expectedValue = adviceExpectedValues({ advice, scoreboard, depthCost, allocationEur });
  const adviceSensitivity = buildAdviceSensitivity({ advice, agents, selected, markets, selectedMarket,
    portfolio, scoutResearch, collaboration, now });
  const adviceLifecycle = buildAdviceLifecycle({ advice, adviceLog: context?.advice, ledger,
    portfolio, triggers: priceTriggers, scoreboard, now });
  const benchmarks = benchmarkReturns({ candlesBySymbol: benchmarkCandles || {}, startedAt: ledger?.startedAt, now });
  const paperEntry = paperStrategy(portfolio, ledger);
  const regieEntry = regieStrategy(regiePortfolio, regieRaw);
  const leaderboardBase = buildStrategyLeaderboard({ paper: paperEntry, regie: regieEntry, shadows: shadowPortfolios,
    live: liveStrategy(ledger, trading), benchmarks, startedAt: ledger?.startedAt, now });
  const fairComparison = buildFairComparison({ paperTrades: paperEntry?.trades || [],
    regieTrades: regieEntry?.trades || [], paperStartedAt: ledger?.startedAt,
    regieStartedAt: regieRaw?.startedAt ?? regiePortfolio?.startedAt ?? null,
    initialCash: regieEntry?.initialCash ?? paperEntry?.initialCash ?? null, now });
  const leaderboard = { ...leaderboardBase, fairComparison, validation: buildValidationSummary({ leaderboard: leaderboardBase,
    ruleVersions, startedAt: ledger?.startedAt, now }) };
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
  const quoteMap = quotes instanceof Map ? quotes : new Map();
  const currentPlan = chooseExecution({ side: "buy", amountQuote: allocationEur, book: orderBook, quote, env });
  const orderJournal = summarizeOrderJournal(context?.orderJournal, { now, limit: 20 });
  const executionPolicy = summarizeExecutionPolicyTrial(ledger?.executionPolicyTrial, { now, currentPlan });
  const paperFillModel = { allocationEur, policy: currentPlan.policy, reason: currentPlan.reason,
    market: currentPlan.simulated?.market || null, limit: currentPlan.simulated?.limit || null,
    readOnly: true, orderPlaced: false,
    note: "Gesimuleerde vulling uit het zichtbare orderboek met 0,25% kosten per kant. Alleen uitleg; de paperbot beslist." };
  const tradePlanner = buildTradePlanner({ advice: adviceApplied.advice, portfolio, quote, orderBook, now });
  const passportResult = updateAdvicePassports(context?.advicePassports, { advice: adviceApplied.advice, agents,
    dataTrust: trust, depthCost, contextRegime, now });
  const advicePassports = summarizeAdvicePassports(passportResult.passports, { now });
  const adviceRegime = summarizeAdviceRegime({ contextScoreboard: context?.adviceContext || null,
    advice: adviceApplied.advice, regime: contextRegime, now });
  const portfolioRisk = buildPortfolioRisk({ portfolio, trading, ledger, quotes: quoteMap,
    multiPositionTrial: ledger?.multiPositionTrial || null, now });
  const experimentalTrials = [
    summarizeLimitOrderTrial(ledger?.limitOrderTrial, { quotes: quoteMap, now }),
    summarizeMultiPositionTrial(ledger?.multiPositionTrial, { quotes: quoteMap, now }),
    summarizeScaleOutTrial(ledger?.scaleOutTrial, { quotes: quoteMap, now })
  ].filter(Boolean);
  const trialPromotion = buildTrialPromotion({ shadowPortfolios, shadowRaw: ledger?.shadowPortfolios,
    experimentalTrials, paperBaseline: paperBaselineFor(ledger), now });
  const studied = Number(patternStudy?.baseline?.[4]?.count ?? patternStudy?.baseline?.["4"]?.count ?? 0);
  const review = patternStudy?.review || null;
  const coverage = patternStudy?.coverage || null;
  const shadow = patternStudy?.shadow || null;
  const decisionGate = {
    version: 1, officialRulesUnchanged: true,
    rule: trialPromotion.rule,
    promotion: { ...trialPromotion.counts, total: trialPromotion.items.length },
    patterns: { observations: Number(patternStudy?.count) || 0, measuredAt4u: studied, minimumSamples: 30,
      minimumCoins: Number(patternStudy?.minimumCoins) || 6, minimumDays: Number(patternStudy?.minimumDays) || 5,
      pace: patternStudy?.pace || null,
      horizons: patternStudy?.horizons || [1, 4, 24, 72], costNote: "netto na 1,0% round-trip kostenmodel",
      costScenariosPct: Array.isArray(patternStudy?.costScenariosPct) ? patternStudy.costScenariosPct : [0.5, 1, 2],
      timelyMaxDelayMs: Number(patternStudy?.timelyMaxDelayMs) || 15 * 60 * 1000,
      baselineMatchedBy: patternStudy?.baselineMatchedBy || "munt+dag, anders regime",
      version: patternStudy?.patternVersion || null,
      baselineAt: Number(patternStudy?.patternBaselineAt) || null,
      minimumEdgePct: Number(patternStudy?.minimumEdgePct) || 0.25,
      familySize: Number(patternStudy?.familySize) || null,
      reviewDecisions: (Array.isArray(patternStudy?.reviewDecisions) ? patternStudy.reviewDecisions : []).slice(0, 12),
      drift: review?.drift ? { count: Number(review.drift.count) || 0,
        items: (Array.isArray(review.drift.items) ? review.drift.items : []).slice(0, 5) } : null,
      review: review ? { readyCount: Number(review.readyCount) || 0,
        readyGroups: (Array.isArray(review.readyGroups) ? review.readyGroups : []).slice(0, 6), next: review.next || null,
        attention: review.attention ? { count: Number(review.attention.count) || 0,
          items: (Array.isArray(review.attention.items) ? review.attention.items : []).slice(0, 5) } : null } : null,
      coverage: coverage ? { rows: coverage.rows, historyRows: coverage.historyRows, rollupRows: coverage.rollupRows,
        rollupCells: coverage.rollupCells, observations: coverage.observations, pending: coverage.pending,
        archive: coverage.archive, due72: coverage.due72, measured72: coverage.measured72, late72: coverage.late72 || 0, missed72: coverage.missed72,
        pending72: coverage.pending72, coverage72Pct: coverage.coverage72Pct,
        droppedPending: coverage.droppedPending, droppedArchive: coverage.droppedArchive } : null,
      shadow: shadow ? { status: shadow.status, statusLabel: shadow.statusLabel || shadow.status,
        count: shadow.count, resolved4h: shadow.resolved4h, paired: shadow.paired || null,
        differences: shadow.differences, discordant: shadow.discordant || null, deltaPct: shadow.deltaPct,
        variants: Array.isArray(shadow.variants) ? shadow.variants : [],
        wait: shadow.wait || null, minimumPairs: shadow.minimumPairs || 10,
        officialNet4hPct: shadow.officialBuys?.averageNet4hPct ?? null,
        shadowNet4hPct: shadow.shadowBuys?.averageNet4hPct ?? null } : null },
    readyToReview: trialPromotion.counts.promote > 0 || studied >= 30 || Number(review?.readyCount) > 0,
    note: "Patronen en proefvarianten blijven observatie. Na het halen van de beslisregel volgt eerst een aparte papieren proef; officiële regels wijzigen nooit automatisch."
  };
  const dryRaw = ledger?.liveDryRun && typeof ledger.liveDryRun === "object" ? ledger.liveDryRun : null;
  const liveDryRun = dryRaw ? { ...dryRaw, items: (Array.isArray(dryRaw.items) ? dryRaw.items : []).slice(-10) }
    : { version: 1, updatedAt: null, last: null, items: [], stats: null };
  const actionCenter = buildActionCenter({ portfolio, trading, ledger, dataTrust: trust, priceTriggers, orderJournal,
    liveDryRun, planner, now });
  const coinTime = summarizeCoinTime(ledger?.coinTime, { quotes: quoteMap, now });
  const paperValidation = summarizePaperValidation(ledger?.paperValidation, { now });
  const recoveryWizard = buildRecoveryWizard({ ledger, orderJournal: context?.orderJournal, portfolio,
    live: ledger?.live, now });
  const promotionPlan = buildPromotionPlan({ trialPromotion, ledger, promotionPlan: ledger?.promotionPlan, now });
  const liveRehearsal = buildLiveRehearsal({ ledger, portfolio, orderBook, quote, coinTime, env, now });
  const orderDrills = summarizeOrderDrills(ledger?.orderDrills || runOrderDrills({ now }), { now });
  const botValue = buildBotValue({ ledger, agents, advicePassports: context?.advicePassports,
    paperValidation: ledger?.paperValidation, coinTime, forensics, now });
  const stabilityResult = updateAdviceStability(adviceStabilitySource || ledger?.adviceStability,
    { advice: adviceApplied.advice, agents, now });
  const adviceStability = summarizeAdviceStability(stabilityResult.stability, { now });
  const previousStabilitySymbols = adviceStabilitySource?.symbols && typeof adviceStabilitySource.symbols === "object"
    ? Object.keys(adviceStabilitySource.symbols).length : 0;
  const stabilityWrite = stabilityResult.changed && (stabilityResult.added > 0
    || Object.keys(stabilityResult.stability.symbols).length !== previousStabilitySymbols);
  const candidateTimeline = buildCandidateTimeline({ ledger, advice: adviceApplied.advice,
    advicePassports: context?.advicePassports, orderJournal: context?.orderJournal, priceTriggers,
    paperValidation: ledger?.paperValidation, coinTime, now });
  const entryGuard = ledger?.entryGuard || buildEntryGuard({ ledger, portfolio, candidate: { symbol: selected },
    now, singleAsset: true });
  const weeklyReview = buildWeeklyReview({ ledger, portfolio, actionCenter, trialPromotion, botValue,
    adviceStability, liveRehearsal, orderDrills, coinTime, recoveryWizard,
    previousReview: ledger?.weeklyReview || null, now });
  return { advice: adviceApplied.advice, dataTrust: trust, dataTrustAdvice: { blocked: adviceApplied.blocked, note: adviceApplied.note },
    patternStudy, scanChecklist, decisionGate,
    coinTime, paperValidation, candidateTimeline, liveRehearsal, recoveryWizard, promotionPlan, orderDrills,
    botValue, entryGuard, adviceStability, weeklyReview,
    adviceStabilityUpdate: stabilityWrite ? stabilityResult.stability : null,
    expectedValue, adviceSensitivity, adviceLifecycle, leaderboard, fairComparison, weeklyReport, alertQuality,
    stressTest, volatilityBrake, decisionEvidence, ruleReplay, ownerActions, watchdogActions, liveLimits,
    orderJournal, executionPolicy, paperFillModel, tradePlanner, trialPromotion, portfolioRisk, liveDryRun,
    advicePassports, adviceRegime, actionCenter,
    advicePassportUpdate: passportResult.changed ? { passports: passportResult.passports } : null };
}
