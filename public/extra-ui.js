// Extra deskpanelen: datapoort, verwachtingswaarde, gevoeligheid,
// advieslevenscyclus, eerlijke ranglijst, stresstest, volatiliteitsrem,
// beslisbewijs, weekrapport, meldingskwaliteit, eigenaarslogboek,
// live-grenzen en schermvergrendeling. Alleen-lezen, behalve de knoppen voor
// meldingsvoorkeuren, feedback, grenzen en de expliciete noodacties.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const num = (value, digits = 2) => isNum(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—";
const eur = (value) => isNum(value) ? new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(value) : "—";
const pct = (value, digits = 1) => isNum(value) ? `${num(value, digits)}%` : "—";
const time = (at) => { const n = typeof at === "number" ? at : Date.parse(at); return Number.isFinite(n) ? new Date(n).toLocaleString("nl-NL") : "—"; };
const KIND_LABEL = { scout_chance: "SCOUT", risk_cleared: "RISK", risk_blocked: "RISK", exit_alert: "EXIT", chain_broken: "SIGNAL", paper_opened: "PAPERBOT", paper_closed: "PAPERBOT", setup_ready: "SNIPER", paper_published: "PAPERBOT", setup_retracted: "SNIPER", strong_advice: "REGIE", advice_action: "REGIE", regie_buy: "REGIE koop", regie_sell: "REGIE verkoop", trigger_near: "TRIGGER", trigger_hit: "TRIGGER", planner_stale: "PLANNER", open_without_stop: "STOP", daily_loss_near: "RISK", live_stopped: "LIVE", recovery_pause: "LIVE", daily_digest: "DAG", weekly_report: "WEEK", test_alert: "TEST" };
const LIMIT_FIELDS = [["maxOrderEur", "#limit-maxOrderEur"], ["dailyLossEur", "#limit-dailyLossEur"], ["maxRiskEur", "#limit-maxRiskEur"], ["recoveryPauseHours", "#limit-recoveryPauseHours"]];
const LOCK_MS = 15 * 60 * 1000;
let latest = null, shadowResult = null, saving = false, locked = false, idleTimer = null;

// Bronlabels en -koppelingen komen uit lib/agents.js (agentSources/agentFlow).
// Hier staat alleen de visuele stijl; de verdeling zelf is niet hardcoded.
const BRAIN_SOURCE_STYLE = { koersen: "#38bdf8", kaarsen: "#a78bfa", boek: "#f472b6", signalen: "#fb923c", papier: "#fb7185", journaal: "#60a5fa", datapoort: "#34d399" };
const BRAIN_FALLBACK_GROUPS = [
  { id: "koersen", label: "Markt & tickers" }, { id: "kaarsen", label: "Kaarsen & techniek" }, { id: "boek", label: "Orderboek & flow" },
  { id: "signalen", label: "Externe signalen" }, { id: "papier", label: "Papier, plan & risico" }, { id: "journaal", label: "Journaal & onderzoek" }
];
const BRAIN_GATE = { id: "datapoort", label: "Datapoort & Kraken" };
const BRAIN_ORB = { x: 480, y: 252 };
const BRAIN_PALETTE = ["#a855f7", "#ec4899", "#38bdf8", "#f59e0b", "#22d3ee", "#f472b6"];
const brain = { ready: false, host: null, canvas: null, ctx: null, chips: null, info: null, curvesIn: [], curvesOut: [], particlesIn: [], particlesOut: [], motes: [], srcPulse: [], botPulse: [], orbPulse: 0, lastSource: 0, time: 0, last: 0, raf: 0, reduced: false, layoutSig: "" };
const srcY = (i, n = brain.info?.sources?.length || 7) => n <= 1 ? BRAIN_ORB.y : 46 + i * 372 / (n - 1);
const hexA = (hex, alpha) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`; };
const cubicAt = (p, t) => { const u = 1 - t; return [u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0], u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1]]; };
const quadAt = (p, t) => { const u = 1 - t; return [u * u * p[0][0] + 2 * u * t * p[1][0] + t * t * p[2][0], u * u * p[0][1] + 2 * u * t * p[1][1] + t * t * p[2][1]]; };
const botPos = (i, n = brain.info?.bots?.length || 1) => { const a = (-128 + (n <= 1 ? 128 : i * 256 / (n - 1))) * Math.PI / 180; return [BRAIN_ORB.x + Math.cos(a) * 292, BRAIN_ORB.y + Math.sin(a) * 188]; };

function buildBrainInfo(data) {
  const agents = Array.isArray(data?.agents) ? data.agents : [];
  const byId = new Map(agents.map((a) => [String(a?.id || "").toLowerCase(), a]));
  const portfolio = data?.portfolio || {}, book = data?.orderBook || {}, trades = data?.trades || {}, journal = data?.journal || {}, notif = data?.notifications || {};
  const checks = Array.isArray(data?.dataTrust?.checks) ? data.dataTrust.checks : [];
  const kraken = checks.find((row) => row.code === "cross_source") || null;
  const markets = Array.isArray(data?.markets) ? data.markets : [];
  const selectedMarket = markets.find((m) => m.symbol === data?.selected) || markets[0] || null;
  const candles = Array.isArray(data?.chart?.candles) ? data.chart.candles : [];
  const price = Number(selectedMarket?.price ?? selectedMarket?.mid ?? (candles.length ? candles[candles.length - 1].close : NaN));
  const priceLabel = Number.isFinite(price) && price > 0 ? `€${num(price, price >= 1 ? 2 : 5)}` : null;
  const chgValue = Number(selectedMarket?.change24h);
  const chg = Number.isFinite(chgValue) ? `${chgValue >= 0 ? "+" : ""}${num(chgValue, 1)}%` : null;
  const spread = Number.isFinite(Number(book.spreadPct)) ? `spread ${num(Number(book.spreadPct), 2)}%` : null;
  const btc = markets.find((m) => m.symbol === "BTC");
  const btcChange = btc && Number.isFinite(Number(btc.change24h)) ? `BTC ${Number(btc.change24h) >= 0 ? "+" : ""}${num(Number(btc.change24h), 1)}%` : null;
  const closedTrades = Number(portfolio.closedTrades) || 0;
  const journalTotal = Number(journal.total) || 0;
  const notifCount = (notif.items || []).length;
  const levels = Number(book.levels) || 0;
  const tradeCount = Number(trades.count) || 0;
  const breadth = Math.round((Number(data?.breadth) || 0) * 100);
  const trustStatus = String(data?.dataTrust?.status || "onbekend");
  const signalAgent = byId.get("signal");
  const groups = (Array.isArray(data?.agentSources) && data.agentSources.length ? data.agentSources : BRAIN_FALLBACK_GROUPS)
    .filter((g) => g && g.id).map((g, i) => ({ id: String(g.id), label: String(g.label || g.id), color: BRAIN_SOURCE_STYLE[g.id] || BRAIN_PALETTE[i % BRAIN_PALETTE.length] }));
  const detailById = {
    koersen: { detail: `${Number(data?.scanned) || markets.length || 0} munten · breedte ${breadth}%`, active: markets.length > 0 || Number(data?.scanned) > 0 },
    kaarsen: { detail: `${candles.length} 5m-kaarsen · techniek`, active: candles.length > 0 },
    boek: { detail: `${levels} niveaus · ${tradeCount} trades`, active: Boolean(book.available) || levels > 0 },
    signalen: { detail: signalAgent ? `${String(signalAgent.verdict || signalAgent.status || "wacht").replace(/_/g, " ").toLowerCase()} · webhook` : "inbox · webhook", active: Boolean(signalAgent) },
    papier: { detail: `${closedTrades} trades · ${eur(Number(portfolio.equity))}`, active: data?.ledgerReadOk !== false || portfolio.initialCash !== undefined },
    journaal: { detail: `${journalTotal} regels · ${notifCount} meldingen`, active: true }
  };
  const gate = { ...BRAIN_GATE, color: BRAIN_SOURCE_STYLE.datapoort, active: Boolean(kraken) || Boolean(data?.dataTrust),
    detail: `Kraken ${kraken ? kraken.status : "wacht"} · poort ${trustStatus}` };
  const sources = [...groups.map((g) => ({ ...g, ...(detailById[g.id] || { detail: "actief", active: true }) })), gate];
  const sourceIndex = new Map(sources.map((s, i) => [s.id, i]));
  const tokensById = {
    koersen: [priceLabel && `${data?.selected || ""} ${priceLabel}`, chg && `24u ${chg}`, btcChange, `breedte ${breadth}%`],
    kaarsen: [candles.length && `5m-kaarsen ${candles.length}`, data?.selected && `setup ${data.selected}`],
    boek: [spread, levels && `boek ${levels}`, tradeCount && `trades ${tradeCount}`],
    signalen: [signalAgent?.verdict && `signaal ${String(signalAgent.verdict).replace(/_/g, " ").toLowerCase()}`, "webhook"],
    papier: [Number.isFinite(Number(portfolio.equity)) && `papier ${eur(Number(portfolio.equity))}`, Number.isFinite(Number(portfolio.netPnl)) && `netto ${eur(Number(portfolio.netPnl))}`, closedTrades && `trades ${closedTrades}`],
    journaal: [journalTotal && `journaal ${journalTotal}×`, notifCount && `meldingen ${notifCount}`, `bronnen ${sources.length}`],
    datapoort: [kraken ? `Kraken ${kraken.status}` : "Kraken wacht", `poort ${trustStatus}`]
  };
  const fallback = ["ticker", "candle", "orderboek", "journaal"];
  const tokenGroups = sources.map((s) => { const list = [...new Set((tokensById[s.id] || []).filter(Boolean).map((t) => String(t).slice(0, 24)))]; return list.length ? list : fallback; });
  const flows = Array.isArray(data?.agentFlow) ? data.agentFlow : [];
  const flowById = new Map(flows.map((f) => [String(f?.id || "").toLowerCase(), f]));
  const defs = agents.length ? agents.map((agent) => ({ agent, flow: flowById.get(String(agent?.id || "").toLowerCase()) || {} }))
    : flows.map((flow) => ({ agent: null, flow }));
  const bots = defs.map(({ agent, flow }, index) => {
    const id = String(agent?.id || flow?.id || "").toLowerCase();
    const sourceIds = Array.isArray(flow?.sources) ? flow.sources.filter((sid) => sourceIndex.has(sid)) : [];
    return { id, label: agent?.name || flow?.name || id.toUpperCase(), color: agent?.color || flow?.color || BRAIN_PALETTE[index % BRAIN_PALETTE.length],
      online: Boolean(agent) || Boolean(flow?.id), sources: sourceIds, aff: [...new Set(sourceIds.map((sid) => sourceIndex.get(sid)))],
      status: String(agent?.verdict || agent?.status || "wacht").replace(/_/g, " ").slice(0, 18) };
  });
  const tokens = [...new Set(tokenGroups.flat())];
  const units = (Number(data?.scanned) || markets.length || 0) + candles.length + levels + tradeCount + journalTotal + notifCount + closedTrades;
  return { sources, sourceIndex, tokens, tokenGroups, units, bots, activeSources: sources.filter((s) => s.active).length,
    generatedAt: data?.now || data?.generatedAt || Date.now(), selected: data?.selected || "",
    layoutSig: `${sources.map((s) => s.id).join(",")}#${bots.map((b) => `${b.id}:${b.aff.join(".")}`).join("|")}` };
}

