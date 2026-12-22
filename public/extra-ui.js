// Extra desk panels: rule versions, advice quality per context, fair weighted
// track record, advice ageing, depth cost model, shadow exchange test,
// live-vs-paper execution brake, watchdog, limit-entry trial and alert
// priorities with quiet mode. Read-only except the alert-preference buttons.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const num = (value, digits = 2) => typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const eur = (value) => typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(value) : "—";
const time = (at) => { const n = typeof at === "number" ? at : Date.parse(at); return Number.isFinite(n) ? new Date(n).toLocaleString("nl-NL") : "—"; };
const KIND_LABEL = { scout_chance: "SCOUT", risk_cleared: "RISK", risk_blocked: "RISK", exit_alert: "EXIT", chain_broken: "SIGNAL", paper_opened: "PAPERBOT", paper_closed: "PAPERBOT", strong_advice: "REGIE", advice_action: "REGIE", trigger_near: "TRIGGER", trigger_hit: "TRIGGER", planner_stale: "PLANNER", open_without_stop: "STOP", daily_loss_near: "RISK", live_stopped: "LIVE", recovery_pause: "LIVE", daily_digest: "DAG" };
let latest = null, shadowResult = null, saving = false;

function alertPrefsHtml(data) {
  const prefs = data.alertPreferences || {};
  const items = [...(data.notifications?.items || [])].sort((a, b) => (b.priority || 3) - (a.priority || 3) || (b.at || 0) - (a.at || 0));
  const rows = items.slice(0, 6).map((item) => `<li class="notify-item"><span class="notify-kind">${esc(KIND_LABEL[item.kind] || "DESK")}</span><strong>${esc(item.title)}</strong><small>${esc(item.text)}</small></li>`).join("");
  return `<div class="extra-row"><span>Stille modus ${prefs.quietEnabled ? "aan" : "uit"} · ${esc(prefs.windowLabel || "23:00–07:00")}${prefs.quietNow ? " · nu stil" : ""}</span>
      <button type="button" data-alert-toggle="quietEnabled">${prefs.quietEnabled ? "Zet stille modus uit" : "Zet stille modus aan"}</button>
      <button type="button" data-alert-toggle="quietUrgentOnly">${prefs.quietUrgentOnly ? "Alleen actie tijdens stilte: aan" : "Alleen actie tijdens stilte: uit"}</button></div>
    <p class="desk-track-note">${esc(prefs.note || "")}</p>
    ${rows ? `<ul class="extra-list">${rows}</ul>` : `<p class="desk-empty">Geen meldingen.</p>`}`;
}

