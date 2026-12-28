import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const elements = new Map([
  ["#desk-now", { innerHTML: "", dataset: {} }],
  ["#desk-positions", { innerHTML: "", dataset: {} }],
  ["#next-action-center", { innerHTML: "" }],
  ["#next-desk-next", { innerHTML: "" }],
  ["#advice-next", { innerHTML: "" }]
]);
globalThis.document = {
  querySelector: (selector) => elements.get(selector) || null,
  addEventListener: () => {}
};
const { renderNextUi, renderNextUiTop, renderNextUiMain, renderNextUiAdvice, renderDeskNow,
  deskNowHtml, deskPositionsHtml } = await import("../public/next-ui.js");

const NOW = Date.parse("2026-12-21T12:00:00Z");
const baseData = {
  selected: "SOL",
  markets: [{ symbol: "SOL", price: 54, mid: 54, bid: 53.99, ask: 54.01 }],
  portfolio: {
    equity: 50.4, netPnl: 0.4, closedTrades: 3, hardStopPct: 2,
    position: { symbol: "SOL", entry: 52, mark: 54, stop: 53.51, target: 56.7, openedAt: NOW - 3600000, openPnlPct: 1.2 }
  },
  risk: {
    governor: { dailyLoss: 0.004, rules: { maxDailyLoss: 0.03, maxTotalLoss: 0.1, maxPositions: 1 }, checks: { dailyLoss: true, totalLoss: true, maxPositions: true } },
    planner: { verdict: "healthy" }
  },
  dataTrust: { status: "ok", summary: "Koersdata bevestigd door tweede bron." },
  actionCenter: {
    summary: "1 actie nodig",
    counts: { critical: 0, warning: 1, info: 0 },
    items: [{ severity: "warning", title: "Prijstrigger nadert", detail: "1 papieren trigger dicht bij de zone.", actionLabel: "Bekijk advies", target: "advice" }]
  },
  consensus: { nextStep: "Volg de paperbot." }
};

test("het Nu doen-blok vat risico, datapoort en volgende stap samen zonder dubbele positie", () => {
  const html = deskNowHtml(baseData, NOW);
  assert.equal((html.match(/class="now-row"/g) || []).length, 3);
  assert.match(html, /NU DOEN/);
  assert.match(html, /1 aandachtspunt/);
  assert.doesNotMatch(html, /Long SOL\/EUR/);
  assert.doesNotMatch(html, /Open positie/);
  assert.match(html, /Binnen grenzen/);
  assert.match(html, /Groen/);
  assert.match(html, /Prijstrigger nadert/);
  assert.match(html, /data-now-jump="risk"/);
  assert.match(html, /data-now-jump="safety"/);
  assert.match(html, /data-now-jump="actions"/);
});

test("het positieblok toont instap, koers, stop, doel, afstand, afloop en volgende paperbotstap", () => {
  const html = deskPositionsHtml(baseData, NOW);
  assert.equal((html.match(/class="pos-card"/g) || []).length, 1);
  assert.match(html, /SOL\/EUR/);
  assert.match(html, /Instap/);
  assert.match(html, /Stop/);
  assert.match(html, /Doel/);
  assert.match(html, /\+5,00%/);
  assert.match(html, /-0,91%/);
  assert.match(html, /Afloop/);
  assert.match(html, /Volgende stap/);
  assert.match(html, /data-now-jump="position-detail"/);
});

test("een koopzone krijgt een positiekaart met afloop, en zonder positie verschijnt een lege status", () => {
  const pendingData = {
    ...baseData,
    markets: [{ symbol: "ETH", price: 101, mid: 101 }],
    portfolio: { ...baseData.portfolio, position: null, pending: { symbol: "ETH", entryLow: 100, entry: 101, stop: 98, target: 108, expiresAt: NOW + 600000 } }
  };
  const pending = deskPositionsHtml(pendingData, NOW);
  assert.equal((pending.match(/class="pos-card pos-pending"/g) || []).length, 1);
  assert.match(pending, /Koopzone/);
  assert.match(pending, /Wacht op instap/);
  assert.match(pending, /verloopt/);
  assert.doesNotMatch(pending, /pos-empty/);

  const flat = deskPositionsHtml({ ...baseData, portfolio: { ...baseData.portfolio, position: null, pending: null } }, NOW);
  assert.match(flat, /class="pos-empty"/);
  assert.doesNotMatch(flat, /class="pos-card/);
});

test("het Nu doen- en positieblok worden in de daarvoor bestemde elementen gerenderd", () => {
  renderDeskNow(baseData, NOW);
  assert.match(elements.get("#desk-now").innerHTML, /NU DOEN/);
  assert.equal(elements.get("#desk-now").dataset.ready, "1");
  assert.match(elements.get("#desk-positions").innerHTML, /class="pos-card"/);
});

test("de opgesplitste renderfuncties vullen alleen hun eigen doel en renderNextUi blijft alles vullen", () => {
  renderNextUiTop({ ...baseData, actionCenter: { ...baseData.actionCenter } });
  assert.match(elements.get("#next-action-center").innerHTML, /Actiecentrum/);
  assert.equal(elements.get("#next-desk-next").innerHTML, "");
  renderNextUiMain({});
  assert.match(elements.get("#next-desk-next").innerHTML, /next-recovery-wizard/);
  assert.equal(elements.get("#advice-next").innerHTML, "");
  renderNextUiAdvice({});
  assert.match(elements.get("#advice-next").innerHTML, /next-coin-time/);
  elements.get("#next-desk-next").innerHTML = "";
  elements.get("#advice-next").innerHTML = "";
  renderNextUi({ ...baseData, actionCenter: baseData.actionCenter });
  assert.match(elements.get("#next-action-center").innerHTML, /Actiecentrum/);
  assert.match(elements.get("#next-desk-next").innerHTML, /next-portfolio-risk/);
  assert.match(elements.get("#advice-next").innerHTML, /next-weekly-review/);
});

test("de dashboardpagina bevat de nieuwe mobiele blokken, kopbalkknoppen en luie secties", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["desk-now", "desk-positions", "desk-unread-link", "desk-unread-badge", "logout", "desk-dossier-card", "desk-notify-card"]) {
    assert.match(html, new RegExp(`id="${id}"`), `mist id ${id}`);
  }
  assert.match(html, /<form class="desk-logout-form" method="post" action="\/logout">/);
  const lazyKeys = [...html.matchAll(/data-lazy-section="([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(lazyKeys, ["agents", "dossiers", "insights", "lower", "next", "research", "shadow", "system", "track"]);
});
