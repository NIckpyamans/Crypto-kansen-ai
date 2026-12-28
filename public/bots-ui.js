// Nieuwe alleen-lezen tabbladen voor de live AI-desk: AI-bots, Samenwerking en
// Handelsadvies. De data komt uit /api/desk; deze module plaatst nooit een order
// en wijzigt het papierregister niet.

const eur2 = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct2 = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const clockFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const shortDateFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const $ = (selector) => document.querySelector(selector);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const toneClass = (tone) => tone === "positive" || tone === "negative" || tone === "warning" ? tone : "";
const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const fmtEur = (value) => isNum(value) ? eur2.format(value) : "—";
const fmtPct = (value, sign = false) => isNum(value) ? `${sign && value > 0 ? "+" : ""}${pct2.format(value)}%` : "—";
const fmtClock = (value) => { const ms = typeof value === "number" ? value : Date.parse(value); return isNum(ms) ? clockFmt.format(new Date(ms)) : "—"; };
const fmtShort = (value) => { const ms = typeof value === "number" ? value : Date.parse(value); return isNum(ms) ? shortDateFmt.format(new Date(ms)) : "—"; };
function fmtPrice(value) {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8;
  return new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(value);
}
function orb(color) {
  return `<span class="agent-orb" style="--bot:${esc(color)}"><span class="agent-eyes"></span></span>`;
}
const STANCE_TEXT = { support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht" };
const DIRECTION_TEXT = { up: "omhoog", down: "omlaag", neutral: "neutraal" };
const ADVICE_DIRECTION = { KOOP: "richting omhoog", KOOPKANDIDAAT: "richting omhoog", VOLGEN: "richting omhoog", VERKOOP: "richting omlaag", AANHOUDEN: "alleen koers", WACHT: "alleen koers", GEBLOKKEERD: "alleen koers" };
const TRIGGER_STATUS = { wacht: "wacht", "in-zone": "in de koopzone", "verkoop-bij-stop": "stop geraakt", "verkoop-bij-doel": "doel geraakt", "geen-koers": "geen verse koers", "geen-niveaus": "geen niveaus" };
function healthBadge(health) {
  if (!health) return "";
  const tone = health.status === "ok" ? "positive" : health.status === "silent" || health.status === "stale" ? "negative" : "warning";
  const issues = (health.issues || []).map((issue) => issue.text).filter(Boolean).join(" ");
  return `<span class="bv-health ${tone}" title="${esc(issues || health.label || "")}">${esc(health.label || health.status)}</span>`;
}
function triggerLine(trigger) {
  if (!trigger) return "";
  const distance = isNum(trigger.distancePct) ? ` · afstand ${fmtPct(Math.abs(trigger.distancePct))}` : "";
  return `<p class="bv-trigger ${trigger.near ? "near" : ""}"><b>Papieren voorwaardelijke order:</b> ${esc(trigger.triggerText)} <small>${esc(TRIGGER_STATUS[trigger.status] || trigger.status || "")}${distance}${trigger.near ? " · NADERT" : ""}</small></p>`;
}
const STANCE_COLOR = { support: "#4ade80", block: "#fb7185", caution: "#fbbf24", wait: "#64748b" };

function stanceBar(counts, total) {
  const order = ["support", "block", "caution", "wait"];
  const safeTotal = Math.max(1, total || order.reduce((sum, key) => sum + (counts?.[key] || 0), 0));
  let x = 0;
  const rects = order.map((key) => {
    const value = counts?.[key] || 0;
    const width = (value / safeTotal) * 600;
    const rect = value > 0 ? `<rect x="${x.toFixed(1)}" y="4" width="${Math.max(1, width).toFixed(1)}" height="20" rx="3" fill="${STANCE_COLOR[key]}"><title>${STANCE_TEXT[key]}: ${value}</title></rect>` : "";
    x += width;
    return rect;
  }).join("");
  const legend = order.map((key) => `<span><i style="background:${STANCE_COLOR[key]}"></i>${STANCE_TEXT[key]} ${counts?.[key] || 0}</span>`).join("");
  return `<div class="bv-stance-chart"><svg viewBox="0 0 600 28" role="img" aria-label="Verdeling van de stempels van de bots">${rects}</svg><div class="bv-legend">${legend}</div></div>`;
}

function horizontalBars(rows, { valueKey = "total", max, unit = "", sub = null } = {}) {
  const top = Math.max(1, max || 0, ...rows.map((row) => row[valueKey] || 0));
  return rows.map((row) => {
    const value = row[valueKey] || 0;
    const width = clamp((value / top) * 100, 0, 100);
    return `<div class="bv-bar-row"><span class="bv-bar-name"><i style="background:${esc(row.color || "#64748b")}"></i>${esc(row.name)}</span>
      <span class="bv-bar-track"><i class="bv-bar-fill" style="width:${width.toFixed(1)}%;background:${esc(row.color || "#64748b")}"></i></span>
      <strong class="bv-bar-value">${esc(String(value))}${esc(unit)}${sub ? `<small>${esc(sub(row) || "")}</small>` : ""}</strong></div>`;
  }).join("");
}

function historyChart(points) {
  const list = (Array.isArray(points) ? points : []).filter((point) => isNum(point.at) && isNum(point.score));
  if (!list.length) return '<p class="bv-empty">Nog geen adviesgeschiedenis. De eerste punten verschijnen zodra REGIE een advies geeft.</p>';
  const width = 760, height = 190, left = 38, right = 14, top = 16, bottom = 30;
  const plotW = width - left - right, plotH = height - top - bottom;
  const xAt = (index) => list.length === 1 ? left + plotW / 2 : left + (index / (list.length - 1)) * plotW;
  const yAt = (score) => top + plotH * (1 - clamp(score, 0, 100) / 100);
  const grid = [0, 25, 50, 75, 100].map((score) => `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${yAt(score).toFixed(1)}" y2="${yAt(score).toFixed(1)}"/><text class="chart-axis" x="4" y="${(yAt(score) + 3).toFixed(1)}">${score}</text>`).join("");
  const path = list.map((point, index) => `${index ? "L" : "M"}${xAt(index).toFixed(1)} ${yAt(point.score).toFixed(1)}`).join(" ");
  const dots = list.map((point, index) => {
    const color = point.verdict === "KOOP" ? "#4ade80" : point.verdict === "VERKOOP" ? "#fb7185" : point.verdict === "GEBLOKKEERD" ? "#fbbf24" : "#38bdf8";
    return `<circle cx="${xAt(index).toFixed(1)}" cy="${yAt(point.score).toFixed(1)}" r="4" fill="${color}" stroke="#08101c" stroke-width="1.5"><title>${esc(fmtShort(point.at))} · ${esc(point.verdict)}${point.symbol ? ` ${esc(point.symbol)}/EUR` : ""} · score ${point.score} · ${point.confidence ?? "—"}% overeenstemming</title></circle>`;
  }).join("");
  const first = list[0], last = list[list.length - 1];
  return `<div class="bv-chart-wrap"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Advieskracht van REGIE in de tijd">${grid}${list.length > 1 ? `<path d="${path}" fill="none" stroke="#f472b6" stroke-width="2" stroke-linejoin="round"/>` : ""}${dots}
    <text class="chart-axis" x="${left}" y="${height - 8}">${esc(fmtShort(first.at))}</text>
    <text class="chart-axis" x="${width - right}" y="${height - 8}" text-anchor="end">${esc(fmtShort(last.at))}</text></svg></div>`;
}

function renderBots(data) {
  const target = $("#bots-overview");
  if (!target) return;
  const agents = data.agents || [];
  const totals = data.collaboration?.totals || data.collaboration?.charts?.stance || { support: 0, block: 0, caution: 0, wait: 0 };
  const activity = data.collaboration?.charts?.activity || [];
  const assignments = data.collaboration?.assignments || [];
  const activityByBot = new Map(activity.map((row) => [row.id, row]));
  const assignmentByBot = new Map(assignments.map((row) => [row.id, row]));
  const totalEntries = activity.reduce((sum, row) => sum + (row.total || 0), 0);
  const recentEntries = activity.reduce((sum, row) => sum + (row.recent24h || 0), 0);
  const consensus = data.consensus || {};
  const tiles = [
    ["Actieve bots", `${agents.length}`, "alleen-lezen"],
    ["Steun", `${totals.support || 0}`, "stempels nu"],
    ["Bezwaar / aandacht", `${(totals.block || 0) + (totals.caution || 0)}`, `${totals.block || 0} bezwaar · ${totals.caution || 0} let op`],
    ["Wachten", `${totals.wait || 0}`, "geen actief oordeel"],
    ["Journaalregels", `${totalEntries}`, `${recentEntries} in 24 uur`]
  ];
  const cards = agents.map((agent) => {
    const assignment = assignmentByBot.get(agent.id);
    const healthIssues = (agent.health?.issues || []).map((issue) => issue.text).filter(Boolean).join(" ");
    const act = activityByBot.get(agent.id) || {};
    const group = assignment?.mode === "team" && assignment.groupId ? data.collaboration?.teams?.find((team) => team.id === assignment.groupId)?.name : "Los";
    const findings = (agent.findings || []).map((finding) =>
      `<li><span>${esc(finding.label)}</span><strong class="${toneClass(finding.tone)}">${esc(finding.value)}</strong></li>`).join("");
    const nextSteps = (agent.nextSteps || []).length
      ? `<div class="bv-next"><b>Wat moet er gebeuren</b><ul>${agent.nextSteps.map((step) => `<li>${esc(step)}</li>`).join("")}</ul></div>` : "";
    const stance = assignment?.stance || "wait";
    const extra = `<ul class="bv-findings">${findings}</ul>${nextSteps}
      <footer class="bv-bot-meta"><span>Team: <b>${esc(group || "Los")}</b></span><span>Stem: <b>${esc(STANCE_TEXT[stance] || "wacht")}</b></span>
        <span>Munt: <b>${agent.symbol ? `${esc(agent.symbol)}/EUR` : "—"}</b></span>
        <span>Journaal: <b>${act.total || 0}</b> (${act.recent24h || 0} in 24u)</span><span>Laatst: <b>${esc(fmtClock(agent.at))}</b></span>
        ${healthIssues ? `<span>Let op: <b>${esc(healthIssues)}</b></span>` : ""}</footer>`;
    const more = moreOpenByDefault()
      ? `<div class="bv-more-body">${extra}</div>`
      : `<details class="bv-more"><summary>Meer over ${esc(agent.name)}</summary><div class="bv-more-body">${extra}</div></details>`;
    return `<article class="bv-bot-card" style="--bot:${esc(agent.color)}">
      <header class="bv-bot-head">${orb(agent.color)}<div><h3>${esc(agent.name)} <span class="chip">${esc(agent.role)}</span></h3>
        <p class="bv-bot-character">${esc(agent.character)}</p></div>
        <span class="bv-status ${toneClass(agent.tone)}">${esc(agent.status)} · ${esc(agent.verdict)}</span>${healthBadge(agent.health)}</header>
      <p class="bv-bot-headline">${esc(agent.headline)}</p><p class="bv-bot-summary">${esc(agent.summary)}</p>
      ${more}
    </article>`;
  }).join("");
  target.innerHTML = `<section class="bv-hero"><p class="eyebrow">AI-BOTS · LIVE</p><h2>Wat de tien bots nu doen</h2>
    <p class="bv-note">Alle tien bots werken met vaste regels op openbare Bitvavo-data. Elke kaart toont rol, karakter, oordeel, alle bevindingen en de activiteit uit het journaal. Alleen observatie: geen order en geen wijziging aan het papierregister.</p>
    <div class="bv-tiles">${tiles.map(([label, value, note]) => `<div class="bv-tile"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`).join("")}</div></section>
    <section class="bv-grid-two">
      <article class="bv-card"><h3>Stemming van de tien bots</h3>${stanceBar(totals, agents.length)}
        <p class="bv-note">${esc(consensus.title || "Geen gezamenlijke conclusie.")}${consensus.counts ? ` · ${consensus.counts.support || 0} steunen, ${(consensus.counts.block || 0) + (consensus.counts.caution || 0)} bezwaar of aandacht, ${consensus.counts.wait || 0} wachten.` : ""}</p></article>
      <article class="bv-card"><h3>Activiteit per bot · journaalregels</h3>${horizontalBars(activity, { valueKey: "total", sub: (row) => `${row.recent24h || 0} in 24u` })}
        <p class="bv-note">Het journaal legt alleen echte beslissingswijzigingen vast, niet elke prijstik.</p></article>
    </section>
    <section class="bv-card"><h3>Advies-scorebord · REGIE en ORKEST</h3>${scoreboardHtml(data.scoreboard)}</section>
    <section class="bv-bots-grid">${cards}</section>`;
}

function matrixHtml(matrix) {
  const bots = matrix?.bots || [], cells = matrix?.cells || [];
  if (!bots.length) return "";
  const lookup = new Map(cells.map((cell) => [`${cell.a}|${cell.b}`, cell.agreement]));
  const valueFor = (a, b) => a === b ? "self" : lookup.has(`${a}|${b}`) ? lookup.get(`${a}|${b}`) : lookup.get(`${b}|${a}`);
  const head = bots.map((bot) => `<span class="bv-mx-head" style="color:${esc(bot.color)}" title="${esc(bot.name)}">${esc(bot.name.slice(0, 3))}</span>`).join("");
  const rows = bots.map((a) => `<span class="bv-mx-name" style="color:${esc(a.color)}">${esc(a.name)}</span>` + bots.map((b) => {
    const value = valueFor(a.id, b.id);
    const cls = value === "self" ? "self" : value === 1 ? "agree" : value === 0 ? "oppose" : "none";
    const text = value === "self" ? "•" : value === 1 ? "+" : value === 0 ? "−" : "·";
    const title = value === "self" ? a.name : `${a.name} vs ${b.name}: ${value === 1 ? "eens" : value === 0 ? "tegen" : "geen actieve stem"}`;
    return `<span class="bv-mx-cell ${cls}" title="${esc(title)}">${text}</span>`;
  }).join("")).join("");
  return `<div class="bv-matrix" style="grid-template-columns:64px repeat(${bots.length}, 20px)"><span></span>${head}${rows}</div>
    <div class="bv-legend"><span><i style="background:#4ade80"></i>eens</span><span><i style="background:#fb7185"></i>tegen</span><span><i style="background:#475569"></i>geen actieve stem</span></div>`;
}

// Op brede schermen staat alle uitleg direct open; op telefoons achter "Meer over …".
const moreOpenByDefault = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(max-width: 760px)").matches;

const STANCE_FILL = { support: "#4ade80", block: "#fb7185", caution: "#fbbf24", wait: "#64748b" };
const TEAM_TONE = { positive: "#4ade80", warning: "#fbbf24", negative: "#fb7185", neutral: "#64748b" };

function weightedTrack(rows) {
  let n = 0, sum = 0;
  for (const row of rows || []) {
    const track = row?.track;
    if (track && isNum(track.n) && track.n > 0 && isNum(track.hitRate)) { n += track.n; sum += track.n * track.hitRate; }
  }
  return n ? { n, hitRate: Math.round((sum / n) * 10) / 10 } : null;
}

function collaborationNetwork(teams, solo, coordinator, totals, agreementPct) {
  const teamPos = [[140, 100], [380, 60], [620, 100]];
  const soloPos = [[235, 318], [525, 318]];
  const hub = [380, 190];
  const teamLinks = teams.map((team, index) => {
    const [x, y] = teamPos[index] || [140 + index * 240, 100];
    return `<line x1="${hub[0]}" y1="${hub[1]}" x2="${x}" y2="${y}" stroke="${TEAM_TONE[team.tone] || "#64748b"}" stroke-width="3" opacity=".65" stroke-linecap="round"/>`;
  }).join("");
  const soloLinks = solo.map((bot, index) => {
    const [x, y] = soloPos[index] || [235 + index * 290, 318];
    return `<line x1="${hub[0]}" y1="${hub[1]}" x2="${x}" y2="${y}" stroke="#64748b" stroke-width="2" stroke-dasharray="5 6" opacity=".7"/>`;
  }).join("");
  const teamNodes = teams.map((team, index) => {
    const [cx, cy] = teamPos[index] || [140 + index * 240, 100];
    const x = cx - 90, y = cy - 40, members = team.members || [];
    const dots = members.map((member, i) => {
      const dx = cx + (i - (members.length - 1) / 2) * 32;
      return `<circle cx="${dx}" cy="${cy + 20}" r="10" fill="${STANCE_FILL[member.stance] || STANCE_FILL.wait}" stroke="#0c1424" stroke-width="2"><title>${esc(member.name)}: ${esc(STANCE_TEXT[member.stance] || "wacht")} · ${esc(member.status || "—")}</title></circle><text x="${dx}" y="${cy + 24}" text-anchor="middle" font-size="9" font-weight="700" fill="#08101c">${esc(String(member.name || "?").slice(0, 1))}</text>`;
    }).join("");
    return `<g><rect x="${x}" y="${y}" width="180" height="82" rx="14" fill="#0c1424" stroke="${TEAM_TONE[team.tone] || "#64748b"}" stroke-width="1.5"/>
      <text x="${cx}" y="${cy - 16}" text-anchor="middle" font-size="13" font-weight="700" fill="#e6edf7">${esc(team.name)}</text>
      <text x="${cx}" y="${cy + 2}" text-anchor="middle" font-size="10" fill="#93a4bd">${team.score}/100 · ${team.cohesion === null ? "geen actieve stem" : `${team.cohesion}% eens`}</text>${dots}</g>`;
  }).join("");
  const soloNodes = solo.map((bot, index) => {
    const [cx, cy] = soloPos[index] || [235 + index * 290, 318];
    const x = cx - 72, y = cy - 30, member = bot.member || {};
    return `<g><rect x="${x}" y="${y}" width="144" height="58" rx="14" fill="#0c1424" stroke="#475569" stroke-width="1.5"/>
      <text x="${cx}" y="${cy - 8}" text-anchor="middle" font-size="11" font-weight="700" fill="#cbd5e1">${esc(bot.name)} · los</text>
      <circle cx="${cx - 34}" cy="${cy + 12}" r="8" fill="${STANCE_FILL[member.stance] || STANCE_FILL.wait}"><title>${esc(STANCE_TEXT[member.stance] || "wacht")}</title></circle>
      <text x="${cx - 34}" y="${cy + 15.5}" text-anchor="middle" font-size="8" font-weight="700" fill="#08101c">${esc(String(bot.name || "?").slice(0, 1))}</text>
      <text x="${cx + 8}" y="${cy + 15}" text-anchor="middle" font-size="9.5" fill="#93a4bd">${esc(STANCE_TEXT[member.stance] || "wacht")} · ${esc(bot.score)}/100</text></g>`;
  }).join("");
  const wideSvg = `<svg class="bv-network bv-network-wide" viewBox="0 0 760 360" role="img" aria-label="Samenwerkingsnetwerk van ORKEST met drie teams en twee losse bots">
    ${teamLinks}${soloLinks}${teamNodes}${soloNodes}
    <g class="bv-network-hub"><circle cx="${hub[0]}" cy="${hub[1]}" r="48" fill="#131d30" stroke="${TEAM_TONE[coordinator.tone] || "#e2b714"}" stroke-width="2.5"/>
    <text x="${hub[0]}" y="${hub[1] - 10}" text-anchor="middle" font-size="12" font-weight="800" fill="#f8fafc">ORKEST</text>
    <text x="${hub[0]}" y="${hub[1] + 6}" text-anchor="middle" font-size="9" fill="#cbd5e1">${esc(coordinator.verdict || "")}</text>
    <text x="${hub[0]}" y="${hub[1] + 20}" text-anchor="middle" font-size="8.5" fill="#93a4bd">${agreementPct === null ? "geen actieve stem" : `${agreementPct}% eens`}</text></g>
    <text x="380" y="18" text-anchor="middle" font-size="10" fill="#93a4bd">${Number(totals.support) || 0} steun · ${Number(totals.block) || 0} bezwaar · ${Number(totals.caution) || 0} aandacht · ${Number(totals.wait) || 0} wacht</text>
  </svg>`;
  // Compacte variant voor smalle schermen: dezelfde inhoud, gestapeld in twee kolommen
  // met grotere letters, zodat het diagram past en leesbaar blijft.
  const compactWidth = 340, cardWidth = 158, cardHeight = 82, rowGap = 12, firstRowY = 116;
  const columnX = [8, 174];
  const compactNodes = [
    ...teams.map((team) => ({ kind: "team", team })),
    ...solo.map((bot) => ({ kind: "solo", bot }))
  ];
  const compactRows = Math.max(1, Math.ceil(compactNodes.length / 2));
  const compactHeight = firstRowY + (compactRows - 1) * (cardHeight + rowGap) + cardHeight + 10;
  const compactLinks = compactNodes.map((node, index) => {
    const row = Math.floor(index / 2), col = index % 2;
    const x = columnX[col] + cardWidth / 2;
    const y = firstRowY + row * (cardHeight + rowGap);
    const color = node.kind === "team" ? (TEAM_TONE[node.team.tone] || "#64748b") : "#64748b";
    const dash = node.kind === "solo" ? ' stroke-dasharray="5 5"' : "";
    return `<path d="M170 92 V${y - 8} H${x} V${y}" fill="none" stroke="${color}" stroke-width="${node.kind === "team" ? 2.5 : 2}" opacity=".65" stroke-linejoin="round" stroke-linecap="round"${dash}/>`;
  }).join("");
  const compactTeamNodes = compactNodes.map((node, index) => {
    if (node.kind !== "team") return "";
    const team = node.team, members = team.members || [];
    const row = Math.floor(index / 2), col = index % 2;
    const x = columnX[col], y = firstRowY + row * (cardHeight + rowGap), cx = x + cardWidth / 2;
    const step = Math.min(30, 110 / Math.max(1, members.length));
    const dots = members.map((member, i) => {
      const dx = cx + (i - (members.length - 1) / 2) * step;
      return `<circle cx="${dx}" cy="${y + 58}" r="11" fill="${STANCE_FILL[member.stance] || STANCE_FILL.wait}" stroke="#0c1424" stroke-width="2"><title>${esc(member.name)}: ${esc(STANCE_TEXT[member.stance] || "wacht")} · ${esc(member.status || "—")}</title></circle><text x="${dx}" y="${y + 62}" text-anchor="middle" font-size="10" font-weight="700" fill="#08101c">${esc(String(member.name || "?").slice(0, 1))}</text>`;
    }).join("");
    return `<g><rect x="${x}" y="${y}" width="${cardWidth}" height="${cardHeight}" rx="14" fill="#0c1424" stroke="${TEAM_TONE[team.tone] || "#64748b"}" stroke-width="1.5"/>
      <text x="${cx}" y="${y + 24}" text-anchor="middle" font-size="13" font-weight="700" fill="#e6edf7">${esc(team.name)}</text>
      <text x="${cx}" y="${y + 41}" text-anchor="middle" font-size="10.5" fill="#93a4bd">${team.score}/100 · ${team.cohesion === null ? "geen actieve stem" : `${team.cohesion}% eens`}</text>${dots}</g>`;
  }).join("");
  const compactSoloNodes = compactNodes.map((node, index) => {
    if (node.kind !== "solo") return "";
    const bot = node.bot, member = bot.member || {};
    const row = Math.floor(index / 2), col = index % 2;
    const x = columnX[col], y = firstRowY + row * (cardHeight + rowGap), cx = x + cardWidth / 2;
    return `<g><rect x="${x}" y="${y}" width="${cardWidth}" height="${cardHeight}" rx="14" fill="#0c1424" stroke="#475569" stroke-width="1.5"/>
      <text x="${cx}" y="${y + 26}" text-anchor="middle" font-size="13" font-weight="700" fill="#cbd5e1">${esc(bot.name)} · los</text>
      <circle cx="${cx - 44}" cy="${y + 52}" r="12" fill="${STANCE_FILL[member.stance] || STANCE_FILL.wait}"><title>${esc(STANCE_TEXT[member.stance] || "wacht")}</title></circle>
      <text x="${cx - 44}" y="${y + 56}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#08101c">${esc(String(bot.name || "?").slice(0, 1))}</text>
      <text x="${cx - 24}" y="${y + 56}" text-anchor="start" font-size="10.5" fill="#93a4bd">${esc(STANCE_TEXT[member.stance] || "wacht")} · ${esc(bot.score)}/100</text></g>`;
  }).join("");
  const compactVerdictRaw = String(coordinator.verdict || "").replace(/_/g, " ");
  const compactVerdict = compactVerdictRaw.length > 12 ? `${compactVerdictRaw.slice(0, 11)}…` : compactVerdictRaw;
  const compactSvg = `<svg class="bv-network-compact" viewBox="0 0 ${compactWidth} ${compactHeight}" role="img" aria-label="Samenwerkingsnetwerk van ORKEST met drie teams en twee losse bots, compacte weergave">
    <text x="${compactWidth / 2}" y="14" text-anchor="middle" font-size="11" fill="#93a4bd">${Number(totals.support) || 0} steun · ${Number(totals.block) || 0} bezwaar · ${Number(totals.caution) || 0} aandacht · ${Number(totals.wait) || 0} wacht</text>
    ${compactLinks}
    <g class="bv-network-hub"><circle cx="170" cy="58" r="34" fill="#131d30" stroke="${TEAM_TONE[coordinator.tone] || "#e2b714"}" stroke-width="2.5"/>
    <text x="170" y="53" text-anchor="middle" font-size="12" font-weight="800" fill="#f8fafc">ORKEST</text>
    <text x="170" y="65" text-anchor="middle" font-size="8.5" fill="#cbd5e1">${esc(compactVerdict)}</text>
    <text x="170" y="78" text-anchor="middle" font-size="9.5" fill="#93a4bd">${agreementPct === null ? "geen actieve stem" : `${agreementPct}% eens`}</text></g>
    ${compactTeamNodes}${compactSoloNodes}
  </svg>`;
  return `${wideSvg}${compactSvg}`;
}

function renderTeams(data) {
  const target = $("#teams-overview");
  if (!target) return;
  const collaboration = data.collaboration;
  if (!collaboration) { target.innerHTML = '<p class="bv-empty">Samenwerkingsonderzoek is niet beschikbaar.</p>'; return; }
  const { research, coordinator, teams, solo, charts, totals } = collaboration;
  const coordinatorCard = `<section class="bv-hero"><p class="eyebrow">SAMENWERKING · ORKEST</p><h2>Welke bots werken samen en welke blijven los?</h2>
    <p class="bv-note">${esc(research.method)}</p>
    <div class="bv-coordinator"><div class="bv-bot-head">${orb(coordinator.color)}<div><h3>${esc(coordinator.name)} <span class="chip">${esc(coordinator.role)}</span></h3>
      <p class="bv-bot-character">${esc(coordinator.character)}</p></div><span class="bv-status ${toneClass(coordinator.tone)}">${esc(coordinator.status)} · ${esc(coordinator.verdict)}</span></div>
      <p class="bv-bot-headline">${esc(coordinator.headline)}</p><p class="bv-bot-summary">${esc(coordinator.summary)}</p>
      <ul class="bv-findings">${(coordinator.findings || []).map((finding) => `<li><span>${esc(finding.label)}</span><strong class="${toneClass(finding.tone)}">${esc(finding.value)}</strong></li>`).join("")}</ul></div>
    <div class="bv-tiles"><div class="bv-tile"><span>Samenwerkingsgroepen</span><strong>${research.counts.teams}</strong><small>${research.counts.botsInTeams} bots</small></div>
      <div class="bv-tile"><span>Losse bots</span><strong>${research.counts.solo}</strong><small>${esc(research.solo.map((bot) => bot.id.toUpperCase()).join(", "))}</small></div>
      <div class="bv-tile"><span>Steun</span><strong>${totals.support}</strong><small>bezwaar ${totals.block} · let op ${totals.caution}</small></div>
      <div class="bv-tile"><span>Wachten</span><strong>${totals.wait}</strong><small>geen actief oordeel</small></div></div></section>
    <section class="bv-grid-two"><article class="bv-card"><h3>ORKEST · kracht per groep</h3>${horizontalBars(charts.groups, { valueKey: "score", unit: "/100", sub: (row) => row.kind === "team" ? "team" : "los" })}
      <p class="bv-note">De balk toont de balans van steun, bezwaar en aandacht binnen de groep. 50 betekent neutraal of nog geen actieve stem.</p></article>
      <article class="bv-card"><h3>ORKEST · stemming per groep</h3>${teams.map((team) => `<div class="bv-group-bar"><span>${esc(team.name)}</span>${stanceBar(team.counts, team.botIds.length)}</div>`).join("")}
      ${solo.map((bot) => `<div class="bv-group-bar"><span>${esc(bot.name)} <small>los</small></span>${stanceBar(bot.counts, 1)}</div>`).join("")}</article></section>
    <section class="bv-grid-two"><article class="bv-card"><h3>ORKEST · activiteit uit het journaal</h3>${horizontalBars(charts.activity, { valueKey: "total", sub: (row) => `${row.recent24h || 0} in 24u` })}</article>
      <article class="bv-card"><h3>Overeenstemming nu</h3>${matrixHtml(charts.matrix)}<p class="bv-note">Vergelijkt de huidige stempels van de tien bots. Alleen paren met een actief oordeel tellen mee; lege stippen betekenen dat minstens één bot wacht.</p></article></section>
    <section class="bv-teams-grid">${teams.map((team) => `<article class="bv-card bv-team-card"><header><h3>${esc(team.name)} <span class="bv-score ${toneClass(team.tone)}">${team.score}/100</span></h3><small>${team.cohesion === null ? "geen actieve stemmen" : `${team.cohesion}% eens binnen het team`}</small></header>
      <p class="bv-note">${esc(team.why)}</p><ul class="bv-member-list">${team.members.map((member) => `<li><i style="background:${esc(member.color)}"></i><b>${esc(member.name)}</b> <span class="chip">${esc(STANCE_TEXT[member.stance] || "wacht")}</span><small>${esc(member.status || "—")} · ${esc(member.headline || "")}</small></li>`).join("")}</ul>
      <p class="bv-note">${esc(team.summary)}</p></article>`).join("")}
      ${solo.map((bot) => `<article class="bv-card bv-team-card"><header><h3>${esc(bot.name)} <span class="chip">LOS</span> <span class="bv-score ${toneClass(bot.tone)}">${bot.score}/100</span></h3></header>
        <p class="bv-note">${esc(bot.why)}</p><ul class="bv-member-list"><li><i style="background:${esc(bot.color)}"></i><b>${esc(bot.name)}</b> <span class="chip">${esc(STANCE_TEXT[bot.member.stance] || "wacht")}</span><small>${esc(bot.member.status || "—")} · ${esc(bot.member.headline || "")}</small></li></ul></article>`).join("")}</section>
    <section class="bv-card"><h3>Onderzoeksuitkomst per bot</h3><div class="bv-table-scroll"><table class="bv-table bv-mobile-cards bv-research-table"><thead><tr><th>Bot</th><th>Besluit</th><th>Rol</th><th>Reden</th><th>Stem</th><th>Journaal</th><th>Staat van dienst 1u</th><th>Paperreview</th></tr></thead><tbody>
      ${research.assignments.map((row) => {
        const track = row.track ? `${row.track.n}× · ${fmtPct(row.track.hitRate)}${row.track.calibration ? ` · ${esc(row.track.calibration.replace("-", " "))}` : ""}` : "—";
        const review = row.review ? `steunde ${row.review.supported.right}/${row.review.supported.n} goed · blokkeerde ${row.review.blocked.right}/${row.review.blocked.n} goed` : "—";
        return `<tr><td data-label="Bot"><b style="color:${esc(row.color)}">${esc(row.name)}</b></td><td data-label="Besluit">${esc(row.decision)}</td><td data-label="Rol">${esc(row.role)}</td><td class="bv-wrap bv-mobile-wide" data-label="Reden">${esc(row.reason)}</td><td data-label="Stem">${esc(STANCE_TEXT[row.stance] || "wacht")}</td><td data-label="Journaal">${row.activity.total} (${row.activity.recent24h} in 24u)</td><td data-label="Staat van dienst 1u">${esc(track)}</td><td class="bv-wrap bv-mobile-wide" data-label="Paperreview">${esc(review)}</td></tr>`;
      }).join("")}</tbody></table></div></section>`;
  const agreement = isNum(collaboration.agreementPct) ? collaboration.agreementPct : null;
  const activeStems = (Number(totals.support) || 0) + (Number(totals.block) || 0) + (Number(totals.caution) || 0);
  const groups = charts.groups || [];
  const strongest = [...groups].sort((a, b) => (b.score || 0) - (a.score || 0))[0] || null;
  const teamTrack = weightedTrack((research.assignments || []).filter((row) => row.mode === "team"));
  const soloTrack = weightedTrack((research.assignments || []).filter((row) => row.mode === "solo"));
  const effectText = teamTrack || soloTrack
    ? `Over 1 uur: teams ${teamTrack ? `${fmtPct(teamTrack.hitRate)} (${teamTrack.n}×)` : "nog geen data"} · losse bots ${soloTrack ? `${fmtPct(soloTrack.hitRate)} (${soloTrack.n}×)` : "nog geen data"}. Dit is de gemeten waarde van de groepsindeling op de staat van dienst.`
    : "Nog te weinig afgesloten trades om het effect van de samenwerking te meten. De desk blijft de treffers per team en per losse bot automatisch bijwerken.";
  const oneGlance = `<section class="bv-hero bv-oneglance">
    <p class="eyebrow">SAMENWERKING · ORKEST</p><h2>Welke bots werken samen en welke blijven los?</h2>
    <p class="bv-note">${esc(research.method)}</p>
    <div class="bv-oneglance-grid">
      <div class="bv-value-panel">
        <div class="bv-bot-head">${orb(coordinator.color)}<div><h3>${esc(coordinator.name)} <span class="chip">${esc(coordinator.role)}</span></h3><p class="bv-bot-character">${esc(coordinator.character)}</p></div><span class="bv-status ${toneClass(coordinator.tone)}">${esc(coordinator.status)} · ${esc(coordinator.verdict)}</span></div>
        <p class="bv-bot-headline">${esc(coordinator.headline)}</p><p class="bv-bot-summary">${esc(coordinator.summary)}</p>
        <div class="bv-tiles">
          <div class="bv-tile"><span>Samenwerking</span><strong>${research.counts.teams} teams</strong><small>${research.counts.botsInTeams} bots samen · ${research.counts.solo} los</small></div>
          <div class="bv-tile"><span>Eens nu</span><strong>${agreement === null ? "—" : `${agreement}%`}</strong><small>${activeStems} actieve stemmen</small></div>
          <div class="bv-tile"><span>Sterkste groep</span><strong>${esc(strongest?.name || "—")}</strong><small>${strongest ? `${strongest.score}/100 · ${strongest.kind === "team" ? "team" : "losse bot"}` : "geen data"}</small></div>
          <div class="bv-tile"><span>Steun / rem</span><strong>${Number(totals.support) || 0} / ${(Number(totals.block) || 0) + (Number(totals.caution) || 0)}</strong><small>steun tegenover bezwaar en aandacht</small></div>
        </div>
      </div>
      <div class="bv-network-wrap">${collaborationNetwork(teams, solo, coordinator, totals, agreement)}<p class="bv-network-legend"><span><i style="background:#4ade80"></i>steunt</span><span><i style="background:#fb7185"></i>bezwaar</span><span><i style="background:#fbbf24"></i>let op</span><span><i style="background:#64748b"></i>wacht</span></p></div>
    </div>
    <div class="bv-effect-card"><strong>Wat heb je aan deze samenwerking?</strong><p>${esc(effectText)}</p><p>${esc(coordinator.findings?.find((item) => item.key === "agreement")?.value ? `Overeenstemming onder actieve stemmen: ${coordinator.findings.find((item) => item.key === "agreement").value}. ` : "") }${esc(coordinator.headline)}</p></div>
  </section>`;
  target.innerHTML = `${oneGlance}<details class="bv-background"><summary>Achtergrondinformatie: alle cijfers, groepen, matrix en onderzoeksuitkomst</summary>${coordinatorCard}</details>`;
}

function levelList(levels) {
  if (!levels) return "";
  const items = [];
  if (isNum(levels.entryLow)) items.push(`<span>Koopzone <b>${fmtEur(levels.entryLow)} – ${fmtEur(levels.entry)}</b></span>`);
  else if (isNum(levels.entry)) items.push(`<span>Instap <b>${fmtEur(levels.entry)}</b></span>`);
  if (isNum(levels.stop)) items.push(`<span>Stop <b class="warning">${fmtEur(levels.stop)}</b></span>`);
  if (isNum(levels.target)) items.push(`<span>Doel <b class="positive">${fmtEur(levels.target)}</b></span>`);
  if (levels.source) items.push(`<span class="bv-level-src">${esc(levels.source)}</span>`);
  return `<div class="bv-levels">${items.join("")}</div>`;
}

function adviceCard(row, trigger = null) {
  const tone = row.advice === "KOOP" ? "positive" : row.advice === "VERKOOP" ? "negative" : row.advice === "GEBLOKKEERD" || row.advice === "AANHOUDEN" ? "warning" : "neutral";
  const people = (list, prefix = "") => (list || []).length ? `<div class="bv-people">${list.map((bot) => `<span class="cons-chip ${esc(bot.stance || "support")}" style="--bot:${esc(bot.color)}"><strong>${prefix}${esc(bot.name)}</strong></span>`).join("")}</div>` : "";
  const blocker = row.blocker ? `<p class="bv-blocker"><b>${esc(row.blocker.label)}</b> ${esc(row.blocker.detail)}<span>Wat moet er veranderen: ${esc(row.blocker.fix)}</span></p>` : "";
    const paperbot = row.paperbot ? `<p class="bv-paperbot ${row.paperbot.differs ? "differs" : ""}"><b>Paperbot:</b> ${esc(row.paperbot.label)}${row.paperbot.differs ? " · REGIE en paperbot verschillen" : ""} — ${esc(row.paperbot.text || row.paperbot.reason || "")}</p>` : "";
  const extra = `${paperbot}${triggerLine(trigger)}
    <p class="bv-bot-summary">${esc(row.summary || "")}</p>
    ${levelList(row.levels)}
    ${row.pnl !== null && row.pnl !== undefined ? `<p class="bv-note">Open resultaat: <b class="${row.pnl >= 0 ? "positive" : "negative"}">${fmtEur(row.pnl)} (${fmtPct(row.pnlPct, true)})</b></p>` : ""}
    ${people(row.contributors)}${people(row.blockers, "Let op: ")}
    <p class="bv-advice-note">${esc(row.note || "")}</p>`;
  const more = moreOpenByDefault()
    ? `<div class="bv-more-body">${extra}</div>`
    : `<details class="bv-more"><summary>Meer over ${esc(row.symbol)}/EUR</summary><div class="bv-more-body">${extra}</div></details>`;
  return `<article class="bv-advice-card ${tone}">
    <header><span class="bv-advice-badge ${tone}">${esc(row.advice)}</span><button type="button" class="bv-symbol sym-link" data-symbol="${esc(row.symbol)}">${esc(row.symbol)}/EUR</button><span class="bv-advice-price">${fmtPrice(row.price)}</span></header>
    <div class="bv-advice-meta"><span>Advieskracht <b>${row.score}/100</b></span><span>Overeenstemming <b>${row.confidence}%</b></span><span>${esc(row.evidence || "")}</span></div>
    ${blocker}${row.needs ? `<p class="bv-next">${esc(row.needs)}</p>` : ""}
    <p class="bv-bot-headline">${esc(row.reason)}</p>
    ${more}</article>`;
}

function scoreCell(cell) {
  if (!cell?.n) return '<span class="bv-score-empty">—</span>';
  const tone = isNum(cell.meanPct) ? cell.meanPct > 0 ? "positive" : cell.meanPct < 0 ? "negative" : "" : "";
  const hit = isNum(cell.hitRate) ? ` · ${cell.good}/${cell.decided} goed` : "";
  return `<span class="bv-score-cell"><b class="${tone}">${fmtPct(cell.meanPct, true)}</b><small>gem. · ${cell.n}×${hit}</small></span>`;
}

function scoreboardTable(rows, horizons) {
  const head = horizons.map((horizon) => `<th>${esc(horizon.label)}</th>`).join("");
  const body = rows.map((row) => `<tr><td data-label="Advies of team"><b>${esc(row.name)}</b>${row.hint ? `<br><small>${esc(row.hint)}</small>` : ""}</td>${horizons.map((horizon) => `<td data-label="${esc(horizon.label)}">${scoreCell(row.horizons?.[horizon.key])}</td>`).join("")}</tr>`).join("");
  return `<div class="bv-table-scroll"><table class="bv-table bv-score-table bv-mobile-cards bv-scoreboard-table"><thead><tr><th>Advies of team</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function scoreboardHtml(board) {
  if (!board) return '<p class="bv-empty">Scorebord is niet beschikbaar.</p>';
  const horizons = Array.isArray(board.horizons) ? board.horizons : [];
  const adviceRows = (board.advice || []).map((row) => ({ name: row.key, hint: ADVICE_DIRECTION[row.key] || "", horizons: row.horizons }));
  const teamRows = (board.teams || []).map((row) => ({ name: row.name, hint: "ORKEST-team", horizons: row.horizons }));
  const recent = (board.recent || []).slice(0, 8);
  const pending = board.pending ? `Nog ${board.pending} ${board.pending === 1 ? "meting" : "metingen"} in afwachting van uitslag. ` : "";
  const levels = (board.levels?.advice || []).filter((row) => row.n > 0);
  const levelsTable = levels.length ? `<div class="bv-table-scroll"><table class="bv-table bv-score-table bv-mobile-cards bv-levels-table"><thead><tr><th>Advies</th><th>Doel eerst</th><th>Stop eerst</th><th>Open</th><th>Netto bij doel</th><th>Netto bij stop</th></tr></thead><tbody>${levels.map((row) => `<tr><td data-label="Advies"><b>${esc(row.key)}</b></td><td data-label="Doel eerst">${row.target}×${row.targetRatePct === null ? "" : ` · ${fmtPct(row.targetRatePct)}%`}</td><td data-label="Stop eerst">${row.invalidated}×</td><td data-label="Open">${row.unresolved}×</td><td data-label="Netto bij doel" class="${row.avgTargetNetPct > 0 ? "positive" : row.avgTargetNetPct < 0 ? "negative" : ""}">${fmtPct(row.avgTargetNetPct, true)}</td><td data-label="Netto bij stop" class="${row.avgInvalidatedNetPct > 0 ? "positive" : row.avgInvalidatedNetPct < 0 ? "negative" : ""}">${fmtPct(row.avgInvalidatedNetPct, true)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="bv-empty">Nog geen advies met geldige stop en doel gemeten.</p>';
  return `<p class="bv-note">Per advies en per team leggen we de middenprijs van de munt vast en meten daarna de koersbeweging na 15 minuten, 1 uur, 4 uur en 24 uur. “Goed” telt bij koop-, verkoop- en volgadviezen en bij een teamrichting omhoog of omlaag; AANHOUDEN, WACHT en GEBLOKKEERD krijgen alleen een koersuitkomst.</p>
    <div class="bv-grid-two"><div><h4>Adviezen van REGIE</h4>${scoreboardTable(adviceRows, horizons)}</div>
      <div><h4>Teams van ORKEST</h4>${scoreboardTable(teamRows, horizons)}</div></div>
    <h4>Doel of ongeldigheidsgrens eerst</h4>
    <p class="bv-note">${esc(board.levels?.note || "")}</p>${levelsTable}
    <p class="bv-note">${pending}${board.updatedAt ? `Bijgewerkt ${esc(fmtShort(board.updatedAt))}.` : "Nog geen metingen vastgelegd."}</p>
    ${recent.length ? `<h4>Laatste adviezen met uitslag</h4><ul class="bv-history">${recent.map((item) => `<li><time>${esc(fmtShort(item.at))}</time><b>${esc(item.label)}</b><span>${esc(item.symbol)}/EUR · ${esc(DIRECTION_TEXT[item.direction] || item.direction)}</span><small>${horizons.map((horizon) => `${esc(horizon.label)} ${fmtPct(item.returns?.[horizon.key], true)}`).join(" · ")}</small></li>`).join("")}</ul>` : ""}`;
}

const REGIE_ACTION_LABEL = { buy: "gekocht", sell: "verkocht", hold: "aanhouden" };
const REGIE_REASON_LABEL = { advies: "VERKOOP-advies", stop: "stop geraakt", doel: "doel bereikt", "72u": "72 uur", "KOOP-advies": "KOOP-advies" };
const REGIE_SKIP_LABEL = { geen_verse_koers: "geen verse koers", ongeldige_niveaus: "ongeldige niveaus", te_weinig_cash: "te weinig cash" };

function regieHtml(regie) {
  if (!regie) return '<p class="bv-empty">REGIE-proefportefeuille is niet beschikbaar.</p>';
  const positions = Array.isArray(regie.positions) ? regie.positions : regie.position ? [regie.position] : [];
  const paper = regie.benchmark?.paperbot || null;
  const last = regie.lastAction;
  const row = (name, pnl, roi, extra) => `<tr><td data-label="Portefeuille"><b>${esc(name)}</b></td><td data-label="Netto" class="${isNum(pnl) ? pnl > 0 ? "positive" : pnl < 0 ? "negative" : "" : ""}">${fmtEur(pnl)}</td><td data-label="Rendement">${isNum(roi) ? fmtPct(roi, true) : "—"}</td><td data-label="Afgeronde trades">${esc(extra || "—")}</td></tr>`;
  return `<p class="bv-note">${esc(regie.rule || "")} Alleen fictief: REGIE oefent met papieren orders in een eigen proefportefeuille. Het officiële papierregister en echte handel blijven ongewijzigd${regie.persistent === false ? ". Zonder blijvende opslag wordt deze proef niet bewaard." : "."}</p>
    <div class="bv-tiles"><div class="bv-tile"><span>Waarde</span><strong>${fmtEur(regie.equity)}</strong><small>start ${fmtEur(regie.initialCash)} · cash ${fmtEur(regie.cash)}</small></div>
      <div class="bv-tile"><span>Netto resultaat</span><strong class="${isNum(regie.netPnl) ? regie.netPnl > 0 ? "positive" : regie.netPnl < 0 ? "negative" : "" : ""}">${fmtEur(regie.netPnl)}</strong><small>${fmtPct(regie.roiPct, true)} rendement</small></div>
      <div class="bv-tile"><span>Afgeronde trades</span><strong>${regie.closedTrades || 0}</strong><small>${regie.wins || 0} winst · ${regie.losses || 0} verlies${isNum(regie.winRatePct) ? ` · ${fmtPct(regie.winRatePct)} treffers` : ""}</small></div>
      <div class="bv-tile"><span>Open posities</span><strong>${positions.length}/${regie.maxPositions || 3}</strong><small>${positions.length ? positions.map((position) => `${position.symbol}/EUR aanhouden`).join(" · ") : "Geen open positie; wacht op een KOOP-advies"}</small></div></div>
    ${positions.length ? `<div class="bv-regie-positions">${positions.map((position) => `<article class="bv-regie-position"><header><b>${esc(position.symbol)}/EUR</b><span class="chip positive">aanhouden</span></header><p>Instap ${fmtPrice(position.entry)} · stop ${fmtPrice(position.stop)} · doel ${fmtPrice(position.target)}</p><small>Inzet ${fmtEur(position.allocation)} · resultaat <b class="${isNum(position.openPnl) ? position.openPnl > 0 ? "positive" : position.openPnl < 0 ? "negative" : "" : ""}">${fmtPct(position.openPnlPct, true)}</b>${isNum(position.expectedMovePct) ? ` · verwacht ${fmtPct(position.expectedMovePct, true)}` : ""}</small></article>`).join("")}</div>` : ""}
    <div class="bv-table-scroll"><table class="bv-table bv-score-table bv-mobile-cards bv-regie-table"><thead><tr><th>Portefeuille</th><th>Netto</th><th>Rendement</th><th>Afgeronde trades</th></tr></thead><tbody>
      ${row("REGIE-proef", regie.netPnl, regie.roiPct, `${regie.closedTrades || 0} trades${isNum(regie.avgNetEur) ? ` · gem. ${fmtEur(regie.avgNetEur)}` : ""}`)}
      ${row("Paperbot", paper?.netPnl ?? null, paper?.roiPct ?? null, paper ? `${paper.closedTrades ?? "—"} trades` : "—")}
      ${row("Contant", 0, 0, "geen trades")}</tbody></table></div>
    ${last ? `<p class="bv-note">Laatste REGIE-actie: <b>${esc(REGIE_ACTION_LABEL[last.type] || last.type)} ${esc(last.symbol)}/EUR</b>${isNum(last.price) ? ` tegen ${fmtPrice(last.price)}` : ""}${last.reason ? ` · ${esc(REGIE_REASON_LABEL[last.reason] || last.reason)}` : ""} · ${esc(fmtShort(last.at))}.</p>` : ""}
    ${(regie.trades || []).length ? `<h4>Laatste REGIE-trades</h4><ul class="bv-history">${regie.trades.slice(0, 8).map((trade) => `<li><time>${esc(fmtShort(trade.closedAt))}</time><b>${esc(trade.symbol)}/EUR</b><span>${fmtPrice(trade.entry)} → ${fmtPrice(trade.exit)} · ${esc(REGIE_REASON_LABEL[trade.reason] || trade.reason)}</span><small class="${trade.net > 0 ? "positive" : trade.net < 0 ? "negative" : ""}">${fmtEur(trade.net)}</small></li>`).join("")}</ul>` : ""}`;
}

function regieAccountHtml(data) {
  const advice = data?.advice || {};
  const regie = data?.regiePortfolio || null;
  const weighted = data?.weightedConsensus || null;
  const learning = advice.learning || null;
  const risk = advice.regieRisk || {};
  const positions = Array.isArray(regie?.positions) ? regie.positions : regie?.position ? [regie.position] : [];
  const maxPositions = isNum(Number(risk.maxPositions)) && Number(risk.maxPositions) > 0 ? Number(risk.maxPositions)
    : isNum(Number(regie?.maxPositions)) && Number(regie.maxPositions) > 0 ? Number(regie.maxPositions) : 3;
  const used = regie && Array.isArray(regie.positions) ? positions.length : Math.max(0, Math.floor(Number(risk.regiePositions) || 0));
  const free = Math.max(0, maxPositions - used);
  const usedPct = Math.min(100, Math.max(0, (used / maxPositions) * 100));
  const numOrNull = (value) => { const number = Number(value); return value !== null && value !== undefined && Number.isFinite(number) ? number : null; };
  const label = { support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht" };
  const rows = Array.isArray(weighted?.rows) ? weighted.rows : [];
  const provenRows = rows.filter((row) => row?.proven);
  const provenCount = numOrNull(weighted?.provenCount) ?? provenRows.length;
  const speakerCount = numOrNull(weighted?.speakerCount) ?? rows.length;
  const chips = rows.map((row) => {
    const stance = ["support", "block", "caution", "wait"].includes(row?.stance) ? row.stance : "wait";
    const n = numOrNull(row?.n), lower = numOrNull(row?.lower);
    const details = row?.proven
      ? `${n !== null && n > 0 ? ` · ${n} gevallen` : ""}${lower !== null ? ` · 95%-ondergrens ${fmtPct(lower)}` : ""}`
      : n !== null && n > 0 ? ` · ${n} gevallen` : "";
    return `<span class="weighted-chip ${esc(stance)}${row?.proven ? " proven" : ""}"><b>${esc(row?.name || row?.agentId || "?")}</b> ${esc(label[stance])} · ${esc(String(row?.weight ?? 1))}×${row?.proven ? " bewezen" : ""}${esc(details)}</span>`;
  }).join("");
  const adjust = learning ? Number(learning.scoreAdjustment) || 0 : 0;
  const learningLine = learning
    ? `REGIE-score: ${adjust === 0 ? "geen aanpassing" : `${adjust > 0 ? "+" : ""}${adjust} punten`} door de bewezen staat van dienst${learning.downgraded ? "; een KOOP-advies is verlaagd naar KOOPKANDIDAAT" : ""}.`
    : provenCount > 0
      ? `De bewezen staat van dienst weegt mee in het REGIE-advies${weighted?.horizon ? ` (${String(weighted.horizon)})` : ""}.`
      : "Nog geen bewezen staat van dienst; alle stemmen wegen gelijk en de score wordt niet aangepast.";
  const held = positions.map((position) => String(position?.symbol || "").toUpperCase()).filter(Boolean);
  const sellRows = Array.isArray(advice.sellAdvices) ? advice.sellAdvices : [];
  const sellingNow = sellRows
    .filter((row) => row?.advice === "VERKOOP" && held.includes(String(row.symbol || "").toUpperCase()))
    .map((row) => String(row.symbol || "").toUpperCase());
  const roomState = free > 0
    ? `REGIE heeft ${free} van ${maxPositions} ${free === 1 ? "positie" : "posities"} vrij.`
    : sellingNow.length
      ? `REGIE is vol (${used}/${maxPositions}) en verkoopt ${sellingNow.map((symbol) => `${symbol}/EUR`).join(", ")} bij het huidige VERKOOP-advies; daarna is er weer ruimte.`
      : `REGIE is vol (${used}/${maxPositions}). Een nieuwe koop wacht tot er een VERKOOP-advies komt voor ${held.length ? held.map((symbol) => `${symbol}/EUR`).join(", ") : "een open positie"} (of tot stop, doel of 72 uur).`;
  const proofState = provenCount > 0
    ? `${provenCount} van ${speakerCount} stemmende ${speakerCount === 1 ? "bot is" : "bots zijn"} bewezen; alleen bewezen bots wegen zwaarder dan 1×.`
    : "Nog geen bewezen bots: alle stemmen wegen gelijk.";
  const scoreState = learning && adjust !== 0 ? ` De score wordt met ${adjust > 0 ? "+" : ""}${adjust} punten aangepast.` : "";
  const summaryLine = `${roomState} ${proofState}${scoreState}`;
  const weightedBlock = weighted
    ? `<p class="bv-account-lead"><strong>${esc(weighted.title || "Gewogen oordeel")}</strong><small>${provenCount} bewezen van ${speakerCount} stemmende bots</small></p>
      <p class="bv-note">${esc(weighted.summary || "")}</p>
      ${chips ? `<div class="weighted-chips">${chips}</div>` : ""}
      <p class="bv-note">Gewogen steun ${esc(String(weighted.counts?.support ?? 0))} · bezwaar ${esc(String(weighted.counts?.block ?? 0))} · let op ${esc(String(weighted.counts?.caution ?? 0))} · wacht ${esc(String(weighted.counts?.wait ?? 0))}.</p>`
    : '<p class="bv-empty">Gewogen staat van dienst is niet beschikbaar.</p>';
  const accountBlock = regie
    ? `<div class="bv-account-count"><strong>${used}/${maxPositions}</strong><span>${free === 1 ? "1 positie vrij" : `${free} posities vrij`}</span></div>
      <div class="bv-bar-track" role="img" aria-label="${used} van ${maxPositions} REGIE-posities gebruikt"><i class="bv-bar-fill" style="width:${usedPct.toFixed(1)}%;background:#f472b6"></i></div>
      <p class="bv-note">${free > 0 ? `REGIE heeft nog ${free} van ${maxPositions} posities vrij voor een KOOP-advies.` : roomState}</p>
      <p class="bv-note">${risk.paperbotPositionOnlyVeto ? "RISK blokkeert alleen de paperbot (maximale positie); de REGIE-proef houdt eigen ruimte." : "De REGIE-proef heeft een eigen portefeuille en eigen ruimte, naast de ene positie van de paperbot."}</p>
      <p class="bv-note">${positions.length ? `Open in REGIE: ${positions.map((position) => `${esc(position?.symbol || "?")}/EUR`).join(", ")}.` : "Geen open REGIE-posities; wacht op een KOOP-advies."}</p>
      ${regie.lastSkip ? `<p class="bv-note">Laatste overgeslagen KOOP-advies: ${esc(regie.lastSkip.symbol || "—")}/EUR · ${esc(REGIE_SKIP_LABEL[regie.lastSkip.reason] || regie.lastSkip.reason || "")} · ${esc(fmtShort(regie.lastSkip.at))}.</p>` : ""}`
    : '<p class="bv-empty">REGIE-proefportefeuille is niet beschikbaar.</p>';
  return `<section class="bv-card bv-regie-account-card" id="regie-account" aria-label="Gewogen staat van dienst en eigen positieruimte">
    <h3>Gewogen staat van dienst en eigen positieruimte</h3>
    ${regie ? `<p class="bv-account-summary" id="regie-account-summary">${esc(summaryLine)}</p>` : ""}
    <div class="bv-regie-account">
      <article class="bv-account-panel" id="regie-learning-summary">
        <h4>Gewogen staat van dienst</h4>
        ${weightedBlock}
        <p class="bv-account-result">${esc(learningLine)}</p>
        <details class="desk-explainer"><summary>Wat betekent “bewezen”?</summary><p>Een bot heet bewezen als hij op deze termijn minimaal 20 gevallen heeft en de onderkant van zijn 95%-band boven kans ligt. Alleen zo'n bot weegt zwaarder dan 1× in het gewogen oordeel.</p></details>
        ${weighted?.fairness?.note ? `<small class="bv-account-note">${esc(weighted.fairness.note)}</small>` : ""}
      </article>
      <article class="bv-account-panel" id="regie-position-room">
        <h4>Eigen REGIE-positieruimte</h4>
        ${accountBlock}
      </article>
    </div>
  </section>`;
}

function renderAdvice(data) {
  const target = $("#advice-overview");
  if (!target) return;
  const advice = data.advice;
  if (!advice) { target.innerHTML = '<p class="bv-empty">Handelsadvies is niet beschikbaar.</p>'; return; }
  const advisor = advice.advisor || {};
  const buys = advice.buyAdvices || [], sells = advice.sellAdvices || [];
  const history = advice.history || [];
  const triggers = data.priceTriggers?.items || [];
  const triggerFor = (row) => triggers.find((item) => item.origin === "regie" && item.symbol === row.symbol && item.side === row.side) || null;
  const paperTriggers = triggers.filter((item) => item.origin === "paperbot");
  target.innerHTML = `<nav class="bv-jumpnav" aria-label="Spring naar onderdeel">
      <a href="#regie-account">Staat van dienst</a>
      <a href="#advice-scoreboard">Scorebord</a>
      <a href="#advice-regie-portfolio">Portefeuille</a>
      <a href="#advice-trade-cards">Koop en verkoop</a>
      <a href="#advice-inputs">Invoer</a>
      <a href="#advice-next">Extra kaarten</a>
    </nav>
    <section class="bv-hero"><p class="eyebrow">HANDELSADVIES · REGIE</p><h2>Koop- en verkoopadvies uit alle bots</h2>
    <div class="bv-coordinator"><div class="bv-bot-head">${orb(advisor.color)}<div><h3>${esc(advisor.name)} <span class="chip">${esc(advisor.role)}</span></h3>
      <p class="bv-bot-character">${esc(advisor.character)}</p></div><span class="bv-status ${toneClass(advisor.tone)}">${esc(advisor.status)} · ${esc(advice.verdict)}</span></div>
      <p class="bv-bot-headline">${esc(advice.headline)}</p><p class="bv-bot-summary">${esc(advice.summary)}</p>
      <div class="bv-score-row"><div class="bv-score-bar"><span>Advieskracht</span><div><i style="width:${clamp(advice.score, 0, 100)}%"></i></div><b>${advice.score}/100</b></div>
        <div class="bv-score-bar"><span>Overeenstemming</span><div><i style="width:${clamp(advice.confidence, 0, 100)}%;background:#38bdf8"></i></div><b>${advice.confidence}%</b></div>
        <div class="bv-readonly"><b>Fictieve REGIE-orders</b><span>REGIE koopt, houdt aan en verkoopt in een eigen proefportefeuille. Echte orders staan uit.</span></div></div>
      <p class="bv-next"><b>Eerst nodig:</b> ${esc(advice.nextStep)}</p>
      ${advice.blocker ? `<p class="bv-blocker"><b>Belangrijkste blokkade: ${esc(advice.blocker.label)}</b> ${esc(advice.blocker.detail)}<span>Wat moet er veranderen: ${esc(advice.blocker.fix)}</span></p>` : ""}
      ${(advice.disagreements || []).length ? `<div class="bv-disagree"><b>REGIE en paperbot verschillen:</b><ul>${advice.disagreements.map((item) => `<li>${esc(item.symbol)}/EUR · REGIE ${esc(item.advice)} · paperbot: ${esc(item.paperbot)} — ${esc(item.text || "")}</li>`).join("")}</ul></div>` : ""}</div></section>
    ${regieAccountHtml(data)}
    <section class="bv-grid-two"><article class="bv-card"><h3>Advieskracht in de tijd</h3>${historyChart(history)}
      <p class="bv-note">Elk punt is een vastgelegd advies met de advieskracht (0–100). Groen = koop, rood = verkoop, amber = geblokkeerd, blauw = wachten of kans.${advice.historyUpdatedAt ? ` Bijgewerkt ${esc(fmtShort(advice.historyUpdatedAt))}.` : ""}</p></article>
      <article class="bv-card"><h3>Laatste adviezen</h3>${history.length ? `<ul class="bv-history">${history.slice(-12).reverse().map((point) => `<li><time>${esc(fmtShort(point.at))}</time><b>${esc(point.verdict)}</b>${point.symbol ? `<span>${esc(point.symbol)}/EUR</span>` : ""}<small>score ${point.score ?? "—"} · ${point.confidence ?? "—"}%</small></li>`).join("")}</ul>` : '<p class="bv-empty">Nog geen adviezen vastgelegd.</p>'}</article></section>
    <section class="bv-card" id="advice-scoreboard"><h3>Scorebord · koers na het advies</h3>${scoreboardHtml(data.scoreboard)}</section>
    <section class="bv-card" id="advice-regie-portfolio"><h3>REGIE-proefportefeuille · koopt, houdt aan en verkoopt</h3>${regieHtml(data.regiePortfolio)}</section>
    <section class="bv-grid-two" id="advice-trade-cards"><article class="bv-card"><h3>Koopadviezen</h3>${buys.length ? buys.map((row) => adviceCard(row, triggerFor(row))).join("") : '<p class="bv-empty">Geen koopadvies nu.</p>'}</article>
      <article class="bv-card"><h3>Verkoopadviezen</h3>${sells.length ? sells.map((row) => adviceCard(row, triggerFor(row))).join("") : `<p class="bv-empty">${esc(advice.sellNote || "Geen verkoopadvies nu.")}</p>`}
        ${sells.length ? `<p class="bv-note">${esc(advice.sellNote)}</p>` : ""}</article></section>
    ${paperTriggers.length ? `<section class="bv-card"><h3>Papieren voorwaardelijke orders van de paperbot</h3><ul class="bv-history">${paperTriggers.map((item) => `<li><b>${esc(item.symbol)}/EUR</b><span>${esc(item.triggerText)}</span><small>${esc(TRIGGER_STATUS[item.status] || item.status || "")}${isNum(item.distancePct) ? ` · afstand ${fmtPct(Math.abs(item.distancePct))}` : ""}${item.near ? " · NADERT" : ""}</small></li>`).join("")}</ul><p class="bv-note">Deze papieren voorwaardelijke orders staan in het fictieve register; er wordt niets op de beurs geplaatst.</p></section>` : ""}
    <section class="bv-card" id="advice-inputs"><h3>Invoer van de tien bots</h3><p class="bv-note">${esc(advice.inputsNote)}</p>
      <div class="bv-table-scroll"><table class="bv-table bv-mobile-cards bv-inputs-table"><thead><tr><th>Bot</th><th>Bijdrage</th><th>Status</th><th>Oordeel</th><th>Munt</th><th>Gezondheid</th><th>Wat de bot ziet</th></tr></thead><tbody>
        ${(advice.inputs || []).map((row) => `<tr><td data-label="Bot"><b style="color:${esc(row.color)}">${esc(row.name)}</b><br><small>${esc(row.role)}</small></td><td data-label="Bijdrage">${esc(row.contribution)}</td><td data-label="Status">${esc(row.status)}</td><td data-label="Oordeel">${esc(row.verdict)}</td><td data-label="Munt">${row.symbol ? `${esc(row.symbol)}/EUR` : "—"}</td><td data-label="Gezondheid">${row.health ? `${healthBadge(row.health)}${(row.health.issues || []).length ? `<br><small>${esc(row.health.issues.map((issue) => issue.text).join(" "))}</small>` : ""}` : "—"}</td><td class="bv-wrap bv-mobile-wide" data-label="Wat de bot ziet">${esc(row.headline)}</td></tr>`).join("")}</tbody></table></div></section>`;
}

export function renderBotViews(data, { onlyVisible = false } = {}) {
  if (!data) return;
  const visible = (id) => {
    const section = typeof document !== "undefined" && typeof document.querySelector === "function" ? document.querySelector(`#view-${id}`) : null;
    return !onlyVisible || !section || !section.hidden;
  };
  if (visible("bots")) renderBots(data);
  if (visible("teams")) renderTeams(data);
  if (visible("advice")) renderAdvice(data);
}
