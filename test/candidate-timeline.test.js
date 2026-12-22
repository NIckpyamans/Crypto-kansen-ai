import test from "node:test";
import assert from "node:assert/strict";
import { buildCandidateTimeline, CANDIDATE_TIMELINE_VERSION } from "../lib/candidate-timeline.js";

const NOW = 1_800_000_000_000;
const base = {
  ledger: {
    pending: null, position: null,
    events: [
      { type: "published", at: NOW - 4_000_000, signal: { symbol: "BTC", entry: 100, entryLow: 99, stop: 97, target: 108, allocation: 200 } },
      { type: "opened", at: NOW - 3_800_000, symbol: "BTC", price: 99.5, units: 2 },
      { type: "closed", at: NOW - 3_000_000, symbol: "BTC", reason: "target", price: 108, net: 16.5 }
    ]
  },
  advice: {
    sellAdvices: [{ symbol: "ETH", side: "sell", advice: "AANHOUDEN", at: NOW - 200_000, reason: "Geen positie" }],
    buyAdvices: [
      { symbol: "BTC", side: "buy", advice: "KOOP", at: NOW - 4_100_000, reason: "Trend bevestigd" },
      { symbol: "ADA", side: "buy", advice: "KOOP", at: NOW - 100_000, reason: "Koopadvies", needs: "Wacht op koopzone" },
      { symbol: "SOL", side: "buy", advice: "KOOPKANDIDAAT", at: NOW - 90_000 },
      { symbol: "AVAX", side: "buy", advice: "VOLGEN", at: NOW - 80_000 },
      { symbol: "DOGE", side: "buy", advice: "GEBLOKKEERD", at: NOW - 70_000, blocker: { label: "Te weinig volume" } }
    ]
  },
  advicePassports: {
    items: [{ symbol: "BTC", side: "buy", at: NOW - 4_050_000, advice: "KOOP", changes: [{ field: "advice" }], summary: "Advies: WACHT → KOOP" }]
  },
  priceTriggers: {
    items: [
      { symbol: "ADA", origin: "regie", status: "wacht", distancePct: 0.4, near: true, triggerText: "Koop alleen als de koers de koopzone raakt." },
      { symbol: "SOL", origin: "regie", status: "in-zone", distancePct: 0, near: true, triggerText: "Koop alleen als de koers de koopzone raakt." },
      { symbol: "DOGE", origin: "regie", status: "geen-niveaus", distancePct: null, near: false, triggerText: "Nog geen koopzone beschikbaar." }
    ]
  },
  orderJournal: {
    orders: [{
      key: "ord-1", symbol: "ETH", side: "buy", type: "market", status: "quarantined", quarantined: true,
      quarantineReason: "Timeout bij beurs", quarantinedAt: NOW - 60_000, at: NOW - 60_000,
      events: [
        { at: NOW - 120_000, status: "intent", detail: "Intentie vastgelegd" },
        { at: NOW - 60_000, status: "quarantined", detail: "Timeout bij beurs" }
      ]
    }]
  },
  paperValidation: { items: [{ symbol: "DOT", status: "skipped", publishedAt: NOW - 50_000, reason: "Spread te wijd" }] },
  coinTime: {
    updatedAt: NOW,
    items: [
      { symbol: "LINK", price: 20, changePct: { m30: 0.2, h1: 3.4, h24: 6.1 }, lastAt: NOW - 10_000 },
      { symbol: "XLM", price: 0.3, changePct: { m30: 0.2, h1: 0.4, h24: 0.6 }, lastAt: NOW - 10_000 }
    ]
  },
  now: NOW
};

test("combines advice, passport, paper, orders, validation and coin movement", () => {
  const result = buildCandidateTimeline(base);
  assert.equal(result.version, CANDIDATE_TIMELINE_VERSION);
  const bySymbol = Object.fromEntries(result.items.map((item) => [item.symbol, item]));
  const btc = bySymbol.BTC;
  assert.equal(btc.stage, "afgesloten");
  assert.equal(btc.tone, "positive");
  assert.match(btc.gap, /doel geraakt/);
  assert.match(btc.gap, /16,50/);
  assert.ok(btc.events.some((event) => event.type === "advies"));
  assert.ok(btc.events.some((event) => event.type === "paspoort"));
  assert.deepEqual(btc.events.map((event) => event.at), [...btc.events.map((event) => event.at)].sort((a, b) => a - b));
  assert.match(btc.events.at(-1).label, /gesloten/);
  assert.equal(bySymbol.ADA.stage, "advies");
  assert.match(bySymbol.ADA.gap, /geen paperorder/);
  assert.match(bySymbol.ADA.gap, /afstand/);
  assert.ok(bySymbol.ADA.current);
  assert.equal(bySymbol.SOL.stage, "advies");
  assert.match(bySymbol.SOL.gap, /nog geen signaal gepubliceerd/);
  assert.equal(bySymbol.AVAX.stage, "advies");
  assert.match(bySymbol.AVAX.gap, /Alleen observatie/);
  assert.equal(bySymbol.DOGE.stage, "geblokkeerd");
  assert.match(bySymbol.DOGE.gap, /Te weinig volume/);
  assert.equal(bySymbol.ETH.stage, "geblokkeerd");
  assert.match(bySymbol.ETH.gap, /quarantaine/i);
  assert.ok(bySymbol.ETH.events.some((event) => event.label.includes("quarantaine")));
  assert.equal(bySymbol.DOT.stage, "geblokkeerd");
  assert.equal(bySymbol.DOT.stageLabel, "Proefhandel overgeslagen");
  assert.match(bySymbol.DOT.gap, /Spread te wijd/);
  assert.ok(bySymbol.DOT.events.some((event) => event.label === "Proefhandel: overgeslagen"));
  assert.equal(bySymbol.LINK.stage, "geen_activiteit");
  assert.equal(bySymbol.LINK.stageLabel, "Alleen marktbeweging");
  assert.ok(bySymbol.LINK.events.some((event) => event.type === "beweging" && /1u \+3,40%/.test(event.detail)));
  assert.equal(bySymbol.XLM, undefined, "small coin move is not a timeline event");
  assert.equal(result.counts.blocked, 3);
  assert.equal(result.counts.closed, 1);
  assert.match(result.summary, /kandidaten gevolgd/);
  assert.match(result.note, /Alleen-lezen|alleen vastgelegde/);
});

