# Fictieve proefweek 2

Echt handelen blijft uit. Budget €50, netto gerealiseerde resultaten worden hergebruikt.
De vorige proef blijft volledig bewaard in previousTrials. Geen achteraf geboekte trades.

Instap: gesloten 5m en 15m momentum, uitbraak of voorafgaande uitbraak met retest,
volume >=1,5 maal gemiddelde, steun vanuit 1u/4u/1d, geen risk-off markt.
Alle actieve Bitvavo EUR-markten worden gekruist met CoinGecko top250.
Bekende identiteiten blijven behouden; nieuwe identiteiten vragen unieke symbolen,
exact overeenkomende namen en verse categoriegegevens. Maximaal vier nieuwe
identiteitscontroles per uur, maximaal twaalf volledige candle-onderzoeken per scan.
Minimaal €500m marktkapitalisatie, €25m wereldwijd volume, €100k EUR-volume op
Bitvavo en maximaal 0,3% spread. XRP/ONDO blijven beschermd.
Dit is geen scan van iedere bestaande munt. XRP, ONDO, memes en stablecoins uitgesloten.
Doel +5% bruto, stop -0,9%, 0,25% Bitvavo-kosten per zijde (marktorder, instaptarief) plus bied/laatspread.
Maximaal 2% verwacht stoprisico en netto R:R >=2. Gaps kunnen groter verlies veroorzaken.
Koopzone geldig 30 min; daadwerkelijke instap alleen met een latere waargenomen koers.

## Planner

De aangesloten gratis cron-job.org minuutplanner roept de beveiligde GET-route aan.
Alternatief: `node scripts/paper-worker.mjs` op een continu beschikbare Node22+-host.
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
De tien bots zijn deterministisch; er is geen betaalde AI-dienst of dagelijkse AI-beoordeling. Er is geen live socialmediafeed
gekoppeld en socialmedia alleen is nooit een automatische instapreden.

## Bronnenuitbreiding sources-1

Geen reset of wijziging van eerdere trades. De bronversie wordt in het register gezet.
CoinGecko global/top250/trending/sectoren en maximaal vier metadata-aanvragen worden
hoogstens eenmaal per uur opgehaald. Redis claim voorkomt dubbele aanvragen,
ook na koude starts of fouten. Maximaal 5.760 aanvragen per 30 dagen onder normaal
continu gebruik; geen betaalde API of nieuwe abonnementen. Dit is geen garantie
tegen wijzigingen in gratis limieten. Maximaal twee uur oude context mag worden
gebruikt met zichtbaar tijdstip; daarna blokkeren nieuwe signalen. Retries wachten
tot het volgende uur; de laatste geldige ophaaltijd wordt nooit kunstmatig vernieuwd.

De markt-/positiebeslissing en opslag gaan vóór contextverversing. Nieuws zit niet
in collectMarket en ontvangt geen credentials. De contextverversing gebruikt de
bestaande minuutaanroep ná de besluitvorming, met eigen opslag/uurclaim en korte
netwerktime-outs. Er wordt dus geen extra betaalde scheduler geïntroduceerd.
Bij actieve koopzone/positie worden alleen de gevolgde munt en BTC volledig bekeken.

Kraken ticker EUR wordt als onafhankelijke prijsreferentie zichtbaar (geen OHLC-
trendbevestiging). Meer dan 2% verschil blokkeert nieuwe signalen/instappen.
Ontbrekende of niet-eenduidige Kraken-dekking wordt expliciet gemeld en is geen
bevestiging; bestaande stop-/doelcontroles blijven Bitvavo gebruiken. Geen quotes
van andere beurzen als fictieve Bitvavo-uitvoering opslaan.

Kraken Blog en Ethereum Foundation RSS/Atom worden ieder uur apart verwerkt.
Alleen titel, oorspronkelijke URL en datum, geen geruchten of automatische
sentimentscore/kooptrigger. Onbereikbare of ongeldige feeds blijven zichtbaar als
fout. Geen continue socialmediafeed en geen garantie dat elk relevant bericht
in deze beperkte selectie zit.

Datagezondheid blijft streng zichtbaar per munt/tijdframe. Een ontbrekend frame
van één kandidaat blokkeert alleen die kandidaat; gezonde BTC/context en alle
vereiste frames van de gekozen kandidaat blijven verplicht. Geen false-green
bij een gedeeltelijk mislukte scan.
