import "./desk.js";

const euro = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", maximumFractionDigits: 4 });
const pct = new Intl.NumberFormat("nl-NL", { signDisplay: "always", maximumFractionDigits: 2 });
const EXECUTION_COST_RATE = 0.0025;
let latestLedger = null;
let latestMarket = null;
let priceChartGeom = null, priceChartPick = null, equityChartGeom = null, equityChartPick = null;
let coingeckoDemoConfigured = false;
let liveLogLoadedAt = 0;

const entryReasons = {'volume-breakout':'uitbraak met volume', 'successful-retest':'steun houdt na terugtest',
  'vertical-spike':'prijspiek niet najagen', 'quote-not-fresh':'geen verse bied- en laatprijs',
  'wide-spread':'spread te breed', 'candles-missing':'koerskaarsen ontbreken', 'hour-conflict':'1u-trend bevestigt niet',
  'trend-unconfirmed':'trend nog niet bevestigd', 'failed-retest':'terugtest is mislukt',
  'too-far-from-level':'koers te ver van uitbraakniveau', 'level-not-held':'niveau houdt niet',
  'false-breakout':'schijnuitbraak', 'no-confirmed-break':'nog geen bevestigde uitbraak',
  'low-breakout-volume':'te weinig volume bij uitbraak'};
function candidateCard(item) {
  const economics=item.economics;
  item = {...item, symbol: escapeHtml(item.symbol), name: escapeHtml(item.name)};
  const reasons = [
    item.liquid ? "voldoende liquiditeit" : "liquiditeit onvoldoende",
    item.verticalMove ? "verticale beweging: niet najagen" : "geen verticale 24u-piek",
    item.technical?.aligned ? "5m/15m bevestigd met steun op 1u/4u/1d" : "tijdframes nog niet uitgelijnd",
    item.technical?.volumeConfirmed ? "volume bevestigd" : "volume nog onder bevestiging",
    item.entryRule ? 'Fictief instapfilter: '+(entryReasons[item.entryRule.reason]||'onbekend') : ''
  ];
  return '<article class="candidate"><div><span class="rank">' + item.symbol +
    "</span><h3>" + item.name + "</h3><p>" + reasons.join(" · ") +
    '</p></div><div class="quote"><strong>' + euro.format(item.eurPrice) +
    '</strong><span class="' + (item.change24h >= 0 ? "positive" : "negative") + '">' +
    pct.format(item.change24h) + "%</span><small>score " + item.score + "/100 · " +
    (item.status === "confirmed-watch" ? "technisch bevestigd, wacht op koopzone" : "watchlist") +
    "</small>"+(economics?'<small>Bitvavo spread '+pct.format(economics.spreadPercent)+'% ('+euro.format(economics.spreadEurAtSize)+' bij inzet '+euro.format(economics.allocation)+') · bij indicatieve +5%: bruto '+euro.format(economics.gross)+', kosten '+euro.format(economics.fees)+', netto '+euro.format(economics.net)+' · geen gepubliceerde instap</small>':'')+"</div></article>";
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function chartScale(values, top, height) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = Math.max(high - low, Math.abs(high) * 0.01, 0.000001);
  return { low, high, y: value => top + height - ((value - low) / range) * height };
}

function markerX(candles, at, left, width) {
  const closest = candles.reduce((best, candle, index) => Math.abs(candle.timestamp - at) < Math.abs(candles[best].timestamp - at) ? index : best, 0);
  return left + (closest + .5) * (width / candles.length);
}

function renderPriceChart(market, ledger) {
  const target = document.querySelector("#price-chart");
  const chart = market.chart;
  const candles = chart?.candles || [];
  if (!candles.length) { target.innerHTML = '<p class="chart-empty">Geen bruikbare koerskaarsen beschikbaar voor de handelsgrafiek.</p>'; return; }
  const width = 900, height = 320, left = 58, right = 18, top = 24, bottom = 34, plotWidth = width - left - right, plotHeight = height - top - bottom;
  const scale = chartScale(candles.flatMap(candle => [candle.low, candle.high]), top, plotHeight);
  const candleWidth = Math.max(2, plotWidth / candles.length * .62);
  const quote = market.quotes?.[chart.symbol];
  const grid = Array.from({ length: 5 }, (_, index) => {
    const value = scale.low + (scale.high - scale.low) * index / 4;
    const y = scale.y(value);
    return `<path class="chart-grid" d="M${left} ${y}H${width - right}"/><text class="chart-axis" x="4" y="${y + 4}">${euro.format(value)}</text>`;
  }).join("");
  const bars = candles.map((candle, index) => {
    const x = left + (index + .5) * (plotWidth / candles.length), up = candle.close >= candle.open;
    const color = up ? "#4fea9a" : "#ff8b8b", bodyTop = scale.y(Math.max(candle.open, candle.close)), bodyHeight = Math.max(2, Math.abs(scale.y(candle.open) - scale.y(candle.close)));
    return `<path stroke="${color}" d="M${x} ${scale.y(candle.high)}V${scale.y(candle.low)}"/><rect fill="${color}" x="${x - candleWidth / 2}" y="${bodyTop}" width="${candleWidth}" height="${bodyHeight}"/>`;
  }).join("");
  const markers = (ledger.events || []).filter(event => (event.type === "opened" || event.type === "closed") && event.symbol === chart.symbol).map(event => {
    const buy = event.type === "opened", x = markerX(candles, event.at, left, plotWidth), y = scale.y(event.price), labelY = Math.max(16, buy ? y + 28 : y - 12);
    return `<path stroke="${buy ? '#4fea9a' : '#ff6b6b'}" d="M${x} ${y}V${labelY - (buy ? 13 : -3)}"/><rect fill="${buy ? '#2bbf6d' : '#d84646'}" x="${x - 20}" y="${labelY - 14}" width="40" height="18" rx="4"/><text fill="#07100d" font-size="10" font-weight="800" text-anchor="middle" x="${x}" y="${labelY - 1}">${buy ? "BUY" : "SELL"}</text>`;
  }).join("");
  const current = quote ? `<path class="chart-price" d="M${left} ${scale.y(quote.bid)}H${width - right}"/><text class="chart-axis" x="${width - right}" y="${scale.y(quote.bid) - 6}" text-anchor="end">Nu ${euro.format(quote.bid)}</text>` : "";
  const pickIdx = priceChartPick?.symbol === chart.symbol ? candles.findIndex(candle => candle.timestamp === priceChartPick.at) : -1;
  const pickLine = pickIdx >= 0 ? `<line class="chart-pick" x1="${left + (pickIdx + .5) * (plotWidth / candles.length)}" x2="${left + (pickIdx + .5) * (plotWidth / candles.length)}" y1="${top}" y2="${height - bottom}"/>` : "";
  priceChartGeom = { candles, left, plotWidth, width, symbol: chart.symbol };
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-label="${escapeHtml(chart.symbol)} koerskaarsen met fictieve koop- en verkoopmarkers"><title>${escapeHtml(chart.symbol)} · 1 uur koerskaarsen</title>${grid}${current}${pickLine}${bars}${markers}<text class="chart-axis" x="${left}" y="${height - 10}">${new Date(candles[0].timestamp).toLocaleString("nl-NL", { day: "2-digit", month: "short" })}</text><text class="chart-axis" x="${width - right}" y="${height - 10}" text-anchor="end">${new Date(candles.at(-1).timestamp).toLocaleString("nl-NL", { day: "2-digit", month: "short", hour: "2-digit" })}</text></svg>`;
}

function renderEquityChart(market, ledger) {
  const target = document.querySelector("#equity-chart"), events = ledger.events || [];
  let balance = ledger.initialCash, points = [{ at: ledger.startedAt || Date.now(), value: balance }];
  for (const event of events) if (event.type === "closed") { balance += event.net; points.push({ at: event.at, value: balance }); }
  const position = ledger.position, quote = position && market.quotes?.[position.symbol];
  if (position && quote) points.push({ at: Date.now(), value: ledger.cash + position.units * quote.bid * (1 - EXECUTION_COST_RATE) });
  if (points.length === 1) points.push({ at: Date.now(), value: balance });
  const width = 900, height = 210, left = 58, right = 18, top = 24, bottom = 30, plotWidth = width - left - right, plotHeight = height - top - bottom;
  const scale = chartScale(points.map(point => point.value), top, plotHeight);
  const path = points.map((point, index) => `${index ? "L" : "M"}${left + index * (plotWidth / Math.max(1, points.length - 1))} ${scale.y(point.value)}`).join(" ");
  const labels = [scale.low, (scale.low + scale.high) / 2, scale.high].map(value => `<text class="chart-axis" x="4" y="${scale.y(value) + 4}">${euro.format(value)}</text>`).join("");
  const eqX = pointIndex => left + pointIndex * (plotWidth / Math.max(1, points.length - 1));
  const pickIdx = Number.isInteger(equityChartPick?.index) && equityChartPick.index < points.length ? equityChartPick.index : -1;
  const pickMark = pickIdx >= 0 ? `<line class="chart-pick" x1="${eqX(pickIdx)}" x2="${eqX(pickIdx)}" y1="${top}" y2="${height - bottom}"/><circle fill="#4fea9a" cx="${eqX(pickIdx)}" cy="${scale.y(points[pickIdx].value)}" r="5"/>` : "";
  equityChartGeom = { points, left, plotWidth, width };
  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-label="Vermogenscurve van fictieve handel"><title>Vermogenscurve</title><path class="chart-grid" d="M${left} ${top}V${height - bottom}H${width - right}"/>${labels}<path class="chart-equity" d="${path}"/>${pickMark}<circle fill="#4fea9a" cx="${left + plotWidth}" cy="${scale.y(points.at(-1).value)}" r="5"/><text class="chart-axis" x="${width - right}" y="${height - 9}" text-anchor="end">${euro.format(points.at(-1).value)}</text></svg>`;
}

