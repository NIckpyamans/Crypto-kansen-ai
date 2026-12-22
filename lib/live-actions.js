// Eigenaarsacties voor de livehandel: de nooduitstap voor een gevolgde positie
// en het veilig herstellen van een openstaande of onzekere order vanuit het
// dashboard. De bot plaatst hierbij nooit vanzelf een tweede order.
import { cancelProtectiveStop, liveCaps, operatorId, placeProtectiveStop, settle, stopLive } from './live.js';
import { applyBuyFill, applySellFill, isTerminalOrderStatus, pendingOrderFrom, reconcilePendingOrder } from './order-recovery.js';
import { getOrder, placeMarketSell } from './bitvavo-order.js';
import { lookupUncertainPending } from './live-reconcile.js';

const AUDIT_LIMIT = 50;

// Nooduitstap voor de eigenaar: verkoopt alleen de gevolgde live-positie
// onmiddellijk tegen markt, annuleert eerst de beschermende stop en zet de
// livehandel daarna uit. Zonder gevolgde live-positie doet deze functie niets.
export async function emergencyExitLive(state, { env = process.env, fetcher = fetch, now = Date.now(), attempts = 4, waitMs = 400 } = {}) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  const caps = liveCaps(env);
  const tracked = book.position;
  if (!tracked || !(Number(tracked.units) > 0)) return { status: 'no_position' };
  const log = entry => { book.audit = [...(book.audit || []), { ...entry, at: now }].slice(-AUDIT_LIMIT); };
  const units = Math.floor(Number(tracked.units) * 0.999 * 1e8) / 1e8;
  if (!(units > 0)) {
    stopLive(state, 'sell_amount_unavailable', now, caps);
    return { status: 'aborted', reason: 'sell_amount_unavailable' };
  }
  try {
    let order = null, stopInfo = null;
    if (book.stopOrder) {
      const stopped = await cancelProtectiveStop({ state, book, caps, env, fetcher, now, log });
      if (stopped.abort) return { status: 'aborted', reason: stopped.reason };
      stopInfo = stopped.stopOrder || null;
      if (stopped.filledOrder) order = stopped.filledOrder;
    }
    const sellIntent = { side: 'sell', market: tracked.market, symbol: tracked.symbol, amount: units,
      operatorId: operatorId('exit', now, tracked.symbol) };
    if (!order) {
      book.pendingOrder = pendingOrderFrom({ intent: sellIntent, now });
      const sent = await placeMarketSell({ market: tracked.market, amount: units,
        operatorId: sellIntent.operatorId, referencePrice: tracked.entry ?? null, env, fetcher, now });
      book.pendingOrder = pendingOrderFrom({ intent: sellIntent, order: sent, existing: book.pendingOrder, now });
      order = await settle(sent, { market: tracked.market, env, fetcher, now, attempts, waitMs });
      book.pendingOrder = pendingOrderFrom({ intent: sellIntent, order, existing: book.pendingOrder, now });
    }
    const applied = applySellFill({ book, tracked, order, intent: sellIntent, requestedAmount: units, now });
    Object.assign(book, applied.book);
    delete book.stopOrder;
    if (isTerminalOrderStatus(order.status)) delete book.pendingOrder;
    log({ type: 'live-emergency-exit', symbol: tracked.symbol, orderId: order.orderId || null,
      pnlEur: applied.pnlEur ?? null, soldUnits: applied.soldUnits ?? 0 });
    if (applied.status !== 'filled') {
      const reason = applied.status === 'partial' ? 'sell_partially_filled' : 'emergency_exit_failed';
      stopLive(state, reason, now, caps);
      return { status: 'aborted', reason, soldUnits: applied.soldUnits || 0 };
    }
    stopLive(state, 'emergency_exit', now, caps);
    return { status: 'ok', position: null, pnlEur: applied.pnlEur, orderId: order.orderId || null };
  } catch (error) {
    const message = String(error?.message || 'emergency_exit_failed').slice(0, 120);
    log({ type: 'live-emergency-exit-failed', symbol: tracked.symbol, reason: message });
    stopLive(state, message === 'bitvavo_connection_failed' ? 'emergency_exit_uncertain' : message, now, caps);
    return { status: 'aborted', reason: message };
  }
}

