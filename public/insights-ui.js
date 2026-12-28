// Aanvullende alleen-lezen inzichten voor het dashboard: paperbot-forensiek,
// netto adviesscores en ijking per scoregroep, REGIE-versus-paperbot-
// meningsverschillen, de limietorder- en meerposities-proef en de bewaking van
// opslagbudget en meldingsaflevering. Deze module plaatst nooit een order.
const eurFmt = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numFmt = (value, digits = 2) => Number.isFinite(value)
  ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const pctFmt = (value, sign = false) => Number.isFinite(value)
  ? `${new Intl.NumberFormat("nl-NL", { signDisplay: sign ? "always" : "auto", minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value)}%` : "—";
const money = (value) => Number.isFinite(Number(value)) ? eurFmt.format(Number(value)) : "—";
const clockFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const when = (at) => Number.isFinite(Number(at)) ? clockFmt.format(new Date(Number(at))) : "—";
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const set = (selector, html) => { const node = document.querySelector(selector); if (node) node.innerHTML = html; };
const tone = (value) => value > 0 ? "positive" : value < 0 ? "negative" : "";
const opsTest = { busy: false, text: "", tone: "" };

function forensicsHtml(forensics) {
  if (!forensics) return '<p class="shadow-note">Nog geen forensiek beschikbaar.</p>';
  if (!forensics.closedTrades) return `<p class="shadow-note">${esc(forensics.note || "")} Nog geen afgesloten papertrades.</p>`;
  const rows = (forensics.recent || []).slice(0, 8).map((trade) => `<tr>
    <td data-label="Munt"><b>${esc(trade.symbol)}/EUR</b></td><td data-label="Gesloten">${when(trade.at)}</td>
    <td data-label="Reden">${esc(trade.reason)}</td>
    <td data-label="Hoogste / laagste">${pctFmt(trade.mfePct, true)} / ${pctFmt(trade.maePct, true)}</td>
    <td data-label="Exitkwaliteit">${pctFmt(trade.exitQualityPct)}</td>
    <td data-label="Beoordeling">${esc(trade.exitQuality)}</td>
    <td data-label="Netto" class="${tone(trade.net)}">${money(trade.net)}</td></tr>`).join("");
  return `<div class="bv-tiles">
      <div class="bv-tile"><span>Afgesloten trades</span><strong>${forensics.closedTrades}</strong><small>hoogste en laagste koers bijgehouden</small></div>
      <div class="bv-tile"><span>Gem. gunstige uitslag</span><strong class="positive">${pctFmt(forensics.avgMfePct, true)}</strong><small>hoogste biedprijs tijdens positie</small></div>
      <div class="bv-tile"><span>Gem. ongunstige uitslag</span><strong class="negative">${pctFmt(forensics.avgMaePct, true)}</strong><small>laagste biedprijs tijdens positie</small></div>
      <div class="bv-tile"><span>Exitkwaliteit</span><strong>${pctFmt(forensics.avgExitQualityPct)}</strong><small>${forensics.goodExits || 0} goed · ${forensics.partialExits || 0} deels · ${forensics.weakExits || 0} zwak</small></div>
    </div>
    <div class="table-scroll"><table class="bv-table bv-mobile-cards bv-forensics-table"><thead><tr><th>Munt</th><th>Gesloten</th><th>Reden</th><th>Hoogste / laagste</th><th>Exitkwaliteit</th><th>Beoordeling</th><th>Netto</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="bv-note">${esc(forensics.note || "")}</p>`;
}

