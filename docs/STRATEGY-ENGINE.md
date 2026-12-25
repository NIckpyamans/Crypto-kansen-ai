# Strategie-onderzoek (100.000 configuraties)

De engine in `lib/strategy-engine.js` volgt het boek *100,000 Trading Strategies with Jev* (Arwaz Az, september 2026). Het is een **onderzoeksengine**, geen nieuwe handelsregel: hij backtest duizenden configuraties op openbare kaarsen, filtert ze met harde wiskunde en toont welke kandidaten de validatie overleven. De engine plaatst nooit orders en wijzigt het fictieve €50-register niet.

## Wat is overgenomen uit het boek

- **Zoekruimte**: 10 instapfamilies (EMA-cross, SMA-cross, RSI-omkering, Bollinger-terugkeer, Donchian-uitbraak, prijsuitbraak, VWAP-afwijking, momentum, MA-pullback, ATR-uitbraak) × 5 uitstapfamilies (vaste winstneming/stop, ATR-stop, trailing stop, MA-uitstap, tijdsuitstap) × 5 timeframes (5m, 15m, 30m, 1h, 4h) × 4 stops (0,5–2,0%) × 5 positiegroottes × 5 filters.
- **Rekenfout in het boek**: het boek schrijft 10 × 5 × 5 × 4 × 5 × 5 = 250.000, maar de uitkomst is 25.000. Daarom voegt de engine vijf parametervarianten per instapfamilie toe (factoren 0,7 / 0,85 / 1 / 1,2 / 1,4). Dat geeft 122.500 geldige configuraties; na sortering op `sha256` van de configuratie nemen we de eerste 100.000. Zo blijft de kop van het boek kloppen zonder nieuwe families te verzinnen.
- **Ongeldige combinaties**: VWAP-afwijking op 4h vervalt, en volume-regels vervallen als volume niet betrouwbaar is.
- **Backtest**: long-only, één positie tegelijk. Instap op de slotkoers van de signaalkaars met slippage, daarna stop of koersdoel binnen de kaars. Als stop én doel in dezelfde kaars passen, wint de stop (conservatief). Kosten 0,05% per kant en 0,02% slippage bij het realistische model; drie zwaardere kostenscenario's (conservatief, stress, nul) staan ernaast.
- **Harde filters**: minstens 200 trades in de steekproef, drawdown hooguit 20%, winstfactor minstens 1,20, positieve verwachte opbrengst per trade.
- **Volgorde van validatie**: 60% ontwikkelen, 20% valideren, 20% buiten de steekproef. Finalisten krijgen een kostensstress, parametergevoeligheid (buurwaarden ±10%), walk-forward in drie vensters en een Monte Carlo van 5.000 herordeningen (seed 42).
- **Gate**: `KEEP` alleen als alle cijfers kloppen, inclusief positief resultaat buiten de steekproef, kostensstress en stabiele parametergevoeligheid. `REVIEW` bij twijfel (bijvoorbeeld alleen parameterfragiliteit of een strategie die omklapt bij meer slippage of een latere instap). `REJECT` bij elke mislukte numerieke check. Een `KEEP` kan een mislukte check nooit overschrijven.
- **Robuustheid** (uit de prop-firm-, Bank Nifty- en Real Roadmap-gidsen): voor elke finalist draait de engine zes controles waarbij één aanname verandert: slippage ×1,5, slippage ×2, instap één kaars later, instap twee kaarsen later, vullen op de **open van de volgende kaars** en het weglaten van de **beste 5% trades**. Blijft een van die varianten niet positief, dan wordt een `KEEP` een `REVIEW` met reden `FRAGILE_UNDER_SLIPPAGE_OR_DELAY`.
- **Datavalidatie** (Real Roadmap, `lib/data-validation.js`): voor elke reeks een rapport met fouten (dubbele of ongesorteerde tijdstempels, niet-eindige getallen, niet-positieve prijzen, onmogelijke high/low, negatief volume) en waarschuwingen (beweging van meer dan 25% in één kaars, tien gelijke sluitkoersen op rij). Nooit stil repareren: een reeks met fouten wordt overgeslagen, het rapport staat in `dataValidation`.
- **Wilson-interval**: elke winstkans in het rapport krijgt een 95%-interval; 54 trades zeggen weinig, zoals de Forex-gids laat zien.
- **Bootstrap-Monte Carlo** (Real Roadmap): naast herschudden ook 5.000 keer trekken met teruglegging. Het rapport toont p05/p50/p95 eindvermogen, de 95e-percentiel drawdown, de langste verliesreeks en de kans op eindigen onder het startkapitaal. Een `KEEP` eist p05 boven start; een drawdown boven de limiet maakt er `REVIEW` (`HIGH_BOOTSTRAP_DRAWDOWN`) van.
- **Regimesplit** (Real Roadmap): elk resultaat wordt gesplitst naar trend (slot boven of onder EMA200) en volatiliteit (expanderend percentiel, minstens 120 eerdere waarden), met alleen data uit het verleden.

