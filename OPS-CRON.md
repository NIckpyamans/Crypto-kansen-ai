# Fictieve minuutcontrole: bedrijf en grenzen

Gecontroleerd op 26 september 2026. Alleen paper trading; deze taak mag nooit een echte beursorder plaatsen.

## Rollen en frequentie

| Onderdeel | Wat het doet | Frequentie / limiet |
| --- | --- | --- |
| cron-job.org job `8489616` | Doet een beveiligde `GET /api/cron` met `Authorization` en `X-Paper-Scheduler: 1` | Elke minuut, maximaal 60 aanroepen per uur (1.440 per dag) |
| Cloudflare Worker cron (`scheduler/cloudflare-worker`) | Alternatief: dezelfde beveiligde oproep via een 1-minuut Cron Trigger | Elke minuut; gebruik er één tegelijk, zie `scheduler/cloudflare-worker/README.md` |
| Vercel `/api/cron` | Registreert elke minuut een vertrouwde heartbeat, voert bij behoefte een paper scan uit en bewaart het register | Hartslag elke minuut; marktcontrole en volledig register elke 5 minuten, ook bij een open positie of koopzone |
| CoinGecko, Bitvavo en Kraken | CoinGecko geeft marktcontext; Bitvavo levert EUR-koersen en candles; Kraken is een tweede koerscontrole | Context hoogstens eenmaal per uur via gedeelde claim; koersscan alleen als scan verschuldigd is |
| GitHub Actions paper-bot | Fallback en zichtbare broncontrole; geeft een waarschuwing als data onvolledig zijn | Schema van vijf minuten, maar GitHub garandeert geen nauwkeurige start. Zonder vertrouwde scheduler bouwt dit geen 1-minuut-streak op. |
| GitHub Actions paper-review | Beveiligde alleen-lezen samenvatting van het papieren register | Op verzoek; geen prijs- of handelsaanroep. |

Het gratis cron-job.org-account ondersteunt eenmaal per minuut en toont de laatste 50 uitvoeringen. Response-headers en bodies zijn twee dagen beschikbaar. De dienst wacht ten hoogste 30 seconden op de URL en leest ten hoogste 64 KB output. De server antwoordt daarom voor de vertrouwde scheduler met een compacte JSON in plaats van alle candles. De **100 verzoeken per dag** uit de documentatie betreffen de *beheer-REST-API*, niet de geplande URL-aanroepen: wij gebruiken die beheer-API niet in de handelslus. Er is geen gegarandeerde seconde-nauwkeurigheid. Meer dan 25 opeenvolgende fouten kunnen de taak automatisch uitschakelen.

## Interpretatie en herstel

- `HTTP 200`, `executionOk: true`, `dataHealthy: true`: endpoint en gegevens voor die controle waren in orde. Een `skipped` heartbeat is geen vijfminutenscan.
- `HTTP 200`, `dataHealthy: false`: controle draaide, maar minstens één bewaakte bron of koersreeks was onvolledig. Dit kan ook een niet-geselecteerde munt zijn. Nieuwe instappen vereisen afzonderlijk verse basiscontext (`entryReady: true`) én complete koersreeksen en alle voorwaarden voor de gekozen munt. Bekijk `api/review` voor `health.sources`, `health.frames` en `sourceContext.sourceStatus`.
- `HTTP 200`, `status: busy`: een andere controle heeft de korte register-lock. Eén incident is geen verlies van een trade; langdurige herhaling vergt onderzoek.
- `HTTP 200`, `status: scheduler_conflict`: een andere minuutplanner dan de ingestelde bron (`PAPER_SCHEDULER_ID`, standaard `cloudflare-worker`) probeerde de cron aan te sturen. Er is geen hartslag geschreven. Schakel de tweede planner uit of wissel volgens `scheduler/cloudflare-worker/README.md`.
- `tradingMode: "live"` met `liveStatus: "ok"`: de paperbeslissing is naar Bitvavo gespiegeld. `liveStatus: "skipped"` slaat alleen de spiegel over (planner of data niet gereed); `"aborted"` betekent dat de live-modus zichzelf heeft uitgeschakeld en opnieuw door de eigenaar moet worden aangezet. Zie `docs/LIVE-TRADING.md`.
- `trusted: false` terwijl de scheduler-header `1` is: de oproep kwam binnen, maar het `CRON_SECRET` klopt niet (verouderd of geroteerd). Het antwoord is HTTP 200 en ziet gezond uit, maar er wordt géén vertrouwde minuutheartbeat geregistreerd en de planner blijft staan. Vergelijk het secret in cron-job.org, Vercel en de GitHub-secret, werk alle drie bij en herstart de taak. De server logt dan `paper_scheduler_untrusted`.
- `HTTP 401`: de oproep is geweigerd. Inspecteer zonder de waarde te tonen of de Vercel `CRON_SECRET` overeenkomt met de scheduler en het GitHub secret, en of de scheduler-header `1` is. Een wijziging van het secret moet overal tegelijk gebeuren.
- `HTTP 200` met `executionOk: false` en `status: "error"` of `"unconfigured"`: de oproep is aangekomen, maar de controle kon niet worden uitgevoerd (opslag, dagbudget of handlerfout). Dit is bewust géén 5xx: cron-job.org schakelt een taak na 25 opeenvolgende foutresponsen automatisch uit en dan stopt de minuutplanner stil. Lees `message` en de Vercel runtime logs, `retryAfterSeconds` is 60. De GitHub-controle faalt op `executionOk` en het dashboard toont de planner als niet op schema.
- `cadence.ready: false` of een oude `cadence.lastAt`: geen zes recente vertrouwde minuutaanroepen; fictieve instappen blijven geblokkeerd. Een groene GitHub check alleen bewijst de minuutplanning niet.

