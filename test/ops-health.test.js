import test from "node:test";
import assert from "node:assert/strict";
import { pruneSourceValue, retentionSummary } from "../lib/source-retention.js";
import { recordAlertDelivery, summarizeOpsHealth } from "../lib/ops-health.js";

test("source history is pruned only above the configured limits", () => {
  const small = { version: 1, entries: [{ id: 1 }], updatedAt: 1 };
  const kept = pruneSourceValue("agent-journal", small);
  assert.equal(kept.removed, 0);
  assert.equal(kept.value, small, "small histories stay untouched");
  const big = { version: 1, entries: Array.from({ length: 300 }, (_, index) => ({ id: index })), updatedAt: 2 };
  const pruned = pruneSourceValue("agent-journal", big);
  assert.equal(pruned.removed, 60);
  assert.equal(pruned.value.entries.length, 240);
  assert.equal(pruned.value.entries[0].id, 60, "the newest entries are kept");
  assert.equal(pruned.value.entries.at(-1).id, 299);
  assert.equal(big.entries.length, 300, "the input is not mutated");
  assert.equal(pruneSourceValue("unknown-key", big).value, big);
  assert.ok(retentionSummary().some((row) => row.key === "advice-scoreboard"));
});

test("alert delivery failures stay visible without hiding the paperbot and storage risk is monitored", () => {
  const failedDelivery = { channels: { webhook: true, email: false }, sent: [], failed: [{ channel: "webhook", error: "webhook_http_500" }] };
  const first = recordAlertDelivery(null, failedDelivery, [{ kind: "live_stopped" }], 1000);
  assert.equal(first.consecutiveFailures, 1);
  assert.equal(first.lastFailure.error, "webhook_http_500");
  assert.equal(first.lastSuccessAt, null);
  const second = recordAlertDelivery(first, failedDelivery, [{ kind: "live_stopped" }], 2000);
  assert.equal(second.consecutiveFailures, 2);
  const ops = summarizeOpsHealth({ ledger: { alertDelivery: second }, sourcesBudget: { lane: "sources", day: "2026-12-22",
    bytes: 3000000, limitBytes: 40000000, commands: 10, limitCommands: 20000 }, now: 3000 });
  assert.equal(ops.ok, false);
  assert.equal(ops.alerts.status, "warning");
  assert.equal(ops.storage.status, "ok");
  assert.match(ops.warnings.join(" "), /Meldingsaflevering mislukt/);

  const recovered = recordAlertDelivery(second, { channels: { webhook: true, email: false },
    sent: [{ channel: "webhook", count: 1 }], failed: [] }, [{ kind: "daily_digest" }], 4000);
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.lastSuccessAt, 4000);
  const healthy = summarizeOpsHealth({ ledger: { alertDelivery: recovered }, sourcesBudget: null, now: 5000 });
  assert.equal(healthy.alerts.status, "ok");
  assert.equal(healthy.storage.status, "unknown");

  const critical = summarizeOpsHealth({ ledger: {}, sourcesBudget: { lane: "sources", day: "2026-12-22",
    bytes: 39000000, limitBytes: 40000000, commands: 1, limitCommands: 20000 }, now: 6000 });
  assert.equal(critical.storage.status, "critical");
  assert.equal(critical.ok, false);
  assert.equal(critical.alerts.status, "off");
});

test("ntfy counts as a configured channel and background failures and budget forecast stay visible", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const delivery = { channels: { webhook: false, email: false, ntfy: true },
    sent: [{ channel: "ntfy", count: 1 }], failed: [] };
  const recorded = recordAlertDelivery(null, delivery, [{ kind: "regie_buy" }], now);
  assert.equal(recorded.channels.ntfy, true);
  const ops = summarizeOpsHealth({ ledger: { alertDelivery: recorded,
    regieBackground: { at: now - 60000, ok: false, error: "persistent_store_daily_budget_exhausted", pending: 2 } },
    sourcesBudget: { lane: "sources", day: "2026-12-22", bytes: 20000000, limitBytes: 40000000, commands: 100, limitCommands: 20000 }, now });
  assert.equal(ops.alerts.status, "ok");
  assert.equal(ops.background.ok, false);
  assert.equal(ops.background.pending, 2);
  assert.equal(ops.ok, false);
  assert.match(ops.warnings.join(" "), /Achtergrond-REGIE/);
  assert.ok(Number.isFinite(ops.storage.forecast.projectedPercent));
  assert.equal(ops.storage.forecast.projectedPercent, 100);
});
