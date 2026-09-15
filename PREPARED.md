# Voorbereide handelsbot

## Starten
Node 22 vereist. Geen npm-pakketten nodig.
Voer `npm test` uit en vervolgens `npm start`. Open http://127.0.0.1:3000.
De server bindt uitsluitend lokaal. Een productieomgeving vereist authenticatie,
HTTPS en een blijvend volume voor PAPER_DB. SQLite hoort niet op Vercels tijdelijke schijf.

## Beschikbaar
Dashboard met openbare CoinGecko/Bitvavo analyse; alleen watchlist.
Fictieve handelskern met €5 beginsaldo, vaste muntselectie, publicatie vóór activatie,
kostenmodel 0,5% per kant, maximaal €0,10 gepland risico, netto R:R >=2 en >=€0,10 doelopbrengst.
Eén positie tegelijk; stop/doel/trendbreuk/72 uur; actuele biedprijs bij uitstap.
SQLite-nulmeting en JSON-export. Er worden geen historische trades verzonnen.

## Nog niet actief
De paperkern is verbonden met een beveiligde controle iedere vijf minuten via GitHub Actions, maar wordt pas actief wanneer
Upstash-opslag en `CRON_SECRET` in Vercel zijn ingesteld. Geen pushmeldingen of echte orders.
Nog vereist voor productie: atomische vergrendeling bij overlappende workers, nieuwscontrole,
notificatie-outbox met herlevering en meer dan één week paperresultaten.
Tweewekelijkse bijstortingen zijn nog niet automatisch geboekt.
De bestaande technische voorselectie gebruikt vereenvoudigde retestdetectie en mag geen orders activeren.
De kwaliteitscontrole is een statische codecontrole, geen onafhankelijke AI-review of garantie.

## Activering later
GitHub: eigen privérepository crypto-kansen-ai. Vercel: apart dashboardproject.
Doorlopende worker op eigen hosting met blijvende database; kosten vooraf vastleggen.
Telegram of andere gekozen notificatiedienst aansluiten en aflevering testen.
Echte handel alleen na apart expliciet akkoord, een geslaagde evaluatie, getest orderbeheer en handels-API zonder opnamerechten.
XRP en ONDO blijven uitgesloten. Geen brokeraccount voor goud of CFD's nodig.
