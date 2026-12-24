import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkReturns, buildStrategyLeaderboard, buildValidationSummary } from "../lib/strategy-leaderboard.js";
import { buildAdviceLifecycle } from "../lib/advice-lifecycle.js";
import { normalizeAlertQuality, recordAlertFeedback, summarizeAlertQuality, qualityAdjustedPreferences } from "../lib/alert-quality.js";
import { buildWeeklyReport, cronWeeklyReportItem, weeklyReportDue, weekKeyFor } from "../lib/weekly-report.js";
import { normalizeAlertPreferences, routeAlert } from "../lib/alert-preferences.js";
import { cronAlertItems, deliverCronAlerts } from "../lib/alert-delivery.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const DAY = 24 * 3600000;

test("benchmark returns use buy-and-hold from the start date and equal-weight basket", () => {
  const day = 24 * 3600000;
  const candlesBySymbol = {
    BTC: [{ timestamp: NOW - 8 * day, close: 100 }, { timestamp: NOW - 1 * day, close: 110 }],
    ETH: [{ timestamp: NOW - 8 * day, close: 50 }, { timestamp: NOW - 1 * day, close: 60 }],
    SOL: [{ timestamp: NOW - 8 * day, close: 20 }, { timestamp: NOW - 1 * day, close: 18 }]
  };
  const result = benchmarkReturns({ candlesBySymbol, startedAt: NOW - 8 * day, now: NOW });
  assert.equal(result.btcPct, 10);
  assert.equal(result.basketPct, 6.67, "BTC 10%, ETH 20% en SOL -10% geven gemiddeld 6,67%");
});

test("leaderboard ranks strategies by net return and compares them with BTC, basket and cash", () => {
  const paperTrades = Array.from({ length: 30 }, (_, i) => ({ net: i % 3 === 0 ? -0.2 : 0.4, fees: 0.05 }));
  const leaderboard = buildStrategyLeaderboard({
    paper: { initialCash: 50, equity: 53, netPnl: 3, roiPct: 6, closedTrades: 30, wins: 8, losses: 4,
      trades: paperTrades, feesPaid: 0.6, curve: [{ value: 50 }, { value: 52 }, { value: 51 }, { value: 53 }] },
    regie: { initialCash: 50, equity: 48, netPnl: -2, roiPct: -4, closedTrades: 11, wins: 4, losses: 7,
      trades: Array.from({ length: 11 }, () => ({ net: -0.2 })) },
    shadows: { items: [{ id: "cash", name: "Proef A", initialCash: 50, equity: 51, netPnl: 1, roiPct: 2,
      tradesCount: 10, wins: 5, losses: 5, trades: [], evaluation: { n: 10, mean: 0.1, lower: -0.5, upper: 0.7 } }],
      benchmark: { id: "cash", name: "Contant" } },
    live: { trades: [{ pnlEur: 0.5, at: NOW - DAY }], realized: 0.5, initialCash: 50 },
    benchmarks: { btcPct: 3, basketPct: 1.5 }, startedAt: NOW - 7 * DAY, now: NOW
  });
  assert.equal(leaderboard.ranking[0].id, "paperbot");
  assert.equal(leaderboard.ranking[0].rank, 1);
  assert.equal(leaderboard.ranking[0].maxDrawdownPct, 1.92);
  assert.equal(leaderboard.ranking[0].noCostNetPnl, 3.6);
  assert.equal(leaderboard.ranking[0].vsBtcPct, 3);
  assert.equal(leaderboard.ranking[0].verdict, "beter na kosten");
  assert.equal(leaderboard.items.some((item) => item.id === "cash" && item.kind === "benchmark"), true);
  assert.equal(leaderboard.items.some((item) => item.id === "btc" && item.roiPct === 3), true);
  assert.equal(leaderboard.items.find((item) => item.id === "live").trades, 1);
  const verdicts = buildStrategyLeaderboard({ paper: { initialCash: 50, netPnl: 2, roiPct: 4, closedTrades: 30,
    trades: Array.from({ length: 30 }, () => ({ net: 0.4 })), curve: [{ value: 50 }, { value: 52 }] }, now: NOW });
  assert.equal(verdicts.ranking[0].verdict, "beter na kosten");
  assert.ok(verdicts.ranking[0].ciLow > 0);
});

