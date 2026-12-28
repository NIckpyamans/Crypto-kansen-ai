// Live AI desk view: market strip, chart, paper portfolio, ten bots, order
// book, trades, bot log and bottom tabs. This module only reads /api/desk and
// never places an order or changes the paper register.
import { renderShadowPortfolios } from "./shadow-ui.js";
import { renderBotViews } from "./bots-ui.js";
import { renderInsights } from "./insights-ui.js";
import { renderDeskExtras } from "./desk-extra-ui.js";
import { renderExtraUi } from "./extra-ui.js";
import { renderNextUiTop, renderNextUiMain, renderNextUiAdvice, renderDeskNow } from "./next-ui.js";
const eur2 = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const eurSigned = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctSigned = new Intl.NumberFormat("nl-NL", { signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctPlain = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clockFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const shortTimeFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit", hour12: false });
const shortDateFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const bigNumber = new Intl.NumberFormat("nl-NL", { notation: "compact", maximumFractionDigits: 1 });

const $ = (selector) => document.querySelector(selector);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const PREFS_KEY = "crypto-kansen-desk-v1", SEEN_KEY = "crypto-kansen-notify-seen", BROWSER_KEY = "crypto-kansen-notify-browser";
const TABS = new Set(["positions", "risk", "trades", "reviews", "cashflow"]);
const HORIZONS = new Set(["15m", "1h", "4h", "24h", "7d"]);
function readPrefs() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") || {}; } catch { /* geen browseropslag */ }
  const query = new URLSearchParams(location.search);
  const pick = (key) => query.has(key) ? query.get(key) : saved[key];
  const symbol = String(pick("symbol") || "").toUpperCase();
  const tab = pick("tab"), horizon = pick("horizon");
  return { symbol: /^[A-Z0-9]{2,15}$/.test(symbol) ? symbol : null, bot: typeof pick("bot") === "string" ? pick("bot") : null,
    tab: TABS.has(tab) ? tab : "positions", horizon: HORIZONS.has(horizon) ? horizon : "1h",
    log: typeof pick("log") === "string" ? pick("log") : "all" };
}
const initialPrefs = readPrefs();
const state = { data: null, symbol: initialPrefs.symbol, selectedAgent: initialPrefs.bot, agentTouched: Boolean(initialPrefs.bot),
  tab: initialPrefs.tab, loading: false, lastSuccess: 0, error: null, logFilter: initialPrefs.log,
  trackHorizon: initialPrefs.horizon, selfcheck: null, selfcheckError: null,
  dossierStatus: "all", dossierGap: "all", stale: false, retryCount: 0 };
function savePrefs() {
  const prefs = { symbol: state.symbol, bot: state.agentTouched ? state.selectedAgent : null, tab: state.tab, horizon: state.trackHorizon, log: state.logFilter };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* geen browseropslag */ }
  const params = new URLSearchParams(location.search);
  for (const key of ["symbol", "bot", "tab", "horizon", "log"]) params.delete(key);
  if (prefs.symbol) params.set("symbol", prefs.symbol);
  if (prefs.bot) params.set("bot", prefs.bot);
  if (prefs.tab !== "positions") params.set("tab", prefs.tab);
  if (prefs.horizon !== "1h") params.set("horizon", prefs.horizon);
  if (prefs.log !== "all") params.set("log", prefs.log);
  const next = `${location.pathname}${params.toString() ? `?${params}` : ""}${location.hash}`;
  try { history.replaceState(null, "", next); } catch { /* geen URL-wijziging */ }
}
function readStoredNumber(key) { try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; } }
function storeNumber(key, value) { try { localStorage.setItem(key, String(value)); } catch { /* geen browseropslag */ } }

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function toneClass(tone) { return tone === "positive" || tone === "negative" || tone === "warning" ? tone : ""; }
function dotClass(tone) { return tone === "positive" ? "pos" : tone === "negative" ? "neg" : tone === "warning" ? "warn" : ""; }
function fmtEur(value) { return isNum(value) ? eur2.format(value) : "—"; }
function fmtEurSigned(value) { return isNum(value) ? eurSigned.format(value) : "—"; }
function fmtPct(value, sign = false) { return isNum(value) ? `${(sign ? pctSigned : pctPlain).format(value)}%` : "—"; }
function fmtNum(value, digits = 2) { return isNum(value) ? new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) : "—"; }
function fmtPrice(value) {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8;
  return new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(value);
}
function fmtSize(value) {
  if (!isNum(value)) return "—";
  if (value >= 100000) return bigNumber.format(value);
  return new Intl.NumberFormat("nl-NL", { minimumFractionDigits: value < 1 ? 2 : 0, maximumFractionDigits: value >= 100 ? 2 : value >= 1 ? 4 : 6 }).format(value);
}
function fmtCompact(value) {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `€${fmtNum(value / 1e9, 2)} mld`;
  if (abs >= 1e6) return `€${fmtNum(value / 1e6, 1)} mln`;
  if (abs >= 1000) return `€${fmtNum(value / 1000, 1)}k`;
  return fmtEur(value);
}
function fmtClockTime(at) { const ms = typeof at === "number" ? at : Date.parse(at); return isNum(ms) ? clockFmt.format(new Date(ms)) : "—"; }
function fmtShortTime(at) { return isNum(at) ? shortTimeFmt.format(new Date(at)) : "—"; }
function fmtShortDate(at) { return isNum(at) ? shortDateFmt.format(new Date(at)) : "—"; }
function fmtBytes(value) {
  if (!isNum(value)) return "—";
  return value >= 1e6 ? `${fmtNum(value / 1e6, 1)} MB` : value >= 1e3 ? `${fmtNum(value / 1e3, 1)} kB` : `${Math.round(value)} B`;
}
function linkSymbols(text) {
  const raw = String(text ?? ""), re = /\b([A-Z0-9]{2,15})\/EUR\b/g;
  let out = "", last = 0, match;
  while ((match = re.exec(raw))) {
    out += escapeHtml(raw.slice(last, match.index));
    const symbol = match[1];
    out += `<button type="button" class="sym-link${symbol === state.symbol ? " current" : ""}" data-symbol="${escapeHtml(symbol)}">${escapeHtml(symbol)}/EUR</button>`;
    last = re.lastIndex;
  }
  return out + escapeHtml(raw.slice(last));
}
const plannerLabels = { healthy: "op schema", rebuilding: "herbouwt de zes controles", late: "te laat", stopped: "gestopt", no_delivery: "nog geen oproepen" };
const plannerLabel = (planner) => plannerLabels[planner?.verdict] || "onbekend";
const plannerNote = (planner) => isNum(planner?.lastAt) ? `laatste oproep ${Math.max(0, Math.round((Date.now() - planner.lastAt) / 60000))} min geleden` : "nog geen vertrouwde oproep";

