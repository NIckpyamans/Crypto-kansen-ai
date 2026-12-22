import test from "node:test";
import assert from "node:assert/strict";
import { buildBotValue, wilsonLowerPct } from "../lib/bot-value.js";

const HOUR = 3600000;
const base = 100 * HOUR;

function trade(symbol, openedAt, closedAt, entry, exit) {
  return { type: "closed", symbol, openedAt, closedAt, at: closedAt, entry, price: exit,
    net: (exit / entry - 1) * 100, allocation: 100 };
}
function passport(symbol, at, side, botVotes) {
  return { key: `${symbol}|${side}`, symbol, side: side || "buy", at, botVotes };
}
const vote = (id, stance) => ({ id, stance, contribution: stance === "support" ? "steunt" : stance === "block" ? "bezwaar" : stance === "caution" ? "let op" : "wacht" });

test("botwaarde zonder uitkomsten is eerlijk leeg", () => {
  const report = buildBotValue({ now: base });
  assert.equal(report.items.length, 10);
  assert.equal(report.counts.insufficient, 10);
  assert.deepEqual(report.ranked, []);
  for (const item of report.items) {
    assert.equal(item.verdict, "te weinig data");
    assert.equal(item.valueScore, null);
    assert.equal(item.metrics.adviceCount, 0);
    assert.equal(item.metrics.checks, 0);
    assert.equal(item.metrics.hitRatePct, null);
    assert.equal(item.metrics.avgNetPct, null);
    assert.ok(item.label);
  }
  assert.match(report.summary, /Nog geen botwaarde meetbaar/);
});

test("aanwezigheid van een bot in de huidige stand telt niet als prestatie", () => {
  const report = buildBotValue({ agents: [{ id: "chief", status: "ACTIEF", verdict: "KOOP" }], now: base });
  const chief = report.items.find((item) => item.id === "chief");
  assert.equal(chief.current.present, true);
  assert.equal(chief.verdict, "te weinig data");
  assert.equal(chief.valueScore, null);
  assert.equal(chief.metrics.checks, 0);
});

test("paspoortstemmen worden gekoppeld aan afgesloten papertrades", () => {
  const ledger = { events: [
    trade("BTC", base + 1000, base + 2000, 100, 105),
    trade("ETH", base + 3000, base + 4000, 100, 104),
    trade("SOL", base + 5000, base + 6000, 100, 103),
    trade("ADA", base + 7000, base + 8000, 100, 102),
    trade("DOT", base + 9000, base + 10000, 100, 101)
  ] };
  const advicePassports = { items: [
    passport("BTC", base, "buy", [vote("chief", "support"), vote("risk", "block")]),
    passport("ETH", base + 2000, "buy", [vote("chief", "support"), vote("risk", "block")]),
    passport("SOL", base + 4000, "buy", [vote("chief", "support"), vote("risk", "block")]),
    passport("ADA", base + 6000, "buy", [vote("chief", "support"), vote("risk", "block")]),
    passport("DOT", base + 8000, "buy", [vote("chief", "support"), vote("risk", "block")])
  ] };
  const report = buildBotValue({ ledger, advicePassports, now: base + 11000 });
  const chief = report.items.find((item) => item.id === "chief");
  const risk = report.items.find((item) => item.id === "risk");
  assert.equal(chief.metrics.checks, 5);
  assert.equal(chief.metrics.hitRatePct, 100);
  assert.equal(chief.metrics.avgNetPct, 3);
  assert.ok(chief.valueScore > 55);
  assert.equal(chief.verdict, "voegt waarde toe");
  assert.equal(risk.metrics.checks, 5);
  assert.equal(risk.metrics.hitRatePct, 0);
  assert.equal(risk.verdict, "trekt waarde omlaag");
  assert.deepEqual(report.ranked[0], "chief");
  assert.equal(report.counts.valuable, 1);
  assert.equal(report.counts.negative, 1);
  assert.equal(report.counts.insufficient, 8);
});

