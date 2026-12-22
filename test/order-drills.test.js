import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DRILLS, ORDER_DRILL_MAX_RESULTS, ORDER_DRILL_VERSION, normalizeOrderDrills,
  runOrderDrills, summarizeOrderDrills
} from "../lib/order-drills.js";

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

test("standaard storingstests slagen allemaal op een privé-journaal", () => {
  const now = 1_800_000_000_000;
  const report = runOrderDrills({ now });
  assert.equal(report.version, ORDER_DRILL_VERSION);
  assert.equal(report.at, now);
  assert.equal(report.safe, true);
  assert.equal(report.ok, true);
  assert.equal(report.failed, 0);
  assert.equal(report.total, DEFAULT_DRILLS.length);
  assert.equal(report.passed, report.total);
  assert.ok(report.total >= 8);
  assert.match(report.summary, /storingstests geslaagd/);
  assert.ok(report.results.every((row) => row.ok && row.tone === "positive" && row.detail));
  const ids = report.results.map((row) => row.id);
  for (const id of ["rejected_terminal", "canceled_terminal", "expired_terminal", "partial_not_blocking",
    "uncertain_quarantine_blocks", "stale_intent_blocks", "terminal_exchange_clears_quarantine", "duplicate_intent_and_retry"]) {
    assert.ok(ids.includes(id), `mist test ${id}`);
  }
});

test("meegegeven journaal en register blijven onaangeroerd", () => {
  const now = 1_800_000_000_000;
  const journal = deepFreeze({
    version: 1, updatedAt: now - 5000,
    orders: [{ key: "bestaand", operatorId: "bestaand", type: "buy", side: "buy", market: "TEST-EUR", symbol: "TEST",
      status: "intent", createdAt: now - 10 * 3600000, at: now - 10 * 3600000, events: [] }]
  });
  const before = JSON.stringify(journal);
  const report = runOrderDrills({ now, journal });
  assert.equal(report.ok, true);
  assert.equal(JSON.stringify(journal), before);
  assert.equal(report.results.some((row) => row.id === "input_untouched"), false);
});

test("een opzettelijk mislukte of crashende test wordt eerlijk gerapporteerd", () => {
  const now = 1_800_000_000_000;
  const failing = runOrderDrills({ now, drills: [
    { id: "fout", label: "Hoort te falen", run: () => ({ ok: false, detail: "verwacht 1, kreeg 0" }) },
    { id: "crash", label: "Gooit een fout", run: () => { throw Error("kapot"); } },
    { id: "goed", label: "Werkt", run: () => ({ ok: true, detail: "prima" }) }
  ] });
  assert.equal(failing.ok, false);
  assert.equal(failing.total, 3);
  assert.equal(failing.passed, 1);
  assert.equal(failing.failed, 2);
  assert.equal(failing.results[0].tone, "negative");
  assert.match(failing.results[0].detail, /verwacht 1/);
  assert.match(failing.results[1].detail, /fout tijdens test: kapot/);
  assert.match(failing.summary, /1 van 3/);
});

test("normalisatie begrenst resultaten tot de laatste twintig en herberekent tellingen", () => {
  const results = Array.from({ length: 25 }, (_, index) => ({
    id: `t${index}`, label: `Test ${index}`, ok: index % 2 === 0, detail: "x", tone: "positive"
  }));
  const clean = normalizeOrderDrills({ version: 99, at: "slecht", results, passed: 999 });
  assert.equal(clean.version, ORDER_DRILL_VERSION);
  assert.equal(clean.at, null);
  assert.equal(clean.results.length, ORDER_DRILL_MAX_RESULTS);
  assert.equal(clean.results[0].id, "t5");
  assert.equal(clean.results.at(-1).id, "t24");
  assert.equal(clean.total, 20);
  assert.equal(clean.passed + clean.failed, 20);
  assert.equal(clean.ok, false);
  assert.equal(clean.safe, true);
  const empty = normalizeOrderDrills(null);
  assert.equal(empty.total, 0);
  assert.equal(empty.ok, false);
  assert.match(empty.summary, /Nog geen/);
});

test("samenvatting markeert oude resultaten als verouderd", () => {
  const now = 1_800_000_000_000;
  const report = runOrderDrills({ now });
  const fresh = summarizeOrderDrills(report, { now: now + 1000 });
  assert.equal(fresh.verdict, "geslaagd");
  assert.equal(fresh.stale, false);
  const old = summarizeOrderDrills(report, { now: now + 25 * 3600000 });
  assert.equal(old.verdict, "geslaagd");
  assert.equal(old.stale, true);
  const empty = summarizeOrderDrills(null, { now });
  assert.equal(empty.verdict, "onbekend");
  assert.equal(empty.stale, false);
});
