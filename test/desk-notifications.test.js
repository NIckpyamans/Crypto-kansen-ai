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

test("only a real dossier status or important condition change notifies per coin", () => {
  const emptyLedger = { events: [] };
  const dossier = (overrides = {}) => ({ symbol: "SOL", verdict: "wacht", verdictLabel: "wacht",
    conditions: [{ key: "1u-boven-ema20", label: "1u boven EMA20", important: true, met: false,
      current: "−2,0% t.o.v. EMA20", target: "koers boven EMA20", distance: "+2,0% tot EMA20" }], ...overrides });
  const base = updateNotifications(null, { agents: agents(), ledger: emptyLedger, now: NOW,
    coinDossiers: { items: [dossier()] } }).notifications;
  const same = updateNotifications(base, { agents: agents(), ledger: emptyLedger, now: NOW + MIN,
    coinDossiers: { items: [dossier({ price: 123 })] } });
  assert.equal(same.added.length, 0, "an unchanged dossier status stays silent");
  const flipped = updateNotifications(same.notifications, { agents: agents(), ledger: emptyLedger, now: NOW + 2 * MIN,
    coinDossiers: { items: [dossier({ verdict: "klaar", verdictLabel: "klaar",
      conditions: [{ key: "1u-boven-ema20", label: "1u boven EMA20", important: true, met: true,
        current: "+0,4% t.o.v. EMA20", target: "koers boven EMA20", distance: "gehaald" }],
      paperbotLink: { decision: "opened", at: NOW + 2 * MIN, net: null } })] } });
  const kinds = flipped.added.map((item) => item.kind);
  assert.ok(kinds.includes("dossier_status"));
  assert.ok(kinds.includes("dossier_condition"));
  assert.match(flipped.added.find((item) => item.kind === "dossier_status").title, /wacht → klaar/);
  assert.match(flipped.added.find((item) => item.kind === "dossier_status").text, /papierbot opende positie/);
  assert.match(flipped.added.find((item) => item.kind === "dossier_condition").title, /voorwaarde weg/);
});

test("a fictive REGIE buy and sell notify once from REGIE events", () => {
  const empty = { events: [] };
  const base = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW }).notifications;
  const opened = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN,
    regieEvents: [{ type: "opened", symbol: "SOL", at: NOW + MIN, entry: 100, stop: 99, target: 105, allocation: 16.65 }] });
  assert.equal(opened.added.length, 1);
  assert.equal(opened.added[0].kind, "regie_buy");
  assert.equal(opened.added[0].symbol, "SOL");
  assert.match(opened.added[0].title, /REGIE kocht fictief SOL\/EUR/);
  assert.match(opened.added[0].text, /papieren order/);
  const repeat = updateNotifications(opened.notifications, { agents: agents(), ledger: empty, now: NOW + 2 * MIN,
    regieEvents: [{ type: "opened", symbol: "SOL", at: NOW + MIN, entry: 100, stop: 99, target: 105, allocation: 16.65 }] });
  assert.equal(repeat.added.length, 0, "the same REGIE event is not replayed");
  const closed = updateNotifications(repeat.notifications, { agents: agents(), ledger: empty, now: NOW + 3 * MIN,
    regieEvents: [{ type: "closed", symbol: "SOL", at: NOW + 3 * MIN, exit: 105, net: 0.7, reason: "doel" }] });
  assert.equal(closed.added.length, 1);
  assert.equal(closed.added[0].kind, "regie_sell");
  assert.equal(closed.added[0].tone, "positive");
  assert.match(closed.added[0].text, /doel bereikt/);
});

