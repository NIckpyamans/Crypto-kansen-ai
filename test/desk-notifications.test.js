import test from "node:test";
import assert from "node:assert/strict";
import { normalizeNotifications, updateNotifications, NOTIFICATION_MAX_ITEMS } from "../lib/notifications.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const MIN = 60000, HOUR = 3600000;
const bot = (id, name, verdict, status, extra = {}) => ({ id, name, verdict, status, symbol: "BTC", headline: `${name} ${verdict}`, nextSteps: [], ...extra });

function agents(overrides = {}) {
  const base = {
    scout: bot("scout", "SCOUT", "GEEN_KANS", "SCANNING"),
    risk: bot("risk", "RISK", "BINNEN_GRENS", "OK", { reason: "OK" }),
    exit: bot("exit", "EXIT", "GEEN_POSITIE", "IDLE"),
    signal: bot("signal", "SIGNAL", "WEBHOOK_UIT", "IDLE"),
    sniper: bot("sniper", "SNIPER", "WACHTEN", "WAITING")
  };
  return Object.values({ ...base, ...overrides });
}

test("the first notification run stores a baseline and does not replay old changes", () => {
  const ledger = { events: [{ type: "opened", at: NOW - 2 * HOUR, symbol: "BTC" }, { type: "closed", at: NOW - HOUR, symbol: "BTC", net: -0.02, reason: "stop" }] };
  const first = updateNotifications(null, { agents: agents({ scout: bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }), risk: bot("risk", "RISK", "VETO", "VETO", { reason: "spread_te_wijd" }) }), ledger, now: NOW });
  assert.equal(first.changed, true);
  assert.equal(first.added.length, 0);
  assert.equal(first.notifications.initialized, true);
  assert.equal(first.notifications.items.length, 0);
  assert.equal(first.notifications.seenOpenedAt, NOW - 2 * HOUR);
  assert.equal(first.notifications.seenClosedAt, NOW - HOUR);
  assert.equal(first.notifications.last.scout, "KANS|SOL");
  const repeat = updateNotifications(first.notifications, { agents: agents({ scout: bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }), risk: bot("risk", "RISK", "VETO", "VETO", { reason: "spread_te_wijd" }) }), ledger, now: NOW + MIN });
  assert.equal(repeat.changed, false);
  assert.equal(repeat.notifications.items.length, 0);
});

test("only important transitions create notifications: new SCOUT chance, RISK clear and block, EXIT alert and broken chain", () => {
  const ledger = { events: [] };
  const base = updateNotifications(null, { agents: agents(), ledger, now: NOW }).notifications;

  const chance = updateNotifications(base, { agents: agents({ scout: bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }) }), ledger, now: NOW + HOUR });
  assert.equal(chance.added.length, 1);
  assert.equal(chance.notifications.items[0].kind, "scout_chance");
  assert.equal(chance.notifications.items[0].symbol, "SOL");
  const sameChance = updateNotifications(chance.notifications, { agents: agents({ scout: bot("scout", "SCOUT", "KANS", "SCANNING", { symbol: "SOL" }) }), ledger, now: NOW + HOUR + MIN });
  assert.equal(sameChance.added.length, 0, "the same chance does not notify again");

  const riskBlocked = updateNotifications(sameChance.notifications, { agents: agents({ risk: bot("risk", "RISK", "VETO", "VETO", { reason: "spread_te_wijd", nextSteps: ["Kies een markt met spread onder 0,5%."] }) }), ledger, now: NOW + 2 * HOUR });
  assert.equal(riskBlocked.added[0].kind, "risk_blocked");
  assert.match(riskBlocked.added[0].text, /spread onder 0,5%/);
  const riskCleared = updateNotifications(riskBlocked.notifications, { agents: agents(), ledger, now: NOW + 2 * HOUR + MIN });
  assert.equal(riskCleared.added[0].kind, "risk_cleared");

  const chains = updateNotifications(riskCleared.notifications, { agents: agents({ signal: bot("signal", "SIGNAL", "KETEN_GEBROKEN", "ALERT") }), ledger, now: NOW + 3 * HOUR });
  assert.equal(chains.added[0].kind, "chain_broken");
  const exit = updateNotifications(chains.notifications, { agents: agents({ exit: bot("exit", "EXIT", "STOP_ZONE", "ALERT", { symbol: "SOL", headline: "SOL/EUR ligt onder de stop." }) }), ledger, now: NOW + 4 * HOUR });
  assert.equal(exit.added[0].kind, "exit_alert");
  assert.equal(exit.added[0].symbol, "SOL");
  assert.equal(exit.added[0].tone, "negative");
});

