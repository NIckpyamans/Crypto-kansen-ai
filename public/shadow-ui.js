// Proefportfolio comparison, execution quality, per-variant bot review and the
// read-only execution preflight. This module only builds DOM from read-only API
// data and fetches GET /api/preflight on request; it never changes a position.
const COLORS = { control: "#7dd3fc", early: "#f5c451", "risk-on": "#86efac", cautious: "#c4b5fd", "half-size": "#f472b6", "atr-stop": "#fb923c", "trailing-stop": "#2dd4bf", "trend-hold": "#e879f9", "no-slow-trend": "#a3e635", "no-hour-filter": "#f87171", "low-volume": "#fde047", cash: "#94a3b8" };
const eur2 = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eurSigned = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numFmt = (value, digits = 2) => Number.isFinite(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const pct = (value, sign = false) => Number.isFinite(value) ? `${new Intl.NumberFormat("nl-NL", { signDisplay: sign ? "always" : "auto", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}%` : "—";
let lastSymbol = null;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const fmtEur = (value) => Number.isFinite(value) ? eur2.format(value) : "—";
const fmtSigned = (value) => Number.isFinite(value) ? eurSigned.format(value) : "—";
const n = (value) => typeof value === "number" && Number.isFinite(value);
const VERDICTS = { "beter": "Beter na kosten", "slechter": "Slechter na kosten", "onbeslist": "Onbeslist", "nulmeting": "Nulmeting" };
const REASONS = { stop: "stop", target: "doel", timeout: "72 uur", "trend-break": "trendbreuk", expired: "verlopen", invalidated: "ongeldig" };

function verdictText(item) {
  const ev = item.evaluation || {};
  if (ev.status === "nulmeting") return "Nulmeting";
  const base = VERDICTS[ev.verdict || "onbeslist"] || "Onbeslist";
  if (ev.status === "te weinig trades") return ev.finished ? `${base} · te weinig trades` : `${base} · ${ev.n || 0}/${ev.minTrades || 30} trades`;
  return base;
}
function verdictClass(item) {
  const v = item.evaluation?.verdict;
  return v === "beter" ? "positive" : v === "slechter" ? "negative" : "neutral";
}
function limitsText(item) {
  if (item.id === "cash") return "geen trades";
  const parts = [`risico ${numFmt(item.riskPct, 1)}%`];
  if (n(item.maxAllocationPct)) parts.push(`max ${numFmt(item.maxAllocationPct, 0)}% inleg`);
  if (item.stopMode === "atr") parts.push("stop 2× ATR(14)");
  if (n(item.trailPct)) parts.push(`meelopende stop ${numFmt(item.trailPct, 2)}%`);
  if (n(item.trendBreakMinHoldMin)) parts.push(`trendbreuk pas na ${numFmt(item.trendBreakMinHoldMin, 0)} min`);
  if (!n(item.maxDailyLoss) && !n(item.maxTotalLoss)) parts.push("geen dag-/totaalstop (zoals paperbot)");
  else parts.push(`dagstop ${numFmt(item.maxDailyLoss, 1)}%`, `totaalstop ${numFmt(item.maxTotalLoss, 1)}%`);
  return parts.join(" · ");
}
function stateText(item) {
  if (item.id === "cash") return `${fmtEur(item.initialCash)} blijft contant`;
  if (item.position) return `Open: ${item.position.symbol}/EUR · ${pct(item.position.openPnlPct, true)}`;
  if (item.pending) return `Koopzone: ${item.pending.symbol}/EUR · wacht op fill`;
  if (item.blocked) return `Geblokkeerd: ${item.blockedLabel || item.blocked}`;
  if (item.evaluation?.finished) return item.finishLabel || "Afgerond";
  return "Geen positie";
}
function tradeLine(trade) {
  if (!trade) return "—";
  return `${esc(trade.symbol)} ${fmtSigned(trade.net)} (${esc(REASONS[trade.reason] || trade.reason || "—")})`;
}
function regimeText(regimes = {}) {
  const parts = Object.entries(regimes).filter(([, row]) => row.n > 0)
    .map(([key, row]) => `${key} ${row.n}× ${fmtSigned(row.net)}`);
  return parts.length ? parts.join(" · ") : "—";
}

function cardsHtml(summary) {
  return summary.items.map((item) => {
    const last = (item.trades || []).slice(0, 3).map(tradeLine).join(" · ");
    const exec = item.execution || {};
    const execLine = exec.trades ? ` · fill ${exec.avgLatencyMs === null ? "—" : `${Math.round(exec.avgLatencyMs / 1000)} s`} · spread ${pct(exec.avgSpreadPct)}` : "";
    return `<article class="shadow-item">
      <div class="shadow-head"><strong>${esc(item.name)}</strong><b class="${item.netPnl >= 0 ? "positive" : "negative"}">${fmtSigned(item.netPnl)}</b></div>
      <p class="shadow-rule">${esc(item.rule)}</p>
      <div class="shadow-meta">
        <span>${esc(stateText(item))}</span>
        <span>${item.tradesCount || 0} ${(item.tradesCount || 0) === 1 ? "trade" : "trades"} · ${item.wins || 0} winst / ${item.losses || 0} verlies · ${verdictText(item)}</span>
        <small>${esc(limitsText(item))}${execLine}${last ? ` · Laatste: ${last}` : ""}</small>
      </div>
    </article>`;
  }).join("");
}

function curveSvg(summary) {
  const series = [...summary.items, summary.benchmark].filter(Boolean);
  const all = series.flatMap((item) => item.curve || []).filter((point) => n(point.at) && n(point.value));
  if (!all.length) return "";
  const minAt = Math.min(...all.map((point) => point.at)), maxAt = Math.max(...all.map((point) => point.at));
  const values = all.map((point) => point.value);
  const baseline = summary.benchmark?.initialCash ?? summary.items?.[0]?.initialCash ?? 50;
  const minV = Math.min(baseline, ...values), maxV = Math.max(baseline, ...values);
  const pad = Math.max(0.02, (maxV - minV) * 0.15), lo = minV - pad, hi = maxV + pad;
  const W = 560, H = 160, L = 46, R = 10, T = 10, B = 24;
  const x = (at) => L + (maxAt === minAt ? (W - L - R) / 2 : ((at - minAt) / (maxAt - minAt)) * (W - L - R));
  const y = (value) => T + ((hi - value) / (hi - lo)) * (H - T - B);
  const grid = [minV, (minV + maxV) / 2, maxV].map((value) => `<line x1="${L}" x2="${W - R}" y1="${y(value).toFixed(1)}" y2="${y(value).toFixed(1)}" stroke="rgba(255,255,255,.08)" /><text x="${L - 5}" y="${(y(value) + 3).toFixed(1)}" text-anchor="end" class="shadow-axis">${fmtEur(value)}</text>`).join("");
  const lines = series.map((item) => {
    const points = (item.curve || []).filter((point) => n(point.at) && n(point.value)).map((point) => `${x(point.at).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
    return points ? `<polyline fill="none" stroke="${COLORS[item.id] || "#fff"}" stroke-width="2" points="${points}" />` : "";
  }).join("");
  const legend = series.map((item) => `<span><i style="background:${COLORS[item.id] || "#fff"}"></i>${esc(item.name)}</span>`).join("");
  return `<div class="shadow-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Winstcurves van de proefportfolio's">${grid}${lines}</svg><div class="shadow-legend">${legend}</div></div>`;
}

function comparisonHtml(summary) {
  const rows = [...summary.items, summary.benchmark].filter(Boolean).map((item) => `<tr>
    <td data-label="Portefeuille"><i class="shadow-dot" style="background:${COLORS[item.id] || "#fff"}"></i>${esc(item.name)}</td>
    <td data-label="Waarde">${fmtEur(item.equity)}</td>
    <td data-label="Netto" class="${item.netPnl > 0 ? "positive" : item.netPnl < 0 ? "negative" : ""}">${fmtSigned(item.netPnl)}</td>
    <td data-label="Rendement">${pct(item.roiPct, true)}</td>
    <td data-label="Grootste daling">${pct(item.drawdownPct)}</td>
    <td data-label="Trades">${item.tradesCount || 0}</td>
    <td data-label="Bij 0,5% kosten">${item.execution && item.execution.trades ? fmtSigned(item.execution.netStressFee) : "—"}</td>
    <td data-label="Oordeel"><span class="shadow-verdict ${verdictClass(item)}">${esc(verdictText(item))}</span></td>
    <td class="shadow-regimes bv-mobile-wide" data-label="Marktregime">${esc(regimeText(item.regimes))}</td>
  </tr>`).join("");
  return `<div class="shadow-panel">
    <div class="shadow-panel-head"><strong>Vergelijking</strong><small>contant is de nulmeting</small></div>
    ${curveSvg(summary)}
    <div class="table-scroll"><table class="bv-table bv-mobile-cards shadow-table"><thead><tr><th>Portefeuille</th><th>Waarde</th><th>Netto</th><th>Rendement</th><th>Grootste daling</th><th>Trades</th><th>Bij 0,5% kosten</th><th>Oordeel</th><th>Marktregime</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="shadow-note">${esc(summary.evaluationRule || "")}</p>
  </div>`;
}

function executionHtml(summary) {
  const traded = summary.items.filter((item) => item.execution && item.execution.trades > 0);
  if (!traded.length) return `<div class="shadow-panel"><div class="shadow-panel-head"><strong>Uitvoeringskwaliteit</strong><small>nog geen afgesloten trades</small></div><p class="shadow-note">Zodra een proefportfolio sluit, staan hier de tijd tot fill, koersdrift, spread en het effect van kosten (0,25% marktorder, 0,15% limietorder en 0,5% stress per kant).</p></div>`;
  const sum = (key) => traded.reduce((total, item) => total + (item.execution[key] || 0), 0);
  const trades = sum("trades");
  const weighted = (key) => traded.reduce((total, item) => total + (item.execution[key] || 0) * item.execution.trades, 0) / trades;
  const perVariant = traded.map((item) => `<span><b>${esc(item.name)}</b>: ${item.execution.trades}× · gem. ${item.execution.avgLatencyMs === null ? "—" : `${Math.round(item.execution.avgLatencyMs / 1000)} s`} tot fill · drift ${pct(item.execution.avgDriftPct, true)} · spread ${pct(item.execution.avgSpreadPct)} · 0,25%: ${fmtSigned(item.execution.netBaseFee)} · 0,15%: ${fmtSigned(item.execution.netLowFee)} · 0,5%: ${fmtSigned(item.execution.netStressFee)}</span>`).join("");
  return `<div class="shadow-panel">
    <div class="shadow-panel-head"><strong>Uitvoeringskwaliteit</strong><small>${trades} afgesloten ${trades === 1 ? "trade" : "trades"}</small></div>
    <p class="shadow-exec-line">Gemiddeld ${Math.round(weighted("avgLatencyMs") / 1000)} s tot fill · koersdrift ${pct(weighted("avgDriftPct"), true)} · spread ${pct(weighted("avgSpreadPct"))} · kosten 0,25%: ${fmtSigned(sum("netBaseFee"))} · bij 0,15%: ${fmtSigned(sum("netLowFee"))} (verschil ${fmtSigned(sum("lowFeeDelta"))}) · bij 0,5%: ${fmtSigned(sum("netStressFee"))} (verschil ${fmtSigned(sum("stressFeeDelta"))}).</p>
    <div class="shadow-exec-grid">${perVariant}</div>
  </div>`;
}

function missedHtml(summary) {
  if (!summary || !summary.scans) return `<div class="shadow-panel"><div class="shadow-panel-head"><strong>Gemiste kansen</strong><small>nog geen scans</small></div><p class="shadow-note">De teller start bij de volgende paperronde.</p></div>`;
  const rows = (summary.items || []).slice(0, 8).map((item) => `<span><b>${esc(item.label)}</b>: ${item.count}× (${pct(item.sharePct)} van alle blokkades)</span>`).join("");
  return `<div class="shadow-panel">
    <div class="shadow-panel-head"><strong>Gemiste kansen</strong><small>${summary.scans} scans · ${summary.published} koopzones · ${summary.total || 0} blokkades</small></div>
    <p class="shadow-note">Per scan geteld welke controle een fictieve instap tegenhield. Een koopzone-publicatie telt als succes. Pas na deze meting één regel per keer aan in een aparte proefportfolio.</p>
    ${rows ? `<div class="shadow-exec-grid">${rows}</div>` : '<p class="shadow-note">Nog geen blokkade geteld.</p>'}
  </div>`;
}

function reviewsHtml(summary) {
  const blocks = summary.items.map((item) => {
    const scored = (item.reviewOutcomes?.bots || []).filter((bot) => bot.supported.n || bot.blocked.n);
    const rows = scored.map((bot) => {
      const part = (bucket) => bucket.n ? `${bucket.n}× (${bucket.right} goed / ${bucket.wrong} fout${bucket.neutral ? ` / ${bucket.neutral} gelijk` : ""})` : "—";
      return `<div class="shadow-review-row"><b>${esc(bot.name)}</b><span>Steunde ${part(bot.supported)}</span><span>Blokkeerde ${part(bot.blocked)}</span></div>`;
    }).join("");
    return `<div class="shadow-review-block"><strong>${esc(item.name)}</strong>${rows || '<p class="shadow-note">Nog geen afgesloten trade met botreview.</p>'}</div>`;
  }).join("");
  return `<details class="shadow-panel shadow-details"><summary><strong>Botreview per proefportfolio</strong><small>apart geteld van de paperbot</small></summary>${blocks}<p class="shadow-note">EXIT sluit de trade en telt niet als voorspelling. WHALE en SIGNAL doen niet mee.</p></details>`;
}

function preflightHtml(result) {
  if (!result) return "";
  const line = (item) => `<p class="shadow-check ${item.ok ? "ok" : item.optional ? "warn" : "bad"}"><i></i><b>${esc(item.label)}</b> ${esc(item.detail)}</p>`;
  const paper = result.paper || {}, real = result.realExecution || {};
  const risk = real.riskPreview || null;
  const money = (value) => Number.isFinite(Number(value)) ? new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value)) : "—";
  const pct = (value) => Number.isFinite(Number(value)) ? `${Number(value).toFixed(2)}%` : "—";
  const riskHtml = risk ? `<div class="shadow-panel shadow-risk"><h4>Risico vóór een echte order</h4>
    <p class="shadow-note">Order ${money(risk.orderEur)} · geschat verlies bij stop ${money(risk.stopLossEur)} (${pct(risk.stopLossPctVanSaldo)} van saldo) · kosten ${money(risk.feeEur)} · inzet ${pct(risk.inzetPctVanSaldo)} van vrij saldo.</p>
    <p class="shadow-note">Resterend budget — dag ${money(risk.remaining?.dailyEur)} · week ${money(risk.remaining?.weeklyEur)} · totaal ${money(risk.remaining?.totalEur)}. Grens per trade ${money(risk.limits?.riskPerTradeEur)} (${pct((risk.limits?.riskPerTradePct || 0) * 100)}), inzetgrens ${money(risk.limits?.exposureEur)}.</p>
    ${(risk.warnings || []).length ? `<p class="shadow-note">Let op: ${esc(risk.warnings.map((item) => item.message).join(" "))}</p>` : ""}
    ${(risk.blockers || []).length ? `<p class="shadow-note">Tegenhouden: ${esc(risk.blockers.map((item) => item.message).join(" "))}</p>` : ""}</div>` : "";
  const deadMan = real.deadMan || null;
  const deadHtml = deadMan ? `<p class="shadow-note">Dodemanscontrole: ${deadMan.ok ? "planner en positie worden gevolgd" : esc(deadMan.alerts.map((item) => item.message).join(" "))}</p>` : "";
  return `<div class="shadow-preflight-grid">
    <div><h4>Fictief traden: ${paper.ready ? "klaar" : "nog niet klaar"}</h4>${(paper.checks || []).map(line).join("")}</div>
    <div><h4>Echte orders: ${real.ready ? "voorwaarden klaar" : real.enabled ? "nog niet klaar" : "uit (standaard)"}</h4>${(real.checks || []).map(line).join("")}${(real.blockers || []).length ? `<p class="shadow-note">Open punten: ${esc(real.blockers.map((item) => item.message).join(" "))}</p>` : ""}${deadHtml}<p class="shadow-note">${esc(result.source || "")} Order(s) verstuurd: ${Number(result.ordersPlaced) || 0}.</p></div>
  </div>${riskHtml}`;
}

