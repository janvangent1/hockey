# Gantoise Hockey

Een 3D-hockeyspel voor in de browser, oorspronkelijk gemaakt voor de U10-B4 van Hockey club Gantoise. Je speelt altijd met Gantoise: **U10** of **U12** (8 tegen 8 op het veld, 6 tegen 6 in de zaal, Belgische jeugdregels) of **Senioren** (11 tegen 11, FIH-regels). In U10 speel je met de spelers van de U10-B4.

Online te spelen op **https://hockey.jbouquet.be**.

![Wedstrijd in het Gantoise-stadion](screenshots/02-middenuitslag.png)

## Wat zit erin

- **Wedstrijd** tegen een computerploeg, in 3 moeilijkheden (makkelijk, normaal, moeilijk). De keeper speelt de bal na een redding zelf weg.
- **Slimme computerspelers:** ze passen langs een tegenstander in plaats van erdoor, spelen de bal in de loop of in de ruimte, lopen vrij (twee ploegmaats bieden zich aan, de spits wacht voor doel, de verre middenvelder duikt naar de tweede paal), schieten naar de hoek waar de keeper niet staat en verdedigen samen: één gaat naar de bal, een tweede geeft rugdekking, en een pass wordt onderschept door wie hem leest. Hoe goed de tegenstander dat doet, hangt af van het niveau. Je eigen ploegmaats lezen het spel altijd op hun best.
- **Elke speler is anders:** iedere speler heeft vijf eigenschappen (snelheid, passen, vrijlopen, verdedigen, schieten) en één specialiteit waarin hij duidelijk beter is: *Snel*, *Spelverdeler*, *Loopt slim vrij*, *Balafpakker* of *Scherpschutter*. De specialiteit staat op de spelerskaart naast de positie. Ze hangt vast aan de naam en het rugnummer, dus een speler is in elke wedstrijd dezelfde. Niemand is zwak: de andere eigenschappen blijven dicht bij het niveau van de ploeg. De eigenschappen tellen wanneer de computer de speler bestuurt; bestuur je hem zelf, dan loopt en schiet iedereen even goed.
- **Veldhockey** in het Gantoise-stadion, of **zaalhockey** in een blaashal met boarding en een snellere bal.
- **Reclameborden** rond het veld met de hoofdpartner (Degroof Petercam) en de platinum partners van Gantoise (ACG, CMB.TECH, Delirium, Exmar, Marsh), afgewisseld met clubteksten. De borden schuiven, en elke kant toont een ander stuk. De logo's komen van de partnerpagina van gantoise.be en staan in `public/sponsors/`.
- **Clubomgeving** zoals op de luchtfoto's:
  - aan de tribunekant het clubhuis met de tribune, en ernaast drie padelvelden, naast elkaar langs de zijlijn;
  - daarachter twee gesloten sporthallen met een licht hellend zadeldak vol zonnepanelen, en de parking;
  - aan de oostkant een fietspad, de Noorderlaan met een paar auto's (die rijden op de stand ultra), en langs het water een tweede fietspad en de finse piste, met daarachter de Watersportbaan en aan de overkant de Zuiderlaan;
  - aan de overkant lage zittreden en paviljoenen met een groen dak, daarachter een tweede, kleiner hockeyveld en gravel-tennisvelden;
  - aan de westkant de straat Halfweg met geparkeerde auto's, en het park.
