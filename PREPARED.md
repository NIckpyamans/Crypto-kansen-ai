# Voorbereide handelsbot

## Starten
Node 22 vereist. Geen npm-pakketten nodig.
Voer `npm test` uit en vervolgens `npm start`. Open http://127.0.0.1:3000.
De server bindt uitsluitend lokaal. Een productieomgeving vereist authenticatie,
HTTPS en een blijvend volume voor PAPER_DB. SQLite hoort niet op Vercels tijdelijke schijf.

## Beschikbaar
Dashboard met openbare CoinGecko/Bitvavo analyse; alleen watchlist.
Fictieve handelskern met €50 beginsaldo, dynamische muntselectie (CoinGecko top250 × Bitvavo EUR),
publicatie vóór activatie, kostenmodel 0,25% per kant, maximaal 2% risico per trade, netto R:R >=2
en een positieve netto doelopbrengst. Eén positie tegelijk; stop/doel/trendbreuk/72 uur; actuele
biedprijs bij uitstap. Er worden geen historische trades verzonnen.

## Nog niet actief
De paperkern draait in productie op Vercel met Upstash Redis en een beveiligde minuutplanner.
De reservekopie, berichtgeving, vergrendeling en paperproef lopen mee; echte orders staan standaard uit.
De REGIE-proefportefeuille en de proefportfolio's leren apart van het officiële papierregister;
de officiële paperbotregels wijzigen niet automatisch. De kwaliteitscontrole is een statische
codecontrole, geen onafhankelijke AI-review of garantie.

## Activering later
GitHub: eigen privérepository crypto-kansen-ai. Vercel: apart dashboardproject.
Doorlopende worker op eigen hosting met blijvende database; kosten vooraf vastleggen.
Telegram of andere gekozen notificatiedienst aansluiten en aflevering testen.
Echte handel alleen na apart expliciet akkoord, een geslaagde evaluatie, getest orderbeheer en handels-API zonder opnamerechten.
XRP en ONDO blijven uitgesloten. Geen brokeraccount voor goud of CFD's nodig.
