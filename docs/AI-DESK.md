# Live AI-desk

Het eerste scherm van het dashboard is een live handelsdesk met openbare Bitvavo-data. Tien bots kijken ieder naar hun eigen vraag. Ze gebruiken vaste, deterministische regels op live data. Er is geen betaalde AI-dienst, geen extra API-sleutel en geen taalmodel nodig.

## De tien bots

| Bot | Karakter | Wat de bot onderzoekt |
| --- | --- | --- |
| CHIEF | Kalm en zakelijk | BTC 24 uur en 7 dagen, 7-daagse volatiliteit, marktbreedte, regime, handelsmodus en minuutplanner. Geeft de richting van de desk. |
| SCOUT | Snel en nieuwsgierig | Toegestane EUR-markten met een stijging van 0,5% tot 8%, minstens €250k volume en spread onder 0,3%. |
| RUG | Argwanend | Spread, volume, 24u-range, verouderde koersen en orderboekdiepte. Waarschuwt voor kwetsbare markten; dit is geen fraudeoordeel. |
| WHALE | Geduldig | Bied- en laatwaarde in de bovenste 25 orderboekniveaus, de grootste ordermuur en de netto stroom van de laatste 30 trades. |
| SNIPER | Precies | 5m/15m/1u/4u/1d-trend, RSI, uitbraak of retest, volume en spread. Wacht op bevestiging en plaatst geen order. |
| RISK | Streng | Dag- en totaalverlies, aantal posities, minuutplanner, papierregister en spread. Kan nieuwe fictieve instappen blokkeren. |
| EXIT | Strikt | Open fictieve positie of koopzone: stop, doel, 72-uurslimiet en resterende geldigheid. |
| SHILL | Luid en sceptisch | Hypefilter: stijgers van 8% of meer, ruime 24u-range en een oververhitte 5m-RSI. Waarschuwt juist om niet te jagen. |
| SIGNAL | Oplettend | Webhookstatus, inbox, laatste signaal en de hash-keten van het signalenlogboek. Actie blijft altijd WATCH of NO_ACTION. |
| JOURNAL | Rustig en precies | Papertrades, resultaat, onderzoeksproeven, strategie-gate, holdout en het journaal zelf. |

## Live gegevens

`GET /api/desk` is alleen voor de eigenaar en is alleen-lezen. De route haalt openbare Bitvavo-data op: alle EUR-tickers, 5m-kaarsen voor de marktstrook, 15m/1u/4u/1d-kaarsen voor de gekozen markt, het orderboek (25 niveaus), de laatste 30 trades en dagkaarsen van BTC voor de 7-daagse trend en volatiliteit. Voor de top 3 van SCOUT komen daar automatisch orderboek, recente trades en 5m/15m/1u/4u/1d-kaarsen bij; gedeelde aanvragen worden maar één keer gedaan. De pagina ververst elke 20 seconden zolang het tabblad open is. Een korte marktdata-cache van 10 seconden deelt een recente oproep tussen snel herladen, zelftest en parallelle tabbladen. De systeemstatus toont of de marktdata uit die cache komen.

Het papierregister, de signaleninbox, het botjournaal, de staat van dienst, het meldingsarchief, de adviesgeschiedenis van REGIE, het scorebord en de REGIE-proefportefeuille komen uit Redis. De desk leest die acht in één gecombineerde, budgetbewuste bronaanvraag en houdt de uitkomst tien minuten warm. Zonder Redis blijft de marktdata en de botlogica werken; RISK blokkeert dan omdat het papierregister niet leesbaar is. De systeemstatus toont het verbruik van het bronbudget in bytes en opdrachten.

## SCOUT-onderzoek en klikbare munten