- **Training:** dribbel door 5 poortjes en scoor zo snel mogelijk. Gemist poortje = +2 s, je beste tijd wordt onthouden (apart voor veld en zaal).
- **Multiplayer** met 2 tot en met 4 spelers via internet: een lobby met chat, kamers, en spraak met een microfoonknop. De andere spelers van elke ploeg speelt de computer.
  - *Tegen elkaar (1 tegen 1):* de maker van de kamer speelt in de kleuren van Gantoise, de tweede speler in die van de Rode Leeuwen. Elke ploeg heet naar zijn speler (bv. "Team Lotte").
  - *Ploegen (2 tegen 1 of 2 tegen 2):* met drie of vier, twee per ploeg. In de kamer kies je je ploeg met *Wissel van ploeg* (de maker blijft bij de Gantoise-kleuren). Starten kan zodra er in elke ploeg iemand zit.
  - *Samen tegen de computer (2 tot en met 4):* iedereen bij Gantoise, tegen een computerploeg naar keuze. Starten kan vanaf twee spelers.
  - Valt iemand weg tijdens een wedstrijd met drie of vier, dan neemt de computer die speler over en spelen de anderen verder.
  - Een tackle telt zoals je hem op je eigen scherm ziet: is hij daar raak, dan krijg je de bal, ook al loopt je scherm als gast een fractie achter.
- **Spelersnamen en wissels:** bij U10 en U12 is de ploeg 10 spelers (8 starten op het veld), bij senioren 16 (11 starten). Elke wedstrijd wordt de ploeg door elkaar gezet (ook de keeper), en de bank wisselt vanzelf bij een onderbreking. De tegenstander heeft ook conditie en wissels.
- **Conditiebalk:** sprinten is beperkt; wie uitgeput is, loopt even trager.
- **Scheidsrechters** fluiten met de echte FIH-gebaren (vrije slag, voetfout, gevaarlijk spel, strafcorner, strafbal, goal, …). De camera zoomt kort op de scheids.
- **Camera wisselt mee van kant:** in de tweede helft gaat de zijcamera naar de andere zijlijn, zodat je ploeg altijd naar rechts aanvalt.
- **Herhaling:** na een goal of een fout volgt een korte herhaling van close-by, met het beslissende moment in slow motion. De wedstrijd staat zolang stil. Een toets, knop of tik slaat ze over. (Niet in multiplayer: daar speelt de ander gewoon door.)
- **Geluid:** stick op bal, fluitje, juichend publiek. Alles wordt live gemaakt, er zijn geen geluidsbestanden. Met `M` zet je het geluid aan of uit.
- **Tablets:** joystick en knoppen op het scherm.
- **Oude computers en tablets:** het spel meet tijdens het spelen voortdurend hoe vlot het loopt. Hapert het, dan schakelt het stap voor stap grafische details uit (schaduwen, resolutie, publiek, belichting, en tot slot 30 beelden per seconde). Loopt het weer vlot, dan zet het ze stap voor stap terug aan. De stand wordt per toestel onthouden. Wordt het beeld niet vlotter door details uit te zetten, dan ligt de grens bij de browser zelf (bv. energiebesparing op batterij beperkt tot 30 beelden per seconde). Dan zet het spel de details terug aan, want lagere kwaliteit helpt dan toch niet. Een scherm of browser die minder dan 60 beelden per seconde toont (bv. 44), geldt als vlot zolang het spel dat ritme bijhoudt; losse haperingen tellen niet mee. Haalt het spel het ritme van het scherm niet, maar is het ook niet echt traag, dan probeert het af en toe een hogere stand. Loopt die ongeveer even vlot, dan blijft ze: de vertraging zat dan niet in het tekenen. Was een hogere stand te zwaar, dan probeert het spel die na 20 seconden en na 1 minuut opnieuw; lukt het twee keer niet, dan blijft het die stand tijdens dat bezoek met rust laten.
- **Sterke grafische kaart:** op een computer vraagt het spel de browser om de aparte grafische kaart te gebruiken in plaats van de zuinige chip in de processor. Loopt het spel op de hoogste stand vlot aan het volle ritme van het scherm, dan schakelt het naar **ultra**: scherper beeld (meer pixels dan het scherm zelf) en schaduwen met dubbele resolutie. Wordt het daardoor merkbaar trager, dan gaat het terug (na twee pogingen niet meer). Tablets en gsm's krijgen geen ultra. Op een computer met een recente browser tekent het spel met **WebGPU**, de opvolger van WebGL; op tablets, gsm's en oudere browsers blijft het WebGL, en start WebGPU niet, dan schakelt het spel vanzelf terug. Met `?renderer=webgl` of `?renderer=webgpu` achter het adres kies je zelf; met **F** zie je welke techniek en welke kaart gebruikt worden. Een website kan de grafische kaart niet zelf kiezen: ze kan er alleen om vragen. Tekent de browser toch met de ingebouwde chip van de processor (of zonder kaart), dan staat dat onderaan het menu, met de stappen voor jouw besturingssysteem (Windows, macOS, Linux) om de sterke kaart te gebruiken. Op Windows geeft de melding ook een PowerShell-commando om te kopiëren: het zet dezelfde instelling ("Hoge prestaties"), alleen voor de browser waarin je speelt (Chrome, Edge, Firefox, Brave of Opera), in het register van de gebruiker zelf (`HKCU\Software\Microsoft\DirectX\UserGpuPreferences`), zonder beheerdersrechten. Met × verdwijnt de melding voorgoed op die computer.
- **Kwaliteit nakijken:** druk tijdens het spelen op **F**. Dan verschijnt een regel met de beelden per seconde, de huidige kwaliteitsstand (ultra, 0 = alles aan, 5 = laagst) en waarom die gekozen werd, het gemeten ritme van het scherm, de resolutie en de grafische kaart. Met `?kwaliteit=0` achter het adres (bv. `hockey.jbouquet.be/?kwaliteit=0`) staat de kwaliteit vast op die stand (`?kwaliteit=ultra` voor ultra), handig om te testen. Ben je online verbonden, dan staat er een regel **netwerk** bij: de heen-en-terugtijd naar de server en via welk Cloudflare-knooppunt, de tijd naar elke andere speler met erbij of dat **rechtstreeks** gaat of **via de server**, en bij een gast hoe regelmatig de beelden van de maker binnenkomen (met het aantal haperingen in de laatste 5 seconden). Met `?simpel` speelt het spel met eenvoudige spelers in plaats van de 3D-spelermodellen (voor heel trage toestellen, of om te vergelijken).

