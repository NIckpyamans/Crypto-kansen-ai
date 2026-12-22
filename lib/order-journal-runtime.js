// Runtime opslag voor de crashbestendige orderadministratie. Elke echte
// schrijfactie naar Bitvavo legt eerst een intentie vast in Redis. Een dubbele
// intentie of een open quarantaine blokkeert de order voordat er iets wordt
// verstuurd. Netwerkfouten blijven onzeker en worden nooit automatisch opnieuw
// geprobeerd.
import { readSource, storeAvailable, writeSource } from "./store.js";
import {
  markOrderFailure, markOrderResult, normalizeOrderJournal, orderJournalBlocksNewOrders, recordOrderIntent
} from "./order-state-machine.js";

export const ORDER_JOURNAL_KEY = "order-journal";
const nowOf = (value) => typeof value === "function" ? value() : Number.isFinite(value) ? value : Date.now();
const numberOrNull = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const symbolOf = (market) => String(market || "").toUpperCase().replace(/-EUR$/, "") || null;
const TERMINAL = new Set(["filled", "canceled", "rejected", "expired"]);

export async function readOrderJournalSource() {
  if (!storeAvailable()) return normalizeOrderJournal(null);
  const raw = await readSource(ORDER_JOURNAL_KEY);
  return normalizeOrderJournal(raw);
}

// Een geslaagde annulering werkt ook de oorspronkelijke stop- of limietorder
// bij, zodat het journaal geen oude open order blijft tonen.
function resolveCanceledTarget(journal, orderId, at) {
  if (!orderId) return journal;
  let touched = false;
  const orders = journal.orders.map((order) => {
    if (order.type === "cancel" || String(order.orderId || "") !== String(orderId)) return order;
    if (TERMINAL.has(order.status)) return order;
    touched = true;
    return { ...order, status: "canceled", quarantined: false, terminalAt: order.terminalAt ?? at,
      resolvedAt: order.resolvedAt ?? at, at, events: [...order.events, { at, status: "canceled", detail: "geannuleerd via cancelOrder" }].slice(-40) };
  });
  return touched ? { ...journal, orders, updatedAt: at } : journal;
}

// Voert één bewaakte schrijfoperatie uit: intentie vastleggen, pas daarna de
// beursaanroep doen, en het antwoord of de fout direct bijwerken.
export async function trackOrderOperation({ intent = {}, options = {} } = {}, send) {
  const env = options?.env || process.env;
  if (!storeAvailable() || String(env?.ORDER_JOURNAL || "") === "0") return send();
  const at = nowOf(options?.now);
  const input = {
    ...intent,
    market: intent.market ? String(intent.market).toUpperCase() : null,
    symbol: intent.symbol || symbolOf(intent.market),
    referencePrice: numberOrNull(options?.referencePrice ?? intent.referencePrice),
    quoteMid: numberOrNull(options?.quoteMid ?? intent.quoteMid)
  };
  const journal = await readOrderJournalSource();
  const blocked = orderJournalBlocksNewOrders(journal, { now: at });
  if (blocked.blocked) throw Error("order_quarantine_active");
  const recorded = recordOrderIntent(journal, { intent: input, now: at, source: "bitvavo-order" });
  if (recorded.duplicate) throw Error("duplicate_order_intent");
  await writeSource(ORDER_JOURNAL_KEY, recorded.journal);
  try {
    const order = await send();
    const resultAt = nowOf(options?.now);
    const updated = markOrderResult(recorded.journal, { key: recorded.order.key, order, at: resultAt });
    const finalJournal = input.type === "cancel" && input.orderId ? resolveCanceledTarget(updated, input.orderId, resultAt) : updated;
    await writeSource(ORDER_JOURNAL_KEY, finalJournal);
    return order;
  } catch (error) {
    const message = String(error?.message || "onbekende_bitvavo_fout").slice(0, 160);
    const failed = markOrderFailure(recorded.journal, { key: recorded.order.key, error: message, at: nowOf(options?.now) });
    await writeSource(ORDER_JOURNAL_KEY, failed).catch(() => {});
    throw error;
  }
}
