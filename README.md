# Gantoise Hockey

Een 3D-hockeyspel voor in de browser, oorspronkelijk gemaakt voor de U10-B4 van Hockey club Gantoise. Je speelt altijd met Gantoise: **U10** of **U12** (8 tegen 8 op het veld, 6 tegen 6 in de zaal, Belgische jeugdregels) of **Senioren** (11 tegen 11, FIH-regels). Bij elke leeftijd kies je jongens (heren) of meisjes (dames). Senioren zijn de eerste ploegen van Gantoise, Heren 1 en Dames 1; het menu opent altijd daarop. In U10 jongens speel je met de spelers van de U10-B4.

Online te spelen op **https://hockey.jbouquet.be**.

![Wedstrijd in het Gantoise-stadion](screenshots/02-middenuitslag.png)

## Wat zit erin

- **Wedstrijd** tegen een computerploeg, in 3 moeilijkheden (makkelijk, normaal, moeilijk). De keeper blijft recht voor de bal staan en stapt zijwaarts of achteruit naar zijn plaats, zoals een echte keeper, en speelt de bal na een redding zelf weg.
- **Slimme computerspelers:** ze passen langs een tegenstander in plaats van erdoor, spelen de bal in de loop of in de ruimte, lopen vrij (twee ploegmaats bieden zich aan, de spits wacht voor doel, de verre middenvelder duikt naar de tweede paal), schieten naar de hoek waar de keeper niet staat en verdedigen samen: één gaat naar de bal, een tweede geeft rugdekking, en een pass wordt onderschept door wie hem leest. Hoe goed de tegenstander dat doet, hangt af van het niveau. Je eigen ploegmaats lezen het spel altijd op hun best.
- **Elke speler is anders:** iedere speler heeft vijf eigenschappen (snelheid, passen, vrijlopen, verdedigen, schieten) en één specialiteit waarin hij duidelijk beter is: *Snel*, *Spelverdeler*, *Loopt slim vrij*, *Balafpakker* of *Scherpschutter*. De specialiteit staat op de spelerskaart naast de positie. Ze hangt vast aan de naam en het rugnummer, dus een speler is in elke wedstrijd dezelfde. Niemand is zwak: de andere eigenschappen blijven dicht bij het niveau van de ploeg. De eigenschappen tellen wanneer de computer de speler bestuurt; bestuur je hem zelf, dan loopt en schiet iedereen even goed.
- **Veldhockey** in het Gantoise-stadion, of **zaalhockey** in een blaashal met boarding en een snellere bal.
- **Realistische spelers:** 3D-mensen met het tenue van Gantoise en de achternaam en het nummer op het shirt. De gezichten en het haar van Heren 1 en Dames 1 zijn gemaakt naar hun portretfoto's. In U10 en U12 spelen kinderen, en bij meisjes en dames fluit een vrouw.
- **Licht zoals op tv:** buiten zijn de kleuren rustig en de schaduwen van de spelers scherp en donker, naar beelden van echte wedstrijden van de club. Met `?look=fel` achter het adres krijg je het fellere beeld van vroeger. De zaal en de fluo-editie houden hun eigen kleuren. Tribunes, lichtmasten, hekken en bomen werpen hun schaduw over het veld; op de banken zitten de wisselspelers en de staf.
- **Reclameborden** rond het veld met de hoofdpartner (Degroof Petercam) en de platinum partners van Gantoise (ACG, CMB.TECH, Delirium, Exmar, Marsh), afgewisseld met clubteksten. De borden schuiven, en elke kant toont een ander stuk. De logo's komen van de partnerpagina van gantoise.be en staan in `public/sponsors/`.
- **Clubomgeving** zoals op de luchtfoto's:
  - aan de tribunekant het clubhuis met de tribune, en ernaast drie padelvelden, naast elkaar langs de zijlijn;
  - daarachter twee gesloten sporthallen met een licht hellend zadeldak vol zonnepanelen, en de parking;
  - aan de oostkant een fietspad, de Noorderlaan met een paar auto's (die rijden op de stand ultra), en langs het water een tweede fietspad en de finse piste, met daarachter de Watersportbaan en aan de overkant de Zuiderlaan;
  - aan de overkant lage zittreden en paviljoenen met een groen dak, daarachter een tweede, kleiner hockeyveld en gravel-tennisvelden;
  - aan de westkant de straat Halfweg met geparkeerde auto's, en het park.
- **Tactiek:** kies voor Gantoise een **opstelling** (bij 8 tegen 8: 3-3-1, aanvallend 2-3-2 of verdedigend 4-2-1; bij senioren 4-3-3, 3-4-3 of 5-3-2) en een **speelstijl**: evenwichtig, hoog druk zetten (twee spelers tegelijk op de bal), verdedigend, of op de counter (laag verdedigen, de spitsen blijven vooraan). Ook de computerploegen spelen elk anders: de Groene Draken zetten druk, de Zwarte Panters staan verdedigend, de Oranje Zeemeeuwen spelen op de counter.
- **Weer:** zonnig, regen, avond (met de lichtmasten aan) of avond met regen. In de regen is het veld nat: de bal rolt verder, het kunstgras glanst, het regent voor de camera en je hoort de regen. In de zaal is het altijd droog. Online kiest de maker van de kamer het weer.
- **Statistieken na de wedstrijd:** balbezit, schoten (en op doel), passes die aankomen, balwinst, strafcorners en reddingen voor beide ploegen, wie scoorde, en de **speler van de wedstrijd** (met waarom: goals, assists, reddingen, balwinst). Online ziet iedereen dezelfde cijfers.
- **Shoot-out:** zet in het menu *Gelijkspel: shoot-out* aan, dan beslist een shoot-out een gelijkspel. Zoals bij de FIH: vanaf de 23 m-lijn, 8 seconden om te scoren tegen de keeper, vijf pogingen per ploeg, daarna om beurt tot iemand mist. Als de tegenstander aanvalt, ben jij de keeper. De aanvaller van de computer probeert telkens iets anders: een hard schot vanaf de rand van de cirkel, een schijnbeweging naar de ene kant en dan naar de andere, of de keeper omspelen. Hij mikt naar de plek die de keeper het slechtst afdekt; hoe hoger het niveau, hoe harder en hoe dichter bij de paal. Stilstaan in het midden van je doel helpt dus niet.
- **Toernooi:** Gantoise en drie andere ploegen in één groep; iedereen speelt één keer tegen iedereen (de andere wedstrijd van elke speeldag wordt geloot). De twee besten spelen de finale, en daar beslist bij gelijkspel een shoot-out. Het toernooi wordt op het toestel bewaard, dus je kunt het een andere dag afmaken.
- **Training**, vijf oefeningen. Je beste score wordt per oefening, veld of zaal en leeftijd onthouden:
  - *Poortjes:* dribbel door 5 poortjes en scoor zo snel mogelijk. Gemist poortje = +2 s.
  - *Strafcorner:* de bal wordt ingespeeld; stop hem buiten de cirkel en scoor voor de verdedigers (die na een korte reactietijd uitlopen) er zijn. 10 corners.
  - *Passen:* 60 seconden passen naar de ploegmaat met de gele ring; die loopt heen en weer, en een verdediger leest de passes.
  - *Keeper:* jij staat in doel tegen 10 aanvallers.
  - *Shoot-out:* een volledige shoot-out tegen de gekozen ploeg.
