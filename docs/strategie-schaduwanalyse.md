# Strategieën, kaarspatronen en tijdsblokken

In de achtergrondanalyse (voorheen de tab **Schaduwanalyse**) worden de huidige liquide kandidaten gemeten naast vijf vaste labels: trend, uitbraak, terugval in trend, terugkeer naar het gemiddelde en momentum. Een observatie kan meerdere labels of geen label krijgen. Alle meetpunten vormen de vergelijkingsbasis; uitkomsten zijn beschrijvend en geen bewijs dat een label het rendement veroorzaakt. Ook bearish patronen zijn observaties, geen verkoopopdrachten.

- Gebruik gesloten, aaneengesloten 5-minutenkoersen en de bestaande 15m/1u context; geen extra API-aanroep. De [Bitvavo-candlebron](https://docs.bitvavo.com/docs/rest-api/get-candlestick-data/) laat intervallen zonder transacties weg, dus een gat wordt niet opgevuld.
- Voor maximaal drie liquide kandidaten en maximaal één meetpunt per munt per twaalf uur: noteer de actuele laatprijs. Gebruik daarna een werkelijk ontvangen verse biedprijs binnen tien minuten van elk meetmoment (1, 4 en 24 uur). Ontbrekende metingen zijn geen nulrendement.
- Netto meetpunt = biedprijs gedeeld door oorspronkelijke laatprijs, inclusief 0,5% gesimuleerde kosten per kant. Geen daadwerkelijke transactie, vastgesteld tarief of aanname over extra slippage.
- Vier tijdsblokken in Europe/Amsterdam, inclusief zomertijd. Geen automatische beperkingen op basis van Forex- of beurstijden.
- Maximaal 120 recente observaties; download ruwe resultaten via Schaduwanalyse voor een langere meetperiode. Bekijk bij beoordeling ook samplegrootte en gemiste metingen; rangschik niet op uitschieters of één week.
- Geen extra brokers of abonnementen. De bestaande bronnen voor marktdata en nieuws blijven staan. Geen wijzigingen aan de koopregels, uitstapregels, het saldo of de historie.