## Plannergetallen

`cadence.daily[datum]` bevat per dag `calls` (werkelijk verwerkte vertrouwde minuutoproepen), `expected` (verwachte oproepen sinds de eerste oproep van die dag), `missed` (`expected - calls`, nooit negatief), `coveragePercent`, `longestGapMs`, `delayed` en `dataFailures`. De telling gebruikt de hele dag in plaats van elk tusseninterval: een late levering van 76 seconden en de volgende vroege van 44 seconden horen bij dezelfde minuut en tellen zo niet meer als gemiste minuut. Alleen ontbrekende oproepen blijven over. Dezelfde getallen staan in het dashboard bij **Minuutplanner** en in de beveiligde paper-review.

Gebruik cron-job.org geschiedenis voor een korte diagnose (status, geplande en werkelijke tijd, vertraging), niet als permanent register: maximaal de laatste 50. Haal die geschiedenis niet elke minuut op. Het duurzame handelsregister staat in Redis; lees de beveiligde paper-review alleen op aanvraag of eenmaal daags. Na een herstart verifieer zes opeenvolgende minuutaanroepen, verse context en minstens één daadwerkelijke vijfminutenscan voordat de proef als operationeel wordt aangeduid. Geen fictieve trade wordt achteraf toegevoegd.

## Opslag- en budgetverbeteringen (26 december 2026)

- **Gesplitst register:** de actieve papierkern staat in `paper-state:v2`; optionele analyses, oude gebeurtenissen en vorige proeven staan begrensd in de koude domeinen `paper-state:v2:cold:archive`, `:research`, `:dossiers` en `:trials`. Alleen de kern wordt iedere scan gelezen en geschreven; een analyse schrijft alleen gewijzigde domeinen. De oude `paper-state:v2:cold` blijft leesbaar en wordt na migratie verwijderd.
- **Compacte context:** scans lezen `sources:v1:context-compact` in dezelfde MGET als de kern; volledige context en nieuws blijven voor uurverversing, review en desk.
- **Rollend budget en onderdelen:** naast de daglimieten geldt een hard rollend 31-dagenplafond van 8,37 GB en een eigen bytesplafond per onderdeel, zodat een grote analyse nooit de papierkern of positiebewaking blokkeert. Zie `docs/BANDWIDTH_POLICY.md`.
- **Minder vaste kosten:** analyses en koude laag lopen iedere vijftien minuten; de minuutheartbeat gebruikt een gecombineerde Lua-aanroep met een eenmalig geladen script; de uurlijkse GitHub-fallback is licht zolang de vertrouwde planner recent is. Grote waarden gebruiken gzip-niveau 9 en begrensde retentie.

## Uitstapbevestiging, spaarmodus en reservekopie

- **Stop en doel bevestigen:** een minuuttrigger voor stop of doel closeert pas na een bevestigende Kraken-koers of na een tweede opeenvolgende Bitvavo-meting. De eerste meting staat als `confirming` in `minuteWatch` en in de compacte watch; de bevestiging verdwijnt bij herstel van de koers. De volledige vijfminutenscan blijft de paper- en REGIE-positie sluiten.
- **Selectieve spaarmodus:** bij matige opslagdruk (`budgetMode: "sparse"`) draait de scan compact zonder nieuwe instappen, onderzoek of proefvarianten; uitstappen, live-sync en de dagelijkse kopie blijven werken. De harde budgetgrens en de reserve voor de rest van de dag blijven leidend.
- **Dagelijkse reservekopie:** de eerste scan van een UTC-dag schrijft register en REGIE met digest naar `backup-daily` en controleert de terugzetproef in het geheugen. `GET /api/status?action=backup` geeft de kopie; de workflow `backup.yml` bewaart die als GitHub-artifact en draait `node scripts/verify-backup.mjs`. Een mislukte kopie verschijnt als waarschuwing in de bedrijfsgezondheid.
- **Alarmketen:** de Worker draait naast `* * * * *` ook `0 8 * * 1` en stuurt dan een ntfy-bericht "alles gezond". De GitHub-workflow `watchdog.yml` gebruikt `?action=watchdog&brief=1`, meldt storingen via ntfy en geeft wekelijks een gezondheidsmelding. `NTFY_TOPIC` moet in Vercel, de Worker en GitHub Secrets staan; anders blijft de externe melding uit.

