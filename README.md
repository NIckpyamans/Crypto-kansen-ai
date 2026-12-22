# Crypto Kansen AI

Privédashboard en autonome paperbot voor Nicks proefweek met €50 fictief saldo. Dit project staat volledig los van andere projecten.

## Live AI-desk

Het eerste scherm is een live handelsdesk met de tien bots CHIEF, SCOUT, RUG, WHALE, SNIPER, RISK, EXIT, SHILL, SIGNAL en JOURNAL. Elke bot heeft een eigen rol en karakter en onderzoekt live openbare Bitvavo-data: marktstrook, 5m-grafiek, papierportefeuille, orderboek, recente trades en een botlog. De desk vat de tien oordelen samen in één advies met tegenstellingen, doet extra onderzoek naar de top 3 van SCOUT (orderboek, trades en extra kaarsen), toont per bot de gemeten richting na 15 minuten, 1, 4 en 24 uur en 7 dagen, bruto en netto na kosten en spread, met een automatisch berekende 95%-band, en geeft een systeemstatus met zelftest. De paperbot legt bij elke nieuwe trade vast welke bots steunden of blokkeerden en koppelt die review aan het latere resultaat; per bot is te zien hoe vaak steun of bezwaar gelijk kreeg, en afgewezen signalen worden na 4 uur aan de koers getoetst. Daarnaast lopen zeven fictieve proefportfolio's mee op dezelfde papermotor: een controlegroep, vroeg instappen, alleen risk-on, voorzichtig risico, maximaal 50% inleg, een volatiliteitsstop (2× ATR) en een meelopende winststop. Contant is de nulmeting. De paperbot gebruikt 0,25% Bitvavo-kosten per kant (marktorder, instaptarief), een spreadgrens van 0,25% bij de instap en telt per scan welke controle een nieuwe instap tegenhield. De desk toont winstcurves, grootste daling, resultaat per marktregime, uitvoeringskwaliteit (tijd tot fill, drift, spread en kosten bij 0,25%, 0,15% en 0,5% stress), gemiste kansen, een botreview per variant en een vaste leerregel; de paperbotregels veranderen niet. `GET /api/preflight?symbol=BTC` controleert alleen-lezen of fictief traden klaar is en welke voorwaarden voor echte orders nog open staan. Belangrijke wijzigingen verschijnen in het meldingenarchief en optioneel als browser-melding zolang het dashboard open staat. Markt, bot, tab en termijn staan in de link en in de browser. Een korte marktdata-cache van 10 seconden beperkt het aantal Bitvavo-oproepen. De desk vernieuwt elke 20 seconden en gebruikt deterministische regels zonder betaalde AI-dienst. `GET /api/desk` is alleen-lezen en alleen voor de eigenaar; `GET /api/desk?selfcheck=1` test de opslag en journaalwrite. Geen enkele bot plaatst een order of verandert het papierregister. Details: docs/AI-DESK.md.

Het dashboard heeft daarnaast drie alleen-lezen tabbladen: **AI-bots** (wat alle tien bots nu doen, met alle bevindingen en grafieken van stemming en activiteit), **Samenwerking** (het onderzoek welke bots samenwerken en welke los blijven, met de coördinerende bot ORKEST en grafieken) en **Handelsadvies** (de adviseur REGIE die alle botinformatie samenbrengt in koop- en verkoopadviezen met niveaus en geschiedenis). ORKEST en REGIE plaatsen nooit een order; de paperbot blijft de enige beslisser. Het scorebord onder Handelsadvies legt per REGIE-advies en per ORKEST-team de koersuitkomst na 15 minuten, 1 uur, 4 uur en 24 uur vast; een compacte versie staat ook in de AI-bots-tab. Elk advies toont de belangrijkste blokkade, de eerstvolgende stap, het verschil met wat de paperbot doet en een papieren voorwaardelijke order (prijstrigger). Daarnaast loopt een aparte REGIE-proefportefeuille (fictief €50, alleen op KOOP-adviezen, kosten 0,25% en 2% risico per trade) naast de paperbot en contant. Elke bot heeft een gezondheidslabel (verse data, volledige kaarsen, geen eindeloos gelijk oordeel, niet stil). Details: docs/AI-BOTS.md en docs/AI-DESK.md.

