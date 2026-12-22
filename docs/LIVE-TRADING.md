# Actief handelen op Bitvavo

Standaard handelt alles fictief. Echte orders bestaan pas nadat jij de schakelaar
aanzet, en de paperbot blijft altijd de beslissingen nemen.

## De schakelaar

Dashboard → **Handelmodus**:

- **Fictief · alles virtueel** — standaard. Geen Bitvavo-order, ook niet als de
  sleutel aanwezig is.
- **Actief · echte Bitvavo-orders** — vraagt alle voorwaarden hieronder plus de
  getypte bevestiging `ACTIEF HANDELEN` en een extra browsermelding.
- Stoppen is altijd één klik en nooit geblokkeerd: de knop Fictief zet de modus
  direct terug, ook als er net een order liep.

De modus staat in het paperregister (`tradingMode`) en overleeft herstarts. Na
elke automatische stop moet je zelf opnieuw aanzetten; niets schakelt zichzelf in.

## Wat actief precies doet

Per fictieve positie precies één echte marktkoop, en bij het sluiten precies één
echte marktverkoop:

1. De paperbot publiceert een koopzone en vult die op een verse bied/laatprijs.
2. Zodra het register een positie heeft, plaatst de live-laag één marktkoop met
   `amountQuote` = het aandeel van de papierinleg in het papiersaldo, toegepast
   op je vrije EUR-saldo min een kleine kostenmarge (0,25%). Zet de paperbot
   alles in, dan gebruikt de live-order dus bijna je hele vrije saldo. Zet de
   paperbot 80% in, dan gebruikt de live-order 80% van je vrije saldo. De
   papierbot rekent met maximaal 2% risico per trade en een harde stop. De order
   is daarnaast begrensd door `LIVE_MAX_ORDER_EUR` als je die instelt. Er is
   geen vast plafond van €5. Heeft de papieren positie geen geldige stop onder
   de instap, dan plaatst de live-laag geen koop.
3. De werkelijke vulling (aantal, bedrag, kosten, order-id) staat in het
   live-log en in `state.live`. De paperposities en het paperregister worden
   **niet** herschreven; die blijven het beslissingsregister.
4. Sluit de paperbot de positie (stop, doel, trendbreuk of 72 uur), dan verkoopt
   de live-laag 99,9% van de werkelijk gekochte munten als marktorder. Dat beetje
   marge voorkomt een afwijzing door afronding van kosten.

Er worden geen stop-loss- of take-profitorders op de beurs geplaatst. De stop is
dus alleen actief zolang de minuutplanner loopt: staat de bot stil, dan staat je
positie op Bitvavo zonder stop. Een plotselinge koerssprong (gap) of een
stilstaande planner kan meer verlies geven dan het geplande stopverlies van
ongeveer 1,5% van de inzet. Gebruik daarom alleen geld dat je kunt missen.

## Voorwaarden voordat actief aangaat

| Voorwaarde | Instelling |
| --- | --- |
| Hoofdschakelaar op de server | `LIVE_TRADING_ENABLED=1` in Vercel |
| Bitvavo-sleutel | `BITVAVO_API_KEY` en `BITVAVO_API_SECRET`, rechten: lees + handel, **zonder** opnemen |
| Minuutplanner | `cadence.ready: true` (zes opeenvolgende vertrouwde oproepen) |
| Marktdata | laatste controle `entryReady: true` |
| Proef | niet gepauzeerd, paperregister herkend |
| Bewijs van winst | minstens 10 afgesloten papertrades in het huidige register én de onderkant van de 95%-band van het gemiddelde netto resultaat per trade ligt boven €0 (`profit_evidence_missing`) |
| Spread | hoogstens 0,3% op de gekozen markt |
| Vorige stop | geen openstaande automatische stop (`manual_rearm_required`) |
| Bitvavo-rekening | vrij EUR-saldo, geen open orders, en geen munten van dezelfde munt die de bot niet zelf kocht |
| Bevestiging | de zin `ACTIEF HANDELEN` in het dashboard |

Limieten (alle optioneel; standaard volgt de inzet de papierbot en je saldo):

- `LIVE_MAX_ORDER_EUR` — eigen maximum per marktkoop. Standaard niet ingesteld:
  dan mag één order je hele vrije EUR-saldo gebruiken, min 0,25% kostenmarge.
  Zet deze variabele alleen als je zelf een lager plafond wilt.
