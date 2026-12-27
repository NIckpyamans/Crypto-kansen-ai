import { initialLedger } from './paper.js';
import { PAPER_BUDGET_EUR } from './config.js';
const LEGACY_BUDGET_EUR = 5;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EXTENSION_ID = 'paper-week-extension-2026-09-26';
const ORIGINAL_END = Date.parse('2026-09-29T12:11:07.512Z');
const EXTENDED_END = ORIGINAL_END + WEEK_MS;
const CONTINUATION_ID = 'paper-continuous-2026-10-09';
// cron-job.org can deliver adjacent minute calls 40s/80s apart when one is
// late. Count each distinct delivery, but never bridge a gap over 90s.
export const MIN_TRUSTED_GAP_MS = 30000;
export const MAX_TRUSTED_GAP_MS = 90000;
export const HOT_RECENT_GAP_LIMIT = 5;
export const SCAN_INTERVAL_MS = 300000;
export const SCAN_OVERDUE_MS = SCAN_INTERVAL_MS + 15000;
export const schedulerDay = at => new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Amsterdam',year:'numeric',month:'2-digit',day:'2-digit'}).format(at);

// One approved extension of the currently running €5 trial. Keep its ledger,
// balance, publications and trade history intact; do not extend future trials.
export function extendCurrentTrial(state, now) {
  if (state.mode !== 'paper' || !state.startedAt || state.endsAt !== ORIGINAL_END ||
      state.paused || state.reviewedAt || (state.events || []).some(e => e.id === EXTENSION_ID)) return state;
  const next = structuredClone(state);
  next.endsAt = ORIGINAL_END + WEEK_MS;
  next.events.push({type:'trial-extended',id:EXTENSION_ID,at:now,previousEndsAt:ORIGINAL_END,endsAt:next.endsAt,days:7});
  return next;
}
// Resume only the known €5 register after its approved end. Never create a new
// ledger, backfill missed scans, or alter an unrelated paper trial.
export function continuePaper(state, now) {
  if (state?.mode !== 'paper' || ![LEGACY_BUDGET_EUR, PAPER_BUDGET_EUR].includes(state.initialCash) || !Number.isFinite(state.startedAt) ||
      !Number.isFinite(state.cash) || !Array.isArray(state.events)) throw Error('paper_state_unrecognized');
  if (state.events.some(e => e.id === CONTINUATION_ID) || state.initialCash === PAPER_BUDGET_EUR) return state;
  if (state.endsAt !== EXTENDED_END) throw Error('paper_continuation_unrecognized');
  const next = structuredClone(state);
  next.events.push({type:'paper-continued', id:CONTINUATION_ID, at:now,
    previousEndsAt:next.endsAt, previousReviewedAt:next.reviewedAt});
  next.endsAt = null;
  next.lastReviewAt = next.reviewedAt || null;
  next.reviewedAt = null;
  next.paused = false;
  next.awaitingScheduler = true;
  return next;
}
// One-time move from the old €5 register to the current €50 budget. The old
// trial is archived untouched and the new register starts flat with the new
// cash. An open position or pending entry waits until it is closed or expired.
export function adoptBudget(state, now) {
  if (state?.mode !== 'paper' || state.initialCash === PAPER_BUDGET_EUR) return state;
  if (state.initialCash !== LEGACY_BUDGET_EUR) return state;
  if (state.position || state.pending) return state;
  const { previousTrials, ...carry } = state;
  const archived = { ...carry, research: undefined, shadowPortfolios: undefined };
  return {
    ...carry,
    initialCash: PAPER_BUDGET_EUR, cash: PAPER_BUDGET_EUR,
    realized: 0, wins: 0, losses: 0, paused: false, reviewedAt: null,
    pending: null, position: null, startedAt: now, endsAt: null,
    events: [{ type: 'budget-changed', at: now, from: state.initialCash, to: PAPER_BUDGET_EUR }],
    previousTrials: [...(Array.isArray(previousTrials) ? previousTrials : []), archived]
  };
}
export function prepareWeek(state) {
  if (state.strategyVersion === 'fast-paper-1' || !state.reviewedAt || state.position || state.pending) return state;
  return { ...initialLedger(), strategyVersion: 'fast-paper-1', awaitingScheduler: true,
    research: state.research,
    previousTrials: [...(state.previousTrials || []), { ...state, previousTrials: undefined, research: undefined }] };
}
// The hot minute snapshot keeps only today's counter row and the last few
// long gaps. Full multi-day history stays bounded in the paper ledger and is
// merged back for readers by mergeSchedulerSnapshot().
export function liteCadence(cadence) {
  if (!cadence || typeof cadence !== 'object') return cadence || null;
  const days = Object.entries(cadence.daily && typeof cadence.daily === 'object' ? cadence.daily : {})
    .sort(([a], [b]) => a.localeCompare(b));
  const latest = days.length ? days[days.length - 1] : null;
  const lite = { ...cadence };
  if (latest) lite.daily = { [latest[0]]: latest[1] };
  else if (lite.daily) lite.daily = {};
  if (Array.isArray(cadence.recentLongGaps)) lite.recentLongGaps = cadence.recentLongGaps.slice(-HOT_RECENT_GAP_LIMIT);
  return lite;
}
export function heartbeat(state, now, trusted, { hot = false } = {}) {
  const next = structuredClone(state);
  const c = next.cadence || { streak: 0, checks: 0, delayed: 0, maxGapMs: 0, ready: false };
  if (trusted) {
    const gap = c.lastAt ? now - c.lastAt : null;
    if (gap === null || gap >= MIN_TRUSTED_GAP_MS) {
      c.daily ||= {};
      const day = schedulerDay(now);
      const daily = c.daily[day] ||= {calls:0,missed:0,longestGapMs:0,delayed:0,dataFailures:0};
      daily.calls++;
      if (!Number.isFinite(daily.firstAt)) daily.firstAt = now;
      daily.lastAt = now;
      if (gap !== null) {
        daily.longestGapMs = Math.max(daily.longestGapMs,gap);
        if (gap > MAX_TRUSTED_GAP_MS) daily.delayed++;
      }
      // Measure the whole day instead of differencing every gap. A one-minute
      // scheduler jitters by seconds: the old per-gap rounding counted every
      // late delivery as a missing minute while the following early delivery
      // added nothing back, so a healthy planner showed dozens of "missed"
      // minutes. Elapsed minutes minus processed calls cancels that jitter out.
      daily.expected = Math.round(Math.max(0, daily.lastAt - daily.firstAt) / 60000) + 1;
      daily.missed = Math.max(0, daily.expected - daily.calls);
      daily.coveragePercent = Math.min(100, Math.round(1000 * daily.calls / daily.expected) / 10);
      if (daily.delayed >= 2 && daily.missed >= 2 && c.lastAlertDay !== day) {
        c.lastAlertDay = day;
        c.alert = { day, at:now, missed:daily.missed, longestGapMs:daily.longestGapMs,
          reason:'scheduler_delivery_gaps' };
      }
      if (hot) c.daily = { [day]: daily };
      else for (const key of Object.keys(c.daily).sort().slice(0,-14)) delete c.daily[key];
      c.streak = gap !== null && gap <= MAX_TRUSTED_GAP_MS ? c.streak + 1 : 1;
      c.checks++;
      if (gap !== null && gap > MAX_TRUSTED_GAP_MS) {
        c.delayed++;
        // Re-arm the explicit scheduler gate after any untrusted interruption.
        // The engine already blocks on cadence.ready; this also keeps status and
        // monitoring truthful until six fresh trusted heartbeats are rebuilt.
        next.awaitingScheduler = true;
      }
      if (gap !== null && gap > 75000) {
        c.recentLongGaps = [...(c.recentLongGaps || []), { at: now, gapMs: gap }].slice(-(hot ? HOT_RECENT_GAP_LIMIT : 50));
      }
      c.lastGapMs = gap;
      c.maxGapMs = Math.max(c.maxGapMs, gap || 0);
      c.lastAt = now;
    }
  }
  c.ready = c.streak >= 6 && now - c.lastAt <= MAX_TRUSTED_GAP_MS;
  next.cadence = c;
  return next;
}
// One scan cadence for every paper state. The minute scheduler still records a
// heartbeat every minute, but a full scan costs about 0.5 MB and 15 Redis
// commands; scanning an open or shadow position every minute would exceed the
// 220 MB and 13,500 command daily paper budget.
export function scanDue(state, now) {
  return !state.lastCheck || now - state.lastCheck.checkedAt >= SCAN_INTERVAL_MS - 5000;
}

