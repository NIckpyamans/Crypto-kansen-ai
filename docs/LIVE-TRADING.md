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
   alles in, dan gebruikt de live-order dus bijna je hele vrije saldo, maar
   altijd binnen de standaardgrenzen van €25 per order en 50% totale inzet. Zet
   de paperbot 80% in, dan gebruikt de live-order 80% van je vrije saldo binnen
   die grenzen. De papierbot rekent met maximaal 2% risico per trade en een
   harde stop. De eerste order is standaard begrensd tot €10 (`LIVE_CANARY_EUR`).
   Heeft de papieren positie geen geldige stop onder de instap, dan plaatst de
   live-laag geen koop.
3. De werkelijke vulling (aantal, bedrag, kosten, order-id) staat in het
   live-log en in `state.live`. De paperposities en het paperregister worden
   **niet** herschreven; die blijven het beslissingsregister.
4. Zodra de koop gevuld is, plaatst de live-laag direct een beschermende
   `stopLoss`-verkooporder op Bitvavo voor de werkelijk gekochte munten, met de
   stopprijs van de paperbot als trigger. Mislukt het plaatsen van die stop, dan
   stopt de livehandel met `stop_order_failed`; de gevolgde positie blijft bekend
   voor herstel of de nooduitstap.
5. Sluit de paperbot de positie (stop, doel, trendbreuk of 72 uur), dan
   annuleert de live-laag eerst de beschermende stop en verkoopt daarna 99,9%
   van de werkelijk gekochte munten als marktorder. Dat beetje marge voorkomt
   een afwijzing door afronding van kosten. Was de stoporder al gevuld, dan
   gebruikt de live-laag die vulling als verkoop en stuurt geen tweede order.

De beschermende stop staat op de beurs, dus ook als de minuutplanner stilstaat
blijft de stop actief. Een plotselinge koerssprong (gap) kan wel meer verlies
geven dan de triggerprijs, omdat een stoporder een marktverkoop wordt zodra de
koers de trigger raakt. De stop is nooit live getest; controleer bij de eerste
cyclus of hij echt in Bitvavo zichtbaar is. Gebruik alleen geld dat je kunt
missen.

## Voorwaarden voordat actief aangaat

| Voorwaarde | Instelling |
| --- | --- |
| Hoofdschakelaar op de server | `LIVE_TRADING_ENABLED=1` in Vercel |
| Bitvavo-sleutel | `BITVAVO_API_KEY` en `BITVAVO_API_SECRET`, rechten: lees + handel, **zonder** opnemen |
| Minuutplanner | `cadence.ready: true` (zes opeenvolgende vertrouwde oproepen) |
| Marktdata | laatste controle `entryReady: true` |
| Proef | niet gepauzeerd, paperregister herkend |
| Bewijs van winst | minstens 30 afgesloten papertrades over minimaal 7 dagen in het huidige register, de onderkant van de 95%-band van het gemiddelde netto resultaat per trade ligt boven €0 en het paperrendement na kosten verslaat contant (0%), BTC en het mandje (`profit_evidence_missing`, `benchmark_unavailable`, `underperforms_cash`, `underperforms_btc`, `underperforms_basket`) |
| Spread | hoogstens 0,3% op de gekozen markt |
| Vorige stop | geen openstaande automatische stop (`manual_rearm_required`) |
| Bitvavo-rekening | vrij EUR-saldo, geen open orders, en geen munten van dezelfde munt die de bot niet zelf kocht |
| Bevestiging | de zin `ACTIEF HANDELEN` in het dashboard |

Limieten (veilige standaardwaarden staan in code; met een eigen variabele kun je ze aanpassen):

- `LIVE_MAX_ORDER_EUR` — hard maximum per marktkoop, standaard €25. Een
  ongeldige of lege waarde valt terug op €25.
- `LIVE_DAILY_LOSS_EUR` — dagverliesplafond in euro op afgeronde live-trades.
  Standaard niet ingesteld; dan geldt `LIVE_DAILY_LOSS_PCT`.
- `LIVE_DAILY_LOSS_PCT` — dagverliesplafond als percentage van je vrije
  EUR-saldo aan het begin van de live handelsdag, standaard 10%. Bij
  overschrijding stopt de modus vóór de volgende order.