test("planner outage, unprotected position, live stop and recovery pause notify once at the transition", () => {
  const empty = { events: [] };
  const base = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW }).notifications;
  const stale = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN, planner: { verdict: "late", ageMs: 8 * MIN } });
  assert.equal(stale.added.length, 1);
  assert.equal(stale.added[0].kind, "planner_stale");
  assert.match(stale.added[0].text, /8 min geleden/);
  const same = updateNotifications(stale.notifications, { agents: agents(), ledger: empty, now: NOW + 2 * MIN, planner: { verdict: "late", ageMs: 9 * MIN } });
  assert.equal(same.added.length, 0);
  const recovered = updateNotifications(same.notifications, { agents: agents(), ledger: empty, now: NOW + 3 * MIN, planner: { verdict: "healthy", ageMs: 20000 } });
  assert.equal(recovered.added.length, 0);

  const unprotected = updateNotifications(base, { agents: agents(), ledger: { events: [], position: { symbol: "SOL", entry: 100, stop: 120 } }, now: NOW + MIN });
  assert.equal(unprotected.added.length, 1);
  assert.equal(unprotected.added[0].kind, "open_without_stop");
  assert.equal(unprotected.added[0].symbol, "SOL");
  const validStop = updateNotifications(base, { agents: agents(), ledger: { events: [], position: { symbol: "SOL", entry: 100, stop: 91 } }, now: NOW + MIN });
  assert.equal(validStop.added.length, 0);

  const live = { mode: "paper", blocked: { at: NOW - 2 * MIN, reason: "bitvavo_error_310", auto: true },
    lastStop: { at: NOW - 2 * MIN, reason: "bitvavo_error_310", auto: true }, pauseUntil: NOW + 24 * HOUR, position: null };
  const stopped = updateNotifications(base, { agents: agents(), ledger: empty, live, now: NOW + MIN });
  assert.deepEqual(stopped.added.map((item) => item.kind).sort(), ["live_stopped", "recovery_pause"]);
  assert.equal(stopped.added.find((item) => item.kind === "live_stopped").at, NOW - 2 * MIN);
  const repeat = updateNotifications(stopped.notifications, { agents: agents(), ledger: empty, live, now: NOW + 2 * MIN });
  assert.equal(repeat.added.length, 0);
  const manual = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN,
    live: { mode: "paper", blocked: { at: NOW, reason: "manual_stop", auto: false }, lastStop: { at: NOW, reason: "manual_stop", auto: false } } });
  assert.equal(manual.added.length, 0, "a manual stop is not an automatic stop alert");
});

test("strong advice and nearby price triggers notify once, and the daily digest comes once per day", () => {
  const empty = { events: [] };
  const base = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW }).notifications;
  const strong = updateNotifications(base, { agents: agents(), ledger: empty, now: NOW + MIN,
    advice: { verdict: "KOOP", score: 72, symbol: "SOL", summary: "Setup bevestigd." },
    triggers: { items: [
      { symbol: "SOL", side: "buy", status: "wacht", near: true, distancePct: 0.3, triggerText: "Koop alleen als de koers de koopzone raakt." },
      { symbol: "ETH", side: "buy", status: "wacht", near: false, distancePct: 4, triggerText: "Ver weg" }
    ] } });
  assert.deepEqual(strong.added.map((item) => item.kind).sort(), ["advice_action", "trigger_near"]);
  assert.equal(strong.added.find((item) => item.kind === "advice_action").symbol, "SOL");
  assert.match(strong.added.find((item) => item.kind === "advice_action").title, /KOOP SOL\/EUR/);
  assert.match(strong.added.find((item) => item.kind === "trigger_near").text, /Afstand 0.30%/);
  const normalBase = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW,
    advice: { verdict: "KOOP", score: 60, symbol: "SOL" } }).notifications;
  const weak = updateNotifications(normalBase, { agents: agents(), ledger: empty, now: NOW + MIN, advice: { verdict: "KOOP", score: 60, symbol: "SOL" } });
  assert.equal(weak.added.length, 0, "unchanged advice does not notify");
  const upgraded = updateNotifications(normalBase, { agents: agents(), ledger: empty, now: NOW + MIN, advice: { verdict: "KOOP", score: 72, symbol: "SOL" } });
  assert.deepEqual(upgraded.added.map((item) => item.kind), ["strong_advice"], "strong advice without a verdict flip still notifies");

  const baseline = updateNotifications(null, { agents: agents(), ledger: empty, now: NOW, digest: true });
  assert.equal(baseline.added.length, 0);
  assert.equal(baseline.notifications.lastDigestDay, null);
  const ledger = { events: [], wins: 2, losses: 1, realized: 0.4 };
  const digest = updateNotifications(baseline.notifications, { agents: agents(), ledger, now: NOW + MIN, digest: true, planner: { verdict: "healthy" }, live: { mode: "paper" } });
  assert.equal(digest.added.length, 1);
  assert.equal(digest.added[0].kind, "daily_digest");
  assert.match(digest.added[0].text, /Paperbot: 2 winst \/ 1 verlies/);
  assert.match(digest.added[0].text, /Modus: fictief/);
  assert.equal(digest.notifications.lastDigestDay, "2026-12-21");
  const sameDay = updateNotifications(digest.notifications, { agents: agents(), ledger, now: NOW + 2 * HOUR, digest: true });
  assert.equal(sameDay.added.length, 0);
  const nextDay = updateNotifications(sameDay.notifications, { agents: agents(), ledger, now: NOW + 24 * HOUR, digest: true });
  assert.equal(nextDay.added.length, 1);
  assert.equal(nextDay.added[0].kind, "daily_digest");
  assert.equal(normalizeNotifications(nextDay.notifications).lastDigestDay, "2026-12-22");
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
