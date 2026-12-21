// Live AI desk view: market strip, chart, paper portfolio, ten bots, order
// book, trades, bot log and bottom tabs. This module only reads /api/desk and
// never places an order or changes the paper register.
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
const state = { data: null, symbol: null, selectedAgent: null, agentTouched: false, tab: "positions", loading: false, lastSuccess: 0, error: null };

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
function fmtClockTime(at) { return isNum(at) ? clockFmt.format(new Date(at)) : "—"; }
function fmtShortTime(at) { return isNum(at) ? shortTimeFmt.format(new Date(at)) : "—"; }
function fmtShortDate(at) { return isNum(at) ? shortDateFmt.format(new Date(at)) : "—"; }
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
    ${timeLabels}${bubble}
  </svg>`;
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

function renderAgentDetail(agent) {
  const target = $("#desk-agent-detail");
  if (!agent) { target.innerHTML = ""; return; }
  const findings = (agent.findings || []).map((finding) =>
    `<li><span>${escapeHtml(finding.label)}</span><strong class="${toneClass(finding.tone)}">${escapeHtml(finding.value)}</strong></li>`).join("");
  target.innerHTML = `<div class="ad-head" style="--bot:${escapeHtml(agent.color)}">${orb(agent.color, "ad-orb")}<div class="ad-title"><p><strong style="color:${escapeHtml(agent.color)}">${escapeHtml(agent.name)}</strong> <span class="chip">${escapeHtml(agent.role)}</span> <span class="chip ad-status ${toneClass(agent.tone)}">${escapeHtml(agent.status)}</span></p><p class="ad-character">${escapeHtml(agent.character)}</p></div></div><div class="ad-body"><p class="ad-headline">${escapeHtml(agent.headline)}</p><p class="ad-summary">${escapeHtml(agent.summary)}</p>${findings ? `<ul class="ad-findings">${findings}</ul>` : ""}</div>`;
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
  const entries = data.log || [], target = $("#desk-log");
  target.innerHTML = entries.length
    ? entries.map((entry) => `<div class="log-row"><span class="log-time">${fmtClockTime(entry.at)}</span><span class="log-agent" style="color:${escapeHtml(entry.color || "#93c5fd")}">${escapeHtml(entry.name || "")}</span><span class="log-text">${escapeHtml(entry.text || "")}</span></div>`).join("")
    : '<p class="desk-empty">Nog geen botmeldingen.</p>';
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
      html += `<div class="db-row"><span><strong>${escapeHtml(portfolio.position.symbol)}/EUR</strong></span><span>Long (papier)</span><span>${fmtEur(portfolio.position.entry)}</span><span>${portfolio.position.mark === null ? "—" : fmtEur(portfolio.position.mark)}</span><span class="${toneClass(pnlTone)}">${isNum(portfolio.position.openPnlPct) ? fmtPct(portfolio.position.openPnlPct, true) : "—"}</span><span class="positive">BEWAKEN</span></div>`;
    } else if (portfolio.pending) {
      html += `<div class="db-row"><span><strong>${escapeHtml(portfolio.pending.symbol)}/EUR</strong></span><span>Koopzone</span><span>${fmtEur(portfolio.pending.entryLow)} – ${fmtEur(portfolio.pending.entry)}</span><span>—</span><span>—</span><span class="warning">WACHT OP INSTAP</span></div>`;
    } else {
      const market = (data.markets || []).find((row) => row.symbol === data.selected);
      html += `<div class="db-row"><span><strong>${escapeHtml(data.selected)}/EUR</strong></span><span>Flat</span><span>—</span><span>${market ? `€${fmtPrice(market.mid)}` : "—"}</span><span>—</span><span class="positive">SCANNING</span></div>`;
    }
    html += "</div>";
  } else if (state.tab === "risk") {
    const checks = governor.checks || {}, rules = governor.rules || {};
    const stat = (label, value, ok, note = "") => `<div class="db-stat"><span>${escapeHtml(label)}</span><strong class="${ok === true ? "positive" : ok === false ? "negative" : ""}">${escapeHtml(value)}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ""}</div>`;
    html = `<div class="db-stats">${stat("Dagverlies", fmtPct((governor.dailyLoss ?? 0) * 100), checks.dailyLoss, `max ${fmtPct((rules.maxDailyLoss ?? 0) * 100)}`)}${stat("Totaalverlies", fmtPct((governor.totalLoss ?? 0) * 100), checks.totalLoss, `max ${fmtPct((rules.maxTotalLoss ?? 0) * 100)}`)}${stat("Open posities", `${governor.openPositions ?? 0} / ${rules.maxPositions ?? 1}`, checks.maxPositions)}${stat("Minuutplanner", plannerLabel(planner), Boolean(planner.ready), plannerNote(planner))}${stat("Harde stop", `−${fmtNum(Math.abs(portfolio.hardStopPct ?? 0), 2)}%`, null, "per positie")}${stat("Handelsmodus", data.mode === "live" ? "Actief (live)" : "Fictief (papier)", data.mode !== "live" ? true : null, data.mode === "live" ? "echte orders gespiegeld" : "geen echte orders")}</div>`;
  } else if (state.tab === "trades") {
    const reasons = { stop: "Stop geraakt", target: "Doel bereikt", timeout: "Maximale looptijd", "trend-break": "Trend gebroken" };
    const trades = portfolio.recentTrades || [];
    html = `<div class="db-table">${cells("Munt", "Gesloten", "Reden", "Resultaat")}`;
    html += trades.length
      ? trades.map((trade) => `<div class="db-row"><span><strong>${escapeHtml(trade.symbol || "—")}/EUR</strong></span><span>${fmtShortDate(trade.at)}</span><span>${escapeHtml(reasons[trade.reason] || trade.reason || "—")}</span><span class="${trade.net > 0 ? "positive" : trade.net < 0 ? "negative" : ""}">${fmtEurSigned(trade.net)}</span></div>`).join("")
      : '<div class="db-row db-empty-row"><span>Nog geen afgesloten fictieve trades.</span></div>';
    html += `</div><div class="db-foot">Totaal ${portfolio.closedTrades ?? 0} afgesloten trades · ${portfolio.wins ?? 0} winst / ${portfolio.losses ?? 0} verlies · resultaat ${fmtEurSigned(portfolio.realized)}</div>`;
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

function renderError() {
  const error = $("#desk-error"), warning = $("#desk-warning");
  error.textContent = state.error ? `${state.error}${state.data ? ` · laatste update ${fmtClockTime(state.lastSuccess)}` : ""}` : "";
  const messages = {
    persistent_store_missing: "Geen blijvende opslag gekoppeld: marktdata en bots werken live, maar RISK kan het papierregister niet lezen.",
    persistent_store_unavailable: "Papierregister tijdelijk niet leesbaar; RISK blijft voorzichtig.",
    budget_exhausted: "Dagbudget voor opslag bereikt; RISK kan het papierregister tijdelijk niet lezen.",
    journal_write_failed: "Het journaal kon niet worden opgeslagen; de bots blijven wel live werken."
  };
  warning.textContent = state.data?.warning ? (messages[state.data.warning] || `Aandacht: ${state.data.warning}`) : "";
}

function renderScanStatus() {
  const target = $("#desk-scan-status");
  const age = state.lastSuccess ? Date.now() - state.lastSuccess : null;
  let text = "● LIVE", className = "desk-scan-status";
  if (state.error) { text = "● GEEN VERBINDING"; className += " off"; }
  else if (!state.data) { text = "● LADEN"; className += " warn"; }
  else if (age !== null && age > 60000) { text = "● VERTRAAGD"; className += " warn"; }
  target.textContent = text;
  target.className = className;
}

function renderAll() {
  const data = state.data;
  if (!data) { renderError(); renderScanStatus(); return; }
  renderError();
  renderHeader(data);
  renderMarkets(data);
  renderChart(data);
  renderPortfolio(data);
  renderAgents(data);
  renderOrderBook(data);
  renderTrades(data);
  renderLog(data);
  renderBottom(data);
  renderScanStatus();
}

async function loadDesk({ fresh = false, symbol = state.symbol } = {}) {
  if (state.loading) return;
  state.loading = true;
  try {
    const params = new URLSearchParams();
    if (symbol) params.set("symbol", symbol);
    if (fresh) params.set("fresh", "1");
    const response = await fetch(`/api/desk${params.toString() ? `?${params}` : ""}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    let data = null;
    try { data = await response.json(); } catch { /* keep the Dutch fallback below */ }
    if (!response.ok) throw new Error(data?.message || "De live AI-desk is tijdelijk niet bereikbaar.");
    state.data = data;
    state.symbol = data.selected;
    state.error = null;
    state.lastSuccess = Date.now();
    const agents = data.agents || [];
    if (state.agentTouched && !agents.some((agent) => agent.id === state.selectedAgent)) state.agentTouched = false;
    if (!state.agentTouched) state.selectedAgent = data.spotlight?.id || agents[0]?.id || null;
    renderAll();
  } catch (error) {
    state.error = error?.message || "De live AI-desk is tijdelijk niet bereikbaar.";
    renderError();
    renderScanStatus();
  } finally {
    state.loading = false;
  }
}

function tick() {
  const clock = $("#desk-clock");
  if (clock) clock.textContent = clockFmt.format(new Date());
  renderScanStatus();
}

$("#desk-markets").addEventListener("click", (event) => {
  const button = event.target.closest("[data-symbol]");
  if (!button || button.dataset.symbol === state.symbol) return;
  loadDesk({ symbol: button.dataset.symbol, fresh: false });
});
$("#desk-agents").addEventListener("click", (event) => {
  const button = event.target.closest("[data-agent]");
  if (!button || !state.data) return;
  state.selectedAgent = button.dataset.agent;
  state.agentTouched = true;
  renderAgents(state.data);
});
document.querySelectorAll("[data-desk-tab]").forEach((button) => button.addEventListener("click", () => {
  state.tab = button.dataset.deskTab || "positions";
  renderBottom(state.data);
}));
$("#refresh").addEventListener("click", () => loadDesk({ fresh: true }));
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadDesk({ fresh: true }); });
setInterval(() => { if (!document.hidden) loadDesk({ fresh: false }); }, 20000);
setInterval(tick, 1000);
tick();
loadDesk({ fresh: true });
