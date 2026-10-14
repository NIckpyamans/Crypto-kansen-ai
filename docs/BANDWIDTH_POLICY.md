# Dataverkeer en gegevensbeleid (fictieve €5-proef)

De bestaande Upstash Free-database heeft volgens [Upstash Redis Pricing](https://upstash.com/pricing/redis) **10 GB bandbreedte per maand**, naast 500.000 commando's per maand en maximaal 256 MB opgeslagen data. Dit is geen levenslang totaal en ook geen 10 GB opslag. Controleer de daadwerkelijke teller en resetdatum in **Upstash Console → bestaande database → Usage**. De app kan die teller niet uit zijn Redis-URL afleiden. Een reeds wegens de limiet geblokkeerde database wordt niet door een codewijziging of nieuwe API-sleutel vrijgegeven.

## Wat de app ophaalt

| Gegevens | Ritme | Bestemming | Toegestaan in Upstash |
| --- | --- | --- | --- |
| Bestaand paperregister, saldo, publicaties, positie, controles en geaggregeerde diagnostiek | Lezen en schrijven per vertrouwde minuutoproep; zonder positie alleen marktdata per vijf minuten, met positie per minuut | Oorspronkelijke Redis-sleutel `crypto-kansen-ai:paper-state:v2` | Ja, volledig maar verliesloos gecomprimeerd. Geen reset, nieuwe sleutel of achteraf ingevulde trades |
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

De opslaglaag comprimeert grotere JSON-waarden voor het bestaande register en de broncache met gzip en leest oude ongecomprimeerde waarden nog steeds. Na een geslaagde uurverversing vraagt een tussenliggende minuutcontrole hoogstens eenmaal per uur de grote broncache voor een eventuele nieuwsherpoging op; verdere minuten doen alleen kleine gedeelde claims. Een echte marktcontrole leest nog steeds de benodigde context. De huidige Redis-sleutels en de logische JSON-inhoud blijven gelijk. Kleine waarden blijven ongecomprimeerd. Ongeldige of onleesbare registerdata leiden tot een fout; de app maakt dan geen nieuwe €5-balans aan.

## Bandbreedte bewaken

Een volledige registerwaarde gaat bij iedere minuutoproep ten minste één keer heen en één keer terug. Bij 1.440 oproepen per dag en 30 dagen is dat ruwweg `86.400 × registergrootte`, exclusief HTTP/Redis-overhead, locks, cacheverkeer en review. Een gemiddelde van 100 kB per overdracht zou dus al circa 8,6 GB per maand voor alleen het register zijn. De logregel `paper_check.ledgerWireBytes` toont de *gecodeerde registerwaarde* bij echte scans; dit is een schatting, **geen Upstash-factuurteller**. Gebruik Upstash Usage om werkelijk maandverbruik en de resetdatum te controleren.

De app haalt niet vaker marktdata op om een opslagblokkade te compenseren, laat positiebewaking of registerupdates niet vallen om bandbreedte te sparen, en schakelt bij opslagfouten veilig uit. Een verlopen/suspended maandquotum vereist herstel van **dezelfde** database via Upstash; maak geen tweede database om de proef door te laten lopen. Echt handelen blijft uit.