## Wat bewust niet is overgenomen

- **De AI-laag (Jev/TypeSafe of Anthropic) wordt niet aangeroepen.** Het boek gebruikt die alleen om de kleine finalistenlijst te routeren; de deterministische gate doet hier hetzelfde werk. Er is dus geen extra API-sleutel of kostenpost. Wie de AI-laag later wil, kan de finalistenlijst uit het rapport aanbieden; de uitkomst mag nooit een mislukte numerieke check overrulen.
- **Geen koppeling aan orders.** Een `KEEP` is een onderzoeksuitkomst, geen koopsignaal. De paperbot blijft de enige beslisser. Voordat een finalist ooit iets mag doen, gelden de live-gate en paperfase uit het boek en de bestaande regels in `docs/LIVE-TRADING.md`.
- **Parameterkeuzes**: het boek noemt alleen EMA 10/50, ATR 14/2 en RSI-filter 45–70. De overige families gebruiken één vaste, hierboven beschreven set; de parametervarianten dekken de gevoeligheid rond die set.

## Draaien

```bash
npm run research                                    # BTC, ETH, SOL × 15m, 1h, 4h; ongeveer 80 seconden
node scripts/strategy-research.mjs --symbols BTC --timeframes 1h --limit 100000
```

Het script haalt alleen openbare Bitvavo-kaarsen op (geen sleutels), slaat XRP en ONDO over en schrijft `research/strategy-report.json`. De laatste run loopt op de achtergrond mee in de analyses (de vroegere tab Schaduwanalyse staat niet meer in de navigatie); dezelfde gegevens staan op het afgeschermde `GET /api/strategy`.

## Wat uit de latere boeken niet is overgenomen

De OpenTerminalUI-, OpenBB- en NautilusTrader-gidsen draaien op een Python/React-stack (FastAPI, pandas, Rust-kern) en India-securities; die passen niet bij deze zero-dependency Node-app op Vercel. De ideeën die wel passen (provenance, sanity-checks op kleine aantallen, het dashboard toont en beslist niet) zitten al in de engine: elk rapport noemt bron en instellingen, de filters eisen 200 trades en de gate overschrijft nooit een mislukte check. De AI-lagen (Jev/TypeSafe, Claude, Grok) blijven buiten de app: geen sleutel, geen kosten, en de deterministische gate doet hetzelfde sorteerwerk.

## Uitkomst van de eerste run (21 december 2026)

100.000 kandidaten op BTC, ETH en SOL: 1.177 haalden de filters in de steekproef, 30 finalisten bleven over na ontdubbeling, en **geen enkele kreeg KEEP**. Alle finalisten hadden een negatief resultaat buiten de steekproef. Dat is de les van het boek: de meeste historische winnaars zijn ruis. het rapport staat in `research/strategy-report.json`.

## Tweede ronde: vijf boeken (21 december 2026)

Uit *The Hidden Math Behind Algo Trading*, *Gold Algo Trading: Two Case Studies*, *Build J.A.R.V.I.S. for Algo Trading*, *Find New Trading Strategies for Free (ML)* en *GitHub Quant Trading Starter Guide* is overgenomen wat meetbaar helpt:

- **R-meetkunde** (`lib/hidden-math.js`): elke trade krijgt zijn risico in euro (omvang × stopafstand) en zijn resultaat in R. `rAudit` geeft verwachting in R, gemiddelde winst en verlies in R, kosten in R, break-even winstkans (met kosten), t-statistiek, benodigde trades voor deze edge, langste verliesreeks, instortingscoëfficiënt θ, het kussen voor 1% instortingskans (in R) en de Kelly-fractie. De Wilson- en bootstrap-methoden staan ernaast.
- **Geluksgrens en zekerheid**: per finalist staan de jaarlijkse Sharpe, de PSR (kans dat de echte Sharpe boven nul ligt) en de DSR (Sharpe gecorrigeerd voor het aantal pogingen). Het experimentjournaal (`lib/experiments.js`, `research/experiments.json`) telt alle tests over runs heen op; de geluksgrens √(2 ln N) stijgt daarmee. Een finalist onder de grens krijgt `REVIEW` met reden `BELOW_LUCK_BAR`.
- **Buy-and-hold-vergelijking**: elke finalist toont het resultaat buiten de steekproef naast kopen-en-vasthouden over hetzelfde venster (`benchmark`).
- **Gaps**: een stop of koersdoel dat door de opening van een kaars heen schiet, vult op de open, niet op het betere stopprijs (Gold case studies). Dit is conservatiever dan voorheen.
- **Verwachting in mensentaal**: het rapport noemt per reeks gemiddelde winst, gemiddeld verlies, opbrengstverhouding en break-even winstkans naast de winstkans. Winstkans alleen is decoratie.
- **Webhook**: onbekende velden worden geweigerd (`unknown_field`), en de inbox is een hash-keten met `verifyInbox` (zie `docs/SIGNALS.md`).