De kaart **SCOUT · dieper onderzoek** toont de top 3 kandidaten uit hetzelfde venster als SCOUT: 24u-stijging tussen 0,5% en 8%, minstens €250k volume en spread onder 0,3%. Voor elke kandidaat leest de desk het orderboek (diepte, bieddruk, grootste muren), de netto stroom van recente trades en de techniek op 5m, 15m, 1u, 4u en 1d. Ontbrekende onderdelen staan er eerlijk bij; de kaart is een momentopname en geen instap. Muntnamen in de bevindingen, het deskadvies, de meldingen en de botreview zijn klikbaar en openen dezelfde markt in de grafiek. Bij het extra onderzoek let de desk op de Bitvavo-limieten: alleen de top 3, gedeelde aanvragen en een korte cache.

## Botjournaal

Het journaal (`crypto-kansen-ai:sources:v1:agent-journal`) bewaart maximaal 60 regels. Een regel komt alleen bij een echte beslissing: een nieuwe combinatie van oordeel, status, munt en een reden zonder prijzen. Een nieuwe kop met alleen een nieuwe koers telt niet als beslissing. Bij elke regel bewaart het journaal een korte `evidence`-regel met de belangrijkste cijfers. Keert een bot binnen tien minuten terug naar dezelfde status, dan komt er geen tweede regel. Het log op de desk toont de laatste 40 regels en heeft een filter per bot.

## Gezamenlijk deskadvies

Boven de bots staat één conclusie voor de gekozen markt: `GEBLOKKEERD`, `SETUP BEVESTIGD`, `KANS IN ONDERZOEK`, `LET OP`, `ALARM` of `WACHTEN`. De conclusie noemt de steun, de bezwaren, de wachtende bots, de tegenstellingen en de eerste voorwaarde die moet veranderen. Klik op een botnaam om zijn uitleg te openen. Een bevestigde setup vereist een technische bevestiging van SNIPER, ruimte van RISK en geen bezwaar van RUG of SHILL op de gekozen markt. De conclusie blijft observatie en bevat geen order.

## Nieuwe tabbladen: AI-bots, Samenwerking en Handelsadvies

Het dashboard heeft drie extra tabbladen. Ze gebruiken dezelfde alleen-lezen data uit `GET /api/desk` en plaatsen geen order.

- **AI-bots** toont alle tien bots als kaarten met rol, karakter, status, oordeel, alle bevindingen, concrete vervolgstappen, teamindeling, munt en activiteit uit het journaal. Daarnaast staan twee grafieken: de verdeling van de huidige stempels (steun, bezwaar, let op, wacht) en de activiteit per bot uit het journaal.
- **Samenwerking** toont het onderzoek welke bots samenwerken en welke los blijven, de coördinerende bot **ORKEST** en de grafieken die ORKEST maakt: kracht per groep, stemming per groep, activiteit per bot en de overeenstemmingsmatrix van de huidige stempels. Klik hier voor de volledige uitkomst en uitleg: [AI-BOTS.md](AI-BOTS.md).
- **Handelsadvies** toont de alleen-lezen adviseur **REGIE**. REGIE trekt alle informatie van de tien bots, het orderboek, de marktdata en het papierregister samen in aparte koop- en verkoopadviezen, met advieskracht (0–100), overeenstemming, instap, stop, doel, reden en de bijdrage van elke bot. Een koopadvies heet pas `KOOP` bij een bevestigde setup zonder blokkade; anders `KOOPKANDIDAAT`, `WACHT` of `GEBLOKKEERD`. Een open positie krijgt `AANHOUDEN` of `VERKOOP` als de stop of het doel geraakt is. De adviezen staan ook in een grafiek in de tijd; nieuwe punten komen alleen bij een andere uitkomst of een duidelijk andere score. De geschiedenis staat in `crypto-kansen-ai:sources:v1:agent-advice` (maximaal 60 punten, 7 dagen).

## Staat van dienst

