# Externe signalen (webhook) en risicogrens

Deze laag komt uit vijf gidsen: *24/7 AI Trading Bot Using Grok*, *Build an Algo for a Prop Firm*, *Bank Nifty x JEV vs Opus 5.5*, *Jev and Opus for Algo Trading* en *TradingView x Hermes Agent*. Ze delen dezelfde regel: een alert of model is een voorstel, deterministische code controleert, en een mens of expliciete schakelaar beslist. De laag voegt daarom **geen enkele weg naar een order** toe.

## Wat er is gebouwd

| Onderdeel | Bestand | Uit welk boek |
| --- | --- | --- |
| Ondertekende webhook, schema, versheid, idempotentie | `lib/signal-intake.js`, `api/signal.js` | TradingView x Hermes, Grok 24/7, Jev + Opus |
| Regelcontrole, positiegrootte uit stopafstand, risicogrens | `lib/risk-rules.js` | Prop firm |
| Robuustheid (slippage ×1,5 en ×2, instap één en twee kaarsen later) | `lib/strategy-engine.js` | Prop firm, Bank Nifty |
| Paneel **Externe signalen** | `public/index.html`, `public/app.js` | — |

## De webhook

`POST /api/signal` accepteert één alert per oproep. Stel eerst `SIGNAL_WEBHOOK_SECRET` in als afgeschermde omgevingsvariabele. Zonder die waarde antwoordt de route met 503 en staat hij uit.

Vier manieren van bewijzen, alle tegen dat ene geheim:

- `Authorization: Bearer <geheim>` (scripts en Hermes).
- `X-Signature: sha256=<hex>`: HMAC-SHA256 over de **canonieke JSON** van de body (sleutels gesorteerd, geen spaties). Zie `canonicalJson` in `lib/signal-intake.js`.
- het veld `"token": "<geheim>"` in de alerttekst. TradingView-alerts kunnen geen eigen header sturen; het boek raadt daarom een lang willekeurig token in de body aan. De app verwijdert dat veld direct en slaat het nooit op en echoot het nooit terug.
- `?token=<geheim>` in de URL. Gebruik dit alleen via https en deel de URL niet.

De body is maximaal 4096 bytes en moet deze velden hebben:

```json
{
  "schema_version": "1.0",
  "event_id": "tv_20261221_001234",
  "strategy": "breakout_v1",
  "symbol": "BTC",
  "timeframe": "15m",
  "direction": "LONG",
  "price": 90000,
  "timestamp": "2026-12-21T12:00:00Z"
}
```

Onbekende velden worden geweigerd met reden `unknown_field` (regel uit het JARVIS-boek: een meegesmokkeld `override_risk` moet falen, niet stil worden genegeerd). `strategy` moet een versienummer hebben (`_v1`, `_v2`). `symbol` moet in de toegestane muntenlijst staan; XRP en ONDO worden altijd geweigerd. `timestamp` mag hooguit 120 seconden oud zijn en niet in de toekomst liggen. `event_id` is de idempotentiesleutel: een herhaalde levering krijgt een `duplicate_event`-record terug en wordt niet nog eens opgeslagen.

Elke oproep krijgt een **gestructureerd besluit** terug, ook bij weigering:

```json
{ "status": "ACCEPTED", "reason": "ok", "action": "WATCH", "latencyMs": 412, "risk": { "allowed": true } }
```

De actie is **altijd** `WATCH` of `NO_ACTION`. Er bestaat geen actie die een order plaatst. De webhook schrijft alleen naar de eigen inbox (`crypto-kansen-ai:sources:v1:signals-inbox`, maximaal 30 signalen en 200 geziene id's) en raakt het paperregister niet aan.

De inbox is een **hash-keten** (audit trail uit het JARVIS-boek). Elk opgeslagen record heeft `seq`, `prevHash` en `hash` = sha256(prevHash + canonieke JSON van `{seq, record}`). `verifyInbox(inbox)` herberekent de keten en geeft `{ ok, entries, brokenAt }`; `GET /api/signal` toont die uitkomst als `audit`. Zo valt een gewijzigd, verwijderd of verwisseld record op. De keten dekt het bewaarde venster van 30 signalen; wie de hele opslag kan herschrijven, kan de keten ook opnieuw opbouwen, dus het is een tamper-signaal en geen bewijs tegen iemand met volledige schrijftoegang.

## De risicogrens

`lib/risk-rules.js` bevat drie deterministische functies:

- `evaluateRules(equityPerBar, dayPerBar, rules)` controleert elke bar, niet alleen de dagafsluiting: PASS bij winstdoel na het minimum aantal handelsdagen, FAIL bij dagverlies of totaalverlies (met de dag erbij), anders TIMEOUT.
- `positionSizeForRisk({equity, riskPct, entry, stop})` rekent de positiegrootte uit de stopafstand, rondt naar beneden af, cap op het beschikbare geld en geeft `null` als het onder een minimum blijft.
- `ledgerGovernor(ledger, rules)` leest het fictieve register: dagverlies (alleen gesloten trades van vandaag), totaalverlies (gerealiseerd) en het aantal open posities. Standaard: 2% dagstop, 7% totaalstop, 1 positie. Aan te passen met `RISK_DAILY_STOP_PCT`, `RISK_TOTAL_STOP_PCT` en `RISK_MAX_POSITIONS`.

De grens staat bewust strenger dan een externe limiet, zoals het prop-firm-boek beschrijft. Bij een binnenkomend signaal bepaalt de grens of het `ACCEPTED` of `REJECTED` wordt (`daily_loss_limit`, `total_loss_limit`, `max_positions`). Hij blokkeert nooit een verkoop of een bestaande positie.

## Dashboard

`GET /api/signal` (alleen voor de eigenaar) geeft de inbox en de huidige risicogrens. Het paneel **Externe signalen** toont per alert: tijd, `event_id`, strategie, munt, timeframe, richting, prijs, status met reden en de actie. Staat de webhook uit, dan zegt het paneel dat.

## Wat bewust niet is gedaan

- **Geen AI-aanroepen.** Grok, Jev/TypeSafe en Claude zijn in de boeken een optionele schakel; de deterministische regels doen het werk. Er is geen API-sleutel of kostenpost bijgekomen.
- **Geen uitvoering.** De alert-only fase uit de boeken is de eindhalte: een alert wordt nooit een fictieve of echte order. De paperbot en de handelmodus werken precies zoals voorheen.
- **Geen orderretries.** Ook al waarschuwen de boeken voor blind opnieuw versturen: hier is niets dat orders verstuurt.