test("oude of losse paspoorten en wachtstemmen leveren geen valse check", () => {
  const ledger = { events: [trade("BTC", base + 30 * HOUR, base + 31 * HOUR, 100, 110)] };
  const advicePassports = { items: [
    passport("BTC", base, "buy", [vote("scout", "support")]),
    passport("BTC", base + 29 * HOUR, "buy", [vote("sniper", "caution"), vote("whale", "wait")])
  ] };
  const report = buildBotValue({ ledger, advicePassports, now: base + 32 * HOUR });
  const scout = report.items.find((item) => item.id === "scout");
  const sniper = report.items.find((item) => item.id === "sniper");
  const whale = report.items.find((item) => item.id === "whale");
  assert.equal(scout.metrics.checks, 0);
  assert.equal(scout.verdict, "te weinig data");
  assert.equal(sniper.metrics.checks, 1);
  assert.equal(sniper.metrics.hitRatePct, 0);
  assert.equal(sniper.valueScore, null);
  assert.equal(sniper.verdict, "te weinig data");
  assert.equal(whale.metrics.checks, 0);
  assert.equal(whale.metrics.adviceCount, 1);
});

test("meerdere paspoortmomentopnamen voor dezelfde trade tellen één keer", () => {
  const ledger = { events: [trade("BTC", base + 1000, base + 2000, 100, 105)] };
  const advicePassports = { items: [
    passport("BTC", base, "buy", [vote("chief", "support")]),
    passport("BTC", base + 500, "buy", [vote("chief", "support")])
  ] };
  const report = buildBotValue({ ledger, advicePassports, now: base + 3000 });
  const chief = report.items.find((item) => item.id === "chief");
  assert.equal(chief.metrics.checks, 1);
  assert.equal(chief.metrics.closedTrades, 1);
});

test("proefhandel-controles met directe botstemmen en resultaat tellen mee", () => {
  const paperValidation = { items: [
    { id: "v1", symbol: "BTC", status: "closed", netPct: 4, botVotes: [vote("scout", "support"), vote("rug", "block")] },
    { id: "v2", symbol: "ETH", status: "closed", netPct: -2, botVotes: [vote("scout", "support"), vote("rug", "block")] },
    { id: "v3", symbol: "SOL", status: "closed", netPct: -1, botVotes: [vote("scout", "support"), vote("rug", "block")] },
    { id: "v4", symbol: "ADA", status: "open", netPct: 9, botVotes: [vote("scout", "support")] }
  ] };
  const report = buildBotValue({ paperValidation, now: base });
  const scout = report.items.find((item) => item.id === "scout");
  const rug = report.items.find((item) => item.id === "rug");
  assert.equal(scout.metrics.checks, 3);
  assert.equal(scout.metrics.hitRatePct, 33.3);
  assert.equal(scout.verdict, "trekt waarde omlaag");
  assert.equal(rug.metrics.checks, 3);
  assert.equal(rug.metrics.hitRatePct, 66.7);
  assert.equal(rug.verdict, "trekt waarde omlaag", "de Wilson-ondergrens houdt een kleine 2-op-3-steekproef laag");
  assert.equal(rug.metrics.closedTrades, 3);
  assert.ok(report.items.every((item) => item.valueScore === null || Number.isFinite(item.valueScore)));
});

test("een steekproef met gemengde treffers kan neutraal zijn", () => {
  const paperValidation = { items: Array.from({ length: 8 }, (_, index) => ({
    id: `n${index}`, symbol: "BTC", status: "closed", netPct: index < 6 ? 2 : -2,
    botVotes: [vote("whale", "support")]
  })) };
  const report = buildBotValue({ paperValidation, now: base });
  const whale = report.items.find((item) => item.id === "whale");
  assert.equal(whale.metrics.checks, 8);
  assert.equal(whale.metrics.hitRatePct, 75);
  assert.ok(whale.valueScore >= 40 && whale.valueScore < 55);
  assert.equal(whale.verdict, "neutraal");
});

test("Wilson-ondergrens is begrensd en veilig bij lege invoer", () => {
  assert.equal(wilsonLowerPct(0, 0), null);
  assert.equal(wilsonLowerPct(5, 5), 56.6);
  assert.ok(wilsonLowerPct(3, 3) < wilsonLowerPct(30, 30));
  assert.equal(wilsonLowerPct(0, 4), 0);
  assert.ok(wilsonLowerPct(4, 5) <= 100);
});
