// Herstelt de orderadministratie na een time-out, herstart of onzekere order.
// Onbekende orders gaan in quarantaine en blokkeren nieuwe orders. Dit bestand
// stuurt nooit een order; het leest alleen bestaande orders bij Bitvavo.
import { getOrder } from "./bitvavo-order.js";
import { lookupUncertainPending } from "./live-reconcile.js";
import { markOrderResult, normalizeOrderJournal, orderJournalBlocksNewOrders, quarantineOrder, staleUnresolvedOrders } from "./order-state-machine.js";
import { readSource, storeAvailable, writeSource } from "./store.js";

const TERMINAL = new Set(["filled", "canceled", "rejected", "expired"]);

export async function auditOrderJournal({ state = null, env = process.env, fetcher = fetch, now = Date.now(),
  prefetched = undefined, prefetchError = null } = {}) {
  const empty = { journal: normalizeOrderJournal(null), blocked: false, checked: 0, changed: false };
  if (!storeAvailable()) return empty;
  let current;
  if (prefetched !== undefined || prefetchError) {
    if (prefetchError) {
      // Een onleesbaar orderjournaal mag nooit stil nieuwe live-orders toestaan.
      return { ...empty, blocked: state?.tradingMode === "live", error: String(prefetchError || "order_journal_read_failed").slice(0, 120) };
    }
    current = normalizeOrderJournal(prefetched);
  } else {
    try { current = normalizeOrderJournal(await readSource("order-journal")); }
    catch (error) {
      // Een onleesbaar orderjournaal mag nooit stil nieuwe live-orders toestaan.
      return { ...empty, blocked: state?.tradingMode === "live", error: String(error?.message || "order_journal_read_failed").slice(0, 120) };
    }
  }
  const book = state?.live && typeof state.live === "object" ? state.live : {};
  const stale = staleUnresolvedOrders(current, { book, now });
  let journal = current;
  let changed = false;
  for (const order of stale) {
    let fresh = null;
    if (order.orderId) {
      try { fresh = await getOrder({ market: order.market, orderId: order.orderId, env, fetcher, now }); }
      catch { /* onleesbaar blijft quarantaine */ }
    } else if (order.market) {
      try {
        const lookup = await lookupUncertainPending({
          pending: { side: order.side, market: order.market, symbol: order.symbol,
            operatorId: order.operatorId, createdAt: order.createdAt },
          book: { ...book, pendingOrder: null, stopOrder: null, pendingLimit: null }, env, fetcher, now
        });
        if (lookup.found && lookup.order?.orderId) fresh = lookup.order;
      } catch { /* onbekend blijft quarantaine */ }
    }
    if (fresh) {
      const updated = markOrderResult(journal, { key: order.key, order: fresh, at: now });
      const row = updated.orders.find((entry) => entry.key === order.key);
      journal = row && !TERMINAL.has(row.status)
        ? quarantineOrder(updated, { key: order.key, reason: "open order staat niet in het actieve orderboek", at: now })
        : updated;
    } else {
      journal = quarantineOrder(journal, { key: order.key, reason: "geen bevestiging bij Bitvavo; handmatige controle nodig", at: now });
    }
    changed = true;
  }
  if (changed) {
    try { await writeSource("order-journal", journal); }
    catch (error) {
      return { journal, blocked: true, checked: stale.length, changed: false, error: String(error?.message || "order_journal_write_failed").slice(0, 120) };
    }
  }
  return { journal, blocked: orderJournalBlocksNewOrders(journal, { now }).blocked, checked: stale.length, changed };
}
