import { initialLedger } from './paper.js';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EXTENSION_ID = 'paper-week-extension-2026-09-26';
const ORIGINAL_END = Date.parse('2026-09-29T12:11:07.512Z');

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
export function prepareWeek(state) {
  if (state.strategyVersion === 'fast-paper-1' || !state.reviewedAt || state.position || state.pending) return state;
  return { ...initialLedger(), strategyVersion: 'fast-paper-1', awaitingScheduler: true,
    previousTrials: [...(state.previousTrials || []), { ...state, previousTrials: undefined }] };
}
export function heartbeat(state, now, trusted) {
  const next = structuredClone(state);
  const c = next.cadence || { streak: 0, checks: 0, delayed: 0, maxGapMs: 0, ready: false };
  if (trusted) {
    const gap = c.lastAt ? now - c.lastAt : null;
    if (gap === null || gap >= 45000) {
      c.streak = gap !== null && gap <= 75000 ? c.streak + 1 : 1;
      c.checks++;
      if (gap !== null && gap > 75000) c.delayed++;
      c.maxGapMs = Math.max(c.maxGapMs, gap || 0);
      c.lastAt = now;
    }
  }
  c.ready = c.streak >= 6 && now - c.lastAt <= 75000;
  next.cadence = c;
  return next;
}
export function scanDue(state, now) {
  const interval = state.position || state.pending ? 60000 : 300000;
  return !state.lastCheck || now - state.lastCheck.checkedAt >= interval - 5000;
}