De desk meet de richting van oproepen van zes bots: CHIEF (risk-on omhoog, risk-off omlaag), SCOUT (kans, koers omhoog), SNIPER (setup klaar, koers omhoog), WHALE (bieddruk omhoog of laatdruk omlaag), SHILL (hype-alarm, koers omlaag) en RUG (let op, koers omlaag). Bij zo'n oproep bewaart de desk een compacte momentopname en meet later de koersbeweging na 15 minuten, 1 uur, 4 uur, 24 uur en 7 dagen. De uitslag telt bij de eerste deskverversing na de termijn. De bruto uitslag is de koersrichting zonder kosten. Voor elke nieuwe oproep legt de desk ook de bied- en laatprijs vast en berekent zij een netto uitslag: 0,25% kosten per kant (Bitvavo marktorder, instaptarief) en de gemeten spread (aankoop tegen laat en verkoop tegen bied, of andersom bij een omlaag-oproep). Oudere cellen zonder bied- en laatprijs houden alleen bruto; de desk verzint geen netto resultaat. Een oproep die actief blijft, telt één keer. Dezelfde oproep van dezelfde bot en munt telt binnen vier uur niet opnieuw. Maximaal 120 oproepen staan open; een open oproep zonder verse koers verloopt na 8 dagen.

De uitkomst staat in `crypto-kansen-ai:sources:v1:agent-track-record` als kleine tellers per bot, termijn en marktregime van CHIEF (`RISK_ON`, `NEUTRAAL`, `RISK_OFF`). Naast `n`, `hits` en `sumReturnPct` bewaren nieuwe tellers `netN`, `netHits` en `sumNetReturnPct`; de desk toont ook de aanname (`feeRate` 0,0025 en `usesObservedSpread`). Netto tellers van een ander kostentarief worden niet met de nieuwe gemengd; de bruto reeks blijft staan. De desk toont per termijn de bruto trefkans, het aantal gevallen en de gemiddelde koersbeweging, en daarnaast het netto gemiddelde en het aandeel positieve netto-uitkomsten, per bot en per regime. Bij minder dan vijf gevallen staat het label `klein`. De interpretatie komt niet uit een vaste grens: per cel berekent de desk een Wilson 95%-band uit de waargenomen treffers en gevallen. Alleen als de hele band boven 50% ligt, staat er `boven kans`; ligt de band onder 50%, dan staat er `onder kans`; anders `onbeslist`. Dezelfde band geldt voor de netto-uitkomsten. Zonder leesbare blijvende opslag houdt de desk de staat van dienst niet bij. RISK, EXIT, SIGNAL en JOURNAL geven geen richting en tellen niet mee. Een hoge trefkans op weinig gevallen is geen bewijs van voorspelkracht.

## Paperbot-review en meldingen

Bij elke nieuwe papertrade legt de paperbot op het moment van de gebeurtenis een compacte `botReview` vast in het papierregister: welke bots steunden, welke blokkeerden en met welke reden. Dat gebeurt bij publiceren, openen, sluiten, verlopen, ongeldig worden en afgewezen signalen. WHALE en SIGNAL doen niet mee in de paperbotcontrole en staan als niet geraadpleegd vermeld. De review gebruikt de regels van de paperbot zelf (marktregime, momentum, techniek, Kraken-controle, instapregel, risicogrens, EXIT-regel). Oudere trades van vóór deze versie hebben geen review; de desk vult die niet achteraf in. De tab **Botreview** toont de laatste reviews en de munt is klikbaar.

De desk koppelt elke review aan het latere resultaat. Bij een gesloten papertrade krijgen de reviewregels van publiceren, openen en sluiten hetzelfde resultaat: winst, verlies of gelijk, op basis van het netto papierresultaat (inclusief kosten en spread). De tab **Botreview** vat per bot samen hoe vaak steun of bezwaar gelijk kreeg: goed betekent steunde een winsttrade of blokkeerde een verlies; fout is het omgekeerde. EXIT sluit de trade en telt niet als voorspelling; WHALE en SIGNAL doen niet mee. Afgewezen signalen worden geen papertrade; de paperbot slaat bij zo'n afwijzing de bied- en laatprijs op en toetst de bezwaren één keer na 4 uur aan de biedprijs, met dezelfde 0,25% per kant en spread. Een controle die meer dan een uur te laat is of geen verse koers heeft, krijgt geen uitslag. Oude afgewezen signalen zonder vastgelegde prijs worden niet achteraf getoetst. De paperbot blijft de enige beslisser; de review verandert geen regel en plaatst geen order.

