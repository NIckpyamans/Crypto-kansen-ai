import { initialLedger } from './paper.js';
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
