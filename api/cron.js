import { createHash } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { refreshContext } from "../lib/source-context.js";
import { SCAN_INTERVAL_MS, PLANNER_STALE_MS, schedulerDay, adoptBudget, continuePaper, extendCurrentTrial, heartbeat, scanDue } from "../lib/cadence.js";
import { advancePaperTrial } from "../lib/engine.js";
import { blockerOutcomeCandleSymbols, fetchBlockerOutcomeCandles } from "../lib/blocker-outcomes.js";
import { syncLive, liveCaps, stopLive } from "../lib/live.js";
import { readOrderBook } from "../lib/bitvavo-order.js";
import { updateExecutionPolicyTrial } from "../lib/execution-chooser.js";
import { updateLiveDryRun } from "../lib/live-dry-run.js";
import { auditOrderJournal } from "../lib/order-journal-audit.js";
import { deliverCronAlerts } from "../lib/alert-delivery.js";
import { REGIE_BACKGROUND_INTERVAL_MS, updateBackgroundRegie } from "../lib/regie-background.js";
import { normalizeRegiePortfolio } from "../lib/regie-portfolio.js";
import { collectMarket } from "../lib/market.js";
import { updateVolatilityBrake } from "../lib/volatility-brake.js";
import { updateDecisionEvidence } from "../lib/decision-evidence.js";
import { recordCheck } from "../lib/review.js";
import { updateResearch, refreshSetupStudy } from "../lib/research.js";
import { hasOpenSetupRows } from "../lib/setup-study.js";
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
import { beginPaperCycle, beginSchedulerMinute, beginSchedulerTick, commitPaperCycle, commitSchedulerTick, mergeSchedulerSnapshot, mergePaperState, readPaperColdState, readSchedulerSnapshot, readSource, readSources, schedulerSnapshotFor, storeAvailable, releasePaperLock, stopOkFor, storedPayloadBytes, writeSource, ANALYSIS_INTERVAL_MS } from "../lib/store.js";
import { paperBudgetStatus, scanBudgetDecision } from "../lib/budget-guard.js";
import { regieWatchFor, runMinuteWatch, withWatchConfirmations } from "../lib/minute-check.js";
import { buildBackup, verifyBackup } from "../lib/backup.js";
import { mergeCoinDossiers, updateCoinDossierTracking } from "../lib/coin-dossiers.js";
import { buildScanChecklist } from "../lib/scan-checklist.js";

// Light fingerprint of the inputs that change the optional analyses. Raw
// ticks are excluded on purpose: they move every scan, while the regime,
// candidate set, open position and ledger totals often stay the same.
function analysisDigestFor(state, market) {
  const candidates = (market?.candidates || []).map((row) => [row.symbol, row.confirmed ? 1 : 0,
    row.entryRule?.action || "", row.plan?.valid ? 1 : 0, row.status || ""]);
  const decisions = (market?.universe?.decisions || []).map((row) => [row.symbol, (row.reasons || []).join(",")]);
  const events = Array.isArray(state?.events) ? state.events : [];
  const lastEvent = events[events.length - 1];
  return createHash('sha1').update(JSON.stringify({
    mode: state?.mode, paused: Boolean(state?.paused), awaitingScheduler: Boolean(state?.awaitingScheduler),
    regime: market?.regime || null, entryReady: market?.health?.entryReady ?? null, scanMode: market?.health?.scanMode || null,
    position: state?.position ? [state.position.symbol, state.position.entry, state.position.stop, state.position.target, state.position.units] : null,
    pending: state?.pending ? [state.pending.symbol, state.pending.entry, state.pending.stop, state.pending.target] : null,
    cash: state?.cash, realized: state?.realized, wins: state?.wins, losses: state?.losses,
    events: events.length, lastEventAt: lastEvent?.at ?? null, live: state?.live?.position?.symbol || null,
    candidates, decisions
  })).digest("hex");
}