test("the fixed validation gate stresses costs, compares with BTC and requires frozen rules", () => {
  const trades = Array.from({ length: 30 }, (_, i) => ({ net: i % 4 === 0 ? -0.1 : 0.5, stressCost: 0.12 }));
  const leaderboard = buildStrategyLeaderboard({
    paper: { initialCash: 50, equity: 61, netPnl: 11, roiPct: 22, trades, wins: 22, losses: 8 },
    regie: { initialCash: 50, equity: 49, netPnl: -1, roiPct: -2, trades: Array.from({ length: 10 }, () => ({ net: -0.1, stressCost: 0.1 })) },
    benchmarks: { btcPct: 5, basketPct: 2 }, startedAt: NOW - 30 * DAY, now: NOW
  });
  assert.equal(leaderboard.ranking[0].stressComplete, true);
  assert.ok(leaderboard.ranking[0].stressRoiPct < leaderboard.ranking[0].roiPct, "extra costs lower the result");
  assert.equal(leaderboard.ranking[0].stressVerdict, "beter na kosten");
  const frozen = buildValidationSummary({ leaderboard, ruleVersions: { since: NOW - 31 * DAY, changedSincePinned: false },
    startedAt: NOW - 30 * DAY, now: NOW });
  assert.equal(frozen.rulesFrozen, true);
  assert.equal(frozen.items.find((row) => row.id === "paperbot").passed, true);
  assert.equal(frozen.items.find((row) => row.id === "regie-portfolio").passed, false);
  const late = buildValidationSummary({ leaderboard, ruleVersions: { since: NOW - 5 * DAY, changedSincePinned: false },
    startedAt: NOW - 30 * DAY, now: NOW });
  assert.equal(late.rulesFrozen, false);
  assert.equal(late.items.find((row) => row.id === "paperbot").passed, false);
  assert.match(late.items.find((row) => row.id === "paperbot").reasons.join(" "), /na de start/);
});

test("advice lifecycle links current advice via trigger and paper event and counts conversion", () => {
  const adviceAt = NOW - 3 * 3600000 - 600000;
  const ledger = { ...initialLedger(), events: [
    { type: "opened", at: NOW - 3 * 3600000, symbol: "SOL", price: 20 },
    { type: "closed", at: NOW - 2 * 3600000, symbol: "SOL", price: 21, net: 0.8, openedAt: NOW - 3 * 3600000, reason: "target" }
  ] };
  const advice = {
    advisor: { verdict: "WACHT", at: new Date(adviceAt).toISOString() },
    buyAdvices: [{ side: "buy", advice: "WACHT", symbol: "SOL", at: new Date(adviceAt).toISOString(), score: 52,
      blocker: { code: "chief-caution", label: "CHIEF ziet risk-off", detail: "Markt is risk-off." },
      paperbot: { label: "Koopzone actief", text: "Paperbot wacht op SOL." } }],
    sellAdvices: []
  };
  const triggers = { items: [{ origin: "regie", symbol: "SOL", side: "buy", status: "waiting", triggerText: "Koop bij €19" }] };
  const adviceLog = { points: [{ at: NOW - 3 * 3600000 - 601000, verdict: "KOOP", symbol: "SOL", side: "buy", score: 70 }] };
  const result = buildAdviceLifecycle({ advice, adviceLog, ledger, triggers, portfolio: { position: null, pending: null }, now: NOW });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].blocker, "CHIEF ziet risk-off");
  assert.equal(result.items[0].steps.length, 5);
  assert.equal(result.items[0].steps[4].status, "afgesloten");
  assert.equal(result.items[0].linkedNet, 0.8);
  assert.equal(result.recent[0].linked, "gesloten");
  assert.equal(result.conversion.advicePoints, 1);
  assert.ok(result.conversion.conversionPct > 0);
  assert.equal(result.conversion.stalledByBlocker["CHIEF ziet risk-off"], 1);
});

