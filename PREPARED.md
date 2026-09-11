# Voorbereide handelsbot

## Starten
Node 24 vereist voor de zelfstandige SQLite-server. Geen npm-pakketten nodig.
Voer `npm test` uit en vervolgens `npm start`. Open http://127.0.0.1:3000.
De server bindt uitsluitend lokaal. Een productieomgeving vereist authenticatie,
HTTPS en een blijvend volume voor PAPER_DB. SQLite hoort niet op Vercels tijdelijke schijf.

## Beschikbaar
Dashboard met openbare CoinGecko/Bitvavo analyse; alleen watchlist.
Fictieve handelskern met vaste muntselectie, publicatie vóór activatie,
kostenmodel 0,5% per kant, 2% gepland risico, netto R:R >=2 en >=0,50 euro doelopbrengst.
Eén positie tegelijk; stop/doel/trendbreuk/72 uur; actuele biedprijs bij uitstap.
SQLite-nulmeting en JSON-export. Er worden geen historische trades verzonnen.

## Nog niet actief
De handelskern is getest maar nog niet verbonden met automatische signaalpublicatie.
Geen achtergrondworker, pushmeldingen of echte orders. De server biedt bewust alleen leesroutes.
Nog vereist: bevestigde signaalpublicatie met bezorgbewijs, atomische transacties rond worker-updates,
marktdata-tijdstempels en gesloten candle-validatie, actuele spread/orderboekcontrole,
nieuwscontrole, notificatie-outbox met herlevering, gebruikersauthenticatie en hosting.
Tweewekelijkse bijstortingen zijn nog niet automatisch geboekt.
De bestaande technische voorselectie gebruikt vereenvoudigde retestdetectie en mag geen orders activeren.
De kwaliteitscontrole is een statische codecontrole, geen onafhankelijke AI-review of garantie.

## Activering later
GitHub: eigen privérepository crypto-kansen-ai. Vercel: apart dashboardproject.
Doorlopende worker op eigen hosting met blijvende database; kosten vooraf vastleggen.
Telegram of andere gekozen notificatiedienst aansluiten en aflevering testen.
Echte handel alleen na apart expliciet akkoord, getest orderbeheer en handels-API zonder opnamerechten.
XRP en ONDO blijven uitgesloten. Geen brokeraccount voor goud of CFD's nodig.