## Proefportfolio's

Naast de paperbot lopen zeven denkbeeldige proefportfolio's mee op dezelfde marktscans en openbare Bitvavo-data. Ze gebruiken dezelfde papermotor als de paperbot: dezelfde koopzone, publicatie, fill, stop, doel, trendbreuk, 72-uurslimiet, 0,25% kosten per kant (Bitvavo marktorder, instaptarief) en bied-/laatprijzen. Elk begint fictief met €50 en houdt maximaal één positie aan. Per variant verandert maar één ding:

- **Zelfde als paperbot** is de controlegroep en gebruikt exact dezelfde instap, uitvoering en risicogrens als de paperbot.
- **Vroeg instappen** koopt op dezelfde basissetup, maar wacht niet op de instapregel (uitbraak of terugtest dicht bij het niveau).
- **Alleen risk-on** gebruikt dezelfde instap als de paperbot, maar handelt alleen als CHIEF `risk-on` ziet.
- **Voorzichtig risico** gebruikt dezelfde instap, met 1% risico per trade, 1% dagstop en 3,5% totaalstop. De dagstop heft op de volgende dag op; de totaalstop stopt de variant. Na minstens 30 trades wordt beoordeeld of de stops beter zijn dan de paperbot; overname gebeurt niet automatisch.
- **Maximaal 50% inleg** gebruikt dezelfde instap en uitstap, maar zet maximaal €25 per trade in in plaats van de hele cash.
- **Stop op volatiliteit** gebruikt dezelfde instap en hetzelfde +5%-doel, met een stop op 2× ATR(14) van gesloten 5m-kaarsen, begrensd tussen 0,9% en 1,7%. Zonder voldoende kaarsen wacht deze variant.
- **Meelopende winststop** gebruikt dezelfde instap en beginstop, maar schuift de stop omhoog naar 0,8% onder de hoogste biedprijs zodra de koers boven de instap komt. De stop gaat nooit omlaag.

**Contant (nulmeting)** doet geen trades en blijft op €50. Zo zie je of een variant beter is dan niets doen.

De proefportfolio's staan gescheiden in het papierregister onder `shadowPortfolios` (versie 3). Oudere metingen (versies 1 en 2) worden gereset, omdat ze andere kosten, spreadregels of varianten gebruikten. Per proefportfolio blijven maximaal 20 afgesloten trades bewaard. Ze lezen of wijzigen de officiële paperbot niet en plaatsen geen order.

### Vaste leerregels

De beoordeling staat vooraf vast en wordt niet achteraf aangepast. Een variant krijgt minimaal 30 en maximaal 50 afgesloten trades en stopt uiterlijk na 30 dagen. De desk berekent per variant het gemiddelde netto resultaat per trade en een 95%-band. Alleen als de hele band boven €0 ligt, is het oordeel **beter na kosten**; ligt de hele band onder €0, dan is het **slechter na kosten** en stopt de variant. Anders is het **onbeslist**. Bij minder dan 30 trades staat **te weinig trades**. De volledige regel staat ook in de kaart.

### Uitvoeringskwaliteit en botreview

Per afgesloten trade bewaart de desk de tijd tussen beslissing en fill, de koersdrift, de spread bij beslissing en uitstap, de betaalde kosten en het netto resultaat bij 0,25% marktorderkosten, 0,15% limietorderkosten en 0,5% stresskosten per kant. Zo zie je of een voordeel alleen bij lagere kosten bestaat. Elke proefportfolio-trade krijgt ook een eigen botreview met dezelfde steun- en bezwaarregels als de paperbot, maar de scores worden apart per variant geteld. EXIT sluit de trade en telt niet als voorspelling; WHALE en SIGNAL doen niet mee.

