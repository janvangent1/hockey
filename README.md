# Gantoise Hockey — U10-B4

Een 3D-hockeyspel voor in de browser, gemaakt voor de U10-B4 van Hockey club Gantoise. Je speelt altijd met Gantoise, 8 tegen 8 op het veld of 6 tegen 6 in de zaal, met de Belgische U10-regels.

Online te spelen op **https://hockey.jbouquet.be**.

![Wedstrijd in het Gantoise-stadion](screenshots/02-middenuitslag.png)

## Wat zit erin

- **Wedstrijd** tegen een computerploeg, in 3 moeilijkheden (makkelijk, normaal, moeilijk). Je eigen computerploegmaats spelen altijd op volle sterkte; de keeper speelt de bal na een redding zelf weg.
- **Veldhockey** in het Gantoise-stadion, of **zaalhockey** in een blaashal met boarding en een snellere bal.
- **Reclameborden** rond het veld met de hoofdpartner (Degroof Petercam) en de platinum partners van Gantoise (ACG, CMB.TECH, Delirium, Exmar, Marsh), afgewisseld met clubteksten. De borden schuiven, en elke kant toont een ander stuk. De logo's komen van de partnerpagina van gantoise.be en staan in `public/sponsors/`.
- **Clubomgeving** zoals op de luchtfoto's:
  - aan de tribunekant het clubhuis met de tribune, en ernaast drie padelvelden, naast elkaar langs de zijlijn;
  - daarachter twee gesloten sporthallen met een licht hellend zadeldak vol zonnepanelen, en de parking;
  - aan de oostkant een fietspad, de Noorderlaan met een paar auto's (die rijden op de stand ultra), en langs het water een tweede fietspad en de finse piste, met daarachter de Watersportbaan en aan de overkant de Zuiderlaan;
  - aan de overkant lage zittreden en paviljoenen met een groen dak, daarachter een tweede, kleiner hockeyveld en gravel-tennisvelden;
  - aan de westkant de straat Halfweg met geparkeerde auto's, en het park.
- **Training:** dribbel door 5 poortjes en scoor zo snel mogelijk. Gemist poortje = +2 s, je beste tijd wordt onthouden (apart voor veld en zaal).
- **Multiplayer** met z'n tweeën via internet: een lobby met chat, kamers, en spraak met een microfoonknop.
  - *Tegen elkaar:* de maker van de kamer speelt in de kleuren van Gantoise, de tweede speler in die van de Rode Leeuwen. Elke ploeg heet naar zijn speler (bv. "Team Lotte").
  - *Samen:* allebei bij Gantoise, tegen een computerploeg.
- **Spelersnamen en wissels:** de ploeg van 10 wordt elke wedstrijd door elkaar gezet (ook de keeper), en de bank wisselt vanzelf bij een onderbreking. De tegenstander heeft ook conditie en wissels.
- **Conditiebalk:** sprinten is beperkt; wie uitgeput is, loopt even trager.
- **Scheidsrechters** fluiten met de echte FIH-gebaren (vrije slag, voetfout, gevaarlijk spel, strafcorner, strafbal, goal, …). De camera zoomt kort op de scheids.
- **Camera wisselt mee van kant:** in de tweede helft gaat de zijcamera naar de andere zijlijn, zodat je ploeg altijd naar rechts aanvalt.
- **Herhaling:** na een goal of een fout volgt een korte herhaling van close-by, met het beslissende moment in slow motion. De wedstrijd staat zolang stil. Een toets, knop of tik slaat ze over. (Niet in multiplayer: daar speelt de ander gewoon door.)
- **Geluid:** stick op bal, fluitje, juichend publiek. Alles wordt live gemaakt, er zijn geen geluidsbestanden. Met `M` zet je het geluid aan of uit.
- **Tablets:** joystick en knoppen op het scherm.
- **Oude computers en tablets:** het spel meet tijdens het spelen voortdurend hoe vlot het loopt. Hapert het, dan schakelt het stap voor stap grafische details uit (schaduwen, resolutie, publiek, belichting, en tot slot 30 beelden per seconde). Loopt het weer vlot, dan zet het ze stap voor stap terug aan. De stand wordt per toestel onthouden. Wordt het beeld niet vlotter door details uit te zetten, dan ligt de grens bij de browser zelf (bv. energiebesparing op batterij beperkt tot 30 beelden per seconde). Dan zet het spel de details terug aan, want lagere kwaliteit helpt dan toch niet. Een scherm of browser die minder dan 60 beelden per seconde toont (bv. 44), geldt als vlot zolang het spel dat ritme bijhoudt; losse haperingen tellen niet mee. Haalt het spel het ritme van het scherm niet, maar is het ook niet echt traag, dan probeert het af en toe een hogere stand. Loopt die ongeveer even vlot, dan blijft ze: de vertraging zat dan niet in het tekenen. Was een hogere stand te zwaar, dan probeert het spel die na 20 seconden en na 1 minuut opnieuw; lukt het twee keer niet, dan blijft het die stand tijdens dat bezoek met rust laten.
- **Sterke grafische kaart:** op een computer vraagt het spel de browser om de aparte grafische kaart te gebruiken in plaats van de zuinige chip in de processor. Loopt het spel op de hoogste stand vlot aan het volle ritme van het scherm, dan schakelt het naar **ultra**: scherper beeld (meer pixels dan het scherm zelf) en schaduwen met dubbele resolutie. Wordt het daardoor merkbaar trager, dan gaat het terug (na twee pogingen niet meer). Tablets en gsm's krijgen geen ultra.
- **Ingebouwde chip in plaats van de grafische kaart:** een webpagina kan niet zelf kiezen welke grafische kaart Windows aan de browser geeft. Het spel kijkt wel waarmee de browser tekent. Gebruikt die de chip in de processor terwijl er een aparte NVIDIA- of AMD-kaart is (of tekent hij zonder grafische hardware), dan staat er in het menu een melding met de stappen om dat in Windows om te zetten. Met × verdwijnt de melding voorgoed op die computer. De melding geeft ook een PowerShell-commando om te kopiëren: het zet dezelfde Windows-instelling ("Hoge prestaties"), alleen voor de browser waarin je speelt (Chrome, Edge, Firefox, Brave of Opera), in het register van de gebruiker zelf (`HKCU\Software\Microsoft\DirectX\UserGpuPreferences`), zonder beheerdersrechten.
- **Kwaliteit nakijken:** druk tijdens het spelen op **F**. Dan verschijnt een regel met de beelden per seconde, de huidige kwaliteitsstand (ultra, 0 = alles aan, 5 = laagst) en waarom die gekozen werd, het gemeten ritme van het scherm, de resolutie en de grafische kaart. Met `?kwaliteit=0` achter het adres (bv. `hockey.jbouquet.be/?kwaliteit=0`) staat de kwaliteit vast op die stand (`?kwaliteit=ultra` voor ultra), handig om te testen. Met `?simpel` speelt het spel met eenvoudige spelers in plaats van de 3D-spelermodellen (voor heel trage toestellen, of om te vergelijken).