// One honest planner reading for the dashboard, the secured review and ops.
// `verdict` says whether minute deliveries arrive, not whether a scan ran.
export const PLANNER_STALE_MS = 15 * 60000;
export function plannerSummary(cadence = {}, now = Date.now()) {
  const c = cadence || {};
  const lastAt = Number.isFinite(c.lastAt) ? c.lastAt : null;
  const ageMs = lastAt === null ? null : Math.max(0, now - lastAt);
  const [day, today] = Object.entries(c.daily || {}).sort(([a], [b]) => b.localeCompare(a))[0] || [];
  const expected = Number.isFinite(today?.expected) ? today.expected : null;
  const received = Number.isFinite(today?.calls) ? today.calls : 0;
  const alive = ageMs !== null && ageMs <= MAX_TRUSTED_GAP_MS;
  const stopped = ageMs !== null && ageMs > PLANNER_STALE_MS;
  const verdict = lastAt === null ? 'no_delivery' : stopped ? 'stopped' : alive ? (c.ready ? 'healthy' : 'rebuilding') : 'late';
  return { day: day || null, lastAt, ageMs, alive, stopped, verdict,
    ready: Boolean(c.ready && alive), streak: Number.isFinite(c.streak) ? c.streak : 0,
    expected, received, missing: Number.isFinite(today?.missed) ? today.missed : 0,
    coveragePercent: expected ? Math.min(100, Math.round(1000 * received / expected) / 10) : null,
    longestGapMs: Number.isFinite(today?.longestGapMs) ? today.longestGapMs : (c.maxGapMs || 0),
    delayed: Number.isFinite(today?.delayed) ? today.delayed : 0,
    alert: c.alert?.day === day ? c.alert : null };
}
