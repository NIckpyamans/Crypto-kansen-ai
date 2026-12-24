import { waitUntil } from "@vercel/functions";
import { refreshContext } from "../lib/source-context.js";
import { SCAN_INTERVAL_MS, adoptBudget, continuePaper, extendCurrentTrial, heartbeat, scanDue } from "../lib/cadence.js";
import { advancePaperTrial } from "../lib/engine.js";
import { syncLive, liveCaps, stopLive } from "../lib/live.js";
import { readOrderBook } from "../lib/bitvavo-order.js";
import { updateExecutionPolicyTrial } from "../lib/execution-chooser.js";
import { updateLiveDryRun } from "../lib/live-dry-run.js";
import { auditOrderJournal } from "../lib/order-journal-audit.js";
import { deliverCronAlerts } from "../lib/alert-delivery.js";
import { REGIE_BACKGROUND_INTERVAL_MS, updateBackgroundRegie } from "../lib/regie-background.js";
import { collectMarket } from "../lib/market.js";
import { updateVolatilityBrake } from "../lib/volatility-brake.js";
import { updateDecisionEvidence } from "../lib/decision-evidence.js";
import { recordCheck } from "../lib/review.js";
import { updateResearch } from "../lib/research.js";
import { shadowNeedsMarket, shadowTrackedSymbols, updateShadowPortfolios } from "../lib/shadow-portfolios.js";
import { FOCUS_SYMBOLS, updateFocusResearch } from "../lib/focus-research.js";
import { limitTrialNeedsMarket, limitTrialTrackedSymbols, updateLimitOrderTrial } from "../lib/limit-order-trial.js";
import { multiTrialNeedsMarket, multiTrialTrackedSymbols, updateMultiPositionTrial } from "../lib/multi-position-trial.js";
import { scaleOutTrialNeedsMarket, scaleOutTrialTrackedSymbols, updateScaleOutTrial } from "../lib/scale-out-trial.js";
import { recordAlertDelivery } from "../lib/ops-health.js";
import { updateRuleVersions } from "../lib/rule-versions.js";
import { updateCoinTimeAnalysis } from "../lib/coin-time-analysis.js";
import { updatePaperValidation } from "../lib/paper-validation.js";
import { normalizeOrderDrills, runOrderDrills } from "../lib/order-drills.js";
import { updatePromotionPlan } from "../lib/trial-promotion-plan.js";
import { applyExecutionBrake } from "../lib/live-execution-report.js";
import { isTrustedScheduler, requirePaperCheck } from "../lib/security.js";
import { beginPaperCycle, beginSchedulerTick, commitPaperCycle, commitSchedulerTick, mergeSchedulerSnapshot, readSchedulerSnapshot, schedulerSnapshotFor, storeAvailable, releasePaperLock, stopOkFor, storedPayloadBytes } from "../lib/store.js";
import { paperBudgetStatus, scanBudgetDecision } from "../lib/budget-guard.js";
import { runMinuteWatch } from "../lib/minute-check.js";

