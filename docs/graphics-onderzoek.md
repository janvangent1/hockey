# Graphics: wat kan er nog beter?

Onderzoek van december 2026. Doel: het spel mooier maken zonder dat het nodeloos zwaarder wordt. Elke verbetering moet dus passen in het bestaande kwaliteitssysteem (niveaus −1, ultra, tot en met 7, `src/render/quality.ts`), zodat een tablet of oude laptop ze gewoon overslaat.

## Hoe het nu gemaakt is

Bijgewerkt op 29 december 2026: veel van de voorstellen hieronder zijn intussen uitgevoerd. Bij elk punt staat hoe het ervoor staat.

- **Spelers:** 3D-mensen gemaakt met MakeHuman (CC0) in Blender (`tools/blender/make_player.py`), als glTF in `public/models/mh/`: volwassenen en kinderen, keepers en scheidsrechters, elk met een lichtere versie (LOD) voor ver weg. Het tenue is een eigen mesh; strepen, naam, nummer en sponsors komen uit `src/render/kit.ts`. De bewegingen zijn procedureel (`rig.ts`). De oude modellen van Quaternius krijg je nog met `?ubc`.
- **Stadion en club:** in code opgebouwd (`club.ts`, `stands.ts`, `world.ts`) en bij het laden samengevoegd tot een paar grote meshes (`mergeStatic`). Clubhuis, sporthallen en padel hebben gebakken schaduw; publiek, mensen langs de lijn, bomen en auto's zijn in Blender gemaakt; muren, paden en gras hebben fototexturen van Poly Haven.
- **Licht:** een echte buitenlucht als omgeving, een zon met schaduwen, eenmalig getekende stadionschaduwen op veld en gras, en buiten de kleuren zoals op tv-beelden (`look.ts`).

## Al opgelost op deze branch

**De witte "berg" achter het stadion.** Vanaf een camera die ver van het midden staat (de overzichtsbeelden, sommige herhalingen) stond er een grote witte driehoek in de lucht. De hemelkoepel (straal 360 m) stond vast in het midden van het veld, en de camera ziet maar 400 m ver. Stond de camera meer dan 40 m van het midden, dan viel een stuk van de koepel weg en verscheen de lichte achtergrond. Nu beweegt de koepel mee met de camera, zoals een skybox, en wordt hij niet meer samengevoegd met het vaste stadion. Dit kost niets extra.

## Wat het meeste oplevert voor zo weinig mogelijk rekenwerk

Gerangschikt van beste ruil (mooi tegenover zwaar) naar minst goede. De beschrijvingen zijn die van het oorspronkelijke onderzoek.

1. **Gebakken schaduw en licht voor het stadion (ambient occlusion, lightmaps).** Dit is de grootste winst. Nu ziet alles er een beetje "plat" uit: muren, tribunes en daken hebben geen zachte schaduw in hoeken, onder overkappingen of aan de voet van een muur. Die schaduw kun je één keer vooraf berekenen ("bakken") en als textuur of vertexkleur meegeven. In het spel kost dat bijna niets, omdat het een vaste kleur is en er niets per beeld berekend wordt. Daarvoor heb je Blender nodig: het stadion opbouwen of importeren, bakken, en als glTF exporteren. Een lichtere variant: de AO in vertexkleuren bakken met een script, zonder texturen.
   - **Stand:** gedaan voor clubhuis, sporthallen en padel (`baked.ts`, `npm run bake:env`); ook de spelers hebben ingebakken schaduw.
2. **Een zachte contactschaduw onder elke speler.** Een donkere, zachte vlek onder de voeten. Spelers staan dan echt op het veld, ook op tablets en gsm's waar de echte schaduwen uitstaan. Het kost één vlakje per speler.
   - **Stand:** gedaan.
3. **Echte kleding voor de spelers.** Van dichtbij (vieringen, herhalingen, "mijn speler") zie je het meest dat het tenue geschilderd is: de strepen zijn vlekkerig en het rugnummer is wazig. Beter: een apart shirt, broek en kousen als mesh op hetzelfde skelet, met een echte textuur voor de strepen, het nummer en de naam (scherp, gemaakt met een canvas zoals nu). Daarvoor heb je Blender nodig om de kleding te modelleren en de gewichten van het skelet over te zetten. Het kost een paar extra draw calls per speler; op lage niveaus kan het geschilderde tenue blijven.
   - **Stand:** gedaan, met de MakeHuman-spelers.
