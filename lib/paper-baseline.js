const ID = 'paper-baseline-20-2026-11-20';
export function startPaper20(state, market, now, trusted) {
  if (!trusted || state.mode !== 'paper' || state.initialCash !== 5 ||
      state.paused || state.position || state.pending || state.awaitingScheduler ||
      !state.cadence?.ready || !market.health.entryReady ||
      !Number.isFinite(state.cash) || state.cash < 0 || state.cash > 20 ||
      state.events.some(event => event.id === ID)) return state;
  const event = { type:'paper-baseline', id:ID, at:now, previousCash:state.cash,
    adjustment:20-state.cash, cash:20, previousRealized:state.realized };
  return {...state, cash:20, events:[...state.events,event]};
}