function calibrationHtml(scoreboard) {
  if (!scoreboard) return '<p class="shadow-note">Scorebord nog niet beschikbaar.</p>';
  const horizons = (scoreboard.horizons || []).filter((row) => ["1h", "4h", "24h"].includes(row.key));
  const groups = (scoreboard.calibration || []).map((group) => `<tr>
    <td data-label="Scoregroep"><b>${esc(group.label)}</b></td>
    ${horizons.map((horizon) => {
      const cell = group.horizons?.[horizon.key];
      return `<td data-label="${esc(horizon.label)}">${cell ? `${cell.n}× · netto ${pctFmt(cell.meanNetPct, true)} · ${cell.hitRate === null ? "—" : pctFmt(cell.hitRate)} raak` : "—"}</td>`;
    }).join("")}</tr>`).join("");
  const adviceRows = (scoreboard.net?.advice || []).map((row) => `<tr>
    <td data-label="Advies"><b>${esc(row.key)}</b></td>
    ${horizons.map((horizon) => {
      const cell = row.horizons?.[horizon.key];
      return `<td data-label="${esc(horizon.label)}">${cell ? `${cell.n}× · bruto ${pctFmt(cell.meanPct, true)} · netto ${pctFmt(cell.meanNetPct, true)}` : "—"}</td>`;
    }).join("")}</tr>`).join("");
  const levels = (scoreboard.levels?.advice || []).filter((row) => row.n > 0).map((row) => `<tr>
    <td data-label="Advies"><b>${esc(row.key)}</b></td><td data-label="Metingen">${row.n}×</td><td data-label="Doel eerst">${row.target}×</td><td data-label="Stop eerst">${row.invalidated}×</td><td data-label="Open">${row.unresolved}×</td>
    <td data-label="Uitkomst">${row.targetRatePct === null ? "—" : `${pctFmt(row.targetRatePct)} doel eerst`}</td>
    <td data-label="Netto bij doel">${pctFmt(row.avgTargetNetPct, true)}</td><td data-label="Netto bij stop">${pctFmt(row.avgInvalidatedNetPct, true)}</td></tr>`).join("");
  return `<p class="bv-note">${esc(scoreboard.calibrationNote || "")} Retourkosten: ${pctFmt(scoreboard.costPct)} per advies.</p>
    <h4>IJking per adviesscoregroep</h4>
    <div class="table-scroll"><table class="bv-table bv-mobile-cards bv-calibration-table"><thead><tr><th>Scoregroep</th>${horizons.map((h) => `<th>${esc(h.label)}</th>`).join("")}</tr></thead><tbody>${groups || `<tr><td data-label="Scoregroep" colspan="${horizons.length + 1}">Nog geen adviezen met score gemeten.</td></tr>`}</tbody></table></div>
    <h4>Advies netto na kosten</h4>
    <div class="table-scroll"><table class="bv-table bv-mobile-cards bv-net-advice-table"><thead><tr><th>Advies</th>${horizons.map((h) => `<th>${esc(h.label)}</th>`).join("")}</tr></thead><tbody>${adviceRows}</tbody></table></div>
    <h4>Doel of ongeldigheidsgrens eerst</h4>
    <p class="bv-note">${esc(scoreboard.levels?.note || "")}</p>
    ${levels ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-levels-table"><thead><tr><th>Advies</th><th>Metingen</th><th>Doel eerst</th><th>Stop eerst</th><th>Open</th><th>Uitkomst</th><th>Netto bij doel</th><th>Netto bij stop</th></tr></thead><tbody>${levels}</tbody></table></div>` : '<p class="shadow-note">Nog geen advies met geldige stop en doel gemeten.</p>'}`;
}

function blockerPathCell(cell) {
  const path = cell?.path;
  if (!path) return "—";
  if (!path.n) return path.missing ? `<small>${path.missing} zonder padmeting</small>` : "—";
  const hits = [path.targetFirst ? `doel eerst ${path.targetFirst}×` : null, path.stopFirst ? `stop eerst ${path.stopFirst}×` : null,
    path.bothFirst ? `beide in dezelfde kaars ${path.bothFirst}×` : null, path.noHit ? `geen van beide ${path.noHit}×` : null]
    .filter(Boolean).join(" · ");
  return `hoogste ${pctFmt(path.avgMaxRisePct, true)} · grootste daling ${pctFmt(path.avgMaxDropPct, true)}<br>
    <small>${pctFmt(path.targetFirstPct)} doel eerst · ${pctFmt(path.stopFirstPct)} stop eerst<br>${esc(hits)}${path.missing ? ` · ${path.missing} zonder pad` : ""}</small>`;
}

function blockerOutcomesHtml(outcomes) {
  if (!outcomes) return '<p class="shadow-note">Blokkade-waarde nog niet beschikbaar.</p>';
  const horizons = outcomes.horizons || [];
  const rows = (outcomes.items || []).map((item) => `<tr><td data-label="Blokkade"><b>${esc(item.label)}</b></td>
    ${horizons.map((horizon) => { const cell = item.horizons?.[horizon.key];
      return `<td data-label="${esc(horizon.label)}">${cell ? `${cell.n}× · netto ${pctFmt(cell.meanNetPct, true)}<br><small>${cell.avoided} voorkomen · ${cell.missed} gemist</small>` : "—"}</td>`; }).join("")}
    <td class="bv-mobile-wide" data-label="24u pad (5m-kaarsen)">${blockerPathCell(item.horizons?.["24h"])}</td>
    <td data-label="Oordeel" class="${item.meanNetPct < 0 ? "positive" : item.meanNetPct > 0 ? "negative" : ""}">${esc(item.verdict)}<br><small>${item.meanNetPct === null ? "—" : pctFmt(item.meanNetPct, true)}</small></td></tr>`).join("");
  return `<p class="bv-note">${esc(outcomes.note || "")}</p>
    ${rows ? `<div class="table-scroll"><table class="bv-table bv-mobile-cards bv-blockers-table"><thead><tr><th>Blokkade</th>${horizons.map((h) => `<th>${esc(h.label)}</th>`).join("")}<th>24u pad (5m-kaarsen)</th><th>Oordeel</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="shadow-note">Nog ${outcomes.pending || 0} geblokkeerde instappen in afwachting van de eerste koersmeting.</p>`}`;
}

function disagreementsHtml(disagreements) {
  if (!disagreements) return '<p class="shadow-note">Nog geen meningsverschillen gemeten.</p>';
  const recent = (disagreements.recent || []).map((item) => `<li><time>${when(item.resolvedAt)}</time><b>${esc(item.symbol)}/EUR</b>
    <span>REGIE ${esc(item.regieVerdict)} · paperbot ${esc(item.paperAction)} · koers ${pctFmt(item.returnPct, true)}</span>
    <small class="${item.winner === "regie" ? "positive" : item.winner === "paperbot" ? "negative" : ""}">${item.winner === "regie" ? "REGIE kreeg gelijk" : item.winner === "paperbot" ? "paperbot kreeg gelijk" : "gelijk"}</small></li>`).join("");
  const open = (disagreements.open || []).slice(0, 5).map((item) => `<li><b>${esc(item.symbol)}/EUR</b>
    <span>REGIE ${esc(item.regieVerdict)} versus paperbot: ${esc(item.paperAction)}</span>
    <small>wordt gescoord over ${Math.max(0, Math.round((item.dueInMs || 0) / 60000))} min</small></li>`).join("");
  return `<div class="bv-tiles">
      <div class="bv-tile"><span>Open verschillen</span><strong>${disagreements.pending || 0}</strong><small>score na ${disagreements.waitForHours || 4} uur</small></div>
      <div class="bv-tile"><span>Gescoord</span><strong>${disagreements.resolved || 0}</strong><small>${disagreements.regieRight || 0} REGIE · ${disagreements.paperbotRight || 0} paperbot · ${disagreements.draws || 0} gelijk</small></div>
      <div class="bv-tile"><span>REGIE-trefferratio</span><strong>${pctFmt(disagreements.regieHitRatePct)}</strong><small>alleen duidelijke winnaar</small></div>
      <div class="bv-tile"><span>Gem. koersbeweging</span><strong>${pctFmt(disagreements.avgMovePct, true)}</strong><small>drempel ${pctFmt(disagreements.edgePct)} na kosten</small></div>
    </div>
    <h4>Openstaande verschillen</h4>${open ? `<ul class="bv-history">${open}</ul>` : '<p class="shadow-note">Geen openstaande verschillen.</p>'}
    <h4>Laatste uitslagen</h4>${recent ? `<ul class="bv-history">${recent}</ul>` : '<p class="shadow-note">Nog geen verschil gescoord.</p>'}`;
}

function trialBlock(kind, trial) {
  if (!trial) return "";
  const positions = kind === "multi"
    ? (trial.positions || []).map((position) => `<p class="shadow-note"><b>${esc(position.symbol)}/EUR</b> · instap ${numFmt(position.entry, 4)} · stop ${numFmt(position.stop, 4)} · risico ${money(position.riskEur)} · resultaat ${pctFmt(position.openPnlPct, true)}</p>`).join("")
    : kind === "scale"
      ? trial.position ? `<p class="shadow-note"><b>${esc(trial.position.symbol)}/EUR</b> · instap ${numFmt(trial.position.entry, 4)} · stop ${numFmt(trial.position.stop, 4)} · eerste doel ${trial.position.firstTakenAt ? "geraakt" : "wacht"}${trial.position.firstTakenAt ? ` (${pctFmt(trial.position.firstNet, true)})` : ""} · resultaat ${pctFmt(trial.position.openPnlPct, true)}</p>` : ""
      : trial.position ? `<p class="shadow-note"><b>${esc(trial.position.symbol)}/EUR</b> · instap ${numFmt(trial.position.entry, 4)} · limietvoordeel ${pctFmt(trial.position.savedVsAskPct, true)} · resultaat ${pctFmt(trial.position.openPnlPct, true)}</p>`
        : trial.pending ? `<p class="shadow-note">Limietorder wacht: <b>${esc(trial.pending.symbol)}/EUR</b> op ${numFmt(trial.pending.limitPrice, 4)} (vraag ${numFmt(trial.pending.referenceAsk, 4)})</p>` : "";
  const trades = (trial.trades || []).slice(0, 4).map((trade) => `<p class="shadow-note">${esc(trade.symbol)} · ${esc(trade.reason)} · <span class="${tone(trade.net)}">${money(trade.net)}</span></p>`).join("");
  const evaluation = trial.evaluation || {};
  return `<div class="shadow-panel"><div class="shadow-panel-head"><strong>${esc(trial.name)}</strong><small>${esc(trial.id)}</small></div>
    <p class="shadow-note">${esc(trial.rule)}</p>
    <p class="shadow-note">Waarde ${money(trial.equity)} · netto <b class="${tone(trial.netPnl)}">${money(trial.netPnl)}</b> (${pctFmt(trial.roiPct, true)}) · ${trial.tradesCount || 0} trades · ${trial.wins || 0} winst / ${trial.losses || 0} verlies · beoordeling: ${esc(evaluation.verdict || "nog geen oordeel")}</p>
    ${kind === "multi" ? `<p class="shadow-note">Posities ${(trial.positions || []).length}/${trial.maxPositions} · risico gebruikt ${money(trial.riskUsedEur)} van ${money(trial.riskLimitEur)} (${pctFmt(trial.totalRiskPct)} totaal, ${pctFmt(trial.perPositionRiskPct)} per positie).</p>`
      : kind === "scale" ? `<p class="shadow-note">Eerste doel +${numFmt(trial.firstTargetPct, 1)}% verkoopt de helft · tweede doel +${numFmt(trial.secondTargetPct, 1)}% · eerste doelen geraakt ${trial.firstTargetsHit || 0}× · beoordeling: ${esc(evaluation.verdict || "nog geen oordeel")}</p>`
      : `<p class="shadow-note">Limietkosten ${pctFmt(trial.feeRatePct)} per kant (marktorder ${pctFmt(trial.takerFeeRatePct)}).</p>`}
    ${positions || trades || `<p class="shadow-note">${esc(trial.note || trial.decisionRule || "")}</p>`}
    ${kind === "limit" ? `<p class="bv-note">${esc(trial.note)}</p>` : `<p class="bv-note">${esc(trial.decisionRule)}</p>`}
  </div>`;
}

function trialsHtml(data) {
  const limit = data.limitOrderTrial || null, multi = data.multiPositionTrial || null, scale = data.scaleOutTrial || null;
  if (!limit && !multi && !scale) return '<p class="shadow-note">Proefvarianten laden bij de volgende paperronde.</p>';
  return `<div class="shadow-exec-grid">${trialBlock("limit", limit)}${trialBlock("multi", multi)}${trialBlock("scale", scale)}</div>
    <p class="bv-note">Alle varianten zijn volledig fictief en gescheiden van het officiële papierregister en van echte orders.</p>`;
}

function opsHtml(ops) {
  if (!ops) return '<p class="shadow-note">Bewaking nog niet beschikbaar.</p>';
  const storage = ops.storage || {}, alerts = ops.alerts || {}, background = ops.background || null;
  const forecast = storage.forecast || null;
  const budgetRows = (storage.rows || []).map((row) => `<p class="shadow-note"><b>${esc(row.label)}</b> · ${pctFmt(row.percentBytes)} bytes (${Math.round(row.usedBytes / 1024)} kB van ${Math.round(row.limitBytes / 1024)} kB)${Number.isFinite(row.percentCommands) ? ` · ${pctFmt(row.percentCommands)} opdrachten` : ""} · status ${esc(row.status)}</p>`).join("");
  const retention = (storage.retention || []).map((row) => `${row.key}: ${row.fields.map((field) => `${field.field} ≤ ${field.max}`).join(", ")}`).join(" · ");
  const history = (alerts.history || []).map((row) => `<p class="shadow-note">${when(row.at)} · ${row.sent} verzonden · ${row.failed} mislukt · ${row.items} meldingen${row.error ? ` · ${esc(row.error)}` : ""}</p>`).join("");
  const dead = (alerts.deadLetters || []).map((row) => `<p class="shadow-note negative">${when(row.at)} · ${esc(row.channel || "kanaal")} · ${row.attempts || 0} pogingen · ${row.count || 0} meldingen${row.items?.[0]?.title ? ` · ${esc(row.items[0].title)}` : ""}${row.error ? ` · ${esc(row.error)}` : ""}</p>`).join("");
  const dossier = ops.dossiers || null;
  const dossierHtml = dossier && dossier.status !== "unknown"
    ? `<p class="shadow-note ${dossier.status === "ok" ? "" : "negative"}">Muntdossiers: ${dossier.count} munten · ${dossier.ageMs === null ? "leeftijd onbekend" : `${Math.round(dossier.ageMs / 60000)} min oud`} · ${Math.round(dossier.bytes / 1024)} kB van ${Math.round(dossier.limitBytes / 1024)} kB (${esc(String(dossier.sizePercent))}%) · status ${esc(dossier.status)}</p>`
    : '<p class="shadow-note">Muntdossiers: nog geen meting.</p>';
  const backgroundHtml = background ? `<p class="shadow-note ${background.ok && !background.failed && !background.pending ? "" : "negative"}">Laatste ronde ${when(background.at)} · ${background.ok ? "gelukt" : "mislukt"}${background.ageMs !== null && background.ageMs !== undefined ? ` · ${Math.round(background.ageMs / 60000)} min geleden` : ""}${background.adviceSource ? ` · advies: ${esc(background.adviceSource)}` : ""}</p>
    <p class="shadow-note">${background.opened} gekocht · ${background.closed} verkocht · ${background.added} nieuw gemeld · ${background.pending || 0} wacht op verzending${background.pushed?.length ? ` · verzonden via ${esc(background.pushed.join(", "))}` : ""}${background.failed ? ` · ${background.failed} kanaal${background.failed === 1 ? "" : "en"} mislukt` : ""}</p>
    ${background.error ? `<p class="shadow-note negative">Fout: ${esc(background.error)}</p>` : ""}`
    : '<p class="shadow-note">Nog geen achtergrondronde vastgelegd.</p>';
  return `<div class="shadow-exec-grid">
    <div class="shadow-panel"><div class="shadow-panel-head"><strong>Opslagbudget</strong><small>${esc(storage.status || "onbekend")}</small></div>
      ${budgetRows || '<p class="shadow-note">Nog geen budgetmeting.</p>'}
      ${forecast ? `<p class="shadow-note">Verwacht einde dag ${forecast.projectedPercent === null ? "onbekend" : `${esc(forecast.projectedPercent)}%`} op basis van ${esc(forecast.basis || "huidig verbruik")}${forecast.projectedExhaustedAt ? ` · grens verwacht rond ${when(forecast.projectedExhaustedAt)}` : ""}.</p>` : ""}
      <p class="shadow-note">${esc(storage.note || "")}</p>
      ${dossierHtml}
      <p class="shadow-note">Automatische grenzen — ${esc(retention || "geen")}</p></div>
    <div class="shadow-panel"><div class="shadow-panel-head"><strong>Meldingsaflevering</strong><small>${esc(alerts.status || "onbekend")}</small></div>
      <p class="shadow-note">${esc(alerts.note || "")}</p>
      <p class="shadow-note">Kanalen: webhook ${alerts.channels?.webhook ? "aan" : "uit"} · e-mail ${alerts.channels?.email ? "aan" : "uit"} · telefoon-push ${alerts.channels?.ntfy ? "aan" : "uit"} · laatste succes ${when(alerts.lastSuccessAt)} · opeenvolgende fouten ${alerts.consecutiveFailures || 0}</p>
      ${alerts.lastFailure ? `<p class="shadow-note negative">Laatste fout ${when(alerts.lastFailure.at)} · ${esc(alerts.lastFailure.channel || "")}: ${esc(alerts.lastFailure.error || "")}</p>` : ""}
      <button type="button" id="ops-test-alert"${opsTest.busy ? " disabled" : ""}>${opsTest.busy ? "Test loopt…" : "Testmelding sturen"}</button>
      <p id="ops-test-status" class="shadow-note ${opsTest.tone}" role="status">${esc(opsTest.text)}</p>
      <h4>Definitief mislukte meldingen</h4>
      ${dead || '<p class="shadow-note">Geen definitief mislukte meldingen.</p>'}
      ${history || '<p class="shadow-note">Nog geen afleverpogingen vastgelegd.</p>'}</div>
    <div class="shadow-panel"><div class="shadow-panel-head"><strong>Achtergrond-REGIE</strong><small>${background ? background.ok && !background.failed && !background.pending ? "gezond" : "aandacht" : "onbekend"}</small></div>
      ${backgroundHtml}</div>
  </div>`;
}

function checklistHtml(checklist) {
  const c = checklist && typeof checklist === "object" ? checklist : null;
  if (!c || !Array.isArray(c.checks) || !c.checks.length) {
    return `<div class="insight-meta"><small>wacht op scan</small></div><p class="shadow-note">De volgende volledige scan vult de controlelijst met data, datagaten, leeftijd, spread en meldingslatentie.</p>`;
  }
  const toneClass = { ok: "positive", warn: "warning", fail: "negative", info: "" };
  const icon = { ok: "✓", warn: "!", fail: "×", info: "i" };
  const rows = c.checks.map((check) => `<li class="checklist-row"><span class="checklist-icon ${toneClass[check.status] || ""}">${icon[check.status] || "·"}</span><span><strong>${esc(check.label)}</strong> <em>${esc(check.value)}</em><br><small>${esc(check.detail || "")}</small></span>`).join("");
  return `<div class="insight-meta"><small class="${toneClass[c.status] || ""}">${esc(c.status === "ok" ? "alles in orde" : c.status === "fail" ? "actie nodig" : "aandacht")} · ${when(c.checkedAt)}</small></div>
    <ul class="extra-list checklist-list">${rows}</ul><small>${esc(c.note || "")}</small>`;
}

export function patternStudyHtml(study) {
  const s = study && typeof study === "object" ? study : null;
  if (!s || !s.count) {
    return `<div class="insight-meta"><small>nog geen metingen</small></div><p class="shadow-note">De eerste patroonmetingen verschijnen zodra volledige scans patronen op gevolgde munten vastleggen. Netto is na het kostenmodel; alleen observatie.</p>`;
  }
  const horizons = Array.isArray(s.horizons) ? s.horizons : [1, 4, 24, 72];
  const metric = (source, h) => source?.[h] ?? source?.[String(h)];
  const head = `<tr><th>Groep</th>${horizons.map((h) => `<th>${h}u</th>`).join("")}</tr>`;
  const row = (label, source) => {
    const hasAny = horizons.some((h) => metric(source, h)?.count > 0);
    if (!hasAny) return "";
    return `<tr><td>${esc(label)}</td>${horizons.map((h) => {
      const m = metric(source, h);
      if (!m || !m.count) return `<td>${m?.missed ? `<small>${m.missed} gemist</small>` : "—"}</td>`;
      const tone = m.averageNetPercent > 0 ? "positive" : m.averageNetPercent < 0 ? "negative" : "";
      return `<td class="${tone}">${pctFmt(m.averageNetPercent, true)} <small>${m.count}×</small>${m.missed ? ` <small>${m.missed} gemist</small>` : ""}</td>`;
    }).join("")}</tr>`;
  };
  const setupLabels = { trendFollowing: "trendvolgend", breakout: "uitbraak", pullback: "terugtest", meanReversion: "mean-reversion", momentum: "momentum", hammer: "hamer", bullishEngulfing: "bullish engulfing", bearishEngulfing: "bearish engulfing", threeInsideUp: "three inside up" };
  const setupRows = [...Object.entries(s.setups || {}), ...Object.entries(s.patterns || {})].map(([key, value]) => row(setupLabels[key] || key, value)).join("");
  const regimeRows = Object.entries(s.regimes || {}).map(([key, value]) => row(`regime ${key}`, value)).join("");
  const frameRows = Object.entries(s.frames || {}).map(([key, value]) => row(`timeframe ${key}`, value)).join("");
  const extraRows = [...row("bearish patroon", s.bearish), ...row("EMA-breuk", s.emaBreaks)].join("");
  const confluence = (s.confluence || []).map((item) => {
    const m4 = metric(item, 4), m24 = metric(item, 24);
    return `<li>${esc(setupLabels[item.key] || item.key)} op ${esc(item.frames.join("+"))}: ${m4?.count ? `${pctFmt(m4.averageNetPercent, true)} (${m4.count}× 4u)` : "nog geen 4u-uitkomst"}${m24?.count ? ` · ${pctFmt(m24.averageNetPercent, true)} (${m24.count}× 24u)` : ""}</li>`;
  }).join("");
  const perFrame = Object.entries(s.patternFrames || {}).flatMap(([pattern, frames]) => Object.entries(frames || {})
    .map(([frame, value]) => { const m = metric(value, 4); return m?.count ? `${setupLabels[pattern] || pattern} ${frame}: ${pctFmt(m.averageNetPercent, true)} (${m.count}×)` : null; })
    .filter(Boolean)).slice(0, 12);
  const evidenceStatusLabels = { insufficient: "nog geen bewijs", "low-coverage": "dekking te laag", promising: "kansrijk bewijs", negative: "negatief bewijs", "below-baseline": "onder basislijn", neutral: "neutraal" };
  const evidenceStatusTone = (status) => status === "promising" ? "positive"
    : ["negative", "below-baseline"].includes(status) ? "negative"
      : ["insufficient", "low-coverage"].includes(status) ? "warning" : "";
  const evidenceEntries = Object.values(s.evidence && typeof s.evidence === "object" ? s.evidence : {})
    .filter((entry) => entry && entry.horizons)
    .sort((a, b) => (b.due || 0) - (a.due || 0) || (b.samples || 0) - (a.samples || 0)).slice(0, 8);
  const evidenceHtml = evidenceEntries.length ? `<details class="dossier-more" open><summary>Bewijs per groep · 4u na kosten, 95%-band en pad</summary>
    <div class="evidence-list">${evidenceEntries.map((entry) => {
      const m = metric(entry.horizons, 4), st = m?.status || entry.status;
      const path = m && m.pathCount ? ` · pad ${m.pathCount}×: hoog ${pctFmt(m.averageMfePct, true)} / laag ${pctFmt(m.averageMaePct, true)}${Number.isFinite(m.targetFirstPct) ? ` · doel eerst ${pctFmt(m.targetFirstPct)}` : ""}` : "";
      const stab = entry.stability || {};
      const stabText = Number.isFinite(stab.deltaPct) ? ` · 7d ${pctFmt(stab.recent4hPct, true)} vs vorige 7d ${pctFmt(stab.previous4hPct, true)}` : "";
      return `<div class="evidence-row"><div><strong>${esc(entry.label || entry.id)}</strong> <span class="opp-chip ${evidenceStatusTone(st)}">${esc(evidenceStatusLabels[st] || st || "onbekend")}</span>
        <small>${entry.samples || 0}/${entry.minimumSamples || 30} metingen · dekking ${Number.isFinite(entry.coveragePct) ? pctFmt(entry.coveragePct) : "—"}${Number.isFinite(m?.averageNetPercent) ? ` · 4u ${pctFmt(m.averageNetPercent, true)} netto` : ""}${Number.isFinite(entry.edgePct) ? ` · ${pctFmt(entry.edgePct, true)} t.o.v. basis` : ""}${Number.isFinite(m?.lowPct) && Number.isFinite(m?.highPct) ? ` · 95%-band ${pctFmt(m.lowPct, true)} tot ${pctFmt(m.highPct, true)}` : ""}${path}${stabText}</small></div>
        <small>${m?.missed ? `${m.missed} gemist · ` : ""}${m?.due || 0} due</small></div>`;
    }).join("")}</div></details>` : "";
  const coverage = s.coverage || {}, review = s.review || {}, shadow = s.shadow || {};
  const readyGroups = Array.isArray(review.readyGroups) ? review.readyGroups : [];
  const reviewText = review.readyCount
    ? `${review.readyCount} groep(en) review-gereed: ${readyGroups.slice(0, 3).map((row) => `${row.label || row.id} (${row.samples || 0}×, 4u ${pctFmt(row.net4hPct, true)})`).join("; ")}`
    : review.next ? `nog geen bewijs; volgende groep ${review.next.label || review.next.id} (${review.next.samples || 0}/30).`
      : "nog geen groep review-gereed.";
  const shadowText = shadow.count
    ? `${shadow.status || "onbekend"} · ${shadow.resolved4h || 0} van ${shadow.count} waarnemingen afgerond op 4u · ${shadow.differences || 0} verschillen · papierbot-koop ${pctFmt(shadow.officialBuys?.averageNet4hPct, true)} vs schaduw-koop ${pctFmt(shadow.shadowBuys?.averageNet4hPct, true)} (${shadow.officialBuys?.resolved || 0}/${shadow.shadowBuys?.resolved || 0} metingen)`
    : "nog geen schaduwadvies vastgelegd.";
  const shadowRecent = (Array.isArray(shadow.recent) ? shadow.recent : []).slice(0, 4).map((row) =>
    `<li>${esc(row.symbol)} · papierbot ${esc(row.official)} → schaduw ${esc(row.shadow)}${Number.isFinite(row.net4hPct) ? ` · 4u ${pctFmt(row.net4hPct, true)}` : ""}${row.basis ? ` · ${esc(row.basis)}` : ""}</li>`).join("");
  return `<div class="insight-meta"><small>${s.count} metingen · netto na ${numFmt(s.feeRoundTripPct || 1, 1)}% kosten</small></div>
    <div class="table-scroll"><table class="bv-table pattern-study-table"><thead>${head}</thead><tbody>${row("alle metingen", s.baseline)}${setupRows}${extraRows}${regimeRows}${frameRows}</tbody></table></div>
    ${confluence ? `<p><strong>Samenloop over timeframes</strong></p><ul class="extra-list">${confluence}</ul>` : ""}
    ${perFrame.length ? `<details class="dossier-more"><summary>Patronen per timeframe (4u netto)</summary><small>${esc(perFrame.join(" · "))}</small></details>` : ""}
    <div class="pattern-extra">
      <p class="pattern-line"><strong>Dekking:</strong> ${coverage.observations || 0} recent · ${coverage.pending || 0} wacht op uitkomst · ${coverage.archive || 0} archief${coverage.droppedPending ? ` · ${coverage.droppedPending} oudste pending opgeschoond` : ""} · 72u ${coverage.measured72 || 0}/${coverage.due72 || 0} gemeten (${pctFmt(coverage.coverage72Pct)}) · ${coverage.missed72 || 0} gemist.</p>
      <p class="pattern-line"><strong>Review (${esc(s.patternVersion || "versie")}):</strong> ${esc(reviewText)}</p>
      ${evidenceHtml}
      <p class="pattern-line"><strong>Schaduwadvies (observatie):</strong> ${esc(shadowText)}</p>
      ${shadowRecent ? `<ul class="extra-list">${shadowRecent}</ul>` : ""}
    </div>
    <small>Prospectieve meting op gevolgde munten. Elke horizon telt alleen waargenomen verse biedprijzen; gemiste peilingen tellen apart. Geen bewijs van toekomstig rendement.</small>`;
}

export function decisionGateHtml(gate) {
  const g = gate && typeof gate === "object" ? gate : null;
  if (!g) return `<div class="insight-meta"><small>wacht op data</small></div><p class="shadow-note">De beslisregel verschijnt zodra de proefvarianten en patroonmetingen geladen zijn.</p>`;
  const p = g.promotion || {}, pat = g.patterns || {};
  const rule = String(g.rule || "").replace(/^Vaste regel:\s*/i, "");
  return `<div class="insight-meta"><small class="positive">officiële regels staan vast</small></div>
    <p class="insight-rule"><strong>Vaste regel:</strong> ${esc(rule)}</p>
    <ul class="extra-list"><li>Proefvarianten: ${p.promote || 0} klaar voor promotie · ${p.measure || 0} meer meten · ${p.stop || 0} stop · ${p.unknown || 0} onbeslist (${p.total || 0} varianten).</li>
      <li>Patronen: ${pat.observations || 0} observaties · ${pat.measuredAt4u || 0} afgeronde 4u-metingen (minimaal ${pat.minimumSamples || 30} nodig voor beoordeling) · ${esc(pat.costNote || "netto na kosten")}.</li>
      ${pat.review ? `<li>Review: ${pat.review.readyCount || 0} groep(en) review-gereed${pat.review.next ? ` · volgende ${esc(pat.review.next.label || pat.review.next.id)} (${pat.review.next.samples || 0}/30)` : ""}.</li>` : ""}
      ${pat.coverage ? `<li>Dekking: ${pat.coverage.observations || 0} recent · ${pat.coverage.pending || 0} wacht · ${pat.coverage.archive || 0} archief · 72u ${pat.coverage.measured72 || 0}/${pat.coverage.due72 || 0} gemeten (${pctFmt(pat.coverage.coverage72Pct)}) · ${pat.coverage.missed72 || 0} gemist.</li>` : ""}
      ${pat.shadow ? `<li>Schaduwadvies: ${esc(pat.shadow.status || "onbekend")} · ${pat.shadow.resolved4h || 0} 4u-metingen · ${pat.shadow.differences || 0} verschillen · verschil ${pctFmt(pat.shadow.deltaPct, true)} (papierbot ${pctFmt(pat.shadow.officialNet4hPct, true)} vs schaduw ${pctFmt(pat.shadow.shadowNet4hPct, true)}).</li>` : ""}
      <li>Status: ${g.readyToReview ? "genoeg data voor handmatige beoordeling; er wijzigt nog niets automatisch." : "meer meten nodig; geen officiële regel wijzigt."}</li></ul>
    <small>${esc(g.note || "")}</small>`;
}

export function renderInsights(data) {
  if (!data) return;
  set("#scan-checklist", checklistHtml(data.scanChecklist));
  set("#pattern-study", patternStudyHtml(data.patternStudy));
  set("#decision-gate", decisionGateHtml(data.decisionGate));
  set("#paper-forensics", forensicsHtml(data.forensics));
  set("#advice-calibration", calibrationHtml(data.scoreboard));
  set("#blocker-outcomes", blockerOutcomesHtml(data.blockerOutcomes));
  set("#advice-disagreements", disagreementsHtml(data.disagreements));
  set("#experimental-trials", trialsHtml(data));
  set("#ops-health", opsHtml(data.opsHealth));
}

document.addEventListener("click", async (event) => {
  if (!event.target.closest?.("#ops-test-alert")) return;
  if (opsTest.busy) return;
  opsTest.busy = true; opsTest.text = "Testmelding wordt verstuurd…"; opsTest.tone = "";
  const button = document.querySelector("#ops-test-alert");
  const line = document.querySelector("#ops-test-status");
  if (button) { button.disabled = true; button.textContent = "Test loopt…"; }
  if (line) { line.textContent = opsTest.text; line.className = "shadow-note"; }
  try {
    const response = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action: "test_alert" }) });
    const data = await response.json().catch(() => ({}));
    const status = data?.action?.status;
    if (status === "sent") { opsTest.text = data?.action?.sent?.length ? "Testmelding verzonden via " + data.action.sent.map((row) => row.channel).join(", ") + "." : "Testmelding verzonden."; opsTest.tone = "positive"; }
    else if (status === "no_channels") { opsTest.text = "Geen webhook, e-mail of telefoon-push ingesteld; er is niets verstuurd."; opsTest.tone = "warning"; }
    else { opsTest.text = "Testmelding mislukt" + (data?.action?.failed?.[0]?.error ? `: ${data.action.failed[0].error}` : "."); opsTest.tone = "negative"; }
  } catch (error) { opsTest.text = "Testmelding mislukt: " + (error?.message || "onbekende fout"); opsTest.tone = "negative"; }
  opsTest.busy = false;
  if (button) { button.disabled = false; button.textContent = "Testmelding sturen"; }
  if (line) { line.textContent = opsTest.text; line.className = "shadow-note " + opsTest.tone; }
});