function insightsHtml(data) {
  const rules = data.ruleVersions || {}, ctx = data.contextScoreboard || {}, wc = data.weightedConsensus || {}, fresh = data.adviceFreshness || {};
  const cost = data.depthCost || {}, exec = data.executionReport || {}, watch = data.watchdog || {}, limit = data.limitEntry || {};
  const cards = [];
  cards.push(`<div><strong>Regelversies</strong><p>${rules.id ? `${esc(rules.id)} · vastgezet ${time(rules.since)} · ${rules.variants?.length || 0} varianten` : "Nog niet vastgezet"}</p><small>${esc(rules.note || "")}</small></div>`);
  const ctxRows = (ctx.rows || []).filter((row) => row.key.startsWith("advice|")).slice(0, 5);
  cards.push(`<div><strong>Advieskwaliteit per context</strong>${ctxRows.length ? `<ul class="extra-list">${ctxRows.map((row) => `<li>${esc(row.key.replace("advice|", ""))}: ${row.n}× · raak ${row.hitRatePct ?? "—"}% · netto ${row.avgNetPct ?? "—"}%</li>`).join("")}</ul>` : "<p>Nog geen afgeronde adviezen per context.</p>"}<small>${esc(ctx.note || "")}</small></div>`);
  const wcRows = (wc.rows || []).filter((row) => row.proven).slice(0, 5);
  cards.push(`<div><strong>Gewogen consensus · eerlijke staat van dienst</strong><p>${esc(wc.summary || "")}</p>${wcRows.length ? `<ul class="extra-list">${wcRows.map((row) => `<li>${esc(row.name)}: ${num(row.weight, 2)}× · ${row.n} gevallen · stabiliteit ${esc(row.stability || "onbekend")}</li>`).join("")}</ul>` : ""}<small>${esc(wc.fairness?.note || "")}</small></div>`);
  const freshRows = (fresh.items || []).slice(0, 5);
  cards.push(`<div><strong>Adviesverval en restwaarde</strong>${freshRows.length ? `<ul class="extra-list">${freshRows.map((row) => `<li>${esc(row.scope)} ${esc(row.symbol || "")} ${esc(row.verdict || "")}: ${esc(row.state)} · restwaarde ${row.residualPct ?? "—"}% · ${row.ageMinutes ?? "—"} min</li>`).join("")}</ul>` : "<p>Geen advies om te beoordelen.</p>"}<small>${esc(fresh.note || "")}</small></div>`);
  cards.push(`<div><strong>Kostenmodel uit orderboekdiepte</strong>${cost.available ? `<p>Instap ${eur(cost.filledQuote)} · gem. prijs ${num(cost.averageEntry, 6)} · slippage in ${num(cost.entrySlippagePct, 3)}% / uit ${num(cost.exitSlippagePct, 3)}%</p><p>Kosten totaal ${eur(cost.totalCost)} (${num(cost.costPct, 2)}%) · break-even beweging ${num(cost.breakEvenMovePct, 3)}%</p>` : `<p>${esc(cost.note || "Orderboekdiepte niet beschikbaar.")}</p>`}<small>${esc(cost.note || "")}</small></div>`);
  cards.push(`<div><strong>Schaduwbeurs en foutinjectie</strong><p>Lokale nepbeurs voor de live orderlaag; verstuurt nooit iets naar Bitvavo.</p><button type="button" id="extra-shadow-run">Test foutscenario's</button>${shadowResult ? `<p>${shadowResult.passed ? "Alle" : `${shadowResult.results.filter((row) => row.ok).length} van`} ${shadowResult.total} scenario's veilig.</p><ul class="extra-list">${shadowResult.results.map((row) => `<li>${esc(row.fault)}: ${row.ok ? "veilig" : "aandacht"} — ${esc(row.detail)}</li>`).join("")}</ul>` : ""}</div>`);
  cards.push(`<div><strong>Live versus papier · uitvoeringsrapport</strong><p>${exec.count || 0} live trades · ${exec.matched || 0} gekoppeld · gem. verschil ${eur(exec.totals?.avgDifferenceEur)} · spread bij besluit ${num(exec.totals?.avgEntrySpreadPct, 2)}%</p><p class="${exec.brake?.active ? "negative" : "positive"}">${esc(exec.brake?.message || "Geen rem nodig.")}</p><small>${esc(exec.note || "")}</small></div>`);
  cards.push(`<div><strong>Onafhankelijke buitenwacht</strong><p class="${watch.status === "ok" ? "positive" : watch.status === "warn" ? "warning" : "negative"}">${String(watch.status || "onbekend").toUpperCase()} · ${esc(watch.summary || "")}</p><ul class="extra-list">${(watch.checks || []).slice(0, 6).map((check) => `<li>${esc(check.name)}: ${esc(check.status)} — ${esc(check.message)}</li>`).join("")}</ul><small>${esc(watch.note || "")}</small></div>`);
  cards.push(`<div><strong>Live limietorderproef</strong><p>${limit.uses || 0} van ${limit.maxUses || 1} proeven gebruikt${limit.pending ? ` · open order ${esc(limit.pending.symbol || "")} @ ${num(limit.pending.price, 6)}` : ""}</p><small>${esc(limit.note || "")}</small></div>`);
  return `<div class="desk-card-head"><span>Leren, kosten &amp; bewaking</span><small>alleen-lezen</small></div><div class="extra-grid">${cards.map((card) => `<article class="extra-card">${card}</article>`).join("")}</div>`;
}

function render() {
  if (!latest) return;
  const alertBox = document.querySelector("#extra-alert-prefs");
  if (alertBox) alertBox.innerHTML = alertPrefsHtml(latest);
  const box = document.querySelector("#extra-insights");
  if (box) box.innerHTML = insightsHtml(latest);
}

async function togglePreference(key) {
  if (saving || !latest?.alertPreferences) return;
  saving = true;
  const current = latest.alertPreferences;
  const response = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ action: "alert_preferences", preferences: { [key]: key === "quietEnabled" ? !current.quietEnabled : !current.quietUrgentOnly } }) });
  const data = await response.json().catch(() => ({}));
  if (response.ok && data.action) {
    latest.alertPreferences = { ...current, ...data.action };
    render();
  }
  saving = false;
}

export function renderExtraUi(data) {
  latest = data;
  render();
}

document.addEventListener("click", async (event) => {
  const toggle = event.target.closest?.("[data-alert-toggle]");
  if (toggle) return togglePreference(toggle.dataset.alertToggle);
  if (event.target.closest?.("#extra-shadow-run")) {
    const button = event.target.closest("#extra-shadow-run");
    button.disabled = true; button.textContent = "Bezig…";
    try {
      const response = await fetch("/api/status?action=shadow-exchange", { headers: { Accept: "application/json", "x-paper-check": "1" }, cache: "no-store" });
      shadowResult = await response.json();
    } catch { shadowResult = { passed: false, total: 0, results: [] }; }
    render();
  }
});
window.addEventListener("desk:render", () => render());
