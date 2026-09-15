# Crypto Kansen AI

Privédashboard en autonome paperbot voor Nicks proefweek met €5 fictief saldo. Dit project staat volledig los van andere projecten.

## Veiligheidsregels

- Alleen openbare marktdata; geen Bitvavo API-sleutel en geen echte orders.
- Zeven dagen paperhandel, daarna automatisch pauzeren en evalueren. Livehandel kan niet automatisch worden ingeschakeld.
- XRP en ONDO worden uitsluitend als bestaande posities gevolgd.
- ONDO wordt niet gebruikt voor kortetermijnhandel; XRP wordt niet als kortetermijnverkoop geadviseerd.
- Een kandidaat is pas een fictief koopsignaal na een vooraf gemelde koopzone, bevestigde activatie en netto risico-rendement van minimaal 1:2.
- De standaardweergave is een analyse of watchlist, geen koopopdracht.

## Databronnen

- CoinGecko voor marktbreedte, prijzen, volume en 24-uursverandering.
- Bitvavo voor verhandelbare EUR-markten en uitvoerbare EUR-midprijzen.
- Geen ongeverifieerde sociale-mediafeeds.

## Productie-instellingen

Koppel een Upstash Redis-database in Vercel en stel de cron- en loginwaarden daar als afgeschermde omgevingsvariabelen in. Een geopend dashboard voert direct en vervolgens iedere vijf minuten een beveiligde papercontrole uit; GitHub Actions roept dezelfde route aan als reserve. Zet dezelfde cronwaarde als GitHub Actions Secret. Alle schermen en API-routes vereisen eigenaar-authenticatie. Geen geheim staat in GitHub.

Na de eerste geslaagde croncontrole begint de proefweek. Stort nog geen geld en maak nog geen handels-API-sleutel aan.

## Controle

Gebruik npm test, npm run check en npm run monitor:code.