function sparkSvg(points, width = 62, height = 22) {
  const values = (Array.isArray(points) ? points : []).filter(isNum);
  if (values.length < 2) return '<span class="spark-empty">—</span>';
  const low = Math.min(...values), high = Math.max(...values), range = Math.max(high - low, Math.abs(high) * 0.0001, 1e-9);
  const coords = values.map((value, index) => `${((index / (values.length - 1)) * width).toFixed(1)},${(height - 2 - ((value - low) / range) * (height - 4)).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= values[0];
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true"><polyline fill="none" stroke="${up ? "#4ade80" : "#fb7185"}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" points="${coords}"/></svg>`;
}

function renderMarkets(data) {
  $("#desk-markets").innerHTML = (data.markets || []).map((market) => {
    const up = isNum(market.change24h) && market.change24h >= 0;
    return `<button type="button" class="mkt${market.selected ? " selected" : ""}" data-symbol="${escapeHtml(market.symbol)}" aria-pressed="${market.selected ? "true" : "false"}">
      <span class="mkt-icon" aria-hidden="true">${escapeHtml(String(market.symbol).slice(0, 1))}</span>
      <span class="mkt-symbol"><strong>${escapeHtml(market.symbol)}/EUR</strong><small>${market.selected ? "TRACKING" : "EUR-markt"}</small></span>
      <span class="mkt-spark">${sparkSvg(market.sparkline)}</span>
      <span class="mkt-side"><strong>€${fmtPrice(market.price)}</strong><small class="${up ? "positive" : "negative"}">${fmtPct(market.change24h, true)}</small></span>
    </button>`;
  }).join("");
}

function renderHeader(data) {
  const market = (data.markets || []).find((row) => row.symbol === data.selected) || {};
  const last = data.chart?.candles?.at(-1);
  $("#desk-pair").textContent = `${data.selected}/EUR`;
  $("#desk-price").textContent = `€${fmtPrice(market.price ?? market.mid)}`;
  $("#desk-ohlc").innerHTML = last
    ? `<span>O</span> ${fmtPrice(last.open)} <span>H</span> ${fmtPrice(last.high)} <span>L</span> ${fmtPrice(last.low)} <span>C</span> ${fmtPrice(last.close)}`
    : "";
}

function linePath(series, xAt, yAt) {
  let path = "", started = false;
  (series || []).forEach((value, index) => {
    if (!isNum(value)) return;
    path += `${started ? "L" : "M"}${xAt(index).toFixed(1)} ${yAt(value).toFixed(1)}`;
    started = true;
  });
  return path;
}

function renderChart(data) {
  const target = $("#desk-chart");
  const chart = data.chart || {};
  const candles = (chart.candles || []).filter((c) => [c.timestamp, c.open, c.high, c.low, c.close].every(isNum));
  if (!candles.length) { target.innerHTML = '<p class="chart-empty">Geen koerskaarten beschikbaar voor deze markt.</p>'; return; }
  const width = 900, height = 360, left = 10, right = 78, top = 16, bottom = 24, volHeight = 44, gap = 10;
  const priceBottom = height - bottom - volHeight - gap;
  const plotHeight = priceBottom - top;
  const plotWidth = width - left - right;
  const prices = candles.flatMap((candle) => [candle.low, candle.high]);
  for (const series of [chart.ema20, chart.ema50]) for (const value of series || []) if (isNum(value)) prices.push(value);
  const low = Math.min(...prices), high = Math.max(...prices), range = Math.max(high - low, Math.abs(high) * 0.002, 1e-9);
  const yAt = (value) => top + plotHeight - ((value - low) / range) * plotHeight;
  const step = plotWidth / candles.length;
  const xAt = (index) => left + (index + 0.5) * step;
  const bodyWidth = Math.max(2, Math.min(9, step * 0.62));
  const maxVolume = Math.max(...candles.map((candle) => isNum(candle.volume) ? candle.volume : 0), 1);
  let grid = "";
  for (let index = 0; index < 5; index++) {
    const value = low + (range * index) / 4, y = yAt(value);
    grid += `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y}" y2="${y}"/><text class="chart-axis" x="${width - right + 6}" y="${y + 3}">€${fmtPrice(value)}</text>`;
  }
  let timeLabels = "";
  for (const index of [...new Set([0, Math.floor(candles.length / 3), Math.floor((2 * candles.length) / 3), candles.length - 1])]) {
    const anchor = index === 0 ? "start" : index === candles.length - 1 ? "end" : "middle";
    const x = Math.min(width - right, Math.max(left, xAt(index)));
    timeLabels += `<text class="chart-axis" x="${x.toFixed(1)}" y="${height - 7}" text-anchor="${anchor}">${fmtShortTime(candles[index].timestamp)}</text>`;
  }
  const volumeBars = candles.map((candle, index) => {
    const barHeight = Math.max(1, ((isNum(candle.volume) ? candle.volume : 0) / maxVolume) * (volHeight - 4));
    return `<rect x="${(xAt(index) - bodyWidth / 2).toFixed(1)}" y="${(height - bottom - barHeight).toFixed(1)}" width="${bodyWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="1" fill="${candle.close >= candle.open ? "#4ade80" : "#fb7185"}" opacity=".4"/>`;
  }).join("");
  const bars = candles.map((candle, index) => {
    const x = xAt(index), up = candle.close >= candle.open, color = up ? "#4ade80" : "#fb7185";
    const bodyTop = Math.min(yAt(candle.open), yAt(candle.close)), bodyHeight = Math.max(1.4, Math.abs(yAt(candle.open) - yAt(candle.close)));
    return `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yAt(candle.high).toFixed(1)}" y2="${yAt(candle.low).toFixed(1)}" stroke="${color}" stroke-width="1"/><rect x="${(x - bodyWidth / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bodyWidth.toFixed(1)}" height="${bodyHeight.toFixed(1)}" fill="${color}" rx=".8"/>`;
  }).join("");
  const ema20Path = linePath(chart.ema20, xAt, yAt), ema50Path = linePath(chart.ema50, xAt, yAt);
  const market = (data.markets || []).find((row) => row.symbol === chart.symbol) || {};
  const currentPrice = isNum(market.mid) ? market.mid : candles[candles.length - 1].close;
  const currentY = yAt(currentPrice);
  const pickIndex = state.chartPick?.symbol === chart.symbol ? candles.findIndex((candle) => candle.timestamp === state.chartPick.timestamp) : -1;
  const pickLine = pickIndex >= 0 ? `<line class="chart-pick" x1="${xAt(pickIndex).toFixed(1)}" x2="${xAt(pickIndex).toFixed(1)}" y1="${top}" y2="${priceBottom.toFixed(1)}"/>` : "";
  state.chartGeom = { candles, left, step, width, symbol: chart.symbol };
  const spot = data.spotlight;
  let bubble = "";
  if (spot) {
    const clipped = (`${spot.name} · ${spot.headline}`).length > 48 ? `${`${spot.name} · ${spot.headline}`.slice(0, 47)}…` : `${spot.name} · ${spot.headline}`;
    const bubbleWidth = Math.min(390, 30 + clipped.length * 5.6), bubbleX = width - right - bubbleWidth - 6, bubbleY = top + 2;
    bubble = `<g><rect x="${bubbleX.toFixed(1)}" y="${bubbleY}" width="${bubbleWidth.toFixed(1)}" height="24" rx="12" fill="#0a111d" stroke="${escapeHtml(spot.color)}" stroke-opacity=".7"/><circle class="desk-pulse" cx="${(bubbleX + 13).toFixed(1)}" cy="${bubbleY + 12}" r="5" fill="${escapeHtml(spot.color)}"/><text x="${(bubbleX + 24).toFixed(1)}" y="${bubbleY + 16}" fill="#e7edf7" font-size="11" font-weight="700">${escapeHtml(clipped)}</text></g>`;
    bubble += `<circle class="desk-pulse" cx="${xAt(candles.length - 1).toFixed(1)}" cy="${yAt(candles[candles.length - 1].close).toFixed(1)}" r="4.5" fill="${escapeHtml(spot.color)}" stroke="#08101c" stroke-width="2"/>`;
  }
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(chart.symbol)} live 5-minutenkaarsen met EMA 20 en EMA 50">
    <title>${escapeHtml(chart.symbol)} · live 5m-kaarsen</title>${grid}
    <line class="chart-sep" x1="${left}" x2="${width - right}" y1="${priceBottom + gap / 2}" y2="${priceBottom + gap / 2}"/>
    ${volumeBars}${bars}
    <path d="${ema20Path}" fill="none" stroke="#38bdf8" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${ema50Path}" fill="none" stroke="#f5c451" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="chart-price" x1="${left}" x2="${width - right}" y1="${currentY.toFixed(1)}" y2="${currentY.toFixed(1)}"/>
    <rect x="${width - right + 2}" y="${(currentY - 9).toFixed(1)}" width="72" height="18" rx="4" fill="#f5c451"/>
    <text x="${width - right + 38}" y="${(currentY + 3).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="800" fill="#1a1305">€${fmtPrice(currentPrice)}</text>
    ${pickLine}${timeLabels}${bubble}
  </svg>`;
}

function renderChartReadout() {
  const target = $("#desk-chart-readout");
  if (!target) return;
  const pick = state.chartPick;
  const candle = pick ? (state.chartGeom?.candles || []).find((item) => item.timestamp === pick.timestamp) : null;
  if (!candle || !state.chartGeom || state.chartGeom.symbol !== pick.symbol) {
    target.textContent = "Tik op de grafiek om een candle te lezen.";
    return;
  }
  const volume = isNum(candle.volume) ? ` · volume ${Number(candle.volume).toLocaleString("nl-NL", { maximumFractionDigits: 0 })}` : "";
  target.textContent = `${fmtShortTime(candle.timestamp)} · open €${fmtPrice(candle.open)} · hoog €${fmtPrice(candle.high)} · laag €${fmtPrice(candle.low)} · slot €${fmtPrice(candle.close)}${volume}`;
}

function pickChartCandle(clientX) {
  const geom = state.chartGeom, svg = $("#desk-chart svg");
  if (!geom || !geom.candles.length || !svg) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const x = ((clientX - rect.left) / rect.width) * geom.width;
  const index = Math.max(0, Math.min(geom.candles.length - 1, Math.floor((x - geom.left) / geom.step)));
  const candle = geom.candles[index];
  if (!candle || !state.data) return;
  state.chartPick = { symbol: geom.symbol, timestamp: candle.timestamp };
  renderChart(state.data);
  renderChartReadout();
}

function renderEquityChart(curve) {
  const target = $("#desk-equity-chart");
  const points = (Array.isArray(curve) ? curve : []).filter((point) => isNum(point.at) && isNum(point.value));
  if (points.length < 2) { target.innerHTML = ""; return; }
  const width = 210, height = 112, left = 8, right = 8, top = 10, bottom = 12;
  const values = points.map((point) => point.value);
  let low = Math.min(...values), high = Math.max(...values);
  if (high - low < 0.01) { high += 0.005; low -= 0.005; }
  const range = high - low;
  const xAt = (index) => left + (index / (points.length - 1)) * (width - left - right);
  const yAt = (value) => top + (height - top - bottom) * (1 - (value - low) / range);
  const path = points.map((point, index) => `${index ? "L" : "M"}${xAt(index).toFixed(1)} ${yAt(point.value).toFixed(1)}`).join(" ");
  const area = `${path} L${xAt(points.length - 1).toFixed(1)} ${height - bottom} L${left} ${height - bottom} Z`;
  const last = points[points.length - 1];
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Vermogenscurve van de fictieve proef"><defs><linearGradient id="deskEquityFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4ade80" stop-opacity=".35"/><stop offset="1" stop-color="#4ade80" stop-opacity="0"/></linearGradient></defs><line class="chart-grid" x1="${left}" x2="${width - right}" y1="${yAt(high).toFixed(1)}" y2="${yAt(high).toFixed(1)}"/><line class="chart-grid" x1="${left}" x2="${width - right}" y1="${yAt(low).toFixed(1)}" y2="${yAt(low).toFixed(1)}"/><path d="${area}" fill="url(#deskEquityFill)"/><path d="${path}" fill="none" stroke="#4ade80" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${xAt(points.length - 1).toFixed(1)}" cy="${yAt(last.value).toFixed(1)}" r="3.5" fill="#4ade80" stroke="#08101c" stroke-width="1.5"/></svg>`;
}

function renderPortfolio(data) {
  const portfolio = data.portfolio || {};
  $("#desk-equity").textContent = fmtEur(portfolio.equity);
  $("#desk-net-pnl").textContent = `Netto P&L ${fmtEurSigned(portfolio.netPnl)}`;
  $("#desk-net-pnl").className = toneClass(portfolio.netPnl > 0 ? "positive" : portfolio.netPnl < 0 ? "negative" : "neutral");
  $("#desk-net").textContent = fmtEurSigned(portfolio.netPnl);
  $("#desk-net").className = toneClass(portfolio.netPnl > 0 ? "positive" : portfolio.netPnl < 0 ? "negative" : "neutral");
  $("#desk-roi").textContent = fmtPct(portfolio.roiPct, true);
  $("#desk-roi").className = toneClass(portfolio.roiPct > 0 ? "positive" : portfolio.roiPct < 0 ? "negative" : "neutral");
  $("#desk-stack").textContent = `${fmtNum(portfolio.stack ?? 0, 2)}×`;
  $("#desk-scanned").textContent = isNum(data.scanned) ? String(data.scanned) : "—";
  $("#desk-hardstop").textContent = `−${fmtNum(Math.abs(portfolio.hardStopPct ?? 0), 2)}%`;
  $("#desk-start").textContent = fmtEur(portfolio.initialCash);
  $("#desk-cash-badge").textContent = portfolio.position ? `${portfolio.position.symbol} open` : portfolio.pending ? "Koopzone actief" : "In cash";
  $("#desk-portfolio-note").textContent = data.mode === "live" ? "Live modus" : "Alleen virtueel";
  $("#desk-portfolio-note").className = data.mode === "live" ? "negative" : "";
  renderEquityChart(portfolio.curve);
}

function orb(color, extra = "") {
  return `<span class="agent-orb ${extra}" style="--bot:${escapeHtml(color)}"><span class="agent-eyes"></span></span>`;
}

function renderConsensus(data) {
  const target = $("#desk-consensus"), consensus = data.consensus;
  if (!target) return;
  if (!consensus) { target.innerHTML = ""; return; }
  const labels = { BLOCKED: "GEBLOKKEERD", CONFIRMED: "SETUP BEVESTIGD", RESEARCH: "KANS IN ONDERZOEK", CAUTION: "LET OP", ALERT: "ALARM", WAIT: "WACHTEN" };
  const groups = [["support", "Steunen"], ["block", "Bezwaar"], ["caution", "Let op"], ["wait", "Wachten"]];
  const chip = (side) => `<button type="button" class="cons-chip ${escapeHtml(side.stance)}" data-agent="${escapeHtml(side.agentId)}" style="--bot:${escapeHtml(side.color)}" title="${escapeHtml(side.text)}"><strong>${escapeHtml(side.name)}</strong></button>`;
  const groupsHtml = groups.map(([stance, title]) => {
    const list = (consensus.sides || []).filter((side) => side.stance === stance);
    return list.length ? `<div class="cons-group"><span class="cons-label">${title}</span><div class="cons-chips">${list.map(chip).join("")}</div></div>` : "";
  }).join("");
  const counts = consensus.counts || {};
  const conflictHtml = (consensus.conflicts || []).length
    ? `<ul class="cons-conflicts">${consensus.conflicts.slice(0, 2).map((item) => `<li><span>Tegenspraak</span> ${escapeHtml(item.text)}</li>`).join("")}</ul>` : "";
  target.innerHTML = `<div class="cons-main"><div class="cons-heading"><span class="cons-tag ${toneClass(consensus.tone)}">${escapeHtml(labels[consensus.verdict] || consensus.verdict)}</span><div><strong>${escapeHtml(consensus.title)}</strong><p>${escapeHtml(consensus.summary)}</p></div></div><div class="cons-counts"><span class="positive">${counts.support || 0} steunen</span><span class="warning">${(counts.block || 0) + (counts.caution || 0)} bezwaar of aandacht</span><span>${counts.wait || 0} wachten</span></div></div>${groupsHtml ? `<div class="cons-groups">${groupsHtml}</div>` : ""}${conflictHtml}<p class="cons-next"><strong>Eerst nodig:</strong> ${escapeHtml(consensus.nextStep)}</p>`;
}