- `LIVE_WEEKLY_LOSS_PCT` — weekverliesplafond, standaard 20% van het saldo aan
  het begin van de live week.
- `LIVE_TOTAL_LOSS_PCT` — totaalverliesplafond sinds de eerste live dag,
  standaard 30% van het beginsaldo.
- `LIVE_RISK_PER_TRADE_PCT` en `LIVE_MAX_RISK_EUR` — maximaal geschat verlies
  bij de stop per trade, standaard 2% van je saldo (en optioneel een eigen
  bedrag). Een order die meer risico zou lopen wordt vóór verzending gestopt.
- `LIVE_MAX_EXPOSURE_PCT` en `LIVE_MAX_EXPOSURE_EUR` — totale inzetgrens,
  standaard 50% van je vrije saldo (en optioneel een eigen bedrag).
- `LIVE_MAX_CONSECUTIVE_LOSSES` — aantal verliezen op rij waarna een
  herstelpauze ingaat, standaard 3; `0` zet de reekspauze uit.
- `LIVE_CANARY_EUR` — kleine eerste order in euro zolang er nog geen enkele
  live trade is afgesloten, standaard €10. Zet `LIVE_CANARY_EUR=0` om de canary
  bewust uit te schakelen; daarna geldt weer de normale inzet binnen de harde
  grenzen.
- `LIVE_MAX_SLIPPAGE_PCT` — maximaal toegestane slippage in het orderboek bij
  een koop, standaard 1%. Te weinig diepte of te veel slippage blokkeert de koop
  vóór verzending; een exit wordt nooit door deze controle geblokkeerd.
- `LIVE_DEPTH_REQUIRED` — staat standaard aan en blokkeert een koop als het
  orderboek niet leesbaar is. Alleen `LIVE_DEPTH_REQUIRED=0` maakt ontbrekende
  diepte optioneel; de reden staat dan in het live-logboek.

## Risico vooraf, meerlaags verliesplafond en herstelpauze

Vóór een echte koop rekent de live-laag een **risicovoorbeeld** uit: het
orderbedrag, de geschatte kosten, het geschatte verlies bij de stop (ook als
percentage van je saldo), je aandeel van het vrije saldo en hoeveel dag-, week-
en totaalbudget er nog over is. Een grote inzet (meer dan de helft van je vrije
saldo) geeft alleen een waarschuwing; hij wordt niet geblokkeerd zolang de stop
het geschatte verlies binnen de risicogrens houdt. Een te groot geschat verlies,
stop boven of op de instap, of een inzet boven de totale inzetgrens blokkeert
de koop wel. Hetzelfde risicovoorbeeld staat in de uitvoeringscontrole
(`/api/preflight`).

De verliesplafonds werken in lagen: per trade, per dag, per week en over de
hele live reeks. Zodra een laag is bereikt, stopt de modus vóór de volgende
order. Een **automatische stop** start daarnaast een herstelpauze van 24 uur;
een handmatige stop (jij klikt Fictief) niet. Drie verliezen op rij starten
na de sluitende verkoop ook een herstelpauze. De pauze overleeft een nieuwe
start: ook na opnieuw Actief aanzetten blijft een nieuwe koop geblokkeerd tot
de eindtijd voorbij is. De uitverkoop van een open positie wordt nooit door de
pauze of de planner geblokkeerd. Het dashboard toont de actieve pauze en de
vorige stopreden.

## Dode man, herstel van orders en handelslogboek

De **dodemanscontrole** kijkt of de minuutplanner nog vertrouwde oproepen levert
en of een open positie nog een geldige stop heeft. Zonder open positie geldt
een grens van 5 minuten, met een open positie of koopzone 2 minuten. Bij een
stilte of ontbrekende stop verschijnt een melding, wordt een nieuwe instap
geblokkeerd en gaat de waarschuwing mee in de uitvoeringscontrole. De controle
verstuurt zelf nooit een order.

Een echte **marktorder** kan deels vullen, blijven hangen of tijdens een
herstart onduidelijk blijven. De live-laag onthoudt daarom de voorgenomen order
(`pendingOrder`) met order-id, bedrag en vulling. Bij een herstart of nieuwe
ronde wordt eerst die ene order opgevraagd en afgehandeld:

- volledig gevuld: de positie of verkoop wordt één keer geboekt;
- deels gevuld: het gevulde deel wordt geboekt (bij een koop een kleinere
  positie, bij een verkoop alleen de verkochte munten) en de modus stopt met
  `buy_partially_filled` of `sell_partially_filled`;
- niet gevuld of afgewezen: er wordt niets geboekt en de modus stopt;
- onzeker (geen order-id) of nog open: de modus stopt en plaatst **geen**
  tweede order. Zonder order-id zoekt de bot alleen-lezen in open orders,
  recente trades van dezelfde markt en anders via de saldomomentopname van vóór
  de order. Alleen als daaruit blijkt dat er niets gevuld is, wordt de wachtrij
  automatisch gewist; bij twijfel blijft handmatige bevestiging nodig.

In het dashboard staan twee eigenaarsacties naast de schakelaar:

- **Order herstellen** verschijnt bij een openstaande of onzekere order. Met
  order-id vraagt de actie de status bij Bitvavo op en boekt die veilig af.
  Zonder order-id of bij een onzekere order doet de actie dezelfde alleen-lezen
  lookup en wist de wachtrij automatisch als vaststaat dat er niets is gevuld.
  Alleen bij onvoldoende uitsluitsel vraagt de knop eerst bevestiging dat je op
  Bitvavo hebt gecontroleerd dat er niets is gevuld. De bot verstuurt nooit zelf
  een tweede order.
- **Nooduitstap** verkoopt uitsluitend de gevolgde live-positie tegen markt,
  annuleert of gebruikt eerst de beschermende stop en zet de livehandel daarna
  uit. Zonder gevolgde live-positie doet de knop niets.

Het **live handelslogboek** in het dashboard toont elke echte trade met munt,
tijd, inleg, opbrengst, resultaat, kosten, order-id's, deelvulling en het
verschil met de papertrade. De knop **Download live handelslog (CSV)** haalt
`GET /api/status?action=live-log&format=csv` op (puntkomma-CSV voor Nederlandse
Excel, met bescherming tegen formule-injectie). `GET /api/status?action=live-log`
geeft dezelfde gegevens als JSON. Beide routes zijn alleen voor de eigenaar.

## Optionele externe meldingen

De minuutcontrole kan urgente gebeurtenissen (stilstaande planner, open positie
zonder stop, naderend dagverlies, automatische stop, herstelpauze, koopadvies
van REGIE en een fictieve REGIE-koop of -verkoop) ook buiten de browser melden.
Zonder instellingen gebeurt er niets.

- **Webhook**: `ALERT_WEBHOOK_URL` (alleen https) en optioneel
  `ALERT_WEBHOOK_TOKEN` (wordt als `Authorization: Bearer ...` meegestuurd). De
  webhook ontvangt een korte JSON-lijst met de nieuwe urgente meldingen.
- **E-mail via Resend**: `RESEND_API_KEY`, `ALERT_EMAIL_TO` en
  `ALERT_EMAIL_FROM`. Alleen als alle drie zijn ingesteld, verstuurt de
  minuutcontrole één korte e-mail over de nieuwe urgente meldingen.
- **Telefoonpush via ntfy**: `NTFY_TOPIC` (3–64 tekens: letters, cijfers,
  `_` of `-`) en optioneel `NTFY_SERVER` (standaard `https://ntfy.sh`). Installeer
  de gratis ntfy-app op je telefoon, abonneer je op hetzelfde onderwerp en zet
  `NTFY_TOPIC` in Vercel. De app stuurt dan een pushmelding bij een koopadvies, een fictieve REGIE-koop of -verkoop (ook zonder open dashboard),
  een fictieve REGIE-koop of -verkoop en andere urgente meldingen. Kies een
  onderwerp dat niet te raden is, want ntfy.sh is openbaar.