test("flapping within a cooldown does not repeat notifications, and paper trades notify once", () => {
  const emptyLedger = { events: [] };
  const base = updateNotifications(null, { agents: agents(), ledger: emptyLedger, now: NOW }).notifications;
  const blockedAgents = agents({ risk: bot("risk", "RISK", "VETO", "VETO", { reason: "spread_te_wijd" }) });
  const blocked = updateNotifications(base, { agents: blockedAgents, ledger: emptyLedger, now: NOW + MIN });
  assert.equal(blocked.added.length, 1);
  const cleared = updateNotifications(blocked.notifications, { agents: agents(), ledger: emptyLedger, now: NOW + 2 * MIN });
  assert.equal(cleared.added[0].kind, "risk_cleared");
  const blockedAgain = updateNotifications(cleared.notifications, { agents: blockedAgents, ledger: emptyLedger, now: NOW + 3 * MIN });
  assert.equal(blockedAgain.added.length, 0, "within the cooldown the block is not repeated");
  assert.equal(blockedAgain.notifications.last.risk.startsWith("VETO"), true);

  const opened = updateNotifications(cleared.notifications, { agents: agents(), ledger: { events: [{ type: "opened", at: NOW + 10 * MIN, symbol: "ETH", price: 1385, units: 0.003 }] }, now: NOW + 10 * MIN });
  assert.equal(opened.added.length, 1);
  assert.equal(opened.added[0].kind, "paper_opened");
  assert.equal(opened.added[0].symbol, "ETH");
  const closed = updateNotifications(opened.notifications, { agents: agents(), ledger: { events: [{ type: "opened", at: NOW + 10 * MIN, symbol: "ETH", price: 1385 }, { type: "closed", at: NOW + 40 * MIN, symbol: "ETH", net: 0.12, reason: "target" }] }, now: NOW + 40 * MIN });
  assert.equal(closed.added.length, 1);
  assert.equal(closed.added[0].kind, "paper_closed");
  assert.equal(closed.added[0].tone, "positive");
  assert.match(closed.added[0].text, /doel bereikt/);
  const reread = updateNotifications(closed.notifications, { agents: agents(), ledger: { events: [{ type: "opened", at: NOW + 10 * MIN, symbol: "ETH", price: 1385 }, { type: "closed", at: NOW + 40 * MIN, symbol: "ETH", net: 0.12, reason: "target" }] }, now: NOW + 41 * MIN });
  assert.equal(reread.added.length, 0, "seen trade events are not replayed");
  assert.equal(reread.changed, false);
});

test("the notification archive stays bounded and rejects malformed items", () => {
  let notifications = normalizeNotifications(null);
  for (let index = 0; index < NOTIFICATION_MAX_ITEMS + 10; index++) {
    notifications = { ...notifications, initialized: true, items: [{ id: `x|${index}`, kind: "scout_chance", tone: "positive", title: "Kans", text: "Test", symbol: "SOL", at: NOW + index }, ...notifications.items] };
  }
  const clean = normalizeNotifications({ ...notifications, items: [...notifications.items, { kind: "onbekend", at: NOW }, { kind: "exit_alert", at: "nope" }] });
  assert.equal(clean.items.length, NOTIFICATION_MAX_ITEMS);
  assert.equal(clean.items[0].at, NOW + NOTIFICATION_MAX_ITEMS + 9);
  assert.equal(clean.items.some((item) => item.symbol === "SOL"), true);
  assert.equal(normalizeNotifications({ items: [{ kind: "exit_alert", at: NOW, symbol: "bad symbol" }] }).items[0].symbol, null);
});