| Zaalhockey | Training | Multiplayer-lobby |
|---|---|---|
| ![Zaal](screenshots/17-zaal.png) | ![Training](screenshots/16-training.png) | ![Lobby](screenshots/18-lobby.png) |

## Tennis en padel

Gantoise is ook een tennis- en padelclub. Bovenaan in het menu kies je daarom de sport: **Hockey**, **Tennis** of **Padel**, en daaronder wat je wilt doen (wedstrijd, training, online). Tennis en padel worden gespeeld op de echte banen rond het hockeyveld: tennis op het gravel achter het tweede hockeyveld, padel op een padelveld naast het clubhuis. In de stijl van Switch Sports, met toetsenbord, controller of aanraakscherm.

- **Tennis:** één tegen één. **Padel:** twee tegen twee, met een computerpartner; de bal mag na de stuit tegen het glas en blijft dan in het spel.
- Zoals in Mario Tennis: je **loopt zelf** naar de bal (stick, pijltjes of ZQSD, joystick op de tablet).
- **Slaan:** druk **vroeg** op `Spatie` (of `K`) / **A** / SLAAN, zodra de tegenstander geslagen heeft. **Hou in** voor meer kracht (de krachtmeter loopt op); je kunt intussen nog lopen, iets trager. Met de richting kies je waar de bal landt: links/rechts, en vooruit = dieper. Een stippellijn toont de baan en een ring waar hij neerkomt. De slag gaat **vanzelf** zodra de bal bij je is; harder slaan is wel minder precies.
- **Lob:** `J` / **B** / LOB. Een hoge bal wordt vanzelf een **smash**.
- **Opslag:** één keer drukken gooit de bal op, nog eens drukken **als hij bovenaan is** geeft de hardste en preciesste opslag. Richten binnen het servicevak met de pijltjes of de stick. Twee pogingen.
- Telling zoals echt: 15-30-40, gelijk (deuce) en voordeel (AV). Een wedstrijd gaat tot 2, 4 of 6 games (Kort, Normaal, Lang); het niveau en de tegenstander kies je in het menu.
- `Esc` / **Start** pauzeert; na de wedstrijd speel je opnieuw met slaan, of ga je met `Esc` terug naar het menu.
- **Online:** kies bovenaan Tennis of Padel en dan **Online**. Tennis is 1 tegen 1. Padel kan 1 tegen 1 (elk met een computerpartner), in ploegen (2 tegen 1 of 2 tegen 2) of met z'n tweeën samen tegen de computer. Iedereen ziet het veld vanaf de eigen kant; chat en spraak werken zoals bij hockey. Na de wedstrijd start de maker van de kamer een nieuwe.