Niet overgenomen: de Python/ML-stack (Qlib, FinRL, TensorTrade, scikit-learn), Colab, de aandelen- en goudmarkten en de VectorBT/Backtrader/LEAN/Nautilus-code. De lessen daarvan zitten wel in de engine: varianten tellen, uitkomst buiten de steekproef, kosten Stress, buy-and-hold als lat en een experimentlog. De AI-planner uit het JARVIS-boek is niet gebouwd: het boek zelf zet geen model aan en de deterministische gate doet het sorteerwerk. De volledige risicochecklijst per order (twaalf checks in vaste volgorde met fuzz-test) is nog niet gebouwd; de bestaande live-gates en `lib/risk-rules.js` blijven de grens.

## Derde ronde: Strategy Research Engine, Self-Improving Bot en AI Quant Research Pipeline (21 december 2026)

Uit *The Strategy Research Engine*, *The Ultimate Self-Improving Trading Bot* en *Build an AI Quant Research Pipeline* is het onderzoeksproces strenger gemaakt:

- **Geluksgrens met veiligheidsmarge en datalengte**: `luckThreshold(N, T) = (√(2 ln N) + 2) / √T` (`lib/hidden-math.js`), met N de proefteller uit het journaal en T de jaren data van de reeks. Meer pogingen verhogen de lat, meer data verlaagt hem. De oude grens zonder marge staat nog in het journaal naar de UI toont de marge-loze waarde.
- **Sturen alleen op ontwikkeldata**: de rangschikking `researchScore` gebruikt alleen de steekproef; het validatierendement wordt getoond maar telt niet mee. Zo wordt validatie geen deel van de zoektocht.
- **Holdout-kluis, één blik per strategie** (`research/holdout.json`, `lib/experiments.js`): de eerste keer dat een strategie op het laatste deel van de data wordt getoetst, worden de cijfers vastgelegd onder `munt:timeframe:strategie-id`. Latere runs hergebruiken die cijfers (`holdout.look: "reused"`) en kijken niet opnieuw. De sleutel bevat de munt, want dezelfde regels op BTC en ETH zijn twee verschillende toetsen.
- **Gate-hash en code-pin**: `POLICY_HASH` (sha256 van de drempels) staat in het rapport en het journaal. `research/harness.lock` bevat de sha256 van engine, wiskunde, journaalcode, regelkaart en script; een wijziging wordt gemeld als `harness.changed`. Het journaal krijgt een `fingerprint` over alle rijen.
- **Fill-jitter-controle** (`fragility`): vijf kleine verstoringen van de vulprijs (−5 tot +5 bp); minstens vier moeten positief blijven, anders `REVIEW` met `FRAGILE_FILL_JITTER`.
- **Look-ahead-nudge**: één kaars wordt 5% duurder gemaakt; alle trades die daarvoor al gesloten waren moeten identiek blijven. Zo niet, dan `REJECT` met `LOOKAHEAD_DETECTED`.
- **Regelkaart** (`lib/rule-card.js`): `validateCard` weigert vage woorden ("strong", "oversold"), regels zonder getal, ontbrekende sizing, vullen op dezelfde kaars, onbekende velden en parameters buiten hun bereik. `cardFromConfig` maakt zo'n kaart voor elke engine-configuratie; een ongeldige kaart geeft `REVIEW` (`RULE_CARD_INVALID`).
- **Turnover en Sortino**: elke finalist toont trades per jaar (`turnoverPerYear`) en Sortino naast Sharpe.
- **Onderzoekssandbox**: het script weigert te starten als `BITVAVO_API_KEY`, `BITVAVO_API_SECRET` of `LIVE_TRADING_ENABLED` in de omgeving zichtbaar zijn.
- **Bronboeken (`Arwaz-Az` brochures)**: alleen marketingmateriaal (diensten en een training van de auteur), geen handelsregels; niets overgenomen.

Niet overgenomen uit deze ronde: de AI-onderzoeksagent en Qlib/scikit-learn/LightGBM-pipeline (betaalde AI en Python-stack horen niet bij deze zero-dependency Node-app; de lessen over point-in-time data, chronologische splits, next-open-vulling, kosten per turnover en een benchmark zitten al in de engine), en een order-toestandsmachine met brokerreconciliatie (Bitvavo market-orders vullen direct en de live-laag heeft nog nooit met echt geld gedraaid; de bestaande live-gates blijven de grens).

## Tests

`test/rule-card.test.js` controleert de regelkaart (elke engine-familie geldig; vage tekst, zelfde-kaars-vulling en onbekende velden geweigerd). `test/hidden-math.test.js` controleert de formules (break-even, benodigde trades, θ en kussen, PSR/DSR, geluksgrens), gap-vulling, R-registratie per trade, de buy-and-hold-vergelijking en het experimentjournaal.
`test/strategy-engine.test.js` controleert de zoekruimte (100.000 deterministisch, geen ongeldige combinaties), blik-vooruit-bias (een latere kaars verandert geen eerdere trade), kosten en slippage, de metrics, filters, score, walk-forward, parametergevoeligheid, Monte Carlo en de gate.
