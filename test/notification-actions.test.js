import test from "node:test";
import assert from "node:assert/strict";
import { updateNotifications } from "../lib/notifications.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MIN = 60000;
const empty = { events: [] };
const agents = () => [
  { id: "scout", verdict: "GEEN" }, { id: "risk", status: "OK" },
  { id: "exit", status: "OK" }, { id: "signal", verdict: "OK" }, { id: "sniper", status: "WACHT" }
];

test("a verdict flip to KOOP or VERKOOP sends one advice_action and repeats are cooled down", () => {
  const base = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW,
    advice: { verdict: "WACHT", score: 40, symbol: "SOL" } }).notifications;
  const flip = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN,
    advice: { verdict: "KOOP", score: 60, symbol: "SOL", summary: "Setup." } });
  assert.deepEqual(flip.added.map((item) => item.kind), ["advice_action"]);
  assert.match(flip.added[0].title, /Nieuw uitvoerbaar REGIE-advies: KOOP SOL\/EUR/);
  const repeat = updateNotifications(flip.notifications, { agents: agents(), ledger: empty, now: NOW + 2 * MIN,
    advice: { verdict: "KOOP", score: 60, symbol: "SOL" } });
  assert.equal(repeat.added.length, 0);

  const sellBase = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW,
    advice: { verdict: "WACHT", score: 40, symbol: "SOL" } }).notifications;
  const sell = updateNotifications(sellBase, { agents: agents(), ledger: empty, now: NOW + MIN,
    advice: { verdict: "VERKOOP", score: 55, symbol: "SOL" } });
  assert.deepEqual(sell.added.map((item) => item.kind), ["advice_action"]);
  assert.match(sell.added[0].title, /VERKOOP SOL\/EUR/);
});

test("a reached price trigger notifies as trigger_hit and a later near trigger as trigger_near", () => {
  const base = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW, triggers: { items: [] } }).notifications;
  const hit = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN,
    triggers: { items: [{ symbol: "SOL", side: "buy", status: "in-zone", near: true, distancePct: 0, triggerText: "Koopzone geraakt." }] } });
  assert.deepEqual(hit.added.map((item) => item.kind), ["trigger_hit"]);
  assert.match(hit.added[0].title, /Prijstrigger geraakt: SOL\/EUR/);
  assert.match(hit.added[0].text, /Koopzone geraakt/);
  const repeat = updateNotifications(hit.notifications, { agents: agents(), ledger: empty, now: NOW + 2 * MIN,
    triggers: { items: [{ symbol: "SOL", side: "buy", status: "in-zone", near: true, distancePct: 0 }] } });
  assert.equal(repeat.added.length, 0);
  const near = updateNotifications(hit.notifications, { agents: agents(), ledger: empty, now: NOW + 3 * MIN,
    triggers: { items: [{ symbol: "SOL", side: "buy", status: "wacht", near: true, distancePct: 0.4, triggerText: "Wacht op zone." }] } });
  assert.deepEqual(near.added.map((item) => item.kind), ["trigger_near"]);
  assert.match(near.added[0].text, /Afstand 0.40%/);
});
