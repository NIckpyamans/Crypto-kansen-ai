# AI-bots, samenwerking en handelsadvies

Het dashboard heeft drie alleen-lezen tabbladen bovenop de AI-desk. Alle drie gebruiken dezelfde live data uit `GET /api/desk` (tien bots, marktdata, orderboek, papierregister en journaal). Geen van deze tabbladen plaatst een order of wijzigt het papierregister. De paperbot blijft de enige beslisser.

## 1. AI-bots

Het tabblad **AI-bots** toont alle tien bots (CHIEF, SCOUT, RUG, WHALE, SNIPER, RISK, EXIT, SHILL, SIGNAL en JOURNAL) als kaarten. Per bot zie je rol, karakter, status, oordeel, de volledige kop, samenvatting, alle bevindingen, vervolgstappen, teamindeling, munt, laatste onderzoektijd en hoeveel regels de bot in het journaal heeft (totaal en in de laatste 24 uur).

Boven de kaarten staan twee grafieken en het compacte scorebord:

- **Stemming van de tien bots**: een gestapelde balk met steun, bezwaar, let op en wacht, plus de gezamenlijke conclusie.
- **Activiteit per bot**: horizontale balken met het aantal journaalregels per bot. Het journaal legt alleen echte beslissingswijzigingen vast, niet elke prijstik.
- **Advies-scorebord**: dezelfde tabel per REGIE-advies en ORKEST-team met de koersuitkomst na 15 minuten, 1 uur, 4 uur en 24 uur als onder Handelsadvies.

Elke botkaart toont ook een gezondheidslabel (`Gezond`, `Let op`, `Verouderd`, `Stil`). Het label kijkt naar de leeftijd van de marktdata, ontbrekende kaarsen, een oordeel dat te lang ongewijzigd blijft en een bot die lang niets in het journaal vastlegde. Bij een waarschuwing staat de reden erbij; het label verandert geen oordeel.

### Muntdossiers van SNIPER

SNIPER bekijkt elke munt die de bots volgen op 5m-, 15m-, 1u-, 4u- en 1d-kaarsen. Elke volledige scan bewaart per munt een compact muntdossier in het papierregister: wat de kaarsen doen (trend, RSI, volume, uitbraak of terugtest), welke voorwaarden al kloppen en wat er nog nodig is om te traden. Het plan met instap, stop en doel komt uit de paperbotkandidaat of is indicatief. De korte briefing van alle dossiers gaat naar alle tien bots; het oordeel en de paperbotregels blijven ongewijzigd. Op de AI-desk staan alle dossiers in de tabel **SNIPER · muntdossiers**, met samenvatting en filters bovenaan. Per munt tonen de voorwaarden de huidige waarde, het doel en de afstand. Het dossier houdt statusduur, voorwaardewijzigingen, de uitkomst na 1u, 4u en 24u en de laatste paperbotbeslissing bij. Datagaten (met reden, laatste geslaagde meting en gerichte herhaling) staan los van een ontbrekende setup. Marktcontext noemt regime, BTC 24u, relatieve sterkte, spread en liquiditeit. Meldingen volgen alleen echte status- en voorwaardewijzigingen; grootte en ouderdom van de dossiers worden bewaakt.

## 2. Samenwerking: onderzoeksuitkomst

Onderzocht is welke bots samen moeten werken en welke los moeten blijven. De methode combineert een rol- en afhankelijkheidsanalyse met de gemeten activiteit in het journaal, de richting uit de staat van dienst en de papertrade-review. De indeling zelf ligt vast; de cijfers werken mee bij iedere scan.

### Samenwerken

| Team | Bots | Waarom samen |
| --- | --- | --- |
| Marktfilter | CHIEF, RUG, SHILL | CHIEF bepaalt het marktregime. RUG en SHILL toetsen daarna of een markt dun, wijd of te heet is. Samen bepalen ze of een kans überhaupt mag tellen. |
| Kans en instap | SCOUT, WHALE, SNIPER | SCOUT vindt een kandidaat, WHALE leest het orderboek en SNIPER bevestigt de technische instap. Ze hebben elkaars uitkomst nodig in dezelfde beslissing. |
| Risico en uitstap | RISK, EXIT | RISK bewaakt de instapgrens en verliezen. EXIT bewaakt stop, doel en looptijd van de open positie. Samen bewaken ze de twee kanten van dezelfde trade. |