export default async function handler(request, response) {
  if (!requirePaperCheck(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  if (!storeAvailable()) return response.status(200).json({ error: "persistent_store_missing",
    executionOk: false, status: "unconfigured", trusted: isTrustedScheduler(request.headers), liveTrading: false, retryAfterSeconds: 60,
    at: new Date().toISOString() });
  const send = response.json.bind(response);
  // Decided before any work: a scheduler with a stale secret must see
  // trusted:false in the body instead of a healthy-looking 200 with no heartbeat.
  const trustedScheduler = isTrustedScheduler(request.headers);
  response.json = body => send(request.headers['x-paper-scheduler'] === '1' && !body.error
    ? {mode:'paper',trusted:trustedScheduler,liveTrading:body.liveTrading === true,tradingMode:body.tradingMode || 'paper',executionOk:body.executionOk ?? true,status:body.status,skipped:Boolean(body.skipped),dataHealthy:body.dataHealthy ?? null,at:body.at,cadence:body.cadence,awaitingScheduler:body.awaitingScheduler,budget:body.budget ?? null,minuteCheck:body.minuteCheck ?? null,stopOk:body.stopOk ?? null,contextRefresh:body.contextRefresh?.status}
    : body);
  let lock;
  try {
    const now = Date.now();
    const schedulerRequest = request.headers?.['x-paper-scheduler'] === '1';
    if (schedulerRequest && !trustedScheduler) {
      console.warn('paper_scheduler_untrusted', JSON.stringify({ at: new Date(now).toISOString(), reason: 'cron_secret_mismatch' }));
    }
    let cycle;
    let snapshot = null;
    let tickBudget = null;
    let minuteCheck = null;
    let minuteTrigger = null;
    if (schedulerRequest) {
      const tick = await beginSchedulerTick(now);
      if (!tick) return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null});
      lock = tick.token;
      snapshot = tick.snapshot;
      tickBudget = tick.budget;
      const scanDueNow = !snapshot || !Number.isFinite(snapshot.lastCheckAt) || now - snapshot.lastCheckAt >= SCAN_INTERVAL_MS - 5000;
      if (!scanDueNow) {
        // Lichte minuutcontrole: alleen de koers van een open positie of
        // koopzone plus de compacte hartslag. Een geraakte grens draait de
        // volledige scan alsnog; anders blijft het grote register ongemoeid.
        const minute = await runMinuteWatch({ watch: snapshot.watch || null, now, fetcher: fetch });
        minuteCheck = minute.check;
        if (!minute.trigger) {
          const beat = heartbeat({ cadence: snapshot.cadence, awaitingScheduler: snapshot.awaitingScheduler }, now, trustedScheduler);
          if (trustedScheduler && beat.cadence?.alert?.at === now) console.warn('paper_scheduler_alert', JSON.stringify(beat.cadence.alert));
          const budget = paperBudgetStatus(tickBudget, now);
          if (trustedScheduler && budget?.nearLimit) console.warn('paper_budget_warning', JSON.stringify(budget));
          await commitSchedulerTick({ ...snapshot, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), watch: snapshot.watch || null, minuteCheck, stopOk: snapshot.stopOk ?? null, updatedAt: now }, lock);
          lock = null;
          return response.status(200).json({ executionOk: true, status: snapshot.lastCheckOk ? 'healthy' : 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, tradingMode: 'paper', skipped: true, contextRefresh: {status:'deferred_to_scan'}, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), dataHealthy: snapshot.lastCheckOk, budget, minuteCheck, stopOk: snapshot.stopOk ?? null });
        }
        minuteTrigger = { at: now, trigger: minute.trigger, symbol: minute.symbol || null, reason: minute.reason || null };
        console.info('paper_minute_watch_trigger', JSON.stringify(minuteTrigger));
      }
      // Bewaak de reserve voor minuut-hartslagen en een nooduitstap. Een
      // gewone scan wacht bij een bijna vol budget; een grens uit de
      // minuutcontrole mag de reserve gebruiken tot de harde daglimiet.
      const decision = scanBudgetDecision({ budget: tickBudget, now, urgent: Boolean(minuteTrigger) });
      if (!decision.ok) {
        const beat = heartbeat({ cadence: snapshot?.cadence, awaitingScheduler: snapshot?.awaitingScheduler }, now, trustedScheduler);
        const guardCheck = { ...(minuteCheck || {}), at: now, status: 'budget_guard', reason: decision.reason };
        await commitSchedulerTick({ ...snapshot, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), watch: snapshot?.watch || null, minuteCheck: guardCheck, stopOk: snapshot?.stopOk ?? null, updatedAt: now }, lock);
        lock = null;
        console.warn('paper_budget_guard', JSON.stringify({ at: now, reason: decision.reason, budget: decision.status }));
        return response.status(200).json({ executionOk: true, status: 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, tradingMode: 'paper', skipped: true, contextRefresh: {status:'deferred_to_budget_guard'}, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), dataHealthy: snapshot?.lastCheckOk ?? null, budget: decision.status, minuteCheck: guardCheck, stopOk: snapshot?.stopOk ?? null, budgetGuard: decision.reason });
      }
      cycle = await beginPaperCycle(now, { lockToken: lock });
      if (!cycle) { await releasePaperLock(lock).catch(() => {}); lock = null; return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null}); }
    } else {
      cycle = await beginPaperCycle(now);
      if (!cycle) return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null});
      lock = cycle.token;
      snapshot = await readSchedulerSnapshot();
    }
    if (snapshot?.cadence) cycle.state = mergeSchedulerSnapshot(cycle.state, snapshot);
    const state = heartbeat(adoptBudget(extendCurrentTrial(continuePaper(cycle.state, now), now), now), now, trustedScheduler);
    state.ruleVersions = updateRuleVersions(state.ruleVersions, now).ruleVersions;
    if (trustedScheduler && state.cadence?.alert?.at === now) console.warn('paper_scheduler_alert',JSON.stringify(state.cadence.alert));
    if (!minuteTrigger && !scanDue(state, now)) {
      state.storageBudget = cycle.budget;
      await commitPaperCycle(state, cycle, { schedulerSnapshot: schedulerSnapshotFor(state, now, { minuteCheck }) }); lock = null;
      const contextRefresh = {status:'deferred_to_scan'};
      return response.status(200).json({ executionOk: true, status: state.lastCheck?.ok ? 'healthy' : 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, health: state.lastCheck, skipped: true, contextRefresh, cadence: state.cadence, awaitingScheduler: state.awaitingScheduler, dataHealthy: state.lastCheck?.ok, budget: paperBudgetStatus(cycle.budget, now), minuteCheck, stopOk: stopOkFor(state) });
    }
    const shadowSymbol = state.research?.episodes?.findLast(e=>e.openedAt && !e.finishedAt && !e.variants?.structuralExit?.closedAt)?.symbol;
    const shadowSymbols = shadowTrackedSymbols(state.shadowPortfolios);
    const trialSymbols = [...limitTrialTrackedSymbols(state.limitOrderTrial), ...multiTrialTrackedSymbols(state.multiPositionTrial), ...scaleOutTrialTrackedSymbols(state.scaleOutTrial)];
    const trialsNeedMarket = limitTrialNeedsMarket(state.limitOrderTrial) || multiTrialNeedsMarket(state.multiPositionTrial) || scaleOutTrialNeedsMarket(state.scaleOutTrial);
    const trackedOnly = Boolean(state.position || state.pending) && !shadowNeedsMarket(state.shadowPortfolios) && !trialsNeedMarket;
    const market = await collectMarket(now, [state.position?.symbol, state.pending?.symbol, ...shadowSymbols, ...trialSymbols].filter(Boolean),
      {storageLane:'sources',contextSnapshot:cycle.context,trackedOnly,researchSymbols:state.position || state.pending ? [] : [...new Set([...FOCUS_SYMBOLS,...(shadowSymbol?[shadowSymbol]:[])])]});
    if (state.awaitingScheduler && state.cadence.ready && market.health.entryReady) state.awaitingScheduler = false;
    const evaluatedAt = Date.now();
    const next = advancePaperTrial(state, market, evaluatedAt);
    next.coinTime = updateCoinTimeAnalysis(next.coinTime, { market, now: evaluatedAt,
      prioritySymbols: [next.position?.symbol, next.pending?.symbol, state.position?.symbol, state.pending?.symbol,
        ...(market.candidates || []).slice(0, 5).map((item) => item.symbol)].filter(Boolean) }).coinTime;
    next.paperValidation = updatePaperValidation(next.paperValidation, { ledger: next, market, coinTime: next.coinTime, now: evaluatedAt });
    if (!next.orderDrills || evaluatedAt - (next.orderDrills.at || 0) >= 6 * 3600000) next.orderDrills = runOrderDrills({ now: evaluatedAt });
    else next.orderDrills = normalizeOrderDrills(next.orderDrills);
    next.promotionPlan = updatePromotionPlan(next.promotionPlan, { ledger: next, now: evaluatedAt });
    next.volatilityBrake = updateVolatilityBrake(next.volatilityBrake, { market, state: next, now: evaluatedAt }).volatilityBrake;
    next.decisionEvidence = updateDecisionEvidence(next.decisionEvidence, { state: next, now: evaluatedAt }).decisionEvidence;
    updateResearch(next, state, market, evaluatedAt);
    updateFocusResearch(next, market, evaluatedAt);
    const entryAllowed = !state.paused && (!state.endsAt || evaluatedAt < state.endsAt) && !state.awaitingScheduler && state.cadence?.ready !== false && market.health?.entryReady !== false;
    next.shadowPortfolios = updateShadowPortfolios(next.shadowPortfolios, market, evaluatedAt, { entryAllowed });
    next.limitOrderTrial = updateLimitOrderTrial(next.limitOrderTrial, { market, now: evaluatedAt, entryAllowed });
    next.multiPositionTrial = updateMultiPositionTrial(next.multiPositionTrial, { market, now: evaluatedAt, entryAllowed });
    next.scaleOutTrial = updateScaleOutTrial(next.scaleOutTrial, { market, now: evaluatedAt, entryAllowed });
    // Fictieve REGIE-oefenportefeuille draait op de achtergrond, ook zonder
    // open dashboard. Elke 15 minuten houdt de bronnenleesbudget-rem ingebouwd;
    // een lees- of budgetfout blokkeert de papercyclus nooit.
    if (!Number.isFinite(next.regieBackgroundAt) || evaluatedAt - next.regieBackgroundAt >= REGIE_BACKGROUND_INTERVAL_MS) {
      try {
        const regie = await updateBackgroundRegie({ market, ledger: next, now: evaluatedAt, entryAllowed, env: process.env, fetcher: fetch });
        next.regieBackgroundAt = evaluatedAt;
        if (regie.changed || regie.events || regie.added) {
          console.info("regie_background", JSON.stringify({ at: evaluatedAt, changed: regie.changed,
            adviceSource: regie.adviceSource || null, opened: regie.opened, closed: regie.closed,
            events: regie.events, added: regie.added,
            pushed: regie.delivery?.sent?.map((row) => row.channel) || [] }));
        }
      } catch (error) {
        console.warn("regie_background_failed", JSON.stringify({ at: evaluatedAt, error: String(error?.message || "unknown").slice(0, 120) }));
      }
    }
    // Uitvoeringsproef, orderquarantaine en de live-spiegelmodus draaien vóór
    // de echte livehandel. De dry-run verstuurt nooit een order.
    const activeSymbol = next.position?.symbol || next.pending?.symbol || next.live?.position?.symbol || next.executionTrial?.pending?.symbol || null;
    let orderBook = null;
    if (activeSymbol) {
      try { orderBook = await readOrderBook({ market: `${activeSymbol}-EUR`, now: evaluatedAt }); } catch { /* orderboek optioneel */ }
    }
    next.executionPolicyTrial = updateExecutionPolicyTrial(next.executionPolicyTrial, { portfolio: next,
      quote: market.quotes?.[activeSymbol] || null, orderBook, market, now: evaluatedAt, env: process.env }).trial;
    const journalAudit = await auditOrderJournal({ state: next, env: process.env, fetcher: fetch, now: evaluatedAt });
    if (journalAudit.blocked && next.tradingMode === "live") stopLive(next, "order_journal_quarantine", evaluatedAt, liveCaps(process.env, next.live?.limitOverride));
    next.liveDryRun = (await updateLiveDryRun(next.liveDryRun, { state: next, market, orderBook, env: process.env, fetcher: fetch, now: evaluatedAt })).state;
    market.health.completedAt = evaluatedAt;
    market.health.durationMs = evaluatedAt - now;
    recordCheck(next, market, now, state);
    next.lastCheck = market.health;
    if (next.sourceVersion !== 'sources-1') next.events.push({type:'sources-updated',at:evaluatedAt,version:'sources-1',reason:'Dynamic universe, cached context and independent public sources; no trial reset'});
    next.sourceVersion = "sources-1";
    // Mirror the two decision moments to Bitvavo only when live is on. The paper
    // register stays the source of truth; any live failure returns to paper.
    let live = { status: "paper" };
    if (next.tradingMode === "live") {
      live = await syncLive(next, { market, now: evaluatedAt });
      if (live.status !== "ok" && live.status !== "limit_pending") console.warn("paper_live_sync", JSON.stringify(live));
      // Live-versus-papier: stop de echte handel automatisch bij structureel
      // slechtere uitvoering dan de gespiegelde papertrades.
      const brake = applyExecutionBrake(next, evaluatedAt);
      if (brake.brake.applied) console.warn("live_execution_brake", JSON.stringify(brake.brake));
    }
    // Optional external delivery (webhook or e-mail) for urgent live events.
    // Never throws and never blocks the paper cycle; alertState rides along.
    const alerted = await deliverCronAlerts(next, { now: evaluatedAt });
    next.alertState = alerted.state.alertState;
    if (alerted.state.weeklyReportAt) next.weeklyReportAt = alerted.state.weeklyReportAt;
    next.alertDelivery = recordAlertDelivery(next.alertDelivery, alerted.delivery, alerted.items, evaluatedAt);
    next.storageBudget = cycle.budget;
    const finalMinuteCheck = minuteTrigger
      ? { ...(minuteCheck || { at: now, symbols: [], checked: 0 }), at: evaluatedAt, status: 'triggered', trigger: minuteTrigger.trigger, symbol: minuteTrigger.symbol, reason: minuteTrigger.reason }
      : (minuteCheck || snapshot?.minuteCheck || null);
    if (finalMinuteCheck) next.minuteCheck = finalMinuteCheck;
    await commitPaperCycle(next, cycle, { schedulerSnapshot: schedulerSnapshotFor(next, evaluatedAt, { minuteCheck: finalMinuteCheck }) }); lock = null;
    // Prices/positions are evaluated and persisted before any slow context/news work.
    let contextRefresh = {status:'not_due',reason:'cached_attempt_is_recent'};
    if (!market.health.contextAt || evaluatedAt-market.health.contextAt >= 3600000) {
      const refresh = refreshContext()
        .catch(error => ({status:'refresh_failed',reason:error.message}))
        .then(result => {
          if (result.status !== 'not_due') console.info('paper_context_refresh', JSON.stringify(result));
          return result;
        });
      if (process.env.VERCEL === '1') {
        // Keep slow provider requests off the 30-second scheduler response.
        waitUntil(refresh);
        contextRefresh = {status:'queued'};
      } else {
        contextRefresh = await refresh;
      }
    }
    const sourceKeys = {coingeckoGlobal:'global',coingeckoMarkets:'coins',bitvavoMarkets:'markets'};
    const failedSources = Object.entries(market.health.sources).filter(([, healthy]) => !healthy).map(([source]) => {
      const record = market.context.sources[sourceKeys[source] || source];
      return {source,error:market.health.fetchErrors[source] || record?.error || null,fetchedAt:record?.fetchedAt || null};
    });
    console.info("paper_check", JSON.stringify({
      at:now,mode:market.health.scanMode,dataHealthy:market.health.ok,entryReady:market.health.entryReady,
      sourceFallback:market.health.sourceFallback,
      awaitingScheduler:Boolean(next.awaitingScheduler),position:next.position?.symbol||null,pending:next.pending?.symbol||null,
      missingCritical:market.health.missingCritical,candidateCoverage:market.health.candidateCoverage,
      failedSources,sourceContextError:market.health.fetchErrors.context||null,ledgerWireBytes:storedPayloadBytes(next),storageBudget:cycle.budget,failedFrameCount:market.health.failedFrames.length,
      failedFrames:market.health.failedFrames.slice(0,30),durationMs:evaluatedAt-now
    }));
    return response.status(200).json({ executionOk: true, status: market.health.ok ? "healthy" : "degraded", contextRefresh, ok: market.health.ok, mode: "paper", trusted: trustedScheduler, liveTrading: next.tradingMode === "live", tradingMode: next.tradingMode === "live" ? "live" : "paper", liveStatus: live.status, at: new Date(now).toISOString(), cadence: next.cadence, awaitingScheduler: Boolean(next.awaitingScheduler), dataHealthy: market.health.ok, health: market.health, startedAt: next.startedAt, endsAt: next.endsAt, pending: next.pending?.symbol || null, position: next.position?.symbol || null, reviewed: Boolean(next.reviewedAt), budget: paperBudgetStatus(cycle.budget, evaluatedAt), minuteCheck: finalMinuteCheck, stopOk: stopOkFor(next) });
  } catch (error) {
    console.error("paper_cron_failed", error);
    // Answer the minute scheduler with HTTP 200 even when this run failed.
    // cron-job.org disables a job after 25 consecutive error responses, which
    // silently stopped the planner before. The failure stays explicit in
    // executionOk, status, message and the server log; the GitHub paper check
    // asserts executionOk and the dashboard shows the planner as degraded.
    response.setHeader("Retry-After", "60");
    return response.status(200).json({ error: "paper_cron_failed", message: error.message, budget:error.budget,
      executionOk: false, status: "error", trusted: trustedScheduler, liveTrading: false, retryAfterSeconds: 60,
      at: new Date().toISOString() });
  } finally {
    if (lock) await releasePaperLock(lock).catch(() => console.error('paper_lock_release_failed'));
  }
}