test("pending paper publication waits for the buy zone and position gap uses stop", () => {
  const pending = buildCandidateTimeline({
    now: NOW,
    ledger: {
      events: [{ type: "published", at: NOW - 60_000, signal: { symbol: "DASH", entry: 50, entryLow: 49, stop: 47, target: 55, allocation: 200 } }],
      pending: { symbol: "DASH", entry: 50, entryLow: 49, stop: 47, target: 55, allocation: 200, publishedAt: NOW - 60_000 }
    },
    priceTriggers: { items: [{ symbol: "DASH", origin: "paperbot", status: "wacht", distancePct: 1.2, triggerText: "Paperbot: koop alleen in de zone." }] }
  });
  assert.equal(pending.items[0].stage, "wacht_op_koopzone");
  assert.equal(pending.items[0].tone, "warning");
  assert.match(pending.items[0].gap, /koopzone/);
  assert.match(pending.items[0].gap, /1,20%/);
  assert.equal(pending.counts.waiting, 1);

  const missingStop = buildCandidateTimeline({
    now: NOW,
    ledger: { events: [], position: { symbol: "LINK", entry: 20, stop: null, target: 24, allocation: 200, units: 10, openedAt: NOW - 1000 } }
  });
  assert.equal(missingStop.items[0].stage, "paperpositie");
  assert.match(missingStop.items[0].gap, /herstelwizard/);

  const protectedPosition = buildCandidateTimeline({
    now: NOW,
    ledger: { events: [], position: { symbol: "NEAR", entry: 5, stop: 4.8, target: 5.8, allocation: 200, units: 40, openedAt: NOW - 1000 } }
  });
  assert.match(protectedPosition.items[0].gap, /stop €4,8/);
  assert.match(protectedPosition.items[0].gap, /doel €5,8/);
});

test("expired and invalidated publications close the paper path", () => {
  const result = buildCandidateTimeline({
    now: NOW,
    ledger: { events: [
      { type: "published", at: NOW - 5000, signal: { symbol: "ATOM", entry: 10, entryLow: 9.9, stop: 9.5, target: 11, allocation: 100 } },
      { type: "expired", at: NOW - 1000, symbol: "ATOM" },
      { type: "published", at: NOW - 5000, signal: { symbol: "DOT", entry: 5, entryLow: 4.9, stop: 4.7, target: 5.5, allocation: 100 } },
      { type: "invalidated", at: NOW - 900, symbol: "DOT" }
    ] },
    advice: { buyAdvices: [{ symbol: "ATOM", side: "buy", advice: "KOOP", at: NOW - 100 }] }
  });
  const bySymbol = Object.fromEntries(result.items.map((item) => [item.symbol, item]));
  assert.equal(bySymbol.ATOM.stage, "verlopen");
  assert.equal(bySymbol.ATOM.tone, "warning");
  assert.match(bySymbol.ATOM.gap, /verlopen zonder uitvoering/);
  assert.match(bySymbol.ATOM.gap, /Nieuw advies: KOOP/);
  assert.equal(bySymbol.DOT.stage, "verlopen");
  assert.equal(bySymbol.DOT.tone, "negative");
  assert.match(bySymbol.DOT.gap, /Signaal ongeldig/);
});

test("handles empty, odd and large input safely", () => {
  const empty = buildCandidateTimeline(null);
  assert.deepEqual(empty.items, []);
  assert.match(empty.summary, /Nog geen kandidaten/);
  assert.equal(empty.counts.symbols, 0);

  const odd = buildCandidateTimeline({
    ledger: { events: [{ type: "closed", at: "geen-datum", symbol: "BAD" }, null, { type: "opened", at: NOW, symbol: "abc" }] },
    advice: { buyAdvices: [null, { symbol: "", advice: "KOOP" }, { symbol: "ABC", side: "buy", advice: "KOOP", at: NOW }] },
    orderJournal: { orders: [{ symbol: "ABC", status: "unknown", events: [{ at: "x", status: "intent" }] }] },
    paperValidation: { items: [{ symbol: "ABC", status: "pending" }] },
    coinTime: { symbols: { ABC: { changePct: { h1: "2.0" } } }, updatedAt: NOW }
  });
  assert.equal(odd.items.length, 1);
  assert.equal(odd.items[0].symbol, "ABC");
  for (const event of odd.items[0].events) assert.equal(typeof event.at, "number");

  const many = Array.from({ length: 30 }, (_, index) => ({ symbol: `C${index}`, side: "buy", advice: "KOOP", at: NOW - index * 1000 }));
  const capped = buildCandidateTimeline({ now: NOW, advice: { buyAdvices: many }, limit: 5 });
  assert.equal(capped.items.length, 5);
  assert.equal(capped.counts.symbols, 30);
  assert.equal(capped.counts.shown, 5);
  const events = buildCandidateTimeline({
    now: NOW,
    ledger: { events: Array.from({ length: 40 }, (_, index) => ({ type: index % 2 ? "opened" : "closed", at: NOW - 40_000 + index * 100, symbol: "AAA", net: 1, price: 2 })) }
  });
  assert.ok(events.items[0].events.length <= 12);
});
