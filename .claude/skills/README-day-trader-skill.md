# day-trader-skill (derde partij)

Gekopieerd van https://github.com/Jakeschincariol/day-trader-skill (MIT, v2.0.0,
commit `3d0f4ef`), geïnstalleerd op 8 december 2026
volgens de project-lokale installatie uit de README van het pakket.

Elf Claude-skills met Python-tools voor Amerikaanse aandelen (Yahoo Finance, SEC
EDGAR, Nasdaq Trader, House Clerk). Ze staan volledig los van de crypto-paperbot in
dit project: geen gedeelde data, geen orders, geen sleutels. Uitvoeren vanaf de
projectroot schrijft naar `trader/` (staat in .gitignore).

De tools zijn alleen-lezen op publieke data; `trader-broker` kan via een door jou
gekoppelde broker-connector een order voorstellen, maar plaatst nooit iets zonder
jouw expliciete "ja". Gebruik hem niet met echte sleutels in dit project.