function renderAgentDetail(agent) {
  const target = $("#desk-agent-detail");
  if (!agent) { target.innerHTML = ""; return; }
  const findings = (agent.findings || []).map((finding) =>
    `<li><span>${escapeHtml(finding.label)}</span><strong class="${toneClass(finding.tone)}">${linkSymbols(finding.value)}</strong></li>`).join("");
  const nextSteps = (agent.nextSteps || []).length
    ? `<div class="ad-next"><b>Wat moet er gebeuren</b><ul>${agent.nextSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ul></div>` : "";
  target.innerHTML = `<div class="ad-head" style="--bot:${escapeHtml(agent.color)}">${orb(agent.color, "ad-orb")}<div class="ad-title"><p><strong style="color:${escapeHtml(agent.color)}">${escapeHtml(agent.name)}</strong> <span class="chip">${escapeHtml(agent.role)}</span> <span class="chip ad-status ${toneClass(agent.tone)}">${escapeHtml(agent.status)}</span></p><p class="ad-character">${escapeHtml(agent.character)} · laatst onderzocht ${fmtClockTime(agent.at)}</p></div></div><div class="ad-body"><p class="ad-headline">${linkSymbols(agent.headline)}</p><p class="ad-summary">${linkSymbols(agent.summary)}</p>${findings ? `<ul class="ad-findings">${findings}</ul>` : ""}${nextSteps}</div>`;
}

function renderAgents(data) {
  const agents = data.agents || [];
  const spot = data.spotlight;
  $("#desk-spotlight").innerHTML = spot
    ? `<strong style="color:${escapeHtml(spot.color)}">${escapeHtml(spot.name)}</strong> / ${escapeHtml(spot.headline)}`
    : "Geen bots actief.";
  $("#desk-agents").innerHTML = agents.map((agent) => `<button type="button" role="listitem" class="agent${agent.id === state.selectedAgent ? " selected" : ""}" data-agent="${escapeHtml(agent.id)}" aria-pressed="${agent.id === state.selectedAgent ? "true" : "false"}" title="${escapeHtml(`${agent.role} — ${agent.character}`)}" style="--bot:${escapeHtml(agent.color)}">
    ${orb(agent.color)}
    <span class="agent-name">${escapeHtml(agent.name)}</span>
    <i class="agent-dot ${dotClass(agent.tone)}" aria-hidden="true"></i>
  </button>`).join("");
  renderAgentDetail(agents.find((agent) => agent.id === state.selectedAgent) || agents[0]);
}

function renderResearch(data) {
  const target = $("#desk-research"), meta = $("#desk-research-meta"), note = $("#desk-research-note");
  if (!target) return;
  const research = data.scoutResearch || {}, items = research.items || [];
  if (meta) meta.textContent = items.length ? `${research.health?.complete || 0} van ${items.length} volledig` : "geen kandidaat";
  if (note) note.textContent = items.length ? "Orderboek, recente trades en 5m/15m/1u/4u/1d-kaarsen voor de top 3 van SCOUT. Momentopname, geen instap." : "Geen SCOUT-kandidaat binnen het venster; niets extra onderzocht.";
  target.innerHTML = items.map((item) => {
    const q = item.market || {}, ob = item.orderBook || {}, flow = item.flow || {}, tech = item.technical || {};
    const trend = (frame) => !frame?.available ? "geen data" : frame.bullish ? "opwaarts" : frame.aboveEma20 ? "boven EMA20" : "zwak";
    const missing = Object.entries(item.checks || {}).filter(([, ok]) => !ok).map(([key]) => key);
    return `<article class="research-item">
      <div class="research-head"><span class="research-rank">#${item.rank}</span><button type="button" class="research-sym" data-symbol="${escapeHtml(item.symbol)}">${escapeHtml(item.symbol)}/EUR</button><strong class="${q.change24h >= 0 ? "positive" : "negative"}">${fmtPct(q.change24h, true)}</strong><small>${fmtCompact(q.volumeQuote)} volume · spread ${fmtPct(q.spreadPct)}</small></div>
      <div class="research-grid"><span><small>Orderboek</small><strong>${ob.available ? `${fmtCompact(ob.depth2pct)} diep · ${fmtPct(ob.imbalancePct, true)} bieddruk` : "niet gelezen"}</strong><small>${ob.available ? `Grootste muren: ${fmtCompact(ob.largestBid?.value)} bied / ${fmtCompact(ob.largestAsk?.value)} laat` : ""}</small></span>
      <span><small>Trades (${flow.count || 0})</small><strong class="${flow.netFlow > 0 ? "positive" : flow.netFlow < 0 ? "negative" : ""}">${flow.available ? `${fmtEurSigned(flow.netFlow)} netto` : "niet gelezen"}</strong></span>
      <span><small>Techniek</small><strong>RSI ${fmtNum(tech.rsi5m, 1)} · volume ${fmtNum(tech.volumeRatio, 1)}×</strong><small>1u ${trend(tech.hour)} · 4u ${trend(tech.fourHour)} · 1d ${trend(tech.day)}</small></span></div>
      <p class="research-status ${item.complete ? "ok" : "warn"}">${item.complete ? "Alle onderdelen gelezen." : `Ontbreekt: ${escapeHtml(missing.join(", "))}.`}</p></article>`;
  }).join("");
}