function renderPriceReadout() {
  const target = document.querySelector("#price-chart-readout");
  if (!target) return;
  const candle = priceChartPick && priceChartGeom?.symbol === priceChartPick.symbol ? priceChartGeom.candles.find(item => item.timestamp === priceChartPick.at) : null;
  if (!candle) { target.textContent = "Tik op de grafiek om een candle te lezen."; return; }
  const clock = new Date(candle.timestamp).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });
  target.textContent = `${clock} · open ${euro.format(candle.open)} · hoog ${euro.format(candle.high)} · laag ${euro.format(candle.low)} · slot ${euro.format(candle.close)}`;
}

function renderEquityReadout() {
  const target = document.querySelector("#equity-chart-readout");
  if (!target) return;
  const point = Number.isInteger(equityChartPick?.index) ? equityChartGeom?.points[equityChartPick.index] : null;
  if (!point) { target.textContent = "Tik op de grafiek om een punt te lezen."; return; }
  target.textContent = `${dateTime(point.at)} · fictief vermogen ${euro.format(point.value)}`;
}

function pickLegacyPriceChart(clientX) {
  const geom = priceChartGeom, svg = document.querySelector("#price-chart svg");
  if (!geom || !geom.candles.length || !svg || !latestMarket || !latestLedger) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const x = ((clientX - rect.left) / rect.width) * geom.width;
  const index = Math.max(0, Math.min(geom.candles.length - 1, Math.floor((x - geom.left) / (geom.plotWidth / geom.candles.length))));
  priceChartPick = { symbol: geom.symbol, at: geom.candles[index].timestamp };
  renderPriceChart(latestMarket, latestLedger);
  renderPriceReadout();
}

function pickLegacyEquityChart(clientX) {
  const geom = equityChartGeom, svg = document.querySelector("#equity-chart svg");
  if (!geom || geom.points.length < 2 || !svg || !latestMarket || !latestLedger) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const x = ((clientX - rect.left) / rect.width) * geom.width;
  const index = Math.max(0, Math.min(geom.points.length - 1, Math.round(((x - geom.left) / geom.plotWidth) * (geom.points.length - 1))));
  equityChartPick = { index };
  renderEquityChart(latestMarket, latestLedger);
  renderEquityReadout();
}

function renderTradingMonitor(market, ledger) {
  const position = ledger.position, quote = position && market.quotes?.[position.symbol];
  const marketValue = position && quote ? position.units * quote.bid * (1 - EXECUTION_COST_RATE) : 0;
  const openPnl = position && quote ? marketValue - position.allocation : null;
  const equity = ledger.cash + marketValue;
  document.querySelector("#paper-equity").textContent = euro.format(equity);
  document.querySelector("#paper-equity-detail").textContent = position ? "Cash plus actuele fictieve positie" : "Gerealiseerd saldo na kosten";
  document.querySelector("#paper-open-pnl").textContent = openPnl === null ? "—" : euro.format(openPnl);
  document.querySelector("#paper-open-pnl").className = openPnl > 0 ? "positive" : openPnl < 0 ? "negative" : "";
  document.querySelector("#paper-open-pnl-detail").textContent = position ? `${position.symbol} · instap ${euro.format(position.entry)}` : "Geen open fictieve positie";
  const pending = ledger.pending;
  document.querySelector("#paper-trade-status").textContent = position ? "Fictief gekocht" : pending ? "Koopzone actief" : ledger.reviewedAt ? "Proef afgerond" : "Wachten";
  document.querySelector("#paper-trade-detail").textContent = position ? `${position.symbol} · doel ${euro.format(position.target)}` : pending ? `${pending.symbol} · wacht op instap` : "Alleen bevestigde signalen";
  document.querySelector("#paper-activity").textContent = market.chart?.candles?.length ? `${market.chart.symbol} · gesloten ${market.chart.interval}-kaarsen` : "Koersgrafiek niet beschikbaar";
  latestLedger = ledger;
  renderPriceChart(market, ledger);
  renderEquityChart(market, ledger);
  renderPriceReadout();
  renderEquityReadout();
}

document.querySelector('#export-ledger').addEventListener('click', async () => {
  const status=document.querySelector('#ledger-status');
  try {
    const response=await fetch('/api/status');
    if(!response.ok) throw Error('Register is nog niet aangesloten op deze hosting.');
    const data=await response.json();
    if(!data.ledger) throw Error('Register niet aangesloten');
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='fictief-handelsregister.json';link.click();URL.revokeObjectURL(url);
    status.textContent='Register gedownload.';
  } catch {status.textContent='Register niet beschikbaar. Start de zelfstandige server voor het opgeslagen register.';}
});

document.querySelector('#export-research').addEventListener('click',async()=>{
  const target=document.querySelector('#research-export-status');
  try {
    const response=await fetch('/api/research');
    if (!response.ok) throw Error('Meetgegevens momenteel niet bereikbaar');
    const result=await response.json();
    const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='schaduwanalyse-bitvavo.json';link.click();URL.revokeObjectURL(url);
    target.textContent='Meetgegevens gedownload.';
  } catch(error) {target.textContent=error.message;}
});