- **Ranglijst:** met een naam kom je op de online ranglijst van elke training (per veld of zaal en leeftijd, top 10). Alleen de naam en de score gaan naar de server.
- **Online** (bovenaan **Multiplayer**, dan *Online*) met 2 tot en met 4 spelers via internet: een lobby met chat, kamers, en spraak met een microfoonknop. De andere spelers van elke ploeg speelt de computer.
- **Met twee op één computer:** kies bovenaan **Multiplayer** en dan *Samen* (beiden in Gantoise tegen de computer) of *Tegen elkaar* (speler 2 speelt met de tegenstander). Kies daaronder per speler de bediening: het toetsenbord links (lopen Z Q S D, sprinten Shift links, over de grond V of spatie, door de lucht B, tackelen C, andere speler A of Tab), het toetsenbord rechts (lopen met de pijltjes, sprinten Shift rechts, over de grond K, door de lucht L, tackelen J, andere speler I, of het numeriek klavier 1, 2, 3, 0 en de punt), het hele toetsenbord (je eigen toetsen) of controller 1 of 2. Op een tablet of gsm kan één speler op het aanraakscherm spelen en de andere met een controller (via Bluetooth). Een controller die niet gevonden wordt, meldt het menu. Speler 2 herken je aan de ring onder de speler (blauw als ploegmaat, rood als tegenstander). De camera blijft langs de zijlijn. Tegen elkaar spelen de computerspelers van beide ploegen op hetzelfde niveau en zijn er geen stickers; samen wel. Niet in het toernooi of bij *Leer spelen*.
  - *Tegen elkaar (1 tegen 1):* de maker van de kamer speelt in de kleuren van Gantoise, de tweede speler in die van de Rode Leeuwen. Elke ploeg heet naar zijn speler (bv. "Team Lotte").
  - *Ploegen (2 tegen 1 of 2 tegen 2):* met drie of vier, twee per ploeg. In de kamer kies je je ploeg met *Wissel van ploeg*; de maker blijft bij de Gantoise-kleuren en kan een speler met *⇄ andere ploeg* naar de andere ploeg zetten. Starten kan vanaf twee spelers. Kiest iedereen Gantoise, dan spelen jullie samen tegen de computer, met het niveau en de tegenstander die de maker koos.
  - *Samen tegen de computer (2 tot en met 4):* iedereen bij Gantoise, tegen een computerploeg naar keuze. Starten kan vanaf twee spelers.
  - Elke speler die in een kamer komt, drukt op **Klaar** zodra hij zijn ploeg gekozen heeft; pas als iedereen klaar is, kan de maker starten. Wie van ploeg wisselt of verplaatst wordt, drukt opnieuw op Klaar.
  - Valt de verbinding weg (wifi, of de pagina herladen), dan wacht de wedstrijd tot 30 seconden: het spel verbindt vanzelf opnieuw en je speelt verder met dezelfde speler. Lukt dat niet, dan neemt de computer die speler over (met drie of vier) of eindigt de wedstrijd (1 tegen 1).
  - Verlaat iemand de kamer tijdens een wedstrijd met drie of vier, dan neemt de computer die speler over en spelen de anderen verder.
  - Een tackle telt zoals je hem op je eigen scherm ziet: is hij daar raak, dan krijg je de bal, ook al loopt je scherm als gast een fractie achter.
