# Strategie-onderzoek (100.000 configuraties)

De engine in `lib/strategy-engine.js` volgt het boek *100,000 Trading Strategies with Jev* (Arwaz Az, september 2026). Het is een **onderzoeksengine**, geen nieuwe handelsregel: hij backtest duizenden configuraties op openbare kaarsen, filtert ze met harde wiskunde en toont welke kandidaten de validatie overleven. De engine plaatst nooit orders en wijzigt het fictieve €5-register niet.

## Wat is overgenomen uit het boek

- **Zoekruimte**: 10 instapfamilies (EMA-cross, SMA-cross, RSI-omkering, Bollinger-terugkeer, Donchian-uitbraak, prijsuitbraak, VWAP-afwijking, momentum, MA-pullback, ATR-uitbraak) × 5 uitstapfamilies (vaste winstneming/stop, ATR-stop, trailing stop, MA-uitstap, tijdsuitstap) × 5 timeframes (5m, 15m, 30m, 1h, 4h) × 4 stops (0,5–2,0%) × 5 positiegroottes × 5 filters.
- **Rekenfout in het boek**: het boek schrijft 10 × 5 × 5 × 4 × 5 × 5 = 250.000, maar de uitkomst is 25.000. Daarom voegt de engine vijf parametervarianten per instapfamilie toe (factoren 0,7 / 0,85 / 1 / 1,2 / 1,4). Dat geeft 122.500 geldige configuraties; na sortering op `sha256` van de configuratie nemen we de eerste 100.000. Zo blijft de kop van het boek kloppen zonder nieuwe families te verzinnen.
- **Ongeldige combinaties**: VWAP-afwijking op 4h vervalt, en volume-regels vervallen als volume niet betrouwbaar is.
- **Backtest**: long-only, één positie tegelijk. Instap op de slotkoers van de signaalkaars met slippage, daarna stop of koersdoel binnen de kaars. Als stop én doel in dezelfde kaars passen, wint de stop (conservatief). Kosten 0,05% per kant en 0,02% slippage bij het realistische model; drie zwaardere kostenscenario's (conservatief, stress, nul) staan ernaast.
- **Harde filters**: minstens 200 trades in de steekproef, drawdown hooguit 20%, winstfactor minstens 1,20, positieve verwachte opbrengst per trade.
- **Volgorde van validatie**: 60% ontwikkelen, 20% valideren, 20% buiten de steekproef. Finalisten krijgen een kostensstress, parametergevoeligheid (buurwaarden ±10%), walk-forward in drie vensters en een Monte Carlo van 5.000 herordeningen (seed 42).
- **Gate**: `KEEP` alleen als alle cijfers kloppen, inclusief positief resultaat buiten de steekproef, kostensstress en stabiele parametergevoeligheid. `REVIEW` bij twijfel (bijvoorbeeld alleen parameterfragiliteit of een strategie die omklapt bij meer slippage of een latere instap). `REJECT` bij elke mislukte numerieke check. Een `KEEP` kan een mislukte check nooit overschrijven.
- **Robuustheid** (uit de prop-firm- en Bank Nifty-gidsen): voor elke finalist draait de engine vier controles waarbij één aanname verandert: slippage ×1,5, slippage ×2, instap één kaars later en instap twee kaarsen later. Blijft een van die varianten niet positief, dan wordt een `KEEP` een `REVIEW` met reden `FRAGILE_UNDER_SLIPPAGE_OR_DELAY`.

## Wat bewust niet is overgenomen

- **De AI-laag (Jev/TypeSafe of Anthropic) wordt niet aangeroepen.** Het boek gebruikt die alleen om de kleine finalistenlijst te routeren; de deterministische gate doet hier hetzelfde werk. Er is dus geen extra API-sleutel of kostenpost. Wie de AI-laag later wil, kan de finalistenlijst uit het rapport aanbieden; de uitkomst mag nooit een mislukte numerieke check overrulen.
- **Geen koppeling aan orders.** Een `KEEP` is een onderzoeksuitkomst, geen koopsignaal. De paperbot blijft de enige beslisser. Voordat een finalist ooit iets mag doen, gelden de live-gate en paperfase uit het boek en de bestaande regels in `docs/LIVE-TRADING.md`.
- **Parameterkeuzes**: het boek noemt alleen EMA 10/50, ATR 14/2 en RSI-filter 45–70. De overige families gebruiken één vaste, hierboven beschreven set; de parametervarianten dekken de gevoeligheid rond die set.

## Draaien

```bash
npm run research                                    # BTC, ETH, SOL × 15m, 1h, 4h; ongeveer 80 seconden
node scripts/strategy-research.mjs --symbols BTC --timeframes 1h --limit 100000
```

Het script haalt alleen openbare Bitvavo-kaarsen op (geen sleutels), slaat XRP en ONDO over en schrijft `research/strategy-report.json`. Het dashboard toont de laatste run onder **Schaduwanalyse → Strategie-onderzoek**; dezelfde gegevens staan op het afgeschermde `GET /api/strategy`.

## Uitkomst van de eerste run (21 december 2026)

100.000 kandidaten op BTC, ETH en SOL: 1.177 haalden de filters in de steekproef, 30 finalisten bleven over na ontdubbeling, en **geen enkele kreeg KEEP**. Alle finalisten hadden een negatief resultaat buiten de steekproef. Dat is de les van het boek: de meeste historische winnaars zijn ruis. het rapport staat in `research/strategy-report.json`.

## Tests

`test/strategy-engine.test.js` controleert de zoekruimte (100.000 deterministisch, geen ongeldige combinaties), blik-vooruit-bias (een latere kaars verandert geen eerdere trade), kosten en slippage, de metrics, filters, score, walk-forward, parametergevoeligheid, Monte Carlo en de gate.