## Besturing

| Actie | Toetsenbord (AZERTY) | Controller |
|---|---|---|
| Lopen | `Z` `Q` `S` `D` of pijltjes | linkerstick |
| Sprinten | `Shift` | RT |
| Pass / schot over de grond | `Spatie`, `K` of linkermuisknop (tikken = pass, inhouden = schot) | A |
| Door de lucht | `J` of rechtermuisknop | B |
| Richten | muis: wijs de plek aan, de bal gaat naar de muis | rechterstick |
| Tackelen | `L` | X |
| Andere speler | `A` of `Tab` | LB |
| Camera | `C` | RB |
| In- en uitzoomen | `+` / `-` of muiswiel | kruisje ↑ / ↓ |
| Menu | `Esc` | Start |
| Chatten (multiplayer) | `Enter` | |

Richten met de muis: zolang je een pass of schot oplaadt, draait je speler naar de muis en gaat de bal naar de plek die je aanwijst (hou de linkermuisknop op een ploegmaat en laat los). Lopen blijft op de toetsen. Raak je de muis niet aan, dan gaat de bal zoals vroeger in de richting waarin je speler kijkt, met een beetje hulp richting ploegmaat of goal.

In het menu: `←` `→` of `1` `2` `3` kiest de moeilijkheid, `T` de tegenstander, `Enter` of spatie start. In het pauzemenu begint `R` de wedstrijd opnieuw.

Op QWERTY tonen de labels in het spel vanzelf de juiste letters. In Chrome en Edge meteen; in Firefox en Safari zodra je `W`, `A` of `Q` indrukt.

Op een tablet of gsm zoom je met twee vingers op het veld (uit elkaar = inzoomen). Op een klein scherm staat de camera standaard zo dicht mogelijk; de gekozen zoom wordt per toestel onthouden.

**Gsm:** bij de eerste tik gaat het spel op volledig scherm (Android). Een iPhone laat dat niet toe voor websites: kies daar in Safari *Deel → Zet op beginscherm*, dan opent het spel zonder balken.

**Trillen:** bij een goal (drie korte trillingen als je scoort, één doffe als je tegen krijgt), een eigen schot, balverlies of balwinst, een redding van de keeper van de tegenstander en het eindsignaal. Dat werkt op Android-gsm's en met een Xbox-controller in Chrome of Edge. Alleen het toestel waarmee je speelt, trilt. Een iPhone laat websites niet trillen.

## Regels (U10 en U12, België)

Het spel volgt de jeugdregels van de KBHB/ARBH. De tabel hieronder is U10. **U12** speelt volgens de 8×8-regels U10–U12 hetzelfde, op één verschil na: bij een strafcorner staan er **4 verdedigers** + keeper in de goal (veld en zaal). De tabel 2025-26 (eerste link) is niet meer online; als er voor U12 nog iets anders veranderde, staat dat er nog niet in. Bronnen:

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

