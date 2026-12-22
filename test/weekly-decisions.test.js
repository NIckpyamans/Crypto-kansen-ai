import test from "node:test";
import assert from "node:assert/strict";
import {
  WEEKLY_REVIEW_VERSION, MAX_WEEKLY_CHOICES, weeklyKey, normalizeWeeklyReview,
  buildWeeklyReview, applyWeeklyDecision
} from "../lib/weekly-decisions.js";

const NOW = Date.UTC(2026, 8, 16, 10, 0, 0); // woensdag in ISO-week 2026-W38

test("weeklyKey geeft ISO-weeknummers en null bij een ongeldige datum", () => {
  assert.equal(weeklyKey(Date.UTC(2026, 0, 1, 12)), "2026-W01");
  assert.equal(weeklyKey(Date.UTC(2027, 0, 1, 12)), "2026-W53");
  assert.equal(weeklyKey(NOW), "2026-W38");
  assert.equal(weeklyKey("geen datum"), null);
});

test("normalizeWeeklyReview begrenst choices, opties, bewijs en beslissingen", () => {
  const dirtyChoices = Array.from({ length: 5 }, (_, index) => ({
    id: `keuze_${index}`, title: "T".repeat(300), detail: "D".repeat(500), tone: "onbekend",
    recommendation: "R".repeat(500), options: [{ id: "JA", label: "Ja" }, { id: "JA", label: "Dubbel" }],
    evidence: Array.from({ length: 9 }, (_, row) => "E".repeat(300) + row)
  }));
  const dirtyDecisions = Array.from({ length: 20 }, (_, index) => ({
    choiceId: "keuze_0", option: "ja", at: NOW + index, note: "x".repeat(500), weekKey: "2026-W38"
  }));
  const normalized = normalizeWeeklyReview({
    version: 99, weekKey: "2026-W38", generatedAt: NOW, choices: dirtyChoices,
    decisions: [...dirtyDecisions, { choiceId: "slecht!", option: "ja", at: NOW }]
  });
  assert.equal(normalized.version, WEEKLY_REVIEW_VERSION);
  assert.equal(normalized.choices.length, MAX_WEEKLY_CHOICES);
  assert.equal(normalized.choices[0].title.length, 120);
  assert.equal(normalized.choices[0].detail.length, 300);
  assert.equal(normalized.choices[0].tone, "neutral");
  assert.equal(normalized.choices[0].options.length, 2);
  assert.ok(normalized.choices[0].options.some((row) => row.id === "geen_wijziging"));
  assert.equal(normalized.choices[0].evidence.length, 5);
  assert.equal(normalized.decisions.length, 12);
  assert.equal(normalized.decisions.at(-1).at, NOW + 19);
  assert.equal(normalized.decisions[0].note.length, 240);
  assert.deepEqual(normalized.decidedChoiceIds, ["keuze_0"]);
  assert.equal(normalizeWeeklyReview(null).weekKey, null);
  assert.equal(normalizeWeeklyReview({ weekKey: "onzinnig" }).weekKey, null);
});

test("zonder signalen geeft de review één eerlijke keuze zonder bewijs", () => {
  const review = buildWeeklyReview({ now: NOW });
  assert.equal(review.version, WEEKLY_REVIEW_VERSION);
  assert.equal(review.weekKey, "2026-W38");
  assert.equal(review.generatedAt, NOW);
  assert.equal(review.choices.length, 1);
  assert.equal(review.choices[0].id, "geen_wijziging");
  assert.equal(review.choices[0].title, "Geen wijziging deze week");
  assert.deepEqual(review.choices[0].evidence, []);
  assert.match(review.summary, /Geen wijziging deze week/);
  assert.equal(review.decisions.length, 0);
});

