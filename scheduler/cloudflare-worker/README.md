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
6. `npx wrangler deploy`
7. Cloudflare-dashboard → Workers → `crypto-kansen-ai-scheduler` → Triggers:
   de cron `* * * * *` moet actief staan.

## Controleren

- De eerste oproep verschijnt binnen twee minuten in het dashboard bij
  **Minuutplanner** als `laatste oproep 0 min geleden` en `op schema`.
- `x van y verwachte minuutoproepen vandaag (…)` moet richting 100% gaan.
- Live meekijken: `npx wrangler tail`.

## Uitval of wisselen

Zet de cron-job.org-taak uit voordat je deze Worker activeert, en omgekeerd.
Beide tegelijk laat het aantal minuutoproepen verdubbelen en dat past niet in
het dagelijkse opslagbudget van het paperregister. Na een wissel bouwt de app
opnieuw zes opeenvolgende vertrouwde minuutoproepen op voordat nieuwe fictieve
instappen zijn toegestaan.
