// Extra alleen-lezen deskweergaven: het gewogen consensusoordeel naast het
// gewone oordeel en een korte delta sinds het vorige bezoek. Deze module plaatst
// nooit een order en bewaart alleen een kleine momentopname in de browser.
const DELTA_KEY = "crypto-kansen-desk-delta-v2";
const clockFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const when = (at) => isNum(Number(at)) ? clockFmt.format(new Date(Number(at))) : "—";
const STANCE_LABELS = { support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht" };
let latest = null;
let baseline = readBaseline();

function readBaseline() {
  try {
    const value = JSON.parse(localStorage.getItem(DELTA_KEY) || "null");
    return value && typeof value === "object" && isNum(Number(value.at)) ? value : null;
  } catch { return null; }
}

function writeBaseline(snapshot) {
  baseline = snapshot;
  try { if (snapshot) localStorage.setItem(DELTA_KEY, JSON.stringify(snapshot)); } catch { /* geen browseropslag */ }
}

function snapshotOf(data) {
  if (!data) return null;
  const agents = {};
  for (const agent of Array.isArray(data.agents) ? data.agents : []) {
    if (!agent?.id) continue;
    agents[agent.id] = { name: agent.name || agent.id, status: agent.status || "", verdict: agent.verdict || "",
      tone: agent.tone || "", headline: agent.headline || "", symbol: agent.symbol || null };
  }
  const items = Array.isArray(data.notifications?.items) ? data.notifications.items.slice(0, 20) : [];
  return {
    at: isNum(Number(data.now)) ? Number(data.now) : Date.now(),
    consensus: data.consensus ? { verdict: data.consensus.verdict || "", title: data.consensus.title || "", tone: data.consensus.tone || "" } : null,
    agents,
    notifications: items.map((item) => ({ id: item.id || `${item.kind}|${item.at}`, kind: item.kind || "", title: item.title || "", at: item.at || null })),
    health: { tickersOk: data.health?.market?.tickersOk !== false, failedCandles: Number(data.health?.market?.failedCandles) || 0,
      orderBookOk: data.health?.market?.orderBookOk === true }
  };
}

function deltaHtml(snap, previous) {
  if (!snap) return "";
  const changes = [];
  if (!previous) {
    changes.push({ tone: "neutral", text: "Eerste bezoek: de huidige stand is als vertrekpunt vastgelegd. Bij je volgende bezoek zie je hier wat er veranderde." });
  } else {
    if (snap.consensus && previous.consensus && snap.consensus.verdict !== previous.consensus.verdict) {
      changes.push({ tone: snap.consensus.tone || "neutral",
        text: `Consensus: ${previous.consensus.verdict} → ${snap.consensus.verdict} — ${snap.consensus.title}` });
    } else if (snap.consensus && previous.consensus && snap.consensus.title !== previous.consensus.title) {
      changes.push({ tone: snap.consensus.tone || "neutral", text: `Consensus gewijzigd: ${snap.consensus.title}` });
    }
    for (const [id, agent] of Object.entries(snap.agents || {})) {
      const old = previous.agents?.[id];
      if (!old) { changes.push({ tone: agent.tone || "neutral", text: `${agent.name}: nieuw in de desk.` }); continue; }
      if (old.status !== agent.status || old.verdict !== agent.verdict || old.tone !== agent.tone || old.headline !== agent.headline) {
        changes.push({ tone: agent.tone || "neutral",
          text: `${agent.name}: ${old.status || old.verdict} → ${agent.status || agent.verdict}${agent.headline ? ` — ${agent.headline}` : ""}` });
      }
    }
    const oldIds = new Set((previous.notifications || []).map((item) => item.id));
    const fresh = (snap.notifications || []).filter((item) => !oldIds.has(item.id));
    for (const item of fresh.slice(0, 5)) changes.push({ tone: "warning", text: `Nieuwe melding: ${item.title}` });
    if (!snap.health.tickersOk || snap.health.failedCandles > 0) {
      changes.push({ tone: "warning",
        text: `Marktdata niet volledig${snap.health.failedCandles ? `: ${snap.health.failedCandles} ontbrekende kaarsreeksen` : ""}${!snap.health.orderBookOk ? " · orderboek niet gelezen" : ""}.` });
    }
  }
  const shown = changes.slice(0, 8);
  const body = previous && !shown.length
    ? `<p class="shadow-note">Geen belangrijke wijzigingen sinds je laatste bezoek${previous.at ? ` (${esc(when(previous.at))})` : ""}.</p>`
    : `<ul class="delta-list">${shown.map((item) => `<li class="${esc(item.tone)}">${esc(item.text)}</li>`).join("")}</ul>`;
  return `<div class="delta-head"><strong>Wat is er veranderd</strong><small>${previous ? `sinds ${esc(when(previous.at))}` : "eerste bezoek"}</small></div>
    ${body}
    <button type="button" id="desk-delta-seen">Alles gezien</button>`;
}

function weightedHtml(weighted) {
  if (!weighted) return "";
  const label = { support: "steunt", block: "bezwaar", caution: "let op", wait: "wacht" };
  const rows = (weighted.rows || []).map((row) => `<span class="weighted-chip ${esc(row.stance)}${row.proven ? " proven" : ""}" title="${esc(`gewicht ${row.weight}× · ${row.n} gevallen${isNum(row.lower) ? ` · 95%-band onderkant ${row.lower}%` : ""}`)}">
    <b>${esc(row.name)}</b> ${esc(label[row.stance] || row.stance)} · ${row.weight}×${row.proven ? " bewezen" : ""}</span>`).join("");
  return `<div class="weighted-head"><strong>${esc(weighted.title || "Gewogen oordeel")}</strong><small>${weighted.provenCount || 0} bewezen van ${weighted.speakerCount || 0} stemmende bots</small></div>
    <p class="shadow-note">${esc(weighted.summary || "")}</p>
    <div class="weighted-chips">${rows}</div>
    <p class="shadow-note">Gewogen steun ${weighted.counts?.support ?? 0} · bezwaar ${weighted.counts?.block ?? 0} · let op ${weighted.counts?.caution ?? 0} · wacht ${weighted.counts?.wait ?? 0}. ${esc(weighted.note || "")}</p>`;
}

export function renderDeskExtras(data) {
  if (!data) return;
  latest = snapshotOf(data);
  const weighted = document.querySelector("#desk-weighted-consensus");
  if (weighted) weighted.innerHTML = weightedHtml(data.weightedConsensus);
  const delta = document.querySelector("#desk-delta");
  if (delta) delta.innerHTML = deltaHtml(latest, baseline);
}

document.addEventListener("click", (event) => {
  if (!event.target.closest?.("#desk-delta-seen")) return;
  if (latest) writeBaseline({ ...latest, at: Date.now() });
  const delta = document.querySelector("#desk-delta");
  if (delta) delta.innerHTML = deltaHtml(latest, baseline);
});

window.addEventListener("pagehide", () => { if (latest) writeBaseline({ ...latest, at: Date.now() }); });