| Zaalhockey | Training | Multiplayer-lobby |
|---|---|---|
| ![Zaal](screenshots/17-zaal.png) | ![Training](screenshots/16-training.png) | ![Lobby](screenshots/18-lobby.png) |

## Besturing

| Actie | Toetsenbord (AZERTY) | Controller |
|---|---|---|
| Lopen | `Z` `Q` `S` `D` of pijltjes | linkerstick |
| Sprinten | `Shift` | RT |
| Pass / schot over de grond | `Spatie`, `K` of linkermuisknop (tikken = pass, inhouden = schot) | A |
| Door de lucht | `J` of rechtermuisknop | B |
| Tackelen | `L` | X |
| Andere speler | `A` of `Tab` | LB |
| Camera | `C` | RB |
| In- en uitzoomen | `+` / `-` of muiswiel | kruisje ↑ / ↓ |
| Menu | `Esc` | Start |
| Chatten (multiplayer) | `Enter` | |

In het menu: `←` `→` of `1` `2` `3` kiest de moeilijkheid, `T` de tegenstander, `Enter` of spatie start. In het pauzemenu begint `R` de wedstrijd opnieuw.

Op QWERTY tonen de labels in het spel vanzelf de juiste letters. In Chrome en Edge meteen; in Firefox en Safari zodra je `W`, `A` of `Q` indrukt.

Op een tablet of gsm zoom je met twee vingers op het veld (uit elkaar = inzoomen). Op een klein scherm staat de camera standaard zo dicht mogelijk; de gekozen zoom wordt per toestel onthouden.

**Gsm:** bij de eerste tik gaat het spel op volledig scherm (Android). Een iPhone laat dat niet toe voor websites: kies daar in Safari *Deel → Zet op beginscherm*, dan opent het spel zonder balken.

**Trillen:** bij een goal (drie korte trillingen als je scoort, één doffe als je tegen krijgt), een eigen schot, balverlies of balwinst, een redding van de keeper van de tegenstander en het eindsignaal. Dat werkt op Android-gsm's en met een Xbox-controller in Chrome of Edge. Alleen het toestel waarmee je speelt, trilt. Een iPhone laat websites niet trillen.

## Regels (U10, België)

Het spel volgt de U10-regels van de KBHB/ARBH (seizoen 2025-26). Bronnen:

- [Tabel spelregels U7–U12](https://hockey.be/wp-content/uploads/2025/07/Table-des-regles-du-jeu-U7-U12-saison-2025-2026.pdf)
- [Spelregels 8×8 U10–U12](https://hockey.be/wp-content/uploads/2019/12/2019-017-KBHB-spelregels-U10-U12-NL.pdf)
- [Indoor U8–U12](https://hockey.be/wp-content/uploads/2025/01/Indoor-Regles-de-jeu-U8-U12.pdf)

| Regel | Veld | Zaal |
|---|---|---|
| Spelers | 8 tegen 8 (met keeper) | 6 tegen 6 (met keeper) |
| Speeltijd | 2 helften | 4 kwarten |
| Middenuitslag | iedereen op eigen helft | idem |
| Vrije slag | tegenstanders op 5 m; op de helft van de tegenstander iedereen op 5 m | tegenstanders op 3 m |
| Vrije slag dicht bij de cirkel | binnen de aanvallende 23 m-zone: bal eerst 5 m rollen of door een ander geraakt voor hij de cirkel in mag | op de hele aanvallende helft: bal eerst 3 m rollen of door een ander geraakt; via de boarding de cirkel in mag, de weg langs de boarding telt mee voor de 3 m |
| Hoge bal | alleen toegestaan als schot op doel; boven de knie bij een speler = gevaarlijk spel | idem |
| Slaan | toegestaan (vol opladen = schot) | verboden, alleen pushen: vol opladen geeft een harde push, de stick blijft laag |
| Strafcorner | keeper + 3 verdedigers in de goal, de rest in de andere cirkel; iedereen buiten de cirkel en 5 m van de aangever; de bal wordt buiten de cirkel aangenomen, geen goal voor de bal de cirkel uit was | keeper + 3 verdedigers, de rest aan de overkant |
| Bal bewust over eigen achterlijn | strafcorner | idem |
| Opzettelijke fout in de cirkel (die een goal verhindert) | strafbal | strafcorner (geen strafbal in U10-zaal) |
| Wissels | altijd, behalve bij een strafcorner | idem |
| Keeper | mag tot 5 m buiten de cirkel | |

Twee bewuste afwijkingen:
- Het spel gebruikt het **volledige veld**. Echte U10-wedstrijden spelen dwars op een half veld. Daarom ligt de lange corner op de 23 m-lijn en niet op de middellijn.
- **Backstick** bestaat niet in het spel: spelers spelen altijd met de platte kant.

## Zelf draaien

Nodig: [Node.js](https://nodejs.org) 18 of nieuwer.

```bash
npm install
npm run dev
```

Open daarna http://localhost:5173. In de ontwikkelmodus draaien bij het laden automatisch de spelregeltests. Het resultaat staat in de console en in `document.body.dataset.sim`.

Op Windows kan je ook `launcher.py` starten: een klein venster dat de server start, de browser opent en het log toont.

### Multiplayer, statistieken en beheer lokaal

Die komen van `deploy/serve.py` (alleen de standaardbibliotheek van Python). Start die naast de Vite-server; Vite stuurt `/ws`, `/api` en `/admin` erdoor:

```bash
npm run build
python deploy/serve.py --port 8766 --site dist --data deploy/data-local
```

## Online zetten (Raspberry Pi)

Het spel is een statische site plus het kleine Python-servertje voor de lobby en de statistieken. Het draait op een Raspberry Pi achter een Cloudflare-tunnel. Alle spellogica draait in de browser; bij multiplayer rekent de browser van de kamermaker de wedstrijd uit. De Pi geeft alleen berichten door.

Zie [deploy/SETUP.md](deploy/SETUP.md) voor de installatie en het deployvenster (`deploy/deploy_hockey.py`).

## Beheerpagina

Op `/admin` (er staat ook een link onderaan het startmenu) zie je:
- bezoeken per dag, unieke bezoekers en bots;
- per unieke bezoeker het soort toestel (computer, tablet, gsm, tv), de browser en het besturingssysteem, ruw afgeleid uit de User-Agent en 90 dagen bewaard;
- hoeveel wedstrijden, trainingen en multiplayerwedstrijden er gespeeld zijn, en het aantal goals;
- de gekozen moeilijkheid, tegenstander en spelvorm.

IP-adressen worden niet bewaard, alleen tellingen. Er is geen standaardwachtwoord: zonder wachtwoord staat `/admin` uit. Op de Pi vul je het in bij **Admin password** in het deployvenster (minstens 8 tekens). Lokaal zet je de omgevingsvariabele `HOCKEY_ADMIN_PASSWORD` voor je `serve.py` start.

## Opbouw van de code

```
src/
  sim/        spelregels en simulatie (los van de weergave, 60 stappen per seconde)
    match.ts    de wedstrijd: bal, spelers, fouten, spelhervattingen, multiplayer-snapshots
    rules.ts    bal uit, vrije slag, strafcorner, strafbal
    ai.ts       de computerspelers
    pitch.ts    afmetingen veld en zaal, U10-instellingen
    simtest.ts  spelregeltests
  render/     Three.js-weergave: stadion, spelers, scheidsrechters, HUD, geluid, kwaliteit
  camera/     camerastandpunten
  input/      toetsenbord, controller, aanraakscherm
  net/        multiplayer: verbinding, lobby, spraak (WebRTC)
deploy/       serve.py (server, lobby, statistieken, beheer) en het deployvenster
public/       spelermodel en favicon
```

Gebouwd met [Three.js](https://threejs.org), TypeScript en [Vite](https://vitejs.dev).

## Met dank aan

- Spelermodellen: [Universal Base Characters van Quaternius](https://quaternius.com) (CC0, zie `public/models/ubc/LICENSE-Quaternius-CC0.txt`).
- Hockey club Gantoise voor de kleuren. Het spel is een fanproject en geen officieel product van de club.
