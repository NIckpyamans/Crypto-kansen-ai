# Minuutplanner via Cloudflare Workers

De actieve minuutplanner. Een Cron Trigger roept elke minuut de beveiligde
`GET /api/cron` aan met `Authorization: Bearer <CRON_SECRET>`,
`X-Paper-Scheduler: 1` en `X-Paper-Scheduler-Id: cloudflare-worker`. De Worker
bewaart niets en kan geen orders plaatsen.

## Waarom

cron-job.org schakelt een taak uit na een reeks foutresponsen en toont daarna
niets meer. Een Cloudflare Cron Trigger heeft dat gedrag niet en is gratis tot
de Workers-limieten. Gebruik er **één tegelijk**: elke minuutoproep telt mee in het
dagelijkse opslagbudget en een scan schrijft het volledige paperregister.

## Installeren

1. Cloudflare-account en Node 22.
2. `cd scheduler/cloudflare-worker`
3. `npx wrangler login` (opent een browser; niet mogelijk in de cloud-chat).
4. `npx wrangler secret put CRON_SECRET` — plak dezelfde waarde als in Vercel.
5. `APP_URL` in `wrangler.toml` controleren.
6. Stel een meldingskanaal in voor planner en budget: `npx wrangler secret put NTFY_TOPIC`
   (gratis telefoonpush via ntfy; optioneel `NTFY_SERVER`) of
   `npx wrangler secret put ALERT_WEBHOOK_URL` (en eventueel `ALERT_WEBHOOK_TOKEN`).
   Zonder kanaal logt de Worker alleen en meldt hij niet extern.
7. `npx wrangler deploy`
8. Cloudflare-dashboard → Workers → `crypto-kansen-ai-scheduler` → Triggers:
   de crons `* * * * *` (minuutcontrole) en `0 8 * * 1` (wekelijkse
   "alles gezond"-push via ntfy) moeten actief staan.

## Onafhankelijke bewaking

De Worker kijkt na elke oproep naar de compacte cronrespons en waarschuwt via
de webhook bij:

- een oude of ontbrekende hartslag (`heartbeat_stale`);
- een ongeldig geheim of niet-vertrouwde planner (`untrusted`);
- `executionOk:false`, cronfout of status `error`/`unconfigured`;
- een ontbrekende paperstop of beschermende live stop (`stop_missing`);
- een paperbudget van 80% of meer (`budget_warning` / `budget_critical`) of
  een scan die op de budgetreserve wacht (`budget_guard`);
- een tweede planner die de cron probeert aan te sturen (`scheduler_conflict`).

Dezelfde issues blijven met een korte cooldown (standaard 15 minuten,
`ALERT_COOLDOWN_SECONDS`) binnen, zodat één storing niet elke minuut een
nieuwe melding geeft. De wekelijkse cron `0 8 * * 1` stuurt één ntfy-bericht
"alles gezond" als de compacte controle gezond is, zodat een stille
alarmketen zelf ook wordt getest. Zonder `NTFY_TOPIC` wordt niets verstuurd.

## Controleren

- De eerste oproep verschijnt binnen twee minuten in het dashboard bij
  **Minuutplanner** als `laatste oproep 0 min geleden` en `op schema`.
- `x van y verwachte minuutoproepen vandaag (…)` moet richting 100% gaan.
- Live meekijken: `npx wrangler tail`.

## Testen

- `npm test` controleert de Worker-logica zonder Cloudflare-account.
- Gebruik in het dashboard de bestaande **testmelding** om het gekozen
  webhook-, e-mail- of ntfy-kanaal te testen. De Worker gebruikt
  `ALERT_WEBHOOK_URL` en/of `NTFY_TOPIC`; de app gebruikt dezelfde instellingen
  uit `docs/LIVE-TRADING.md`. Test ook één kunstmatige storing, bijvoorbeeld een
  tijdelijk verkeerd `CRON_SECRET` in de Worker, en bevestig dat de melding
  aankomt.

## Uitval of wisselen

De app accepteert standaard alleen `X-Paper-Scheduler-Id: cloudflare-worker`.
Een oproep van cron-job.org zonder die header krijgt `scheduler_conflict` en
schrijft geen hartslag. Zo kan er maar één planner actief zijn.

Wil je toch naar cron-job.org wisselen:

1. Zet de Worker-cron in Cloudflare uit.
2. Zet in Vercel `PAPER_SCHEDULER_ID` op `cron-job.org`.
3. Voeg in cron-job.org de header `X-Paper-Scheduler-Id: cron-job.org` toe
   naast `Authorization` en `X-Paper-Scheduler: 1`.
4. Controleer zes opeenvolgende vertrouwde minuutoproepen en één scan.

Na een wissel bouwt de app opnieuw zes opeenvolgende vertrouwde minuutoproepen
op voordat nieuwe fictieve instappen zijn toegestaan.
