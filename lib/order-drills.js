// Opzettelijke storingstests voor het orderbeheer. Alle scenarios draaien op
// een eigen kopie van het orderjournaal in het geheugen. Er gaat nooit een
// order naar Bitvavo en het meegegeven journaal of register blijft onaangeroerd.
import {
  ORDER_INTENT_STALE_MS, applyExchangeOrderToJournal, markOrderFailure, markOrderResult,
  normalizeOrderJournal, orderJournalBlocksNewOrders, quarantineOrder, recordOrderIntent
} from "./order-state-machine.js";

export const ORDER_DRILL_VERSION = 1;
export const ORDER_DRILL_MAX_RESULTS = 20;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const safeNow = (value) => isNum(value) ? value : Date.now();
const scratch = () => normalizeOrderJournal(null);
const intent = (now, extra = {}) => ({
  type: "buy", side: "buy", market: "TEST-EUR", symbol: "TEST", operatorId: `drill-${now}`, amountQuote: 50, ...extra
});
const seed = (now, extra = {}) => {
  const recorded = recordOrderIntent(scratch(), { intent: intent(now, extra), now });
  return { journal: recorded.journal, order: recorded.order };
};

function makeResult(id, label, outcome) {
  const ok = outcome?.ok === true;
  return { id, label, ok, detail: String(outcome?.detail || (ok ? "verwacht gedrag bevestigd" : "onverwacht gedrag")), tone: ok ? "positive" : "negative" };
}