### Gemiste kansen

De paperbot telt per scan welke controle een nieuwe fictieve instap tegenhield: bijvoorbeeld een te wijde spread, een koers te ver van het niveau, onvoldoende volume, een ongeldig plan of een markt- of plannergate. Een geslaagde publicatie van een koopzone telt als succes. De kaart **Gemiste kansen** in de desk toont de meest voorkomende blokkades met aandeel. De teller staat compact in `entryBlockerStats` in het papierregister en verandert geen instapregel. Pas na deze meting wordt één regel per keer in een aparte proefportfolio getest.

### Vergelijking en uitvoeringscontrole

De kaart **Proefportfolio's** toont de zeven varianten, de winstcurves, waarde, netto resultaat, grootste daling, trades, resultaat bij 0,5% stresskosten, oordeel en resultaat per marktregime. Daarnaast staat een alleen-lezen knop **Controleer nu** (`GET /api/preflight?symbol=...`). Die controle test of fictief traden klaar is (opslag, papierregister, fictieve modus, minuutplanner, laatste marktcontrole) en controleert zonder order het Bitvavo-saldo, open orders, minimumorder, spread (maximaal 0,3%), Bitvavo-tarief, bewijs van winst en klok. Zonder Bitvavo-sleutel blijven de echte controles overgeslagen; fictief traden werkt wel. De route verstuurt uitsluitend leesverzoeken en plaatst nooit een order.

De paperbot blijft de enige beslisser. De bestaande strategiestudie op openbare kaarsen vond geen robuust extra rendement: van de 241 getoetste kandidaten bleven er 64 positief bij conservatieve kosten, maar 0 bij zware kosten, en geen enkele kandidaat haalde de KEEP-gate. De proefportfolio's meten daarom eerlijk verder in plaats van de paperbotregels op winst aan te passen.

De desk bewaart belangrijke wijzigingen in `crypto-kansen-ai:sources:v1:agent-notifications` (maximaal 30 meldingen). Deze gebeurtenissen geven een melding: een nieuwe SCOUT-kans, een RISK-blokkade die ontstaat of verdwijnt, een EXIT-alarm, een gebroken signaalketen, een nieuwe papertrade die opent of sluit, een stilstaande minuutplanner, een open positie zonder geldige stop, het naderen van het dagverliesplafond, een automatische live-stop, een actieve herstelpauze, een sterk REGIE-advies, een naderende prijstrigger en één dagbericht per dag. De eerste run legt alleen een nulmeting vast en stuurt geen oude gebeurtenissen. Dezelfde melding heeft een korte cooldown, zodat een flapperende bot niet blijft melden. De kaart **Meldingen** toont de laatste meldingen en telt nieuwe meldingen sinds je op **Markeer gelezen** klikte. Met **Browser-meldingen aan** vraagt de pagina toestemming voor meldingen van de browser. Optioneel stuurt de minuutcontrole urgente meldingen door naar een eigen webhook (`ALERT_WEBHOOK_URL`, optioneel `ALERT_WEBHOOK_TOKEN`) of e-mail via Resend (`RESEND_API_KEY`, `ALERT_EMAIL_TO`, `ALERT_EMAIL_FROM`); zonder die variabelen blijft het stil. Alleen https-webhooks en volledige e-mailinstellingen worden gebruikt en een mislukte verzending blokkeert de papiercontrole nooit. Zonder leesbare opslag worden meldingen niet bewaard.

## Scorebord, REGIE-proefportefeuille, triggers en botgezondheid

Het scorebord (`crypto-kansen-ai:sources:v1:advice-scoreboard`) staat in de tab **Handelsadvies** en compact in de tab **AI-bots**. De **REGIE-proefportefeuille** (`crypto-kansen-ai:sources:v1:regie-portfolio`) is een aparte fictieve portefeuille van €50 die alleen op `KOOP`-adviezen van REGIE handelt, tegen de laatprijs met 0,25% kosten per kant en minimaal 0,9% stop / 5% doel als niveaus ontbreken, met maximaal 2% risico per trade en één positie. De uitstap volgt stop, doel, 72 uur of een `VERKOOP`-advies tegen de biedprijs. De kaart vergelijkt de proef met de paperbot en met contant geld; de proef leest of wijzigt het papierregister niet en plaatst geen order. Zonder blijvende opslag wordt de proef niet bewaard en staat dat er eerlijk bij.