const cleanSchedulerId = (value) => {
  const id = String(value || "").trim().toLowerCase();
  return /^[a-z0-9._-]{2,40}$/.test(id) ? id : "unknown";
};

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
    if (schedulerRequest && trustedScheduler) {
      const expectedScheduler = cleanSchedulerId(process.env.PAPER_SCHEDULER_ID || "cloudflare-worker");
      const receivedScheduler = cleanSchedulerId(request.headers?.['x-paper-scheduler-id']);
      if (receivedScheduler !== expectedScheduler) {
        console.warn('paper_scheduler_conflict', JSON.stringify({ at: new Date(now).toISOString(),
          expected: expectedScheduler, received: receivedScheduler }));
        return response.status(200).json({ executionOk: true, status: 'scheduler_conflict', mode: 'paper',
          trusted: true, liveTrading: false, skipped: true, at: new Date(now).toISOString(),
          error: 'scheduler_conflict', message: `Alleen ${expectedScheduler} mag de minuutplanner aansturen.` });
      }
    }
    let cycle;
    let snapshot = null;
    let tickBudget = null;
    let minuteCheck = null;
    let minuteTrigger = null;
    let minuteWatch = null;
    let sparse = false;
    if (schedulerRequest) {
      const idleMinuteCheck = { at: now, symbols: [], checked: 0, status: 'idle', trigger: null, symbol: null,
        bid: null, ask: null, quoteAgeMs: null, reason: null };
      const tick = trustedScheduler
        ? await beginSchedulerMinute(now, { day: schedulerDay(now), idleMinuteCheck })
        : await beginSchedulerTick(now);
      if (!tick) return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null});
      if (tick.done) {
        const doneSnapshot = tick.snapshot || {};
        const cadence = doneSnapshot.cadence || null;
        const awaitingScheduler = Boolean(doneSnapshot.awaitingScheduler);
        const budget = paperBudgetStatus(tick.budget, now);
        if (trustedScheduler && cadence?.alert?.at === now) console.warn('paper_scheduler_alert', JSON.stringify(cadence.alert));
        if (trustedScheduler && budget?.nearLimit) console.warn('paper_budget_warning', JSON.stringify(budget));
        return response.status(200).json({ executionOk: true,
          status: doneSnapshot.lastCheckOk === false ? 'degraded' : 'healthy', mode: 'paper',
          trusted: trustedScheduler, liveTrading: false, tradingMode: 'paper', skipped: true,
          contextRefresh: { status: 'deferred_to_scan' }, cadence, awaitingScheduler,
          dataHealthy: doneSnapshot.lastCheckOk ?? null, budget,
          minuteCheck: doneSnapshot.minuteCheck || idleMinuteCheck, stopOk: doneSnapshot.stopOk ?? null });
      }
      lock = tick.token;
      snapshot = tick.snapshot;
      tickBudget = tick.budget;
      const scanDueNow = !snapshot || !Number.isFinite(snapshot.lastCheckAt) || now - snapshot.lastCheckAt >= SCAN_INTERVAL_MS - 5000;
      minuteWatch = snapshot?.watch || null;
      if (!scanDueNow) {
        // Lichte minuutcontrole: alleen de koers van een open positie of
        // koopzone plus de compacte hartslag. Een geraakte stop of doel wordt
        // bevestigd door Kraken of door twee opeenvolgende minuutmetingen;
        // anders blijft het grote register ongemoeid.
        const minute = await runMinuteWatch({ watch: snapshot.watch || null, now, fetcher: fetch, confirmExits: true });
        minuteCheck = minute.check;
        minuteWatch = withWatchConfirmations(snapshot.watch || null, minute.confirmations);
        if (!minute.trigger) {
          const beat = heartbeat({ cadence: snapshot.cadence, awaitingScheduler: snapshot.awaitingScheduler }, now, trustedScheduler);
          if (trustedScheduler && beat.cadence?.alert?.at === now) console.warn('paper_scheduler_alert', JSON.stringify(beat.cadence.alert));
          const budget = paperBudgetStatus(tickBudget, now);
          if (trustedScheduler && budget?.nearLimit) console.warn('paper_budget_warning', JSON.stringify(budget));
          await commitSchedulerTick({ ...snapshot, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), watch: minuteWatch, minuteCheck, stopOk: snapshot.stopOk ?? null, updatedAt: now }, lock);
          lock = null;
          return response.status(200).json({ executionOk: true, status: snapshot.lastCheckOk ? 'healthy' : 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, tradingMode: 'paper', skipped: true, contextRefresh: {status:'deferred_to_scan'}, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), dataHealthy: snapshot.lastCheckOk, budget, minuteCheck, stopOk: snapshot.stopOk ?? null });
        }
        minuteTrigger = { at: now, trigger: minute.trigger, symbol: minute.symbol || null, reason: minute.reason || null,
          confirmedBy: minute.confirmedBy || null,
          regie: minute.scope === "regie" || String(minute.trigger || "").startsWith("regie_") };
        console.info('paper_minute_watch_trigger', JSON.stringify(minuteTrigger));
      }
      // Bewaak de reserve voor minuut-hartslagen en een nooduitstap. Een
      // gewone scan wacht bij een bijna vol budget; bij matige druk mag een
      // selectieve spaarscan lopen zonder nieuwe instappen of proefvarianten.
      // Een grens uit de minuutcontrole mag de reserve gebruiken tot de harde daglimiet.
      const decision = scanBudgetDecision({ budget: tickBudget, now, urgent: Boolean(minuteTrigger) });
      sparse = decision.mode === "sparse";
      if (!decision.ok) {
        const beat = heartbeat({ cadence: snapshot?.cadence, awaitingScheduler: snapshot?.awaitingScheduler }, now, trustedScheduler);
        const guardCheck = { ...(minuteCheck || {}), at: now, status: 'budget_guard', reason: decision.reason };
        await commitSchedulerTick({ ...snapshot, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), watch: minuteWatch, minuteCheck: guardCheck, stopOk: snapshot?.stopOk ?? null, updatedAt: now }, lock);
        lock = null;
        console.warn('paper_budget_guard', JSON.stringify({ at: now, reason: decision.reason, budget: decision.status }));
        return response.status(200).json({ executionOk: true, status: 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, tradingMode: 'paper', skipped: true, contextRefresh: {status:'deferred_to_budget_guard'}, cadence: beat.cadence, awaitingScheduler: Boolean(beat.awaitingScheduler), dataHealthy: snapshot?.lastCheckOk ?? null, budget: decision.status, minuteCheck: guardCheck, stopOk: snapshot?.stopOk ?? null, budgetGuard: decision.reason });
      }
      if (sparse) console.warn('paper_budget_sparse', JSON.stringify({ at: now, reason: decision.reason, budget: decision.status }));
      cycle = await beginPaperCycle(now, { lockToken: lock });
      if (!cycle) { await releasePaperLock(lock).catch(() => {}); lock = null; return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null}); }
    } else {
      // De uurlijkse GitHub-fallback is alleen een volledige scan als de
      // vertrouwde minuutplanner ontbreekt. Zolang die recent draait, leest
      // de fallback alleen de compacte status en verbruikt geen volledige
      // registercyclus.
      if (!trustedScheduler) {
        let recent = null;
        try { recent = await readSchedulerSnapshot({ lane: 'dashboard' }); }
        catch { recent = null; }
        const lastHeartbeat = Number(recent?.cadence?.lastAt);
        if (recent && Number.isFinite(lastHeartbeat) && now - lastHeartbeat <= PLANNER_STALE_MS) {
          return response.status(200).json({ executionOk: true, status: recent.lastCheckOk === false ? 'degraded' : 'healthy',
            ok: recent.lastCheckOk !== false, mode: 'paper', trusted: false, liveTrading: false, tradingMode: 'paper',
            skipped: true, dataHealthy: recent.lastCheckOk ?? null, at: new Date(now).toISOString(),
            cadence: recent.cadence, awaitingScheduler: Boolean(recent.awaitingScheduler),
            contextRefresh: { status: 'deferred_to_trusted_scheduler' }, budget: null,
            minuteCheck: recent.minuteCheck || null, stopOk: recent.stopOk ?? null, lightFallback: true });
        }
      }
      cycle = await beginPaperCycle(now);
      if (!cycle) return response.status(200).json({mode:'paper',trusted:trustedScheduler,liveTrading:false,skipped:true,status:'busy',dataHealthy:null});
      lock = cycle.token;
      snapshot = await readSchedulerSnapshot();
    }
    if (snapshot?.cadence) cycle.state = mergeSchedulerSnapshot(cycle.state, snapshot);
    let state = heartbeat(adoptBudget(extendCurrentTrial(continuePaper(cycle.state, now), now), now), now, trustedScheduler);
    state.ruleVersions = updateRuleVersions(state.ruleVersions, now).ruleVersions;
    if (trustedScheduler && state.cadence?.alert?.at === now) console.warn('paper_scheduler_alert',JSON.stringify(state.cadence.alert));
    // Optionele analyses en koude historie worden niet bij iedere scan geladen.
    // Iedere vijftien minuten lezen we de koude laag, werken we de analyses bij
    // en slaan we die apart op. De officiële papierkern loopt elke scan door.
    const analysisDue = !sparse && (!Number.isFinite(state.analysisAt) || now - state.analysisAt >= ANALYSIS_INTERVAL_MS);
    let runAnalysis = analysisDue;
    if (analysisDue && !cycle.coldLoaded) {
      try {
        const { cold, rawParts, legacyExists } = await readPaperColdState({ component: 'analysis' });
        cycle.coldRawParts = rawParts;
        cycle.coldLegacyExists = legacyExists;
        cycle.coldLoaded = true;
        if (cold) state = mergePaperState(state, cold);
      } catch (error) {
        if (!error?.budget?.reason) throw error;
        runAnalysis = false;
      }
    }
    if (!minuteTrigger && !scanDue(state, now)) {
      state.storageBudget = cycle.budget;
      await commitPaperCycle(state, cycle, { schedulerSnapshot: schedulerSnapshotFor(state, now, { minuteCheck }) }); lock = null;
      const contextRefresh = {status:'deferred_to_scan'};
      return response.status(200).json({ executionOk: true, status: state.lastCheck?.ok ? 'healthy' : 'degraded', mode: 'paper', trusted: trustedScheduler, liveTrading: false, health: state.lastCheck, skipped: true, contextRefresh, cadence: state.cadence, awaitingScheduler: state.awaitingScheduler, dataHealthy: state.lastCheck?.ok, budget: paperBudgetStatus(cycle.budget, now), minuteCheck, stopOk: stopOkFor(state) });
    }
    const analysisTrack = state.analysisTrack || {};
    const shadowSymbol = state.research?.episodes?.findLast(e=>e.openedAt && !e.finishedAt && !e.variants?.structuralExit?.closedAt)?.symbol ?? analysisTrack.shadowSymbol ?? null;
    const shadowSymbols = state.shadowPortfolios ? shadowTrackedSymbols(state.shadowPortfolios)
      : (Array.isArray(analysisTrack.shadowSymbols) ? analysisTrack.shadowSymbols : []);
    const trialSymbols = state.limitOrderTrial || state.multiPositionTrial || state.scaleOutTrial
      ? [...limitTrialTrackedSymbols(state.limitOrderTrial), ...multiTrialTrackedSymbols(state.multiPositionTrial), ...scaleOutTrialTrackedSymbols(state.scaleOutTrial)]
      : (Array.isArray(analysisTrack.trialSymbols) ? analysisTrack.trialSymbols : []);
    const regieSymbols = (Array.isArray(state.regieWatch) ? state.regieWatch : []).map((row) => row?.symbol).filter(Boolean);
    const trialsNeedMarket = state.limitOrderTrial || state.multiPositionTrial || state.scaleOutTrial
      ? (limitTrialNeedsMarket(state.limitOrderTrial) || multiTrialNeedsMarket(state.multiPositionTrial) || scaleOutTrialNeedsMarket(state.scaleOutTrial))
      : Boolean(analysisTrack.trialsNeedMarket);
    const shadowNeeds = state.shadowPortfolios ? shadowNeedsMarket(state.shadowPortfolios) : Boolean(analysisTrack.shadowNeedsMarket);
    const trackedOnly = Boolean(state.position || state.pending) && !shadowNeeds && !trialsNeedMarket;
    const market = await collectMarket(now, [state.position?.symbol, state.pending?.symbol, ...regieSymbols, ...shadowSymbols, ...trialSymbols].filter(Boolean),
      {storageLane:'sources',contextSnapshot:cycle.context,trackedOnly,researchSymbols:state.position || state.pending ? [] : [...new Set([...FOCUS_SYMBOLS,...(shadowSymbol?[shadowSymbol]:[])])]});
    if (state.awaitingScheduler && state.cadence.ready && market.health.entryReady) state.awaitingScheduler = false;
    const evaluatedAt = Date.now();
    const blockerSymbols = runAnalysis ? blockerOutcomeCandleSymbols(state.blockerOutcomes, evaluatedAt) : [];
    const blockerCandles = blockerSymbols.length ? await fetchBlockerOutcomeCandles(blockerSymbols) : null;
    const next = advancePaperTrial(state, market, evaluatedAt, { blockerCandles, observations: runAnalysis, allowEntries: !sparse });
    // Sla een analyseronde over als regime, kandidaten, positie en tellingen
    // gelijk zijn aan de vorige ronde. Forceer na een uur toch een ronde zodat
    // dossiers en validatie niet te oud worden.
    const analysisDigest = runAnalysis ? analysisDigestFor(state, market) : null;
    const skipAnalysis = Boolean(runAnalysis && state.analysisDigest === analysisDigest &&
      Number.isFinite(state.analysisRanAt) && evaluatedAt - state.analysisRanAt < 60 * 60000);
    const optionalAnalysis = runAnalysis && !skipAnalysis;
    // Selectieve spaarmodus slaat alleen optionele research, proefvarianten en
    // nieuwe instappen over. Bestaande posities, stops en live-afwikkeling
    // blijven actief; de paperkern hierboven beslist dus nog steeds over uitstap.
    if (optionalAnalysis) {
      // Bewaar de muntdossiers van SNIPER in het papierregister. Een volledige
      // marktscan vervangt de set; een positiecontrole vult alleen bij.
      if (market.coinDossiers) {
        const beforeDossiers = next.coinDossiers;
        next.coinDossiers = market.health.scanMode === "market" ? market.coinDossiers
          : mergeCoinDossiers(next.coinDossiers, market.coinDossiers);
        next.coinDossiers = updateCoinDossierTracking(beforeDossiers, next.coinDossiers,
          { events: next.events, now: evaluatedAt });
      }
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
    } else if (runAnalysis && market.health?.scanMode === "market" && hasOpenSetupRows(next.research?.setupStudy, evaluatedAt)) {
      // Ook als de analyseronde gelijk blijft: bestaande patronen krijgen op
      // elke ronde een nieuwe pad- en horizonsample binnen het hertimevenster.
      if (refreshSetupStudy(next, market, evaluatedAt)) cycle.coldDirty = true;
    }
    const entryAllowed = !sparse && !state.paused && (!state.endsAt || evaluatedAt < state.endsAt) && !state.awaitingScheduler && state.cadence?.ready !== false && market.health?.entryReady !== false;
    // Ook als de analysecadans een ronde overslaat, blijven open proefposities
    // elke scan op stop, doel, trendbreuk en 72 uur gecontroleerd. Nieuwe
    // instappen mogen alleen in een volledige analyseronde.
    const trialEntryAllowed = optionalAnalysis && entryAllowed;
    const trialsLoaded = optionalAnalysis || cycle.coldLoaded || Boolean(state.shadowPortfolios || state.limitOrderTrial || state.multiPositionTrial || state.scaleOutTrial);
    if (trialsLoaded) {
      const beforeTrials = JSON.stringify([next.shadowPortfolios, next.limitOrderTrial, next.multiPositionTrial, next.scaleOutTrial]);
      next.shadowPortfolios = updateShadowPortfolios(next.shadowPortfolios, market, evaluatedAt, { entryAllowed: trialEntryAllowed });
      next.limitOrderTrial = updateLimitOrderTrial(next.limitOrderTrial, { market, now: evaluatedAt, entryAllowed: trialEntryAllowed });
      next.multiPositionTrial = updateMultiPositionTrial(next.multiPositionTrial, { market, now: evaluatedAt, entryAllowed: trialEntryAllowed });
      next.scaleOutTrial = updateScaleOutTrial(next.scaleOutTrial, { market, now: evaluatedAt, entryAllowed: trialEntryAllowed });
      if (JSON.stringify([next.shadowPortfolios, next.limitOrderTrial, next.multiPositionTrial, next.scaleOutTrial]) !== beforeTrials) cycle.coldDirty = true;
    }
    // Fictieve REGIE-oefenportefeuille draait op de achtergrond, ook zonder
    // open dashboard. Elke 15 minuten houdt de bronnenleesbudget-rem ingebouwd;
    // een grens uit de minuutcontrole forceert meteen een uitstapcontrole.
    let regieAlertRecord = null;
    let regieCurrent = null;
    const regieUrgent = minuteTrigger?.regie === true;
    const regieDue = regieUrgent || !Number.isFinite(next.regieBackgroundAt) || evaluatedAt - next.regieBackgroundAt >= REGIE_BACKGROUND_INTERVAL_MS;
    // Eén bronverzoek per scan voor het orderjournaal en REGIE (plus de
    // achtergrondinvoer als die ronde due is). Twee losse lezingen kostten
    // acht commando's per scan en duwden de bronlaag tegen de daglimiet.
    const scanSourceKeys = regieDue
      ? ["order-journal", "regie-portfolio", "agent-advice", "signals-inbox", "agent-notifications", "agent-track-record"]
      : ["order-journal", "regie-portfolio"];
    let scanSources = null;
    let scanSourcesError = null;
    try {
      const rows = await readSources(scanSourceKeys, { component: 'scan' });
      scanSources = Object.fromEntries(scanSourceKeys.map((key, index) => [key, rows[index]]));
    } catch (error) {
      scanSourcesError = String(error?.message || "source_read_failed").slice(0, 120);
    }
    if (regieDue) {
      try {
        if (scanSourcesError) throw Error(scanSourcesError);
        const regie = await updateBackgroundRegie({ market, ledger: next, now: evaluatedAt,
          entryAllowed: entryAllowed && !regieUrgent, env: process.env, fetcher: fetch,
          readBook: (symbol, at) => readOrderBook({ market: `${symbol}-EUR`, now: at }),
          preloaded: scanSources });
        regieCurrent = regie.portfolio || null;
        next.regieBackgroundAt = evaluatedAt;
        next.regieWatch = regieWatchFor(regie.portfolio?.positions || []);
        next.regieBackground = { at: evaluatedAt, ok: true,
          adviceSource: regie.adviceSource || null, adviceVerdict: regie.adviceVerdict || null,
          changed: Boolean(regie.changed), opened: regie.openedCount ?? (regie.opened ? 1 : 0),
          closed: regie.closedCount ?? (regie.closed ? 1 : 0),
          events: regie.events || 0, added: regie.added || 0, pending: regie.pending || 0,
          failed: regie.delivery?.failed?.length || 0,
          pushed: regie.delivery?.sent?.map((row) => row.channel) || [] };
        if (regie.delivery) regieAlertRecord = { delivery: regie.delivery, items: regie.deliveredItems || regie.addedItems || [] };
        if (regie.changed || regie.events || regie.added || regie.delivery?.failed?.length) {
          console.info("regie_background", JSON.stringify({ at: evaluatedAt, changed: regie.changed,
            adviceSource: regie.adviceSource || null, opened: regie.opened, closed: regie.closed,
            events: regie.events, added: regie.added, pending: regie.pending || 0,
            pushed: regie.delivery?.sent?.map((row) => row.channel) || [],
            failed: regie.delivery?.failed?.length || 0 }));
        }
      } catch (error) {
        next.regieBackground = { at: evaluatedAt, ok: false, error: String(error?.message || "unknown").slice(0, 120) };
        console.warn("regie_background_failed", JSON.stringify({ at: evaluatedAt, error: String(error?.message || "unknown").slice(0, 120) }));
      }
    } else if (scanSources) {
      // De dashboarddesk kan intussen een REGIE-trade hebben gedaan. Lees de
      // actuele portefeuille daarom bij elke volledige scan, ook als de
      // achtergrondronde nog niet aan de beurt is.
      try {
        const currentRegie = normalizeRegiePortfolio(scanSources["regie-portfolio"]);
        regieCurrent = currentRegie;
        next.regieWatch = regieWatchFor(currentRegie.positions);
      } catch { /* behoud de laatst bekende compacte watch */ }
    }
    // Uitvoeringsproef, orderquarantaine en de live-spiegelmodus draaien vóór
    // de echte livehandel. De dry-run verstuurt nooit een order. In de
    // spaarmodus slaan we de optionele uitvoeringsproef en dry-run over.
    if (optionalAnalysis) {
      const activeSymbol = next.position?.symbol || next.pending?.symbol || next.live?.position?.symbol || next.executionTrial?.pending?.symbol || null;
      let orderBook = null;
      if (activeSymbol) {
        try { orderBook = await readOrderBook({ market: `${activeSymbol}-EUR`, now: evaluatedAt }); } catch { /* orderboek optioneel */ }
      }
      next.executionPolicyTrial = updateExecutionPolicyTrial(next.executionPolicyTrial, { portfolio: next,
        quote: market.quotes?.[activeSymbol] || null, orderBook, market, now: evaluatedAt, env: process.env }).trial;
      next.liveDryRun = (await updateLiveDryRun(next.liveDryRun, { state: next, market, orderBook, env: process.env, fetcher: fetch, now: evaluatedAt })).state;
    }
    if (optionalAnalysis) {
      const latestShadow = next.research?.episodes?.findLast(e => e.openedAt && !e.finishedAt && !e.variants?.structuralExit?.closedAt)?.symbol || null;
      next.analysisTrack = {
        shadowSymbol: latestShadow,
        shadowSymbols: shadowTrackedSymbols(next.shadowPortfolios),
        trialSymbols: [...limitTrialTrackedSymbols(next.limitOrderTrial), ...multiTrialTrackedSymbols(next.multiPositionTrial), ...scaleOutTrialTrackedSymbols(next.scaleOutTrial)],
        shadowNeedsMarket: shadowNeedsMarket(next.shadowPortfolios),
        shadowActive: Object.values(next.shadowPortfolios?.items || {}).some((item) => item?.position || item?.pending),
        trialsNeedMarket: limitTrialNeedsMarket(next.limitOrderTrial) || multiTrialNeedsMarket(next.multiPositionTrial) || scaleOutTrialNeedsMarket(next.scaleOutTrial)
      };
    }
    if (runAnalysis) {
      next.analysisDigest = analysisDigest;
      next.analysisAt = evaluatedAt;
      if (skipAnalysis) next.analysisSkippedAt = evaluatedAt;
      else {
        next.analysisRanAt = evaluatedAt;
        cycle.coldDirty = true;
        cycle.coldLoaded = true;
      }
    }
    const journalAudit = await auditOrderJournal({ state: next, env: process.env, fetcher: fetch, now: evaluatedAt,
      prefetched: scanSources ? scanSources["order-journal"] : undefined, prefetchError: scanSourcesError });
    if (journalAudit.blocked && next.tradingMode === "live") stopLive(next, "order_journal_quarantine", evaluatedAt, liveCaps(process.env, next.live?.limitOverride));
    market.health.completedAt = evaluatedAt;
    market.health.durationMs = evaluatedAt - now;
    if (optionalAnalysis) recordCheck(next, market, now, state);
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
    next.storageBudget = cycle.budget;
    const alerted = await deliverCronAlerts(next, { now: evaluatedAt });
    next.alertState = alerted.state.alertState;
    if (alerted.state.weeklyReportAt) next.weeklyReportAt = alerted.state.weeklyReportAt;
    let alertDelivery = next.alertDelivery;
    if (regieAlertRecord?.delivery) {
      alertDelivery = recordAlertDelivery(alertDelivery, regieAlertRecord.delivery, regieAlertRecord.items, evaluatedAt);
    }
    next.alertDelivery = recordAlertDelivery(alertDelivery, alerted.delivery, alerted.items, evaluatedAt);
    next.scanChecklist = buildScanChecklist({ market: { health: market.health, selectedMarket: market.selectedMarket
      || (market.universeMarkets || []).find((row) => row.symbol === (next.position?.symbol || next.pending?.symbol))
      || market.universeMarkets?.[0] || null, universeMarkets: market.universeMarkets, quotes: market.quotes,
      coinDossiers: next.coinDossiers || market.coinDossiers }, state: next, now: evaluatedAt,
      alertItems: alerted.items, delivery: alerted.delivery });
    // Dagelijkse reservekopie van het papierregister en de REGIE-portefeuille.
    // De kopie valt onder de papierlaag, zodat de bronlaag-tempogrens de
    // reservekopie nooit kan blokkeren. De terugzetproef draait vóór de
    // schrijfactie; een mislukking blokkeert de cyclus nooit en probeert het
    // later opnieuw.
    const backupDay = new Date(evaluatedAt).toISOString().slice(0, 10);
    const lastBackupAttempt = Number(next.backup?.lastAttemptAt || 0);
    // Een mislukte kopie probeert het bij de volgende scan opnieuw in plaats
    // van een heel uur te wachten; een geslaagde kopie stopt tot de volgende
    // UTC-dag. Alleen een volledige scan komt hier, dus hoogstens elke 5 min.
    if (next.backup?.day !== backupDay && (!lastBackupAttempt || evaluatedAt - lastBackupAttempt >= 60000)) {
      try {
        let backupLedger = next;
        if (!cycle.coldLoaded) {
          try {
            const { cold } = await readPaperColdState({ component: 'backup' });
            if (cold) backupLedger = mergePaperState(next, cold);
          } catch (error) { if (!error?.budget?.reason) throw error; }
        }
        const regieForBackup = regieCurrent || normalizeRegiePortfolio(await readSource("regie-portfolio", { component: 'backup' }));
        const copy = buildBackup({ ledger: backupLedger, regiePortfolio: regieForBackup, now: evaluatedAt });
        const proof = verifyBackup(copy, { now: evaluatedAt });
        if (proof.ok) {
          await writeSource("backup-daily", copy, { lane: "paper", component: "backup" });
          next.backup = { day: backupDay, at: evaluatedAt, ok: true, digest: copy.digest,
            ledgerCash: proof.summary?.ledger?.cash ?? null, ledgerEvents: proof.summary?.ledger?.events ?? 0,
            regiePositions: proof.summary?.regie?.positions?.length ?? 0, regieTrades: proof.summary?.regie?.trades ?? 0 };
          console.info("paper_backup_ok", JSON.stringify({ at: evaluatedAt, day: backupDay, digest: copy.digest }));
        } else {
          next.backup = { day: next.backup?.day ?? null, lastAttemptAt: evaluatedAt, ok: false, error: "backup_verify_failed" };
          console.warn("paper_backup_failed", JSON.stringify({ at: evaluatedAt, failed: proof.checks.filter((row) => !row.ok).map((row) => row.name) }));
        }
      } catch (error) {
        next.backup = { day: next.backup?.day ?? null, lastAttemptAt: evaluatedAt, ok: false, error: String(error?.message || "unknown").slice(0, 120) };
        console.warn("paper_backup_failed", JSON.stringify({ at: evaluatedAt, error: next.backup.error }));
      }
    }
    const finalMinuteCheck = minuteTrigger
      ? { ...(minuteCheck || { at: now, symbols: [], checked: 0 }), at: evaluatedAt, status: 'triggered', trigger: minuteTrigger.trigger, symbol: minuteTrigger.symbol, reason: minuteTrigger.reason, confirmedBy: minuteTrigger.confirmedBy || null }
      : (minuteCheck || snapshot?.minuteCheck || null);
    if (finalMinuteCheck) next.minuteCheck = finalMinuteCheck;
    await commitPaperCycle(next, cycle, { schedulerSnapshot: schedulerSnapshotFor(next, evaluatedAt, { minuteCheck: finalMinuteCheck }), coldChanged: cycle.coldDirty }); lock = null;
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
    return response.status(200).json({ executionOk: true, status: market.health.ok ? "healthy" : "degraded", contextRefresh, ok: market.health.ok, mode: "paper", trusted: trustedScheduler, liveTrading: next.tradingMode === "live", tradingMode: next.tradingMode === "live" ? "live" : "paper", liveStatus: live.status, at: new Date(now).toISOString(), cadence: next.cadence, awaitingScheduler: Boolean(next.awaitingScheduler), dataHealthy: market.health.ok, health: market.health, startedAt: next.startedAt, endsAt: next.endsAt, pending: next.pending?.symbol || null, position: next.position?.symbol || null, reviewed: Boolean(next.reviewedAt), budget: paperBudgetStatus(cycle.budget, evaluatedAt), budgetMode: sparse ? "sparse" : "full", backup: next.backup || null, minuteCheck: finalMinuteCheck, stopOk: stopOkFor(next) });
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