function preflightSection() {
  return `<div class="shadow-panel shadow-preflight">
    <div class="shadow-panel-head"><strong>Uitvoeringscontrole</strong><button type="button" id="desk-preflight" class="shadow-preflight-btn">Controleer nu</button></div>
    <p class="shadow-note">Alleen-lezen: test het papierregister, de minuutplanner, Bitvavo-saldo, minimumorder en klok. Er wordt geen order verstuurd.</p>
    <div id="desk-preflight-result" aria-live="polite"></div>
  </div>`;
}

export function renderShadowPortfolios(data) {
  const target = document.querySelector("#desk-shadow");
  if (!target) return;
  lastSymbol = data?.selected || null;
  const summary = data?.shadowPortfolios;
  if (!summary) { target.innerHTML = '<p class="desk-empty">Proefportfolio\'s laden bij de volgende paperronde.</p>'; return; }
  target.innerHTML = `<div class="shadow-cards">${cardsHtml(summary)}</div>
    ${comparisonHtml(summary)}${executionHtml(summary)}${missedHtml(data?.entryBlockers)}${reviewsHtml(summary)}${preflightSection()}`;
}

async function runPreflight(button) {
  const box = document.querySelector("#desk-preflight-result");
  if (!box || !button) return;
  button.disabled = true;
  button.textContent = "Controleren…";
  box.innerHTML = '<p class="shadow-note">Alleen-lezen controle loopt…</p>';
  try {
    const query = lastSymbol ? `?symbol=${encodeURIComponent(lastSymbol)}` : "";
    const response = await fetch(`/api/preflight${query}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Error(result?.message || "Uitvoeringscontrole niet bereikbaar.");
    box.innerHTML = preflightHtml(result);
  } catch (error) {
    box.innerHTML = `<p class="shadow-check bad"><i></i><b>Controle mislukt</b> ${esc(error.message || "Onbekende fout.")}</p>`;
  } finally {
    button.disabled = false;
    button.textContent = "Controleer nu";
  }
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("#desk-preflight");
  if (button) runPreflight(button);
});