test("alert feedback mutes dismissed kinds but never priority 1 and lowers a 60% dismissed kind", () => {
  let quality = null;
  for (let i = 0; i < 5; i++) quality = recordAlertFeedback(quality, { kind: "scout_chance", action: "dismissed", at: NOW + i }).alertQuality;
  for (let i = 0; i < 5; i++) quality = recordAlertFeedback(quality, { kind: "exit_alert", action: "dismissed", at: NOW + i }).alertQuality;
  for (let i = 0; i < 3; i++) quality = recordAlertFeedback(quality, { kind: "risk_blocked", action: "dismissed", at: NOW + i }).alertQuality;
  for (let i = 0; i < 2; i++) quality = recordAlertFeedback(quality, { kind: "risk_blocked", action: "opened", at: NOW + i }).alertQuality;
  const summary = summarizeAlertQuality(quality, { now: NOW });
  assert.deepEqual(summary.autoMuted, ["scout_chance"]);
  assert.deepEqual(summary.deprioritized, ["risk_blocked"]);
  assert.equal(summary.kinds.find((row) => row.kind === "exit_alert").suggested, "behouden");
  const adjusted = qualityAdjustedPreferences(normalizeAlertPreferences({ quietEnabled: false }), summary);
  assert.ok(adjusted.mutedKinds.includes("scout_chance"));
  assert.ok(adjusted.lowPriorityKinds.includes("risk_blocked"));
  assert.equal(routeAlert({ kind: "scout_chance", at: NOW }, adjusted).deliver, false);
  assert.equal(routeAlert({ kind: "exit_alert", at: NOW }, adjusted).deliver, true);
  assert.equal(routeAlert({ kind: "risk_blocked", at: NOW }, adjusted).priority, 3);
});

test("weekly report summarises results and delivers one weekly message per week", async () => {
  let quality = null;
  for (let i = 0; i < 5; i++) quality = recordAlertFeedback(quality, { kind: "scout_chance", action: "dismissed", at: NOW + i }).alertQuality;
  assert.equal(weekKeyFor(NOW).startsWith("2026-W"), true);
  assert.equal(weeklyReportDue(NOW - 8 * DAY, NOW), true);
  assert.equal(weeklyReportDue(NOW - 1 * DAY, NOW), false);
  const report = buildWeeklyReport({
    portfolio: { equity: 51.5, netPnl: 1.5, roiPct: 3, closedTrades: 8, wins: 5, losses: 3 },
    leaderboard: { ranking: [{ rank: 1, name: "Paperbot", kind: "paper", roiPct: 3, netPnl: 1.5, trades: 8, verdict: "te weinig trades", costDragPct: 1.2 }],
      benchmarks: { btcPct: 2, basketPct: -0.5 } },
    blockerOutcomes: { items: [{ label: "Spread", verdict: "voorkomen verlies", meanNetPct: -0.4 }] },
    ruleVersions: { id: "rules-shadow-v3-paper-1", changedSincePinned: false, note: "" },
    opsHealth: { alerts: { status: "ok", deadLetterCount: 0, consecutiveFailures: 0 } },
    alertQuality: summarizeAlertQuality(quality, { now: NOW }), now: NOW
  });
  assert.ok(report.sections.some((section) => section.key === "resultaat"));
  assert.ok(report.sections.some((section) => section.key === "meldingen"));
  assert.ok(report.highlights[0].includes("Paperbot"));
  const state = { ...initialLedger(), startedAt: NOW - 8 * DAY, realized: 1.2, wins: 4, losses: 2,
    events: [{ type: "closed", net: 1.2 }], live: { trades: [] }, alertQuality: quality };
  assert.equal(cronWeeklyReportItem({ ...state, startedAt: NOW - 2 * DAY }, { now: NOW }), null);
  const item = cronWeeklyReportItem(state, { now: NOW });
  assert.equal(item.kind, "weekly_report");
  assert.ok(item.text.length <= 340);
  const raw = cronAlertItems({ ...state, cadence: { lastAt: NOW, streak: 8 } }, { now: NOW, preferences: null });
  assert.equal(raw.items.some((row) => row.kind === "weekly_report"), true);
  const seen = [];
  const delivered = await deliverCronAlerts(state, { env: { ALERT_WEBHOOK_URL: "https://hooks.example.test/alert" }, now: NOW,
    fetcher: async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200 }; } });
  assert.equal(delivered.items.some((row) => row.kind === "weekly_report"), true);
  assert.equal(seen[0].alerts[0].kind, "weekly_report");
  assert.equal(delivered.state.weeklyReportAt, NOW);
  const again = await deliverCronAlerts(delivered.state, { env: { ALERT_WEBHOOK_URL: "https://hooks.example.test/alert" }, now: NOW + 60000,
    fetcher: async () => { throw Error("no second weekly message expected"); } });
  assert.equal(again.items.some((row) => row.kind === "weekly_report"), false);
  assert.equal(normalizeAlertQuality(delivered.state.alertQuality).version, 1);
});
