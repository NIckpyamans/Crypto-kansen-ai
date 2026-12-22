import test from "node:test";
import assert from "node:assert/strict";
import { buildRecoveryWizard, paperProtectStop } from "../lib/recovery-wizard.js";

const NOW = 1_800_000_000_000;

test("recovery wizard: schone toestand vraagt geen herstel", () => {
  const report = buildRecoveryWizard({
    ledger: { position: { symbol: "BTC", entry: 100, stop: 95, target: 115, units: 1 }, events: [] },
    orderJournal: { orders: [] },
    live: { position: null, stopOrder: null },
    now: NOW
  });
  assert.equal(report.needed, false);
  assert.deepEqual(report.counts, { critical: 0, warning: 0, info: 0 });
  assert.equal(report.items.length, 0);
  assert.match(report.summary, /Geen herstel nodig/);
});

test("recovery wizard: quarantaine-order geeft bevestigde herstelactie zonder automatische herhaling", () => {
  const report = buildRecoveryWizard({
    orderJournal: { orders: [{
      key: "ck-1-BTC-buy", type: "buy", side: "buy", symbol: "BTC", status: "uncertain", quarantined: true,
      quarantineReason: "timeout bij beurs", quarantinedAt: NOW - 60000, createdAt: NOW - 120000, at: NOW - 120000,
      events: []
    }] },
    now: NOW
  });
  assert.equal(report.needed, true);
  assert.equal(report.counts.critical, 1);
  const item = report.items[0];
  assert.equal(item.kind, "order");
  assert.equal(item.symbol, "BTC");
  assert.equal(item.blocked, true);
  assert.equal(item.actions[0].type, "recover_order");
  assert.equal(item.actions[0].needsPhrase, true);
  assert.equal(item.actions[0].orderKey, "ck-1-BTC-buy");
  assert.ok(item.steps.some((step) => /nooit automatisch/i.test(step)));
  assert.match(report.note, /nooit automatisch opnieuw verstuurd/);
});

test("recovery wizard: oude intentie zonder bevestiging wordt als aandachtspunt gemeld", () => {
  const report = buildRecoveryWizard({
    orderJournal: { orders: [{
      key: "ck-2-ETH-buy", type: "buy", side: "buy", symbol: "ETH", status: "sent", quarantined: false,
      createdAt: NOW - 10 * 60000, at: NOW - 10 * 60000, events: []
    }] },
    live: { pendingOrder: null },
    now: NOW
  });
  assert.equal(report.needed, true);
  assert.equal(report.counts.warning, 1);
  assert.equal(report.items[0].id, "stale:ck-2-ETH-buy");
  assert.equal(report.items[0].actions[0].type, "recover_order");
  assert.match(report.items[0].detail, /geen bevestiging/);
});

test("recovery wizard: ontbrekende papierstop vraagt lokale herstelactie", () => {
  const report = buildRecoveryWizard({
    ledger: { position: { symbol: "SOL", entry: 100, target: 115, units: 2, stop: 0 }, events: [] },
    orderJournal: { orders: [] },
    now: NOW
  });
  assert.equal(report.needed, true);
  const item = report.items.find((row) => row.kind === "paper_stop");
  assert.ok(item);
  assert.equal(item.severity, "critical");
  assert.equal(item.actions[0].type, "paper_protect_stop");
  assert.equal(item.actions[0].safe, true);
});

test("recovery wizard: livepositie zonder bevestigde stop biedt stop_live en bevestigde nooduitstap", () => {
  const report = buildRecoveryWizard({
    orderJournal: { orders: [] },
    live: { position: { symbol: "BTC", entry: 100, stop: 95, target: 115, units: 1 }, stopOrder: null },
    now: NOW
  });
  const item = report.items.find((row) => row.id === "live-stop:BTC");
  assert.ok(item);
  assert.equal(item.kind, "stop");
  assert.equal(item.severity, "critical");
  assert.deepEqual(item.actions.map((action) => action.type), ["stop_live", "emergency_exit"]);
  assert.equal(item.actions[1].needsPhrase, true);
});

test("paperProtectStop: zet een stop strikt onder instap en koers en muteert invoer niet", () => {
  const ledger = {
    position: { symbol: "SOL", entry: 100, target: 115, units: 2, stop: null, allocation: 200 },
    events: [{ type: "opened", at: NOW - 1000, symbol: "SOL" }]
  };
  const before = JSON.stringify(ledger);
  const result = paperProtectStop(ledger, { symbol: "sol", price: 90, now: NOW });
  assert.equal(result.changed, true);
  assert.equal(result.reason, "stop_repaired");
  assert.equal(JSON.stringify(ledger), before);
  assert.ok(result.position.stop > 0);
  assert.ok(result.position.stop < 90);
  assert.ok(result.position.stop < 100);
  assert.equal(Math.round(result.position.stop * 1e6), Math.round(90 * 0.991 * 1e6));
  assert.equal(result.position.target, 115);
  assert.equal(result.ledger.events.at(-1).type, "stop-repaired");
  assert.equal(result.ledger.events.at(-1).source, "recovery_wizard");
});

test("paperProtectStop: weigert zonder positie, bij verkeerd symbool, zonder koers of bij geldige stop", () => {
  assert.equal(paperProtectStop(null).reason, "no_position");
  const ledger = { position: { symbol: "SOL", entry: 100, stop: 95, target: 115, units: 2 }, events: [] };
  assert.equal(paperProtectStop(ledger, { price: 97 }).reason, "stop_already_valid");
  assert.equal(paperProtectStop({ position: { ...ledger.position, stop: null } }, { symbol: "BTC", price: 90 }).reason, "symbol_mismatch");
  assert.equal(paperProtectStop({ position: { ...ledger.position, stop: null } }, { price: null }).reason, "price_unavailable");
  assert.equal(paperProtectStop({ position: { ...ledger.position, stop: null } }, { price: 90 }).changed, true);
});

test("paperProtectStop: herstelt ook een stop boven de instap", () => {
  const ledger = { position: { symbol: "ETH", entry: 50, stop: 60, target: 70, units: 1 }, events: [] };
  const result = paperProtectStop(ledger, { price: 55, now: NOW });
  assert.equal(result.changed, true);
  assert.ok(result.position.stop < 50);
  assert.ok(result.position.stop < 55);
});
