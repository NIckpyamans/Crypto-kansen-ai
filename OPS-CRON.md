# Fictieve minuutcontrole: bedrijf en grenzen

Gecontroleerd op 26 september 2026. Alleen paper trading; deze taak mag nooit een echte beursorder plaatsen.

## Rollen en frequentie

| Onderdeel | Wat het doet | Frequentie / limiet |
| --- | --- | --- |
| cron-job.org job `8489616` | Doet een beveiligde `GET /api/cron` met `Authorization` en `X-Paper-Scheduler: 1` | Elke minuut, maximaal 60 aanroepen per uur (1.440 per dag) |
| Vercel `/api/cron` | Registreert een vertrouwde heartbeat, voert bij behoefte een paper scan uit en bewaart het register | Elke 5 minuten zonder positie; elke minuut met open positie of koopzone |
| CoinGecko, Bitvavo en Kraken | CoinGecko geeft marktcontext; Bitvavo levert EUR-koersen en candles; Kraken is een tweede koerscontrole | Context hoogstens eenmaal per uur via gedeelde claim; koersscan alleen als scan verschuldigd is |
| GitHub Actions paper-bot | Fallback en zichtbare broncontrole; geeft een waarschuwing als data onvolledig zijn | Schema van vijf minuten, maar GitHub garandeert geen nauwkeurige start. Zonder vertrouwde scheduler bouwt dit geen 1-minuut-streak op. |
| GitHub Actions paper-review | Beveiligde alleen-lezen samenvatting van het papieren register | Op verzoek; geen prijs- of handelsaanroep. |

Het gratis cron-job.org-account ondersteunt eenmaal per minuut en toont de laatste 50 uitvoeringen. Response-headers en bodies zijn twee dagen beschikbaar. De dienst wacht ten hoogste 30 seconden op de URL en leest ten hoogste 64 KB output. De server antwoordt daarom voor de vertrouwde scheduler met een compacte JSON in plaats van alle candles. De **100 verzoeken per dag** uit de documentatie betreffen de *beheer-REST-API*, niet de geplande URL-aanroepen: wij gebruiken die beheer-API niet in de handelslus. Er is geen gegarandeerde seconde-nauwkeurigheid. Meer dan 25 opeenvolgende fouten kunnen de taak automatisch uitschakelen.

## Interpretatie en herstel

- `HTTP 200`, `executionOk: true`, `dataHealthy: true`: endpoint en gegevens voor die controle waren in orde. Een `skipped` heartbeat is geen vijfminutenscan.
- `HTTP 200`, `dataHealthy: false`: controle draaide, maar minstens één bewaakte bron of koersreeks was onvolledig. Dit kan ook een niet-geselecteerde munt zijn. Nieuwe instappen vereisen afzonderlijk verse basiscontext (`entryReady: true`) én complete koersreeksen en alle voorwaarden voor de gekozen munt. Bekijk `api/review` voor `health.sources`, `health.frames` en `sourceContext.sourceStatus`.
- `HTTP 200`, `status: busy`: een andere controle heeft de korte register-lock. Eén incident is geen verlies van een trade; langdurige herhaling vergt onderzoek.
- `HTTP 401/403`: inspecteer zonder de waarde te tonen of de Vercel `CRON_SECRET` overeenkomt met cron-job.org `Authorization` en GitHub secret, en of de scheduler-header `1` is. Een wijziging van het secret moet op alle drie plaatsen tegelijk gebeuren.
- `HTTP 503`: echte fout in de handler of persistente opslag. Lees Vercel runtime logs, herhaal niet blind en controleer Redis en timeout. Als dit meer dan 25 keer achter elkaar gebeurt, schakelt cron-job.org mogelijk automatisch uit.
- `cadence.ready: false` of een oude `cadence.lastAt`: geen zes recente vertrouwde minuutaanroepen; fictieve instappen blijven geblokkeerd. Een groene GitHub check alleen bewijst de minuutplanning niet.

Gebruik cron-job.org geschiedenis voor een korte diagnose (status, geplande en werkelijke tijd, vertraging), niet als permanent register: maximaal de laatste 50. Haal die geschiedenis niet elke minuut op. Het duurzame handelsregister staat in Redis; lees de beveiligde paper-review alleen op aanvraag of eenmaal daags. Na een herstart verifieer zes opeenvolgende minuutaanroepen, verse context en minstens één daadwerkelijke vijfminutenscan voordat de proef als operationeel wordt aangeduid. Geen fictieve trade wordt achteraf toegevoegd.

## Vastgestelde storing en herstel op 26 september 2026

- De minuutjob was door cron-job.org uitgeschakeld na een eerdere reeks van 27 HTTP 503-antwoorden op 23 september. De oude Vercel-runtime registreerde ook lock-release-fouten; de bewaarde logs bewijzen niet dat dit iedere afzonderlijke 503 veroorzaakte.
- GitHub Actions gaf op 26 september bij HTTP 200 toch een fout: het script stelde volledige datagezondheid verplicht, terwijl de cache oud was en de app een onvolledige scan registreerde. De workflow onderscheidt nu endpointuitvoering van een waarschuwing over datakwaliteit.
- De opnieuw ingeschakelde taak leverde van 17:04 t/m 17:10 Europe/Amsterdam zeven opeenvolgende HTTP 200-resultaten. De gemeten vertraging lag tussen circa 6 en 18 seconden; de uitvoeringsduur tussen circa 2 en 4 seconden.
- De beveiligde paper-review om 17:09:35 liet `cadence.ready: true`, verse basismarktcontext en `entryReady: true` zien. Van 427 EUR-markten voldeden 39 aan de eerste filters. De algemene datastatus bleef onvolledig door een oude 5m-candle van POL, een andere gevolgde munt; de drie getoonde kandidaten werden afgewezen op trend-/uitbraakvoorwaarden. Er was toen geen open positie en geen nieuwe transactie.
- Het register van deze €5-proef had nog acht koop- en acht verkoopboekingen, nul winsten, acht verliezen, €4,494385787059093 cash en €−0,5056142129409071 gerealiseerd resultaat. Het apart bewaarde vorige proefregister wordt niet hiermee vermengd.

Bronnen: [cron-job.org FAQ](https://cron-job.org/en/faq/), [REST API-limieten](https://docs.cron-job.org/rest-api.html), [uitvoeringsgeschiedenis van taak 8489616](https://console.cron-job.org/jobs/8489616/history).

## Herstelvalidatie voor de fictieve bot

- Vertrouwde minuutantwoorden wachten niet meer op trage publieke nieuws- of contextverzoeken in Vercel. `contextRefresh: queued` betekent alleen dat het cachewerk is ingepland. Controleer het resultaat via de beveiligde paper-review of de logregel `paper_context_refresh`.
- Controleer na herstel `cadence.ready: true`, `health.entryReady: true` en een verse EUR-catalogus met actieve markten. `health.entryBlockers` noemt ontbrekende invoer; nul geselecteerde kansen bij gezonde data is geen storing. Laat de harde stop en de zes-minutenbeveiliging intact.
- Proefacceptatie: minstens zes opeenvolgende vertrouwde oproepen en een volgende gezonde scan, daarna 24 uur zonder terugkerende uitval. Rapporteer pas daarna de nettoverschillen van de parallelle uitstapvarianten bij dezelfde fictieve instappen. Het bestaande saldo, de historie en de echte handel wijzigen hier niet door.