test("de review kiest maximaal drie keuzes in vaste prioriteitsvolgorde", () => {
  const review = buildWeeklyReview({
    now: NOW,
    recoveryWizard: { needed: true, counts: { critical: 1, warning: 0 },
      items: [{ id: "order:1", severity: "critical", blocked: true, symbol: "BTC", title: "Order in quarantaine" }] },
    orderDrills: { total: 4, passed: 3, failed: 1, ok: false,
      results: [{ id: "stale", ok: false, label: "Verouderde intentie", detail: "blokkeert niet" }] },
    liveRehearsal: { verdict: "geblokkeerd", summary: "Livehandel staat uit.",
      checks: [{ id: "master", ok: false, label: "Hoofdschakelaar", detail: "staat niet op 1" }] },
    trialPromotion: { items: [{ id: "shadow-1", name: "Schaduw breakout", verdict: "promoot_kandidaat",
      tradesCount: 12, reasons: ["Alle vaste promotiecriteria zijn gehaald."] }] },
    botValue: { items: [{ id: "whale", label: "WHALE", verdict: "trekt waarde omlaag", valueScore: 25 }] }
  });
  assert.equal(review.choices.length, 3);
  assert.deepEqual(review.choices.map((row) => row.id), ["herstel", "orderbeheer", "live_repetitie"]);
  assert.ok(review.choices[0].evidence.some((row) => /BTC/.test(row)));
  assert.ok(review.choices[0].options.some((row) => row.id === "geen_wijziging"));
  assert.ok(review.choices[1].evidence[0].includes("Verouderde intentie"));
  assert.equal(review.choices[2].tone, "negative");
  assert.match(review.summary, /3 besliskeuzes deze week/);
});

test("herstel en een klaargekeurde proefwinnaar komen beide in de keuzes", () => {
  const review = buildWeeklyReview({
    now: NOW,
    actionCenter: { items: [{ id: "order-journal-quarantine", severity: "critical", title: "Order in quarantaine" }] },
    trialPromotion: { items: [{ id: "shadow-1", name: "Schaduw breakout", verdict: "promoot_kandidaat", tradesCount: 12,
      reasons: ["Alle vaste promotiecriteria zijn gehaald."] }] }
  });
  assert.deepEqual(review.choices.map((row) => row.id), ["herstel", "proefoverdracht"]);
  const promotion = review.choices[1];
  assert.equal(promotion.tone, "positive");
  assert.ok(promotion.options.some((row) => row.id === "proefoverdracht_starten"));
  assert.ok(promotion.evidence.some((row) => /promotiecriteria/.test(row)));
});

test("botwaarde, adviesstabiliteit, concentratie en muntbeweging leveren echte keuzes", () => {
  const bot = buildWeeklyReview({
    now: NOW,
    botValue: { items: [{ id: "whale", label: "WHALE", verdict: "trekt waarde omlaag", valueScore: 22 }] }
  });
  assert.equal(bot.choices[0].id, "botwaarde");
  assert.equal(bot.choices[0].tone, "warning");

  const stable = buildWeeklyReview({
    now: NOW,
    adviceStability: { verdict: "onrustig", summary: "1 munt wisselde minstens 3 keer.", counts: { unstable: 1 },
      items: [{ symbol: "SOL", changes24h: 4, label: "onrustig", tone: "negative" }] }
  });
  assert.equal(stable.choices[0].id, "advies_stabiliteit");
  assert.ok(stable.choices[0].evidence[0].includes("SOL"));

  const concentrated = buildWeeklyReview({
    now: NOW,
    ledger: { initialCash: 1000 },
    portfolio: { equity: 1000, positions: [
      { symbol: "SOL", allocation: 300 }, { symbol: "ADA", allocation: 300 }
    ] }
  });
  assert.equal(concentrated.choices[0].id, "concentratie");
  assert.ok(concentrated.choices[0].evidence.some((row) => /Groep l1/.test(row)));

  const moved = buildWeeklyReview({
    now: NOW,
    coinTime: { movers: [{ symbol: "PEPE", changePct: { h1: 8.2, h24: 15 } }, { symbol: "BTC", changePct: { h1: 0.4 } }] }
  });
  assert.equal(moved.choices[0].id, "muntbeweging");
  assert.ok(moved.choices[0].evidence[0].includes("PEPE"));
  assert.ok(moved.choices[0].evidence[0].includes("+15%"));
  assert.ok(moved.choices[0].evidence[0].includes("24u"));
});