const dossierTime = (at) => {
  if (!isNum(at)) return "—";
  const diff = Math.max(0, Date.now() - at);
  if (diff < 3600000) return `${Math.max(1, Math.round(diff / 60000))} min`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)} u`;
  return `${Math.round(diff / 86400000)} d`;
};

function renderDossiers(data) {
  const target = $("#desk-dossiers"), meta = $("#desk-dossier-meta"), note = $("#desk-dossier-note");
  const filters = $("#desk-dossier-filters");
  if (!target) return;
  const box = data.coinDossiers || {}, allItems = box.items || [];
  const verdictTone = { klaar: "positive", "wacht-op-papiercontrole": "warning", "technisch-klaar": "positive", wacht: "", geblokkeerd: "negative", "geen-data": "" };
  const verdicts = box.verdicts || {};
  const gapItems = allItems.filter((item) => item.dataQuality && item.dataQuality.status !== "compleet");
  if (meta) meta.textContent = allItems.length ? `${allItems.length} munten · SNIPER` : "geen dossiers";
  if (note) note.textContent = box.note || "SNIPER bekijkt elke gevolgde munt op alle kaarsen. Alleen observatie; de paperbot beslist.";
  if (filters) {
    if (!allItems.length) filters.innerHTML = "";
    else {
      const status = state.dossierStatus || "all", gap = state.dossierGap || "all";
      const chip = (key, label, count) => `<button type="button" class="dossier-chip${status === key ? " active" : ""}" data-dossier-status="${key}" aria-pressed="${status === key}">${escapeHtml(label)} <b>${count}</b></button>`;
      filters.innerHTML = `<div class="dossier-summary-line"><span>${allItems.length} ${allItems.length === 1 ? "munt" : "munten"}</span><span class="positive">klaar ${verdicts.klaar || 0}</span><span class="positive">technisch klaar ${verdicts["technisch-klaar"] || 0}</span><span>wacht ${verdicts.wacht || 0}</span><span class="warning">wacht op papierbot ${verdicts["wacht-op-papiercontrole"] || 0}</span><span class="negative">geblokkeerd ${verdicts.geblokkeerd || 0}</span><span>geen data ${verdicts["geen-data"] || 0}</span><span class="${gapItems.length ? "warning" : ""}">datagaten ${gapItems.length}</span><span class="${box.staleCount ? "warning" : ""}">verouderd ${box.staleCount || 0}</span></div>
        <div class="dossier-filter-row">${chip("all", "Alle statussen", allItems.length)}${["klaar", "wacht-op-papiercontrole", "technisch-klaar", "wacht", "geblokkeerd", "geen-data"].map((key) => chip(key, { klaar: "klaar", "wacht-op-papiercontrole": "wacht op papierbot", "technisch-klaar": "technisch klaar", wacht: "wacht", geblokkeerd: "geblokkeerd", "geen-data": "geen data" }[key], verdicts[key] || 0)).join("")}
          <label class="dossier-gap-filter">Datakwaliteit <select id="desk-dossier-gap"><option value="all"${gap === "all" ? " selected" : ""}>Alles</option><option value="gaps"${gap === "gaps" ? " selected" : ""}>Alleen datagaten</option><option value="ok"${gap === "ok" ? " selected" : ""}>Alleen compleet</option></select></label></div>`;
    }
  }
  if (!allItems.length) {
    target.innerHTML = '<p class="desk-empty">Nog geen muntdossiers. De volgende volledige scan van de paperbot vult ze.</p>';
    return;
  }
  const statusFilter = state.dossierStatus || "all", gapFilter = state.dossierGap || "all";
  const items = allItems.filter((item) => (statusFilter === "all" || item.verdict === statusFilter)
    && (gapFilter === "all" || (gapFilter === "gaps" ? item.dataQuality?.status !== "compleet" : item.dataQuality?.status === "compleet")));
  if (!items.length) {
    target.innerHTML = '<p class="desk-empty">Geen muntdossier past bij deze filter. Kies een andere status of datakwaliteit.</p>';
    return;
  }
  const frameKeys = ["5m", "15m", "1u", "4u", "1d"];
  const frameCell = (frame, key, item) => {
    const ownPatterns = item?.patternsByFrame?.[key];
    const ownBits = ownPatterns ? [...(ownPatterns.setups || []), ...(ownPatterns.patterns || [])].map((name) => patternLabels[name] || name) : [];
    const patternHtml = ownBits.length ? `<small class="dossier-patterns">${escapeHtml(ownBits.join(" · "))}</small>` : "";
    if (!frame?.available) return `<span class="dossier-frame dossier-none">geen data</span>${patternHtml}`;
    const bits = [];
    if (isNum(frame.rsi)) bits.push(`RSI ${fmtNum(frame.rsi, 1)}`);
    if (isNum(frame.volumeRatio)) bits.push(`${fmtNum(frame.volumeRatio, 1)}× vol`);
    if (frame.breakout) bits.push("uitbraak");
    else if (frame.retest) bits.push("terugtest");
    const above = isNum(frame.close) && isNum(frame.ema20) && frame.close > frame.ema20;
    const tone = frame.bullish || above ? "positive" : frame.trend === "omlaag" || frame.trend === "onder EMA20" ? "negative" : "warning";
    return `<span class="dossier-frame ${tone}">${escapeHtml(frame.trend)}</span>${bits.length ? `<small>${escapeHtml(bits.join(" · "))}</small>` : ""}${patternHtml}`;
  };
  const patternLabels = { trendFollowing: "trendvolgend", breakout: "uitbraak", pullback: "terugtest", meanReversion: "mean-reversion", momentum: "momentum", hammer: "hamer", bullishEngulfing: "bullish engulfing", bearishEngulfing: "bearish engulfing", threeInsideUp: "three inside up" };
  const outcomeText = (outcomes) => {
    const summary = outcomes?.summary;
    if (!summary) return "";
    const bits = [];
    if (isNum(summary.avg1u)) bits.push(`1u ${fmtPct(summary.avg1u, true)}`);
    if (isNum(summary.avg4u)) bits.push(`4u ${fmtPct(summary.avg4u, true)}`);
    if (isNum(summary.avg24h)) bits.push(`24u ${fmtPct(summary.avg24h, true)}`);
    if (isNum(summary.avg72u)) bits.push(`72u ${fmtPct(summary.avg72u, true)}`);
    return bits.length ? `Uitkomst gemiddeld: ${bits.join(" · ")} (${summary.up}↑/${summary.down}↓ · netto na kosten)` : "Uitkomst nog niet gemeten; horizons lopen.";
  };
  const rows = items.map((item) => {
    const plan = item.plan;
    const planText = plan && isNum(plan.entry) ? `Plan: instap ${fmtPrice(plan.entry)} · stop ${fmtPrice(plan.stop)} · doel ${fmtPrice(plan.target)}${plan.valid ? "" : " (ongeldig)"}` : "";
    const conditions = (Array.isArray(item.conditions) ? item.conditions : []).slice().sort((a, b) => Number(a.met) - Number(b.met));
    const openConds = conditions.filter((row) => !row.met);
    const mainConds = openConds.slice(0, 2), extraConds = conditions.filter((row) => !mainConds.includes(row));
    const conditionHtml = (row) => `<span class="dossier-cond ${row.met ? "met" : "unmet"}"><b>${escapeHtml(row.label)}</b>: ${escapeHtml(row.current)} → ${escapeHtml(row.target)} <em>${row.met ? "gehaald" : escapeHtml(row.distance)}</em></span>`;
    const neededHtml = conditions.length
      ? `${mainConds.length ? mainConds.map(conditionHtml).join("") : '<small class="dossier-needs">Alle voorwaarden staan; wacht op de paperbot.</small>'}${extraConds.length ? `<details class="dossier-more"><summary>+${extraConds.length} voorwaarde${extraConds.length === 1 ? "" : "n"}</summary><span>${extraConds.map(conditionHtml).join("")}</span></details>` : ""}`
      : (item.needed || []).length
        ? `<span class="dossier-needs">${escapeHtml((item.needed || []).slice(0, 2).join(" · "))}</span>`
        : '<small class="dossier-needs">Alle voorwaarden staan; wacht op de paperbot.</small>';
    const quality = item.dataQuality;
    const qualityHtml = quality && quality.status !== "compleet"
      ? `<small class="dossier-gap">${quality.status === "geen-data" ? "Geen data" : "Datagat"}: ${escapeHtml((quality.missingFrames || []).join(", ") || "kaarsen" )}${quality.reasons?.length ? ` (${escapeHtml(quality.reasons.slice(0, 2).join("; "))})` : ""} · laatst gelukt ${quality.lastGoodAt ? `${dossierTime(quality.lastGoodAt)} geleden` : "nog niet"}${quality.retried ? ` · opnieuw geprobeerd${quality.recovered?.length ? ` (${escapeHtml(quality.recovered.join(", "))} hersteld)` : ""}` : ""}</small>`
      : (quality?.lastGoodAt ? `<small class="dossier-good">Laatste goede meting ${dossierTime(quality.lastGoodAt)} geleden.</small>` : "");
    const context = item.marketContext || {};
    const contextBits = [];
    if (context.regime && context.regime !== "unknown") contextBits.push(`regime ${context.regime}`);
    if (isNum(context.btcChange24h)) contextBits.push(`BTC 24u ${fmtPct(context.btcChange24h, true)}`);
    if (isNum(context.relativeStrengthPct)) contextBits.push(`relatieve sterkte ${fmtPct(context.relativeStrengthPct, true)}`);
    if (isNum(context.spreadPct)) contextBits.push(`spread ${fmtNum(context.spreadPct, 2)}%`);
    if (context.liquidity) contextBits.push(`liquiditeit ${context.liquidity}`);
    const history = item.history || {};
    const changes = (history.changes || []).slice(-3).map((row) => `${dossierTime(Date.now() - Math.max(0, Date.now() - row.at))} geleden: ${row.from} → ${row.to}`);
    const conditionChanges = (history.conditionChanges || []).slice(-3).map((row) => `${row.condition} ${row.met ? "weg" : "terug"}`);
    const link = item.paperbotLink;
    const linkText = link ? `${link.decision}${isNum(link.at) ? ` (${dossierTime(link.at)} geleden)` : ""}${isNum(link.net) ? ` · netto ${fmtEurSigned(link.net)}` : ""}` : "geen paperbotbeslissing voor deze munt";
    const confluence = (item.confluence || []).map((row) => `${patternLabels[row.key] || row.key} (${row.frames.join("+")})`);
    const patternsText = (item.patterns || []).map((name) => patternLabels[name] || name);
    const more = [
      patternsText.length || confluence.length || item.fallback?.used
        ? `<span><b>Patronen:</b> ${escapeHtml([...patternsText, ...(confluence.length ? [`samenloop ${confluence.join(", ")}`] : []), ...(item.fallback?.used ? [`terugval ${item.fallback.frame} (5m ontbreekt)`] : []), ...(item.bearish ? ["bearish"] : []), ...(item.emaBreak ? ["EMA-breuk"] : [])].join(" · "))}</span>`
        : "",
      contextBits.length ? `<span><b>Marktcontext:</b> ${escapeHtml(contextBits.join(" · "))}</span>` : "",
      `<span><b>Paperbot:</b> ${escapeHtml(linkText)}</span>`,
      `<span><b>Uitkomsten:</b> ${escapeHtml(outcomeText(item.outcomes))}</span>`,
      history.since ? `<span><b>Status sinds:</b> ${dossierTime(history.since)} geleden${changes.length ? ` · ${escapeHtml(changes.join(" · "))}` : ""}</span>` : "",
      conditionChanges.length ? `<span><b>Voorwaarden gewijzigd:</b> ${escapeHtml(conditionChanges.join(" · "))}</span>` : "",
      item.readout ? `<span><b>Kaarslezing:</b> ${escapeHtml(item.readout)}</span>` : "",
      planText ? `<small class="dossier-plan">${escapeHtml(planText)}</small>` : ""
    ].filter(Boolean).join("");
    const changeTone = item.change24h > 0 ? "positive" : item.change24h < 0 ? "negative" : "";
    const change = isNum(item.change24h) ? fmtPct(item.change24h, true) : "—";
    const outcomeBits = item.outcomes?.summary ? [item.outcomes.summary.avg1u, item.outcomes.summary.avg4u, item.outcomes.summary.avg24h, item.outcomes.summary.avg72u] : [];
    const outcomeShort = [isNum(outcomeBits[0]) ? `1u ${fmtPct(outcomeBits[0], true)}` : null, isNum(outcomeBits[1]) ? `4u ${fmtPct(outcomeBits[1], true)}` : null].filter(Boolean).join(" · ");
    return `<tr title="${escapeHtml(item.readout || "")}">
      <td class="dossier-coin"><button type="button" class="sym-link${item.symbol === data.selected ? " current" : ""}" data-symbol="${escapeHtml(item.symbol)}">${escapeHtml(item.symbol)}/EUR</button><small>${fmtPrice(item.price)} · <span class="${changeTone}">${change}</span>${history.since ? ` · status sinds ${dossierTime(history.since)}` : ""}</small></td>
      <td class="dossier-status"><span class="chip ${verdictTone[item.verdict] || ""}">${escapeHtml(item.verdictLabel || item.verdict)}</span>${outcomeShort ? `<small class="dossier-outcome">${escapeHtml(outcomeShort)}</small>` : ""}${link ? `<small class="dossier-link">papierbot: ${escapeHtml(link.decision)}</small>` : ""}${qualityHtml}</td>
      ${frameKeys.map((key) => `<td class="dossier-frame-cell" data-label="${key}">${frameCell(item.frames?.[key], key, item)}</td>`).join("")}
      <td class="dossier-needed">${neededHtml}<small class="dossier-context">${escapeHtml([...(item.fallback?.used ? [`terugval ${item.fallback.frame}`] : []), ...(item.bearish ? ["bearish patroon"] : []), ...(item.emaBreak ? ["EMA-breuk"] : []), ...contextBits].slice(0, 4).join(" · "))}</small>${more ? `<details class="dossier-more"><summary>patronen, context, historie & uitkomst</summary><span>${more}</span></details>` : ""}</td>
    </tr>`;
  }).join("");
  target.innerHTML = `<div class="bv-table-scroll"><table class="bv-table dossier-table"><thead><tr><th>Munt</th><th>Status</th>${frameKeys.map((key) => `<th>${key}</th>`).join("")}<th>Wat is er nodig om te traden?</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}


const NOTIFY_KINDS = { scout_chance: "SCOUT", risk_cleared: "RISK", risk_blocked: "RISK", exit_alert: "EXIT", chain_broken: "SIGNAL", paper_opened: "PAPERBOT", paper_closed: "PAPERBOT",   setup_ready: "SNIPER", paper_published: "PAPERBOT", setup_retracted: "SNIPER", pattern_review_ready: "PATRONEN", pattern_drift: "PATRONEN", strong_advice: "REGIE", advice_action: "REGIE", regie_buy: "REGIE", regie_sell: "REGIE", trigger_near: "TRIGGER", trigger_hit: "TRIGGER", dossier_status: "SNIPER", dossier_condition: "SNIPER", dossier_stale: "SNIPER", dossier_size: "SNIPER", planner_stale: "PLANNER", open_without_stop: "STOP", live_stopped: "LIVE", recovery_pause: "LIVE", daily_loss_near: "RISK", daily_digest: "DAG", weekly_report: "WEEK", test_alert: "TEST" };

// Elke melding krijgt een vast sprongdoel: pagina, sectie en eventueel tabblad.
function notificationRoute(item) {
  const kind = String(item?.kind || "");
  if (kind === "scout_chance") return { view: "bots", section: "#bots-overview" };
  if (kind.startsWith("dossier_")) return { view: "overview", section: "[data-lazy-section='dossiers']" };
  if (["advice_action", "strong_advice", "regie_buy", "regie_sell", "trigger_near", "trigger_hit"].includes(kind)) return { view: "advice", section: "#advice-overview" };
  if (["paper_closed", "weekly_report"].includes(kind)) return { view: "history", section: "#trade-rows" };
  if (["paper_opened", "open_without_stop", "exit_alert"].includes(kind)) return { view: "overview", section: "#desk-positions" };
  if (["risk_blocked", "risk_cleared", "planner_stale", "recovery_pause", "live_stopped", "daily_loss_near"].includes(kind)) return { view: "overview", section: ".desk-bottom", tab: "risk" };
  if (kind === "chain_broken") return { view: "overview", section: "[data-lazy-section='agents']" };
  if (["pattern_review_ready", "pattern_drift"].includes(kind)) return { view: "overview", section: "[data-lazy-section='insights']" };
  return { view: "overview", section: item?.symbol ? "#desk-positions" : "#desk-notify-card" };
}

function notificationItems(data) {
  return (data?.notifications?.items || []).slice(0, 5);
}

function getNotificationItem(button) {
  const items = notificationItems(state.data);
  const id = button?.dataset?.notifyId || "";
  if (id) {
    const exact = items.find((item) => String(item.id || "") === id);
    if (exact) return exact;
  }
  const kind = button?.dataset?.notifyKind || "";
  const symbol = button?.dataset?.symbol || null;
  return items.find((item) => item.kind === kind && (item.symbol || null) === (symbol || null)) || null;
}

function renderNotifications(data) {
  const box = data.notifications || {}, items = box.items || [], target = $("#desk-notifications"), note = $("#desk-notify-note");
  if (!target) return;
  const persistent = Boolean(box.persistent), seen = readStoredNumber(SEEN_KEY);
  const unread = items.filter((item) => (item.at || 0) > seen).length;
  const count = $("#desk-notify-count"), read = $("#desk-notify-read"), enable = $("#desk-notify-enable");
  const topBadge = $("#desk-unread-badge"), topLink = $("#desk-unread-link");
  if (count) { count.hidden = !unread; count.textContent = `${unread} nieuw`; }
  if (topBadge) { topBadge.hidden = !unread; topBadge.textContent = unread > 99 ? "99+" : String(unread); }
  if (topLink) {
    topLink.classList.toggle("has-unread", unread > 0);
    topLink.setAttribute("aria-label", unread ? `Meldingen, ${unread} ongelezen` : "Meldingen");
  }
  if (read) read.hidden = !items.length || !unread;
  if (note) note.textContent = persistent ? (items.length ? "Alleen belangrijke wijzigingen. Tik op een melding om direct naar het juiste onderdeel te gaan. Browser-meldingen werken zolang dit dashboard open staat. Voor push op je telefoon stel je NTFY_TOPIC in." : "Nog geen meldingen. De desk meldt alleen belangrijke wijzigingen. Voor push op je telefoon stel je NTFY_TOPIC in.") : "Geen leesbare blijvende opslag: meldingen worden niet bewaard.";
  if (enable) { if (!("Notification" in window)) enable.hidden = true; else { enable.hidden = false; const p = Notification.permission; enable.disabled = p !== "default"; enable.textContent = p === "granted" ? "Browser-meldingen staan aan" : p === "denied" ? "Browser-meldingen geblokkeerd" : "Browser-meldingen aan"; } }
  target.innerHTML = items.length ? notificationItems(data).map((item) => {
    const route = notificationRoute(item);
    return `<button type="button" class="notify-item ${toneClass(item.tone)}" data-notify-id="${escapeHtml(item.id || "")}" data-notify-kind="${escapeHtml(item.kind || "")}" data-notify-view="${escapeHtml(route.view)}" data-notify-section="${escapeHtml(route.section || "")}"${route.tab ? ` data-notify-tab="${escapeHtml(route.tab)}"` : ""} data-symbol="${escapeHtml(item.symbol || "")}"><span class="notify-kind">${escapeHtml(NOTIFY_KINDS[item.kind] || "DESK")}</span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.text)}</small><time>${fmtShortDate(item.at)}</time></button>`;
  }).join("") : `<p class="desk-empty">${persistent ? "Geen meldingen." : "Meldingen zijn niet beschikbaar zonder opslag."}</p>`;
}

