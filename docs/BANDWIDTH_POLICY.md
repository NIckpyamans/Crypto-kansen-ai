# Dataverkeer en gegevensbeleid (fictieve €50-proef)

De bestaande Upstash Free-database heeft volgens [Upstash Redis Pricing](https://upstash.com/pricing/redis) **10 GB bandbreedte per maand**, naast 500.000 commando's per maand en maximaal 256 MB opgeslagen data. Dit is geen levenslang totaal en ook geen 10 GB opslag. Controleer de daadwerkelijke teller en resetdatum in **Upstash Console → bestaande database → Usage**. De app kan die teller niet uit zijn Redis-URL afleiden. Een reeds wegens de limiet geblokkeerde database wordt niet door een codewijziging of nieuwe API-sleutel vrijgegeven.

## Wat de app ophaalt

| Gegevens | Ritme | Bestemming | Toegestaan in Upstash |
| --- | --- | --- | --- |
| Actieve papierkern: saldo, posities, publicaties, recente gebeurtenissen en controles | Op elke vertrouwde minuutoproep alleen de compacte hartslag; marktcontrole en actieve kern elke vijf minuten | Bestaande Redis-sleutel `crypto-kansen-ai:paper-state:v2` | Ja, verliesloos gecomprimeerd. Geen reset of nieuwe financiële waarheid |
| Koude historie en optionele analyses: oude gebeurtenissen, vorige proeven, research, dossiers, validatie en proefvarianten | Iedere vijftien minuten bij een scan, alleen binnen het analyseplafond | `crypto-kansen-ai:paper-state:v2:cold` | Ja, verliesloos gecomprimeerd en begrensd qua bewaartermijn |
| Compacte prijscontext voor scans | Bij iedere scan via één MGET, maximaal ongeveer 25 kB | `crypto-kansen-ai:sources:v1:context-compact` | Alleen gevalideerde marktvelden en frisheid; geen nieuws, URL's of ruwe candles |
| Volledige broncontext en nieuws | Alleen bij uurverversing, review en desk | `crypto-kansen-ai:sources:v1:context` en `...:news` | Ja, begrensde geparste items; nieuws is nooit handelsinput |
| Bitvavo EUR bied/laat en 24-uurskoersen | Per echte marktcontrole | Tijdelijke verwerking in de functie | Alleen samengevatte controle-uitkomsten in het register; geen ruwe koersenlijst of candlehistorie opslaan |
| Bitvavo 5m, 15m, 1u, 4u en 1d candles | Maximaal 100 per reeks voor maximaal 12 kandidaten plus BTC en gevolgde symbolen, alleen bij een marktcontrole | Tijdelijke technische analyse | Alleen uitkomsten, aantallen, versheid en redenen; geen ruwe candles opslaan |
| Bitvavo markten en assets; Kraken AssetPairs | Hoogstens eenmaal per uur via gedeelde refresh | Broncache | Alleen de beperkte velden die selectie of identiteit nodig heeft |
| Kraken actuele tickers | Per marktcontrole | Tijdelijke vergelijking | Niet in Upstash opslaan |
| CoinPaprika global/tickers | Hoogstens eenmaal per uur als geverifieerde bron of fallback | Broncache | Alleen gevalideerde globale velden en de beperkte, bij Bitvavo geverifieerde muntlijst |
| CoinGecko top 250, global, trending, sectoren en maximaal vier metadata-aanvragen | Alleen als een demo-API-sleutel is geconfigureerd, via gedeelde refresh hoogstens eenmaal per uur | Broncache | Alleen velden die selectie of identiteit nodig heeft; geen volledige providerrespons |
| Openbare projectnieuwsfeeds | Hoogstens eenmaal per uur; aparte herpoging bij fout | Contextcache | Alleen geparste, beperkte items; nooit handelsinput |
| Externe planner, uurlijkse GitHub-fallback of read-only review | Minuutoproepen respectievelijk uurlijkse controle en op aanvraag | Cronresultaat of beveiligde beoordeling | Geen nieuwe koersreeksen of tweede register |

De opslaglaag comprimeert grotere JSON-waarden met gzip-niveau 9 en leest oude ongecomprimeerde waarden nog steeds. Kleine waarden onder 256 bytes blijven ongecomprimeerd. De actieve kern en de koude laag gebruiken samen dezelfde logische JSON-inhoud als vroeger; alleen de opslag is gesplitst. Het actieve deel houdt de laatste 120 gebeurtenissen, de koude laag bewaart maximaal 2.000 oudere gebeurtenissen, 10 eerdere proeven (maximaal 500 gebeurtenissen per proef) en 1.000 timingmonsters. Oudere analysevelden worden binnen hun eigen bestaande grenzen gehouden. Ongeldige of onleesbare registerdata leiden tot een fout; de app maakt dan geen nieuwe €50-balans aan.

## Bandbreedte bewaken

Zonder compacte hartslag zou een volledige registerwaarde bij iedere minuutoproep ten minste één keer heen en één keer terug gaan. Bij 1.440 oproepen per dag en 30 dagen is dat ruwweg `86.400 × registergrootte`, exclusief HTTP/Redis-overhead, locks, cacheverkeer en review. De logregel `paper_check.ledgerWireBytes` toont de gecodeerde actieve kern bij echte scans; dit is een schatting, **geen Upstash-factuurteller**. Gebruik Upstash Usage om werkelijk maandverbruik en de resetdatum te controleren.

## Dagbudget, rollend 31-dagenbudget en onderdelen

De bestaande database wordt opnieuw gebruikt. Per UTC-dag zijn er drie gedeelde, atomair gecontroleerde budgetten, over alle serverless instanties heen:

| Doel | Maximum bytes/dag (decimaal) | Gereserveerde Redis-commando's/dag |
| --- | ---: | ---: |
| Actieve papierkern, minuut-hartslag, analyses en back-up | 220.000.000 | 13.500 |
| Benodigde broncontext en uurverversing | 40.000.000 | 2.000 |
| Alleen-lezen dashboard, exports en review | 10.000.000 | 500 |
| Totaal | 270.000.000 (270 MB) | 16.000 |

Iedere aanvraag telt ook mee in een rollend venster van 31 dagen met een hard plafond van **8,37 GB** (31 × 270 MB). Daarnaast houdt de meter per dag en per onderdeel kosten bij: papier `heartbeat`, `scan`, `analysis`, `backup` en `other`; bronnen `context`, `desk`, `scan`, `backup` en `other`; dashboard `review`. De onderdelengrenzen binnen de papierlaag zijn 40 MB hartslag, 135 MB scan, 30 MB analyses, 10 MB back-up en 5 MB overig. De gemeten compacte hartslag met de vooraf-reservering en marge is ongeveer 22,5 kB per minuut; 40 MB geeft ruimte voor een volle dag van 1.440 oproepen. Optionele analyses hebben daarmee een eigen plafond: bij een weigering gaan de officiële papierkern en positiebewaking gewoon door en probeert de volgende analyseronde het opnieuw. De daglimiet van iedere laag en het rollende plafond blijven altijd gelden.

De meter staat als kleine operationele waarde onder `crypto-kansen-ai:traffic:v1:YYYY-MM-DD` en `crypto-kansen-ai:traffic:v1:rolling` (90 dagen TTL), strikt buiten het oorspronkelijke financiële register. Alleen gebruik en kosten per onderdeel worden daar bijgehouden; saldo, posities en historie blijven in de registerlaag. Er worden geen financiële bijdragen geboekt. De dagruimte komt geleidelijk vrij, met één uur speelruimte voor korte pieken. Ongebruikte dagen worden niet opgeteld. Zelfs 31 volle dagbudgetten zijn maximaal 8,37 GB, met 1,63 GB reserve onder 10 GB. De commandobegroting is maximaal 496.000 per 31 dagen. Dit zijn conservatieve app-reserveringen op gemeten aanvraag- en responsbytes, geen exacte Upstash Usage-teller. Verkeer vóór deze uitrol, consolegebruik, andere clients, geweigerde kleine aanvragen, foutafhandeling en providerboekhouding vallen buiten deze telling. Controleer daarom werkelijk maandverbruik en de exacte resetdatum in Upstash Usage.

Een cronaankomst reserveert het lezen én de daaropvolgende normale opslag atomair vóór de actieve kern wordt teruggestuurd. De scan leest de actieve kern, de compacte context en de budgetmeter in één MGET; volledige context en nieuws worden niet op iedere scan opgehaald. Iedere aanvraag meet de werkelijke geserialiseerde aanvraaglengte plus een kleine marge voor headers en controles. De grote Lua-opslagschriften worden eenmaal per serverinstantie geladen en daarna met hun SHA aangeroepen; lukt dat niet, dan valt de code terug op de gewone scriptaanroep. Grote cachewrites krijgen eerst een kleine budgetcontrole; de groei van kern of snapshot wordt vooraf apart gereserveerd. Dashboardlezingen kunnen het papierbudget niet opmaken. Een werkelijke scan probeert alleen een uurverversing als de context minstens een uur oud is of ontbreekt. Daarvoor is het afzonderlijke bronbudget beschikbaar. Binnen dat bronbudget houden gewone bronverzoeken 64 commando's vrij zolang er geen actieve verversingsclaim is; een lopende claim betaalt 16 commando's vooraf en geeft de rest weer vrij. De daglimiet van 2.000 broncommando's blijft ongewijzigd.

## Compacte minuutheartbeat en lichte fallback

Een minuutoproep die geen scan hoeft te doen, leest en schrijft niet langer het volledige paperregister. De vertrouwde cadans, `awaitingScheduler`, `lastCheckAt`, `lastCheckOk`, de actieve positievlag en de compacte watch staan in `crypto-kansen-ai:paper-state:v2:scheduler`. Als geen positie, koopzone of REGIE-watch actief is en geen scan nodig is, werken lezen, cadans bijwerken en wegschrijven in één gecombineerde Lua-aanroep. Zodra een grens of scan aan de beurt is, gebruikt de code de bestaande korte lock en dezelfde prijscontrole als voorheen. Alleen een scan (elke vijf minuten) leest en schrijft de actieve kern en werkt daarna de compacte sleutel bij. Dashboard, review en watchdog lezen de compacte cadans mee via de bestaande MGET. Een scan kost vijftien gereserveerde commando's (zeven minuutstap plus acht cyclus); de compacte hartslag gebruikt zeven. Met 1.440 minuutoproepen, 288 vijfminutenscans en 24 uurback-ups komt dat op 12.576 commando's per dag, onder 13.500.

De uurlijkse GitHub-fallback is alleen een volledige scan als de vertrouwde minuutplanner langer dan vijftien minuten ontbreekt. Zolang de vertrouwde planner recent draait, leest die fallback alleen de compacte schedulerstatus en schrijft hij niets. Daardoor vervallen 24 extra volledige lees/schrijfcycli per dag zonder de reservefunctie voor een uitgevallen planner te verliezen.

Optionele analyses (research, focusresearch, muntdossiers, papervalidatie, proefportefeuilles, uitvoeringsproef, dry-run en evidence) draaien en worden maximaal iedere vijftien minuten opgeslagen. De officiële papierkern, positiecontrole en live-afwikkeling blijven iedere scan lopen. Een budgetweigering voor de analyse- of koude laag blokkeert de papierkern nooit.

Het geopende dashboard voert geen extra cronrondes meer uit en leest zijn status automatisch elke vijftien minuten; de getoonde controletijden blijven zichtbaar. De GitHub-back-up loopt eenmaal per uur, zonder vertrouwde schedulerheader. De externe vertrouwde minuutplanner blijft elke minuut de hartslag leveren; de volledige botscan loopt elke vijf minuten, ook bij een open positie. Zolang de primaire planner niet terug is, zijn GitHub-back-upscans onvoldoende voor het vrijgeven van instappen.

Bij een budgetweigering wordt geen succesvol uitgevoerde controle geclaimd: de fout is `persistent_store_daily_budget_exhausted`, met de betreffende categorie en onderdeel in het foutobject. Nieuwe instappen vereisen nog steeds verse data en zes vertrouwde heartbeats. Is het bronbudget uitgeput, dan zijn broncontext/instappen mogelijk onvolledig; Bitvavo-prijsbewaking voor een bestaande positie blijft in de gewone vijfminutenscan beschikbaar. Is het paperbudget zelf uitgeput, dan kan ook fictieve positiebewaking niet worden gegarandeerd en is actie nodig; er worden geen hartslagen of trades verzonnen. Echte handel blijft uit en risicolimieten veranderen niet.

De beveiligde `/api/review` en de dagelijkse read-only workflow tonen `storageBudget`, inclusief daggebruik per categorie, rollend 31-dagengebruik, plafonds, onderdelenkosten en de waarschuwing dat Upstash Usage gezaghebbend blijft. De workflow toont ook de afzonderlijke prospectieve SOL/SUI-meting.
