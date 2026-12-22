// Nieuwe bedienings- en uitlegkaarten voor de elf verbeteringen: actiecentrum,
// orderjournaal, uitvoeringskeuze, paperfill, portefeuillerisico, promotieregel,
// live dry-run, tradeplanner, adviespaspoort en advieskwaliteit per regime.
// Alleen-lezen: deze module plaatst nooit een order of wijzigt geen regel.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const eurFmt = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numFmt = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eur = (value) => isNum(value) ? eurFmt.format(value) : "—";
const num = (value, digits = 2) => isNum(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const pct = (value, sign = false) => isNum(value) ? `${sign && value > 0 ? "+" : ""}${num(value, 2)}%` : "—";
const price = (value) => {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  return new Intl.NumberFormat("nl-NL", { maximumFractionDigits: abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8 }).format(value);
};
const when = (value) => {
  const ms = typeof value === "number" ? value : Date.parse(value);
  return isNum(ms) ? new Date(ms).toLocaleString("nl-NL", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
};
const clock = (value) => {
  const ms = typeof value === "number" ? value : Date.parse(value);
  return isNum(ms) ? new Date(ms).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
};
const set = (selector, html) => { const el = document.querySelector(selector); if (el) el.innerHTML = html; };
const sideText = (side) => side === "sell" ? "Verkoop" : side === "buy" ? "Koop" : side || "—";
const statusTone = (value) => value === "ok" || value === "ready" || value === "filled" || value === "pass" || value === "geslaagd" ? "positive"
  : ["blocked", "fail", "rejected", "stop", "error", "quarantined"].includes(value) ? "negative" : ["warning", "aandacht", "meer_meten", "partial", "waiting", "warn"].includes(value) ? "warning" : "";
const chip = (text, tone = "") => `<span class="chip ${tone ? statusTone(tone) : ""}">${esc(text)}</span>`;
const cardHead = (title, sub = "", right = "") => `<div class="next-head"><span><strong>${esc(title)}</strong>${sub ? ` <small>${esc(sub)}</small>` : ""}</span>${right}</div>`;
const note = (text) => text ? `<p class="next-note">${esc(text)}</p>` : "";
const empty = (text) => `<p class="bv-empty">${esc(text)}</p>`;

function actionCenterHtml(center) {
  if (!center) return empty("Actiecentrum is niet beschikbaar.");
  const counts = center.counts || {};
  const right = `<span class="next-row">${chip(`${counts.critical || 0} kritiek`, counts.critical ? "critical" : "")}${chip(`${counts.warning || 0} aandacht`, counts.warning ? "warning" : "")}${chip(`${counts.info || 0} info`)}</span>`;
  const items = Array.isArray(center.items) ? center.items : [];
  const list = items.length ? `<ul class="next-actions">${items.map((item) => `<li class="${esc(item.severity || "info")}">
    <span class="sev">${esc(String(item.severity || "info").toUpperCase())}</span>
    <div class="body"><strong>${esc(item.title)}</strong>${item.symbol ? ` ${chip(`${item.symbol}/EUR`)}` : ""}
      <small>${esc(item.detail)}</small></div>
    <button type="button" data-next-jump="${esc(item.target || "positions")}">${esc(item.actionLabel || "Bekijk")}</button></li>`).join("")}</ul>`
    : `<p class="bv-empty">${esc(center.summary || "Geen acties nodig.")}</p>`;
  return `${cardHead("Actiecentrum", center.summary || "", right)}${list}${note(center.note)}`;
}

function orderJournalHtml(journal) {
  if (!journal) return empty("Orderjournaal is niet beschikbaar.");
  const counts = journal.counts || {};
  const orders = Array.isArray(journal.orders) ? journal.orders.slice(0, 8) : [];
  const reasons = Array.isArray(journal.blockingReasons) ? journal.blockingReasons : [];
  const right = `<span class="next-row">${chip(`${counts.total || 0} orders`)}${journal.blocked ? chip("quarantaine actief", "negative") : chip("geen blokkade", "positive")}${counts.quarantined ? chip(`${counts.quarantined} in quarantaine`, "negative") : ""}</span>`;
  const warn = reasons.length ? `<ul class="extra-list">${reasons.map((row) => `<li class="negative">${esc(row)}</li>`).join("")}</ul>` : "";
  const rows = orders.length ? `<ul class="next-history">${orders.map((order) => `<li>
    <div class="next-row"><b>${esc(sideText(order.side))} ${esc(order.symbol || order.market || "—")}</b>${chip(`${order.type || "order"} · ${order.status || "onbekend"}`, order.status)}
      <small>${when(order.at || order.createdAt)}${order.orderId ? ` · id ${esc(order.orderId)}` : ""}${isNum(order.latencyMs) ? ` · latency ${order.latencyMs} ms` : ""}${isNum(order.slippagePct) ? ` · slippage ${pct(order.slippagePct, true)}` : ""}${isNum(order.feePaid) ? ` · kosten ${eur(order.feePaid)} ${esc(order.feeCurrency || "")}` : ""}</small></div>
    <ol class="next-timeline">${(order.timeline || []).map((event) => `<li><time>${clock(event.at)}</time><span>${esc(event.status)}</span><small>${esc(event.detail || "")}</small></li>`).join("")}</ol>
    ${order.quarantined ? `<p class="next-note negative">Quarantaine: ${esc(order.quarantineReason || "onbekende uitkomst")}. Onzekere orders worden nooit automatisch opnieuw verstuurd.</p>` : ""}</li>`).join("")}</ul>`
    : empty("Nog geen echte orders vastgelegd. Elke toekomstige schrijfactie krijgt eerst een intentie en daarna een resultaat.");
  return `${cardHead("Orderjournaal · intentie, tijdlijn en uitvoeringskwaliteit", "crashbestendig en idempotent", right)}${warn}${rows}${note(journal.note)}`;
}

function executionHtml(policy, fill) {
  if (!policy) return empty("Uitvoeringsproef is niet beschikbaar.");
  const stats = policy.stats || {};
  const plan = policy.currentPlan || null;
  const items = Array.isArray(policy.items) ? policy.items.slice(0, 6) : [];
  const sim = plan?.simulated ? `<div class="next-grid">${["market", "limit"].map((key) => {
    const row = plan.simulated[key];
    return `<div class="next-box"><b>${key === "market" ? "Markt" : "Rustende limiet"}</b>${row ? `<small>${row.available ? `${row.filled ? "gevuld" : row.partial ? "deelfill" : "geen vulling"} · gem. ${price(row.averagePrice ?? row.expectedAveragePrice)} · kosten ${eur(row.feeEur)}${isNum(row.slippagePct) ? ` · slippage ${pct(row.slippagePct, true)}` : ""}${isNum(row.fillProbabilityPct) ? ` · vulkans ${num(row.fillProbabilityPct, 0)}%` : ""}` : "geen simulatie"}</small>` : "<small>niet gesimuleerd</small>"}</div>`;
  }).join("")}</div>` : "";
  const trials = items.length ? `<div class="table-scroll"><table class="bv-table"><thead><tr><th>Tijd</th><th>Munt</th><th>Beleid</th><th>Uitkomst</th><th>Geschat voordeel</th></tr></thead><tbody>
    ${items.map((item) => `<tr><td>${clock(item.startedAt)}</td><td>${esc(item.symbol)}</td><td>${esc(item.policy)}</td><td>${esc(item.outcome || "loopt")}</td><td>${isNum(item.estimatedSavingEur) ? eur(item.estimatedSavingEur) : "—"}${isNum(item.savingPct) ? ` (${pct(item.savingPct, true)})` : ""}</td></tr>`).join("")}</tbody></table></div>`
    : empty("Nog geen afgesloten proefgevallen; de eerste volgt na een paperkoopzone.");
  const right = `<span class="next-row">${chip(`${stats.trials || 0} proeven`)}${isNum(stats.avgEstimatedSavingEur) ? chip(`gem. besparing ${eur(stats.avgEstimatedSavingEur)}`) : ""}${isNum(stats.limitFillRatePct) ? chip(`limietvulling ${num(stats.limitFillRatePct, 0)}%`) : ""}</span>`;
  return `${cardHead("Uitvoeringskeuze · vaste proef", "markt, limiet of gesplitst; verkopen altijd markt", right)}
    ${plan ? `<p class="next-row">${chip(plan.policy || "markt", plan.policy === "market" ? "ok" : "warning")}<span>${esc(plan.reason || "")}</span></p>
      <small class="next-note">Bedrag ${eur(plan.checks?.amountQuote)} · spread ${pct(plan.checks?.spreadPct)} · zichtbare diepte ${eur(plan.checks?.depthQuote)}${plan.limitPrice ? ` · limiet ${price(plan.limitPrice)}` : ""}${(plan.slices || []).length > 1 ? ` · ${plan.slices.length} deelorders` : ""}</small>${sim}` : ""}
    ${trials}${note(policy.decisionNote)}${note(policy.note)}
    ${fill ? `<p class="next-note">Fillmodel nu: allocatie ${eur(fill.allocationEur)} · beleid ${esc(fill.policy || "markt")} · ${esc(fill.reason || "")} — ${esc(fill.note || "")}</p>` : ""}`;
}

function portfolioRiskHtml(risk) {
  if (!risk) return empty("Portefeuillerisico is niet beschikbaar.");
  const positions = Array.isArray(risk.positions) ? risk.positions : [];
  const budget = risk.riskBudget || {};
  const groups = Array.isArray(risk.exposureByGroup) ? risk.exposureByGroup : [];
  const right = `<span class="next-row">${chip(`${risk.positionCount || 0} posities`)}${chip(`inzet ${eur(risk.totalExposureEur)}`)}${chip(`verlies bij stops ${eur(risk.totalStopLossEur)}`, risk.totalStopLossEur > (budget.riskPerTradeEur || Infinity) ? "warning" : "")}</span>`;
  const table = positions.length ? `<div class="table-scroll"><table class="bv-table"><thead><tr><th>Bron</th><th>Munt</th><th>Groep</th><th>Inzet</th><th>Stop</th><th>Verlies bij stop</th><th>% basis</th><th>Open P&amp;L</th></tr></thead><tbody>
    ${positions.map((row) => `<tr><td>${esc(row.source)}</td><td><b>${esc(row.symbol)}/EUR</b>${row.stopMissing ? ` ${chip("stop ontbreekt", "negative")}` : ""}</td><td>${esc(row.group)}</td><td>${eur(row.allocationEur)}</td><td>${price(row.stop)}</td><td>${eur(row.stopLossEur)}</td><td>${pct(row.riskPctOfEquity)}</td><td class="${isNum(row.openPnlEur) ? row.openPnlEur > 0 ? "positive" : row.openPnlEur < 0 ? "negative" : "" : ""}">${eur(row.openPnlEur)}</td></tr>`).join("")}</tbody></table></div>`
    : empty("Geen open posities; geen open risico.");
  const budgetRows = ["day", "week", "total"].map((key) => {
    const row = budget[key] || {}, label = key === "day" ? "Dag" : key === "week" ? "Week" : "Totaal";
    return `<span class="chip ${row.hit ? "negative" : (row.usedPct || 0) >= 80 ? "warning" : ""}">${label}: ${eur(row.pnlEur)} · ruimte ${eur(row.remainingEur)}${isNum(row.usedPct) ? ` (${num(row.usedPct, 0)}%)` : ""}</span>`;
  }).join("");
  const groupHtml = groups.length ? `<div class="next-row">${groups.map((row) => `<span class="chip ${row.overLimit || row.sharePct >= 50 ? "warning" : ""}">${esc(row.label)}: ${eur(row.exposureEur)} · ${num(row.sharePct, 1)}%${row.overLimit ? " · boven grens" : ""}</span>`).join("")}</div>` : "";
  const warnings = (risk.warnings || []).length ? `<ul class="extra-list">${risk.warnings.map((row) => `<li class="warning">${esc(row)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Portefeuille- en correlatierisico", risk.summary || "", right)}
    ${table}${groupHtml}<div class="next-row">${budgetRows}</div>
    <small class="next-note">Risicobudget per trade ${eur(budget.riskPerTradeEur)} (${pct(budget.riskPerTradePct)}) · inzetgrens ${eur(budget.exposureLimitEur)} · groepsgrens ${eur(budget.groupLimitEur)}.</small>
    ${warnings}${note(risk.note)}`;
}

function promotionHtml(promotion) {
  if (!promotion) return empty("Promotieregel is niet beschikbaar.");
  const counts = promotion.counts || {};
  const items = Array.isArray(promotion.items) ? promotion.items : [];
  const right = `<span class="next-row">${chip(`${counts.promote || 0} klaar`, counts.promote ? "positive" : "")}${chip(`${counts.measure || 0} meer meten`)}${chip(`${counts.stop || 0} stop`, counts.stop ? "negative" : "")}</span>`;
  const list = items.length ? `<div class="table-scroll"><table class="bv-table"><thead><tr><th>Proef</th><th>Oordeel</th><th>Trades</th><th>Daling</th><th>Stress netto</th><th>Advies</th></tr></thead><tbody>
    ${items.map((item) => `<tr><td><b>${esc(item.name)}</b><small> ${esc(item.kind)}</small></td><td>${chip(item.verdict, item.verdict)}</td><td>${item.tradesCount}</td><td>${pct(item.drawdownPct)}</td><td class="${isNum(item.stressNetPnl) ? item.stressNetPnl < 0 ? "negative" : "positive" : ""}">${eur(item.stressNetPnl)}</td><td><small>${esc(item.action)}</small><ul class="extra-list">${(item.reasons || []).slice(0, 3).map((row) => `<li>${esc(row)}</li>`).join("")}</ul></td></tr>`).join("")}</tbody></table></div>`
    : empty(promotion.summary || "Nog geen proefportfolio's.");
  return `${cardHead("Promotie- en degradatieregel", promotion.summary || "", right)}${list}
    <details class="desk-explainer"><summary>Vaste regel (vooraf vastgelegd)</summary><p>${esc(promotion.rule || "")}</p></details>${note(promotion.note)}`;
}

function dryRunHtml(dry) {
  if (!dry) return empty("Live dry-run is niet beschikbaar.");
  const last = dry.last || null;
  const stats = dry.stats || {};
  const right = `<span class="next-row">${chip(`${stats.runs || 0} runs`)}${chip(`${stats.ready || 0} klaar`, stats.ready ? "positive" : "")}${chip(`${stats.blocked || 0} geblokkeerd`, stats.blocked ? "negative" : "")}${chip(`${stats.errors || 0} fouten`, stats.errors ? "warning" : "")}</span>`;
  if (!last) return `${cardHead("Live-spiegelmodus · dry-run", "alleen lezen, verstuurt nooit een order", right)}${empty("De dry-run wacht op de eerste minuutcontrole.")}${note("Deze modus berekent wat de live pijplijn zou doen en controleert precisie, saldo, stop en diepte. Er wordt nooit een POST- of DELETE-order verstuurd.")}`;
  const checks = Array.isArray(last.checks) ? last.checks : [];
  const blockers = Array.isArray(last.blockers) ? last.blockers : [];
  const boost = Array.isArray(last.warnings) ? last.warnings : [];
  const preview = last.orderPreview ? `<p class="next-note"><b>Voorstel:</b> ${esc(last.orderPreview.summary || "")}${last.orderPreview.amountText ? ` · orderbedrag ${esc(last.orderPreview.amountText)}` : ""}${last.orderPreview.amountQuote ? ` · €${num(last.orderPreview.amountQuote, 2)}` : ""}</p>` : "";
  const history = Array.isArray(dry.items) && dry.items.length ? `<ul class="next-history">${dry.items.slice(-5).reverse().map((item) => `<li><time>${clock(item.at)}</time><b>${esc(item.action || "—")}</b><span>${esc(item.symbol || "—")}/EUR · ${esc(item.status || "—")}</span><small>${esc((item.blockers || []).join(", ") || item.summary || "")}</small></li>`).join("")}</ul>` : "";
  return `${cardHead("Live-spiegelmodus · dry-run", "alleen lezen, verstuurt nooit een order", right)}
    <p class="next-row">${chip(`${last.mode || "paper"} · ${last.action || "—"}`, last.status)}${chip(last.status || "—", last.status)}${chip(when(last.at))}${last.account?.checked ? chip(`account gelezen · €${num(last.account.eurAvailable, 2)}`) : chip("account niet gelezen")}</p>
    ${preview}${blockers.length ? `<ul class="extra-list">${blockers.map((row) => `<li class="negative">${esc(row.code)}: ${esc(row.message)}</li>`).join("")}</ul>` : ""}
    ${checks.length ? `<ul class="next-checks">${checks.map((row) => `<li class="${row.status === "ok" ? "positive" : row.status === "fail" ? "negative" : "warning"}"><b>${row.status === "ok" ? "✓" : row.status === "fail" ? "✕" : "–"} ${esc(row.label)}</b><small>${esc(row.detail || "")}</small></li>`).join("")}</ul>` : ""}
    ${boost.length ? `<ul class="extra-list">${boost.map((row) => `<li class="warning">${esc(row)}</li>`).join("")}</ul>` : ""}
    ${history}${note(last.note || dry.note)}`;
}

function plannerHtml(planner) {
  if (!planner) return empty("Tradeplanner is niet beschikbaar.");
  const items = Array.isArray(planner.items) ? planner.items : [];
  const right = `<span class="next-row">${chip(`${planner.counts?.buy || 0} koop`)}${chip(`${planner.counts?.sell || 0} verkoop`)}${chip(`${planner.counts?.ready || 0} klaar`, planner.counts?.ready ? "positive" : "")}</span>`;
  const list = items.length ? items.map((item) => `<article class="next-card">
    <div class="next-row"><b>${esc(item.symbol)}/EUR</b>${chip(sideText(item.side))}${chip(item.advice || "WACHT", item.advice)}${chip(item.planStatus || "—", item.planStatus)}${isNum(item.amountEur) ? chip(eur(item.amountEur)) : ""}${isNum(item.units) ? chip(`${num(item.units, 6)} eenheden`) : ""}</div>
    <p class="next-note">${esc(item.orderPreview || "")}</p>
    <small class="next-note">Instap ${price(item.entry)} · stop ${price(item.stop)} · doel ${price(item.target)}${item.side === "buy" ? ` · geschatte vulling ${price(item.averageFillPrice)} · kosten ${eur(item.feeEur)} · slippage ${pct(item.slippagePct, true)} · verlies bij stop ${eur(item.stopLossEur)}${isNum(item.stopLossPct) ? ` (${pct(item.stopLossPct)})` : ""} · winst bij doel ${eur(item.profitAtTargetEur)} · R:R ${num(item.rewardRisk, 2)} · break-even ${pct(item.breakEvenMovePct, true)}` : ` · netto ${eur(item.proceedsEur)} · P&amp;L ${eur(item.pnlEur)}`}</small>
    <details class="desk-explainer"><summary>Controles (${(item.checks || []).filter((row) => row.ok).length}/${(item.checks || []).length})</summary>
      <ul class="next-checks">${(item.checks || []).map((row) => `<li class="${row.ok ? "positive" : "negative"}"><b>${row.ok ? "✓" : "✕"} ${esc(row.label)}</b><small>${esc(row.detail || "")}</small></li>`).join("")}</ul>
      ${(item.checks || []).length ? `<p class="next-note">${esc((item.warnings || []).join(" ") || "")}</p>` : ""}</details></article>`).join("")
    : empty(planner.summary || "Geen adviezen om een orderplan voor te maken.");
  return `${cardHead("Tradeplanner · wat als ik nu koop?", planner.summary || "", right)}${list}${note(planner.note)}`;
}

function passportHtml(passports) {
  if (!passports) return empty("Adviespaspoort is niet beschikbaar.");
  const items = Array.isArray(passports.items) ? passports.items.slice(0, 8) : [];
  const changes = Array.isArray(passports.recentChanges) ? passports.recentChanges.slice(0, 6) : [];
  const right = `<span class="next-row">${chip(`${passports.total || 0} paspoorten`)}${chip(`${passports.changedCount || 0} wijzigingen`, passports.changedCount ? "warning" : "")}</span>`;
  const list = items.length ? items.map((item) => `<details class="desk-explainer"><summary><b>${esc(item.symbol)}/EUR</b> ${chip(sideText(item.side))} ${chip(item.advice || "WACHT", item.advice)} ${chip(item.regime || "unknown")} · ${when(item.at)}</summary>
    <small class="next-note">Score ${item.score ?? "—"} · vertrouwen ${item.confidence ?? "—"}% · datapoort ${esc(item.dataTrust?.status || "onbekend")} · kosten ${pct(item.costs?.totalCostPct)} · break-even ${pct(item.costs?.breakEvenMovePct, true)}</small>
    <small class="next-note">Niveaus: instap ${price(item.levels?.entry)} · zone ${price(item.levels?.entryLow)} · stop ${price(item.levels?.stop)} · doel ${price(item.levels?.target)}${item.expiry ? ` · verloopt ${when(item.expiry)}` : ""}</small>
    <small class="next-note">Ongeldig: ${esc(item.invalidation || "—")}</small>
    <small class="next-note">Stemmen: ${(item.botVotes || []).map((vote) => `${esc(vote.name || vote.id)} (${esc(vote.contribution || "wacht")})`).join(" · ") || "—"}</small>
    ${(item.changes || []).length ? `<p class="next-note">Waarom veranderd: ${item.changes.map((change) => `${esc(change.label || change.field)}: ${esc(change.before ?? "—")} → ${esc(change.after ?? "—")}`).join(" · ")}</p>` : `<p class="next-note">${esc(item.summary || "Eerste paspoort.")}</p>`}</details>`).join("")
    : empty("Nog geen paspoorten vastgelegd.");
  const recent = changes.length ? `<ul class="next-history">${changes.map((item) => `<li><time>${when(item.at)}</time><b>${esc(item.symbol)}/EUR ${esc(sideText(item.side))}</b><span>${esc((item.changes || []).map((change) => `${change.label || change.field}: ${change.before ?? "—"} → ${change.after ?? "—"}`).join(" · "))}</span></li>`).join("")}</ul>` : "";
  return `${cardHead("Adviespaspoort · waarom veranderd", "compact bewijs per advies", right)}${recent}${list}${note(passports.note)}`;
}

function regimeHtml(regime) {
  if (!regime) return empty("Regimekwaliteit is niet beschikbaar.");
  const rows = Array.isArray(regime.currentRows) ? regime.currentRows : [];
  const others = Array.isArray(regime.otherRows) ? regime.otherRows : [];
  const current = regime.currentAdvice || {};
  const right = `<span class="next-row">${chip(`regime ${regime.currentRegimeLabel || regime.currentRegime || "—"}`)}${current.verdict ? chip(`advies ${current.verdict}${current.symbol ? ` ${current.symbol}` : ""}`, current.verdict) : ""}${chip(`${regime.smallSampleThreshold || 10} nodig voor band`)}</span>`;
  const table = rows.length ? `<div class="table-scroll"><table class="bv-table"><thead><tr><th>Reeks</th><th>n</th><th>Geraakt</th><th>95%-band</th><th>Gem. netto</th></tr></thead><tbody>
    ${rows.map((row) => `<tr><td>${esc(row.label)}${row.smallSample ? ` ${chip("kleine steekproef", "warning")}` : ""}</td><td>${row.n}</td><td>${pct(row.hitRatePct)}</td><td>${pct(row.lowPct)} – ${pct(row.highPct)}</td><td class="${isNum(row.avgNetPct) ? row.avgNetPct > 0 ? "positive" : row.avgNetPct < 0 ? "negative" : "" : ""}">${pct(row.avgNetPct, true)}</td></tr>`).join("")}</tbody></table></div>`
    : empty("Nog geen metingen in het huidige regime.");
  const otherHtml = others.length ? `<p class="next-note">Andere regimes: ${others.map((row) => `${esc(row.label)} (${row.n} metingen${isNum(row.avgNetPct) ? `, gem. ${pct(row.avgNetPct, true)}` : ""})`).join(" · ")}</p>` : "";
  const warnings = (regime.warnings || []).length ? `<ul class="extra-list">${regime.warnings.map((row) => `<li class="warning">${esc(row)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Advieskwaliteit per marktregime", regime.summary || "", right)}${table}${otherHtml}${warnings}${note(regime.note)}`;
}

function renderNextUi(data) {
  if (!data) return;
  set("#next-action-center", actionCenterHtml(data.actionCenter));
  set("#next-desk-next", [
    `<article class="next-card" id="next-order-journal">${orderJournalHtml(data.orderJournal)}</article>`,
    `<article class="next-card" id="next-execution">${executionHtml(data.executionPolicy, data.paperFillModel)}</article>`,
    `<article class="next-card" id="next-portfolio-risk">${portfolioRiskHtml(data.portfolioRisk)}</article>`,
    `<article class="next-card" id="next-promotion">${promotionHtml(data.trialPromotion)}</article>`,
    `<article class="next-card" id="next-dry-run">${dryRunHtml(data.liveDryRun)}</article>`
  ].join(""));
  set("#advice-next", [
    `<article class="next-card" id="next-trade-planner">${plannerHtml(data.tradePlanner)}</article>`,
    `<article class="next-card" id="next-passports">${passportHtml(data.advicePassports)}</article>`,
    `<article class="next-card" id="next-regime">${regimeHtml(data.adviceRegime)}</article>`
  ].join(""));
}

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-next-jump]");
  if (!button) return;
  const target = button.dataset.nextJump;
  if (target === "advice") {
    document.querySelector('[data-view="advice"]')?.click();
    return;
  }
  const map = { positions: "#next-portfolio-risk", risk: "#next-portfolio-risk", trades: "#next-order-journal", order: "#next-order-journal", safety: "#extra-safety" };
  const node = document.querySelector(map[target] || "#next-portfolio-risk");
  if (node) { node.scrollIntoView({ behavior: "smooth", block: "start" }); const focus = node.querySelector("summary,button"); if (focus) focus.focus?.(); }
});
export { renderNextUi };
