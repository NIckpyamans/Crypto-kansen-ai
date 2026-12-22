# AI-bots, samenwerking en handelsadvies

Het dashboard heeft drie alleen-lezen tabbladen bovenop de AI-desk. Alle drie gebruiken dezelfde live data uit `GET /api/desk` (tien bots, marktdata, orderboek, papierregister en journaal). Geen van deze tabbladen plaatst een order of wijzigt het papierregister. De paperbot blijft de enige beslisser.

## 1. AI-bots

Het tabblad **AI-bots** toont alle tien bots (CHIEF, SCOUT, RUG, WHALE, SNIPER, RISK, EXIT, SHILL, SIGNAL en JOURNAL) als kaarten. Per bot zie je rol, karakter, status, oordeel, de volledige kop, samenvatting, alle bevindingen, vervolgstappen, teamindeling, munt, laatste onderzoektijd en hoeveel regels de bot in het journaal heeft (totaal en in de laatste 24 uur).

Boven de kaarten staan twee grafieken:

- **Stemming van de tien bots**: een gestapelde balk met steun, bezwaar, let op en wacht, plus de gezamenlijke conclusie.
- **Activiteit per bot**: horizontale balken met het aantal journaalregels per bot. Het journaal legt alleen echte beslissingswijzigingen vast, niet elke prijstik.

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

**REGIE** is de alleen-lezen handelsadviseur. REGIE trekt alle informatie van de tien bots, het orderboek, de marktdata en het papierregister naar zich toe en maakt twee lijsten: **koopadviezen** en **verkoopadviezen**.

- **Koopadvies** voor de gekozen markt: `KOOP` bij een bevestigde setup zonder blokkade, `KOOPKANDIDAAT` als SCOUT een kans ziet maar bevestiging mist, `GEBLOKKEERD` bij een RISK-veto of gebroken signaalketen en anders `WACHT`. Kandidaten uit het SCOUT-onderzoek buiten de gekozen markt krijgen alleen `KOOPKANDIDAAT` of `VOLGEN`, met de eerlijke vermelding dat de volledige tiende-botcontrole nog niet is gedaan.
- **Verkoopadvies** voor een open positie: `VERKOOP` als de stop of het doel geraakt is (EXIT of de biedprijs tegen stop/doel), `AANHOUDEN` zolang EXIT de positie normaal bewaakt en `WACHT` zonder verse biedprijs. Zonder open positie is er geen verkoopadvies.
- Per advies zie je advieskracht (0–100), overeenstemming (aandeel actieve stemmen dat dezelfde kant op wijst), instap/koopzone, stop, doel, herkomst van de niveaus (paperbot-koopzone, paperbot-positie of indicatief), reden, samenvatting, open resultaat en de bijdragen van de betrokken bots.
- De **adviesgeschiedenis** staat in een grafiek en een lijst. De geschiedenis staat in `crypto-kansen-ai:sources:v1:agent-advice` (maximaal 60 punten, 7 dagen). Een nieuw punt komt alleen bij een andere uitkomst of bij een duidelijk andere score na de cooldown van 10 minuten, zodat een prijstik geen nieuw advies lijkt.
- Onderaan staat de invoer van alle tien bots: hun bijdrage (steunt, bezwaar, let op of wacht), status, oordeel, munt en wat ze zien.

REGIE plaatst nooit een order en wijzigt het papierregister niet. Alleen de paperbot beslist en voert de fictieve trade uit; bij actieve modus spiegelt de live-laag die papertrade, met het papierbot-aandeel toegepast op je vrije EUR-saldo (zie docs/LIVE-TRADING.md).