**Prijstriggers** (`lib/price-triggers.js`) zetten elk koop- en verkoopadvies om in een papieren voorwaardelijke order, bijvoorbeeld “Koop alleen als de koers de koopzone €x–€y raakt” of “Verkoop bij stop €x of doel €y”. Ook de koopzone en open positie van de paperbot staan erbij. Per trigger ziet de desk of de koers in de zone is, hoe ver de koers ervan af staat en of hij nadert (binnen 0,5%). Stale koersen of ontbrekende niveaus krijgen een eerlijke status; er wordt niets op de beurs geplaatst.

**Botgezondheid** (`lib/bot-health.js`) geeft elke bot een label op basis van marktdata en journaal: `data_stale` (marktdata te oud), `candles_missing` (kaarsen ontbreken), `same_verdict_long` (te lang hetzelfde oordeel zonder wijziging) en `silent` (bot heeft lang niets vastgelegd). Het label staat op de botkaart en in de invoertabel van REGIE; het verandert geen oordeel en blokkeert niets.

## Deelbaar en uitleg

De gekozen markt, bot, tab, termijn en logfilter staan in de link (`?symbol=ETH&bot=scout&tab=research&horizon=7d&log=whale`) en worden ook in de browser onthouden. Een gedeelde link opent dezelfde stand; zonder parameters vult de browser de laatst gekozen stand in. De uitklapbare uitleg **Hoe werken de bots?** vertelt dat de bots vaste, deterministische regels gebruiken zonder taalmodel of betaalde AI-aanroep en dat alleen de paperbot beslist.

## Systeemstatus, RISK en zelftest

De desk toont de leeftijd van de koers, het aantal gelezen kaarsen, de orderboek- en trade-status, of de opslag leesbaar is, het gebruikte bronbudget in bytes en opdrachten, de marktdata-cache en wanneer het journaal voor het laatst is opgeslagen. RISK geeft bij een veto concrete stappen: welke opslagvariabelen ontbreken, hoeveel vertrouwde minuutoproepen nog nodig zijn, of welke spread te wijd is. De knop **Zelftest** roept `GET /api/desk?selfcheck=1` aan. Die alleen-voor-de-eigenaar-route test marktdata, opslaglezen, een echte journaalwrite en het opslagbudget. Als optionele controle meldt hij ook of het SCOUT-onderzoek volledig is gelezen. Een zelftest verbruikt een paar opslageenheden en draait alleen op verzoek.

## Datapoort, bewijs en leerrapport