function initBrainParticles() {
  const srcCount = brain.info?.sources?.length || 0;
  const botList = brain.info?.bots || [];
  brain.srcPulse = Array(srcCount).fill(0);
  brain.botPulse = Array(botList.length).fill(0);
  brain.curvesIn = Array.from({ length: srcCount }, (_, s) => {
    const sy = srcY(s, srcCount);
    const dx = 182 - BRAIN_ORB.x, dy = sy - BRAIN_ORB.y, len = Math.hypot(dx, dy) || 1;
    return [[182, sy], [300, sy], [380, BRAIN_ORB.y + (sy - BRAIN_ORB.y) * 0.42], [BRAIN_ORB.x + (dx / len) * 62, BRAIN_ORB.y + (dy / len) * 62]];
  });
  brain.curvesOut = botList.map((_, b) => {
    const [bx, by] = botPos(b, botList.length);
    const dx = bx - BRAIN_ORB.x, dy = by - BRAIN_ORB.y, len = Math.hypot(dx, dy) || 1;
    const sx = BRAIN_ORB.x + (dx / len) * 58, sy = BRAIN_ORB.y + (dy / len) * 58;
    const perp = b % 2 ? 1 : -1;
    return [[sx, sy], [(sx + bx) / 2 - (dy / len) * 26 * perp, (sy + by) / 2 + (dx / len) * 26 * perp], [bx, by]];
  });
  brain.particlesIn = [];
  for (let s = 0; s < srcCount; s++) for (let j = 0; j < 3; j++) brain.particlesIn.push({ s, t: (j / 3 + s * 0.11) % 1, speed: 0.15 + ((s * 5 + j * 3) % 6) * 0.02, delay: (j * 0.35 + s * 0.07) % 0.9, token: null });
  brain.particlesOut = [];
  botList.forEach((bot, b) => {
    const aff = Array.isArray(bot.aff) ? bot.aff : [];
    if (!aff.length) return;
    for (let j = 0; j < 3; j++) brain.particlesOut.push({ b, src: aff[(b + j) % aff.length], t: (j / 3 + b * 0.09) % 1, speed: 0.42 + ((b * 3 + j) % 5) * 0.06, delay: j * 0.22 });
  });
  if (!brain.motes.length) brain.motes = Array.from({ length: 34 }, (_, i) => ({ angle: (i * 2.399) % (Math.PI * 2), radius: 84 + ((i * 47) % 150), speed: 0.35 + (i % 5) * 0.11, size: 0.7 + (i % 4) * 0.45, spin: 0.25 + (i % 3) * 0.2, color: BRAIN_PALETTE[i % BRAIN_PALETTE.length] }));
}

