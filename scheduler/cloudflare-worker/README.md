# Minuutplanner via Cloudflare Workers

Alternatief voor cron-job.org. Een Cron Trigger roept elke minuut de beveiligde
`GET /api/cron` aan met `Authorization: Bearer <CRON_SECRET>` en
`X-Paper-Scheduler: 1`. De Worker bewaart niets en kan geen orders plaatsen.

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
6. Optioneel een meldingskanaal instellen: `npx wrangler secret put ALERT_WEBHOOK_URL`
   (en eventueel `ALERT_WEBHOOK_TOKEN`). Zonder webhook logt de Worker alleen;
   hij meldt dan niet extern. Het webhookadres moet https zijn.
7. `npx wrangler deploy`
8. Cloudflare-dashboard → Workers → `crypto-kansen-ai-scheduler` → Triggers:
   de cron `* * * * *` moet actief staan.

## Onafhankelijke bewaking

De Worker kijkt na elke oproep naar de compacte cronrespons en waarschuwt via
de webhook bij:

- een oude of ontbrekende hartslag (`heartbeat_stale`);
- een ongeldig geheim of niet-vertrouwde planner (`untrusted`);
- `executionOk:false`, cronfout of status `error`/`unconfigured`;
- een ontbrekende paperstop of beschermende live stop (`stop_missing`);
- een paperbudget van 80% of meer (`budget_warning` / `budget_critical`) of
  een scan die op de budgetreserve wacht (`budget_guard`).

Dezelfde issues blijven met een korte cooldown (standaard 15 minuten,
`ALERT_COOLDOWN_SECONDS`) binnen, zodat één storing niet elke minuut een
nieuwe melding geeft.

## Controleren

- De eerste oproep verschijnt binnen twee minuten in het dashboard bij
  **Minuutplanner** als `laatste oproep 0 min geleden` en `op schema`.
- `x van y verwachte minuutoproepen vandaag (…)` moet richting 100% gaan.
- Live meekijken: `npx wrangler tail`.

## Testen

- `npm test` controleert de Worker-logica zonder Cloudflare-account.
- Gebruik in het dashboard de bestaande **testmelding** om het gekozen
  webhook- of e-mailkanaal te testen. De Worker gebruikt `ALERT_WEBHOOK_URL`;
  de app gebruikt dezelfde webhook of e-mailinstellingen uit `docs/LIVE-TRADING.md`.

## Uitval of wisselen

Zet de cron-job.org-taak uit voordat je deze Worker activeert, en omgekeerd.
Beide tegelijk laat het aantal minuutoproepen verdubbelen en dat past niet in
het dagelijkse opslagbudget van het paperregister. Na een wissel bouwt de app
opnieuw zes opeenvolgende vertrouwde minuutoproepen op voordat nieuwe fictieve
instappen zijn toegestaan.
