# Dataverkeer en gegevensbeleid (fictieve €50-proef)

De bestaande Upstash Free-database heeft volgens [Upstash Redis Pricing](https://upstash.com/pricing/redis) **10 GB bandbreedte per maand**, naast 500.000 commando's per maand en maximaal 256 MB opgeslagen data. Dit is geen levenslang totaal en ook geen 10 GB opslag. Controleer de daadwerkelijke teller en resetdatum in **Upstash Console → bestaande database → Usage**. De app kan die teller niet uit zijn Redis-URL afleiden. Een reeds wegens de limiet geblokkeerde database wordt niet door een codewijziging of nieuwe API-sleutel vrijgegeven.

## Wat de app ophaalt

| Gegevens | Ritme | Bestemming | Toegestaan in Upstash |
| --- | --- | --- | --- |
| Bestaand paperregister, saldo, publicaties, positie, controles en geaggregeerde diagnostiek | Op elke vertrouwde minuutoproep alleen de compacte hartslag; marktcontrole en volledig register elke vijf minuten, ook bij een open positie of koopzone | Oorspronkelijke Redis-sleutel `crypto-kansen-ai:paper-state:v2` | Ja, volledig maar verliesloos gecomprimeerd. Geen reset, nieuwe sleutel of achteraf ingevulde trades |
| Bitvavo EUR bied/laat en 24-uurskoersen | Per echte marktcontrole | Tijdelijke verwerking in de functie | Alleen samengevatte controle-uitkomsten in het register; geen ruwe koersenlijst of candlehistorie opslaan |
| Bitvavo 5m, 15m, 1u, 4u en 1d candles | Maximaal 100 per reeks voor maximaal 12 kandidaten plus BTC en gevolgde symbolen, alleen bij een marktcontrole | Tijdelijke technische analyse | Alleen uitkomsten, aantallen, versheid en redenen; geen ruwe candles opslaan |
| Bitvavo markten | Hoogstens eenmaal per uur via gedeelde refresh | Broncache | Alleen EUR-markten en velden `market`, `base`, `quote`, `status` |
| Bitvavo assets | Hoogstens eenmaal per uur | Broncache | Alleen symbool en naam voor identiteitscontrole |
| Kraken AssetPairs | Hoogstens eenmaal per uur | Broncache | Alleen EUR-paren en velden `wsname`, `status`, `altname` |
| Kraken actuele tickers | Per marktcontrole | Tijdelijke vergelijking | Niet in Upstash opslaan |
| CoinPaprika global/tickers | Hoogstens eenmaal per uur als geverifieerde bron of fallback | Broncache | Alleen gevalideerde globale velden en de beperkte, bij Bitvavo geverifieerde muntlijst |
| CoinGecko top 250, global, trending, sectoren en maximaal vier metadata-aanvragen | Alleen als een demo-API-sleutel is geconfigureerd, via gedeelde refresh hoogstens eenmaal per uur | Broncache | Alleen velden die selectie of identiteit nodig heeft; geen volledige providerrespons |
| Openbare projectnieuwsfeeds | Hoogstens eenmaal per uur; aparte herpoging bij fout | Contextcache | Alleen geparste, beperkte items; nooit handelsinput |
| Externe planner of read-only review | Minuutoproepen respectievelijk op aanvraag | Cronresultaat of beveiligde beoordeling | Geen nieuwe koersreeksen of tweede register |

De opslaglaag comprimeert grotere JSON-waarden voor het bestaande register en de broncache met gzip en leest oude ongecomprimeerde waarden nog steeds. Na een geslaagde uurverversing vraagt een tussenliggende minuutcontrole hoogstens eenmaal per uur de grote broncache voor een eventuele nieuwsherpoging op; verdere minuten doen alleen kleine gedeelde claims. Een echte marktcontrole leest nog steeds de benodigde context. De huidige Redis-sleutels en de logische JSON-inhoud blijven gelijk. Kleine waarden blijven ongecomprimeerd. Ongeldige of onleesbare registerdata leiden tot een fout; de app maakt dan geen nieuwe €50-balans aan.

## Bandbreedte bewaken

Zonder compacte hartslag zou een volledige registerwaarde bij iedere minuutoproep ten minste één keer heen en één keer terug gaan. Bij 1.440 oproepen per dag en 30 dagen is dat ruwweg `86.400 × registergrootte`, exclusief HTTP/Redis-overhead, locks, cacheverkeer en review. Een gemiddelde van 100 kB per overdracht zou dus al circa 8,6 GB per maand voor alleen het register zijn. De logregel `paper_check.ledgerWireBytes` toont de *gecodeerde registerwaarde* bij echte scans; dit is een schatting, **geen Upstash-factuurteller**. Gebruik Upstash Usage om werkelijk maandverbruik en de resetdatum te controleren.

## Dagbudget vanaf november 2026

De bestaande database wordt opnieuw gebruikt. Per UTC-dag zijn er drie gedeelde, atomair gecontroleerde budgetten, over alle serverless instanties heen:

| Doel | Maximum bytes/dag (decimaal) | Gereserveerde Redis-commando's/dag |
| --- | ---: | ---: |
| Oorspronkelijk paperregister, uitvoering en hartslag | 220.000.000 | 13.500 |
| Benodigde broncontext en uurverversing | 40.000.000 | 2.000 |
| Alleen-lezen dashboard, exports en review | 10.000.000 | 500 |
| Totaal | 270.000.000 (270 MB) | 16.000 |

De dagruimte komt geleidelijk vrij, met één uur speelruimte voor korte pieken. Ongebruikte dagen worden niet opgeteld. Zelfs 31 volle dagbudgetten zijn maximaal **8,37 GB**, met **1,63 GB reserve** onder 10 GB. De commandobegroting is maximaal 496.000 per 31 dagen, inclusief Lua-interne operaties en vooraf gereserveerde commits. Dit zijn conservatieve app-reserveringen: geen exacte Upstash Usage-teller. Verkeer vóór deze uitrol, consolegebruik, andere clients, geweigerde kleine aanvragen, foutafhandeling en providerboekhouding vallen buiten deze telling. Controleer daarom werkelijk maandverbruik en de exacte resetdatum in Upstash Usage; de app claimt geen garantie over onbekend extern verkeer.

De meter staat als kleine operationele waarde onder `crypto-kansen-ai:traffic:v1:YYYY-MM-DD` (90 dagen TTL), strikt buiten het oorspronkelijke financiële register. Alleen daggebruik wordt daar bijgehouden; saldo, posities en historie blijven in dezelfde oorspronkelijke registersleutel. Het register en de cache blijven verliesloos gecomprimeerd. Oude gewone JSON blijft leesbaar. Er worden geen financiële bijdragen geboekt.

Een cronaankomst reserveert het lezen én de daaropvolgende normale opslag atomair vóór het register wordt teruggestuurd. Eén MGET leest register, gecomprimeerde context, nieuws en budget samen; de compacte context wordt zonder extra Redis-aanvraag gebruikt voor zowel vijfminuten- als minuutscans. Alle bytes daarvan vallen onder het paperbudget. Opslaan en het vrijgeven van het bestaande lock worden gecombineerd. Zo kost één normale volledige cyclus acht commando's inclusief interne Lua-aanroepen; 1.440 minuutoproepen plus 24 uurback-ups kosten samen 11.712, onder 13.500. Groeit de opgeslagen waarde sterk, dan wordt extra ruimte met een kleine aanvraag gereserveerd vóór de grotere upload. Grote cachewrites krijgen eveneens eerst een kleine budgetcontrole. Dashboardlezingen kunnen het paperbudget niet opmaken. Een werkelijke scan probeert alleen een uurverversing als de context minstens een uur oud is of ontbreekt. Daarvoor is het afzonderlijke bronbudget beschikbaar. Binnen dat bronbudget houden gewone bronverzoeken 64 commando's vrij zolang er geen actieve verversingsclaim is. Zodra de uurverversing claimt en de 16 commando's vooraf betaalt, gaat de rest van die reserve weer open voor gewone lezingen; alleen de 16 commando's voor de volgende claim blijven vrij. Als de claim na een uur afloopt, sluit de reserve weer tot de volgende verversing. Zo houdt de verversing ruimte zonder scans en REGIE na elke verversing lang te blokkeren. De daglimiet van 2.000 broncommando's blijft ongewijzigd.

## Compacte minuutheartbeat

Een minuutoproep die geen scan hoeft te doen, leest en schrijft niet langer het volledige paperregister. De vertrouwde cadans, `awaitingScheduler`, `lastCheckAt`, `lastCheckOk` en de actieve positievlag staan in de kleine sleutel `crypto-kansen-ai:paper-state:v2:scheduler`. Alleen een scan (elke vijf minuten, ook bij een open positie of wachtend signaal) leest en schrijft het volledige register en werkt daarna de compacte sleutel bij. Dashboard, review en watchdog lezen de compacte cadans mee via de bestaande MGET. Zo blijft de minuteheartbeat binnen het paperbudget nu het register door de nieuwe analyses groter is geworden. Een scan kost vijftien gereserveerde commando's (zeven scheduler-tick plus acht cyclus); de compacte heartbeat gebruikt zeven. Met 1.440 minuutoproepen, 288 vijfminutenscans en 24 uurback-ups komt dat op 12.576 commando's per dag, onder 13.500. Door de vijfminutenscan ook bij een open positie te gebruiken blijft ook het bytebudget binnen 220 MB per dag. Per minuutoproep en scan wordt een kleine vaste commitmarge van 4 kB gereserveerd; grotere groei van register of snapshot wordt vooraf apart geboekt.

Het geopende dashboard voert geen extra cronrondes meer uit en leest zijn status automatisch elke vijftien minuten; de getoonde controletijden blijven zichtbaar. De GitHub-back-up loopt eenmaal per uur, zonder vertrouwde schedulerheader. De externe vertrouwde minuutplanner blijft elke minuut de hartslag leveren; de volledige botscan loopt elke vijf minuten, ook bij een open positie. Zolang de primaire planner niet terug is, zijn GitHub-back-upscans onvoldoende voor het vrijgeven van instappen.

Bij een budgetweigering wordt geen succesvol uitgevoerde controle geclaimd: de fout is `persistent_store_daily_budget_exhausted`, met de betreffende categorie. Nieuwe instappen vereisen nog steeds verse data en zes vertrouwde heartbeats. Is het bronbudget uitgeput, dan zijn broncontext/instappen mogelijk onvolledig; Bitvavo-prijsbewaking voor een bestaande positie blijft in de gewone vijfminutenscan beschikbaar. Is het paperbudget zelf uitgeput, dan kan ook fictieve positiebewaking niet worden gegarandeerd en is actie nodig; er worden geen hartslagen of trades verzonnen. Echte handel blijft uit en risicolimieten veranderen niet.

De beveiligde `/api/review` en de dagelijkse read-only workflow tonen `storageBudget`, inclusief daggebruik per categorie, plafonds en de waarschuwing dat Upstash Usage gezaghebbend blijft. De workflow toont ook de afzonderlijke prospectieve SOL/SUI-meting.