### Los blijven

| Bot | Waarom los |
| --- | --- |
| SIGNAL | Toetst externe signalen en de hash-keten. Dat oordeel moet onafhankelijk blijven, anders telt een extern signaal dubbel als bevestiging. |
| JOURNAL | Legt vast en geeft geen richting. Meewegen in een team zou administratie als bevestiging tellen. |

### ORKEST

**ORKEST** is de coördinerende, alleen-lezen bot voor de samenwerkende teams. ORKEST haalt de stempels van de tien bots op, groepeert ze volgens de indeling hierboven en maakt grafieken:

- **Kracht per groep**: een score van 0–100 per team en per losse bot. 50 betekent neutraal of nog geen actieve stem.
- **Stemming per groep**: steun, bezwaar, let op en wacht per groep.
- **Activiteit uit het journaal**: hoeveel beslissingen elke bot vastlegde.
- **Overeenstemming nu**: een matrix van alle paren. Groen (eens) en rood (tegen) tellen alleen als beide bots een actief oordeel hebben; anders staat er een stip.

ORKEST geeft een samenvattend oordeel (`SAMEN_KLAAR`, `SAMEN_OP_WEG`, `SAMEN_LET_OP` of `SAMEN_WACHT`) en de eerste cijfers per groep. De losse bots blijven zichtbaar als context en stemmen niet mee in een teamscore.

## 3. Handelsadvies: REGIE

**REGIE** is de handelsadviseur. REGIE trekt alle informatie van de tien bots, het orderboek, de marktdata en het papierregister naar zich toe en maakt twee lijsten: **koopadviezen** en **verkoopadviezen**. Daarnaast oefent REGIE koop-, aanhoud- en verkooporders fictief in een eigen proefportefeuille; echte orders plaatst REGIE niet.

- **Koopadvies** voor de gekozen markt: `KOOP` bij een bevestigde setup zonder blokkade, `KOOPKANDIDAAT` als SCOUT een kans ziet maar bevestiging mist, `GEBLOKKEERD` bij een RISK-veto of gebroken signaalketen en anders `WACHT`. Kandidaten uit het SCOUT-onderzoek buiten de gekozen markt krijgen alleen `KOOPKANDIDAAT` of `VOLGEN`, met de eerlijke vermelding dat de volledige tiende-botcontrole nog niet is gedaan.
- **Verkoopadvies** voor een open positie: `VERKOOP` als de stop of het doel geraakt is (EXIT of de biedprijs tegen stop/doel), `AANHOUDEN` zolang EXIT de positie normaal bewaakt en `WACHT` zonder verse biedprijs. Zonder open positie is er geen verkoopadvies.
- Per advies zie je advieskracht (0–100), overeenstemming (aandeel actieve stemmen dat dezelfde kant op wijst), instap/koopzone, stop, doel, herkomst van de niveaus (paperbot-koopzone, paperbot-positie of indicatief), reden, samenvatting, open resultaat en de bijdragen van de betrokken bots.
- De **adviesgeschiedenis** staat in een grafiek en een lijst. De geschiedenis staat in `crypto-kansen-ai:sources:v1:agent-advice` (maximaal 60 punten, 7 dagen). Een nieuw punt komt alleen bij een andere uitkomst of bij een duidelijk andere score na de cooldown van 10 minuten, zodat een prijstik geen nieuw advies lijkt.
- Het **scorebord** onder Handelsadvies meet de koersuitkomst van elk advies en elk ORKEST-team na 15 minuten, 1 uur, 4 uur en 24 uur. Bij het vastleggen bewaren we de middenprijs van de munt; daarna vergelijken we de verse middenprijs op elke termijn. Koop-, koopkandidaat- en volgadviezen tellen als richting omhoog, verkoopadvies als omlaag. AANHOUDEN, WACHT en GEBLOKKEERD krijgen alleen een koersuitkomst. Een ORKEST-team telt mee met richting omhoog bij een teamscore van 55 of hoger en omlaag bij 45 of lager; daar tussenin is er geen duidelijke richting en leggen we niets vast. De tabellen tonen per advies en per team de gemiddelde koersbeweging, het aantal metingen en hoeveel daarvan goed waren. Een herhaald advies of dezelfde teamrichting op dezelfde munt komt pas na 4 uur opnieuw in de meting; een vastgelegde meting verloopt na 36 uur en de geschiedenis bewaart de laatste 12 afgeronde adviezen. Het scorebord staat in `crypto-kansen-ai:sources:v1:advice-scoreboard` en beïnvloedt geen advies of order.
- Onderaan staat de invoer van alle tien bots: hun bijdrage (steunt, bezwaar, let op of wacht), status, oordeel, munt, gezondheid en wat ze zien.

