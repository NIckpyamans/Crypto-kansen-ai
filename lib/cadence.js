import { initialLedger } from './paper.js';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EXTENSION_ID = 'paper-week-extension-2026-09-26';
const ORIGINAL_END = Date.parse('2026-09-29T12:11:07.512Z');
const EXTENDED_END = ORIGINAL_END + WEEK_MS;
const CONTINUATION_ID = 'paper-continuous-2026-10-09';
// cron-job.org can deliver adjacent minute calls 40s/80s apart when one is
// late. Count each distinct delivery, but never bridge a gap over 90s.
export const MIN_TRUSTED_GAP_MS = 30000;
export const MAX_TRUSTED_GAP_MS = 90000;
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
  if (state?.mode !== 'paper' || state.initialCash !== 5 || !Number.isFinite(state.startedAt) ||
      !Number.isFinite(state.cash) || !Array.isArray(state.events)) throw Error('paper_state_unrecognized');
  if (state.events.some(e => e.id === CONTINUATION_ID)) return state;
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
export function prepareWeek(state) {
  if (state.strategyVersion === 'fast-paper-1' || !state.reviewedAt || state.position || state.pending) return state;
  return { ...initialLedger(), strategyVersion: 'fast-paper-1', awaitingScheduler: true,
    research: state.research,
    previousTrials: [...(state.previousTrials || []), { ...state, previousTrials: undefined, research: undefined }] };
}
export function heartbeat(state, now, trusted) {
  const next = structuredClone(state);
  const c = next.cadence || { streak: 0, checks: 0, delayed: 0, maxGapMs: 0, ready: false };
  if (trusted) {
    const gap = c.lastAt ? now - c.lastAt : null;
    if (gap === null || gap >= MIN_TRUSTED_GAP_MS) {
      c.daily ||= {};
      const day = schedulerDay(now);
      const daily = c.daily[day] ||= {calls:0,missed:0,longestGapMs:0,delayed:0,dataFailures:0};
      daily.calls++;
      if (gap !== null) {
        daily.longestGapMs = Math.max(daily.longestGapMs,gap);
        // Allow 15 seconds of delivery jitter before counting a missing minute.
        daily.missed += Math.max(0,Math.floor((gap-15000)/60000));
        if (gap > MAX_TRUSTED_GAP_MS) daily.delayed++;
      }
      if (daily.delayed >= 2 && daily.missed >= 2 && c.lastAlertDay !== day) {
        c.lastAlertDay = day;
        c.alert = { day, at:now, missed:daily.missed, longestGapMs:daily.longestGapMs,
          reason:'scheduler_delivery_gaps' };
      }
      for (const key of Object.keys(c.daily).sort().slice(0,-14)) delete c.daily[key];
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
        c.recentLongGaps = [...(c.recentLongGaps || []), { at: now, gapMs: gap }].slice(-50);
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
export function scanDue(state, now) {
  const interval = state.position || state.pending ? 60000 : 300000;
  return !state.lastCheck || now - state.lastCheck.checkedAt >= interval - 5000;
}
