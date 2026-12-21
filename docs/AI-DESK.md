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

Het papierregister, de signaleninbox en het botjournaal komen uit Redis. De desk leest die drie in één gecombineerde, budgetbewuste bronaanvraag en houdt de uitkomst tien minuten warm. Het journaal (`crypto-kansen-ai:sources:v1:agent-journal`) bewaart maximaal 60 regels en krijgt alleen een regel als de status, het oordeel of de kop van een bot verandert. Zonder Redis blijft de marktdata en de botlogica werken; RISK blokkeert dan omdat het papierregister niet leesbaar is.

## Veiligheid

- Geen enkele bot plaatst een order of wijzigt het papierregister. De paperbot blijft de enige beslisser.
- XRP en ONDO staan niet in de marktstrook en worden niet door SCOUT, RUG of SHILL als kans behandeld.
- Alle getallen zijn observaties op één moment. Een groene boodschap is geen voorspelling en geen garantie.
- De bots zijn deterministisch: dezelfde invoer geeft dezelfde uitkomst. Daardoor zijn ze testbaar en kosten ze geen AI-aanroepen.