function ensureBrainCanvas() {
  brain.host = document.querySelector("#extra-brain");
  if (!brain.host) return false;
  if (!brain.ready) {
    brain.host.innerHTML = `<div class="brain-head"><span class="brain-live"><i></i>LIVE AI-BREIN</span><div class="brain-chips" id="brain-chips"></div></div>
      <div class="brain-scroll"><canvas id="brain-canvas" width="2000" height="1000" role="img" aria-label="Live visualisatie: de AI-kern zuigt markt, kaarsen, orderboek, signalen, papier en journaal op en verdeelt de informatie per bot."></canvas></div>
      <p class="desk-track-note">Elke lichtstreng is een echte bron uit de huidige deskdata. De kern bundelt de info en stuurt per bot alleen wat die bot nodig heeft. Alleen visualisatie: geen extra AI-aanroep en geen order.</p>`;
    brain.canvas = brain.host.querySelector("canvas");
    brain.chips = brain.host.querySelector("#brain-chips");
    brain.ctx = brain.canvas?.getContext("2d") || null;
    if (!brain.ctx) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    brain.canvas.width = 1000 * dpr; brain.canvas.height = 500 * dpr;
    brain.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    brain.reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    initBrainParticles();
    brain.layoutSig = brain.info?.layoutSig || "";
    brain.ready = true; brain.last = performance.now();
    brain.raf = requestAnimationFrame(brainFrame);
  }
  return true;
}

function updateBrain(data) {
  const info = buildBrainInfo(data);
  const changed = Boolean(brain.layoutSig) && brain.layoutSig !== info.layoutSig;
  brain.info = info;
  if (!ensureBrainCanvas() || !brain.chips) return;
  if (changed) { initBrainParticles(); brain.layoutSig = info.layoutSig; }
  const online = info.bots.filter((b) => b.online).length;
  brain.chips.innerHTML = `<span><b>${online}/${info.bots.length}</b> bots online</span><span><b>${info.activeSources}/${info.sources.length}</b> bronnen actief</span><span><b>${info.units}</b> info-eenheden</span><span>${esc(time(info.generatedAt))}</span>`;
}

function updateBrainParticles(dt) {
  brain.orbPulse = Math.max(0, brain.orbPulse - dt * 1.8);
  for (let i = 0; i < brain.srcPulse.length; i++) brain.srcPulse[i] = Math.max(0, brain.srcPulse[i] - dt * 1.7);
  for (let i = 0; i < brain.botPulse.length; i++) brain.botPulse[i] = Math.max(0, brain.botPulse[i] - dt * 1.9);
  brain.tokenCursor ||= [];
  for (const p of brain.particlesIn) {
    if (p.delay > 0) { p.delay -= dt; continue; }
    p.t += p.speed * dt;
    if (p.t >= 1) {
      p.t = 0; p.delay = 0.08 + Math.random() * 0.4; p.token = null;
      brain.orbPulse = 1; brain.srcPulse[p.s] = 1; brain.lastSource = p.s;
      const pool = brain.info?.tokenGroups?.[p.s] || brain.info?.tokens || [];
      if (pool.length) { const k = brain.tokenCursor[p.s] || 0; p.token = pool[k % pool.length]; brain.tokenCursor[p.s] = k + 1; }
    }
  }
  for (const p of brain.particlesOut) {
    if (p.delay > 0) { p.delay -= dt; continue; }
    p.t += p.speed * dt;
    if (p.t >= 1) {
      p.t = 0; p.delay = 0.12 + Math.random() * 0.35;
      const aff = brain.info?.bots?.[p.b]?.aff || [];
      if (aff.length) p.src = aff[Math.floor(Math.random() * aff.length)];
      brain.botPulse[p.b] = 1;
    }
  }
  for (const m of brain.motes) {
    m.radius -= (m.speed * 42 + brain.orbPulse * 12) * dt;
    m.angle += m.spin * dt;
    if (m.radius < 34) { m.radius = 150 + Math.random() * 100; m.angle = Math.random() * Math.PI * 2; }
  }
}