test("zonder concrete signalen vullen proefmetingen of papierresultaat alleen bij echte data aan", () => {
  const waiting = buildWeeklyReview({
    now: NOW,
    trialPromotion: { items: [{ id: "shadow-2", name: "Wachtend", verdict: "meer_meten", tradesCount: 4, reasons: ["Nog 6 trades nodig."] }] }
  });
  assert.equal(waiting.choices.length, 1);
  assert.equal(waiting.choices[0].id, "proefmeting");
  assert.ok(waiting.choices[0].evidence[0].includes("Nog 6 trades nodig"));

  const result = buildWeeklyReview({
    now: NOW,
    ledger: { realized: 3.5, events: [{ type: "closed", net: 3.5 }, { type: "opened" }] },
    portfolio: { closedTrades: 1, netPnl: 3.5, roiPct: 0.35 }
  });
  assert.equal(result.choices.length, 1);
  assert.equal(result.choices[0].id, "papierresultaat");
  assert.ok(result.choices[0].evidence.some((row) => /3,50/.test(row)));

  // De generieke keuze mag nooit een echt signaal van de eerste drie plekken duwen.
  const full = buildWeeklyReview({
    now: NOW,
    trialPromotion: { items: [{ id: "shadow-2", name: "Wachtend", verdict: "meer_meten", tradesCount: 4 }] },
    orderDrills: { total: 2, failed: 1, results: [{ id: "x", ok: false, label: "X", detail: "fout" }] },
    liveRehearsal: { verdict: "aandacht", summary: "Slippage te hoog.", checks: [] },
    botValue: { items: [{ id: "whale", label: "WHALE", verdict: "trekt waarde omlaag" }] }
  });
  assert.equal(full.choices.length, 3);
  assert.deepEqual(full.choices.map((row) => row.id), ["orderbeheer", "live_repetitie", "botwaarde"]);
});

test("applyWeeklyDecision legt alleen geldige keuzes vast en wijzigt de invoer niet", () => {
  const review = buildWeeklyReview({ now: NOW });
  const before = JSON.stringify(review);
  assert.equal(applyWeeklyDecision(review, { choiceId: "onbekend", option: "geen_wijziging", now: NOW }).ok, false);
  assert.equal(applyWeeklyDecision(review, { choiceId: "geen_wijziging", option: "onbekend", now: NOW }).error, "unknown_option");
  assert.equal(JSON.stringify(review), before);

  const saved = applyWeeklyDecision(review, { choiceId: "geen_wijziging", option: "geen_wijziging",
    note: "  Deze week niets aanpassen.  ", now: NOW + 1000 });
  assert.equal(saved.ok, true);
  assert.equal(saved.error, null);
  assert.equal(saved.review.decisions.length, 1);
  assert.equal(saved.review.decisions[0].note, "Deze week niets aanpassen.");
  assert.equal(saved.review.decisions[0].at, NOW + 1000);
  assert.deepEqual(saved.review.decidedChoiceIds, ["geen_wijziging"]);
  assert.equal(saved.decision.choiceId, "geen_wijziging");
  assert.equal("orderPlaced" in saved.review, false);

  // Een latere keuze voor dezelfde keuze in dezelfde week vervangt de eerdere.
  const replaced = applyWeeklyDecision(saved.review, { choiceId: "geen_wijziging", option: "geen_wijziging",
    note: "Toch geen wijziging.", now: NOW + 2000 });
  assert.equal(replaced.review.decisions.length, 1);
  assert.equal(replaced.review.decisions[0].at, NOW + 2000);

  // Beslissingen uit een vorige week worden niet meegenomen in een nieuwe review.
  const nextWeek = buildWeeklyReview({ previousReview: saved.review, now: NOW + 7 * 24 * 3600000 });
  assert.equal(nextWeek.weekKey, "2026-W39");
  assert.equal(nextWeek.decisions.length, 0);

  // Een keuze die niet in de review bestaat, wordt ook na normalize geweigerd.
  const forged = normalizeWeeklyReview({ ...saved.review, choices: [{ id: "herstel", title: "Herstel", options: ["herstel_eerst"] }] });
  assert.equal(applyWeeklyDecision(forged, { choiceId: "herstel", option: "proefoverdracht_starten", now: NOW }).ok, false);
  assert.equal(applyWeeklyDecision(forged, { choiceId: "herstel", option: "herstel_eerst", now: NOW }).ok, true);
});