Een mislukte verzending wordt in de uitvoeringsstatus gemeld maar blokkeert de
papiercontrole nooit. Elke melding wordt tot drie keer geprobeerd (direct, na
300 ms en na 900 ms); pas daarna telt hij als mislukt. REGIE-meldingen blijven
in een kleine wachtrij in de proefportefeuille staan en worden bij de volgende
achtergrondronde opnieuw verstuurd zonder dubbele melding in het archief.
Definitief mislukte meldingen komen in een dead-letteroverzicht (maximaal 10)
in de kaart Bewaking. De kaart toont ook de laatste achtergrondronde van REGIE,
het aantal wachtende meldingen en een schatting van het budget aan het einde van
de dag.
Met de knop **Testmelding sturen** of `POST /api/mode` met
`{"action":"test_alert"}` (alleen eigenaar) test je de ingestelde kanalen;
zonder kanaal meldt de route `no_channels`. Naast de bestaande soorten gaan ook
nieuwe uitvoerbare REGIE-adviezen (`advice_action`), fictieve REGIE-kopen en
-verkopen (`regie_buy`, `regie_sell`), geraakte prijstriggers (`trigger_hit`) en
de testmelding (`test_alert`) direct mee. Het dagbericht (één
per UTC-dag) staat in de meldingenkaart en gaat mee in dezelfde uitgaande melding.

## Stoporder, dieptecontrole en proefvarianten

- **Beschermende stoporder**: na een gevulde live koop plaatst de bot één
  `stopLoss`-verkooporder voor de gekochte munten. Bij elke live ronde controleert
  de bot de stop bij Bitvavo. Ontbreekt de stop, is de trigger of hoeveelheid
  afwijkend of is de stop niet leesbaar, dan stopt de livehandel automatisch. Een
  gevulde stop wordt één keer als verkoop geboekt. Bij een gewone exit wordt die
  geannuleerd of als al gevulde verkoop gebruikt.
- **Verzoening met Bitvavo**: bij een open live positie vergelijkt de bot elke
  ronde het saldo met de gevolgde hoeveelheid munten, de open orders met de stop
  en legt recente trades naast het live-log. Een ontbrekende munt stopt live
  (`position_mismatch`); te veel munten, onbekende open orders, niet-gelogde
  trades of afwijkende kosten zijn waarschuwingen in de uitvoeringsstatus. De
  controle is alleen-lezen en plaatst nooit een order.
- **Diepte en slippage**: vóór elke koop loopt de bot het openbare orderboek
  door. Te veel slippage of te weinig diepte blokkeert de koop en stopt de
  livehandel met `slippage_too_high` of `insufficient_depth`. Een exit wordt
  hierdoor nooit geblokkeerd; de controle wordt alleen gelogd.
- **Limietorders**: de officiële paperbot en de standaard live-laag gebruiken
  marktorders. Daarnaast bestaat de papieren proefvariant
  (`lib/limit-order-trial.js`) en een kleine echte proef met
  `LIVE_LIMIT_ENTRY=1` (één rustende limietkoop onderin de koopzone,
  `LIVE_LIMIT_ENTRY_MAX_EUR` standaard €10, `LIVE_LIMIT_ENTRY_TTL_MINUTES`
  standaard 30). Bij een vulling volgt de normale beschermende stop; bij afloop
  of een gesloten paperpositie wordt de order geannuleerd. De proef legt per
  geval de gemiste koersbeweging en het bespaarde bedrag vast; pas na 10
  gevallen wordt breder gebruik overwogen.
- **Datapoort, verwachtingswaarde en volatiliteitsrem**: vóór een nieuwe live
  instap controleert de bot versheid, spread, kaarsen en de tweede bron (Kraken),
  de verwachtingswaarde na kosten (minimaal 10 papertrades) en desgewenst de
  volatiliteitsrem (`LIVE_VOLATILITY_BRAKE=1`, `VOLATILITY_ATR_RATIO`,
  `VOLATILITY_ATR_PCT`, `VOLATILITY_BTC_MOVE_PCT`). Een blokkade geeft status
  `skipped` en zet de livehandel niet uit; open posities en verkopen lopen
  altijd door. Eigen grenzen uit het dashboard (`ledger.live.limitOverride`,
  actie `live_limits` met de zin `GRENZEN WIJZIGEN`) gaan boven de
  omgevingsvariabelen en gelden bij elke order en risicocontrole.