4. **Detail in de kunstgrasmat.** Een fijne vezel-textuur en een lichte glans (een nat veld blinkt), met lijnen die niet perfect wit zijn. Dat is goedkoop: één kleine herhalende textuur.
   - **Stand:** gedaan: vezels en glans (`turf.ts`), versleten witte lijnen.
5. **Een publiek van poppetjes in plaats van blokjes.** Eenvoudige low-poly figuurtjes, instanced zoals nu, die bij een goal opspringen via de vertex-shader. Weinig extra kost.
   - **Stand:** gedaan (`crowd.glb`); ze springen op bij een goal.
6. **Nabewerking alleen waar ze telt.**
   - FXAA of SMAA, enkel wanneer de gewone anti-aliasing (MSAA) uitstaat.
   - Bloom alleen 's avonds en in de fluo-editie (lichtmasten, blacklight).
   - GTAO (echte ambient occlusion op het scherm) alleen in ultra.
   - **Stand:** bloom (WebGPU, avond en fluo) en onscherpe achtergrond in herhalingen op ultra (`post.ts`). GTAO is geprobeerd en weggelaten: te duur. FXAA/SMAA niet gedaan.
7. **Kleinere bestanden en minder detail in de verte.** glTF met meshopt-compressie en KTX2-texturen laden sneller en gebruiken minder geheugen op de grafische kaart. Een eenvoudiger spelermodel (LOD) voor spelers ver van de camera.
   - **Stand:** LOD voor verre spelers gedaan; modellen gaan gzip-verkleind over het net en hun texturen zijn WebP. Meshopt en KTX2 niet.

## Blender: ja, voor spelers en gebouwen

**Stand:** gekozen en in gebruik, zonder scherm, met de scripts in `tools/blender/`.

Het spel laadt al glTF-modellen (de spelers), dus modellen uit Blender passen er zonder ombouw in. Blender is gratis.

- **Spelers (punt 3):** Blender is hier echt nodig voor kleding, skin weights en een LOD-versie.
- **Stadion en clubhuis (punt 1):** Blender is nodig om licht en AO te bakken. De vormen zelf kunnen uit de huidige code komen (exporteren naar glTF) of opnieuw gemodelleerd worden naar de luchtfoto's.

Er zijn twee manieren van werken:

- **Met de hand in Blender:** de mooiste resultaten, maar je moet Blender leren.
- **Blender zonder scherm ("headless"):** ik schrijf Python-scripts (`bpy`) die Blender op de achtergrond draait: modellen opbouwen, bakken, exporteren. Dat is herhaalbaar en zit mee in git. Blender moet daarvoor wel op de computer staan (±1 GB).

## De Rust-versie van Blender (Forma)

Gevraagd: zou [Forma](https://github.com/Maathony/forma-rust-blender-) helpen? Het is een fork van een heel nieuw project. Het is een kleine modelleerkern in Rust (±2 MB, ook als npm-pakket) die met een korte scripttaal vormen maakt: dozen, cilinders, afronden, gaten maken (booleans), hol maken. Daarna exporteert het naar glTF. Het is gebouwd voor AI-agenten en vervangt het modelleergedeelte van Blender zonder scherm.

**Waar het wel bij kan helpen:** harde vormen zoals tribunes, doelen, banken, dakranden en lichtmasten, als script beschreven en als glTF bewaard.

**Waar het niet bij helpt:**

- **Geen riggen of animatie:** geen skelet, geen skin weights en geen animatie. Voor de spelers (punt 3) is het dus niet bruikbaar.
- **Geen bakken:** geen licht of AO in texturen. Het heeft wel een eigen voorbeeldrenderer, maar die maakt alleen plaatjes. Voor punt 1, de grootste winst, helpt het dus ook niet.
- **Al opgelost in onze code:** het stadion wordt al uit vormen in code opgebouwd en samengevoegd. Forma zou dat werk verplaatsen, niet mooier maken. Wat er nu mist, is licht en materiaal, niet de vorm.
- **Nieuw en onbewezen:** de cijfers in de README komen van de makers zelf. Een onbekend pakket met `npx` draaien geeft het volledige toegang tot de computer; dat doe ik niet zonder dat het nagekeken is.

**Besluit:** voor dit spel is het geen goede vervanging van Blender. Het kan later eventueel handig zijn voor losse objecten, maar het lost de echte zwakke punten niet op.

## Wat nog open staat

Van de voorstellen blijven over: FXAA of SMAA waar MSAA uitstaat, en meshopt- en KTX2-compressie.

Meten gebeurt met `tools/headless.mjs --measure` en `tools/realbench.mjs`; `node scripts/test.mjs` controleert de regels van de automatische kwaliteit, niet het beeld.