function drawBrain() {
  const ctx = brain.ctx, W = 1000, H = 500, ox = BRAIN_ORB.x, oy = BRAIN_ORB.y, now = brain.time;
  if (!ctx) return;
  ctx.setTransform(Math.min(2, window.devicePixelRatio || 1), 0, 0, Math.min(2, window.devicePixelRatio || 1), 0, 0);
  ctx.globalCompositeOperation = "source-over";
  const bg = ctx.createRadialGradient(ox, oy, 30, ox, oy, 560);
  bg.addColorStop(0, "#111c3a"); bg.addColorStop(0.52, "#080e1e"); bg.addColorStop(1, "#03060f");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(148,163,184,0.07)";
  for (let x = 20; x < W; x += 36) for (let y = 16; y < H; y += 36) ctx.fillRect(x, y, 1.4, 1.4);

  const info = brain.info || { sources: [], bots: [] };
  // Aantrekkingskracht: losse datamotes spiralen naar de kern.
  ctx.save(); ctx.globalCompositeOperation = "lighter";
  for (const m of brain.motes) {
    const x = ox + Math.cos(m.angle) * m.radius * 1.2, y = oy + Math.sin(m.angle) * m.radius * 0.82;
    const alpha = Math.max(0, Math.min(0.85, 1 - m.radius / 250));
    ctx.fillStyle = hexA(m.color, alpha * 0.8);
    ctx.beginPath(); ctx.arc(x, y, m.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  // Uitgaande lijnen van kern naar bots.
  ctx.save(); ctx.lineCap = "round";
  for (let b = 0; b < info.bots.length; b++) {
    const bot = info.bots[b] || {}; const p = brain.curvesOut[b]; if (!p) continue; const pulse = brain.botPulse[b] || 0;
    ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); ctx.quadraticCurveTo(p[1][0], p[1][1], p[2][0], p[2][1]);
    ctx.strokeStyle = hexA(bot.color || "#94a3b8", 0.12 + pulse * 0.45); ctx.lineWidth = 1 + pulse * 1.6;
    if (pulse > 0.05) { ctx.shadowColor = bot.color || "#94a3b8"; ctx.shadowBlur = 12 * pulse; } else ctx.shadowBlur = 0;
    ctx.stroke();
  }
  ctx.restore();

  // Ingaande bronlijnen naar de kern.
  ctx.save(); ctx.lineCap = "round";
  for (let s = 0; s < brain.curvesIn.length; s++) {
    const source = info.sources[s]; const p = brain.curvesIn[s]; if (!source || !p) continue; const pulse = brain.srcPulse[s] || 0;
    ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); ctx.bezierCurveTo(p[1][0], p[1][1], p[2][0], p[2][1], p[3][0], p[3][1]);
    ctx.strokeStyle = hexA(source.color, 0.2 + pulse * 0.5); ctx.lineWidth = 1.1 + pulse * 1.8;
    ctx.shadowColor = source.color; ctx.shadowBlur = 8 + pulse * 14; ctx.stroke();
  }
  ctx.restore();

  // Uitgaande datapakketten: de kern verdeelt info per bot.
  ctx.save(); ctx.globalCompositeOperation = "lighter";
  for (const p of brain.particlesOut) {
    if (p.delay > 0) continue;
    const curve = brain.curvesOut[p.b]; const color = info.sources[p.src]?.color || "#94a3b8"; if (!curve) continue;
    const tail = quadAt(curve, Math.max(0, p.t - 0.06)); const pos = quadAt(curve, p.t);
    const alpha = Math.min(1, p.t * 6) * Math.min(1, (1 - p.t) * 8);
    const grad = ctx.createLinearGradient(tail[0], tail[1], pos[0], pos[1]);
    grad.addColorStop(0, hexA(color, 0)); grad.addColorStop(1, hexA(color, 0.85 * alpha));
    ctx.strokeStyle = grad; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(tail[0], tail[1]); ctx.lineTo(pos[0], pos[1]); ctx.stroke();
    ctx.fillStyle = hexA(color, alpha); ctx.shadowColor = color; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.arc(pos[0], pos[1], 2.4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  // Ingaande datapakketten en zwevende infolabels worden opgezogen.
  ctx.save(); ctx.globalCompositeOperation = "lighter";
  for (const p of brain.particlesIn) {
    if (p.delay > 0) continue;
    const curve = brain.curvesIn[p.s]; const color = info.sources[p.s]?.color || "#94a3b8"; if (!curve) continue;
    const tail = cubicAt(curve, Math.max(0, p.t - 0.045)); const pos = cubicAt(curve, p.t);
    const alpha = Math.min(1, p.t * 7) * Math.min(1, (1 - p.t) * 6);
    const grad = ctx.createLinearGradient(tail[0], tail[1], pos[0], pos[1]);
    grad.addColorStop(0, hexA(color, 0)); grad.addColorStop(1, hexA(color, 0.9 * alpha));
    ctx.strokeStyle = grad; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(tail[0], tail[1]); ctx.lineTo(pos[0], pos[1]); ctx.stroke();
    ctx.fillStyle = hexA(color, alpha); ctx.shadowColor = color; ctx.shadowBlur = 11;
    ctx.beginPath(); ctx.arc(pos[0], pos[1], 2.2 + Math.sin(now * 7 + p.s) * 0.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  ctx.save(); ctx.textAlign = "left"; ctx.textBaseline = "middle";
  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  let labelIndex = 0;
  for (const p of brain.particlesIn) {
    if (p.delay > 0 || !p.token) continue;
    if (p.t > 0.12 && p.t < 0.78) {
      const pos = cubicAt(brain.curvesIn[p.s], p.t); const color = info.sources[p.s]?.color || "#94a3b8";
      const alpha = Math.sin(((p.t - 0.12) / 0.66) * Math.PI) * 0.95;
      ctx.fillStyle = hexA("#e2e8f0", alpha * 0.92); ctx.shadowColor = color; ctx.shadowBlur = 7;
      ctx.fillText(p.token, pos[0] + 9, pos[1] + (labelIndex++ % 2 ? 12 : -9));
    }
  }
  ctx.restore();

  // Fluwelen filamenten en draaiende ringen rond de kern.
  ctx.save(); ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < 44; i++) {
    const a0 = i * 0.164 + now * 0.22 * (i % 2 ? 1 : -1);
    const r0 = 26 + (i % 5) * 4;
    const r1 = 76 + Math.sin(now * 1.3 + i) * 18 + (i % 5) * 10;
    const x0 = ox + Math.cos(a0) * r0, y0 = oy + Math.sin(a0) * r0;
    const a1 = a0 + 0.9 + (i % 3) * 0.35, a2 = a0 - 0.7;
    ctx.beginPath(); ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(ox + Math.cos(a1) * r1, oy + Math.sin(a1) * r1, ox + Math.cos(a1 + 1.2) * r1 * 1.06, oy + Math.sin(a1 + 1.2) * r1 * 1.06, ox + Math.cos(a2) * r0 * 1.5, oy + Math.sin(a2) * r0 * 1.5);
    ctx.strokeStyle = hexA(i % 5 === 0 ? "#f5d0fe" : BRAIN_PALETTE[i % BRAIN_PALETTE.length], 0.13 + 0.09 * Math.sin(now * 1.7 + i));
    ctx.lineWidth = 0.9 + (i % 3) * 0.45; ctx.stroke();
  }
  for (let ring = 0; ring < 3; ring++) {
    const rr = 80 + ring * 20 + Math.sin(now * 1.1 + ring) * 3;
    ctx.beginPath(); ctx.arc(ox, oy, rr, now * (0.35 + ring * 0.12) + ring, now * (0.35 + ring * 0.12) + ring + 2.1 + ring * 0.5);
    ctx.strokeStyle = hexA(BRAIN_PALETTE[(ring + 2) % BRAIN_PALETTE.length], 0.24 - ring * 0.05); ctx.lineWidth = 1 + ring * 0.3; ctx.stroke();
  }
  const halo = ctx.createRadialGradient(ox, oy, 12, ox, oy, 168);
  halo.addColorStop(0, hexA("#c4b5fd", 0.42 + brain.orbPulse * 0.25)); halo.addColorStop(0.45, hexA("#8b5cf6", 0.16)); halo.addColorStop(1, "rgba(139,92,246,0)");
  ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(ox, oy, 168, 0, Math.PI * 2); ctx.fill();
  if (brain.orbPulse > 0.02) {
    ctx.strokeStyle = hexA(info.sources[brain.lastSource]?.color || "#a78bfa", brain.orbPulse * 0.6); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(ox, oy, 60 + (1 - brain.orbPulse) * 28, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();

  // De kern met ogen.
  const r = 46 + brain.orbPulse * 3;
  const core = ctx.createRadialGradient(ox - 12, oy - 14, 4, ox, oy, r + 8);
  core.addColorStop(0, "#ffffff"); core.addColorStop(0.55, "#f8fafc"); core.addColorStop(0.8, "#c7d2fe"); core.addColorStop(0.95, "#8b5cf6"); core.addColorStop(1, "#5b21b6");
  ctx.save(); ctx.shadowColor = "#a78bfa"; ctx.shadowBlur = 42 + brain.orbPulse * 30;
  ctx.fillStyle = core; ctx.beginPath(); ctx.arc(ox, oy, r + 6, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  const blink = (now % 5.4) > 5.18 ? 0.16 : 1;
  const lookY = Math.max(-2, Math.min(2, ((srcY(brain.lastSource, info.sources.length || 1) - oy) / 160) * 1.6));
  ctx.fillStyle = "#0a1020";
  for (const dx of [-15, 15]) {
    ctx.beginPath(); ctx.ellipse(ox + dx, oy - 5 + lookY, 6.2, 10.5 * blink, 0, 0, Math.PI * 2); ctx.fill();
    if (blink > 0.5) { ctx.fillStyle = "rgba(255,255,255,.85)"; ctx.beginPath(); ctx.arc(ox + dx - 2, oy - 9 + lookY, 1.7, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#0a1020"; }
  }
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = "800 12px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = "#f8fafc"; ctx.shadowColor = "#a78bfa"; ctx.shadowBlur = 12;
  ctx.fillText("AI-BREIN", ox, oy + 76); ctx.shadowBlur = 0;
  ctx.font = "500 8.5px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = "#b8c4da"; ctx.fillText("zuigt op · verdeelt per bot", ox, oy + 92);

  // Bronknooppunten links.
  for (let s = 0; s < info.sources.length; s++) {
    const source = info.sources[s]; const color = source.color || BRAIN_PALETTE[s % BRAIN_PALETTE.length]; const y = srcY(s, info.sources.length); const pulse = brain.srcPulse[s] || 0;
    ctx.save(); if (pulse > 0.05) { ctx.shadowColor = color; ctx.shadowBlur = 14 * pulse; }
    ctx.fillStyle = "rgba(7,13,27,0.88)"; ctx.strokeStyle = hexA(color, 0.42 + pulse * 0.5); ctx.lineWidth = 1.1 + pulse;
    ctx.beginPath(); ctx.roundRect(16, y - 20, 164, 40, 11); ctx.fill(); ctx.stroke(); ctx.restore();
    ctx.fillStyle = hexA(color, source.active ? 0.95 : 0.35); ctx.shadowColor = color; ctx.shadowBlur = source.active ? 8 : 0;
    ctx.beginPath(); ctx.arc(31, y, 4 + pulse * 1.6, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    ctx.textAlign = "left"; ctx.font = "700 10.8px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = "#e6edf8"; ctx.fillText(source.label || source.id || "", 43, y - 5);
    ctx.font = "500 8.2px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = "#93a5bd"; ctx.fillText(String(source.detail || "").slice(0, 31), 43, y + 9);
  }

  // Botknooppunten rond de kern.
  for (let b = 0; b < info.bots.length; b++) {
    const bot = info.bots[b]; if (!bot) continue;
    const [bx, by] = botPos(b, info.bots.length); const pulse = brain.botPulse[b] || 0; const color = bot.color || "#94a3b8";
    const scale = 1 + pulse * 0.05;
    ctx.save(); ctx.translate(bx, by); ctx.scale(scale, scale);
    if (pulse > 0.05) { ctx.shadowColor = color; ctx.shadowBlur = 18 * pulse; }
    ctx.fillStyle = "rgba(7,13,27,0.9)"; ctx.strokeStyle = hexA(color, 0.5 + pulse * 0.45); ctx.lineWidth = 1.1 + pulse * 1.6;
    ctx.beginPath(); ctx.roundRect(-64, -19, 128, 38, 11); ctx.fill(); ctx.stroke(); ctx.restore();
    ctx.save(); ctx.translate(bx, by);
    ctx.fillStyle = hexA(color, bot.online ? 0.95 : 0.4); ctx.shadowColor = color; ctx.shadowBlur = bot.online ? 7 + pulse * 10 : 0;
    ctx.beginPath(); ctx.arc(-49, 0, 3.4 + pulse * 2, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    ctx.textAlign = "left"; ctx.font = "800 10.8px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = "#f1f5f9"; ctx.fillText(bot.label, -39, -5);
    ctx.font = "600 8.2px ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = bot.online ? hexA(color, 0.95) : "#64748b"; ctx.fillText(bot.status.toUpperCase(), -39, 9);
    ctx.restore();
  }
}

function brainFrame(now) {
  brain.raf = requestAnimationFrame(brainFrame);
  const elapsed = Math.max(0.001, (now - brain.last) / 1000); brain.last = now;
  const dt = Math.min(0.05, elapsed);
  if (!brain.canvas || !brain.canvas.isConnected || brain.canvas.offsetParent === null || document.hidden) return;
  const factor = brain.reduced ? 0.45 : 1;
  brain.time += dt * factor;
  updateBrainParticles(dt * factor);
  drawBrain();
}

function alertPrefsHtml(data) {
  const prefs = data.alertPreferences || {};
  const items = [...(data.notifications?.items || [])].sort((a, b) => (b.priority || 3) - (a.priority || 3) || (b.at || 0) - (a.at || 0));
  const rows = items.slice(0, 6).map((item) => `<li class="notify-item"><span class="notify-kind">${esc(KIND_LABEL[item.kind] || "DESK")}</span><strong>${esc(item.title)}</strong><small>${esc(item.text)}</small>
    <div class="extra-row"><button type="button" data-feedback="opened" data-kind="${esc(item.kind)}" data-nid="${esc(item.id)}">Bekeken</button><button type="button" data-feedback="acted" data-kind="${esc(item.kind)}" data-nid="${esc(item.id)}">Nuttig</button><button type="button" data-feedback="dismissed" data-kind="${esc(item.kind)}" data-nid="${esc(item.id)}">Weggeklikt</button></div></li>`).join("");
  return `<div class="extra-row"><span>Stille modus ${prefs.quietEnabled ? "aan" : "uit"} · ${esc(prefs.windowLabel || "23:00–07:00")}${prefs.quietNow ? " · nu stil" : ""}</span>
      <button type="button" data-alert-toggle="quietEnabled">${prefs.quietEnabled ? "Zet stille modus uit" : "Zet stille modus aan"}</button>
      <button type="button" data-alert-toggle="quietUrgentOnly">${prefs.quietUrgentOnly ? "Alleen actie tijdens stilte: aan" : "Alleen actie tijdens stilte: uit"}</button></div>
    <p class="desk-track-note">${esc(prefs.note || "")}</p>
    ${rows ? `<ul class="extra-list">${rows}</ul>` : `<p class="desk-empty">Geen meldingen.</p>`}`;
}

function alertQualityHtml(data) {
  const q = data.alertQuality || {};
  const rows = (q.kinds || []).slice(0, 10).map((row) => `<li>${esc(KIND_LABEL[row.kind] || row.kind)}: ${row.usefulRatePct ?? "—"}% nuttig · ${row.dismissed ?? 0}× weggeklikt · ${esc(row.suggested || "te weinig data")}${row.priority > 1 ? ` · <button type="button" data-alert-mute="${esc(row.kind)}">${(data.alertPreferences?.mutedKinds || []).includes(row.kind) ? "Weer aan" : "Dempen"}</button>` : ""}</li>`).join("");
  const t = q.totals || {};
  return `<p>${t.total || 0} beoordelingen · ${t.acted || 0}× nuttig · ${t.dismissed || 0}× weggeklikt · ${pct(t.usefulRatePct)} nuttig · mislukt ${q.delivery?.deadLetters || 0}</p>
    ${rows ? `<ul class="extra-list">${rows}</ul>` : "<p>Nog geen beoordelingen van meldingen ontvangen.</p>"}
    <small>${esc(q.note || "")}</small>`;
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
  const limitItems = (limit.items || []).slice(-5).reverse();
  cards.push(`<div><strong>Live limietorderproef</strong><p>${limit.uses || 0} van ${limit.maxUses || 1} proeven gebruikt${limit.pending ? ` · open order ${esc(limit.pending.symbol || "")} @ ${num(limit.pending.price, 6)}` : ""}</p><p>${esc(limit.stats?.decisionNote || "")}</p>${limitItems.length ? `<ul class="extra-list">${limitItems.map((item) => `<li>${esc(item.symbol || "—")} ${esc(item.outcome || "")}: gemiste beweging ${pct(item.missedMovePct, 2)} · bespaard ${pct(item.savedVsAskPct, 2)}</li>`).join("")}</ul>` : ""}<small>${esc(limit.note || "")}</small></div>`);
  return `<div class="desk-card-head"><span>Leren, kosten &amp; bewaking</span><small>alleen-lezen</small></div><div class="extra-grid">${cards.map((card) => `<article class="extra-card">${card}</article>`).join("")}</div>`;
}

function safetyHtml(data) {
  const trust = data.dataTrust || {}, ev = data.expectedValue || {}, stress = data.stressTest || {}, vol = data.volatilityBrake || {};
  const evidence = data.decisionEvidence || {}, replay = data.ruleReplay || {}, actions = data.ownerActions || {}, limits = data.liveLimits || {};
  const watch = data.watchdog || {}, config = data.watchdogActions || {};
  const cards = [];
  cards.push(`<div><strong>Datapoort · broncontrole</strong><p class="${trust.status === "ok" ? "positive" : trust.status === "warn" ? "warning" : "negative"}">${String(trust.status || "onbekend").toUpperCase()} · score ${trust.score ?? "—"} · ${esc(trust.symbol || "")}</p><p>${esc(trust.summary || "")}</p>
    <ul class="extra-list">${(trust.checks || []).map((row) => `<li>${esc(row.label)}: ${esc(row.status)} — ${esc(row.detail)}</li>`).join("")}</ul>
    <p>${data.dataTrustAdvice?.blocked ? "Datapoort blokkeert nu nieuwe koopadviezen." : "Datapoort blokkeert geen koopadvies."}</p><small>${esc(trust.note || "")}</small></div>`);
  const evRows = (ev.items || []).map((row) => `<li>${esc(row.symbol || "—")} ${esc(row.advice || "")}: ${row.verdict || "onvoldoende_data"} · netto ${pct(row.netPct, 2)} (band ${pct(row.netLowPct, 2)} tot ${pct(row.netHighPct, 2)}) · ${eur(row.netEur)} · ${row.sample || 0} metingen</li>`).join("");
  cards.push(`<div><strong>Verwachtingswaarde na kosten</strong><p>${esc(ev.summary || "")}</p>${evRows ? `<ul class="extra-list">${evRows}</ul>` : "<p>Geen koopadviezen om te wegen.</p>"}<p>Kosten ${pct(ev.costPct, 2)} · inzet ${eur(ev.allocationEur)}</p><small>${esc(ev.note || "")}</small></div>`);
  const stressRows = (stress.scenarios || []).map((row) => `<li>${esc(row.label)}: verlies ${eur(row.lossEur)} (${pct(row.lossPct, 2)}) — ${esc(row.detail || "")}</li>`).join("");
  cards.push(`<div><strong>Stresstest open positie</strong>${stress.available ? `<p>${esc(stress.symbol || "")} · geplande stop ${eur(stress.plannedStopLossEur)} · ergste scenario ${eur(stress.worstLossEur)}</p><ul class="extra-list">${stressRows}</ul>` : `<p>${esc(stress.note || "Geen open positie.")}</p>`}<small>${esc(stress.note || "")}</small></div>`);
  const volItems = (vol.items || []).slice(0, 5).map((item) => `<li>${time(item.at)}: ${(item.reasons || []).map(esc).join(", ") || "—"} · ${esc(item.outcome || item.verdict || "waargenomen")}</li>`).join("");
  cards.push(`<div><strong>Volatiliteitsrem</strong><p>${vol.spikes || 0} sprongen · ${vol.wouldBlocked || 0}× zou geblokkeerd hebben · voorkomen ${vol.avoided || 0} · gemist ${vol.missed || 0}</p><p>Laatste: ${esc((vol.lastReasons || []).join(", ") || "geen")}</p><p>${vol.liveEnabled ? "Live rem staat AAN." : "Papierproef; live blokkeert nog niet (LIVE_VOLATILITY_BRAKE=1)."}</p>${volItems ? `<ul class="extra-list">${volItems}</ul>` : ""}<small>${esc(vol.note || "")}</small></div>`);
  const replayRows = (replay.items || []).map((row) => `<li>${esc(row.label)}: ${eur(row.baselineNet)} → ${eur(row.alternativeNet)} · verschil ${eur(row.deltaNet)} (${pct(row.deltaPct, 2)}) · ${row.n} trades</li>`).join("");
  cards.push(`<div><strong>Beslisbewijs en regelwijziging doorrekenen</strong><p>${evidence.count || 0} vastgelegde trades (${evidence.paper || 0} papier, ${evidence.live || 0} live) · laatste ${time(evidence.lastAt)}</p>${replayRows ? `<ul class="extra-list">${replayRows}</ul>` : "<p>Nog geen trades om na te rekenen.</p>"}<small>${esc(evidence.note || "")}</small></div>`);
  const ownerRows = (actions.items || []).slice(0, 10).map((row) => `<li>${time(row.at)} · ${esc(row.action)} · ${row.ok ? "ok" : "mislukt"}${row.detail ? ` — ${esc(row.detail)}` : ""} · ${esc(row.origin || "onbekend")}</li>`).join("");
  cards.push(`<div><strong>Eigenaarsacties · logboek</strong><p>${actions.total || 0} acties vastgelegd.</p>${ownerRows ? `<ul class="extra-list">${ownerRows}</ul>` : "<p>Nog geen eigenaarsacties.</p>"}<small>${esc(actions.note || "")}</small></div>`);
  const limitRows = Object.entries(limits).map(([key, value]) => `<li>${esc(key)}: ${esc(value)}</li>`).join("");
  cards.push(`<div><strong>Eigen live-grenzen</strong>${limitRows ? `<ul class="extra-list">${limitRows}</ul>` : "<p>Geen eigen override; omgevingsinstellingen gelden.</p>"}<p>Buitenwacht-acties: ${config.enabled || watch.actionsEnabled ? "AAN" : "uit (alleen controle)"}${config.exitAfterMs ? ` · nooduitstap na ${Math.round(config.exitAfterMs / 60000)} min` : ""}</p></div>`);
  return `<div class="desk-card-head"><span>Datapoort, stress, bewijs &amp; eigen regels</span><small>alleen-lezen</small></div><div class="extra-grid">${cards.map((card) => `<article class="extra-card">${card}</article>`).join("")}</div>`;
}

function learningHtml(data) {
  const board = data.leaderboard || {}, report = data.weeklyReport || {}, quality = data.alertQuality || {};
  const ranking = (board.ranking || []).map((row) => `<li>${row.rank}. ${esc(row.name)} (${esc(row.kind)}): ${pct(row.roiPct, 2)} · ${eur(row.netPnl)} · ${row.trades} trades · ${esc(row.verdict || "")}${isNum(row.stressRoiPct) ? ` · na extra kosten ${pct(row.stressRoiPct, 2)} (${esc(row.stressVerdict || "")})` : ""}${isNum(row.vsBtcPct) ? ` · vs BTC ${pct(row.vsBtcPct, 2)}` : ""}</li>`).join("");
  const benches = board.benchmarks || {};
  const validation = board.validation || {}, fair = board.fairComparison || data.fairComparison || {};
  const validationRows = (validation.items || []).map((row) => `<li><strong>${esc(row.name)}</strong>: ${esc(row.verdict || "nog niet")} · ${row.trades} trades · na extra kosten ${pct(row.stressRoiPct, 2)}${row.rulesFrozen ? " · regels vastgezet" : " · regels niet vast"}${row.reasons?.length ? `<br><small>${esc(row.reasons.join(" "))}</small>` : ""}${row.attention?.length ? `<br><small>Aandacht: ${esc(row.attention.join(" "))}</small>` : ""}</li>`).join("");
  const fairHtml = fair.note ? `<p><strong>Eerlijke vergelijking</strong> ${esc(fair.note)}</p><p><small>${esc(fair.timing?.note || "")} ${esc(fair.advice?.note || "")}</small></p>` : "";
  const sections = (report.sections || []).map((section) => `<p><strong>${esc(section.title)}</strong></p><ul class="extra-list">${(section.lines || []).map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`).join("");
  return `<div class="desk-card-head"><span>Eerlijke ranglijst, weekrapport &amp; meldingskwaliteit</span><small>alleen-lezen</small></div><div class="extra-grid">
    <article class="extra-card"><strong>Eerlijke ranglijst</strong><p>Contant ${pct(benches.cashPct, 2)} · BTC ${pct(benches.btcPct, 2)} · mandje ${pct(benches.basketPct, 2)}</p>${ranking ? `<ul class="extra-list">${ranking}</ul>` : "<p>Nog geen strategieën om te rangschikken.</p>"}<p><strong>Vooraf vastgelegde hoofdtoets</strong> ${esc(validation.primaryTest?.hypothesis || "nog niet vastgelegd")}</p>${validationRows ? `<ul class="extra-list">${validationRows}</ul>` : "<p>Nog geen paperbot- of REGIE-resultaat.</p>"}${fairHtml}<small>${esc(validation.note || board.note || "")}</small></article>
    <article class="extra-card"><strong>${esc(report.title || "Weekrapport")}</strong><p>${esc(report.text || "")}</p>${sections}<p><strong>Volgende proef:</strong> ${esc(report.experiment || "")}</p><small>${esc(report.note || "")}</small></article>
    <article class="extra-card"><strong>Meldingskwaliteit</strong>${alertQualityHtml(data)}</article>
  </div>`;
}

function adviceExtraHtml(data) {
  const ev = data.expectedValue || {}, sens = data.adviceSensitivity || {}, life = data.adviceLifecycle || {};
  const evRows = (ev.items || []).map((row) => `<li><strong>${esc(row.symbol || "—")}</strong> ${esc(row.advice || "")}: ${esc(row.verdict || "onvoldoende_data")} · netto ${pct(row.netPct, 2)} · band ${pct(row.netLowPct, 2)} tot ${pct(row.netHighPct, 2)} · ${eur(row.netEur)} · ${row.sample || 0} metingen</li>`).join("");
  const sensRows = (sens.items || []).map((row) => `<li>${esc(row.label)}: ${esc(row.before || "—")} → ${esc(row.after || "—")}${row.changed ? " (verandert)" : " (gelijk)"}${row.error ? ` — ${esc(row.error)}` : ""}</li>`).join("");
  const lifeRows = (life.items || []).map((row) => `<li><strong>${esc(row.symbol || "—")}</strong> ${esc(row.side || "")} ${esc(row.advice || "")}: ${esc(row.outcome || "")}${row.blocker ? ` · blokkade ${esc(row.blocker)}` : ""}${isNum(row.linkedNet) ? ` · netto ${eur(row.linkedNet)}` : ""}<ul class="extra-list">${(row.steps || []).map((step) => `<li>${esc(step.label)}: ${esc(step.status)} — ${esc(step.detail || "")}</li>`).join("")}</ul></li>`).join("");
  const conv = life.conversion || {};
  return `<section class="desk-card desk-extra-card"><div class="desk-card-head"><span>Advieslevenscyclus &amp; verwachtingswaarde</span><small>alleen-lezen</small></div><div class="extra-grid">
    <article class="extra-card"><strong>Advieslevenscyclus</strong><p>${esc(life.summary || "")} · ${conv.advicePoints || 0} adviespunten · ${conv.linkedTrades || 0} gekoppelde papertrades (${pct(conv.conversionPct, 1)})</p>${lifeRows ? `<ul class="extra-list">${lifeRows}</ul>` : "<p>Geen actieve adviezen.</p>"}<small>${esc(life.note || "")}</small></article>
    <article class="extra-card"><strong>Verwachtingswaarde per advies na kosten</strong><p>${esc(ev.summary || "")}</p>${evRows ? `<ul class="extra-list">${evRows}</ul>` : "<p>Geen koopadviezen om te wegen.</p>"}<small>${esc(ev.note || "")}</small></article>
    <article class="extra-card"><strong>Gevoeligheidsanalyse per advies</strong>${sensRows ? `<ul class="extra-list">${sensRows}</ul>` : "<p>Geen invoer om te variëren.</p>"}<small>${esc(sens.note || "")}</small></article>
  </div></section>`;
}

function fillLimitInputs(force = false) {
  const limits = latest?.liveLimits || {};
  for (const [key, selector] of LIMIT_FIELDS) {
    const input = document.querySelector(selector);
    if (!input) continue;
    if (!force && document.activeElement === input) continue;
    input.value = isNum(limits[key]) ? String(limits[key]) : "";
  }
}

function render() {
  if (!latest) return;
  const set = (selector, html) => { const box = document.querySelector(selector); if (box) box.innerHTML = html; };
  set("#extra-alert-prefs", alertPrefsHtml(latest));
  set("#extra-insights", insightsHtml(latest));
  set("#extra-safety", safetyHtml(latest));
  set("#extra-learning", learningHtml(latest));
  set("#advice-extra", adviceExtraHtml(latest));
  fillLimitInputs();
  updateBrain(latest);
}

async function postMode(payload) {
  const response = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload) });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function togglePreference(key) {
  if (saving || !latest?.alertPreferences) return;
  saving = true;
  const current = latest.alertPreferences;
  const { response, data } = await postMode({ action: "alert_preferences", preferences: { [key]: key === "quietEnabled" ? !current.quietEnabled : !current.quietUrgentOnly } });
  if (response.ok && data.action) {
    const { type, changed, ...prefs } = data.action;
    latest.alertPreferences = { ...current, ...prefs };
    render();
  }
  saving = false;
}

async function toggleMute(kind) {
  if (saving || !kind || !latest?.alertPreferences) return;
  saving = true;
  const current = latest.alertPreferences;
  const muted = new Set(current.mutedKinds || []);
  if (muted.has(kind)) muted.delete(kind); else muted.add(kind);
  const { response, data } = await postMode({ action: "alert_preferences", preferences: { mutedKinds: [...muted] } });
  if (response.ok && data.action) {
    const { type, changed, ...prefs } = data.action;
    latest.alertPreferences = { ...current, ...prefs };
    render();
  }
  saving = false;
}

async function sendFeedback(kind, feedback, notificationId = null) {
  if (!kind || !feedback || saving) return;
  saving = true;
  const { response, data } = await postMode({ action: "notification_feedback", kind, feedback, notificationId });
  if (response.ok && data.alertQuality) latest.alertQuality = { ...(latest.alertQuality || {}), ...data.alertQuality };
  saving = false;
  render();
}

async function saveLimits(reset = false) {
  const status = document.querySelector("#live-limits-status");
  const phrase = window.prompt(`Typ GRENZEN WIJZIGEN om ${reset ? "terug naar de standaardgrenzen te gaan" : "de eigen live-grenzen op te slaan"}:`);
  if (String(phrase || "").trim().toUpperCase() !== "GRENZEN WIJZIGEN") {
    if (status) status.textContent = "Geannuleerd: typ GRENZEN WIJZIGEN precies over.";
    return;
  }
  const payload = { action: "live_limits", phrase: "GRENZEN WIJZIGEN", ...(reset ? { reset: true } : {}) };
  if (!reset) {
    for (const [key, selector] of LIMIT_FIELDS) {
      const raw = document.querySelector(selector)?.value?.trim() || "";
      if (raw !== "") payload[key] = raw;
    }
  }
  if (status) status.textContent = "Bezig…";
  try {
    const { response, data } = await postMode(payload);
    if (!response.ok) {
      const rejected = (data.rejected || []).map((row) => `${row.key}: ${row.reason}`).join(", ");
      throw Error(rejected || data.message || data.error || "Grenzen opslaan mislukt.");
    }
    latest.liveLimits = data.action?.limits || {};
    latest.ownerActions = data.ownerActions || latest.ownerActions;
    fillLimitInputs(true);
    render();
    const rejected = (data.action?.rejected || []).map((row) => `${row.key}: ${row.reason}`).join(", ");
    if (status) status.textContent = data.action?.changed ? `Grenzen opgeslagen.${rejected ? ` Genegeerd: ${rejected}.` : ""}` : "Geen wijziging.";
  } catch (error) { if (status) status.textContent = error.message; }
}

function lockNow() {
  if (locked) return;
  locked = true;
  clearTimeout(idleTimer);
  if (document.querySelector("#screen-lock")) return;
  const overlay = document.createElement("div");
  overlay.id = "screen-lock";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Scherm vergrendeld");
  overlay.innerHTML = `<div class="lock-box"><strong>Scherm vergrendeld</strong><p>15 minuten geen activiteit. Voer je wachtwoord opnieuw in om verder te gaan. De browser-login zelf verloopt niet.</p>
    <input type="password" id="lock-password" autocomplete="current-password" /><p id="lock-error" role="alert"></p><button type="button" id="lock-unlock">Ontgrendelen</button></div>`;
  document.body.appendChild(overlay);
  document.querySelector("#lock-password")?.focus();
}

function armLock() {
  if (locked) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(lockNow, LOCK_MS);
}

async function unlockScreen() {
  const input = document.querySelector("#lock-password");
  const errorBox = document.querySelector("#lock-error");
  const password = input?.value || "";
  if (!password) { if (errorBox) errorBox.textContent = "Vul je wachtwoord in."; return; }
  try {
    const { response, data } = await postMode({ action: "unlock", password });
    if (!response.ok || data.action?.ok !== true) { if (errorBox) errorBox.textContent = "Onjuist wachtwoord."; return; }
    document.querySelector("#screen-lock")?.remove();
    locked = false;
    armLock();
  } catch { if (errorBox) errorBox.textContent = "Ontgrendelen mislukt; probeer opnieuw."; }
}

export function renderExtraUi(data) {
  latest = data;
  render();
}

document.addEventListener("click", async (event) => {
  const toggle = event.target.closest?.("[data-alert-toggle]");
  if (toggle) return togglePreference(toggle.dataset.alertToggle);
  const mute = event.target.closest?.("[data-alert-mute]");
  if (mute) return toggleMute(mute.dataset.alertMute);
  const feedback = event.target.closest?.("[data-feedback]");
  if (feedback) return sendFeedback(feedback.dataset.kind, feedback.dataset.feedback, feedback.dataset.nid || null);
  if (event.target.closest?.("#live-limits-save")) return saveLimits(false);
  if (event.target.closest?.("#live-limits-reset")) return saveLimits(true);
  if (event.target.closest?.("#lock-unlock")) return unlockScreen();
  if (event.target.closest?.("#desk-notify-read")) {
    const items = [...(latest?.notifications?.items || [])].slice(0, 5);
    for (const item of items) await sendFeedback(item.kind, "dismissed", item.id || null);
    return;
  }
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

document.addEventListener("keydown", (event) => { if (event.key === "Enter" && event.target?.id === "lock-password") unlockScreen(); });
for (const name of ["mousedown", "keydown", "touchstart", "scroll", "mousemove"]) document.addEventListener(name, armLock, { passive: true });
armLock();
window.addEventListener("desk:render", () => render());