## Veiligheidsregels

- Alleen openbare marktdata voor alle analyses; zonder jouw schakelaar worden er geen echte orders geplaatst.
- Zeven dagen paperhandel, daarna automatisch pauzeren en evalueren. Echte handel staat standaard uit en kan alleen door jou worden aangezet; dat vereist minstens 10 afgesloten papertrades met een positieve 95%-band en spread onder 0,3%; zie docs/LIVE-TRADING.md.
- XRP en ONDO worden uitsluitend als bestaande posities gevolgd.
- ONDO wordt niet gebruikt voor kortetermijnhandel; XRP wordt niet als kortetermijnverkoop geadviseerd.
- Een kandidaat is pas een fictief koopsignaal na een vooraf gemelde koopzone, bevestigde activatie en netto risico-rendement van minimaal 1:2.
- De standaardweergave is een analyse of watchlist, geen koopopdracht.

## Databronnen

- CoinGecko voor marktbreedte, prijzen, volume en 24-uursverandering.
- Bitvavo voor verhandelbare EUR-markten en uitvoerbare EUR-midprijzen.
- Geen ongeverifieerde sociale-mediafeeds.

## Minuutplanner

De papercontrole hangt aan een beveiligde minuutoproep (`GET /api/cron` met `X-Paper-Scheduler: 1`). Twee planners zijn ondersteund: cron-job.org (job `8489616`) en een Cloudflare Worker Cron Trigger in `scheduler/cloudflare-worker`. Gebruik er één tegelijk; elke oproep schrijft het register en telt mee in het dagbudget.

Het dashboard toont per dag hoeveel minuutoproepen zijn ontvangen ten opzichte van het verwachte aantal. Normale leveringsjitter van enkele seconden telt niet als gemiste minuut; alleen echt ontbrekende oproepen verlagen de dekking. Loopt de planner achter, dan blijven nieuwe fictieve instappen geblokkeerd tot er weer zes opeenvolgende vertrouwde minuutoproepen zijn.

## Handelmodus

Eén schakelaar in het dashboard: **Fictief** (standaard) of **Actief**. Actief eist `LIVE_TRADING_ENABLED=1`, een Bitvavo-sleutel met lees- en handelsrechten zonder opnamerechten, een gezonde minuutplanner, bewezen paperwinst (minstens 10 afgesloten trades en 95%-band boven €0), spread onder 0,3% en de getypte bevestiging `ACTIEF HANDELEN`. De paperbot blijft de beslissingen nemen; actief plaatst per fictieve positie één marktkoop en bij het sluiten één marktverkoop. Er is geen vast plafond van €5: de inzet volgt de papierbot (maximaal 2% risico per trade, harde stop) en je vrije EUR-saldo min een kleine kostenmarge. `LIVE_MAX_ORDER_EUR` is optioneel; zonder die variabele geldt een dagverliesstop van 10% van je live saldo (`LIVE_DAILY_LOSS_PCT`), of een eigen bedrag via `LIVE_DAILY_LOSS_EUR`. Daarbovenop gelden een weekverliesplafond (20%), totaalverliesplafond (30%), een risicogrens per trade (2% van het saldo), een totale inzetgrens (100%) en een herstelpauze van 24 uur na een automatische stop of drie verliezen op rij. Vóór een order toont de controle een risicovoorbeeld (order, kosten, geschat verlies bij stop, resterende budgetten) en waarschuwt bij een grote inzet zonder die te blokkeren zolang de stop binnen de grens blijft. Een dode man controleert of de minuutplanner en een open positie nog actueel zijn. Open of onzekere orders worden na een herstart eerst afgehandeld voordat een nieuwe order mag; deelvullingen worden eerlijk geboekt. Het live handelslogboek toont elke echte trade met order-id's, kosten en verschil met de paperbot en is te downloaden als CSV (`GET /api/status?action=live-log&format=csv`). Optioneel gaan urgente meldingen naar een webhook of e-mail. Elke fout, onverwachte munt of overschrijding zet de schakelaar terug naar fictief en vraagt om een nieuwe bevestiging. Details: docs/LIVE-TRADING.md; onderzoek naar meerdere posities: docs/MULTI-POSITION.md.

## Strategie-onderzoek