- **Datapoort (`lib/data-trust.js`)**: beoordeelt versheid (grens 5 min, waarschuwing na 2 min), spread (waarschuwing boven 1%, blokkade boven 5%), kaarsen, orderboek en de Kraken-controle (blokkade bij ≥2% afwijking). Een blokkade stopt nieuwe instappen in de papermotor en de live-instap en zet sterke koopadviezen op `GEBLOKKEERD`; verkopen worden nooit geblokkeerd. De desk toont status, score en elke controle.
- **Verwachtingswaarde in euro (`lib/expected-value.js`)**: per koopadvies de gemeten trefkans met Wilson-95%-band, winst bij doel, verlies bij stop en kosten uit het dieptemodel of 0,5% retourkosten. Alleen bij voldoende metingen (20 voor adviezen, 10 voor live) en een band die niet over nul ligt volgt positief of negatief. Een negatieve verwachting blokkeert een live-instap; de desk toont ook de gevoeligheidsanalyse (`lib/advice-sensitivity.js`): wat één andere botinvoer met het REGIE-advies zou doen.
- **Advieslevenscyclus (`lib/advice-lifecycle.js`)**: in de tab Handelsadvies koppelt de desk elk advies aan trigger, koopzone, papertrade binnen 4 uur en resultaat, met conversie per verdict en stagnatie per blokkade.
- **Eerlijke ranglijst (`lib/strategy-leaderboard.js`)**: paperbot, REGIE-proef, proefportfolio's en echt handelen op netto rendement na kosten, met contant, BTC buy-and-hold en een gelijk gewogen mandje (BTC, ETH, SOL, ADA, LINK, DOGE) uit dagkaarsen als ijkpunt. Een 95%-band van het gemiddelde netto per trade boven €0 geldt als bewijs; minder dan 30 trades is te weinig bewijs.
- **Stresstest (`lib/stress-test.js`)**: verlies bij −5% en −10% door de stop, bij 15–60 minuten planneruitval (met en zonder beursstop) en bij een wijde spread.
- **Volatiliteitsrem (`lib/volatility-brake.js`)**: de minuutcontrole bewaart in `ledger.volatilityBrake` 5m-ATR, de verhouding tot de vorige periode en de BTC-beweging. Een sprong pauzeert nieuwe instappen; in de papierproef meet de desk het effect (voorkomen verlies versus gemiste winst). Live blokkeert pas met `LIVE_VOLATILITY_BRAKE=1`; grenzen via `VOLATILITY_ATR_RATIO`, `VOLATILITY_ATR_PCT` en `VOLATILITY_BTC_MOVE_PCT`.
- **Beslisbewijs (`lib/decision-evidence.js`)**: bij elke afgesloten paper- en livetrade legt de cron een compacte momentopname vast in `ledger.decisionEvidence` (maximaal 80), inclusief hoogste en laagste koers en gebruikte niveaus. De desk rekent vaste regelvarianten (stop 0,7%/1,2%, doel 4%/6%) op dezelfde trades opnieuw door met 0,5% retourkosten; een nieuwe regel hoort daarna eerst in een proefportefeuille.
- **Advies aan de eigenaar**: meldingen hebben knoppen Bekeken, Nuttig en Weggeklikt (`notification_feedback`). De kwaliteit staat in `ledger.alertQuality`; vanaf 5 beoordelingen krijgt een soort die ≥70% wordt weggeklikt een lagere prioriteit (nooit prioriteit 1) of wordt automatisch gedempt. Eens per week stelt de cron een weekoverzicht op (`weekly_report`, `ledger.weeklyReportAt`) en toont de desk het volledige leerrapport met resultaat, kosten, gemiste kansen, regelversie en één voorgestelde proef.
- **Eigenaarshandelingen**: `api/mode.js` vraagt een getypte zin voor `emergency_exit` (`NOODUITSTAP`), `recover_order` (`ORDER HERSTELLEN`), `live_start` (`ACTIEF HANDELEN`) en `live_limits` (`GRENZEN WIJZIGEN`). Elke wijziging van modus, nooduitstap, orderherstel en grenzen staat met tijd, resultaat en herkomst in `ledger.ownerActions` (maximaal 100). Live-grenzen zijn begrensd (`lib/owner-actions.js`) en gelden via `liveCaps`. De schermvergrendeling na 15 minuten inactiviteit vraagt het wachtwoord opnieuw via `POST /api/mode` (`unlock`); de browser-login zelf verloopt niet.

## Veiligheid

- Geen enkele bot plaatst een order of wijzigt het papierregister. ORKEST en REGIE zijn alleen-lezen; de paperbot blijft de enige beslisser.
- XRP en ONDO staan niet in de marktstrook en worden niet door SCOUT, RUG of SHILL als kans behandeld.
- Alle getallen zijn observaties op één moment. Een groene boodschap is geen voorspelling en geen garantie.
- De bots zijn deterministisch: dezelfde invoer geeft dezelfde uitkomst. Daardoor zijn ze testbaar en kosten ze geen AI-aanroepen.

