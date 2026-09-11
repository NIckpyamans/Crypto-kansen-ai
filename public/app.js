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

async function load() {
  const button = document.querySelector("#refresh");
  const error = document.querySelector("#error");
  button.disabled = true;
  error.textContent = "";
  try {
    const response = await fetch("/api/market", { headers: { Accept: "application/json" } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Marktdata is tijdelijk niet beschikbaar.");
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