### Blokkade, verschil met de paperbot en papieren triggers

Elk advies noemt de belangrijkste blokkade (`blocker`: code, label, uitleg en wat er moet veranderen), de eerstvolgende stap (`needs`) en het verschil met de paperbot (`paperbot`: wat de paperbot nu doet en of dat afwijkt van REGIE). Bovenaan het advies staat de belangrijkste blokkade en een korte lijst van punten waarop REGIE en de paperbot verschillen. Zo zie je bijvoorbeeld dat REGIE een `KOOP`-advies geeft terwijl de paperbot nog op een koopzone wacht of een andere munt vasthoudt.

Onder elk advies staat een **papieren voorwaardelijke order** (prijstrigger): “Koop alleen als de koers de koopzone €x–€y raakt” of “Verkoop bij stop €x of doel €y”. De paperbot-koopzone en open positie staan er ook als papieren trigger bij. De status is `wacht`, `in de koopzone`, `stop geraakt`, `doel geraakt`, `geen verse koers` of `geen niveaus`; de afstand tot de trigger staat erbij en binnen 0,5% heet de trigger `NADERT`. Dit is alleen-lezen: er wordt niets op de beurs geplaatst en het papierregister wijzigt niet.

### REGIE-proefportefeuille

Naast het scorebord loopt een aparte fictieve **REGIE-proefportefeuille** van €50. REGIE koopt op `KOOP`-adviezen, houdt een positie aan zolang er geen verkoopreden is en verkoopt bij `VERKOOP`, stop, doel of na 72 uur. Er kunnen maximaal drie posities naast elkaar open staan. De proef houdt zijn eigen ruimte: een RISK-veto dat alleen op het paperbot-positiemaximum rust, blokkeert de REGIE-proef niet zolang er minder dan drie posities open staan. De gewogen staat van dienst met bewezen bots telt mee in de REGIE-score en kan een `KOOP` bij gewogen bezwaar terugzetten naar `KOOPKANDIDAAT`; de officiële paperbotregels blijven ongewijzigd. Een datapoortblokkade zet het koopadvies vóór het advieslogboek en de proefportefeuille op `GEBLOKKEERD`. Elke koop gebeurt tegen de laatprijs met 0,25% kosten per kant en maximaal 2% risico per trade (de inleg krimpt bij een wijde stop). Zonder adviesniveaus gebruikt hij 0,9% stop en 5% doel. De kaart toont waarde, netto resultaat, rendement, afgeronde trades, winstpercentage, het gemiddelde netto per trade, de open posities met status `aanhouden`, de laatste actie en een vergelijking met de paperbot en contant geld. De minuutcontrole werkt de proef ook zonder open dashboard elke 15 minuten bij met dezelfde koop- en verkoopadviezen als de desk en verstuurt dan de koop- en verkoopmeldingen. Open REGIE-posities worden elke minuut op stop, doel en de 72-uurgrens gecontroleerd; mislukte meldingen blijven in een wachtrij voor een nieuwe poging. Zonder recente dashboardstand berekent REGIE het advies met dezelfde tien bots, consensus en adviesbouwer als de desk. De proef bewaart maximaal 100 trades en 60 acties in `crypto-kansen-ai:sources:v1:regie-portfolio`, leest of wijzigt het officiële papierregister niet en plaatst geen echte order; zonder blijvende opslag wordt hij niet bewaard.

REGIE plaatst geen echte order en wijzigt het officiële papierregister niet. Alleen de paperbot beslist over de officiële fictieve trade; bij actieve modus spiegelt de live-laag die papertrade, met het papierbot-aandeel toegepast op je vrije EUR-saldo (zie docs/LIVE-TRADING.md).
