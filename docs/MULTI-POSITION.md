# Meerdere posities binnen één totaalrisico (onderzoek en proefvariant)

Adviespunt 11 vraagt niet om meerdere posities direct aan te zetten, maar om te onderzoeken of twee of drie kleine posities tegelijk beter zijn dan één grote positie, met een vaste grens voor het totale risico. De conclusie van dit onderzoek is: **nu niet inschakelen; eerst meten**. De paperbot en de live-laag blijven daarom één positie tegelijk aanhouden.

Sinds deze uitbreiding loopt er wel een volledig gescheiden, alleen-lezen papieren proefvariant (`lib/multi-position-trial.js`, fictief €50, geen orders). Die gebruikt dezelfde instapregels en kosten (0,25% per kant/stap), houdt maximaal drie posities tegelijk aan, verdeelt het saldo over drie slots, begrenst 1% stoprisico per positie en 2% totaal en stopt met nieuwe instappen zodra het risicobudget op is. Een munt die in dezelfde scan sloot, wordt niet direct opnieuw gekocht. De officiële paperbot en de live-laag blijven ongewijzigd één positie aanhouden.

## Waarom nu één positie

- De paperbot is bewezen op één positie: één koopzone, één harde stop, één doel en een 72-uurslimiet. Elke uitbreiding naar meerdere posities raakt de papermotor, de proefportfolio's, de botreview, de noodstop, de live-spiegeling en de orderherstelcontrole tegelijk.
- De papierresultaten zijn nog niet positief genoeg om een complexere strategie op te baseren. Eerst moet blijken dat de bestaande aanpak na kosten waarde toevoegt.
- Met de vrije inzet kan één positie al bijna het hele saldo gebruiken. Twee of drie posities verdelen dat bedrag, maar verhogen ook de kans op meerdere verliezen tegelijk en op extra spread- en transactiekosten.

## Wat meerdere posities zouden vragen

- **Totaalrisico:** een vaste grens voor de som van het stopverlies van alle open posities, bijvoorbeeld maximaal 2% van het saldo, en per positie maximaal 1%.
- **Aantal en spreiding:** maximaal drie posities, één positie per munt en geen twee munten die sterk samen bewegen.
- **Kosten en spread:** elke extra positie betaalt 0,25% per kant en de spread. Kleinere inzet maakt die kosten relatief zwaarder.
- **Uitvoering:** de papermotor moet meerdere posities en koopzones kunnen bijhouden. De live-laag moet meerdere echte orders, gedeeltelijke vullingen en herstel na een herstart aankunnen, met één noodstop voor het geheel.
- **Overzicht:** RISK, EXIT, de meldingen en de proefportfolio's moeten het totale risico tonen, niet alleen per positie.

## Meetplan met bestaande gegevens

De bestaande proefportfolio's en de paperbot leveren al de bouwstenen: afgesloten trades met entry, exit, kosten, spread, marktregime en het resultaat na kosten. Voor een eerlijke vergelijking is een aparte proefvariant nodig die dezelfde instapregels gebruikt, maar maximaal drie posities tegelijk aanhoudt met een totaalrisico van 2%.

Voorgestelde meting, vooraf vastgelegd:

1. Laat de bestaande paperbot en proefportfolio's ongewijzigd doorlopen als nulmeting.
2. Laat één aparte proefvariant met meerdere posities dezelfde paperregels volgen: dezelfde kosten (0,25% per kant), dezelfde stop- en doelregels, maximaal drie posities en een totaalrisicogrens van 2% (1% per positie). Deze variant staat volledig los van het officiële papierregister en van echte orders.
3. Meet per variant het gemiddelde netto resultaat per afgesloten trade, de 95%-band daarvan, de grootste daling, het aantal trades en het resultaat per marktregime.
4. Vergelijk met de paperbot en met contant geld (€50, geen trades).

## Beslisgrens

Meerdere posities worden pas overwogen als aan alle voorwaarden is voldaan:

- minstens 30 afgesloten trades in de meerdere-positiesvariant;
- de onderkant van de 95%-band van het gemiddelde netto resultaat per trade ligt boven €0;
- het gemiddelde netto resultaat per trade is niet slechter dan dat van de paperbot;
- de grootste daling is niet groter dan die van de paperbot;
- de uitvoering en de noodstop voor meerdere posities zijn getest zonder dubbele orders of onbeveiligde posities.

Zolang deze gegevens ontbreken, blijft de paperbot bij één positie. De proefvariant staat in het dashboard onder Inzichten bij de experimentele proefvarianten en wordt bijgewerkt door de minuutcontrole. De REGIE-proefportefeuille (`lib/regie-portfolio.js`) is een aparte fictieve oefenportefeuille met maximaal drie posities, 0,25% per kant, stop, doel en 72 uur. Hij staat los van het officiële papierregister.

## Gespreid winstnemen als volgende proefvariant

Naast meerdere posities loopt een tweede gescheiden papieren proefvariant voor gespreide winstneming (`lib/scale-out-trial.js`): dezelfde instapregels en kosten als de paperbot, maar bij +2,5% wordt de helft verkocht en verplaatst de stop naar de instap; de rest loopt tot +5%, trendbreuk of 72 uur. De officiële paperbot en de live-laag verkopen nog steeds in één keer. De variant wordt pas overwogen na minstens 30 afgesloten trades, een onderkant van de 95%-band boven €0 en een gemiddeld netto resultaat dat niet slechter is dan de paperbot. Het dashboard toont de variant onder Inzichten bij de proefvarianten.