// Veilige herstelactie vanuit het dashboard voor een openstaande of onzekere
// order. Een order met order-id wordt bij Bitvavo opgevraagd en afgeboekt; een
// order zonder order-id vraagt eerst expliciete bevestiging dat er niets is
// gevuld. De bot stuurt nooit automatisch een tweede order.
export async function recoverOrderOnDemand(state, { env = process.env, fetcher = fetch, now = Date.now(), confirmNoFill = false } = {}) {
  const book = state.live ||= { audit: [], position: null, trades: [], blocked: null };
  const pending = book.pendingOrder;
  if (!pending) return { status: 'none' };
  const log = entry => { book.audit = [...(book.audit || []), { ...entry, at: now }].slice(-AUDIT_LIMIT); };
  // Zonder order-id zoeken we eerst veilig in open orders, recente trades en
  // een saldomomentopname van vóór de order. Alleen als dat geen uitsluitsel
  // geeft, blijft handmatige bevestiging nodig. Met een order-id vragen we
  // altijd eerst de echte status op.
  let fresh = null;
  if (!pending.orderId) {
    const lookup = await lookupUncertainPending({ pending, book, env, fetcher, now });
    if (lookup.found && lookup.order?.orderId) {
      fresh = lookup.order;
      book.pendingOrder = pendingOrderFrom({ intent: pending, order: fresh, existing: pending, now });
      log({ type: 'order-recovery-found', side: pending.side, symbol: pending.symbol || null,
        orderId: fresh.orderId, via: lookup.via || 'lookup' });
    } else if (lookup.noFill) {
      delete book.pendingOrder;
      log({ type: 'order-recovery-auto-cleared', side: pending.side, symbol: pending.symbol || null,
        reason: 'balance_unchanged', via: lookup.via || 'balance_snapshot' });
      return { status: 'cleared', automatic: true, side: pending.side, symbol: pending.symbol || null };
    } else if (!confirmNoFill) {
      return { status: 'uncertain', requiresConfirmation: true, pendingOrder: pending,
        ...(lookup.reason ? { lookupReason: lookup.reason } : {}) };
    } else {
      delete book.pendingOrder;
      log({ type: 'order-recovery-cleared', symbol: pending.symbol || null, reason: 'manual_no_fill_confirmed' });
      return { status: 'cleared', side: pending.side, symbol: pending.symbol || null };
    }
  }
  if (!fresh) {
    try { fresh = await getOrder({ market: pending.market, orderId: pending.orderId, env, fetcher, now }); }
    catch (error) {
      return { status: 'still_open', pendingOrder: book.pendingOrder,
        message: 'Bitvavo gaf nog geen uitsluitsel: ' + String(error?.message || 'onbekend').slice(0, 120) };
    }
  }
  const rec = reconcilePendingOrder({ book, order: fresh, now });
  Object.assign(book, rec.book);
  if (!rec.resolved) {
    return { status: 'still_open', pendingOrder: book.pendingOrder || null, orderStatus: fresh.status };
  }
  delete book.pendingOrder;
  const resolved = rec.resolvedOrder, fill = rec.outcome;
  if (!fill.hasFill) {
    log({ type: fill.side === 'sell' ? 'live-sell-unfilled' : 'live-buy-unfilled', symbol: resolved.symbol,
      orderId: resolved.orderId, status: resolved.status });
    return { status: 'no_fill', side: fill.side, orderStatus: resolved.status };
  }
  if (fill.side === 'sell' && book.position) {
    const applied = applySellFill({ book, tracked: book.position, order: fresh, intent: resolved,
      requestedAmount: resolved.amount || book.position.units, now });
    Object.assign(book, applied.book);
    delete book.stopOrder;
    log({ type: 'order-recovered', side: 'sell', symbol: resolved.symbol, orderId: resolved.orderId,
      pnlEur: applied.pnlEur ?? null });
    return { status: applied.status === 'filled' ? 'recovered' : 'partial', side: 'sell',
      symbol: resolved.symbol, pnlEur: applied.pnlEur ?? null };
  }
  if (fill.side === 'buy' && !book.position && state.position) {
    const applied = applyBuyFill({ book, paperPosition: state.position, order: fresh, intent: resolved, now });
    Object.assign(book, applied.book);
    if (applied.position) {
      const placed = await placeProtectiveStop({ state, book, caps: liveCaps(env), position: applied.position,
        env, fetcher, now, log });
      if (!placed) return { status: 'partial', side: 'buy', symbol: resolved.symbol, reason: 'stop_order_failed' };
    }
    log({ type: 'order-recovered', side: 'buy', symbol: resolved.symbol, orderId: resolved.orderId });
    return { status: applied.status === 'filled' ? 'recovered' : 'partial', side: 'buy', symbol: resolved.symbol };
  }
  log({ type: 'order-recovery-needs-review', symbol: resolved.symbol, orderId: resolved.orderId, side: fill.side });
  return { status: 'needs_review', side: fill.side, symbol: resolved.symbol };
}