const DEFAULT_DRILLS = [
  {
    id: "rejected_terminal",
    label: "Afgewezen order wordt terminaal en blokkeert niet",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-rejected" });
      const failed = markOrderFailure(journal, { key: order.key, error: "bitvavo_error_rejected", uncertain: true, at: now + 10 });
      const stored = failed.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(failed, { now: now + 1000 });
      const ok = stored?.status === "rejected" && stored.quarantined === false && isNum(stored.terminalAt) && blocking.blocked === false;
      return { ok, detail: `status ${stored?.status}, quarantaine ${stored?.quarantined}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "canceled_terminal",
    label: "Geannuleerde order wordt terminaal en blokkeert niet",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-canceled" });
      const updated = markOrderResult(journal, { key: order.key, order: { status: "canceled", orderId: "ex-cancel" }, at: now + 10 });
      const stored = updated.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(updated, { now: now + 1000 });
      const ok = stored?.status === "canceled" && isNum(stored.terminalAt) && blocking.blocked === false;
      return { ok, detail: `status ${stored?.status}, terminaal ${isNum(stored?.terminalAt)}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "expired_terminal",
    label: "Verlopen order wordt terminaal en blokkeert niet",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-expired" });
      const updated = markOrderResult(journal, { key: order.key, order: { status: "expired", orderId: "ex-expired" }, at: now + 10 });
      const stored = updated.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(updated, { now: now + 1000 });
      const ok = stored?.status === "expired" && isNum(stored.terminalAt) && blocking.blocked === false;
      return { ok, detail: `status ${stored?.status}, terminaal ${isNum(stored?.terminalAt)}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "partial_not_blocking",
    label: "Gedeeltelijke vulling blijft open en blokkeert niet ten onrechte",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-partial" });
      const updated = markOrderResult(journal, { key: order.key, at: now + 10,
        order: { status: "partial", orderId: "ex-partial", filledAmount: 2, filledAmountQuote: 20, averagePrice: 10 } });
      const stored = updated.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(updated, { now: now + 20_000 });
      const ok = stored?.status === "partial" && stored.terminalAt === null && stored.filledAmount === 2 &&
        stored.averagePrice === 10 && blocking.blocked === false;
      return { ok, detail: `status ${stored?.status}, gevuld ${stored?.filledAmount}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "uncertain_quarantine_blocks",
    label: "Onzekere netwerkfout gaat in quarantaine en blokkeert nieuwe orders",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-uncertain" });
      const failed = markOrderFailure(journal, { key: order.key, error: "timeout na verzending", uncertain: true, at: now + 10 });
      const stored = failed.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(failed, { now: now + 1000 });
      const ok = stored?.status === "uncertain" && stored.quarantined === true &&
        blocking.blocked === true && blocking.unresolved.includes(order.key);
      return { ok, detail: `status ${stored?.status}, quarantaine ${stored?.quarantined}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "stale_intent_blocks",
    label: "Verouderde intentie zonder bevestiging blokkeert nieuwe orders",
    run({ now }) {
      const old = now - ORDER_INTENT_STALE_MS - 60_000;
      const { journal, order } = seed(old, { operatorId: "drill-stale" });
      const blocking = orderJournalBlocksNewOrders(journal, { now });
      const ok = blocking.blocked === true && blocking.unresolved.includes(order.key) &&
        blocking.reasons.some((reason) => reason.includes("zonder bevestiging"));
      return { ok, detail: `blokkade ${blocking.blocked}, redenen ${blocking.reasons.length}` };
    }
  },
  {
    id: "terminal_exchange_clears_quarantine",
    label: "Terminale beursstatus haalt de quarantaine weg",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-resolve" });
      const failed = markOrderFailure(journal, { key: order.key, error: "onbekende timeout", uncertain: true, at: now + 10 });
      const isolated = quarantineOrder(failed, { key: order.key, reason: "handmatig onderzocht", at: now + 20 });
      const resolved = applyExchangeOrderToJournal(isolated, { key: order.key, now: now + 30,
        order: { status: "filled", orderId: "ex-filled", filledAmount: 5, filledAmountQuote: 50, averagePrice: 10 } });
      const stored = resolved.orders.find((item) => item.key === order.key);
      const blocking = orderJournalBlocksNewOrders(resolved, { now: now + 1000 });
      const ok = stored?.status === "filled" && stored.quarantined === false && isNum(stored.resolvedAt) && blocking.blocked === false;
      return { ok, detail: `status ${stored?.status}, quarantaine ${stored?.quarantined}, opgelost ${isNum(stored?.resolvedAt)}, blokkade ${blocking.blocked}` };
    }
  },
  {
    id: "duplicate_intent_and_retry",
    label: "Dubbele intentie is veilig; opnieuw proberen mag alleen na een terminale afwijzing",
    run({ now }) {
      const { journal, order } = seed(now, { operatorId: "drill-duplicate" });
      const duplicate = recordOrderIntent(journal, { intent: intent(now + 5, { operatorId: "drill-duplicate" }), now: now + 5 });
      const openBlocking = orderJournalBlocksNewOrders(journal, { now: now + 1000 });
      const rejected = markOrderFailure(journal, { key: order.key, error: "bitvavo_error_rejected", at: now + 10 });
      const retry = recordOrderIntent(rejected, { intent: intent(now + 20, { operatorId: "drill-duplicate" }), now: now + 20 });
      const located = markOrderResult(retry.journal, { key: retry.order.key, at: now + 30, order: { status: "open", orderId: "ex-retry" } });
      const stored = located.orders.find((item) => item.key === retry.order.key);
      const ok = duplicate.duplicate === true && duplicate.order.key === order.key &&
        openBlocking.blocked === false && retry.duplicate === false && retry.order.key !== order.key &&
        Boolean(stored) && stored.status === "open";
      return { ok, detail: `dubbel ${duplicate.duplicate}, opnieuw ${retry.duplicate}, nieuwe sleutel ${retry.order.key !== order.key}` };
    }
  }
];

export function runOrderDrills({ now = Date.now(), journal = null, drills = DEFAULT_DRILLS } = {}) {
  const at = safeNow(now);
  const inputSnapshot = JSON.stringify(journal ?? null);
  const list = Array.isArray(drills) ? drills : DEFAULT_DRILLS;
  const results = [];
  for (const drill of list) {
    const id = String(drill?.id || `drill-${results.length + 1}`).slice(0, 80);
    const label = String(drill?.label || id).slice(0, 160);
    try {
      if (typeof drill?.run !== "function") throw Error("drillfunctie ontbreekt");
      results.push(makeResult(id, label, drill.run({ now: at, journal: normalizeOrderJournal(journal) })));
    } catch (error) {
      results.push(makeResult(id, label, { ok: false, detail: `fout tijdens test: ${String(error?.message || error).slice(0, 160)}` }));
    }
  }
  // Een test mag nooit stilletjes het meegegeven register hebben gewijzigd.
  if (JSON.stringify(journal ?? null) !== inputSnapshot) {
    results.push(makeResult("input_untouched", "Invoerjournaal blijft onaangeroerd", { ok: false, detail: "het meegegeven journaal is tijdens de tests gewijzigd" }));
  }
  return normalizeOrderDrills({ version: ORDER_DRILL_VERSION, at, results });
}

export function normalizeOrderDrills(value) {
  const base = { version: ORDER_DRILL_VERSION, at: null, passed: 0, failed: 0, total: 0, ok: false,
    results: [], summary: "Nog geen storingstests uitgevoerd.", safe: true,
    note: "Deze tests gebruiken alleen een kopie van het orderjournaal in het geheugen. Er wordt geen echte order verstuurd of geannuleerd." };
  if (!value || typeof value !== "object") return base;
  base.at = isNum(value.at) ? value.at : null;
  const raw = Array.isArray(value.results) ? value.results : [];
  base.results = raw.slice(-ORDER_DRILL_MAX_RESULTS).map((result, index) => {
    if (!result || typeof result !== "object") return null;
    const ok = result.ok === true;
    return { id: String(result.id || `drill-${index + 1}`).slice(0, 80), label: String(result.label || "Storingstest").slice(0, 160),
      ok, detail: String(result.detail || "").slice(0, 240), tone: ok ? "positive" : "negative" };
  }).filter(Boolean);
  base.total = base.results.length;
  base.passed = base.results.filter((result) => result.ok).length;
  base.failed = base.total - base.passed;
  base.ok = base.total > 0 && base.failed === 0;
  base.summary = base.total === 0 ? "Nog geen storingstests uitgevoerd."
    : base.ok ? `${base.passed} van ${base.total} storingstests geslaagd; het orderbeheer blokkeert alleen bij onzekere of verouderde orders.`
      : `${base.passed} van ${base.total} storingstests geslaagd; bekijk de mislukte tests voordat je op het orderbeheer vertrouwt.`;
  base.safe = true;
  return base;
}

export function summarizeOrderDrills(value, { now = Date.now() } = {}) {
  const base = normalizeOrderDrills(value);
  const at = safeNow(now);
  const ageMs = isNum(base.at) && at >= base.at ? at - base.at : null;
  return { ...base, ageMs, stale: ageMs !== null && ageMs > 24 * 3600000,
    verdict: base.total === 0 ? "onbekend" : base.ok ? "geslaagd" : "aandacht" };
}

export { DEFAULT_DRILLS };