`lib/strategy-engine.js` en `scripts/strategy-research.mjs` voegen het onderzoeksdeel uit *100,000 Trading Strategies with Jev* toe: 100.000 kandidaatconfiguraties op openbare Bitvavo-kaarsen, met backtest, harde filters, walk-forward, parametergevoeligheid, Monte Carlo en een deterministische KEEP/REVIEW/REJECT-gate. `npm run research` schrijft `research/strategy-report.json`; het dashboard toont de laatste run onder Schaduwanalyse en `GET /api/strategy` geeft dezelfde gegevens. De engine plaatst geen orders, roept geen AI-betaaldienst aan en wijzigt het fictieve register niet. Details en de eerste uitkomst: docs/STRATEGY-ENGINE.md.

## Externe signalen

`POST /api/signal` ontvangt ondertekende alerts van TradingView, Hermes of een eigen script. De webhook controleert het geheim (`SIGNAL_WEBHOOK_SECRET`, Bearer, HMAC of token), de vaste vorm, een versienummer op de strategie, de muntlijst (XRP en ONDO geweigerd), de leeftijd (maximaal 120 seconden) en dubbele leveringen op `event_id`. Daarna volgt een deterministische risicogrens op het fictieve register (standaard 2% dagstop, 7% totaalstop, 1 positie). Elk besluit is `WATCH` of `NO_ACTION`: een alert wordt nooit een order. Het dashboard toont de inbox onder **Externe signalen**; `GET /api/signal` geeft dezelfde gegevens voor de eigenaar. Details: docs/SIGNALS.md.

## Productie-instellingen

Koppel een Upstash Redis-database in Vercel en stel de cron- en loginwaarden daar als afgeschermde omgevingsvariabelen in. Het dashboard leest alleen de status en voert zelf geen papercontrole uit; de minuutplanner voert de controle uit en GitHub Actions roept dezelfde route aan als reserve. Zet dezelfde cronwaarde als GitHub Actions Secret. Alle schermen en API-routes vereisen eigenaar-authenticatie. Geen geheim staat in GitHub.

Na de eerste geslaagde croncontrole begint de proefweek. Stort nog geen geld en maak nog geen handels-API-sleutel aan.

## Controle

Gebruik npm test, npm run check en npm run monitor:code.
# Prospectieve schaduwanalyse (vanaf 28 september 2026)

Het tabblad **Schaduwanalyse** vergelijkt uitsluitend nieuw gepubliceerde fictieve signalen: het bestaande +5%-doel en de huidige uitstap tegen een +2%-doel, een koersstructuuruitstap zonder RSI-bovengrens en een +8%-doel. De harde stop blijft in elk scenario actief; alle scenario's verlopen uiterlijk na 72 uur. Iedere uitkomst gebruikt later werkelijk ontvangen Bitvavo-biedprijzen, de oorspronkelijke instap en 0,5% gesimuleerde kosten per kant. Een apart scenario met 0,25% per kant toont uitsluitend de gevoeligheid voor kosten; het vertegenwoordigt geen gegarandeerd Bitvavo-tarief.

Bij de top drie van de bestaande liquide voorselectie worden 24-uursbewegingen van 2–5% en 5–8% prospectief als *observatie* vastgelegd. De latere 1/4/24-uurswaarden zijn geen fictieve trades en impliceren geen voorspelling van een piek. Nieuwe noteringen krijgen dezelfde identiteit-, liquiditeit-, spread- en koershistoriecontroles. Er worden geen nieuwe marktabonnementen of model-API-aanroepen toegevoegd.

Alle metingen zijn gescheiden van het officiële €50-paperregister opgeslagen in `state.research`; de auteur kan ruwe observaties downloaden via het afgeschermde `GET /api/research`. Per scan worden hooguit drie actuele candidates voor watchobservaties opgenomen; maximaal 80 recente signaalevaluaties en 90 watches blijven in het register om de gratis opslag en reactietijd te begrenzen. Download ruwe meetgegevens geregeld voor een langere onderzoeksperiode. Een onvolledige reeks of verouderde biedprijs telt niet mee als een complete vergelijkbare trade. De geautomatiseerde analyses wijzigen nooit zelf instap-, uitstap- of risicoregels en kunnen geen echte Bitvavo-order plaatsen.