- **Buitenwacht met acties**: standaard controleert de buitenwacht alleen. Met
  `WATCHDOG_ACTIONS=1` plaatst zij een ontbrekende beschermende stop, annuleert
  zij een verlopen limietorder of start na `WATCHDOG_EXIT_AFTER_MIN` minuten
  planneruitval een nooduitstap via de bestaande orderlaag; alles wordt gelogd.
  Gevaarlijke handelingen vragen een getypte zin en staan in het
  eigenaarslogboek (`ledger.ownerActions`).
- **Meerdere posities tegelijk**: alleen als aparte papieren proefvariant
  (`lib/multi-position-trial.js`), maximaal drie posities met 1% risico per
  positie en 2% totaal. De paperbot en de live-laag houden één positie aan. Het
  meetplan en de beslisgrens staan in [MULTI-POSITION.md](MULTI-POSITION.md).
- **Gespreid winstnemen**: alleen als aparte papieren proefvariant
  (`lib/scale-out-trial.js`): dezelfde instapregels en kosten, maar bij +2,5%
  wordt de helft verkocht en gaat de stop naar de instap; de rest loopt tot +5%,
  trendbreuk of 72 uur. De officiële paperbot en de live-laag verkopen nog steeds
  in één keer. De variant wordt pas overwogen na minstens 30 afgesloten trades en
  een 95%-band boven €0 die niet slechter is dan de paperbot.
- **Adviesniveau-toetsing**: het scorebord meet per advies of eerst het koersdoel
  of eerst de ongeldigheidsgrens werd geraakt, netto na retourkosten. Alleen
  adviezen met een geldige stop onder de koers en een doel erboven tellen mee.
- **Waarde van blokkades**: voor elke geblokkeerde instap legt de papermotor de
  koers vast en meet na 1, 4 en 24 uur het netto rendement na 0,5% retourkosten.
  Een daling betekent voorkomen verlies, een stijging gemiste winst. Alleen
  blokkades waarbij de paperbot vrij kon instappen tellen mee.
- **Gewogen consensus**: naast het gewone oordeel toont de desk een alleen-lezen
  gewogen oordeel op 4 uur. Bots met minstens 20 gevallen en een 95%-band boven
  kans wegen 1–2×; het gewone oordeel, REGIE en de paperbot blijven leidend.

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
2. De eerste echte order is standaard begrensd tot €10 (`LIVE_CANARY_EUR`) en
   €25 per order (`LIVE_MAX_ORDER_EUR`). Zet Actief aan en wacht op de eerste
   `live-buy` in het live-log. Controleer in Bitvavo of de koop en de
   beschermende stoporder bestaan en of de bedragen kloppen. Houd de canary
   aan tot minstens één volledige koop- en verkoopcyclus is afgesloten en
   gecontroleerd.
3. Controleer bij het sluiten de `live-sell`, de geannuleerde stop en het
   werkelijke resultaat.
4. Stel daarna pas je eigen inzet in: standaard volgt de order de papierbot en
   je vrije EUR-saldo binnen €25 per order en 50% totale inzet. Met
   `LIVE_MAX_ORDER_EUR` en `LIVE_MAX_EXPOSURE_PCT` kun je die grenzen aanpassen.

## Wat het bewust niet doet

- Geen opnames, geen overdrachten, geen opzeggen van jouw orders.
- Geen hefboom, margin, short of opties.
- Geen echte handel zonder `LIVE_TRADING_ENABLED=1`, bewezen paperwinst (minstens 30 trades over 7 dagen, 95%-band boven €0 en beter dan contant, BTC en het mandje), spread onder 0,3% én de bevestigingszin.
- Geen meerdere liveposities. Limietorders bestaan alleen als papieren
  proefvariant en als kleine live proef met `LIVE_LIMIT_ENTRY=1`; de officiële
  paperbot en de standaard live-laag gebruiken marktorders.
- Geen inhaalslag: een gemiste order wordt niet later alsnog geplaatst.
- Geen garantie op winst. Het paperregister in dit project laat tot nu toe
  verliezen zien; de app toont dat aantal bij de schakelaar zodat je het ziet
  voordat je aanzet.