function dateTime(value) { return value ? new Date(value).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" }) : "—"; }
function ageLabel(ms) { return Number.isFinite(ms) && ms >= 0 ? Math.round(ms/60000)+' min' : 'onbekend'; }
const plannerVerdicts = {healthy:'op schema',rebuilding:'herbouwt de zes-minutencontrole',late:'te laat',stopped:'gestopt',no_delivery:'nog geen oproepen'};
function plannerLine(planner) {
  if (!planner?.lastAt) return 'Minuutplanner: nog geen vertrouwde minuutoproep ontvangen. Controleer de scheduler en of CRON_SECRET overeenkomt.';
  return [
    'Minuutplanner: ' + (plannerVerdicts[planner.verdict] || planner.verdict),
    'laatste oproep ' + ageLabel(planner.ageMs) + ' geleden',
    planner.expected ? (planner.missing
      ? `${planner.received} van ${planner.expected} verwachte minuutoproepen verwerkt (${planner.coveragePercent}% dekking), ${planner.missing} ontbrekend`
      : `${planner.received} verwerkte minuutoproepen vandaag, geen ontbrekende minuten`) : null,
    planner.streak ? `reeks ${planner.streak} opeenvolgende controles` : null,
    planner.alert ? `WAARSCHUWING: ${planner.alert.missed} ontbrekende oproepen; nieuwe instappen vereisen opnieuw zes geldige controles` : null
  ].filter(Boolean).join(' · ');
}

const MODE_PHRASE = 'ACTIEF HANDELEN';
const modeNames = {live:'Actief · echte Bitvavo-orders', paper:'Fictief · alles virtueel'};
function renderMode(trading) {
  const status = document.querySelector('#mode-status');
  if (!trading) { status.textContent = 'Handelmodus niet beschikbaar.'; return; }
  const live = trading.mode === 'live';
  const badge = document.querySelector('#mode-badge');
  badge.textContent = live ? 'Actief' : 'Fictief';
  badge.className = live ? 'danger' : '';
  document.querySelector('#mode-paper').disabled = !live;
  const record = trading.paperRecord || {};
  const caps = trading.caps || {};
  const capText = caps.maxOrderEur === null || caps.maxOrderEur === undefined
    ? 'geen vast orderplafond: inzet volgt papierbot en vrij saldo'
    : `max ${euro.format(Number(caps.maxOrderEur) || 0)} per order`;
  const lossText = caps.dailyLossEur === null || caps.dailyLossEur === undefined
    ? `dagverliesstop ${Math.round((Number(caps.dailyLossPct) || 0.1) * 100)}% van live saldo`
    : `dagverliesstop ${euro.format(Number(caps.dailyLossEur) || 0)}`;
  const layeredText = `weekstop ${Math.round((Number(caps.weeklyLossPct) || 0.2) * 100)}% · totaalstop ${Math.round((Number(caps.totalLossPct) || 0.3) * 100)}% · risico per trade ${Math.round((Number(caps.riskPerTradePct) || 0.02) * 100)}% · inzet max ${Math.round((Number(caps.maxExposurePct) || 1) * 100)}% · herstelpauze ${Number(caps.recoveryPauseHours ?? 24)} u na ${Number(caps.maxConsecutiveLosses ?? 3)} verliezen op rij of een automatische stop`;
  status.textContent = [
    modeNames[trading.mode] || trading.mode,
    capText, lossText, layeredText,
    trading.pauseUntil && Number(trading.pauseUntil) > Date.now() ? `herstelpauze tot ${dateTime(trading.pauseUntil)}` : null,
    trading.lastStop ? `vorige stop: ${trading.lastStop.reason}${Number.isFinite(trading.lastStop.at) ? ` (${dateTime(trading.lastStop.at)})` : ""}` : null,
    `paperrecord ${record.wins || 0} winst / ${record.losses || 0} verlies, resultaat ${euro.format(Number(record.realized) || 0)}`,
    trading.blocked ? `gestopt door ${trading.blocked.reason}; zet eerst fictief en daarna opnieuw actief` : null,
    trading.position ? `echte positie ${trading.position.symbol} · inleg ${euro.format(Number(trading.position.spentEur) || 0)}` : null,
    trading.stopOrder ? `beschermende stop ${trading.stopOrder.symbol} @ ${euro.format(Number(trading.stopOrder.triggerPrice) || 0)} (${trading.stopOrder.status})` : null,
    trading.stopCheck ? (trading.stopCheck.ok ? `stop gecontroleerd ${dateTime(trading.stopCheck.checkedAt)}` : `STOPCONTROLE: ${trading.stopCheck.problem || "onbekend"}${trading.stopCheck.reason ? ` (${trading.stopCheck.reason})` : ""}`) : null,
    trading.reconciliation ? (trading.reconciliation.ok ? `rekeningcontrole ok${trading.reconciliation.warnings ? ` · ${trading.reconciliation.warnings} aandachtspunt${trading.reconciliation.warnings === 1 ? "" : "en"}` : ""}` : `REKENINGCONTROLE: ${(trading.reconciliation.issues || []).find((row) => row.severity === "blocker")?.text || "verschil gevonden"}`) : null,
    trading.canaryActive && trading.canaryEur ? `canary eerste order max ${euro.format(Number(trading.canaryEur) || 0)}` : null,
    trading.lastDepth ? `laatste dieptecontrole ${trading.lastDepth.checked ? (trading.lastDepth.ok ? 'ok' : trading.lastDepth.reason || 'geblokkeerd') : 'niet beschikbaar'}${Number.isFinite(trading.lastDepth.slippagePct) ? ' · slippage ' + Number(trading.lastDepth.slippagePct).toFixed(2).replace('.', ',') + '%' : ''}` : null,
    (trading.trades || []).length ? `echte afgeronde trades ${trading.trades.length} · laatste ${euro.format(Number(trading.trades.at(-1).pnlEur) || 0)}` : null
  ].filter(Boolean).join(' · ');
  const recoverBtn = document.querySelector('#mode-recover-order');
  if (recoverBtn) {
    const pending = trading.pendingOrder || null;
    const uncertain = Boolean(pending) && (pending.uncertain === true || !pending.orderId);
    recoverBtn.hidden = !pending;
    recoverBtn.disabled = !pending;
    recoverBtn.dataset.uncertain = uncertain ? '1' : '0';
    recoverBtn.textContent = uncertain ? 'Onzekere order wissen (na controle)' : pending ? `Open order ${pending.orderId} herstellen` : 'Order herstellen';
  }
  const emergencyBtn = document.querySelector('#mode-emergency-exit');
  if (emergencyBtn) {
    const tracked = Boolean(trading.position);
    emergencyBtn.hidden = !tracked;
    emergencyBtn.disabled = !tracked;
    emergencyBtn.textContent = tracked ? `Nooduitstap · verkoop ${trading.position.symbol}/EUR nu` : 'Nooduitstap · verkoop gevolgde positie';
  }
  const blockers = trading.blockers || [];
  document.querySelector('#mode-blockers').innerHTML = blockers.length
    ? (live ? 'Let op, actieve uitvoering wacht: ' : 'Voor actief handelen ontbreekt nog: ') + blockers.map(b => escapeHtml(b.message)).join(' · ')
    : '';
  document.querySelector('#mode-log').innerHTML = (trading.audit || []).slice(-5).reverse().map(a =>
    '<p>' + dateTime(a.at) + ' · ' + escapeHtml(a.type) + (a.symbol ? ' · ' + escapeHtml(a.symbol) : '') +
    (a.orderId ? ' · order ' + escapeHtml(a.orderId) : '') + (a.reason ? ' · ' + escapeHtml(a.reason) : '') + '</p>').join('');
  const deadMan = trading.deadMan || null;
  const dead = document.querySelector('#mode-dead-man');
  if (dead) dead.innerHTML = deadMan
    ? (deadMan.ok ? 'Dodemanscontrole: minuutplanner en open positie worden gevolgd.'
      : '<strong>Dodemanscontrole: ' + deadMan.alerts.map(item => escapeHtml(item.message)).join(' ') + '</strong>')
    : '';
  const logRows = trading.trades || [];
  const logBox = document.querySelector('#live-log');
  if (logBox) logBox.innerHTML = logRows.length
    ? '<table><caption>Laatste echte trades</caption><thead><tr><th>Munt</th><th>Tijd</th><th>Inleg</th><th>Opbrengst</th><th>Resultaat</th></tr></thead><tbody>' + logRows.slice().reverse().map(t =>
      '<tr><td>' + escapeHtml(t.symbol || '—') + '</td><td>' + dateTime(t.at) + '</td><td>' + euro.format(Number(t.spentEur) || 0) +
      '</td><td>' + euro.format(Number(t.proceedsEur) || 0) + '</td><td class="' + (t.pnlEur > 0 ? 'positive' : t.pnlEur < 0 ? 'negative' : '') + '">' +
      euro.format(Number(t.pnlEur) || 0) + '</td></tr>').join('') + '</tbody></table>'
    : '<p>Nog geen echte trades vastgelegd.</p>';
  if (logBox) loadLiveLog(logBox);
}

async function loadLiveLog(box) {
  if (!box || Date.now() - liveLogLoadedAt < 30000) return;
  liveLogLoadedAt = Date.now();
  try {
    const response = await fetch('/api/status?action=live-log', { cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    if (!box.isConnected) return;
    const items = data.items || [];
    box.innerHTML = items.length
      ? '<table><caption>Live handelslogboek · laatste echte trades</caption><thead><tr><th>Munt</th><th>Tijd</th><th>Inleg</th><th>Opbrengst</th><th>Resultaat</th><th>Kosten</th><th>Order-id\'s</th><th>Verschil paperbot</th></tr></thead><tbody>' +
        items.map(t => {
          const fee = Number(t.feesPaid) || 0;
          const ids = [t.buyOrderId, t.sellOrderId].filter(Boolean).map(escapeHtml).join(' / ') || '—';
          const diff = Number.isFinite(Number(t.differencePnlEur)) ? euro.format(Number(t.differencePnlEur)) : '—';
          return '<tr><td>' + escapeHtml(t.symbol || '—') + (t.partial ? ' <span class="chip">deel</span>' : '') + '</td><td>' + dateTime(t.at) +
            '</td><td>' + euro.format(Number(t.spentEur) || 0) + '</td><td>' + euro.format(Number(t.proceedsEur) || 0) +
            '</td><td class="' + (t.pnlEur > 0 ? 'positive' : t.pnlEur < 0 ? 'negative' : '') + '">' + euro.format(Number(t.pnlEur) || 0) +
            '</td><td>' + euro.format(fee) + ' ' + escapeHtml(t.feeCurrency || '') + '</td><td>' + ids + '</td><td>' + diff + '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p>Nog geen echte trades vastgelegd.</p>';
    const status = document.querySelector('#live-log-status');
    if (status) status.textContent = `${Number(data.totals?.trades) || 0} echte trades · resultaat ${euro.format(Number(data.totals?.pnlEur) || 0)}.`;
  } catch { /* keep the compact list from the status response */ }
}

document.querySelector('#export-live-log')?.addEventListener('click', async () => {
  const status = document.querySelector('#live-log-status');
  try {
    const response = await fetch('/api/status?action=live-log&format=csv', { headers: { Accept: 'text/csv' }, cache: 'no-store' });
    if (!response.ok) throw Error('Live handelslog is nog niet beschikbaar (opslag ontbreekt of is niet leesbaar).');
    const url = URL.createObjectURL(new Blob([await response.text()], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'live-handelslog.csv'; link.click(); URL.revokeObjectURL(url);
    status.textContent = 'Live handelslog gedownload.';
  } catch (error) { status.textContent = error.message; }
});

async function setMode(mode) {
  const status = document.querySelector('#mode-status');
  const phrase = document.querySelector('#mode-phrase')?.value || '';
  if (mode === 'live' && !window.confirm('Echte Bitvavo-orders met je eigen saldo aanzetten?')) return;
  status.textContent = 'Bezig…';
  try {
    const response = await fetch('/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ mode, phrase }) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error === 'confirmation_required'
      ? 'Typ eerst ' + (data.phrase || MODE_PHRASE) + ' in het bevestigingsveld.'
      : ((data.blockers || []).map(b => b.message).join(' · ') || data.message || data.error || 'Modus wijzigen mislukt.'));
    document.querySelector('#mode-phrase').value = '';
    status.textContent = mode === 'live' ? 'Echte handel staat aan.' : 'Terug op fictief; er worden geen echte orders meer geplaatst.';
    await loadStatus();
  } catch (error) { status.textContent = error.message; }
}

async function runModeAction(kind) {
  const status = document.querySelector('#mode-action-status');
  const recoverBtn = document.querySelector('#mode-recover-order');
  const uncertain = recoverBtn?.dataset.uncertain === '1';
  if (kind === 'emergency_exit' && !window.confirm('Nooduitstap: verkoop de gevolgde live-positie nu tegen markt en zet de livehandel uit?')) return;
  if (kind === 'recover_order') {
    const message = uncertain
      ? 'Bevestig dat je op Bitvavo hebt gecontroleerd dat deze onzekere order niets heeft gevuld. De order wordt dan uit de wachtrij gehaald.'
      : 'Vraag de status van de openstaande order bij Bitvavo op en boek deze veilig af.';
    if (!window.confirm(message)) return;
  }
  const phraseNeeded = kind === 'emergency_exit' ? 'NOODUITSTAP' : 'ORDER HERSTELLEN';
  const typed = window.prompt(`Typ ${phraseNeeded} om deze handeling te bevestigen:`);
  if (String(typed || '').trim().toUpperCase() !== phraseNeeded) {
    if (status) status.textContent = `Actie geannuleerd: typ ${phraseNeeded} precies over.`;
    return;
  }
  if (status) status.textContent = 'Bezig…';
  try {
    const body = { action: kind, phrase: phraseNeeded, ...(kind === 'emergency_exit' ? { confirm: true } : (uncertain ? { confirmNoFill: true } : {})) };
    const response = await fetch('/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    const result = data.action || {};
    if (!response.ok && !data.action) throw Error(data.message || data.error || 'Actie mislukt.');
    const labels = {
      ok: kind === 'emergency_exit' ? 'Nooduitstap uitgevoerd; de live-positie is verkocht en de livehandel staat uit.' : 'Actie uitgevoerd.',
      cleared: 'Onzekere order gewist na jouw bevestiging dat er niets is gevuld.',
      recovered: 'Order hersteld en veilig afgeboekt.',
      partial: 'Order is gedeeltelijk gevuld; controleer de gevolgde positie.',
      no_fill: 'Order was niet gevuld en is afgesloten.',
      still_open: 'Order staat nog open bij Bitvavo; er is niets dubbel verstuurd.',
      needs_review: 'Order vraagt handmatige controle op Bitvavo.',
      uncertain: 'Onzekere order: bevestig eerst dat er niets is gevuld.',
      none: 'Er staat geen openstaande order meer.'
    };
    if (status) status.textContent = result.message || labels[result.status] || (result.reason ? 'Actie gestopt: ' + result.reason : 'Actie afgerond.');
    liveLogLoadedAt = 0;
    await loadStatus();
  } catch (error) { if (status) status.textContent = error.message; }
}

async function loadStatus({ compact = false } = {}) {
  const response = await fetch(compact ? "/api/status?compact=1" : "/api/status", { headers: { Accept: "application/json" } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Paperregister niet beschikbaar.");
  // A compact poll carries only the active ledger. Keep cold fields (for
  // example diagnostics and timing audit) from the last full load.
  const ledger = data.compact && latestLedger ? { ...latestLedger, ...data.ledger } : data.ledger;
  coingeckoDemoConfigured=Boolean(data.integrations?.coingeckoDemoConfigured);
  const diag = ledger.diagnostics;
  const labels = {awaiting_scheduler:'Wacht op minuutplanner',market_regime:'Markt ongunstig/onbekend',missing_candles:'Koersdata ontbreekt',trend_not_aligned:'Trends niet uitgelijnd',no_breakout_or_retest:'Geen uitbraak/retest',volume_not_confirmed:'Volume onvoldoende',vertical_move:'Te snelle stijging',momentum_not_aligned:'Momentum onvoldoende',cross_exchange_divergence:'Kraken wijkt af',market_data_incomplete:'Marktdata onvolledig',cost_or_risk_limit:'Kosten/risico',trial_ended:'Proef afgelopen'};
  document.querySelector('#decision-status').textContent = diag
    ? 'Diagnostiek sinds ' + dateTime(diag.since) + ': ' + diag.checks + ' controles; ' + diag.incomplete + ' onvolledig; ' + diag.delayed + ' vertraagde controle-intervallen. ' + (diag.lastDecisions || []).map(d => d.symbol + ': ' + (d.reasons.length ? d.reasons.map(r=>labels[r]||r).join(', ') : 'voorwaarden bevestigd')).join(' · ')
    : 'Historische afwijsredenen zijn niet volledig geregistreerd; nieuwe controles bouwen dit overzicht op.';
  latestLedger = ledger;
  renderMode(data.trading);
  const health = ledger.lastCheck;
  const overdueMs = 315000;
  const delayed = health && Date.now() - health.checkedAt > overdueMs;
  const dataSymbols = Object.values(health?.symbols || {});
  const attentionSymbols = dataSymbols.filter((row) => !row.critical && (!row.usable || row.failedFrames > 0)).map((row) => row.symbol);
  document.querySelector('#data-status').textContent = !health ? 'Datacontrole nog niet geregistreerd.' :
    'Laatste botcontrole: ' + dateTime(health.checkedAt) + ' · ' + (delayed ? 'VERTRAAGD: gewenste controlefrequentie niet gehaald'
      : health.ok ? 'kern bruikbaar' + (attentionSymbols.length ? ` · ${attentionSymbols.length} niet-kernmunt${attentionSymbols.length === 1 ? "" : "en"} met aandacht (${attentionSymbols.slice(0, 4).join(", ")})` : ' · alle gevolgde munten bruikbaar')
        : 'kern onvolledig: geen bevestiging op ontbrekende kerngegevens');
  const days=Object.entries(ledger.cadence?.daily||{}).sort(([a],[b])=>b.localeCompare(a)).slice(0,7);
  document.querySelector('#data-status').textContent += days.length ? ' · Planner per dag: '+days.map(([day,d])=>{
    const coverage=Number.isFinite(d.coveragePercent)?Math.min(100,d.coveragePercent):100;
    const missing=d.missed?` (${coverage}% dekking)` : '';
    return `${day}: ${d.calls} verwerkte oproepen, ${d.missed||0} ontbrekend${missing}, langste tussenruimte ${ageLabel(d.longestGapMs)}, ${d.dataFailures} afzonderlijke datastoringen`;
  }).join(' | ') : '';
  document.querySelector('#planner-status').textContent = data.ready
    ? plannerLine(data.planner)
    : 'Minuutplanner: nog niet actief; koppel eerst blijvende opslag.';
  const pctFailure=r=>r?.checks ? Math.round(100*r.failures/r.checks)+'% ('+r.failures+'/'+r.checks+')' : 'geen metingen';
  const daily=Object.entries(diag?.daily||{}).sort(([a],[b])=>b.localeCompare(a)).slice(0,7);
  document.querySelector('#decision-status').textContent += daily.length ? ' · Dagelijkse bron-/candle-uitval: '+daily.map(([day,row])=>
    day+' · bronnen '+Object.entries(row.sources).map(([key,r])=>key+' '+pctFailure(r)).join(', ')+
    ' · candles '+Object.entries(row.intervals).map(([key,r])=>({fiveMinute:'5m',fifteenMinute:'15m',oneHour:'1u',fourHour:'4u',oneDay:'1d'}[key]||key)+' '+pctFailure(r)).join(', ')).join(' | ') : '';
  const frameNames = {fiveMinute:'5m', fifteenMinute:'15m', oneHour:'1u', fourHour:'4u', oneDay:'1d'};
  document.querySelector('#frame-status').innerHTML = Object.entries(health?.frames || {}).map(([symbol, technical]) => {
    const info = health?.symbols?.[symbol] || null;
    const verdict = info ? (info.usable ? (info.failedFrames ? 'bruikbaar met aandacht' : 'bruikbaar')
      : 'onbruikbaar') + (info.critical ? ' (kern)' : '') + (info.reasons?.length ? ' — ' + escapeHtml(info.reasons.join(', ')) : '') : '';
    return '<p><strong>' + escapeHtml(symbol) + '</strong> · ' + verdict + ' · ' + Object.entries(frameNames).map(([key,label]) => {
      const frame = technical[key];
      const age=frame?.closedAt ? 'gesloten '+dateTime(frame.closedAt)+' · leeftijd op scan '+ageLabel(frame.ageMs) : 'geen gesloten candle gemeten';
      return label + ': ' + (frame?.available ? 'OK' : 'AFGEWEZEN: '+escapeHtml(frame?.reason || 'onbekend')+
        (frame?.error ? ' · '+escapeHtml(frame.error) : '')+(frame?.count!==null&&frame?.count!==undefined?' · '+frame.count+' candles':''))+' ('+age+')';
    }).join(' · ') + '</p>';
  }).join('');
  if (ledger.timingAudit) document.querySelector('#data-status').textContent += ' · Gemeten sinds ' + dateTime(ledger.timingAudit.since) + ': ' + ledger.timingAudit.checks + ' scans, ' + ledger.timingAudit.missed + ' gemiste verwachte scans (geen uitgevoerde controles).';
  renderHistory(ledger);
  if (data.research) renderResearch(data.research);
  document.querySelector("#paper-cash").textContent = euro.format(ledger.cash);
  document.querySelector("#bot-status").textContent = data.ready
    ? ledger.awaitingScheduler ? "Nieuwe fictieve week voorbereid; wacht op zes servercontroles met maximaal 75 seconden tussenruimte." : ledger.reviewedAt ? "Proefweek afgerond en automatisch gepauzeerd voor beoordeling." : ledger.startedAt ? (delayed ? "Papercontrole achterstallig · planner controleren." : "Autonome papercontrole actief · geen echte orders.") : "Klaar; de eerste geplande controle start de proefweek."
    : "Nog niet actief: " + data.blocker;
  document.querySelector("#trial-period").textContent = ledger.startedAt
    ? `Proef: ${dateTime(ledger.startedAt)} t/m ${dateTime(ledger.endsAt)} · resultaat ${euro.format(ledger.realized)} · ${ledger.wins} winst / ${ledger.losses} verlies.`
    : "Beginsaldo €50,00 · proefduur zeven dagen.";
  const tracked = ledger.position || ledger.pending;
  document.querySelector("#position").innerHTML = tracked
    ? `<p class="notice"><strong>${escapeHtml(tracked.symbol)}</strong> · ${ledger.position ? "fictief geopend" : "vooraf gepubliceerde koopzone"} · stop ${euro.format(tracked.stop)} · doel ${euro.format(tracked.target)}</p>`
    : "<p>Geen open fictieve positie of actieve koopzone.</p>";
  if (latestMarket) renderTradingMonitor(latestMarket, ledger);
  return data;
}

async function runPaperCheck() {
  // The authenticated minute scheduler owns execution. An open browser tab
  // must not add duplicate full ledger read/write cycles.
  await loadStatus({ compact: true });
}

async function loadAccount() {
  const status = document.querySelector('#account-status');
  document.querySelector('#account-balances').textContent = '';
  document.querySelector('#account-orders').textContent = '';
  try {
    const response = await fetch('/api/bitvavo');
    if (!response.ok) {
      let data = {}; try { data = await response.json(); } catch {}
      throw Error(data.error || 'bitvavo_unavailable');
    }
    const data = await response.json();
    status.textContent = 'Verbonden · bijgewerkt ' + dateTime(data.checkedAt) + ' · echte handel uitgeschakeld';
    document.querySelector('#account-balances').innerHTML = data.balances.length
      ? data.balances.map(b => '<p><strong>' + escapeHtml(b.symbol) + '</strong> · beschikbaar ' + escapeHtml(b.available) + ' · gereserveerd in orders ' + escapeHtml(b.inOrder) + '</p>').join('')
      : '<p>Geen positief saldo gerapporteerd.</p>';
    document.querySelector('#account-orders').innerHTML = data.orders === null
      ? '<p>Open orders niet beschikbaar met deze verbinding (' + escapeHtml(data.ordersError) + '). Bitvavo vereist hiervoor ook handelsrechten; die hoef je voor saldo-inzage niet aan te zetten.</p>'
      : data.orders.length ? '<h3>Open orders</h3>' + data.orders.map(o => '<p>' + escapeHtml(o.market) + ' · ' + escapeHtml(o.side) + ' · ' + escapeHtml(o.orderType) + ' · resterend ' + escapeHtml(o.amountRemaining ?? '—') + ' · prijs ' + escapeHtml(o.price ?? '—') + '</p>').join('')
      : '<p>Geen open orders.</p>';
  } catch(error) { status.textContent = 'Bitvavo niet verbonden: ' + error.message + '. Controleer de sleutel, activatie en weergavetoegang.'; }
}

function renderSources(data) {
  const u=data.universe || {}, context=data.context || {};
  document.querySelector('#universe-status').textContent = `${u.activeEurMarkets || 0} actieve Bitvavo EUR-markten; ${u.coveredCoins || 0} munten in CoinGecko-voorselectie; ${u.matchedCoins || 0} gekoppeld; ${u.eligibleCount || 0} door identiteit-, categorie-, volume- en spreadfilter. Maximaal 12 krijgen volledige koersreeksen per scan.`;
  document.querySelector('#source-budget').textContent = coingeckoDemoConfigured
    ? 'CoinGecko Demo optioneel actief; maximaal 8 aanvragen per uur. Koersen en fictieve uitvoering blijven op Bitvavo.'
    : 'Gratis route: Bitvavo voor EUR-koersen, CoinPaprika voor brede context en Kraken voor onafhankelijke controle. CoinGecko is optioneel en wordt zonder sleutel niet bevraagd.';
  document.querySelector('#source-status').innerHTML = Object.entries(context.sources || {}).map(([name,r]) => '<p><strong>'+escapeHtml(name)+'</strong>: '+(r.fresh?'binnen geldigheid':'ontbreekt/verouderd')+
    ' · laatste succes '+dateTime(r.fetchedAt)+' · laatste poging '+dateTime(r.attemptedAt)+' · fout '+escapeHtml(r.error||'geen')+
    ' · terugval '+escapeHtml(r.fallback||'geen')+'</p>').join('')+
    '<p>Actieve marktterugval: '+escapeHtml(data.health?.sourceFallback||'geen')+' · Bitvavo-koersfout: '+escapeHtml(data.health?.fetchErrors?.bitvavoQuotes||'geen')+'</p>';
  const labels={consistent:'koersen sluiten aan',divergent:'afwijking boven 2%: blokkeert nieuwe instap',unavailable:'niet beschikbaar',not_covered:'geen eenduidige EUR-koppeling'};
  document.querySelector('#cross-checks').innerHTML=Object.entries(data.health?.externalChecks||{}).map(([symbol,c])=>'<p>'+escapeHtml(symbol)+' · '+escapeHtml(labels[c.status]||c.status)+(Number.isFinite(c.differencePercent)?' · afwijking '+pct.format(c.differencePercent)+'%':'')+' · '+dateTime(c.checkedAt)+'</p>').join('')+'<p>Referentiecontrole; uitsluitend Bitvavo bied/laat wordt gebruikt voor fictieve transacties. Ontbrekende Kraken-dekking telt niet als bevestiging.</p>';
  document.querySelector('#trending-context').textContent='Trending: '+((context.trending||[]).map(c=>c.name+' ('+c.symbol+')').join(', ')||'niet beschikbaar');
  document.querySelector('#sector-context').textContent='Sectoren (24u marktkapitalisatie): '+((context.sectors||[]).slice(0,5).map(c=>c.name+' '+(Number.isFinite(c.change24h)?pct.format(c.change24h)+'%':'onbekend')).join(' · ')||'niet beschikbaar');
  document.querySelector('#news-context').innerHTML=(context.news||[]).map(feed=>'<div><strong>'+escapeHtml(feed.name)+'</strong> · gecontroleerd '+dateTime(feed.checkedAt)+(feed.ok?'':' · niet beschikbaar: '+escapeHtml(feed.error))+(feed.items||[]).map(n=>'<p><a href="'+escapeHtml(n.url)+'" target="_blank" rel="noopener noreferrer">'+escapeHtml(n.title)+'</a> · gepubliceerd '+dateTime(n.publishedAt)+'</p>').join('')+(feed.ok&&!feed.items.length?'<p>Geen recente berichten in deze feed.</p>':'')+'</div>').join('')||'<p>Nog geen bronverversing geregistreerd.</p>';
}

async function load() {
  const button = document.querySelector("#refresh");
  const error = document.querySelector("#error");
  button.disabled = true;
  error.textContent = "";
  try {
    const [marketResponse, status] = await Promise.all([fetch("/api/market", { headers: { Accept: "application/json" } }), loadStatus(), loadAccount()]);
    const data = await marketResponse.json();
    if (!marketResponse.ok) throw new Error(data.message || "Marktdata is tijdelijk niet beschikbaar.");
    document.querySelector("#regime").textContent = data.regime;
    document.querySelector("#btc-change").textContent = pct.format(data.btcChange) + "%";
    document.querySelector("#breadth").textContent = Math.round(data.breadth * 100) + "% stijgend";
    document.querySelector("#updated").textContent = new Date(data.generatedAt).toLocaleString("nl-NL");
    document.querySelector("#candidates").innerHTML = data.candidates.length
      ? data.candidates.slice(0, 5).map(candidateCard).join("")
      : "<p>Geen geschikte liquide kandidaten.</p>";
    renderSources(data);
    latestMarket = data;
    if (status?.ledger) renderTradingMonitor(data, status.ledger);
  } catch (loadError) {
    error.textContent = loadError.message;
  } finally {
    button.disabled = false;
  }
}

document.querySelector("#price-chart")?.addEventListener("click", event => pickLegacyPriceChart(event.clientX));
document.querySelector("#equity-chart")?.addEventListener("click", event => pickLegacyEquityChart(event.clientX));
document.querySelector("#refresh").addEventListener("click", load);
document.querySelector("#mode-paper").addEventListener("click", () => setMode("paper"));
document.querySelector("#mode-live").addEventListener("click", () => setMode("live"));
document.querySelector("#mode-recover-order")?.addEventListener("click", () => runModeAction("recover_order"));
document.querySelector("#mode-emergency-exit")?.addEventListener("click", () => runModeAction("emergency_exit"));
load();
setInterval(() => { if (!document.hidden) loadStatus({ compact: true }).catch(() => { document.querySelector('#data-status').textContent = 'Status tijdelijk niet beschikbaar of leesbudget bereikt. Automatische schermverversing elke 15 minuten; zie tijd van laatste controle.'; }); }, 15 * 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) runPaperCheck().catch(() => {}); });
runPaperCheck().catch(() => {});


function historyTrades(events) {
  const trades = [];
  let open = null;
  for (const event of events) {
    if (event.type === 'opened') {
      open = {symbol: event.symbol, openedAt: event.at, entry: event.price, units: event.units};
      trades.push(open);
    } else if (event.type === 'closed') {
      const trade = open && open.symbol === event.symbol ? open : {symbol: event.symbol};
      if (trade !== open) trades.push(trade);
      Object.assign(trade, {closedAt: event.at, exit: event.price, net: event.net, reason: event.reason});
      open = null;
    }
  }
  return trades;
}

function renderHistory(ledger) {
  const events = Array.isArray(ledger.events) ? ledger.events : [];
  const reasons = {'stop':'Stop geraakt', 'target':'Doel bereikt', 'timeout':'Maximale looptijd', 'trend-break':'Trend gebroken'};
  const amount = value => Number.isFinite(value) ? euro.format(value) : '—';
  document.querySelector('#history-summary').textContent =
    'Cash ' + amount(ledger.cash) + ' · gerealiseerd resultaat ' + amount(ledger.realized) +
    ' · ' + (ledger.position ? '1 open fictieve positie' : 'geen open fictieve positie');
  const trades = historyTrades(events);
  document.querySelector('#trade-rows').innerHTML = trades.length ? trades.slice().reverse().map(t =>
    '<tr><td data-label="Munt">' + escapeHtml(t.symbol) + '</td><td data-label="Ingekocht">' + dateTime(t.openedAt) + '</td><td data-label="Verkocht">' + dateTime(t.closedAt) +
    '</td><td data-label="Aantal">' + (Number.isFinite(t.units) ? t.units.toLocaleString('nl-NL', {maximumFractionDigits: 8}) : '—') +
    '</td><td data-label="Koopkoers">' + amount(t.entry) + '</td><td data-label="Verkoopkoers">' + amount(t.exit) + '</td><td data-label="Netto winst/verlies" class="' +
    (t.net > 0 ? 'positive' : t.net < 0 ? 'negative' : '') + '">' +
    (t.closedAt ? amount(t.net) : 'Nog niet gerealiseerd') + '</td><td data-label="Status / reden">' +
    escapeHtml(t.closedAt ? (reasons[t.reason] || t.reason || 'Verkocht') : 'Open · fictief') + '</td></tr>'
  ).join('') : '<tr><td data-label="Munt" colspan="8">Nog geen fictieve aankopen of verkopen geregistreerd.</td></tr>';
  const labels = {'sources-updated':'Bronnenuitbreiding geactiveerd', 'trial-started':'Proef gestart', published:'Koopzone gepubliceerd (nog geen aankoop)',
    opened:'Fictief ingekocht', closed:'Fictief verkocht', expired:'Koopzone verlopen',
    invalidated:'Koopzone ongeldig geworden', 'trial-finished':'Proef gepauzeerd voor beoordeling'};
  document.querySelector('#event-history').innerHTML = events.length ? events.slice().reverse().map(e =>
    '<p>' + dateTime(e.at) + ' · ' + escapeHtml(labels[e.type] || e.type) +
    (e.symbol || e.signal?.symbol ? ' · ' + escapeHtml(e.symbol || e.signal.symbol) : '') + '</p>'
  ).join('') : '<p>Nog geen gebeurtenissen geregistreerd.</p>';
}

function renderSetupStudy(study) {
  if (!study?.count) return '<h3>Strategieën, kaarspatronen en tijdsblokken</h3><p>Nog geen meetpunten met gezonde marktdata.</p>';
  const labels={allowed:'Door het nieuwe filter',blocked:'Alleen door het oude filter',trendFollowing:'Trend volgen',breakout:'Uitbraak',pullback:'Terugval in trend',meanReversion:'Terug naar gemiddelde',
    momentum:'Momentum',hammer:'Hammer',bullishEngulfing:'Bullish engulfing',bearishEngulfing:'Bearish engulfing',threeInsideUp:'Three inside up'};
  const hs = Array.isArray(study.horizons) && study.horizons.length ? study.horizons : [1,4,24,72];
  const values = horizons => hs.map(h=>{
    const value=horizons?.[h] ?? horizons?.[String(h)];
    return h+'u: '+(value?.count ? pct.format(value.averageNetPercent)+'% (n='+value.count+')' : 'nog geen data')+(value?.missed ? ', '+value.missed+' gemist' : '');
  }).join(' · ');
  const row = (label,horizons) => '<p><strong>'+escapeHtml(label)+'</strong> · '+escapeHtml(values(horizons))+'</p>';
  const group = (title,rows,suffix='') => '<h4>'+title+'</h4>'+Object.entries(rows||{}).map(([k,v])=>row((labels[k]||k)+suffix,v)).join('');
  return '<h3>Strategieën, kaarspatronen en tijdsblokken</h3><p>Netto koersbeweging bij later ontvangen koersen voor alle gevolgde munten, per 15m/1u/4u-timeframe en per regime, na spread en 0,5% gesimuleerde kosten per kant. Geen orders; labels kunnen overlappen. Ook rode patronen en EMA-breuken worden alleen als observatie gemeten. Kleine aantallen zijn geen conclusie.</p>'+
    row('Alle meetpunten (referentie)',study.baseline)+group('Strategieën',study.setups)+group('Kaarspatronen',study.patterns)+group('Bearish patroon',{bearish:study.bearish})+group('EMA-breuk',{emaBreak:study.emaBreaks})+
    group('Timeframes',study.frames)+group('Marktregime',study.regimes)+group('Nederlandse tijd',study.blocks,' uur')+group('Nieuw instapfilter versus eerdere regels',study.entryComparison);
}

function renderResearch(research) {
  const target=document.querySelector('#research-results');
  document.querySelector('#research-status').textContent=research?.status || 'Nog geen metingen';
  if (!research?.since) {target.innerHTML=renderSetupStudy(null);return;}
  const variants={earlyTarget:'Eerder verkopen: koersdoel +2%',fivePercentTarget:'Koersdoel +5%',structuralExit:'Koersstructuur: hoge RSI alleen telt niet',longerTarget:'Langer vasthouden: koersdoel +8%'};
  const amount=n=>Number.isFinite(n)?euro.format(n):'—';
  target.innerHTML='<p>Sinds '+dateTime(research.since)+' · '+research.episodes+' signalen · '+research.completed+' volledig vergelijkbare afgesloten gevallen · '+research.incomplete+' met ontbrekende controles.</p>'+
    '<p>Bitvavo-controles: '+research.quoteChecks+' · ontbrekende verse biedprijzen: '+research.missingQuotes+'. Baseline bruto '+amount(research.actualGross)+'; netto '+amount(research.actualNet)+'; kosten en spread '+amount(research.actualCostDrag)+'; bruto positief maar netto negatief: '+(research.actualPositiveGrossNegativeNet||0)+' gevallen. Bij 0,25% in plaats van 0,5% kosten per kant was het verschil op diezelfde koersen '+amount(research.feeHalfRateDifference)+'. Dit is uitsluitend een kostenscenario.</p>'+
    Object.entries(variants).map(([key,label])=>'<p><strong>'+escapeHtml(label)+'</strong> · '+(research.variants?.[key]?.count||0)+' gevallen · bruto '+amount(research.variants?.[key]?.gross)+' · netto '+amount(research.variants?.[key]?.net)+' · kosten/spread '+amount(research.variants?.[key]?.costDrag)+' · bruto winst/netto verlies '+(research.variants?.[key]?.positiveGrossNegativeNet||0)+' · verschil met dezelfde officiële trades '+amount(research.variants?.[key]?.differenceFromActual)+'</p>').join('')+
    '<h3>Instap bij +2% of later?</h3><p>24u netto bied/laat-observaties, zonder fictieve aankoop:</p>'+
    Object.entries(research.cohorts||{}).map(([key,row])=>'<p>'+escapeHtml(key)+' verandering in 24u · '+row.count+' meetpunten · gemiddeld na 24u '+(row.average24hNetPercent===null?'onvoldoende gegevens':pct.format(row.average24hNetPercent)+'%')+'</p>').join('')+
    '<h3>Wat de analyse nu leert</h3>'+(research.insights||[]).map(i=>'<p>'+escapeHtml(i)+'</p>').join('')+
    '<p>'+escapeHtml(research.warning||'')+'</p>'+renderSetupStudy(research.setupStudy);
}

document.querySelectorAll('[data-view]').forEach(button => {
  button.addEventListener('click', () => showView(button.dataset.view, true));
});
const VIEWS = ['overview', 'bots', 'teams', 'advice', 'history'];
const VIEW_KEY = 'crypto-kansen-view';
let activeView = 'overview';
function saveView() {
  try { localStorage.setItem(VIEW_KEY, activeView); } catch { /* geen browseropslag */ }
  try {
    const params = new URLSearchParams(location.search);
    if (activeView === 'overview') params.delete('view'); else params.set('view', activeView);
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  } catch { /* geen URL-wijziging */ }
}
function showView(view, persist = false) {
  activeView = VIEWS.includes(view) ? view : 'overview';
  document.querySelectorAll('[data-view]').forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.view === activeView)));
  for (const name of VIEWS) {
    const section = document.querySelector('#view-' + name);
    if (section) section.hidden = activeView !== name;
  }
  if (persist) saveView();
  window.dispatchEvent(new Event('desk:render'));
}
window.addEventListener('desk:view', (event) => showView(event.detail, true));
window.addEventListener('popstate', () => {
  const requested = new URLSearchParams(location.search).get('view');
  showView(requested || 'overview');
});
let storedView = null;
try { storedView = localStorage.getItem(VIEW_KEY); } catch { /* geen browseropslag */ }
const queryView = new URLSearchParams(location.search).get('view');
showView(VIEWS.includes(queryView) ? queryView : storedView || 'overview', true);

const strategyReasons = { LOW_TRADE_COUNT: 'te weinig trades', HIGH_DRAWDOWN: 'te grote drawdown', LOW_PROFIT_FACTOR: 'winstfactor te laag', NEGATIVE_EXPECTANCY: 'verwachte opbrengst negatief', LOW_OOS_TRADES: 'te weinig trades buiten de steekproef', WEAK_OOS: 'zwak buiten de steekproef', NEGATIVE_OOS_RETURN: 'negatief buiten de steekproef', HIGH_COST_SENSITIVITY: 'niet bestand tegen hoge kosten', PARAMETER_FRAGILITY: 'gevoelig voor kleine parameterwijzigingen', PARAMETER_SENSITIVITY_UNTESTED: 'parametergevoeligheid niet getest', FRAGILE_UNDER_SLIPPAGE_OR_DELAY: 'breekt bij meer slippage, latere instap of zonder beste 5% trades', NEGATIVE_BOOTSTRAP_P05: 'bootstrap: 5e percentiel onder startkapitaal', HIGH_BOOTSTRAP_DRAWDOWN: 'bootstrap: hoge drawdown in de slechtste 5%', BELOW_LUCK_BAR: 'onder de geluksgrens bij zoveel pogingen', LOOKAHEAD_DETECTED: 'blik-vooruit-bias gevonden', FRAGILE_FILL_JITTER: 'breekt bij kleine verstoring van de vulprijs', RULE_CARD_INVALID: 'regelkaart onvolledig of vaag' };
const strategyLine = row => {
  const config = row.config || {};
  const metrics = row.inSample || {};
  const oos = row.outOfSample;
  const returnText = value => Number.isFinite(value) ? (value * 100).toFixed(2) + '%' : '—';
  return '<p><strong>' + escapeHtml(row.decision || '') + '</strong> · ' + escapeHtml(String(config.entry || '')) + ' / ' + escapeHtml(String(config.exit || '')) + ' / ' + escapeHtml(String(config.timeframe || '')) + ' · stop ' + returnText(config.stop) + ' · ' + escapeHtml(String(config.sizing || '')) + ' · filter ' + escapeHtml(String(config.filter || '')) +
    ' · score ' + (Number.isFinite(row.score) ? row.score.toFixed(3) : '—') +
    ' · in steekproef ' + (metrics.tradeCount || 0) + ' trades, PF ' + (metrics.profitFactor ?? '—') + ', drawdown ' + returnText(metrics.maxDrawdown) +
    (oos ? ' · buiten steekproef ' + returnText(oos.netReturn) + ' (' + (oos.tradeCount || 0) + ' trades, PF ' + (oos.profitFactor ?? '—') + ')' : '') +
    (Array.isArray(row.robustness) ? ' · robuust ' + row.robustness.filter(test => test.positive).length + '/' + row.robustness.length : '') +
    (row.bootstrap ? ' · bootstrap p05 ' + Math.round(row.bootstrap.p05) + ', p95 ' + Math.round(row.bootstrap.p95) : '') +
    (row.rAudit?.tradeCount ? ' · verwachting ' + row.rAudit.meanR + 'R, kosten ' + row.rAudit.costR + 'R, break-even winstkans ' + returnText(row.rAudit.breakEvenWinRate) + ', t ' + row.rAudit.tStat + ', kussen 1% ' + row.rAudit.cushion1pctR + 'R' : '') +
    (row.certainty ? ' · Sharpe/jaar ' + row.certainty.sharpeAnnual + ' vs geluksgrens ' + row.certainty.luckBar + ', zekerheid PSR ' + returnText(row.certainty.psr) + ', DSR ' + returnText(row.certainty.dsr) + (row.certainty.turnoverPerYear ? ' · ' + row.certainty.turnoverPerYear + ' trades/jaar, Sortino ' + row.certainty.sortino : '') : '') +
    (row.benchmark ? ' · buy-and-hold ' + returnText(row.benchmark.buyHoldReturn) + (row.benchmark.beatsBuyHold ? ' (verslagen)' : ' (niet verslagen)') : '') +
    (row.holdout ? ' · holdout ' + (row.holdout.look === 'reused' ? 'hergebruikt (eerste blik ' + dateTime(row.holdout.firstLookAt) + ')' : 'eerste blik') : '') +
    (row.fragility ? ' · vulprijs-jitter ' + row.fragility.positive + '/' + row.fragility.tested : '') +
    (row.lookahead ? ' · look-ahead ' + (row.lookahead.identical ? 'ok' : 'GEVONDEN') + ' (' + row.lookahead.checked + ' trades)' : '') +
    (row.reasons?.length ? ' · ' + row.reasons.map(reason => strategyReasons[reason] || reason).join(', ') : '') + '</p>';
};
function renderStrategy(report) {
  const target = document.querySelector('#strategy-results');
  const status = document.querySelector('#strategy-status');
  if (!report || !report.series) { status.textContent = report?.status || 'Nog geen strategie-run beschikbaar.'; target.innerHTML = ''; return; }
  const funnel = report.funnel || {};
  status.textContent = 'Laatste run ' + dateTime(report.generatedAt) + ' · ' + (funnel.candidates || 0) + ' kandidaten uit ' + (report.settings?.validSpace || 0) + ' geldige configuraties · ' + (funnel.passedInSampleFilters || 0) + ' door de filters · ' + (funnel.kept || 0) + ' KEEP, ' + (funnel.review || 0) + ' REVIEW, ' + (funnel.rejected || 0) + ' REJECT.' +
    (report.experiment ? ' · proefteller ' + report.experiment.trialsTotal + ' · geluksgrens (zonder marge) Sharpe ' + report.experiment.luckBar + ' per jaar.' : '') +
    (report.settings?.policyHash ? ' · gate-hash ' + report.settings.policyHash.slice(0, 12) : '') +
    (report.holdout ? ' · holdout één blik: ' + report.holdout.examined + ' strategieën vastgelegd.' : '');
  const rows = Object.entries(report.series || {}).map(([key, result]) => {
    if (result.skipped) return '<p><strong>' + escapeHtml(key) + '</strong> · overgeslagen: ' + escapeHtml(String(result.reason || 'onbekend')) + '</p>';
    const finalists = result.finalists || [];
    const nearMisses = result.nearMisses || [];
    return '<p><strong>' + escapeHtml(key) + '</strong> · ' + (result.bars || 0) + ' kaarsen · ' + (result.candidates || 0) + ' kandidaten · ' + (result.passedInSampleFilters || 0) + ' door de filters · ' + finalists.length + ' finalisten</p>' +
      finalists.slice(0, 3).map(strategyLine).join('') +
      (finalists.length ? '' : nearMisses.slice(0, 2).map(row => '<p>Beste bijna-kandidaat · ' + escapeHtml(String(row.config?.entry || '')) + ' / ' + escapeHtml(String(row.config?.exit || '')) + ' / ' + escapeHtml(String(row.config?.timeframe || '')) + ' · score ' + (Number.isFinite(row.score) ? row.score.toFixed(3) : '—') + ' · in steekproef ' + (row.inSample?.tradeCount || 0) + ' trades, PF ' + (row.inSample?.profitFactor ?? '—') + (row.reasons?.length ? ' · ' + row.reasons.map(reason => strategyReasons[reason] || reason).join(', ') : '') + '</p>').join(''));
  }).join('');
  target.innerHTML = rows + '<p>' + escapeHtml(report.warning || '') + '</p>';
}
async function loadStrategy() {
  try {
    const response = await fetch('/api/strategy', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw Error('Strategie-onderzoek niet bereikbaar.');
    renderStrategy(await response.json());
  } catch (error) { document.querySelector('#strategy-status').textContent = error.message; }
}
loadStrategy();

const signalReasons = { ok: 'aanvaard als observatie', stale_signal: 'te oud', future_timestamp: 'tijdstip in de toekomst', duplicate_event: 'dubbele levering', protected_symbol: 'beschermde munt (XRP/ONDO)', unsupported_symbol: 'munt niet toegestaan', invalid_schema: 'vorm klopt niet', unsupported_schema_version: 'onbekende schemaversie', invalid_event_id: 'ongeldig event-id', unversioned_strategy: 'strategie zonder versie', invalid_symbol: 'ongeldige munt', invalid_price: 'ongeldige prijs', invalid_timestamp: 'ongeldig tijdstip', daily_loss_limit: 'dagverliesgrens bereikt', total_loss_limit: 'totaalverliesgrens bereikt', max_positions: 'maximaal aantal posities bereikt' };
function renderSignals(data) {
  const target = document.querySelector('#signals-list');
  const status = document.querySelector('#signals-status');
  const inbox = data?.inbox || {};
  const signals = inbox.signals || [];
  const governor = data?.governor;
  status.textContent = !data?.configured
    ? 'Webhook staat uit: stel SIGNAL_WEBHOOK_SECRET in als afgeschermde omgevingsvariabele.'
    : 'Webhook actief · ' + signals.length + ' ontvangen signaal(en)' + (inbox.updatedAt ? ' · laatst bijgewerkt ' + dateTime(inbox.updatedAt) : '') +
      (governor ? ' · risicogrens: ' + (governor.allowed ? 'open' : 'dicht (' + (signalReasons[governor.reason] || governor.reason) + ')') : '');
  if (!signals.length) { target.innerHTML = '<p>Nog geen externe signalen ontvangen.</p>'; return; }
  target.innerHTML = [...signals].reverse().map(signal => '<p><strong>' + escapeHtml(String(signal.event_id || '')) + '</strong> · ' + escapeHtml(String(signal.receivedAt ? dateTime(signal.receivedAt) : '—')) + ' · ' + escapeHtml(String(signal.strategy || '')) + ' · ' + escapeHtml(String(signal.symbol || '')) + ' ' + escapeHtml(String(signal.timeframe || '')) + ' ' + escapeHtml(String(signal.direction || '')) + ' @ ' + escapeHtml(String(signal.price ?? '—')) + ' · ' + escapeHtml(String(signal.status || '')) + ' (' + escapeHtml(signalReasons[signal.reason] || String(signal.reason || '')) + ') · actie ' + escapeHtml(String(signal.action || 'NO_ACTION')) + (signal.latencyMs !== undefined ? ' · vertraging ' + Math.max(0, Math.round(signal.latencyMs / 1000)) + ' s' : '') + '</p>').join('');
}
async function loadSignals() {
  try {
    const response = await fetch('/api/signal', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw Error('Externe signalen niet bereikbaar.');
    renderSignals(await response.json());
  } catch (error) { document.querySelector('#signals-status').textContent = error.message; }
}
loadSignals();

