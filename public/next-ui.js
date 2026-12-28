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
  const trials = items.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-execution-table"><thead><tr><th>Tijd</th><th>Munt</th><th>Beleid</th><th>Uitkomst</th><th>Geschat voordeel</th></tr></thead><tbody>
    ${items.map((item) => `<tr><td data-label="Tijd">${clock(item.startedAt)}</td><td data-label="Munt"><b>${esc(item.symbol)}/EUR</b></td><td data-label="Beleid">${esc(item.policy)}</td><td data-label="Uitkomst">${esc(item.outcome || "loopt")}</td><td data-label="Geschat voordeel">${isNum(item.estimatedSavingEur) ? eur(item.estimatedSavingEur) : "—"}${isNum(item.savingPct) ? ` (${pct(item.savingPct, true)})` : ""}</td></tr>`).join("")}</tbody></table></div>`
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
  const table = positions.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-risk-table"><thead><tr><th>Bron</th><th>Munt</th><th>Groep</th><th>Inzet</th><th>Stop</th><th>Verlies bij stop</th><th>% basis</th><th>Open P&amp;L</th></tr></thead><tbody>
    ${positions.map((row) => `<tr><td data-label="Bron">${esc(row.source)}</td><td data-label="Munt"><b>${esc(row.symbol)}/EUR</b>${row.stopMissing ? ` ${chip("stop ontbreekt", "negative")}` : ""}</td><td data-label="Groep">${esc(row.group)}</td><td data-label="Inzet">${eur(row.allocationEur)}</td><td data-label="Stop">${price(row.stop)}</td><td data-label="Verlies bij stop">${eur(row.stopLossEur)}</td><td data-label="% basis">${pct(row.riskPctOfEquity)}</td><td data-label="Open P&amp;L" class="${isNum(row.openPnlEur) ? row.openPnlEur > 0 ? "positive" : row.openPnlEur < 0 ? "negative" : "" : ""}">${eur(row.openPnlEur)}</td></tr>`).join("")}</tbody></table></div>`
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
  const list = items.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-promotion-table"><thead><tr><th>Proef</th><th>Oordeel</th><th>Trades</th><th>Daling</th><th>Stress netto</th><th>Advies</th></tr></thead><tbody>
    ${items.map((item) => `<tr><td data-label="Proef"><b>${esc(item.name)}</b><small> ${esc(item.kind)}</small></td><td data-label="Oordeel">${chip(item.verdict, item.verdict)}</td><td data-label="Trades">${item.tradesCount}</td><td data-label="Daling">${pct(item.drawdownPct)}</td><td data-label="Stress netto" class="${isNum(item.stressNetPnl) ? item.stressNetPnl < 0 ? "negative" : "positive" : ""}">${eur(item.stressNetPnl)}</td><td class="bv-mobile-wide" data-label="Advies"><small>${esc(item.action)}</small><ul class="extra-list">${(item.reasons || []).slice(0, 3).map((row) => `<li>${esc(row)}</li>`).join("")}</ul></td></tr>`).join("")}</tbody></table></div>`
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
  const table = rows.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-regime-table"><thead><tr><th>Reeks</th><th>n</th><th>Geraakt</th><th>95%-band</th><th>Gem. netto</th></tr></thead><tbody>
    ${rows.map((row) => `<tr><td data-label="Reeks">${esc(row.label)}${row.smallSample ? ` ${chip("kleine steekproef", "warning")}` : ""}</td><td data-label="n">${row.n}</td><td data-label="Geraakt">${pct(row.hitRatePct)}</td><td data-label="95%-band">${pct(row.lowPct)} – ${pct(row.highPct)}</td><td data-label="Gem. netto" class="${isNum(row.avgNetPct) ? row.avgNetPct > 0 ? "positive" : row.avgNetPct < 0 ? "negative" : "" : ""}">${pct(row.avgNetPct, true)}</td></tr>`).join("")}</tbody></table></div>`
    : empty("Nog geen metingen in het huidige regime.");
  const otherHtml = others.length ? `<p class="next-note">Andere regimes: ${others.map((row) => `${esc(row.label)} (${row.n} metingen${isNum(row.avgNetPct) ? `, gem. ${pct(row.avgNetPct, true)}` : ""})`).join(" · ")}</p>` : "";
  const warnings = (regime.warnings || []).length ? `<ul class="extra-list">${regime.warnings.map((row) => `<li class="warning">${esc(row)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Advieskwaliteit per marktregime", regime.summary || "", right)}${table}${otherHtml}${warnings}${note(regime.note)}`;
}

let lastData = null;
async function postMode(payload) {
  const response = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload) });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}
const signedPct = (value, digits = 2) => {
  const text = pct(value, true);
  return `<span class="${isNum(value) ? value > 0 ? "positive" : value < 0 ? "negative" : "" : ""}">${esc(text)}</span>`;
};
const boolMark = (ok) => ok === true ? "<span class=\"positive\">✓</span>" : ok === false ? "<span class=\"negative\">✕</span>" : "–";

function recoveryWizardHtml(wizard) {
  if (!wizard) return empty("Herstelwizard is niet beschikbaar.");
  const counts = wizard.counts || {};
  const items = Array.isArray(wizard.items) ? wizard.items : [];
  const right = `<span class="next-row">${chip(`${counts.critical || 0} kritiek`, counts.critical ? "negative" : "")}${chip(`${counts.warning || 0} aandacht`, counts.warning ? "warning" : "")}${chip(`${counts.info || 0} info`)}</span>`;
  const list = items.length ? `<ul class="next-actions">${items.map((item) => `<li class="${esc(item.severity || "info")}">
    <span class="sev">${esc(String(item.severity || "info").toUpperCase())}</span>
    <div class="body"><strong>${esc(item.title)}</strong>${item.symbol ? ` ${chip(`${item.symbol}/EUR`)}` : ""}
      <small>${esc(item.detail || "")}</small>
      <ol class="next-timeline">${(item.steps || []).map((step) => `<li>${esc(step)}</li>`).join("")}</ol>
      <div class="next-row">${(item.actions || []).filter((a) => a && a.type !== "wait").map((a) => {
        const kind = a.type === "paper_protect_stop" ? "paper_protect" : a.type;
        return `<button type="button" data-recovery-action="${esc(kind)}" data-symbol="${esc(a.symbol || "")}">${esc(a.label || kind)}</button>`;
      }).join("")}</div>
    </div></li>`).join("")}</ul>` : empty(wizard.summary || "Geen herstel nodig.");
  return `${cardHead("Veilige herstelwizard", wizard.summary || "", right)}${list}${note(wizard.note)}`;
}

