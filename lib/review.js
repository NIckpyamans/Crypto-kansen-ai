import { MAX_TRUSTED_GAP_MS, schedulerDay } from './cadence.js';
import { researchSummary } from './research.js';
import { focusResearchSummary } from './focus-research.js';
export function paperReview(state, now = Date.now()) {
  const events = state.events || [];
  const baseline = events.findLast(event => event.type === 'paper-baseline');
  const counts = {};
  for (const event of events) counts[event.type] = (counts[event.type] || 0) + 1;
  return { sourceVersion: state.sourceVersion, health: state.lastCheck || null, mode: 'paper', liveTrading: false, cadence: state.cadence ? {...state.cadence, ready:state.cadence.ready && now-state.cadence.lastAt<=MAX_TRUSTED_GAP_MS, ageMs:now-state.cadence.lastAt} : null, awaitingScheduler: state.awaitingScheduler, strategyVersion: state.strategyVersion, previousTrials: (state.previousTrials || []).map(p => ({startedAt:p.startedAt,endsAt:p.endsAt,cash:p.cash,realized:p.realized,wins:p.wins,losses:p.losses})), startedAt: state.startedAt, endsAt: state.endsAt,
    storageBudget: state.storageBudget || null,
    paused: state.paused, reviewedAt: state.reviewedAt, lastReviewAt: state.lastReviewAt || null, cash: state.cash, realized: state.realized,
    wins: state.wins, losses: state.losses, counts, position: state.position?.symbol || null,
    pending: state.pending?.symbol || null,
    paperPhase: baseline ? { startedAt:baseline.at, openingCash:baseline.cash, adjustment:baseline.adjustment,
      realized:state.realized-baseline.previousRealized } : null,
    extensions: events.filter(e => e.type === 'trial-extended'),
    trades: events.filter(e => ['published','opened','closed','expired','invalidated','signal-rejected'].includes(e.type)),
    lastCheckAt: state.lastCheck?.checkedAt || null, diagnostics: state.diagnostics || null, timingAudit: state.timingAudit ? {...state.timingAudit,samples:state.timingAudit.samples.slice(-120),retainedSamples:state.timingAudit.samples.length,overdueMs:Math.max(0,now-(state.lastCheck?.checkedAt||now)-(state.position||state.pending?75000:315000))} : null, publicationAudit: publicationAudit(events),
    historicalReasonsAvailable: Boolean(state.diagnostics), research: researchSummary(state.research), focusResearch: focusResearchSummary(state.focusResearch) };
}

export function recordCheck(state, market, now, before = state) {
  const previous = before.lastCheck?.checkedAt;
  const summary = state.diagnostics || { since: now, checks: 0, incomplete: 0, delayed: 0, maxGapMs: 0, reasons: {} };
  summary.checks++;
  const mode = market.health.scanMode || 'market';
  summary.byMode ||= {};
  const measurement = summary.byMode[mode] ||= {checks:0,lastAt:null,maxGapMs:0};
  if (measurement.lastAt) measurement.maxGapMs=Math.max(measurement.maxGapMs,now-measurement.lastAt);
  measurement.lastAt=now;measurement.checks++;
  if (!market.health.ok) summary.incomplete++;
  if (!market.health.ok && state.cadence?.daily) {
    const daily = state.cadence.daily[schedulerDay(now)];
    if (daily) daily.dataFailures++;
  }
  // Daily source and candle availability are scan observations, separate from
  // trusted scheduler delivery. Keep bounded aggregates without raw prices.
  const day=schedulerDay(now);
  const report=summary.daily ||= {};
  const row=report[day] ||= {scans:0,sources:{},intervals:{}};
  row.scans++;
  for (const [source,available] of Object.entries(market.health.sources||{})) {
    if (source.startsWith('coingecko')) {
      const record=market.context?.sources?.[source==='coingeckoGlobal'?'global':'coins'];
      if (!record?.attemptedAt || record.error==='optional_disabled_no_key') continue;
    }
    const item=row.sources[source] ||= {checks:0,failures:0};
    item.checks++; if (!available) item.failures++;
  }
  for (const [symbol,frames] of Object.entries(market.health.frames||{})) {
    for (const interval of ['fiveMinute','fifteenMinute','oneHour','fourHour','oneDay']) {
      const item=row.intervals[interval] ||= {checks:0,failures:0,reasons:{}};
      item.checks++;
      if (!frames[interval]?.available) {
        item.failures++;
        const reason=frames[interval]?.error||frames[interval]?.reason||'unknown';
        item.reasons[reason]=(item.reasons[reason]||0)+1;
      }
    }
  }
  for (const key of Object.keys(report).sort().slice(0,-14)) delete report[key];
  const gap = previous ? now - previous : 0;
  const expectedMs = before.position || before.pending ? 60000 : 300000;
  const audit = state.timingAudit ||= {since:now,checks:0,missed:0,samples:[]};
  const missed = previous ? Math.max(0, Math.floor((gap - 15000) / expectedMs)) : 0;
  audit.checks++; audit.missed += missed;
  audit.samples.push({at:now,mode,expectedMs,gapMs:gap,missed,healthy:market.health.ok,durationMs:market.health.durationMs});
  audit.samples = audit.samples.slice(-3000);
  if (gap > (before.position || before.pending ? 75000 : 315000)) summary.delayed++;
  summary.maxGapMs = Math.max(summary.maxGapMs, gap);
  const decisions = market.candidates.map(c => {
    const reasons = [];
    if (market.regime === 'risk-off' || market.regime === 'unknown') reasons.push('market_regime');
    if (!c.technical?.available) reasons.push('missing_candles');
    else {
      if (!c.technical.aligned) reasons.push('trend_not_aligned');
      if (!c.technical.structure) reasons.push('no_breakout_or_retest');
      if (!c.technical.volumeConfirmed) reasons.push('volume_not_confirmed');
    }
    if (c.externalCheck?.status === 'divergent') reasons.push('cross_exchange_divergence');
    if (market.health.entryReady === false) reasons.push('market_data_incomplete');
    if (c.verticalMove) reasons.push('vertical_move');
    if (!c.momentumAligned) reasons.push('momentum_not_aligned');
    if (!c.plan?.valid) reasons.push('cost_or_risk_limit');
    if (state.awaitingScheduler) reasons.push('awaiting_scheduler');
    else if (state.paused || (state.endsAt && now >= state.endsAt)) reasons.push('trial_ended');
    for (const reason of reasons) summary.reasons[reason] = (summary.reasons[reason] || 0) + 1;
    return { symbol: c.symbol, confirmed: Boolean(c.confirmed), reasons };
  });
  if (!decisions.length && market.health.entryReady === false) summary.reasons.market_data_incomplete = (summary.reasons.market_data_incomplete || 0) + 1;
  summary.lastDecisions = decisions;
  state.diagnostics = summary;
}


export function publicationAudit(events) {
  const rows = []; let published = null;
  for (const event of events) {
    if (event.type === 'published') published = event;
    if (['expired','invalidated','cancelled'].includes(event.type)) published = null;
    if (event.type === 'opened') {
      const matches = published?.signal?.symbol === event.symbol;
      rows.push({symbol:event.symbol,publishedAt:matches?published.at:null,openedAt:event.at,beforeEntry:Boolean(matches && published.at < event.at)});
      published = null;
    }
  }
  return rows;
}

