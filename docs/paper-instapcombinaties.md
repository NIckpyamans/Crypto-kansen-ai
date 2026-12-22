# Instapfilter voor fictieve transacties

Op de bestaande instapregels komt een extra filter. Een kandidaat die eerder
werd afgewezen, wordt niet door het nieuwe filter toegelaten.

- Uitbraak: een gesloten 5m-kaars minstens 0,1% boven de hoogste koers van
  de vorige 20 gesloten kaarsen, op minimaal 1,5 maal het gemiddelde volume
  daarvan. Biedprijs houdt boven het niveau, laatprijs maximaal 1,2% erboven.
- Terugtest: na een recente uitbraak met dat volume geen slot terug onder het
  uitbraakniveau; de koers test de voormalige weerstand en de herstelkaars
  sluit positief. Bied- en laatprijs houden dezelfde grenzen aan.
- Wachten/overslaan bij onder meer valse uitbraken, mislukte retest, gaten in
  5m-data, verouderde quote, tegenstrijdige 1u-trend, verticale piek of brede
  spread (maximaal 0,25% tussen bied en laat voor de instap). De bestaande
  4u/1d-steun, 5m/15m-eisen, cash-, kosten- en risicocontroles blijven staan.
  De paperbot rekent met 0,25% Bitvavo-kosten per kant (marktorder, instaptarief).
  Ook het indicatieve nettoresultaat bij het huidige doel wordt op de werkelijke
  fictieve inzet na spread/kosten getoetst.
- Bij nieuwe openstaande fictieve koopsignalen moet het uitbraakniveau blijven
  houden. Ontbrekende data stelt een boeking uit. Een bestaand signaal van
  vóór de uitrol blijft onder de oorspronkelijke regels. Uitstappen, harde
  stop en echt-handelen-uit worden niet gewijzigd.
- Andere patronen blijven observaties in Schaduwanalyse, geen koop- of
  verkooptrigger. De twee nieuwe onderzoeksgroepen vergelijken uitsluitend
  kandidaten die de eerdere marktfilters haalden, met later binnengekomen
  Bitvavo-biedprijzen. Overlap, quote-uitval en kleine steekproeven kunnen
  vertekenen; dit is geen volledig gesimuleerd rendement van twee bots.
