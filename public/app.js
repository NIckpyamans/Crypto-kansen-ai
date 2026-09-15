const euro = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", maximumFractionDigits: 4 });
const pct = new Intl.NumberFormat("nl-NL", { signDisplay: "always", maximumFractionDigits: 2 });

function candidateCard(item) {
  item = {...item, symbol: escapeHtml(item.symbol), name: escapeHtml(item.name)};
  const reasons = [
    item.liquid ? "voldoende liquiditeit" : "liquiditeit onvoldoende",
    item.verticalMove ? "verticale beweging: niet najagen" : "geen verticale 24u-piek",
    item.technical?.aligned ? "1u/4u/1d uitgelijnd" : "1u/4u/1d nog niet uitgelijnd",
    item.technical?.volumeConfirmed ? "volume bevestigd" : "volume nog onder bevestiging"
  ];
  return '<article class="candidate"><div><span class="rank">' + item.symbol +
    "</span><h3>" + item.name + "</h3><p>" + reasons.join(" · ") +
    '</p></div><div class="quote"><strong>' + euro.format(item.eurPrice) +
    '</strong><span class="' + (item.change24h >= 0 ? "positive" : "negative") + '">' +
    pct.format(item.change24h) + "%</span><small>score " + item.score + "/100 · " +
    (item.status === "confirmed-watch" ? "technisch bevestigd, wacht op koopzone" : "watchlist") +
    "</small></div></article>";
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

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

function dateTime(value) { return value ? new Date(value).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" }) : "—"; }

async function loadStatus() {
  const response = await fetch("/api/status", { headers: { Accept: "application/json" } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Paperregister niet beschikbaar.");
  const ledger = data.ledger;
  const health = ledger.lastCheck;
  const delayed = health && Date.now() - health.checkedAt > 10 * 60000;
  document.querySelector('#data-status').textContent = !health ? 'Datacontrole nog niet geregistreerd.' :
    'Laatste botcontrole: ' + dateTime(health.checkedAt) + ' · ' + (delayed ? 'VERTRAAGD: langer dan 10 minuten geleden' : health.ok ? 'koersdata beschikbaar' : 'data onvolledig: geen bevestiging op ontbrekende gegevens');
  const frameNames = {oneHour:'1u', fourHour:'4u', oneDay:'1d'};
  document.querySelector('#frame-status').innerHTML = Object.entries(health?.frames || {}).map(([symbol, technical]) =>
    '<p><strong>' + escapeHtml(symbol) + '</strong> · ' + Object.entries(frameNames).map(([key,label]) => {
      const frame = technical[key];
      return label + ': ' + (frame?.available ? 'OK (gesloten ' + dateTime(frame.closedAt) + ')' : 'niet beschikbaar (' + escapeHtml(frame?.reason || 'onbekend') + ')');
    }).join(' · ') + '</p>').join('');
  renderHistory(ledger);
  document.querySelector("#paper-cash").textContent = euro.format(ledger.cash);
  document.querySelector("#bot-status").textContent = data.ready
    ? ledger.reviewedAt ? "Proefweek afgerond en automatisch gepauzeerd voor beoordeling." : ledger.startedAt ? "Autonome papercontrole actief · geen echte orders." : "Klaar; de eerste geplande controle start de proefweek."
    : "Nog niet actief: " + data.blocker;
  document.querySelector("#trial-period").textContent = ledger.startedAt
    ? `Proef: ${dateTime(ledger.startedAt)} t/m ${dateTime(ledger.endsAt)} · resultaat ${euro.format(ledger.realized)} · ${ledger.wins} winst / ${ledger.losses} verlies.`
    : "Beginsaldo €5,00 · proefduur zeven dagen.";
  const tracked = ledger.position || ledger.pending;
  document.querySelector("#position").innerHTML = tracked
    ? `<p class="notice"><strong>${escapeHtml(tracked.symbol)}</strong> · ${ledger.position ? "fictief geopend" : "vooraf gepubliceerde koopzone"} · stop ${euro.format(tracked.stop)} · doel ${euro.format(tracked.target)}</p>`
    : "<p>Geen open fictieve positie of actieve koopzone.</p>";
}

async function runPaperCheck() {
  const response = await fetch("/api/cron", { headers: { Accept: "application/json", "X-Paper-Check": "1" } });
  if (!response.ok) throw new Error("Fictieve marktcontrole is tijdelijk niet gelukt.");
  await loadStatus();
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

async function load() {
  const button = document.querySelector("#refresh");
  const error = document.querySelector("#error");
  button.disabled = true;
  error.textContent = "";
  try {
    const [marketResponse] = await Promise.all([fetch("/api/market", { headers: { Accept: "application/json" } }), loadStatus(), loadAccount()]);
    const data = await marketResponse.json();
    if (!marketResponse.ok) throw new Error(data.message || "Marktdata is tijdelijk niet beschikbaar.");
    document.querySelector("#regime").textContent = data.regime;
    document.querySelector("#btc-change").textContent = pct.format(data.btcChange) + "%";
    document.querySelector("#breadth").textContent = Math.round(data.breadth * 100) + "% stijgend";
    document.querySelector("#updated").textContent = new Date(data.generatedAt).toLocaleString("nl-NL");
    document.querySelector("#candidates").innerHTML = data.candidates.length
      ? data.candidates.slice(0, 5).map(candidateCard).join("")
      : "<p>Geen geschikte liquide kandidaten.</p>";
  } catch (loadError) {
    error.textContent = loadError.message;
  } finally {
    button.disabled = false;
  }
}

document.querySelector("#refresh").addEventListener("click", load);
load();
setInterval(() => { if (!document.hidden) loadStatus().catch(() => { document.querySelector('#data-status').textContent = 'Botstatus momenteel niet bereikbaar.'; }); }, 60000);
setInterval(() => { if (!document.hidden) runPaperCheck().catch(() => { document.querySelector('#data-status').textContent = 'Fictieve marktcontrole tijdelijk niet beschikbaar; nieuwe poging volgt automatisch.'; }); }, 5 * 60000);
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
    '<tr><td>' + escapeHtml(t.symbol) + '</td><td>' + dateTime(t.openedAt) + '</td><td>' + dateTime(t.closedAt) +
    '</td><td>' + (Number.isFinite(t.units) ? t.units.toLocaleString('nl-NL', {maximumFractionDigits: 8}) : '—') +
    '</td><td>' + amount(t.entry) + '</td><td>' + amount(t.exit) + '</td><td class="' +
    (t.net > 0 ? 'positive' : t.net < 0 ? 'negative' : '') + '">' +
    (t.closedAt ? amount(t.net) : 'Nog niet gerealiseerd') + '</td><td>' +
    escapeHtml(t.closedAt ? (reasons[t.reason] || t.reason || 'Verkocht') : 'Open · fictief') + '</td></tr>'
  ).join('') : '<tr><td colspan="8">Nog geen fictieve aankopen of verkopen geregistreerd.</td></tr>';
  const labels = {'trial-started':'Proef gestart', published:'Koopzone gepubliceerd (nog geen aankoop)',
    opened:'Fictief ingekocht', closed:'Fictief verkocht', expired:'Koopzone verlopen',
    invalidated:'Koopzone ongeldig geworden', 'trial-finished':'Proef gepauzeerd voor beoordeling'};
  document.querySelector('#event-history').innerHTML = events.length ? events.slice().reverse().map(e =>
    '<p>' + dateTime(e.at) + ' · ' + escapeHtml(labels[e.type] || e.type) +
    (e.symbol || e.signal?.symbol ? ' · ' + escapeHtml(e.symbol || e.signal.symbol) : '') + '</p>'
  ).join('') : '<p>Nog geen gebeurtenissen geregistreerd.</p>';
}

document.querySelectorAll('[data-view]').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('[data-view]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)));
    document.querySelector('#view-overview').hidden = button.dataset.view !== 'overview';
    document.querySelector('#view-history').hidden = button.dataset.view !== 'history';
  });
});