function maybeBrowserNotify(data) {
  const items = data.notifications?.items || [];
  if (!items.length || !("Notification" in window) || Notification.permission !== "granted") return;
  const last = readStoredNumber(BROWSER_KEY);
  const fresh = items.filter((item) => (item.at || 0) > last).slice(0, 3).reverse();
  if (!fresh.length) return;
  storeNumber(BROWSER_KEY, Math.max(...fresh.map((item) => item.at || 0)));
  for (const item of fresh) {
    try {
      const note = new Notification(item.title, { body: item.text, tag: item.id });
      note.onclick = () => { try { window.focus(); } catch { /* geen vensterfocus */ } note.close?.(); openNotificationItem(item); };
    } catch { /* browser blokkeert melding */ }
  }
}

function bookRow(row, side, maxCumulative) {
  const width = Math.max(2, Math.min(100, ((row.cumulative || 0) / maxCumulative) * 100));
  return `<div class="ob-row ${side}"><i class="ob-bar" style="width:${width.toFixed(1)}%"></i><span>${fmtPrice(row.price)}</span><span>${fmtSize(row.size)}</span><span>${fmtCompact(row.cumulative ?? row.value)}</span></div>`;
}

function renderOrderBook(data) {
  const target = $("#desk-orderbook"), book = data.orderBook || {}, meta = $("#desk-book-meta");
  if (!book.available) { meta.textContent = "niet beschikbaar"; target.innerHTML = '<p class="desk-empty">Geen orderboekdata voor deze markt.</p>'; return; }
  meta.textContent = `diepte 25 · spread ${fmtPct(book.spreadPct)}`;
  const allRows = [...(book.asks || []), ...(book.bids || [])];
  const maxCumulative = Math.max(1, ...allRows.map((row) => row.cumulative || 0));
  target.innerHTML = `<div class="ob-row ob-head"><span>Prijs</span><span>Grootte</span><span>Totaal</span></div><div class="ob-list">${(book.asks || []).map((row) => bookRow(row, "ask", maxCumulative)).join("")}<div class="ob-spread"><span>Spread ${fmtPct(book.spreadPct)}</span><span>Midden €${fmtPrice(book.mid)}</span></div>${(book.bids || []).map((row) => bookRow(row, "bid", maxCumulative)).join("")}</div>`;
}

function renderTrades(data) {
  const target = $("#desk-trades"), trades = data.trades || {};
  $("#desk-trades-meta").textContent = `laatste ${trades.count || 0} · netto ${fmtEurSigned(trades.netFlow)}`;
  if (!trades.available) { target.innerHTML = '<p class="desk-empty">Geen recente markttrades.</p>'; return; }
  target.innerHTML = `<div class="tr-row tr-head"><span>Prijs</span><span>Grootte</span><span>Tijd</span></div><div class="tr-list">${(trades.trades || []).map((trade) => `<div class="tr-row ${trade.side}"><span>${fmtPrice(trade.price)}</span><span>${fmtSize(trade.size)}</span><span>${fmtClockTime(trade.at)}</span></div>`).join("")}</div>`;
}

function renderLog(data) {
  const entries = data.log || [], target = $("#desk-log"), select = $("#desk-log-filter");
  const agents = data.agents || [];
  if (select) {
    if (select.options.length !== agents.length + 1) {
      select.innerHTML = '<option value="all">Alle bots</option>' + agents.map((agent) => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.name)}</option>`).join("");
    }
    if (state.logFilter !== "all" && !agents.some((agent) => agent.id === state.logFilter)) state.logFilter = "all";
    select.value = state.logFilter;
  }
  const visible = state.logFilter === "all" ? entries : entries.filter((entry) => entry.agentId === state.logFilter);
  target.innerHTML = visible.length
    ? visible.map((entry) => {
      const evidence = entry.evidence ? `<small class="log-evidence">${escapeHtml(entry.evidence)}</small>` : "";
      return `<div class="log-row" title="${escapeHtml(entry.evidence || "")}"><span class="log-time">${fmtClockTime(entry.at)}</span><span class="log-agent" style="color:${escapeHtml(entry.color || "#93c5fd")}">${escapeHtml(entry.name || "")}</span><span class="log-text">${escapeHtml(entry.text || "")}${evidence}</span></div>`;
    }).join("")
    : `<p class="desk-empty">${state.logFilter === "all" ? "Nog geen botmeldingen." : "Geen meldingen van deze bot in het journaal."}</p>`;
}

function trackCell(cell, track) {
  if (!cell || !cell.n) return '<span class="track-none">—</span>';
  const small = cell.n < (track.minimumSample || 5) ? ' <em class="track-small">klein</em>' : "";
  const labels = { "boven-kans": "boven kans", "onder-kans": "onder kans", "onbeslist": "onbeslist" };
  const badge = (cal, prefix, title) => cal && labels[cal.label] ? ` <em class="track-cal ${prefix ? "net " : ""}${cal.label}" title="${title} ${fmtNum(cal.lower, 1)}–${fmtNum(cal.upper, 1)}%">${prefix}${labels[cal.label]}</em>` : "";
  const net = cell.net, netHtml = net ? `<span class="track-net" title="Netto na kosten en spread: ${net.hits} van ${net.n} positief">netto ${fmtPct(net.avgReturnPct, true)} · ${fmtNum(net.hitRate, 0)}% positief</span>` : "";
  return `<strong>${fmtNum(cell.hitRate, 0)}%</strong><span>${cell.hits} van ${cell.n} · ${fmtPct(cell.avgReturnPct, true)} bruto</span>${netHtml}<span class="track-flags">${small}${badge(cell.calibration, "", "95%-band")}${badge(net?.calibration, "netto ", "Netto 95%-band")}</span>`;
}

function renderTrackRecord(data) {
  const track = data.trackRecord, tabs = $("#desk-track-tabs"), target = $("#desk-track"), note = $("#desk-track-note");
  if (!tabs || !target || !note) return;
  if (!track) { tabs.innerHTML = ""; note.textContent = ""; target.innerHTML = ""; return; }
  const horizons = track.horizons || [];
  if (!horizons.some((horizon) => horizon.key === state.trackHorizon)) state.trackHorizon = horizons[0]?.key || "1h";
  tabs.innerHTML = horizons.map((horizon) => `<button type="button" role="tab" data-track-horizon="${escapeHtml(horizon.key)}" aria-pressed="${horizon.key === state.trackHorizon}">${escapeHtml(horizon.label)}</button>`).join("");
  const horizonLabel = horizons.find((horizon) => horizon.key === state.trackHorizon)?.label || state.trackHorizon;
  const regimes = track.regimes || [];
  const hasData = (track.bots || []).some((bot) => bot.horizons?.[state.trackHorizon]?.all);
  const stored = data.health?.storage?.configured && data.health?.storage?.readOk;
  note.innerHTML = stored
    ? `Richting gemeten na ${escapeHtml(horizonLabel.toLowerCase())}. Bruto is zonder kosten; netto is na 0,25% per kant en de gemeten spread (bied/laat bij oproep en uitslag) en verschijnt voor nieuwe oproepen. Een uitslag telt bij de eerste verversing na de termijn.${track.pending ? ` Nog ${track.pending} open oproep${track.pending === 1 ? "" : "en"}.` : ""}${track.updatedAt ? ` Bijgewerkt ${escapeHtml(fmtShortDate(track.updatedAt))}.` : ""} <span>Klein = minder dan ${track.minimumSample || 5} gevallen. De band telt automatisch: 95%-marge; 'boven kans' alleen als de onderkant boven 50% ligt.</span>`
    : "Geen leesbare blijvende opslag: de staat van dienst wordt nu niet bijgehouden.";
  if (!stored) {
    target.innerHTML = '<p class="desk-empty">Zonder opslag verdwijnt een meting bij het herladen. Herstel de opslag en start de desk opnieuw.</p>';
    return;
  }
  if (!hasData) {
    target.innerHTML = `<p class="desk-empty">Nog geen gemeten oproepen voor ${escapeHtml(horizonLabel.toLowerCase())}. De eerste uitslag verschijnt na de gekozen termijn.</p>`;
    return;
  }
  const header = `<div class="track-row track-head"><span class="track-bot">Bot</span><span class="track-cell">Alle regimes</span>${regimes.map((regime) => `<span class="track-cell">${escapeHtml(regime.label)}</span>`).join("")}</div>`;
  const rows = (track.bots || []).map((bot) => {
    const cells = bot.horizons?.[state.trackHorizon] || {};
    const regimesHtml = regimes.map((regime) => `<span class="track-cell" data-label="${escapeHtml(regime.label)}">${trackCell(cells.regimes?.[regime.key], track)}</span>`).join("");
    return `<div class="track-row"><button type="button" class="track-bot" data-agent="${escapeHtml(bot.agentId)}" style="--bot:${escapeHtml(bot.color)}" title="${escapeHtml(bot.rule)}"><strong>${escapeHtml(bot.name)}</strong><small>${escapeHtml(bot.rule)}</small></button><span class="track-cell" data-label="Alle regimes">${trackCell(cells.all, track)}</span>${regimesHtml}</div>`;
  }).join("");
  target.innerHTML = `<div class="track-scroll">${header}${rows}</div><p class="track-foot">SCOUT en SNIPER: goed als de koers stijgt. WHALE: bieddruk goed bij stijging, laatdruk goed bij daling. SHILL en RUG-waarschuwing: goed als de koers daalt. CHIEF, RISK, EXIT, SIGNAL en JOURNAL geven geen richting en tellen niet mee.</p>`;
}