## Vastgestelde storing en herstel op 26 september 2026

- De minuutjob was door cron-job.org uitgeschakeld na een eerdere reeks van 27 HTTP 503-antwoorden op 23 september. De oude Vercel-runtime registreerde ook lock-release-fouten; de bewaarde logs bewijzen niet dat dit iedere afzonderlijke 503 veroorzaakte.
- GitHub Actions gaf op 26 september bij HTTP 200 toch een fout: het script stelde volledige datagezondheid verplicht, terwijl de cache oud was en de app een onvolledige scan registreerde. De workflow onderscheidt nu endpointuitvoering van een waarschuwing over datakwaliteit.
- De opnieuw ingeschakelde taak leverde van 17:04 t/m 17:10 Europe/Amsterdam zeven opeenvolgende HTTP 200-resultaten. De gemeten vertraging lag tussen circa 6 en 18 seconden; de uitvoeringsduur tussen circa 2 en 4 seconden.
- De beveiligde paper-review om 17:09:35 liet `cadence.ready: true`, verse basismarktcontext en `entryReady: true` zien. Van 427 EUR-markten voldeden 39 aan de eerste filters. De algemene datastatus bleef onvolledig door een oude 5m-candle van POL, een andere gevolgde munt; de drie getoonde kandidaten werden afgewezen op trend-/uitbraakvoorwaarden. Er was toen geen open positie en geen nieuwe transactie.
- Het register van deze €5-proef had nog acht koop- en acht verkoopboekingen, nul winsten, acht verliezen, €4,494385787059093 cash en €−0,5056142129409071 gerealiseerd resultaat. Het apart bewaarde vorige proefregister wordt niet hiermee vermengd.

Bronnen: [cron-job.org FAQ](https://cron-job.org/en/faq/), [REST API-limieten](https://docs.cron-job.org/rest-api.html), [uitvoeringsgeschiedenis van taak 8489616](https://console.cron-job.org/jobs/8489616/history).

## Vastgestelde storing en herstel op 4 december 2026

- De laatste vertrouwde minuutoproep kwam binnen op **4 december 2026 22:59:08 UTC**. Op 4 december om 15:56 UTC had het paperbudget al 141,1 MB van de 200 MB dagruimte gebruikt; het groeide tot de volledige dagruimte rond 23:00 UTC. Elke volgende minuutoproep werd daarom met `persistent_store_daily_budget_exhausted` geweigerd.
- Vóór de deploy van 8 december gaf `/api/cron` bij zo'n fout HTTP 503. De GitHub-fallback kreeg om 23:54 UTC inderdaad HTTP 503. Na 25 opeenvolgende foutresponsen schakelt cron-job.org taak `8489616` automatisch uit; daarna kwam geen enkele automatische minuutoproep meer binnen. De deploy van 8 december maakt van runtime-fouten HTTP 200 met `executionOk: false`, maar de taak stond toen al uit en is niet opnieuw ingeschakeld.
- De minuutheartbeat gebruikt nu een kleine aparte sleutel (`paper-state:v2:scheduler`) en schrijft alleen bij een echte scan het volledige register. Zo past een volledige dag minuutoproepen weer binnen het paperbudget. Zie `docs/BANDWIDTH_POLICY.md`.
- **Herstel:** schakel cron-job.org taak `8489616` opnieuw in via [de taakgeschiedenis](https://console.cron-job.org/jobs/8489616/history) (of activeer eenmalig de Cloudflare Worker volgens `scheduler/cloudflare-worker/README.md`) en laat daarna zes opeenvolgende vertrouwde minuutoproepen en een scan bevestigen. Gebruik er altijd één tegelijk.

## Herstelvalidatie voor de fictieve bot

- Vertrouwde minuutantwoorden wachten niet meer op trage publieke nieuws- of contextverzoeken in Vercel. `contextRefresh: queued` betekent alleen dat het cachewerk is ingepland. Controleer het resultaat via de beveiligde paper-review of de logregel `paper_context_refresh`.
- Controleer na herstel `cadence.ready: true`, `health.entryReady: true` en een verse EUR-catalogus met actieve markten. `health.entryBlockers` noemt ontbrekende invoer; nul geselecteerde kansen bij gezonde data is geen storing. Laat de harde stop en de zes-minutenbeveiliging intact.
- Proefacceptatie: minstens zes opeenvolgende vertrouwde oproepen en een volgende gezonde scan, daarna 24 uur zonder terugkerende uitval. Rapporteer pas daarna de nettoverschillen van de parallelle uitstapvarianten bij dezelfde fictieve instappen. Het bestaande saldo, de historie en de echte handel wijzigen hier niet door.