- `LIVE_DAILY_LOSS_EUR` — dagverliesplafond in euro op afgeronde live-trades.
  Standaard niet ingesteld; dan geldt `LIVE_DAILY_LOSS_PCT`.
- `LIVE_DAILY_LOSS_PCT` — dagverliesplafond als percentage van je vrije
  EUR-saldo aan het begin van de live handelsdag, standaard 10%. Bij
  overschrijding stopt de modus vóór de volgende order.

Het standaardtarief voor EUR-markten is 0,25% taker (marktorder) en 0,15% maker
(limietorder die in het orderboek blijft) per kant. De paperbot rekent met 0,25%
per kant. De uitvoeringscontrole toont het tarief en de geschatte kosten bij het
live maximum; controleer je eigen tarief in Bitvavo. De spreadgrens voor echte
orders is 0,3%.

## Vooraf controleren zonder order

Met de knop **Controleer nu** in de kaart **Proefportfolio's** of `GET /api/preflight?symbol=BTC` controleer je alleen-lezen of fictief traden klaar is en welke voorwaarden voor echte orders nog open staan. De route leest alleen het papierregister, de minuutplanner, het Bitvavo-saldo, open orders, marktgegevens, minimumorder, spread, Bitvavo-tarief, het papierbewijs van winst en de klok. Er wordt geen order verstuurd en `ordersPlaced` blijft 0. Zonder Bitvavo-sleutel werken de fictieve controles wel en worden de echte controles overgeslagen. De uitvoeringscontrole is een momentopname en vervangt niet de controles bij iedere echte order.

## Automatische noodstop

De modus gaat direct terug naar fictief, met de reden in het dashboard en in de
gebeurtenissen, bij:

- een geweigerde of mislukte order (`bitvavo_error_*`, `bitvavo_connection_failed`);
- een marktorder die niet (volledig) gevuld raakt;
- een onverwachte munt op je rekening (`preflight_existing_balance`) — de bot
  verkoopt nooit munten die hij niet zelf kocht;
- geen vrij EUR-saldo of openstaande orders op de rekening;
- het dagverliesplafond;
- elke onverwachte fout in de live-laag.

Daarna is `manual_rearm_required` actief: eerst Fictief, dan opnieuw Actief met
de bevestigingszin.

## Sleutel aanmaken

1. Bitvavo → Instellingen → API (2FA vereist). De secret wordt één keer getoond.
2. Rechten: **View** en **Trade**. Geef **geen** withdraw-recht: API-opnames
   slaan 2FA en e-mailbevestiging over.
3. Optioneel IP-whitelist naar de Vercel-uitgaande IP's; zonder whitelist werkt
   het ook, met whitelist krijgt een vreemd IP `bitvavo_error_307`.
4. Zet de waarden in Vercel als afgeschermde omgevingsvariabelen. Nooit in de
   repo, chat of logs.

Foutcodes die je tegenkomt: `303` klok/timestamp, `307` IP-whitelist, `309`
ongeldig bedrag, `310`/`311`/`312` ontbrekende rechten.

## Eerste echte cyclus

De orderlaag is offline getest tegen een nagebootste Bitvavo, nooit tegen de
echte API. Doe de eerste keer dit:

1. Zet een klein bedrag in EUR op Bitvavo (bijvoorbeeld €50) en ruim open orders op.
2. Zet Actief aan en wacht op de eerste `live-buy` in het live-log. Controleer in
   Bitvavo of de order bestaat en of het bedrag klopt.
3. Controleer bij het sluiten de `live-sell` en het werkelijke resultaat.
4. Stel daarna pas je eigen inzet in: standaard volgt de order de papierbot en
   je vrije EUR-saldo. Met `LIVE_MAX_ORDER_EUR` kun je een lager plafond zetten
   of het tijdelijk terugzetten.

## Wat het bewust niet doet

- Geen opnames, geen overdrachten, geen opzeggen van jouw orders.
- Geen hefboom, margin, short of opties.
- Geen echte handel zonder `LIVE_TRADING_ENABLED=1`, bewezen paperwinst (minstens 10 trades en 95%-band boven €0), spread onder 0,3% én de bevestigingszin.
- Geen inhaalslag: een gemiste order wordt niet later alsnog geplaatst.
- Geen garantie op winst. Het paperregister in dit project laat tot nu toe
  verliezen zien; de app toont dat aantal bij de schakelaar zodat je het ziet
  voordat je aanzet.