## Verbeteringen voor de desk, adviezen en orderbeheer

- **Actiecentrum** bovenaan de AI-desk: prioriteert bestaande signalen (live-stop, herstelpauze, ontbrekende stop, onzekere order, quarantaine, planner, datapoort, papierposities, triggers, verliesbudget en dry-run) en dedupliceert ze. Alleen-lezen, geen order.
- **Orderstate-machine en orderjournaal**: `lib/order-state-machine.js` en `lib/order-journal-runtime.js` leggen vóór elke schrijfactie naar Bitvavo een intentie vast onder bronkey `order-journal`. Een dubbele intentie (`duplicate_order_intent`) of open quarantaine (`order_quarantine_active`) blokkeert de aanvraag vóór verzending. Netwerk- of parsefouten maken de order onzeker en gaan 24 uur in quarantaine; `lib/order-journal-audit.js` reconcileert verouderde intenties alleen-lezen via bestaande order-id's en zet onbevestigde orders in quarantaine. Bij een blokkade stopt de minuutcyclus de livehandel. Een terminale afwijzing, annulering of afloop mag met dezelfde operatorId opnieuw worden geprobeerd; een gevulde order blokkeert een dubbele poging. Het journaal bewaart maximaal 200 orders en toont tijdlijn, latentie, slippage tegen referentie en kosten.
- **Uitvoeringskeuze**: `lib/execution-chooser.js` meet in een vaste paperproef (`executionPolicyTrial`) per koopzone welke uitvoering het beste past: markt, rustende limiet of gesplitste marktorder. Verkopen blijven altijd markt. De proef bewaart maximaal 80 gevallen en wijzigt de paperbotregels niet.
- **Paperfillmodel**: `lib/paper-fill-model.js` simuleert markt- en limietvullingen tegen het zichtbare orderboek, inclusief spread, slippage, deelfills en 0,25% kosten per kant. `paperFillModel` in de desk toont de vergelijking.
- **Portefeuillerisico**: `lib/portfolio-risk.js` combineert papier-, live- en meerpositiesposities, groepeert ze in vaste correlatiegroepen (BTC, ETH, laag 1, DeFi, meme, betalingen, overig), toont verlies bij stops en de dag-, week- en totaalgrenzen. Alleen-lezen.
- **Promotieregel**: `lib/trial-promotion.js` beoordeelt proefportfolio's en experimentele varianten met een vooraf vastgelegde regel (minstens 30 trades, 95%-band, gemiddeld beter dan de paperbot, 0,5%-stresskosten, grootste daling 15%, stop boven 20%). Promotie of degradatie is advies; niets wordt automatisch aangepast.
- **Live-spiegelmodus (dry-run)**: `lib/live-dry-run.js` berekent elke minuut wat de live pijplijn zou doen en controleert precisie, saldo, stop, spread, diepte en kosten. Alleen als credentials aanwezig zijn en er een actieve positie, koopzone of live modus is, wordt de bestaande `livePreflight` read-only gelezen. De dry-run verstuurt nooit een POST- of DELETE-order en bewaart de laatste 20 runs.
- **Tradeplanner**: `lib/trade-planner.js` toont in Handelsadvies per advies een fictief koop- of verkoopplan met 2% risico, orderboekvulling, kosten, stopverlies, doelwinst, break-even en duidelijke controles. Alleen-lezen.
- **Adviespaspoort**: `lib/advice-passport.js` bewaart onder bronkey `advice-passports` een compacte momentopname per advies en voegt alleen een nieuwe versie toe bij een echte wijziging (advies, regime, score, niveaus, datapoort of blokkade). De desk toont actuele paspoorten en "waarom veranderd".
- **Advieskwaliteit per regime**: `lib/advice-regime.js` filtert de bestaande contextmetingen op het huidige marktregime en toont de trefkans met Wilson-95%-band, een waarschuwing bij minder dan 10 gevallen en een waarschuwing als het huidige advies in dit regime gemiddeld negatief netto was.