function fmtAge(at) {
  if (!isNum(at)) return "—";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${fmtNum(seconds / 3600, 1)} uur`;
}

function renderSelfcheck() {
  const target = $("#desk-selfcheck-result");
  if (!target) return;
  if (state.selfcheckError) { target.innerHTML = `<p class="selfcheck-line bad">${escapeHtml(state.selfcheckError)}</p>`; return; }
  const check = state.selfcheck;
  if (!check) { target.innerHTML = ""; return; }
  target.innerHTML = `<div class="selfcheck-head"><strong>Zelftest ${check.ok ? "geslaagd" : "vindt aandachtspunten"}</strong><span>${fmtNum((check.durationMs || 0) / 1000, 1)} s</span></div>`
    + (check.checks || []).map((item) => `<p class="selfcheck-line ${item.ok ? "ok" : item.optional ? "warn" : "bad"}"><i></i><b>${escapeHtml(item.label)}</b> ${escapeHtml(item.detail)}</p>`).join("");
}

function renderSystem(data) {
  const target = $("#desk-system-checks"), meta = $("#desk-system-meta"), health = data.health || {};
  if (!target) return;
  if (meta) meta.textContent = `Laatste verversing ${fmtClockTime(Date.parse(data.generatedAt))}`;
  const market = health.market || {}, storage = health.storage || {}, journal = health.journal || {};
  const budgetText = storage.sourcesBudget ? `bronnen ${fmtNum(storage.sourcesBudget.percentBytes, 1)}% van dagbudget` : "geen budgetstatus";
  const checks = [
    ["Bitvavo", market.tickersOk, `${market.scanned || 0} tickers · koers ${fmtAge(market.tickerAt ?? market.fetchedAt)} oud`],
    ["Kaarsen", market.candlesOk, `${market.candleCount || 0} 5m-kaarsen${market.failedCandles ? ` · ${market.failedCandles} reeksen mislukt` : ""}`],
    ["Orderboek", market.orderBookOk, market.orderBookOk ? `${market.orderBookLevels || 0} niveaus` : "niet gelezen"],
    ["Trades", market.tradesOk, market.tradesOk ? `${market.tradeCount || 0} recent` : "niet gelezen"],
    ["Opslag", Boolean(storage.configured && storage.readOk), !storage.configured ? "niet gekoppeld" : storage.readOk ? budgetText : "niet leesbaar"],
    ["Journaal", !journal.warning && isNum(journal.savedAt), isNum(journal.savedAt) ? `laatst opgeslagen ${fmtShortDate(journal.savedAt)}` : "nog niet opgeslagen"]
  ];
  target.innerHTML = checks.map(([label, ok, detail]) => `<span class="sys-check ${ok ? "ok" : "bad"}" title="${escapeHtml(detail)}"><i></i>${escapeHtml(label)}: ${escapeHtml(detail)}</span>`).join("");
  const usage = $("#desk-usage");
  if (usage) {
    const budget = storage.sourcesBudget, parts = [];
    if (budget) parts.push(`Bronnenbudget vandaag: ${fmtNum(budget.percentBytes, 1)}% bytes (${fmtBytes(budget.usedBytes)} van ${fmtBytes(budget.limitBytes)}) · ${fmtNum(budget.percentCommands, 1)}% opdrachten (${budget.usedCommands} van ${budget.limitCommands ?? "—"})`);
    if (market.cacheTtlMs) parts.push(`Marktdata-cache ${Math.round(market.cacheTtlMs / 1000)} s${market.cached ? " · nu uit cache" : ""}`);
    usage.textContent = parts.join(" · ");
  }
  renderSelfcheck();
}

function renderBottom(data) {
  if (!data) return;
  const portfolio = data.portfolio || {}, governor = data.risk?.governor || {}, planner = data.risk?.planner || {};
  const cells = (...labels) => `<div class="db-row db-head">${labels.map((label) => `<span>${label}</span>`).join("")}</div>`;
  let html = "";
  if (state.tab === "positions") {
    html = `<div class="db-table">${cells("Symbool", "Positie", "Instap", "Mark", "P&amp;L", "Status")}`;
    if (portfolio.position) {
      const pnlTone = isNum(portfolio.position.openPnlPct) ? (portfolio.position.openPnlPct >= 0 ? "positive" : "negative") : "neutral";
      html += `<div class="db-row"><span data-label="Symbool"><strong>${escapeHtml(portfolio.position.symbol)}/EUR</strong></span><span data-label="Positie">Long (papier)</span><span data-label="Instap">${fmtEur(portfolio.position.entry)}</span><span data-label="Mark">${portfolio.position.mark === null ? "—" : fmtEur(portfolio.position.mark)}</span><span data-label="P&amp;L" class="${toneClass(pnlTone)}">${isNum(portfolio.position.openPnlPct) ? fmtPct(portfolio.position.openPnlPct, true) : "—"}</span><span data-label="Status" class="positive">BEWAKEN</span></div>`;
    } else if (portfolio.pending) {
      html += `<div class="db-row"><span data-label="Symbool"><strong>${escapeHtml(portfolio.pending.symbol)}/EUR</strong></span><span data-label="Positie">Koopzone</span><span data-label="Instap">${fmtEur(portfolio.pending.entryLow)} – ${fmtEur(portfolio.pending.entry)}</span><span data-label="Mark">—</span><span data-label="P&amp;L">—</span><span data-label="Status" class="warning">WACHT OP INSTAP</span></div>`;
    } else {
      const market = (data.markets || []).find((row) => row.symbol === data.selected);
      html += `<div class="db-row"><span data-label="Symbool"><strong>${escapeHtml(data.selected)}/EUR</strong></span><span data-label="Positie">Flat</span><span data-label="Instap">—</span><span data-label="Mark">${market ? `€${fmtPrice(market.mid)}` : "—"}</span><span data-label="P&amp;L">—</span><span data-label="Status" class="positive">SCANNING</span></div>`;
    }
    html += "</div>";
  } else if (state.tab === "risk") {
    const checks = governor.checks || {}, rules = governor.rules || {};
    const stat = (label, value, ok, note = "") => `<div class="db-stat"><span>${escapeHtml(label)}</span><strong class="${ok === true ? "positive" : ok === false ? "negative" : ""}">${escapeHtml(value)}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ""}</div>`;
    html = `<div class="db-stats">${stat("Dagverlies", fmtPct((governor.dailyLoss ?? 0) * 100), checks.dailyLoss, `max ${fmtPct((rules.maxDailyLoss ?? 0) * 100)}`)}${stat("Totaalverlies", fmtPct((governor.totalLoss ?? 0) * 100), checks.totalLoss, `max ${fmtPct((rules.maxTotalLoss ?? 0) * 100)}`)}${stat("Open posities", `${governor.openPositions ?? 0} / ${rules.maxPositions ?? 1}`, checks.maxPositions)}${stat("Minuutplanner", plannerLabel(planner), Boolean(planner.ready), plannerNote(planner))}${stat("Harde stop", `−${fmtNum(Math.abs(portfolio.hardStopPct ?? 0), 2)}%`, null, "per positie")}${stat("Handelsmodus", data.mode === "live" ? "Actief (live)" : "Fictief (papier)", data.mode !== "live" ? true : null, data.mode === "live" ? "echte orders gespiegeld" : "geen echte orders")}</div>`;
    const riskSteps = (data.agents || []).find((agent) => agent.id === "risk")?.nextSteps || [];
    if (riskSteps.length) html += `<div class="db-foot db-next"><strong>Wat moet er gebeuren</strong><ul>${riskSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ul></div>`;
  } else if (state.tab === "trades") {
    const reasons = { stop: "Stop geraakt", target: "Doel bereikt", timeout: "Maximale looptijd", "trend-break": "Trend gebroken" };
    const trades = portfolio.recentTrades || [];
    html = `<div class="db-table">${cells("Munt", "Gesloten", "Reden", "Resultaat")}`;
    html += trades.length
      ? trades.map((trade) => `<div class="db-row"><span data-label="Munt"><strong>${escapeHtml(trade.symbol || "—")}/EUR</strong></span><span data-label="Gesloten">${fmtShortDate(trade.at)}</span><span data-label="Reden">${escapeHtml(reasons[trade.reason] || trade.reason || "—")}</span><span data-label="Resultaat" class="${trade.net > 0 ? "positive" : trade.net < 0 ? "negative" : ""}">${fmtEurSigned(trade.net)}</span></div>`).join("")
      : '<div class="db-row db-empty-row"><span>Nog geen afgesloten fictieve trades.</span></div>';
    html += `</div><div class="db-foot">Totaal ${portfolio.closedTrades ?? 0} afgesloten trades · ${portfolio.wins ?? 0} winst / ${portfolio.losses ?? 0} verlies · resultaat ${fmtEurSigned(portfolio.realized)}</div>`;
  } else if (state.tab === "reviews") {
    const types = { published: "Gepubliceerd", opened: "Geopend", closed: "Gesloten", expired: "Verlopen", invalidated: "Ongeldig", cancelled: "Geannuleerd", "signal-rejected": "Afgewezen" };
    const list = portfolio.tradeReviews || [], summary = portfolio.reviewOutcomes || {}, counts = summary.counts || {};
    const side = (entries, cls) => entries?.length ? entries.map((bot) => `<span class="review-bot ${cls}"><b>${escapeHtml(bot.name)}</b> ${escapeHtml(bot.reason)}</span>`).join("") : '<span class="review-none">—</span>';
    const record = (bucket) => !bucket?.n ? "—" : `${bucket.right} goed / ${bucket.wrong} fout${bucket.neutral ? ` · ${bucket.neutral} gelijk` : ""}`;
    const score = (summary.bots || []).filter((bot) => bot.supported?.n || bot.blocked?.n).map((bot) => `<div class="review-score-row"><b>${escapeHtml(bot.name)}</b><span>Steunde ${bot.supported.n}×: ${record(bot.supported)}</span><span>Blokkeerde ${bot.blocked.n}×: ${record(bot.blocked)}</span></div>`).join("");
    const outcome = (item) => {
      const o = item.outcome;
      if (!o) return "";
      if (o.status === "closed") return ` <span class="review-outcome ${o.verdict}">${o.verdict === "win" ? "winst" : o.verdict === "loss" ? "verlies" : "gelijk"}</span>`;
      if (o.status === "rejected-check") return ` <span class="review-outcome ${o.verdict}">4 u: ${fmtPct(o.netReturnPct, true)} · ${o.verdict === "loss" ? "bezwaar terecht" : o.verdict === "win" ? "bezwaar onterecht" : "gelijk"}</span>`;
      if (o.status === "rejected-pending") return ' <span class="review-none">wacht op 4-uurscontrole</span>';
      if (o.status === "rejected-uncheckable") return ' <span class="review-none">geen prijs vastgelegd</span>';
      if (o.status === "unavailable") return ' <span class="review-none">geen verse koers na 4 uur</span>';
      return ' <span class="review-none">geen papertrade</span>';
    };
    const scores = score ? `<div class="review-scores"><div class="review-score-head"><strong>Uitkomst per bot</strong><small>Goed = steunde winst of blokkeerde verlies. Afgewezen signalen: koers na 4 uur, met 0,25% per kant en spread.</small></div>${score}<p class="review-none">${counts.closed || 0} gesloten trade${counts.closed === 1 ? "" : "s"} · ${counts.rejected || 0} afgewezen getoetst${counts.rejectedPending ? ` · ${counts.rejectedPending} wacht` : ""}${counts.noTrade ? ` · ${counts.noTrade} zonder trade` : ""}${counts.rejectedUncheckable ? ` · ${counts.rejectedUncheckable} zonder prijs` : ""}.</p></div>` : "";
    html = scores + (list.length ? `<div class="review-list">${list.slice(0, 8).map((item) => `<article class="review-item"><div class="review-head"><strong>${escapeHtml(types[item.type] || item.type)}</strong>${item.symbol ? `<button type="button" class="sym-link" data-symbol="${escapeHtml(item.symbol)}">${escapeHtml(item.symbol)}/EUR</button>` : ""}<span>${fmtShortDate(item.at)}</span>${isNum(item.net) ? `<b class="${item.net > 0 ? "positive" : item.net < 0 ? "negative" : ""}">${fmtEurSigned(item.net)}</b>` : ""}${outcome(item)}</div>${item.review ? `<div class="review-row"><small>Steunde</small><div>${side(item.review.supporters, "support")}</div></div><div class="review-row"><small>Blokkeerde</small><div>${side(item.review.blockers, "block")}</div></div>` : '<p class="review-none">Geen botreview vastgelegd (trade van vóór deze versie).</p>'}</article>`).join("")}</div><p class="db-foot">WHALE en SIGNAL doen niet mee in de paperbotcontrole. EXIT sluit de trade en telt niet als voorspelling. De review wordt vastgelegd op het moment van de papertrade.</p>` : '<p class="desk-empty">Nog geen papertrade met vastgelegde botreview.</p>');
  } else {
    const positionValue = (portfolio.equity ?? 0) - (portfolio.cash ?? 0);
    const stat = (label, value, tone = "") => `<div class="db-stat"><span>${escapeHtml(label)}</span><strong class="${tone}">${escapeHtml(value)}</strong></div>`;
    const pnlTone = (portfolio.netPnl ?? 0) > 0 ? "positive" : (portfolio.netPnl ?? 0) < 0 ? "negative" : "";
    const roiTone = (portfolio.roiPct ?? 0) > 0 ? "positive" : (portfolio.roiPct ?? 0) < 0 ? "negative" : "";
    html = `<div class="db-stats">${stat("Cash", fmtEur(portfolio.cash))}${stat("Open positie", fmtEur(positionValue))}${stat("Papiervermogen", fmtEur(portfolio.equity), pnlTone)}${stat("Startkapitaal", fmtEur(portfolio.initialCash))}${stat("Netto resultaat", fmtEurSigned(portfolio.netPnl), pnlTone)}${stat("Rendement", fmtPct(portfolio.roiPct, true), roiTone)}</div>`;
  }
  $("#desk-bottom-panel").innerHTML = html;
  document.querySelectorAll("[data-desk-tab]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.deskTab === state.tab)));
}

function renderFreshness() {
  const box = $("#desk-freshness"), text = $("#desk-freshness-text"), retry = $("#desk-retry");
  if (!box || !text) return;
  const at = state.lastSuccess ? fmtClockTime(state.lastSuccess) : null;
  const age = state.lastSuccess ? Date.now() - state.lastSuccess : null;
  const empty = Boolean(state.data) && !(state.data.agents || []).length && !(state.data.markets || []).length;
  const hasData = Boolean(state.data) && !empty;
  let label = "Gegevens laden…", tone = "loading";
  if (state.error) {
    label = hasData ? `Verouderd sinds ${at || "—"} · geen verbinding` : "Geen verbinding";
    tone = hasData ? "stale" : "error";
  } else if (empty) {
    label = "Geen gegevens ontvangen · probeer opnieuw";
    tone = "warn";
  } else if (!state.data) {
    label = "Gegevens laden…";
    tone = "loading";
  } else if (state.stale) {
    label = `Verouderd sinds ${at || "—"} · bijwerken…`;
    tone = "stale";
  } else if (age !== null && age > 60000) {
    label = `Bijgewerkt ${at} · vertraagd`;
    tone = "warn";
  } else if (at) {
    label = `Bijgewerkt ${at} · vers`;
    tone = "ok";
  }
  if (text.textContent !== label) text.textContent = label;
  box.className = `desk-freshness ${tone}`;
  if (retry) retry.hidden = !(state.error || empty);
}

function renderError() {
  const error = $("#desk-error"), warning = $("#desk-warning");
  error.textContent = state.error ? `${state.error}${state.data ? ` · laatste update ${fmtClockTime(state.lastSuccess)}` : ""}` : "";
  const messages = {
    persistent_store_missing: "Geen blijvende opslag gekoppeld: marktdata en bots werken live, maar RISK kan het papierregister niet lezen.",
    persistent_store_unavailable: "Papierregister tijdelijk niet leesbaar; RISK blijft voorzichtig.",
    budget_exhausted: "Dagbudget voor opslag bereikt; RISK kan het papierregister tijdelijk niet lezen.",
    journal_write_failed: "Het journaal kon niet worden opgeslagen; de bots blijven wel live werken.",
    track_record_write_failed: "De staat van dienst kon niet worden opgeslagen; de bots en marktdata blijven live werken.",
    notifications_write_failed: "De meldingen konden niet worden opgeslagen; de bots en marktdata blijven live werken.",
    advice_write_failed: "Het handelsadvies kon niet worden opgeslagen; de adviezen en bots blijven live werken.",
    scoreboard_write_failed: "Het scorebord kon niet worden opgeslagen; de adviezen en bots blijven live werken.",
    regie_portfolio_write_failed: "De REGIE-proefportefeuille kon niet worden opgeslagen; de adviezen blijven live werken."
  };
  const codes = Array.isArray(state.data?.warnings) && state.data.warnings.length
    ? state.data.warnings : state.data?.warning ? [state.data.warning] : [];
  warning.textContent = codes.map((code) => messages[code] || `Aandacht: ${code}`).join(" ");
  renderFreshness();
}

function renderScanStatus() {
  const target = $("#desk-scan-status");
  if (!target) return;
  const age = state.lastSuccess ? Date.now() - state.lastSuccess : null;
  let text = "● LIVE", className = "desk-scan-status";
  if (state.error) { text = "● GEEN VERBINDING"; className += " off"; }
  else if (!state.data) { text = "● LADEN"; className += " warn"; }
  else if (state.stale || (age !== null && age > 60000)) { text = "● VERTRAAGD"; className += " warn"; }
  target.textContent = text;
  target.className = className;
}

const DETAILS_KEY_LIMIT = 120;
const detailsKey = (node) => `${node.closest("[id]")?.id || ""}|${(node.querySelector("summary")?.textContent || "").trim().slice(0, DETAILS_KEY_LIMIT)}`;
function captureViewState() {
  const details = new Map();
  document.querySelectorAll("details").forEach((node) => {
    const key = detailsKey(node);
    if (!details.has(key)) details.set(key, []);
    details.get(key).push(node.open);
  });
  const active = document.activeElement;
  const activeSummary = active && active !== document.body && active.tagName === "SUMMARY" && active.closest("details")
    ? detailsKey(active.closest("details")) : null;
  return {
    details,
    activeId: active && active !== document.body && active.id ? active.id : null,
    activeSummary,
    scrollX: window.scrollX || 0,
    scrollY: window.scrollY || 0
  };
}
function restoreViewState(saved) {
  if (!saved) return;
  document.querySelectorAll("details").forEach((node) => {
    const queue = saved.details.get(detailsKey(node));
    if (queue && queue.length) node.open = queue.shift();
  });
  if (saved.activeId) {
    const active = document.getElementById(saved.activeId);
    if (active && typeof active.focus === "function") {
      try { active.focus({ preventScroll: true }); } catch { /* oude browser */ }
    }
  } else if (saved.activeSummary) {
    const node = [...document.querySelectorAll("details")].find((item) => detailsKey(item) === saved.activeSummary && item.open);
    const summary = node?.querySelector("summary");
    if (summary && typeof summary.focus === "function") {
      try { summary.focus({ preventScroll: true }); } catch { /* oude browser */ }
    }
  }
  if (isNum(saved.scrollY) && (Math.abs((window.scrollY || 0) - saved.scrollY) > 1 || Math.abs((window.scrollX || 0) - saved.scrollX) > 1)) {
    window.scrollTo(saved.scrollX, saved.scrollY);
  }
}
let lastUserActivity = 0;
const markUserActivity = () => { lastUserActivity = Date.now(); };
["pointerdown", "keydown", "touchstart", "wheel", "scroll"].forEach((name) => window.addEventListener(name, markUserActivity, { passive: true, capture: true }));
function autoRefreshPaused() {
  const active = document.activeElement;
  if (active && ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName)) return true;
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (selection && !selection.isCollapsed && String(selection).trim().length > 0) return true;
  return Date.now() - lastUserActivity < 45000;
}

// Laatste bekende stand: bij een wegvallende verbinding of trage start blijft de
// laatst opgehaalde data zichtbaar met een duidelijke "verouderd"-melding.
const CACHE_KEY = "crypto-kansen-desk-cache-v1";
let retryTimer = null;
function readDeskCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached && cached.data && typeof cached.data === "object" && isNum(cached.at)) return cached;
  } catch { /* geen leesbare cache */ }
  return null;
}
function writeDeskCache(data, at) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at, data })); } catch { /* opslag vol of uit */ }
}
function hydrateDeskCache() {
  const cached = readDeskCache();
  if (!cached) return;
  state.data = cached.data;
  state.lastSuccess = cached.at;
  state.stale = true;
  const cachedSymbol = cached.data.selected;
  if (!state.symbol && typeof cachedSymbol === "string" && /^[A-Z0-9]{2,15}$/.test(cachedSymbol)) state.symbol = cachedSymbol;
  const agents = cached.data.agents || [];
  if (!state.agentTouched) state.selectedAgent = cached.data.spotlight?.id || agents[0]?.id || null;
  renderAll();
}
function clearRetry() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
}
function scheduleRetry() {
  if (retryTimer) return;
  const delay = Math.min(60000, 10000 * 2 ** Math.min(3, state.retryCount));
  state.retryCount += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!document.hidden && !state.loading) loadDesk({ fresh: false });
    else scheduleRetry();
  }, delay);
}

// Zware secties pas opbouwen als ze in de buurt van het scherm komen.
const LAZY_RENDERERS = {
  agents: (data) => renderAgents(data),
  research: (data) => renderResearch(data),
  dossiers: (data) => renderDossiers(data),
  shadow: (data) => renderShadowPortfolios(data),
  track: (data) => renderTrackRecord(data),
  lower: (data) => { renderOrderBook(data); renderTrades(data); renderLog(data); },
  next: (data) => renderNextUiMain(data),
  insights: (data) => renderInsights(data),
  system: (data) => renderSystem(data)
};
const lazySections = new Map();
let lazyObserver = null;
function initLazySections() {
  for (const node of document.querySelectorAll("#view-overview [data-lazy-section]")) {
    const key = node.dataset.lazySection;
    if (!LAZY_RENDERERS[key] || lazySections.has(node)) continue;
    lazySections.set(node, { key, ready: false, dirty: false });
  }
  if (typeof IntersectionObserver === "function" && !lazyObserver) {
    lazyObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const meta = lazySections.get(entry.target);
        if (meta && state.data && (meta.dirty || !meta.ready)) renderLazySection(entry.target);
      }
    }, { rootMargin: "400px 0px" });
    for (const node of lazySections.keys()) lazyObserver.observe(node);
  }
}
function renderLazySection(node) {
  const meta = lazySections.get(node);
  if (!meta || !state.data) return;
  LAZY_RENDERERS[meta.key](state.data);
  meta.ready = true;
  meta.dirty = false;
  node.dataset.lazyReady = "true";
}
function nearViewport(node) {
  const rect = node.getBoundingClientRect();
  if (!rect.width && !rect.height) return false;
  const height = window.innerHeight || 0;
  return rect.top <= height + 450 && rect.bottom >= -450;
}
function scheduleLazySections() {
  initLazySections();
  if (!state.data) return;
  for (const [node, meta] of lazySections) {
    if (typeof IntersectionObserver !== "function") { renderLazySection(node); continue; }
    if (nearViewport(node)) {
      if (meta.dirty || !meta.ready) renderLazySection(node);
    } else {
      meta.dirty = true;
    }
  }
}
function ensureLazySection(selector) {
  const node = document.querySelector(selector);
  if (!node) return;
  const section = node.matches?.("[data-lazy-section]") ? node : node.closest?.("[data-lazy-section]");
  if (section && lazySections.has(section) && state.data) renderLazySection(section);
}
// Snel voorbijgescrollde secties (veeg naar beneden, End, ankerlink) krijgen alsnog
// hun inhoud, één voor één, zodat niets leeg achterblijft.
let sweepTimer = null;
const sweepQueue = [];
function drainSweep() {
  const node = sweepQueue.shift();
  if (node && node.isConnected) renderLazySection(node);
  if (sweepQueue.length) setTimeout(drainSweep, 0);
}
function sweepSkippedSections() {
  if (!state.data) return;
  for (const [node, meta] of lazySections) {
    if (meta.ready || sweepQueue.includes(node)) continue;
    if (node.getBoundingClientRect().bottom < 0) sweepQueue.push(node);
  }
  if (sweepQueue.length) setTimeout(drainSweep, 0);
}
window.addEventListener("scroll", () => {
  if (!state.data) return;
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(sweepSkippedSections, 160);
}, { passive: true });

function scrollToSelector(selector) {
  const node = document.querySelector(selector);
  if (node) node.scrollIntoView({ behavior: "smooth", block: "start" });
}

function handleNowJump(jump) {
  if (jump === "advice") { window.dispatchEvent(new CustomEvent("desk:view", { detail: "advice" })); return; }
  if (jump === "risk" || jump === "position-detail") {
    if (state.data) {
      state.tab = jump === "risk" ? "risk" : "positions";
      savePrefs();
      renderBottom(state.data);
    }
    scrollToSelector(".desk-bottom");
    return;
  }
  if (jump === "safety") { scrollToSelector("#extra-safety"); return; }
  if (jump === "actions") { scrollToSelector(".next-action-card"); return; }
  if (jump === "notifications") { scrollToSelector("#desk-notify-card"); return; }
  if (jump === "dossiers") {
    ensureLazySection("[data-lazy-section='dossiers']");
    scrollToSelector("[data-lazy-section='dossiers']"); return;
  }
  if (jump === "insights" || jump === "pattern") {
    ensureLazySection("[data-lazy-section='insights']");
    scrollToSelector("[data-lazy-section='insights']"); return;
  }
  if (jump === "opportunities") { scrollToSelector(".opportunity-card"); return; }
  scrollToSelector("#desk-positions");
}

async function openNotificationItem(item) {
  if (!item) return;
  storeNumber(SEEN_KEY, Math.max(readStoredNumber(SEEN_KEY), item.at || 0));
  if (state.data) renderNotifications(state.data);
  const route = notificationRoute(item);
  const symbol = item.symbol && /^[A-Z0-9]{2,15}$/.test(item.symbol) ? item.symbol : null;
  if (symbol && symbol !== state.symbol && !state.loading) await loadDesk({ symbol, fresh: false });
  if (route.view !== "overview") {
    window.dispatchEvent(new CustomEvent("desk:view", { detail: route.view }));
  } else if (document.querySelector("#view-overview")?.hidden) {
    window.dispatchEvent(new CustomEvent("desk:view", { detail: "overview" }));
  }
  if (route.view === "overview" && route.tab && state.data) {
    state.tab = route.tab;
    savePrefs();
    renderBottom(state.data);
  }
  if (route.section) {
    ensureLazySection(route.section);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const target = document.querySelector(route.section);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    const focus = target?.querySelector?.("summary,button,a[href]");
    if (focus && typeof focus.focus === "function") {
      try { focus.focus({ preventScroll: true }); } catch { /* oude browser */ }
    }
  }
}

function renderAll() {
  const data = state.data;
  if (!data) { renderError(); renderScanStatus(); return; }
  const keep = captureViewState();
  renderError();
  renderDeskNow(data);
  renderHeader(data);
  renderMarkets(data);
  renderChart(data);
  renderChartReadout();
  renderPortfolio(data);
  renderConsensus(data);
  renderNotifications(data);
  renderBottom(data);
  renderDeskExtras(data);
  renderExtraUi(data);
  renderNextUiTop(data);
  renderBotViews(data, { onlyVisible: true });
  const adviceSection = document.querySelector("#view-advice");
  if (!adviceSection || !adviceSection.hidden) renderNextUiAdvice(data);
  scheduleLazySections();
  restoreViewState(keep);
  renderScanStatus();
}

function selectAgent(id) {
  if (!state.data || !id) return;
  state.selectedAgent = id;
  state.agentTouched = true;
  renderAgents(state.data);
  savePrefs();
}

async function loadDesk({ fresh = false, symbol = state.symbol, selfcheck = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), selfcheck ? 30000 : 15000);
  try {
    const params = new URLSearchParams();
    if (symbol) params.set("symbol", symbol);
    if (fresh) params.set("fresh", "1");
    if (selfcheck) params.set("selfcheck", "1");
    const response = await fetch(`/api/desk${params.toString() ? `?${params}` : ""}`, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
    let data = null;
    try { data = await response.json(); } catch { /* keep the Dutch fallback below */ }
    if (!response.ok) {
      if (response.status === 401) throw new Error("Je sessie is verlopen. Log opnieuw in.");
      throw new Error(data?.message || "De live AI-desk is tijdelijk niet bereikbaar.");
    }
    state.data = data;
    if (state.chartPick && data.selected !== state.chartPick.symbol) state.chartPick = null;
    state.symbol = data.selected;
    state.error = null;
    state.stale = false;
    state.retryCount = 0;
    clearRetry();
    state.lastSuccess = Date.now();
    writeDeskCache(data, state.lastSuccess);
    if (selfcheck) { state.selfcheck = data.selfcheck || null; state.selfcheckError = null; }
    const agents = data.agents || [];
    if (state.agentTouched && !agents.some((agent) => agent.id === state.selectedAgent)) state.agentTouched = false;
    if (!state.agentTouched) state.selectedAgent = data.spotlight?.id || agents[0]?.id || null;
    renderAll();
    savePrefs();
    maybeBrowserNotify(data);
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    state.error = timedOut ? "De live AI-desk reageert niet op tijd." : (error instanceof TypeError ? "De live AI-desk is tijdelijk niet bereikbaar." : (error?.message || "De live AI-desk is tijdelijk niet bereikbaar."));
    state.stale = Boolean(state.data);
    renderError();
    renderScanStatus();
    scheduleRetry();
  } finally {
    clearTimeout(timeout);
    state.loading = false;
  }
}

function tick() {
  const clock = $("#desk-clock");
  if (clock) clock.textContent = clockFmt.format(new Date());
  renderScanStatus();
  renderFreshness();
}

let narrowLayout = null;
function placeViewTabs() {
  const topbar = document.querySelector(".desk-topbar"), tabs = document.querySelector(".view-tabs");
  if (!topbar || !tabs) return;
  const narrow = window.matchMedia("(max-width: 760px)").matches;
  if (narrow === narrowLayout) return;
  narrowLayout = narrow;
  if (narrow && tabs.parentElement === topbar) {
    topbar.after(tabs);
    tabs.classList.add("view-tabs-mobile");
  } else if (!narrow && tabs.parentElement !== topbar) {
    const status = topbar.querySelector(".desk-top-status");
    topbar.insertBefore(tabs, status);
    tabs.classList.remove("view-tabs-mobile");
  }
  window.dispatchEvent(new Event("desk:render"));
}
placeViewTabs();
window.addEventListener("resize", placeViewTabs, { passive: true });
window.addEventListener("orientationchange", placeViewTabs, { passive: true });

$("#desk-dossier-filters").addEventListener("click", (event) => {
  const button = event.target.closest("[data-dossier-status]");
  if (!button) return;
  state.dossierStatus = button.dataset.dossierStatus || "all";
  if (state.data) renderDossiers(state.data);
});
$("#desk-dossier-filters").addEventListener("change", (event) => {
  if (event.target.id !== "desk-dossier-gap") return;
  state.dossierGap = event.target.value || "all";
  if (state.data) renderDossiers(state.data);
});
$("#desk-markets").addEventListener("click", (event) => {
  const button = event.target.closest("[data-symbol]");
  if (!button || button.dataset.symbol === state.symbol) return;
  loadDesk({ symbol: button.dataset.symbol, fresh: false });
});
$("#desk-agents").addEventListener("click", (event) => {
  const button = event.target.closest("[data-agent]");
  if (button) selectAgent(button.dataset.agent);
});
$("#desk-consensus").addEventListener("click", (event) => {
  const button = event.target.closest("[data-agent]");
  if (button) selectAgent(button.dataset.agent);
});
$("#desk-track").addEventListener("click", (event) => {
  const button = event.target.closest("[data-agent]");
  if (button) selectAgent(button.dataset.agent);
});
$("#desk-track-tabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-track-horizon]");
  if (!button) return;
  state.trackHorizon = button.dataset.trackHorizon;
  savePrefs();
  if (state.data) renderTrackRecord(state.data);
});
$("#desk-log-filter").addEventListener("change", (event) => {
  state.logFilter = event.target.value || "all";
  savePrefs();
  if (state.data) renderLog(state.data);
});
document.addEventListener("click", (event) => {
  const notify = event.target.closest?.(".notify-item");
  if (notify) {
    const item = getNotificationItem(notify);
    if (item) openNotificationItem(item);
    return;
  }
  const jump = event.target.closest?.("[data-now-jump]");
  if (jump) { handleNowJump(jump.dataset.nowJump); return; }
  const opp = event.target.closest?.("[data-opp-symbol]");
  if (opp) {
    const symbol = opp.dataset.oppSymbol;
    if (symbol) { loadDesk({ symbol }); requestAnimationFrame(() => scrollToSelector(".desk-main")); }
    return;
  }
  const button = event.target.closest(".sym-link[data-symbol], .research-sym[data-symbol], .bv-symbol[data-symbol]");
  if (!button) return;
  const symbol = button.dataset.symbol;
  if (!symbol) return;
  if (button.matches(".bv-symbol")) window.dispatchEvent(new CustomEvent("desk:view", { detail: "overview" }));
  if (symbol === state.symbol) return;
  loadDesk({ symbol });
});
$("#desk-unread-link")?.addEventListener("click", (event) => {
  event.preventDefault();
  if (document.querySelector("#view-overview")?.hidden) window.dispatchEvent(new CustomEvent("desk:view", { detail: "overview" }));
  requestAnimationFrame(() => scrollToSelector("#desk-notify-card"));
});
$("#desk-notify-enable").addEventListener("click", async () => {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    const items = state.data?.notifications?.items || [];
    storeNumber(BROWSER_KEY, items.reduce((top, item) => Math.max(top, item.at || 0), 0));
  }
  if (state.data) renderNotifications(state.data);
});
$("#desk-notify-read").addEventListener("click", () => {
  const items = state.data?.notifications?.items || [];
  storeNumber(SEEN_KEY, items.reduce((top, item) => Math.max(top, item.at || 0), 0));
  if (state.data) renderNotifications(state.data);
});
window.addEventListener("popstate", () => {
  const prefs = readPrefs();
  state.tab = prefs.tab; state.trackHorizon = prefs.horizon; state.logFilter = prefs.log;
  state.agentTouched = Boolean(prefs.bot); if (prefs.bot) state.selectedAgent = prefs.bot;
  if (prefs.symbol && prefs.symbol !== state.symbol) loadDesk({ symbol: prefs.symbol });
  else if (state.data) renderAll();
});
$("#desk-selfcheck").addEventListener("click", async () => {
  const button = $("#desk-selfcheck");
  if (state.loading) return;
  state.selfcheckError = null;
  button.disabled = true;
  button.textContent = "Test loopt…";
  await loadDesk({ fresh: true, selfcheck: true });
  if (state.error) state.selfcheckError = state.error;
  button.disabled = false;
  button.textContent = "Zelftest";
  renderSelfcheck();
});
document.querySelectorAll("[data-desk-tab]").forEach((button) => button.addEventListener("click", () => {
  state.tab = button.dataset.deskTab || "positions";
  savePrefs();
  renderBottom(state.data);
}));
$("#refresh").addEventListener("click", () => loadDesk({ fresh: true }));
$("#desk-retry")?.addEventListener("click", () => loadDesk({ fresh: true }));
$("#desk-chart")?.addEventListener("click", (event) => pickChartCandle(event.clientX));
window.addEventListener("desk:render", () => {
  if (!state.data) return;
  renderBotViews(state.data, { onlyVisible: true });
  const adviceSection = document.querySelector("#view-advice");
  if (!adviceSection || !adviceSection.hidden) renderNextUiAdvice(state.data);
  scheduleLazySections();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadDesk({ fresh: true }); });
window.addEventListener("online", () => {
  if (state.error || state.stale) { state.retryCount = 0; clearRetry(); loadDesk({ fresh: true }); }
});
setInterval(() => { if (!document.hidden && !autoRefreshPaused()) loadDesk({ fresh: false }); }, 20000);
setInterval(tick, 1000);
hydrateDeskCache();
tick();
loadDesk({ fresh: true });