## Regels (senioren)

**Senioren** volgen de FIH-regels, op het veld en in de zaal. Op het veld is dat 11 tegen 11 in 4 kwarten. Bij een strafcorner staan 4 verdedigers + keeper in de goal; de andere verdedigers wachten voorbij de middellijn. Een hoge bal mag, behalve als die gevaarlijk is bij een tegenstander. De keeper mag verder uit de cirkel dan de 5 m van de jeugd. In de zaal blijft het 6 tegen 6, zonder slaan, en een opzettelijke fout in de cirkel is een strafbal. De speeltijd is ingekort zoals bij de jeugd (ongeveer 12 minuten spelen).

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

Het spel is een statische site plus het kleine Python-servertje voor de lobby en de statistieken. Het draait op een Raspberry Pi achter een Cloudflare-tunnel. Alle spellogica draait in de browser; bij multiplayer rekent de browser van de kamermaker de wedstrijd uit. De wedstrijd zelf gaat rechtstreeks van browser naar browser (WebRTC), zodat ze niet langs Cloudflare en de server om moet; de server brengt de spelers alleen samen. Lukt een rechtstreekse verbinding niet (sommige school- of bedrijfsnetwerken), dan geeft de server de berichten door zoals vroeger.

Zie [deploy/SETUP.md](deploy/SETUP.md) voor de installatie en het deployvenster (`deploy/deploy_hockey.py`).

## Beheerpagina

Op `/admin` (er staat ook een link onderaan het startmenu) zie je:
- bezoeken per dag, unieke bezoekers en bots;
- per unieke bezoeker het soort toestel (computer, tablet, gsm, tv), de browser en het besturingssysteem, ruw afgeleid uit de User-Agent en 90 dagen bewaard;
- hoeveel wedstrijden, trainingen, multiplayerwedstrijden, tennis- en padelwedstrijden er gespeeld zijn, en het aantal goals;
- de gekozen moeilijkheid, tegenstander en spelvorm.

IP-adressen worden niet bewaard, alleen tellingen. Er is geen standaardwachtwoord: zonder wachtwoord staat `/admin` uit. Op de Pi vul je het in bij **Admin password** in het deployvenster (minstens 8 tekens). Lokaal zet je de omgevingsvariabele `HOCKEY_ADMIN_PASSWORD` voor je `serve.py` start.

## Opbouw van de code

```
src/
  sim/        spelregels en simulatie (los van de weergave, 60 stappen per seconde)
    match.ts    de wedstrijd: bal, spelers, fouten, spelhervattingen, multiplayer-snapshots
    rules.ts    bal uit, vrije slag, strafcorner, strafbal
    ai.ts       de computerspelers
    pitch.ts    afmetingen veld en zaal
    category.ts leeftijdscategorieën: regels per categorie (veld en zaal) en de spelersnamen
    simtest.ts  spelregeltests
  render/     Three.js-weergave: stadion, spelers, scheidsrechters, HUD, geluid, kwaliteit
  camera/     camerastandpunten
  input/      toetsenbord, controller, aanraakscherm
  net/        multiplayer: verbinding, lobby, spraak (WebRTC)
  racket/     tennis en padel: telling, bal, slagen en computerspelers (sim.ts), weergave (view.ts), scorebord (hud.ts), tests (racktest.ts)
deploy/       serve.py (server, lobby, statistieken, beheer) en het deployvenster
public/       spelermodel en favicon
```

Gebouwd met [Three.js](https://threejs.org), TypeScript en [Vite](https://vitejs.dev).

## Met dank aan

- Spelermodellen: [Universal Base Characters van Quaternius](https://quaternius.com) (CC0, zie `public/models/ubc/LICENSE-Quaternius-CC0.txt`).
- Hockey club Gantoise voor de kleuren. Het spel is een fanproject en geen officieel product van de club.