- **Keeper in volle uitrusting:** helm met kooi en keelbeschermer, een dikke bodyprotector met grote schouders onder het keepershirt, armbeschermers, een gewatteerde broek, grote beenbeschermers en kickers, rechts een handschoen die de stick vasthoudt en links de platte handbeschermer. De keeper van Gantoise draagt oranje beschermers en een zwarte helm, die van de tegenstander alles in zijn keeperskleur.
- **Spelersnamen en wissels:** bij U10 is de ploeg 11 spelers en bij U12 10 (8 starten op het veld), bij senioren 16 (11 starten). Bij senioren staan die 16 op het wedstrijdblad, uit een kern van 21. Elke wedstrijd wordt de ploeg door elkaar gezet (ook de keeper), en de bank wisselt vanzelf bij een onderbreking. De tegenstander heeft ook conditie en wissels.
- **Conditiebalk:** sprinten is beperkt; wie uitgeput is, loopt even trager.
- **Scheidsrechters** fluiten met de echte FIH-gebaren (vrije slag, voetfout, gevaarlijk spel, strafcorner, strafbal, goal, …). De camera zoomt kort op de scheids.
- **Camera wisselt mee van kant:** in de tweede helft gaat de zijcamera naar de andere zijlijn, zodat je ploeg altijd naar rechts aanvalt.
- **Opkomst:** voor de wedstrijd lopen beide ploegen naast elkaar het veld op aan de kant van de tribune en stellen ze zich op, met een camera die van hoog boven de club naar beneden zwiept. Terwijl ze in de rij staan en naar de tribune zwaaien, toont een kaart de opstelling van beide ploegen. Daarna lopen ze naar hun plaats voor de middenuitslag. Het publiek applaudisseert als de ploegen opkomen. Een druk op een knop (spatie, A, of GROND op de tablet) slaat de opkomst over en begint meteen. Online doet de maker van de kamer de opkomst.
- **Doelpuntviering:** na een goal loopt de maker van het doelpunt weg naar de tribune: met de stick omhoog en een vuist in de lucht, met een knieslide, of als een vliegtuig met de armen wijd. Elke goal is het iets anders. De ploegmaats lopen naar hem toe, springen en geven een high five, de keeper juicht vanuit zijn doel en de andere ploeg sjokt met hangende schouders terug. De camera draait rond de maker van het doelpunt. Alleen tegen de computer slaat een druk op een knop de viering over.
- **Omroeper:** een stadionomroeper heet iedereen welkom bij de opkomst, roept elke goal om met rugnummer en naam ("Doelpunt voor Gantoise! Nummer 9… Aster!") en de stand, en meldt wissels, strafcorners, strafballen, de rust en het einde. Hij spreekt alleen als het spel stilligt, nooit tijdens het spelen. Bij een goal van Gantoise roept een ouder eerst nog "Jaaaa!". Het spel gebruikt de Nederlandse stemmen van de browser (bij voorkeur Vlaams). Twee omroepers, een man en een vrouw, wisselen elkaar af: bij elke melding spreekt de andere (in Edge Arnaud en Dena uit Vlaanderen). Heeft de browser maar één Nederlandse stem (Chrome), dan spreekt de tweede omroeper die stem wat lager. Zonder Nederlandse stem blijft het stil. Met `M` gaat ook de omroeper uit. Met `F` zie je onderaan welke stemmen hij gebruikt en, als het misging, de laatste fout. Edge en Chrome spreken met hun online stemmen: dan gaat de tekst (ook de voornamen) naar de spraakdienst van Microsoft of Google.
- **Herhaling:** na een goal (na de viering) of een fout volgt een korte herhaling van close-by, met het beslissende moment in slow motion. De wedstrijd staat zolang stil. Een toets, knop of tik slaat ze over. (Niet in multiplayer: daar speelt de ander gewoon door.)
- **Geluid:** stick op bal en fluitje worden live gemaakt. Het publiek komt uit echte opnames: bij een goal van Gantoise juichen en roepen de supporters en klapt de hele tribune (dat zakt weg zodra de omroeper begint te spreken), bij een goal van de bezoekers klapt een klein groepje beleefd, en bij de opkomst klinkt applaus. Zolang de opnames nog laden, of als ze niet laden, maakt het spel zelf een juichend publiek. Met `M` zet je het geluid aan of uit.
- **Mijn speler (positiespel):** standaard speel je de hele ploeg en wissel je zelf. Wie positiespel wil trainen, opent in het menu **Meer keuzes** (daar staan ook tactiek, weer en shoot-out, zodat het menu op kleine schermen past) en kiest bij *Speler* een positie (keeper, achter, middenveld of spits). Eerst legt een venster uit dat dit voor positiespel is en dat het belangrijk is je positie aan te houden. Dan speel je de hele wedstrijd alleen de speler op die positie: wisselen naar een ploegmaat kan niet, de computer stuurt die speler nooit, en bij de wissels blijft die speler op het veld. Onderaan in beeld staan naam en positie. Speel je in de zaal een positie die daar niet bestaat, dan word je spits. Heeft een ploegmaat de bal, tik dan op pass om hem te vragen: als er geen tegenstander in de weg staat, speelt die ploegmaat de bal naar jou. Heb je zelf de bal, dan staat er een gouden ring onder de ploegmaat die vrij staat. Een vrije slag dicht bij jouw speler neem je zelf. Na de wedstrijd krijg je een cijfer op 10, met wat je deed (goals, assists, passes, balwinst, reddingen) en één tip voor de volgende keer, en je cijfer voor positiespel over de hele wedstrijd. Voor de aftrap toont een venster je zone op twee kleine velden, *Wij hebben de bal* en *Zij hebben de bal*, met de zones van je ploegmaats erbij (met *Niet meer tonen* blijft het weg). Een iets donkerder vlak op het veld toont waar je positie ongeveer hoort: het schuift mee op als je ploeg de bal heeft en zakt terug bij balverlies (bij de keeper is het een klein vlak tussen bal en doel). Kies *Hele ploeg (wisselen)* om weer de hele ploeg te spelen. Online speelt iedereen de hele ploeg.
- **Positiespel per kwart:** met een vaste positie stopt de wedstrijd na elk kwart (op het veld na elke helft) even voor een beoordeling: een cijfer op 10 voor je positiespel, een balk per taak van je positie, wat die positie moet doen en één tip. Wat telt, hangt af van de positie: overal *op je plek* staan (waar je positie hoort als de bal ergens anders is, of dicht bij een tegenstander die je dekt) en *ruimte houden* (niet op een ploegmaat staan); verdedigers blijven *aan de doelkant* (tussen de bal en het eigen doel); de middenvelders *komen terug* achter de bal als die in de eigen helft is, en de centrale middenvelder blijft *aanspeelbaar*; spelers op de vleugels houden de *breedte*; de spitsen blijven *hoog* en de spits zet *druk* op de opbouw van de tegenstander; de keeper blijft *in de cirkel* en staat *tussen bal en doel*, een stap voor de doellijn. Wie de bal heeft of er als eerste naartoe gaat, wordt op dat moment niet beoordeeld. *Verder spelen* (of pass, schieten, Enter) gaat verder.
- **Glow-in-the-dark (fluo-editie):** één keer per jaar houdt Gantoise een indoor toernooi in een donkere zaal onder blacklights, iedereen in fluo. Zet de beheerder de fluo-editie aan (op */admin*, knop *Fluo-editie*), dan kan iedereen bij *Spelvorm* naast Veld en Zaal ook **Fluo** kiezen: de zaal is donker met een paarse gloed van de blacklights (buizen rond de zaal en lichtbundels van het dak), de lijnen zijn fluo tape, en wat fluo is licht op: Gantoise in fluo groen met gele strepen en roze kousen, de tegenstander in fluo oranje, de keepers in roze en cyaan met fluo beschermers, een fluo gele bal en fluo stickers op de sticks. Het spel opent altijd op Veld; wie Fluo kiest, krijgt het nieuws te zien met de affiche en de gegevens van het echte toernooi. Zet de beheerder het uit, dan verdwijnt Fluo uit het menu en wordt het weer de gewone zaal. De gegevens van het toernooi en de affiche staan in `src/render/glow.ts` en `public/glow/`; om het uit te proberen zonder beheer: `?fluo` achter het adres.
- **Stickeralbum:** met de knop **Album** bovenaan het menu. Elke leeftijd (U10, U12, senioren) heeft een eigen ploegpagina met een sticker per speler, die je krijgt zodra die speler scoort in een wedstrijd tegen de computer. Een keeper scoort nooit: die sticker krijg je als de keeper 5 ballen tegenhoudt in één wedstrijd (bij de jeugd, waar iedereen eens in doel staat, telt een goal of 5 reddingen). Bij Heren 1 en Dames 1 staat op elke sticker het gezicht van de speler (van de teamfoto's van de Carlsberg 0.0 Hockey League), grijs tot je de sticker hebt. Eerst komen de drie ploegpagina's (U10, U12, senioren), daarna de pagina's met prestaties. De andere stickers verdien je bij elke leeftijd, met prestaties: een eerste goal, winnen op elk niveau, de nul houden, een hattrick, een ruime zege, een ommekeer, een goal uit een strafcorner of strafbal, een shoot-out, in de zaal, in de regen en 's avonds winnen, alle vier de tegenstanders verslaan, winnen met elke leeftijd, trainingsprestaties (foutloze poortjes, 5 strafcorners, 15 passes, 5 reddingen, de shoot-out winnen), het toernooi winnen, online spelen en tennis of padel winnen. Stickers voor goals (de speler die scoort, de eerste goal, een hattrick, een strafcorner of strafbal) krijg je meteen bij de goal: ze verschijnen rechts onder het minikaartje (op tablet en gsm bovenaan, weg van de knoppen). Op het eindscherm staan ze nog eens, samen met de stickers voor het resultaat. Het album wordt per toestel bewaard; er gaat niets naar de server.
- **Tablets:** joystick en knoppen op het scherm.
- **Oude computers en tablets:** bij het laden (*Beeldkwaliteit bepalen…*) meet het spel welke kwaliteitsstand het toestel aankan, en tijdens het spelen blijft het meten hoe vlot het loopt. Hapert het, dan schakelt het stap voor stap grafische details uit: gloed van de lampen, resolutie, schaduwen, eenvoudiger spelers, publiek en belichting, en tot slot 30 beelden per seconde. Spelers die klein in beeld zijn of ver van de camera staan, worden ook op de hoge standen met een lichter model getekend. Loopt het weer vlot, dan zet het ze stap voor stap terug aan. De stand wordt per toestel onthouden. Wordt het beeld niet vlotter door details uit te zetten, dan ligt de grens bij de browser zelf (bv. energiebesparing op batterij beperkt tot 30 beelden per seconde). Dan zet het spel de details terug aan, want lagere kwaliteit helpt dan toch niet. Een scherm of browser die minder dan 60 beelden per seconde toont (bv. 44), geldt als vlot zolang het spel dat ritme bijhoudt; losse haperingen tellen niet mee. Haalt het spel het ritme van het scherm niet, maar is het ook niet echt traag, dan probeert het af en toe een hogere stand. Loopt die ongeveer even vlot, dan blijft ze: de vertraging zat dan niet in het tekenen. Was een hogere stand te zwaar, dan probeert het spel die na 20 seconden en na 1 minuut opnieuw; lukt het twee keer niet, dan blijft het die stand tijdens dat bezoek met rust laten.
- **Sterke grafische kaart:** op een computer vraagt het spel de browser om de aparte grafische kaart te gebruiken in plaats van de zuinige chip in de processor. Loopt het spel op de hoogste stand vlot aan het volle ritme van het scherm én toont de grafische kaart dat ze ruim tijd over heeft, dan schakelt het naar **ultra**: scherper beeld (tot anderhalve keer de pixels van de hoogste stand, nooit meer dan een 4K-beeld), met WebGL scherpere schaduwen, en met WebGPU een zachte achtergrond in herhalingen, bij de opkomst en bij de viering. Het spel meet daarvoor hoe lang de kaart zelf over elk beeld doet; kan de browser dat niet meten, dan blijft het bij de hoogste stand. Wordt het merkbaar trager, of werkt de kaart op ultra bijna aan haar grens, dan gaat het terug (na twee pogingen niet meer). Tablets en gsm's krijgen geen ultra. Op een computer met een recente browser tekent het spel met **WebGPU**, de opvolger van WebGL; op tablets, gsm's en oudere browsers blijft het WebGL, en start WebGPU niet, dan schakelt het spel vanzelf terug. Met `?renderer=webgl` of `?renderer=webgpu` achter het adres kies je zelf; met **F** zie je welke techniek en welke kaart gebruikt worden. Een website kan de grafische kaart niet zelf kiezen: ze kan er alleen om vragen. Tekent de browser toch met de ingebouwde chip van de processor (of zonder kaart), dan staat dat onderaan het menu, met de stappen voor jouw besturingssysteem (Windows, macOS, Linux) om de sterke kaart te gebruiken. Op Windows geeft de melding ook een PowerShell-commando om te kopiëren: het zet dezelfde instelling ("Hoge prestaties"), alleen voor de browser waarin je speelt (Chrome, Edge, Firefox, Brave of Opera), in het register van de gebruiker zelf (`HKCU\Software\Microsoft\DirectX\UserGpuPreferences`), zonder beheerdersrechten. Met × verdwijnt de melding voorgoed op die computer.
- **Kwaliteit nakijken:** druk tijdens het spelen op **F**. Dan verschijnt een regel met de beelden per seconde, de huidige kwaliteitsstand (ultra = -1, 0 = alles aan, 7 = laagst) en waarom die gekozen werd, de tijd die de grafische kaart per beeld nodig heeft, het gemeten ritme van het scherm, de resolutie en de grafische kaart. Met `?kwaliteit=0` achter het adres (bv. `hockey.jbouquet.be/?kwaliteit=0`) staat de kwaliteit vast op die stand (`?kwaliteit=ultra` voor ultra), handig om te testen. Ben je online verbonden, dan staat er een regel **netwerk** bij: de heen-en-terugtijd naar de server en via welk Cloudflare-knooppunt, de tijd naar elke andere speler met erbij of dat **rechtstreeks** gaat of **via de server**, en bij een gast hoe regelmatig de beelden van de maker binnenkomen (met het aantal haperingen in de laatste 5 seconden). Op de testsite en bij lokaal draaien wissel je met `O` en `P` zelf van stand. Met `?simpel` speelt het spel met de eenvoudige spelers in plaats van de 3D-spelermodellen, om te vergelijken. Die eenvoudige spelers zie je ook terwijl de modellen nog laden. Ze zijn niet lichter: ze bestaan uit meer losse stukken, en de browser rekent per stuk.

| Zaalhockey | Training | Multiplayer-lobby |
|---|---|---|
| ![Zaal](screenshots/17-zaal.png) | ![Training](screenshots/16-training.png) | ![Lobby](screenshots/18-lobby.png) |

| Positiespel: uitleg vooraf | Je zone op het veld | Beoordeling na elk kwart (jeugd: na de helft) | Zone van de keeper |
|---|---|---|---|
| ![Uitleg zones](screenshots/19-positiespel-uitleg.png) | ![Zone op het veld](screenshots/20-positiespel-zone.png) | ![Beoordeling](screenshots/21-positiespel-kwart.png) | ![Keeper](screenshots/22-positiespel-keeper.png) |

- **Talen:** het spel is er in het Nederlands, Engels en Frans. Kies de taal bovenaan het startmenu (NL, EN, FR), naast **Album**; het spel laadt dan opnieuw en onthoudt je keuze op dat toestel. Met `?taal=en` of `?taal=fr` achter het adres opent het meteen in die taal. Online leest iedereen de meldingen van de scheidsrechter in de eigen taal, en de omroeper spreekt met een stem van die taal. De namen van de ploegen, en de technische regel onder **F**, blijven Nederlands.

## Tennis en padel

Gantoise is ook een tennis- en padelclub. Bovenaan in het menu kies je daarom de sport: **Hockey**, **Tennis** of **Padel**, en daaronder wat je wilt doen (wedstrijd, training, online). Tennis en padel worden gespeeld op de echte banen rond het hockeyveld: tennis op het gravel achter het tweede hockeyveld, padel op een padelveld naast het clubhuis. In de stijl van Switch Sports, met toetsenbord, controller of aanraakscherm.

- **Tennis:** één tegen één. **Padel:** twee tegen twee, met een computerpartner; de bal mag na de stuit tegen het glas en blijft dan in het spel.
- **Lopen:** je **loopt zelf** naar de bal (stick, pijltjes of ZQSD, joystick op de tablet). Op *Makkelijk* en *Normaal* toont een **blauwe ring** waar je moet staan; de gele ring is waar de bal neerkomt. Voor de jongsten kan je in het menu bij *Lopen* kiezen voor **Vanzelf**: dan loopt je speler zelf naar de bal.
- **Slaan:** **hou** `Spatie` (of `K`) / **A** / SLAAN **in** om de racket naar achter te halen: hoe langer, hoe harder (de krachtmeter loopt op). **Laat los** als de bal bij je is. Te vroeg of te laat en je mist hem, of hij gaat naast of in het net (*TE VROEG!* / *TE LAAT!*); precies op tijd is **PERFECT!** (harder en preciezer). Tijdens het uithalen kies je met de richting waar de bal landt: links/rechts, en vooruit = dieper. Een stippellijn toont de baan. Op *Makkelijk* zegt **NU!** wanneer je moet loslaten.
- **Niveaus:** op *Makkelijk* is het moment ruimer, reikt je racket verder en speelt de tegenstander tragere ballen; op *Moeilijk* moet je precies op tijd zijn en is er geen hulp op het veld. Je padelpartner speelt altijd degelijk. Een **rallyteller** houdt bij hoe lang de rally duurt; hoe langer, hoe groter de kans op een fout aan beide kanten.
- **Gewone slag:** blijft laag over het net (hoe harder, hoe lager); een verre bal sla je harder, niet hoger.
- **Lob:** `J` / **B** / LOB: een hoge boog over de tegenstander.
- **Smash:** een bal die je hoog raakt (boven je hoofd, of in padel hoog na de stuit tegen het glas) wordt vanzelf een **smash**, hard en naar beneden. Komt er een lob aan, dan stuurt de blauwe ring je naar voren om hem te smashen.
- **Opslag:** één keer drukken gooit de bal op, nog eens drukken **als hij bovenaan is** geeft de hardste en preciesste opslag. Richten binnen het servicevak met de pijltjes of de stick. Twee pogingen.
- Telling zoals echt: 15-30-40, gelijk (deuce) en voordeel (AV). Een wedstrijd gaat tot 2, 4 of 6 games (Kort, Normaal, Lang); het niveau en de tegenstander kies je in het menu.
- `Esc` / **Start** pauzeert; na de wedstrijd speel je opnieuw met slaan, of ga je met `Esc` terug naar het menu.
- **Online:** kies bovenaan Tennis of Padel en dan **Multiplayer**. Tennis is 1 tegen 1. Padel kan 1 tegen 1 (elk met een computerpartner), in ploegen (2 tegen 1 of 2 tegen 2) of met z'n tweeën samen tegen de computer. Iedereen ziet het veld vanaf de eigen kant; chat en spraak werken zoals bij hockey. Na de wedstrijd start de maker van de kamer een nieuwe.

## Besturing

Tijdens het spelen staat er geen lijst met alle toetsen in beeld. Er komt telkens één **tip** op het moment dat hij past: "Hou Spatie in en laat los: schieten" met de bal in de cirkel, "L: tackelen" als een tegenstander met de bal dichtbij is, "wissel naar een speler dichter bij de bal", enzovoort. Heb je iets een paar keer gedaan, dan komt die tip niet meer terug (dat wordt per toestel onthouden). De tips noemen de toetsen, de knoppen van de controller of die op het scherm, naargelang waarmee je speelt. Nieuw? Kies in het menu **Leer spelen**: eerst dribbelen door de poortjes en scoren, dan een minuut passen, dan een wedstrijd op makkelijk, met alle tips erbij. Wie het tot het einde doet, krijgt een sticker. Alle toetsen staan onder **?** in het menu.

De toetsen zijn aan te passen in het menu: **?** → *Toetsen aanpassen* (klik op een actie en druk op de nieuwe toets), met ook een linkshandige indeling (lopen met de pijltjes, de bal spelen met de letters links). Hieronder de standaard.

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

**Touchpad op een laptop:** veel laptops zetten het touchpad uit zolang er een toets ingedrukt is (tegen per ongeluk aanraken met de handpalm tijdens het typen). Omdat je bijna altijd een looptoets ingedrukt houdt, komt de beweging dan niet aan en werkt mikken niet. Het spel merkt dat en geeft één keer een tip: zet in Windows bij *Instellingen → Bluetooth en apparaten → Touchpad → Tikken* de touchpadgevoeligheid op *Meest gevoelig*, of gebruik een gewone muis. Onder **F** staat een regel *invoer* die toont of er muisbewegingen binnenkomen tijdens het lopen.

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
| Speeltijd | 2 helften van 4 minuten | 4 kwarten van 2 minuten |
| Middenuitslag | iedereen op eigen helft | idem |
| Vrije slag | tegenstanders op 5 m; op de helft van de tegenstander iedereen op 5 m | tegenstanders op 3 m |
| Vrije slag dicht bij de cirkel | binnen de aanvallende 23 m-zone: bal eerst 5 m verplaatst (ook al dribbelend, bij een self-pass) of door een verdediger geraakt voor hij de cirkel in mag; een pass naar een ploegmaat telt niet | op de hele aanvallende helft: bal eerst 3 m verplaatst of door een verdediger geraakt; via de boarding de cirkel in mag, de weg langs de boarding telt mee voor de 3 m |
| Hoge bal | alleen toegestaan als schot op doel; boven de knie bij een speler = gevaarlijk spel | alleen bij een schot op doel vanuit de cirkel; een hoge pass of een hoge bal van buiten de cirkel is meteen een vrije push voor de tegenstander |
| Slaan | toegestaan (vol opladen = schot) | verboden, alleen pushen: vol opladen geeft een harde push, de stick blijft laag |
| Strafcorner | keeper + 3 verdedigers in de goal, de rest in de andere cirkel; iedereen buiten de cirkel en 5 m van de aangever; de bal wordt buiten de cirkel aangenomen, geen goal voor de bal de cirkel uit was | keeper in de goal, 3 verdedigers achter de achterlijn naast de goal aan de kant weg van de aangever (zoals de FIH-zaalregels), de rest aan de overkant |
| Tijd om bij een strafcorner of strafbal | die wordt eerst uitgespeeld | idem |
| Bal bewust over eigen achterlijn | strafcorner | idem |
| Opzettelijke fout in de cirkel (die een goal verhindert) | strafbal | strafcorner (geen strafbal in U10-zaal) |
| Wissels | altijd, behalve bij een strafcorner | idem |
| Keeper | mag tot 5 m buiten de cirkel | |

Talm je met een vrije slag, een inpush of een andere hervatting, dan verschijnt een aftelling en neemt je speler ze na 8 seconden zelf.

Twee bewuste afwijkingen:
- Het spel gebruikt het **volledige veld**. Echte U10-wedstrijden spelen dwars op een half veld. Daarom ligt de lange corner op de 23 m-lijn en niet op de middellijn.
- **Backstick** bestaat niet in het spel: spelers spelen altijd met de platte kant.

## Regels (senioren)

**Senioren** volgen de FIH-regels, op het veld en in de zaal. Op het veld is dat 11 tegen 11 in 4 kwarten. Bij een strafcorner staan 4 verdedigers + keeper achter de achterlijn, zoals ploegen dat doen: de eerste uitloper net naast de paal aan de kant van de aangever, een tweede ernaast, en twee in de goal bij de palen; de andere verdedigers wachten voorbij de middellijn. Een hoge bal mag, behalve als die gevaarlijk is bij een tegenstander. De keeper mag verder uit de cirkel dan de 5 m van de jeugd. In de zaal blijft het 6 tegen 6, zonder slaan; de bal mag alleen hoog bij een schot op doel, bij een strafcorner staan de verdedigers naast de goal aan de kant weg van de aangever, en een opzettelijke fout in de cirkel is een strafbal. De speeltijd is ingekort zoals bij de jeugd (8 minuten spelen: 4 kwarten van 2 minuten).

## Zelf draaien

Nodig: [Node.js](https://nodejs.org) 18 of nieuwer.

```bash
npm install
npm run dev
```

Open daarna http://localhost:5173. Met `?tests` achter het adres (http://localhost:5173/?tests) draaien de spelregeltests ook in de browser, kort nadat het menu verschenen is. Het resultaat staat in de console en in `document.body.dataset.sim`. Zonder `?tests` laadt de pagina meteen.

De tests draaien ook zonder browser:

```bash
npx tsc --noEmit                                     # typecontrole (npm run check: dit en npm test samen)
npm test                                             # spelregels, tennis/padel, toernooi, statistieken, tactiek, trainingen, talen
python -m unittest discover -s deploy -p "test_*.py" # server: ranglijst en opnieuw verbinden; deployvenster
node scripts/playtest.mjs                            # speelt alle trainingen met een 'kind'-bot, op elk niveau, veld en zaal
```

Op GitHub draaien bij elke push de typecontrole, deze tests en een build (`.github/workflows/ci.yml`).

Op Windows kan je ook `launcher.py` starten: een klein venster dat de server start, de browser opent en het log toont.

### Testen in een onzichtbare browser

`tools/headless.mjs` opent het spel in Edge of Chrome zonder venster (headless) en voert de stappen uit die je meegeeft. Daarna sluit het de browser en al zijn hulpprocessen, en ruimt het de tijdelijke profielmap op. Zonder `--url` dient het zelf de gebouwde versie uit `dist/` op (eerst `npm run build`). Het script heeft Node.js 22 of nieuwer nodig.

```bash
node tools/headless.mjs --click "[data-start]" --wait 3 --measure 8 --shot wedstrijd.png
node tools/headless.mjs --url http://localhost:5173/ --eval "document.body.dataset.sim"
node tools/headless.mjs --help
```

- **Licht voor de computer:** standaard komt `?kwaliteit=6&fps=30` achter het adres (bijna de laagste kwaliteit, hoogstens 30 beelden per seconde). Met `--full` speelt het spel op volle kwaliteit. Tijdens een wedstrijd verbruikt de browser dan ongeveer 0,5 in plaats van 1,4 processorkern.
- **Op de grafische kaart:** de browser tekent met de grafische kaart. Het script start de browser nooit met `--disable-gpu`: dan tekent de processor alles, wat ongeveer de hele CPU kost bij een vierde van de beelden per seconde. Tekent de browser toch in software, dan stopt het script met een melding.
- **Stappen:** `--wait S`, `--click SELECTOR`, `--key TOETS`, `--eval JS`, `--shot BESTAND.png` en `--measure S` lopen in de volgorde waarin je ze geeft. `--measure` toont de getekende beelden per seconde, hoe bezet de hoofdthread is en hoeveel processorkernen de browser gebruikt. Fouten en waarschuwingen uit de console van de pagina verschijnen meteen. `--help` toont ook de andere opties (gsm-formaat, opname van het laden, videogeheugen).

Voor metingen in een echt venster (Edge of Firefox), per venstergrootte en kwaliteitsstand, is er `tools/realbench.mjs`.

#### Belastingsmeter

Dubbelklik op `tools/loadmon/start.bat` (of `node tools/loadmon/loadmon.mjs`) voor een pagina die live toont hoe druk elke grafische kaart en elke processorkern is. Dat werkt ook terwijl je zelf speelt. Met "Start de test" speelt de meter het spel automatisch: laden, starttest, menu, opstelling en wedstrijd, en als je wil ook een doelpunt en de tijd per beeld op elke kwaliteitsstand. Daarna staat er wat de rem was: de grafische kaart, de hoofddraad van het spel of iets anders.

- Alleen voor Windows met Edge en Node.js 22 of nieuwer. Het spel moet de testfuncties hebben: devhockey, `npm run dev` of een lokale build.
- **Veld of zaal:** onder "Waar" kies je waar de testwedstrijd gespeeld wordt.
- **Zuinige kaart:** de meter zet de Windows-instelling voor Edge even op de ingebouwde kaart en zet ze na het laden terug.
- **Nagebootste gsm:** een klein scherm, WebGL en een vier keer tragere processor. De grafische kaart blijft die van de pc.
- De resultaten komen in `tools/loadmon/results/` (niet in git) en staan onderaan de pagina.

Met `?fps=30` achter het adres (20 tot 240) tekent het spel hoogstens zoveel beelden per seconde, ook in een gewone browser. De kwaliteit past zich dan niet meer automatisch aan, net als bij `?kwaliteit=`.

### 3D-modellen en beelden opnieuw maken

De spelers, het publiek, de mensen langs de lijn, de bomen en de auto's maak je met de scripts in `tools/blender/` (Blender 4.5 LTS; voor mensen ook de add-on MPFB met de MakeHuman-bestanden). Hoe je elk script start, staat bovenaan het script; `tools/blender/make_lod.py` somt alle spelermodellen op. Verklein daarna de spelermodellen met `python tools/pack_glb.py public/models/mh/*.glb` (Pillow en numpy). `npm run bake:env` berekent de zachte schaduwen van de clubgebouwen opnieuw (na een wijziging in `club.ts`), en `tools/opening.mjs` maakt de beelden waarmee de pagina opent (`public/opening/`).

### Multiplayer, statistieken en beheer lokaal

Die komen van `deploy/serve.py` (alleen de standaardbibliotheek van Python). Start die naast de Vite-server; Vite stuurt `/ws`, `/api` en `/admin` erdoor:

```bash
npm run build
python deploy/serve.py --port 8766 --site dist --data deploy/data-local
```

## Online zetten (Raspberry Pi)

Het spel is een statische site plus het kleine Python-servertje voor de lobby en de statistieken. Het draait op een Raspberry Pi achter een Cloudflare-tunnel. Alle spellogica draait in de browser; bij multiplayer rekent de browser van de kamermaker de wedstrijd uit. De wedstrijd zelf gaat rechtstreeks van browser naar browser (WebRTC), zodat ze niet langs Cloudflare en de server om moet; de server brengt de spelers alleen samen. Lukt een rechtstreekse verbinding niet (sommige school- of bedrijfsnetwerken), dan geeft de server de berichten door zoals vroeger.

Zie [deploy/SETUP.md](deploy/SETUP.md) voor de installatie, het deployvenster (`deploy/deploy_hockey.py`), de testsite https://devhockey.jbouquet.be en de afscherming op de Pi (de app mag alleen in haar map `data/` schrijven).

## Beheerpagina

Op `/admin` (er staat ook een link onderaan het startmenu) zie je:
- bezoeken per dag, unieke bezoekers en bots;
- per unieke bezoeker het soort toestel (computer, tablet, gsm, tv), de browser en het besturingssysteem, ruw afgeleid uit de User-Agent en 90 dagen bewaard;
- hoeveel wedstrijden, trainingen, multiplayerwedstrijden, tennis- en padelwedstrijden er gespeeld zijn, en het aantal goals;
- de gekozen moeilijkheid, tegenstander en spelvorm.
- bovenaan de schakelaar **Fluo-editie**: aan of uit voor iedereen (bewaard in `data/flags.json`, het spel leest hem bij het opstarten via `/api/flags`).

IP-adressen worden niet bewaard, alleen tellingen. Er is geen standaardwachtwoord: zonder wachtwoord staat `/admin` uit. Op de Pi vul je het in bij **Admin password** in het deployvenster (elke lengte, alle tekens). Lokaal zet je de omgevingsvariabele `HOCKEY_ADMIN_PASSWORD` voor je `serve.py` start.

## Opbouw van de code

```
src/
  boot.ts     start: eerst de taal en de tekentechniek, dan main.ts, dat alles aan elkaar knoopt
  i18n/       de talen: i18n.ts (de Nederlandse tekst is de sleutel), en.ts, fr.ts
  sim/        spelregels en simulatie (los van de weergave, 60 stappen per seconde)
    match.ts    de wedstrijd: klok, stand, spelers bewegen, schoten en passes; de onderdelen hieronder werken erop
    control.ts  de mensen: knoppen, opladen, richten, welke speler je bestuurt
    ball-play.ts  de bal tussen de spelers: rollen, reddingen, aannemen, tackles, fouten
    set-pieces.ts spelhervattingen: wie neemt ze, waar staat iedereen, strafcorner en strafbal
    squad.ts    opstelling, wie op de bank zit, wissels, plaatsen voor de middenuitslag
    ceremony.ts opkomst en doelpuntviering
    gates.ts    de training met poortjes
    net-snapshot.ts  wat de maker van een kamer naar de anderen stuurt
    interpolation.ts vloeiend tekenen tussen twee simulatiestappen
    events.ts   gebeurtenissen voor beeld, geluid en omroeper
    rules.ts    bal uit, vrije slag, strafcorner, strafbal
    ai.ts       de computerspelers
    pitch.ts    afmetingen veld en zaal
    category.ts leeftijdscategorieën: regels per categorie (veld en zaal) en de spelersnamen
    gantoise.ts de kern van Heren 1 en Dames 1
    looks.ts, skills.ts  uiterlijk en eigenschappen van de spelers
    tactics.ts  opstellingen en speelstijlen
    stats.ts    statistieken en speler van de wedstrijd
    drills.ts   shoot-out en de trainingen met pogingen
    weather.ts  regen en avond
    simtest.ts  spelregeltests
  render/     Three.js-weergave: HUD, geluid, omroeper (announcer.ts), kwaliteit (quality.ts, calibrate.ts, startcheck.ts: de meting bij het laden), en:
    stage.ts    het stadion of de hal klaarzetten en de programma's voor de grafische kaart voorbereiden; still.ts (het stilstaande beeld intussen)
    world.ts    veld, doelen, licht en weer; club.ts (de Gantoise-club), hall.ts (de zaal), stands.ts (borden en publiek), turf.ts (veld en lucht)
    actors.ts   alles wat beweegt: spelers (rig.ts, gait.ts, body.ts, realbody.ts), scheidsrechters (umpire.ts), bal, stof (spray.ts)
  camera/     camerastandpunten
  input/      toetsenbord, controller, aanraakscherm
  net/        multiplayer: verbinding, lobby, spraak (WebRTC)
  racket/     tennis en padel: telling, bal, slagen en computerspelers (sim.ts), weergave (view.ts), scorebord (hud.ts), tests (racktest.ts)
  game/       de spelvormen rond de wedstrijd: online spelen (online.ts), tennis en padel (racket-mode.ts),
              trainingen en ranglijst (training.ts), toernooi (tournament.ts, cup.ts), menukeuzes (settings.ts),
              stickeralbum (album.ts), tips op het juiste moment (tips.ts), Leer spelen (learn.ts), het laden (startup.ts, loading.ts),
              het menu (menu.ts), het einde van een wedstrijd of periode (match-end.ts), bewaren op het toestel (storage.ts)
  ui/         schermen: einde wedstrijd, opstelling bij de opkomst, training, toernooi, toetsen, album
scripts/      test.mjs: de tests in Node; i18n-check.mjs: staat elke tekst in elke taal?; playtest.mjs: de trainingen met een bot
tools/        meten en testen in de browser, en de 3D-modellen en beelden maken (blender/)
docs/         onderzoek naar de graphics
deploy/       serve.py (server, lobby, ranglijst, statistieken, beheer), het deployvenster, en hun tests
public/       spelermodellen (models/mh/), stadion en omgeving (models/env/), portretten (players/), openingsbeelden (opening/), sponsorlogo's, publieksgeluiden (sounds/), het Gantoise-logo en de app-iconen
```

Gebouwd met [Three.js](https://threejs.org), TypeScript en [Vite](https://vitejs.dev).

## Met dank aan

- Spelers, publiek en mensen langs de lijn: gemaakt met [MakeHuman / MPFB](https://static.makehumancommunity.org) (de gebruikte onderdelen zijn CC0).
- De oudere spelermodellen (alleen nog met `?ubc`): [Universal Base Characters van Quaternius](https://quaternius.com) (CC0, zie `public/models/ubc/LICENSE-Quaternius-CC0.txt`).
- Texturen en lucht van de clubomgeving: [Poly Haven](https://polyhaven.com) (CC0, zie `public/models/env/CREDITS.md`).
- Publieksgeluiden: [BigSoundBank](https://bigsoundbank.com) van Joseph Sardin (CC0, zie `public/sounds/LICENSE-BigSoundBank-CC0.txt`).
- Hockey club Gantoise voor de kleuren. Het spel is een fanproject en geen officieel product van de club.
