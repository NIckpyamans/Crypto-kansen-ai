# Live AI-desk

Het eerste scherm van het dashboard is een live handelsdesk met openbare Bitvavo-data. Tien bots kijken ieder naar hun eigen vraag. Ze gebruiken vaste, deterministische regels op live data. Er is geen betaalde AI-dienst, geen extra API-sleutel en geen taalmodel nodig.

## De tien bots

| Bot | Karakter | Wat de bot onderzoekt |
| --- | --- | --- |
| CHIEF | Kalm en zakelijk | BTC 24 uur, marktbreedte, regime, handelsmodus en minuutplanner. Geeft de richting van de desk. |
| SCOUT | Snel en nieuwsgierig | Toegestane EUR-markten met een stijging van 0,5% tot 8%, minstens €250k volume en spread onder 0,5%. |
| RUG | Argwanend | Spread, volume, 24u-range, verouderde koersen en orderboekdiepte. Waarschuwt voor kwetsbare markten; dit is geen fraudeoordeel. |
| WHALE | Geduldig | Bied- en laatwaarde in de bovenste 25 orderboekniveaus, de grootste ordermuur en de netto stroom van de laatste 30 trades. |
| SNIPER | Precies | 5m/15m/1u/4u/1d-trend, RSI, uitbraak of retest, volume en spread. Wacht op bevestiging en plaatst geen order. |
| RISK | Streng | Dag- en totaalverlies, aantal posities, minuutplanner, papierregister en spread. Kan nieuwe fictieve instappen blokkeren. |
| EXIT | Strikt | Open fictieve positie of koopzone: stop, doel, 72-uurslimiet en resterende geldigheid. |
| SHILL | Luid en sceptisch | Hypefilter: stijgers van 8% of meer, ruime 24u-range en een oververhitte 5m-RSI. Waarschuwt juist om niet te jagen. |
| SIGNAL | Oplettend | Webhookstatus, inbox, laatste signaal en de hash-keten van het signalenlogboek. Actie blijft altijd WATCH of NO_ACTION. |
| JOURNAL | Rustig en precies | Papertrades, resultaat, onderzoeksproeven, strategie-gate, holdout en het journaal zelf. |

## Live gegevens

`GET /api/desk` is alleen voor de eigenaar en is alleen-lezen. De route haalt per oproep openbare Bitvavo-data op: alle EUR-tickers, 5m-kaarsen voor de marktstrook, 15m/1u/4u/1d-kaarsen voor de gekozen markt, het orderboek (25 niveaus) en de laatste 30 trades. De pagina ververst elke 20 seconden zolang het tabblad open is. Een klik op een marktkaart kiest een andere markt.

Het papierregister, de signaleninbox, het botjournaal en de staat van dienst komen uit Redis. De desk leest die vier in één gecombineerde, budgetbewuste bronaanvraag en houdt de uitkomst tien minuten warm. Zonder Redis blijft de marktdata en de botlogica werken; RISK blokkeert dan omdat het papierregister niet leesbaar is.

## Botjournaal

Het journaal (`crypto-kansen-ai:sources:v1:agent-journal`) bewaart maximaal 60 regels. Een regel komt alleen bij een echte beslissing: een nieuwe combinatie van oordeel, status, munt en een reden zonder prijzen. Een nieuwe kop met alleen een nieuwe koers telt niet als beslissing. Bij elke regel bewaart het journaal een korte `evidence`-regel met de belangrijkste cijfers. Keert een bot binnen tien minuten terug naar dezelfde status, dan komt er geen tweede regel. Het log op de desk toont de laatste 40 regels en heeft een filter per bot.

## Gezamenlijk deskadvies

Boven de bots staat één conclusie voor de gekozen markt: `GEBLOKKEERD`, `SETUP BEVESTIGD`, `KANS IN ONDERZOEK`, `LET OP`, `ALARM` of `WACHTEN`. De conclusie noemt de steun, de bezwaren, de wachtende bots, de tegenstellingen en de eerste voorwaarde die moet veranderen. Klik op een botnaam om zijn uitleg te openen. Een bevestigde setup vereist een technische bevestiging van SNIPER, ruimte van RISK en geen bezwaar van RUG of SHILL op de gekozen markt. De conclusie blijft observatie en bevat geen order.

## Staat van dienst

De desk meet de richting van oproepen van vijf bots: SCOUT (kans, koers omhoog), SNIPER (setup klaar, koers omhoog), WHALE (bieddruk omhoog of laatdruk omlaag), SHILL (hype-alarm, koers omlaag) en RUG (let op, koers omlaag). Bij zo'n oproep bewaart de desk een compacte momentopname en meet later de koersbeweging na 1 uur, 4 uur en 24 uur. De uitslag telt bij de eerste deskverversing na de termijn, zonder handelskosten. Een oproep die actief blijft, telt één keer. Dezelfde oproep van dezelfde bot en munt telt binnen vier uur niet opnieuw. Maximaal 48 oproepen staan open; een open oproep zonder verse koers verloopt na 36 uur.

De uitkomst staat in `crypto-kansen-ai:sources:v1:agent-track-record` als kleine tellers per bot, termijn en marktregime van CHIEF (`RISK_ON`, `NEUTRAAL`, `RISK_OFF`). De desk toont per termijn de trefkans, het aantal gevallen en de gemiddelde koersbeweging, per bot en per regime. Bij minder dan vijf gevallen staat het label `klein`. Zonder leesbare blijvende opslag houdt de desk de staat van dienst niet bij. CHIEF, RISK, EXIT, SIGNAL en JOURNAL geven geen richting en tellen niet mee. Een hoge trefkans op weinig gevallen is geen bewijs van voorspelkracht.

## Systeemstatus, RISK en zelftest

De desk toont de leeftijd van de koers, het aantal gelezen kaarsen, de orderboek- en trade-status, of de opslag leesbaar is, het gebruikte bronbudget en wanneer het journaal voor het laatst is opgeslagen. RISK geeft bij een veto concrete stappen: welke opslagvariabelen ontbreken, hoeveel vertrouwde minuutoproepen nog nodig zijn, of welke spread te wijd is. De knop **Zelftest** roept `GET /api/desk?selfcheck=1` aan. Die alleen-voor-de-eigenaar-route test marktdata, opslaglezen, een echte journaalwrite en het opslagbudget. Een zelftest verbruikt een paar opslageenheden en draait alleen op verzoek.

## Veiligheid

- Geen enkele bot plaatst een order of wijzigt het papierregister. De paperbot blijft de enige beslisser.
- XRP en ONDO staan niet in de marktstrook en worden niet door SCOUT, RUG of SHILL als kans behandeld.
- Alle getallen zijn observaties op één moment. Een groene boodschap is geen voorspelling en geen garantie.
- De bots zijn deterministisch: dezelfde invoer geeft dezelfde uitkomst. Daardoor zijn ze testbaar en kosten ze geen AI-aanroepen.
