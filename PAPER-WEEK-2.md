# Fictieve proefweek 2

Echt handelen blijft uit. Budget €5, netto gerealiseerde resultaten worden hergebruikt.
De vorige proef blijft volledig bewaard in previousTrials. Geen achteraf geboekte trades.

Instap: gesloten 5m en 15m momentum, uitbraak of voorafgaande uitbraak met retest,
volume >=1,5 maal gemiddelde, steun vanuit 1u/4u/1d, geen risk-off markt.
29 expliciet geïdentificeerde munten binnen CoinGecko top250 worden gefilterd op
liquiditeit en Bitvavo EUR-bied/laat; de beste12 krijgen volledige candles.
Dit is geen scan van iedere bestaande munt. XRP, ONDO, memes en stablecoins uitgesloten.
Doel +5% bruto, stop -0,9%, conservatief 0,5% kosten per zijde plus bied/laatspread.
Maximaal 2% verwacht stoprisico en netto R:R >=2. Gaps kunnen groter verlies veroorzaken.
Koopzone geldig30min; daadwerkelijke instap alleen met een latere waargenomen koers.

## Nog aan te sluiten planner

Draai `node scripts/paper-worker.mjs` op een continu beschikbare Node22+-host.
Stel CRON_SECRET in via de secret manager van die host (dezelfde als Vercel).
Geen Bitvavo-sleutels nodig. Gebruik een supervisor met automatische herstart.
Geen GitHub-hosted langdurige loop of browser als betrouwbare planner gebruiken.

Worker roept /api/cron elke60seconden aan, met server-authenticatie en
X-Paper-Scheduler:1. Idle volledige scan300s; koopzone/positie60s.
Zes opeenvolgende serverheartbeats met intervallen45–75s én gezonde koersdata
zijn nodig voordat zeven proefdagen starten. Bij vertraging blokkeren nieuwe
instappen. Open posities blijven bij volgende verse quote geëvalueerd.
Geen garantie dat dalingen tussen waarnemingen gezien worden.

Vercel Pro minuutcron is alternatief; daarvoor moeten abonnement en cronconfig
apart worden ingericht. De deploy zelf activeert geen betaald abonnement.
Dashboard toont ieder frame en vertraging; review bevat cadence en oude proef.
Dagelijkse AI-beoordeling is afzonderlijk ingesteld. Er is geen live socialmediafeed
gekoppeld en socialmedia alleen is nooit een automatische instapreden.