function paperValidationHtml(validation) {
  if (!validation) return empty("Proefhandel-controle is niet beschikbaar.");
  const stats = validation.stats || {};
  const items = Array.isArray(validation.items) ? validation.items.slice(0, 10) : [];
  const right = `<span class="next-row">${chip(validation.verdict || "geen_data", validation.verdict)}${chip(`${stats.wins || 0} goed / ${stats.losses || 0} fout`)}${chip(`${stats.followedRulesPct ?? "—"}% volgens regels`)}${chip(eur(stats.netEur))}</span>`;
  const rows = items.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-validation-table"><thead><tr><th>Munt</th><th>Status</th><th>Inzet</th><th>Stop / doel</th><th>Checks</th><th>Uitkomst</th><th>Les</th></tr></thead><tbody>
    ${items.map((item) => {
      const checks = Array.isArray(item.checks) ? item.checks : [];
      const ok = checks.filter((check) => check.ok === true).length;
      return `<tr><td data-label="Munt"><b>${esc(item.symbol)}/EUR</b><small> ${esc(when(item.at))}</small></td><td data-label="Status">${chip(item.status, item.status === "closed" ? (item.outcome === "right" ? "positive" : "negative") : item.status)}</td><td data-label="Inzet">${eur(item.allocation)}</td><td data-label="Stop / doel">${price(item.stop)} / ${price(item.target)}</td><td data-label="Checks">${ok}/${checks.length} ${checks.some((check) => check.ok === false) ? chip("aandacht", "warning") : ""}</td><td data-label="Uitkomst">${isNum(item.net) ? `<span class="${item.net > 0 ? "positive" : item.net < 0 ? "negative" : ""}">${eur(item.net)}</span>` : "—"}${isNum(item.netPct) ? `<small> ${pct(item.netPct, true)}</small>` : ""}${item.reason ? `<small> · ${esc(item.reason)}</small>` : ""}</td><td class="bv-mobile-wide" data-label="Les"><small>${esc(item.lesson || "—")}</small></td></tr>`;
    }).join("")}</tbody></table></div>` : empty("Nog geen paperbeslissingen gecontroleerd.");
  const lessons = Array.isArray(validation.lessons) ? `<ul class="extra-list">${validation.lessons.map((row) => `<li>${esc(row)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Proefhandel-controle", validation.summary || "", right)}${rows}${lessons}<p class="next-note">Controles: ${validation.checks?.passed || 0} geslaagd, ${validation.checks?.failed || 0} niet gehaald · gem. netto ${pct(stats.avgNetPct, true)} · ${stats.total || 0} beslissingen vastgelegd.</p>${note(validation.note)}`;
}

function promotionPlanHtml(promotion) {
  if (!promotion) return empty("Proefoverdracht is niet beschikbaar.");
  const plan = promotion.plan || {};
  const candidate = promotion.candidate || null;
  const steps = Array.isArray(promotion.steps) ? promotion.steps : [];
  const blockers = Array.isArray(promotion.blockers) ? promotion.blockers : [];
  const right = `<span class="next-row">${chip(promotion.ready ? "klaar" : plan.active ? "proef loopt" : plan.status === "ready_for_review" ? "review" : "geblokkeerd", promotion.ready ? "positive" : plan.active || plan.status === "ready_for_review" ? "warning" : "")}${chip(`${plan.tradesSinceStart || 0}/${promotion.minTrades || 30} trades`)}${chip(eur(plan.netSinceStartEur))}</span>`;
  const stepList = `<ul class="next-checks">${steps.map((step) => `<li class="${step.done ? "positive" : "warning"}"><b>${step.done ? "✓" : "–"} ${esc(step.label)}</b><small>${esc(step.detail || "")}</small></li>`).join("")}</ul>`;
  const button = promotion.ready && candidate ? `<button type="button" data-promote-start="${esc(candidate.id)}">Veilige proefoverdracht starten</button>` : "";
  return `${cardHead("Proefoverdracht naar de paperfase", promotion.summary || "", right)}
    ${stepList}${blockers.length ? `<ul class="extra-list">${blockers.map((row) => `<li class="warning">${esc(row)}</li>`).join("")}</ul>` : ""}
    ${plan.note ? `<p class="next-note">${esc(plan.note)}</p>` : ""}${button ? `<div class="next-row">${button}</div>` : ""}${note(promotion.note)}`;
}

function liveRehearsalHtml(rehearsal) {
  if (!rehearsal) return empty("Live-repetitie is niet beschikbaar.");
  const checks = Array.isArray(rehearsal.checks) ? rehearsal.checks : [];
  const totals = rehearsal.totals || {};
  const trades = Array.isArray(rehearsal.trades) ? rehearsal.trades.slice(0, 8) : [];
  const right = `<span class="next-row">${chip(rehearsal.verdict || "onbekend", rehearsal.verdict)}${chip(`${totals.n || 0} trades`)}${chip(`verschil ${eur(totals.diffEur)}`)}${chip(`stress ${eur(totals.stressNetEur)}`)}</span>`;
  const checkList = `<ul class="next-checks">${checks.map((row) => `<li class="${row.ok ? "positive" : "negative"}"><b>${row.ok ? "✓" : "✕"} ${esc(row.label)}</b><small>${esc(row.detail || "")}</small></li>`).join("")}</ul>`;
  const rows = trades.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-rehearsal-table"><thead><tr><th>Munt</th><th>Paper netto</th><th>Live repetitie</th><th>Verschil</th><th>Slippage</th><th>Stress netto</th></tr></thead><tbody>
    ${trades.map((row) => `<tr><td data-label="Munt"><b>${esc(row.symbol || "—")}</b><small> ${esc(row.status || "")}</small></td><td data-label="Paper netto">${eur(row.paperNet)}</td><td data-label="Live repetitie">${eur(row.liveNet)}</td><td data-label="Verschil">${eur(row.diffEur)}</td><td data-label="Slippage">${pct(row.slippagePct, true)}</td><td data-label="Stress netto">${eur(row.stressNet)}</td></tr>`).join("")}</tbody></table></div>` : "";
  return `${cardHead("Live-repetitie · kosten en grenzen", rehearsal.summary || "", right)}
    <p class="next-note">Gem. slippage ${pct(totals.avgSlippagePct, true)} · slechtst ${pct(totals.worstSlippagePct, true)} · limieten: ${rehearsal.limits?.liveAllowed ? "LIVE_TRADING_ENABLED=1" : "live blijft uit"}, max order ${isNum(rehearsal.limits?.maxOrderEur) ? eur(rehearsal.limits.maxOrderEur) : "geen eigen grens"}, minimum order ${isNum(rehearsal.limits?.minOrderQuote) ? `${price(rehearsal.limits.minOrderQuote)} EUR` : "onbekend"}.</p>
    ${checkList}${rows}${note(rehearsal.note)}`;
}

function orderDrillsHtml(drills) {
  if (!drills) return empty("Storingstests zijn niet beschikbaar.");
  const results = Array.isArray(drills.results) ? drills.results : [];
  const right = `<span class="next-row">${chip(drills.verdict || "onbekend", drills.verdict)}${chip(`${drills.passed || 0}/${drills.total || 0} geslaagd`, drills.ok ? "positive" : "negative")}${drills.at ? chip(`laatst ${when(drills.at)}`) : ""}${drills.stale ? chip("verouderd", "warning") : ""}</span>`;
  const list = results.length ? `<ul class="next-checks">${results.map((row) => `<li class="${row.ok ? "positive" : "negative"}"><b>${row.ok ? "✓" : "✕"} ${esc(row.label)}</b><small>${esc(row.detail || "")}</small></li>`).join("")}</ul>` : empty("Nog geen storingstests uitgevoerd.");
  return `${cardHead("Opzettelijke storingstests in orderbeheer", drills.summary || "", right)}${list}${note(drills.note)}`;
}

function botValueHtml(value) {
  if (!value) return empty("Botwaarde is niet beschikbaar.");
  const counts = value.counts || {};
  const items = Array.isArray(value.items) ? value.items : [];
  const right = `<span class="next-row">${chip(`${counts.valuable || 0} waardevol`, counts.valuable ? "positive" : "")}${chip(`${counts.negative || 0} omlaag`, counts.negative ? "negative" : "")}${chip(`${counts.insufficient || 0} te weinig data`)}</span>`;
  const rows = items.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-botvalue-table"><thead><tr><th>Bot</th><th>Rol</th><th>Oordeel</th><th>Checks</th><th>Treffers</th><th>Gem. netto</th><th>Score</th></tr></thead><tbody>
    ${items.map((row) => `<tr><td data-label="Bot"><b>${esc(row.label || row.id)}</b><small> ${row.current?.present ? `${esc(row.current.status || "")} · ${esc(row.current.verdict || "")}` : "niet actief"}</small></td><td data-label="Rol">${esc(row.role || "—")}</td><td data-label="Oordeel">${chip(row.verdict || "—", row.tone || "")}</td><td data-label="Checks">${row.metrics?.checks ?? 0}</td><td data-label="Treffers">${pct(row.metrics?.hitRatePct)}</td><td data-label="Gem. netto">${pct(row.metrics?.avgNetPct, true)}</td><td data-label="Score">${isNum(row.valueScore) ? `${num(row.valueScore, 1)}%` : "—"}</td></tr>`).join("")}</tbody></table></div>` : empty(value.summary || "Nog geen bots gemeten.");
  const details = items.filter((row) => row.detail).length ? `<ul class="extra-list">${items.filter((row) => row.detail).slice(0, 6).map((row) => `<li>${esc(row.label || row.id)}: ${esc(row.detail)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Welke bot voegt echt waarde toe", value.summary || "", right)}${rows}${details}${note(value.note)}`;
}

function entryGuardHtml(guard) {
  if (!guard) return empty("Concentratierem is niet beschikbaar.");
  const exposure = guard.exposure || {};
  const groups = Array.isArray(exposure.groups) ? exposure.groups : [];
  const blockers = Array.isArray(guard.blockers) ? guard.blockers : [];
  const warnings = Array.isArray(guard.warnings) ? guard.warnings : [];
  const right = `<span class="next-row">${chip(guard.allowed === false ? "geblokkeerd" : "toegestaan", guard.allowed === false ? "negative" : "positive")}${chip(`groep ${pct(exposure.candidateGroupPct)} / ${guard.limit?.maxGroupPct || 35}%`)}${chip(`munt ${pct(exposure.candidateSymbolPct)} / ${guard.limit?.maxSymbolPct || 25}%`)}${guard.singleAsset ? chip("eenmuntstrategie") : ""}</span>`;
  const rows = groups.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-entryguard-table"><thead><tr><th>Groep</th><th>Huidig</th><th>Na instap</th><th>Munten</th></tr></thead><tbody>
    ${groups.map((row) => `<tr><td data-label="Groep">${esc(row.label || row.group)}</td><td data-label="Huidig">${eur(row.value)} (${pct(row.pct)})</td><td data-label="Na instap">${eur(row.valueAfter)} (${pct(row.pctAfter)})</td><td class="bv-mobile-wide" data-label="Munten">${esc((row.symbols || []).join(", ") || "—")}</td></tr>`).join("")}</tbody></table></div>` : "";
  const list = [...blockers.map((row) => `<li class="negative">${esc(row.label)}: ${esc(row.detail)}</li>`), ...warnings.map((row) => `<li class="warning">${esc(row)}</li>`)].join("");
  return `${cardHead("Concentratierem als instapregel", guard.summary || "", right)}${rows}${list ? `<ul class="extra-list">${list}</ul>` : ""}${note(guard.rule || guard.note)}`;
}

function candidateTimelineHtml(timeline) {
  if (!timeline) return empty("Kandidaattijdlijn is niet beschikbaar.");
  const counts = timeline.counts || {};
  const items = Array.isArray(timeline.items) ? timeline.items.slice(0, 8) : [];
  const right = `<span class="next-row">${chip(`${counts.current || 0} actief`, counts.current ? "warning" : "")}${chip(`${counts.waiting || 0} wachtend`)}${chip(`${counts.closed || 0} afgesloten`, counts.closed ? "positive" : "")}${chip(`${counts.blocked || 0} geblokkeerd`, counts.blocked ? "negative" : "")}</span>`;
  const list = items.length ? items.map((item, index) => `<details class="desk-explainer" ${index === 0 ? "open" : ""}><summary><b>${esc(item.symbol)}/EUR</b> ${chip(item.stageLabel || item.stage || "—", item.tone || "")}${item.current ? chip("nu actief", "warning") : ""}${item.lastAt ? ` <small>${when(item.lastAt)}</small>` : ""}</summary>
    <p class="next-note"><b>Openstaande stap:</b> ${esc(item.gap || "—")}</p>
    <ol class="next-timeline">${(item.events || []).map((event) => `<li><time>${when(event.at)}</time><b>${esc(event.label)}</b><small> ${esc(event.detail || "")}</small></li>`).join("")}</ol></details>`).join("") : empty(timeline.summary || "Nog geen kandidaten gevolgd.");
  return `${cardHead("Kandidaattijdlijn · van advies tot resultaat", timeline.summary || "", right)}${list}${note(timeline.note)}`;
}

function coinTimeHtml(coin) {
  if (!coin) return empty("Munt-tijdanalyse is niet beschikbaar.");
  const counts = coin.counts || {};
  const rows = Array.isArray(coin.symbols) ? coin.symbols : [];
  const briefs = coin.botBriefs && typeof coin.botBriefs === "object" ? Object.entries(coin.botBriefs) : [];
  const right = `<span class="next-row">${chip(`${counts.symbols || 0} munten`)}${chip(`${counts.rising || 0} stijgend`, counts.rising ? "positive" : "")}${chip(`${counts.falling || 0} dalend`, counts.falling ? "negative" : "")}${chip(`${counts.movers || 0} bewegingen`, counts.movers ? "warning" : "")}</span>`;
  const table = rows.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-coin-time-table"><thead><tr><th>Munt</th><th>Koers</th><th>30m</th><th>1u</th><th>2u</th><th>4u</th><th>24u</th><th>Trend</th><th>Volatiliteit</th><th>Volume</th></tr></thead><tbody>
    ${rows.map((row) => `<tr><td data-label="Munt"><b>${esc(row.symbol)}/EUR</b>${(row.flags || []).length ? ` ${chip((row.flags || []).slice(0, 2).join(", "), "warning")}` : ""}</td><td data-label="Koers">${price(row.price)}</td>${["m30", "h1", "h2", "h4", "h24"].map((key, index) => `<td data-label="${["30 min", "1 uur", "2 uur", "4 uur", "24 uur"][index]}">${signedPct(row.changePct?.[key])}</td>`).join("")}<td data-label="Trend">${chip(row.trend || "—", row.trend === "stijgend" ? "positive" : row.trend === "dalend" ? "negative" : "")}</td><td data-label="Volatiliteit">${pct(row.volatilityPct)}</td><td data-label="Volume">${isNum(row.volumeQuote) ? new Intl.NumberFormat("nl-NL", { notation: "compact", maximumFractionDigits: 1 }).format(row.volumeQuote) : "—"}</td></tr>`).join("")}</tbody></table></div>` : empty(coin.summary || "Nog geen munt-tijdanalyse; de eerste meting vult het eerste tijdvak.");
  const briefList = briefs.length ? `<ul class="extra-list">${briefs.map(([bot, text]) => `<li><b>${esc(bot.toUpperCase())}</b>: ${esc(text)}</li>`).join("")}</ul>` : "";
  const gainers = (coin.topGainers || []).slice(0, 4).map((row) => `${row.symbol} ${pct(row.changePct?.[row._window || "h1"] ?? row.changePct?.h24, true)}`).join(" · ");
  const losers = (coin.topLosers || []).slice(0, 4).map((row) => `${row.symbol} ${pct(row.changePct?.[row._window || "h1"] ?? row.changePct?.h24, true)}`).join(" · ");
  return `${cardHead("Munt-tijdanalyse · wat gebeurde per tijd", coin.summary || "", right)}
    ${gainers ? `<p class="next-note"><b>Stijgers:</b> ${esc(gainers)}</p>` : ""}${losers ? `<p class="next-note"><b>Dalers:</b> ${esc(losers)}</p>` : ""}
    ${table}${briefList ? `<details class="desk-explainer" open><summary>Doorgegeven aan de juiste AI-bots (${briefs.length})</summary>${briefList}</details>` : ""}${note(coin.note)}`;
}

function adviceStabilityHtml(stability) {
  if (!stability) return empty("Adviesstabiliteit is niet beschikbaar.");
  const counts = stability.counts || {};
  const items = Array.isArray(stability.items) ? stability.items.slice(0, 12) : [];
  const changes = Array.isArray(stability.changes) ? stability.changes.slice(0, 8) : [];
  const right = `<span class="next-row">${chip(`${counts.symbols || 0} munten`)}${chip(`${counts.changed24h || 0} gewijzigd`, counts.changed24h ? "warning" : "")}${chip(`${counts.unstable || 0} onrustig`, counts.unstable ? "negative" : "")}</span>`;
  const rows = items.length ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-stability-table"><thead><tr><th>Munt</th><th>Advies</th><th>Wisselingen 24u</th><th>Stabiliteit</th><th>Laatste wijziging</th></tr></thead><tbody>
    ${items.map((row) => `<tr><td data-label="Munt"><b>${esc(row.symbol)}/EUR</b></td><td data-label="Advies">${chip(row.verdict || "—", row.verdict)}<small> ${esc(sideText(row.side))}</small></td><td data-label="Wisselingen 24u">${row.changes24h ?? 0}</td><td data-label="Stabiliteit">${chip(row.label || "—", row.tone || "")}${isNum(row.stabilityPct) ? ` <small>${pct(row.stabilityPct)}</small>` : ""}</td><td data-label="Laatste wijziging">${row.lastChangeAt ? when(row.lastChangeAt) : "—"}</td></tr>`).join("")}</tbody></table></div>` : empty(stability.summary || "Nog geen advieswaarnemingen.");
  const changeList = changes.length ? `<ul class="next-history">${changes.map((row) => `<li><time>${when(row.at)}</time><b>${esc(row.symbol)}/EUR</b> ${esc(row.label || `${row.from} → ${row.to}`)}</li>`).join("")}</ul>` : "";
  return `${cardHead("Adviesstabiliteit & wijzigingen", stability.summary || "", right)}${rows}${changeList}${note(stability.note)}`;
}

function weeklyReviewHtml(review) {
  if (!review) return empty("Wekelijkse beslisreview is niet beschikbaar.");
  const choices = Array.isArray(review.choices) ? review.choices.slice(0, 3) : [];
  const decisions = Array.isArray(review.decisions) ? review.decisions : [];
  const right = `<span class="next-row">${chip(review.weekKey || "—")}${chip(`${choices.length} keuze${choices.length === 1 ? "" : "s"}`, choices.length ? "warning" : "")}${chip(`${decisions.length} vastgelegd`)}</span>`;
  const chosen = new Map(decisions.filter((row) => row.weekKey === review.weekKey).map((row) => [row.choiceId, row]));
  const cards = choices.length ? choices.map((choice) => {
    const prior = chosen.get(choice.id);
    return `<article class="next-box"><div class="next-row"><b>${esc(choice.title)}</b>${chip(choice.tone || "", choice.tone || "")}${prior ? chip(`gekozen: ${prior.label || prior.option}`, "positive") : ""}</div>
      <p class="next-note">${esc(choice.detail || "")}</p><small class="next-note">${esc(choice.recommendation || "")}</small>
      ${(choice.evidence || []).length ? `<ul class="extra-list">${choice.evidence.map((row) => `<li>${esc(row)}</li>`).join("")}</ul>` : ""}
      <div class="next-row">${(choice.options || []).map((option) => `<button type="button" data-weekly-choice="${esc(choice.id)}" data-weekly-option="${esc(option.id)}"${prior && prior.option === option.id ? " disabled" : ""}>${esc(option.label || option.id)}</button>`).join("")}</div></article>`;
  }).join("") : empty("Geen besliskeuzes deze week.");
  const done = decisions.length ? `<ul class="next-history">${decisions.slice(-6).reverse().map((row) => `<li><time>${when(row.at)}</time><b>${esc(row.choiceId)}</b> → ${esc(row.label || row.option)}${row.note ? ` <small>· ${esc(row.note)}</small>` : ""}</li>`).join("")}</ul>` : "";
  return `${cardHead("Wekelijkse beslisreview · maximaal drie keuzes", review.summary || "", right)}${cards}${done}${note(review.note || "Keuzes worden alleen vastgelegd; er wordt niets automatisch uitgevoerd of aan regels veranderd.")}`;
}

const TRUST_TEXT = { ok: "Groen", goed: "Groen", warn: "Let op", waarschuwing: "Let op", block: "Blokkeert", blocked: "Blokkeert" };
const TRUST_TONE = { ok: "positive", goed: "positive", warn: "warning", waarschuwing: "warning", block: "negative", blocked: "negative" };
const PLANNER_TEXT = { healthy: "op schema", rebuilding: "herbouwt controles", late: "te laat", stopped: "gestopt", no_delivery: "geen oproepen" };

function durationText(ms) {
  if (!isNum(ms)) return "";
  if (ms <= 0) return "verlopen";
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `over ${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return `over ${hours} u${rest ? ` ${rest} min` : ""}`;
  return `over ${Math.round(hours)} u`;
}

function nowJumpButton(jump, label) {
  return `<button type="button" class="now-jump" data-now-jump="${esc(jump)}">${esc(label)}</button>`;
}

const OPP_VERDICT_ORDER = { klaar: 0, "wacht-op-papiercontrole": 1, "technisch-klaar": 2, wacht: 3, geblokkeerd: 4, "geen-data": 5 };
const OPP_EVIDENCE_LABEL = { insufficient: "nog geen bewijs", "low-coverage": "dekking te laag",
  promising: "kansrijk bewijs", negative: "negatief bewijs", "below-baseline": "onder basislijn", neutral: "neutraal",
  limited: "beperkte data", unconfirmed: "nog niet bevestigd", "regime-conflict": "niet in elk regime" };
const oppEvidenceTone = (status, decision = null) => decision?.action === "observe" ? ""
  : status === "promising" ? "positive"
    : ["negative", "below-baseline"].includes(status) ? "negative"
      : ["insufficient", "low-coverage", "limited", "unconfirmed", "regime-conflict"].includes(status) ? "warning" : "";
const oppVerdictTone = (verdict) => ["klaar", "technisch-klaar"].includes(verdict) ? "positive"
  : ["geblokkeerd", "geen-data"].includes(verdict) ? "negative"
    : ["wacht-op-papiercontrole", "wacht"].includes(verdict) ? "warning" : "";

// Bovenkaart in gewone taal: is er een aankoop of koopzone, welke kansen
// verdienen aandacht en hoeveel patroonbewijs is er? Alleen-lezen observatie.
function opportunityHtml(data, now = Date.now()) {
  if (!data) return "";
  const portfolio = data.portfolio || {};
  const position = portfolio.position || null, pending = portfolio.pending || null;
  const markets = Array.isArray(data.markets) ? data.markets : [];
  const markFor = (symbol) => {
    const market = markets.find((row) => row.symbol === symbol);
    return isNum(market?.mid) ? market.mid : isNum(market?.price) ? market.price : null;
  };
  const dossierItems = Array.isArray(data.coinDossiers?.items) ? data.coinDossiers.items : [];
  const held = new Set([position?.symbol, pending?.symbol].filter(Boolean));
  const chanceItems = dossierItems.filter((item) => item?.symbol && !held.has(item.symbol))
    .sort((a, b) => (OPP_VERDICT_ORDER[a.verdict] ?? 9) - (OPP_VERDICT_ORDER[b.verdict] ?? 9)
      || (a.evidence?.status === "promising" ? -1 : 0) - (b.evidence?.status === "promising" ? -1 : 0)
      || (Number(b.paperbot?.score) || 0) - (Number(a.paperbot?.score) || 0)
      || String(a.symbol).localeCompare(String(b.symbol))).slice(0, 3);

  const status = position ? { key: "position", title: `Open positie ${position.symbol}/EUR`,
    sub: `Papier · ${isNum(position.openPnlPct) ? pct(position.openPnlPct, true) : "—"} open resultaat`,
    pill: "Open positie", tone: "warning", jump: "position-detail", action: "Bekijk positie" }
    : pending ? { key: "pending", title: `Koopzone ${pending.symbol}/EUR`,
      sub: `Wacht op instap ${eur(pending.entryLow ?? pending.entry)} – ${eur(pending.entry)}`,
      pill: "Koopzone", tone: "warning", jump: "position-detail", action: "Bekijk koopzone" }
      : { key: "none", title: "Geen aankoop", sub: "Geen open positie en geen actieve koopzone.",
        pill: "Geen aankoop", tone: "positive", jump: "actions", action: "Bekijk acties" };

  let buyHtml = `<p class="opp-empty">De paperbot wacht op een bevestigde setup.</p>`;
  if (position) {
    const mark = isNum(position.mark) ? position.mark : markFor(position.symbol);
    buyHtml = `<dl class="opp-buy-grid">
      <div><dt>Instap</dt><dd>${eur(position.entry)}</dd></div>
      <div><dt>Nu</dt><dd>${mark === null ? "—" : eur(mark)}</dd></div>
      <div><dt>Stop</dt><dd>${price(position.stop)}</dd></div>
      <div><dt>Doel</dt><dd>${price(position.target)}</dd></div>
    </dl>`;
  } else if (pending) {
    const mark = markFor(pending.symbol);
    const expiry = isNum(pending.expiresAt) ? `Koopzone verloopt ${when(pending.expiresAt)} (${durationText(pending.expiresAt - now)})`
      : "Koopzone zonder bekende afloop";
    buyHtml = `<dl class="opp-buy-grid">
      <div><dt>Koopzone</dt><dd>${eur(pending.entryLow ?? pending.entry)} – ${eur(pending.entry)}</dd></div>
      <div><dt>Nu</dt><dd>${mark === null ? "—" : eur(mark)}</dd></div>
      <div><dt>Stop</dt><dd>${price(pending.stop)}</dd></div>
      <div><dt>Doel</dt><dd>${price(pending.target)}</dd></div>
    </dl><p class="opp-subline">${esc(expiry)} · de paperbot koopt alleen binnen de zone.</p>`;
  }

  const study = data.patternStudy && typeof data.patternStudy === "object" ? data.patternStudy : {};
  const decisions = Array.isArray(study.reviewDecisions) ? study.reviewDecisions : [];
  const latestDecision = (groupId) => [...decisions].reverse().find((row) => row.groupId === groupId) || null;
  const attentionItems = Array.isArray(study.review?.attention?.items) ? study.review.attention.items : [];
  const attentionFor = (groupId) => attentionItems.filter((row) => row.groupId === groupId);
  const packets = data.coinDossiers?.botEvidencePackets && typeof data.coinDossiers.botEvidencePackets === "object"
    ? data.coinDossiers.botEvidencePackets : {};
  const chanceHtml = chanceItems.length ? `<ul class="opp-chance-list">${chanceItems.map((item) => {
    const evidence = item.evidence;
    const decision = evidence?.decision || (evidence?.tagId ? latestDecision(evidence.tagId) : null);
    const evidenceText = evidence
      ? (["insufficient", "low-coverage"].includes(evidence.status)
        ? `${OPP_EVIDENCE_LABEL[evidence.status]} (${evidence.samples || 0}/${evidence.minimumSamples || 30})`
        : ["limited", "unconfirmed", "regime-conflict"].includes(evidence.status)
          ? `${OPP_EVIDENCE_LABEL[evidence.status]} (${evidence.samples || 0}×)`
          : `${OPP_EVIDENCE_LABEL[evidence.status] || "bewijs"} (${evidence.samples || 0}×)`)
      : "geen patroon";
    const why = item.needed?.[0] || (item.entryRule?.action === "allow" ? "Instapregel staat open; wacht op de paperbot."
      : "Wacht op bevestiging.");
    const plan = item.plan?.valid && !["wacht", "geblokkeerd", "geen-data"].includes(item.verdict)
      ? `<small class="opp-plan">Indicatief plan: instap ${eur(item.plan.entry)} · stop ${eur(item.plan.stop)} · doel ${eur(item.plan.target)}</small>` : "";
    const evidenceDetail = evidence?.text || evidence?.shortText || "Nog geen patroonmeting voor deze munt; bewijs start bij de volgende volledige scan.";
    const limitedText = (evidence?.limitedReasons || []).length ? ` · beperkte data: ${evidence.limitedReasons.join(", ")}` : "";
    const cost = evidence?.costSensitivity;
    const costText = cost && isNum(cost.breakEvenCostPct) && Array.isArray(cost.scenarios)
      ? ` · kosten ${cost.scenarios.map((row) => `${num(row.costPct, 1)}%→${pct(row.averageNetPct, true)}`).join(" / ")} · omslagpunt ${pct(cost.breakEvenCostPct)}` : "";
    const paceText = evidence && isNum(evidence.samplesPerDay)
      ? ` · tempo ${num(evidence.samplesPerDay, 1)} metingen/dag${isNum(evidence.daysToMinimum) && (evidence.samples || 0) < (evidence.minimumSamples || 30) ? `, nog ${evidence.daysToMinimum} dagen tot ${evidence.minimumSamples || 30}` : ""}` : "";
    const decisionText = decision?.action === "observe" ? " · besluit: alleen observeren"
      : decision?.action === "trial" ? ` · verwijzing: aparte proef${decision.note ? ` (${decision.note})` : ""}` : "";
    const groupId = evidence?.tagId || null;
    const attentionText = groupId && attentionFor(groupId).length
      ? ` · aandacht: ${attentionFor(groupId).map((row) => row.detail).join("; ")}` : "";
    const matchingPackets = Object.values(packets).filter((packet) =>
      String(packet?.group?.label || "").startsWith(`${item.symbol} ·`));
    const packetsHtml = matchingPackets.length
      ? `<ul class="extra-list opp-route-list">${matchingPackets.slice(0, 4).map((packet) => `<li>${esc(packet.text || packet.shortText || "")}</li>`).join("")}</ul>`
      : "";
    const alternativesText = (evidence?.alternatives || []).length
      ? `<small>Ook toepasselijk: ${esc(evidence.alternatives.map((row) => `${row.label} ${row.statusLabel || row.status} (${row.samples || 0}×)`).join("; "))}</small>` : "";
    const reviewSnapshot = { status: evidence?.status || null, samples: evidence?.samples || 0,
      coins: evidence?.coins ?? null, days: evidence?.days ?? null, coveragePct: evidence?.coveragePct ?? null,
      net4hPct: evidence?.net4hPct ?? null, edgePct: evidence?.edgePct ?? null, lowPct: evidence?.lowPct ?? null,
      highPct: evidence?.highPct ?? null, confirmed: evidence?.confirmed === true };
    const readyForReview = Boolean(groupId) && (evidence.samples || 0) >= (evidence.minimumSamples || 30)
      && (!isNum(evidence.coveragePct) || evidence.coveragePct >= 60)
      && (evidence.coins == null || evidence.coins >= 6) && (evidence.days == null || evidence.days >= 5)
      && evidence.confirmed !== false && !["limited", "unconfirmed", "regime-conflict"].includes(evidence.status);
    const reviewHtml = readyForReview
      ? `<div class="pattern-review-actions" data-review-group="${esc(groupId)}"><span>Reviewbesluit:</span>${[["continue", "Doorgaan"], ["observe", "Observeren"], ["trial", "Proef"]].map(([action, label]) =>
        `<button type="button" class="pattern-review-btn${decision?.action === action ? " current" : ""}" data-pattern-review="${esc(groupId)}" data-pattern-label="${esc(evidence.label || groupId)}" data-pattern-version="${esc(study.patternVersion || "")}" data-pattern-action="${action}" data-pattern-snapshot="${esc(JSON.stringify(reviewSnapshot))}">${label}</button>`).join("")}
        <small class="pattern-review-last" aria-live="polite">${decision ? `Laatste besluit: ${esc(decision.actionLabel || decision.action || "")}${decision.snapshot ? ` · bij besluit: ${esc(decision.snapshot.statusLabel || decision.snapshot.status || "onbekend")}` : ""}` : "Nog geen reviewbesluit."}</small></div>`
      : "";
    return `<li class="opp-chance">
      <button type="button" class="opp-chance-btn" data-opp-symbol="${esc(item.symbol)}" aria-label="Bekijk ${esc(item.symbol)}/EUR en het eigen bewijs">
        <span class="opp-chance-top"><strong>${esc(item.symbol)}/EUR</strong>
          <span class="opp-chip ${oppVerdictTone(item.verdict)}">${esc(item.verdictLabel || item.verdict || "wacht")}</span>
          <span class="opp-chip ${oppEvidenceTone(evidence?.status, decision)}">${esc(evidenceText)}</span></span>
        <small class="opp-need">${esc(String(why).slice(0, 120))}</small>${plan}
      </button>
      <details class="opp-chance-more"><summary>Bewijs bij deze kans</summary>
        <small>${esc(evidenceDetail + limitedText + costText + paceText + decisionText + attentionText)}</small>
        ${alternativesText}
        <button type="button" class="pattern-review-btn opp-dossier-btn" data-opp-symbol="${esc(item.symbol)}">Muntdossier bekijken</button>
        ${packetsHtml}${reviewHtml}
      </details>
    </li>`;
  }).join("")}</ul>` : `<p class="opp-empty">Nog geen muntdossiers gescand. De volgende volledige scan vult de kansenlijst.</p>`;

  const review = study.review || {}, ready = Array.isArray(review.readyGroups) ? review.readyGroups : [];
  const next = review.next || null, coverage = study.coverage || {}, shadow = study.shadow || {};
  const topReady = ready[0] || null;
  let reviewTitle = "Nog geen bewijs", reviewLine = "0/30 metingen", reviewTone = "warning", progress = 0;
  if (topReady) {
    reviewTitle = `${ready.length} patroongroep${ready.length === 1 ? "" : "en"} review-gereed`;
    reviewLine = `${topReady.label || topReady.id} · ${topReady.samples || 0}× · 4u ${pct(topReady.net4hPct, true)} netto`
      + (isNum(topReady.edgePct) ? ` · ${pct(topReady.edgePct, true)} t.o.v. basis` : "")
      + (isNum(topReady.lowPct) && isNum(topReady.highPct) ? ` · 95%-band ${pct(topReady.lowPct, true)} tot ${pct(topReady.highPct, true)}` : "");
    const topDecision = topReady.decision || latestDecision(topReady.id);
    const topDecisionText = topDecision?.action === "observe" ? " · alleen observeren"
      : topDecision?.action === "trial" ? " · verwijzing: aparte proef" : "";
    reviewLine += topDecisionText;
    reviewTone = topDecision?.action === "observe" ? "" : topReady.status === "promising" ? "positive" : "warning";
    progress = 100;
  } else if (next) {
    reviewLine = `${next.label || next.id} · ${next.samples || 0}/${next.needed ? (next.samples || 0) + next.needed : 30} metingen`
      + (isNum(next.coveragePct) ? ` · dekking ${num(next.coveragePct, 0)}%` : "");
    progress = Math.max(0, Math.min(100, Math.round((next.samples || 0) / 30 * 100)));
  } else if (study.count) {
    reviewLine = "Nog geen groep met afgeronde metingen; 30 metingen en 60% dekking nodig.";
  }
  const paired = shadow.paired || {};
  const variants = Array.isArray(shadow.variants) ? shadow.variants : [];
  const wait = shadow.wait || {};
  const waitText = shadow.count
    ? ` · nog ${wait.remainingPairs ?? Math.max(0, (wait.minimumPairs || 10) - (wait.pairs || 0))} paren tot ${wait.minimumPairs || 10}${isNum(wait.estimatedDays) ? ` · wachttijd ±${num(wait.estimatedDays, 1)} dagen` : " · wachttijd nog onbekend"}` : "";
  const variantsText = variants.length ? ` · varianten: ${variants.map((row) => `${row.label || row.key}: ${row.paired?.count || 0} paren, ${row.status || "onbekend"}`).join("; ")}` : "";
  const shadowLine = shadow.count
    ? `${shadow.statusLabel || shadow.status || "onbekend"} · ${paired.count || 0} gepaarde paren (min. ${paired.minimumPairs || 10}) · ${shadow.resolved4h || 0} 4u-metingen · ${shadow.differences || 0} verschillen`
      + (isNum(paired.deltaPct) ? ` · verschil ${pct(paired.deltaPct, true)}` : "") + variantsText + waitText
    : "nog geen waarnemingen.";
  const coverageLine = coverage.rows || coverage.historyRows
    ? `${coverage.observations || 0} recent · ${coverage.pending || 0} wacht op uitkomst · ${coverage.archive || 0} archief`
      + (coverage.rollupRows ? ` · ${coverage.rollupRows} dagrollups` : "")
      + ` · 72u-dekking ${isNum(coverage.coverage72Pct) ? `${num(coverage.coverage72Pct, 0)}%` : "—"}`
    : "Meting start bij de volgende volledige scan.";
  const studyPace = study.pace || {};
  const paceLine = isNum(studyPace.samplesPerDay)
    ? `${num(studyPace.samplesPerDay, 1)} metingen/dag over ${studyPace.days || 0} dagen${isNum(studyPace.daysToMinimum) && studyPace.daysToMinimum > 0 ? ` · nog ${studyPace.daysToMinimum} dagen tot ${study.minimumSamples || 30}` : " · grens van 30 bereikt"}`
    : "tempo nog onbekend; meting start bij de volgende volledige scan.";
  const minEdge = isNum(study.minimumEdgePct) ? study.minimumEdgePct : 0.25;
  const baselineLine = `vergeleken op regime en samenstelling · minimaal effect ${num(minEdge, 2)}% · gecorrigeerd voor ${study.familySize || 0} groepen`
    + (decisions.length ? ` · ${decisions.length} reviewbesluit${decisions.length === 1 ? "" : "en"}` : "");
  const reviewGroups = ready.length > 1 ? `<ul class="opp-ready-list">${ready.slice(1, 3).map((row) =>
    `<li>${esc(row.label || row.id)} · ${row.samples || 0}× · ${esc(row.statusLabel || OPP_EVIDENCE_LABEL[row.status] || "")}</li>`).join("")}</ul>` : "";

  return `<div class="opp-head">
      <div><p class="eyebrow">KANSEN &amp; AANKOPEN</p><h3 class="opp-title ${status.tone}">${esc(status.title)}</h3><small class="opp-status-sub">${esc(status.sub)}</small></div>
      <div class="opp-head-right"><span class="now-pill ${status.tone}">${esc(status.pill)}</span>${nowJumpButton(status.jump, status.action)}</div>
    </div>
    <div class="opp-buy">${buyHtml}</div>
    <div class="opp-columns">
      <article class="opp-col opp-chances">
        <div class="opp-col-head"><strong>Top-kansen om te volgen</strong><small>${chanceItems.length ? `beste ${chanceItems.length} van ${dossierItems.length} munten` : "wacht op scan"}</small></div>
        ${chanceHtml}
      </article>
      <details class="opp-col opp-evidence" open>
        <summary class="opp-col-head"><strong>Patroonbewijs</strong><small>${esc(study.patternVersion || "meting")} · min. 30 metingen</small></summary>
        <div class="opp-evidence-row"><span class="opp-evidence-label">Review</span><div><strong class="${reviewTone}">${esc(reviewTitle)}</strong><small>${esc(reviewLine)}</small></div></div>
        <div class="opp-progress" role="img" aria-label="Voortgang naar 30 metingen: ${progress}%"><i style="width:${progress}%"></i></div>
        ${reviewGroups}
        <p class="opp-evidence-line"><strong>Basislijn</strong> ${esc(baselineLine)}</p>
        <p class="opp-evidence-line"><strong>Schaduw</strong> ${esc(shadowLine)}</p>
        <p class="opp-evidence-line"><strong>Dekking</strong> ${esc(coverageLine)}</p>
        <p class="opp-evidence-line"><strong>Tempo</strong> ${esc(paceLine)}</p>
        <div class="opp-actions">${nowJumpButton("dossiers", "Bekijk dossiers")}${nowJumpButton("insights", "Bekijk patroonbewijs")}</div>
      </details>
    </div>
    <p class="opp-foot">Alleen observatie: de paperbot beslist volgens zijn vaste regels en plaatst geen echte order.</p>`;
}

// Compacte mobiele start: in een oogopslag is duidelijk of er actie nodig is.
function deskNowHtml(data, now = Date.now()) {
  if (!data) return "";
  const portfolio = data.portfolio || {}, center = data.actionCenter || {}, trust = data.dataTrust || {};
  const counts = center.counts || {}, items = Array.isArray(center.items) ? center.items : [];
  const critical = Number(counts.critical) || 0, warning = Number(counts.warning) || 0;
  const lead = items[0] || null;
  let title = "Geen actie nodig", titleTone = "positive", pill = "Rustig";
  if (critical) { title = `${critical} kritieke ${critical === 1 ? "melding" : "meldingen"}`; titleTone = "negative"; pill = "Actie"; }
  else if (warning) { title = `${warning} aandachtspunt${warning === 1 ? "" : "en"}`; titleTone = "warning"; pill = "Let op"; }
  else if (items.length) { title = `${items.length} informatiepunt${items.length === 1 ? "" : "en"}`; pill = "Info"; }

  const gov = data.risk?.governor || {}, rules = gov.rules || {}, checks = gov.checks || {}, planner = data.risk?.planner || {};
  const checksBad = Object.values(checks).some((value) => value === false);
  const plannerBad = Boolean(planner.verdict) && planner.verdict !== "healthy";
  const riskTone = checksBad || plannerBad ? "warning" : "positive";
  const riskValue = checksBad || plannerBad ? "Aandacht" : "Binnen grenzen";
  const riskDetail = `Dagverlies ${pct((gov.dailyLoss ?? 0) * 100)} · planner ${PLANNER_TEXT[planner.verdict] || "onbekend"} · harde stop −${num(Math.abs(portfolio.hardStopPct ?? data.risk?.hardStopPct ?? 0), 2)}%`;

  const trustKey = String(trust.status || "onbekend").toLowerCase();
  const trustValue = TRUST_TEXT[trustKey] || "Onbekend";
  const trustTone = TRUST_TONE[trustKey] || "";
  const trustDetail = trust.summary || trust.note || "Geen datapoortstatus ontvangen.";

  let nextValue = "Geen acties nodig", nextTone = "positive", nextDetail = data.consensus?.nextStep || center.summary || "De desk is rustig.", nextAction = "";
  if (lead) {
    nextValue = lead.title || "Actie bekijken";
    nextTone = lead.severity === "critical" ? "negative" : lead.severity === "warning" ? "warning" : "";
    nextDetail = lead.detail || "";
    nextAction = nowJumpButton("actions", "Bekijk acties");
  }

  const row = (label, value, detail, tone, action = "") => `<div class="now-row">
    <span class="now-label">${esc(label)}</span>
    <div class="now-main"><strong class="now-value ${tone}">${esc(value)}</strong>${detail ? `<small class="now-detail">${esc(detail)}</small>` : ""}</div>
    ${action}</div>`;

  return `<div class="now-head"><div><p class="eyebrow">NU DOEN</p><h3 class="now-title ${titleTone}">${esc(title)}</h3></div><span class="now-pill ${titleTone}">${esc(pill)}</span></div>
    <div class="now-rows">
      ${row("Risico", riskValue, riskDetail, riskTone, nowJumpButton("risk", "Bekijk risico"))}
      ${row("Datapoort", trustValue, trustDetail, trustTone, nowJumpButton("safety", "Bekijk datapoort"))}
      ${row("Eerstvolgende stap", nextValue, nextDetail, nextTone, nextAction)}
    </div>`;
}

// Houdt het patroonbewijs-blok op mobiel standaard dicht en op desktop open.
// Een handmatige klik blijft werken tot de volgende render of schermwissel.
function syncOppDetails() {
  const el = document.querySelector(".opp-evidence");
  if (!el) return;
  let mobile = false;
  try { mobile = Boolean(window.matchMedia && window.matchMedia("(max-width: 760px)").matches); } catch { mobile = false; }
  const mode = mobile ? "mobiel" : "desktop";
  if (el.dataset.oppSynced !== mode) {
    el.open = !mobile;
    el.dataset.oppSynced = mode;
  }
}

// Compacte positie- en risicostrook met afstand tot stop en doel, afloop en de
// volgende paperbotstap. Alleen-lezen; de paperbotregels blijven ongewijzigd.
function deskPositionsHtml(data, now = Date.now()) {
  if (!data) return "";
  const portfolio = data.portfolio || {};
  const markets = Array.isArray(data.markets) ? data.markets : [];
  const marketFor = (symbol) => markets.find((market) => market.symbol === symbol) || null;
  const cards = [];
  const position = portfolio.position || null, pending = portfolio.pending || null;
  const distance = (mark, level) => isNum(mark) && isNum(level) && mark > 0 ? ((level - mark) / mark) * 100 : null;
  const distText = (value, tone = "") => isNum(value) ? ` <small class="pos-dist ${tone}">${pct(value, true)}</small>` : "";

  if (position && position.symbol) {
    const market = marketFor(position.symbol);
    const mark = isNum(position.mark) ? position.mark : (market && isNum(market.mid) ? market.mid : (market && isNum(market.price) ? market.price : null));
    const stopDist = distance(mark, position.stop), targetDist = distance(mark, position.target);
    const stopHit = isNum(mark) && isNum(position.stop) && mark <= position.stop;
    const targetHit = isNum(mark) && isNum(position.target) && mark >= position.target;
    const deadline = isNum(position.openedAt) ? position.openedAt + 72 * 3600000 : null;
    let nextStep = "Paperbot bewaakt stop en doel.";
    if (stopHit) nextStep = "Koers op of onder stop: paperbot sluit volgens de vaste regel.";
    else if (targetHit) nextStep = "Koers op of boven doel: paperbot neemt de fictieve winst.";
    else if (isNum(deadline) && deadline <= now) nextStep = "Maximale looptijd van 72 uur bereikt; paperbot sluit.";
    else if (isNum(deadline) && deadline - now < 6 * 3600000) nextStep = `Looptijd bijna om (${durationText(deadline - now)}); daarna sluit de paperbot.`;
    const pnlValue = isNum(position.openPnlPct) ? position.openPnlPct : (isNum(position.openPnl) ? position.openPnl : null);
    const pnlTone = pnlValue === null ? "" : pnlValue > 0 ? "positive" : pnlValue < 0 ? "negative" : "";
    const pnlText = isNum(position.openPnlPct) ? pct(position.openPnlPct, true) : (isNum(position.openPnl) ? eur(position.openPnl) : "—");
    cards.push(`<article class="pos-card" data-pos-symbol="${esc(position.symbol)}">
      <div class="pos-head"><div class="pos-title"><strong>${esc(position.symbol)}/EUR</strong><span class="chip">Papier · open</span></div><span class="pos-pnl ${pnlTone}">${esc(pnlText)}</span></div>
      <dl class="pos-grid">
        <div><dt>Instap</dt><dd>${eur(position.entry)}</dd></div>
        <div><dt>Nu</dt><dd>${mark === null ? "—" : eur(mark)}</dd></div>
        <div><dt>Stop</dt><dd>${price(position.stop)}${distText(stopDist, stopHit ? "negative" : "")}</dd></div>
        <div><dt>Doel</dt><dd>${price(position.target)}${distText(targetDist, targetHit ? "positive" : "")}</dd></div>
      </dl>
      <div class="pos-foot"><span><b>Afloop</b> ${deadline ? `${when(deadline)} (${durationText(deadline - now)})` : "—"}</span><span><b>Volgende stap</b> ${esc(nextStep)}</span></div>
      <button type="button" class="pos-detail" data-now-jump="position-detail">Bekijk positie</button>
    </article>`);
  } else if (pending && pending.symbol) {
    const market = marketFor(pending.symbol);
    const mark = market && isNum(market.mid) ? market.mid : (market && isNum(market.price) ? market.price : null);
    const reference = isNum(mark) ? mark : pending.entry;
    const stopDist = distance(reference, pending.stop), targetDist = distance(reference, pending.target);
    const expired = isNum(pending.expiresAt) && pending.expiresAt <= now;
    const nextStep = expired ? "Koopzone verlopen; de minuutcontrole ruimt deze op." : "Paperbot koopt alleen binnen de koopzone.";
    cards.push(`<article class="pos-card pos-pending" data-pos-symbol="${esc(pending.symbol)}">
      <div class="pos-head"><div class="pos-title"><strong>${esc(pending.symbol)}/EUR</strong><span class="chip warning">Koopzone</span></div><span class="pos-pnl ${expired ? "negative" : "warning"}">${expired ? "Verlopen" : "Wacht op instap"}</span></div>
      <dl class="pos-grid">
        <div><dt>Koopzone</dt><dd>${eur(pending.entryLow ?? pending.entry)} – ${eur(pending.entry)}</dd></div>
        <div><dt>Nu</dt><dd>${mark === null ? "—" : eur(mark)}</dd></div>
        <div><dt>Stop</dt><dd>${price(pending.stop)}${distText(stopDist)}</dd></div>
        <div><dt>Doel</dt><dd>${price(pending.target)}${distText(targetDist)}</dd></div>
      </dl>
      <div class="pos-foot"><span><b>Koopzone verloopt</b> ${isNum(pending.expiresAt) ? `${when(pending.expiresAt)} (${durationText(pending.expiresAt - now)})` : "—"}</span><span><b>Volgende stap</b> ${esc(nextStep)}</span></div>
      <button type="button" class="pos-detail" data-now-jump="position-detail">Bekijk positie</button>
    </article>`);
  }

  return `<div class="pos-headline"><div><p class="eyebrow">OPEN POSITIES</p><h3>${cards.length ? "Papierpositie en risico" : "Geen open posities"}</h3></div><span class="pos-meta">fictief · max 72 uur</span></div>${cards.length ? cards.join("") : '<p class="pos-empty">Geen open papierpositie. De paperbot scant de markt en wacht op een bevestigde setup.</p>'}`;
}

function renderDeskNow(data, now = Date.now()) {
  set("#desk-opportunities", opportunityHtml(data, now));
  set("#desk-now", deskNowHtml(data, now));
  set("#desk-positions", deskPositionsHtml(data, now));
  syncOppDetails();
  const nowEl = document.querySelector("#desk-now");
  if (nowEl) nowEl.dataset.ready = "1";
}

function renderNextUiTop(data) {
  if (!data) return;
  lastData = data;
  set("#desk-opportunities", opportunityHtml(data));
  syncOppDetails();
  set("#next-action-center", actionCenterHtml(data.actionCenter));
}

function renderNextUiMain(data) {
  if (!data) return;
  lastData = data;
  set("#next-desk-next", [
    `<article class="next-card" id="next-recovery-wizard">${recoveryWizardHtml(data.recoveryWizard)}</article>`,
    `<article class="next-card" id="next-paper-validation">${paperValidationHtml(data.paperValidation)}</article>`,
    `<article class="next-card" id="next-promotion-plan">${promotionPlanHtml(data.promotionPlan)}</article>`,
    `<article class="next-card" id="next-live-rehearsal">${liveRehearsalHtml(data.liveRehearsal)}</article>`,
    `<article class="next-card" id="next-order-drills">${orderDrillsHtml(data.orderDrills)}</article>`,
    `<article class="next-card" id="next-bot-value">${botValueHtml(data.botValue)}</article>`,
    `<article class="next-card" id="next-entry-guard">${entryGuardHtml(data.entryGuard)}</article>`,
    `<article class="next-card" id="next-order-journal">${orderJournalHtml(data.orderJournal)}</article>`,
    `<article class="next-card" id="next-execution">${executionHtml(data.executionPolicy, data.paperFillModel)}</article>`,
    `<article class="next-card" id="next-portfolio-risk">${portfolioRiskHtml(data.portfolioRisk)}</article>`,
    `<article class="next-card" id="next-promotion">${promotionHtml(data.trialPromotion)}</article>`,
    `<article class="next-card" id="next-dry-run">${dryRunHtml(data.liveDryRun)}</article>`
  ].join(""));
}

function renderNextUiAdvice(data) {
  if (!data) return;
  lastData = data;
  set("#advice-next", [
    `<article class="next-card" id="next-coin-time">${coinTimeHtml(data.coinTime)}</article>`,
    `<article class="next-card" id="next-candidate-timeline">${candidateTimelineHtml(data.candidateTimeline)}</article>`,
    `<article class="next-card" id="next-advice-stability">${adviceStabilityHtml(data.adviceStability)}</article>`,
    `<article class="next-card" id="next-weekly-review">${weeklyReviewHtml(data.weeklyReview)}</article>`,
    `<article class="next-card" id="next-trade-planner">${plannerHtml(data.tradePlanner)}</article>`,
    `<article class="next-card" id="next-passports">${passportHtml(data.advicePassports)}</article>`,
    `<article class="next-card" id="next-regime">${regimeHtml(data.adviceRegime)}</article>`
  ].join(""));
}

function renderNextUi(data) {
  if (!data) return;
  renderNextUiTop(data);
  renderNextUiMain(data);
  renderNextUiAdvice(data);
}

document.addEventListener("click", async (event) => {
  const recovery = event.target.closest?.("[data-recovery-action]");
  if (recovery) {
    const kind = recovery.dataset.recoveryAction;
    if (kind === "recover_order" || kind === "emergency_exit") {
      const button = document.querySelector(kind === "recover_order" ? "#mode-recover-order" : "#mode-emergency-exit");
      if (button) button.click(); else window.alert("Deze actie is alleen beschikbaar als de live-posities geladen zijn.");
      return;
    }
    if (kind === "paper_protect") {
      const symbol = recovery.dataset.symbol || "";
      if (!window.confirm(`Papierstop lokaal herstellen voor ${symbol || "de positie"}? Er wordt geen echte order geplaatst.`)) return;
      const row = (lastData?.markets || []).find((market) => market.symbol === symbol);
      const price = Number(row?.bid ?? lastData?.portfolio?.position?.mark);
      if (!Number.isFinite(price) || price <= 0) { window.alert("Geen geldige biedkoers beschikbaar voor de papierstop."); return; }
      const { response, data } = await postMode({ action: "paper_protect", confirm: true, symbol, price });
      if (!response.ok) { window.alert(data.error || "Papierstop herstellen mislukt."); return; }
      window.location.reload(); return;
    }
    if (kind === "stop_live") {
      if (!window.confirm("Livehandel stoppen en terug naar papier? Dit is altijd veilig.")) return;
      const { response, data } = await postMode({ mode: "paper" });
      if (!response.ok) { window.alert(data.message || data.error || "Stoppen mislukt."); return; }
      window.location.reload(); return;
    }
    return;
  }
  const promote = event.target.closest?.("[data-promote-start]");
  if (promote) {
    const candidateId = promote.dataset.promoteStart;
    const phrase = window.prompt("Typ PROEFWINNAAR PROMOTEN om de papieren proefoverdracht te starten. De officiële regels en livehandel blijven ongewijzigd:");
    if (phrase === null) return;
    if (String(phrase).trim().toUpperCase() !== "PROEFWINNAAR PROMOTEN") { window.alert("Zin klopt niet; er is niets gestart."); return; }
    const { response, data } = await postMode({ action: "promote_trial", candidateId, confirm: true, phrase });
    if (!response.ok) { window.alert(data.message || data.error || "Proefoverdracht niet gestart."); return; }
    window.location.reload(); return;
  }
  const weekly = event.target.closest?.("[data-weekly-choice]");
  if (weekly) {
    const choiceId = weekly.dataset.weeklyChoice, option = weekly.dataset.weeklyOption;
    if (!choiceId || !option) return;
    if (option !== "geen_wijziging" && !window.confirm("Deze keuze alleen vastleggen? Er wordt niets automatisch uitgevoerd.")) return;
    const { response, data } = await postMode({ action: "weekly_decision", choiceId, option, note: "" });
    if (!response.ok) { window.alert(data.error || "Keuze vastleggen mislukt."); return; }
    window.location.reload(); return;
  }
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
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  try { window.matchMedia("(max-width: 760px)").addEventListener?.("change", syncOppDetails); } catch { /* geen mediaquery */ }
}
export { renderNextUi, renderNextUiTop, renderNextUiMain, renderNextUiAdvice, renderDeskNow, deskNowHtml, deskPositionsHtml, opportunityHtml };
