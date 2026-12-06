# Iris Studio

Fotobewerkingsprogramma voor irisfotografie: van macrofoto van een oog naar een
printklaar kunstwerk. Draait volledig lokaal in de browser; foto's verlaten de
computer nooit.

## Werkwijze voor Claude

- **Werk waar mogelijk altijd met agents die meebouwen, en laat die agents op
  Fable draaien** (`model: "fable"` bij de Agent-tool). Splits het werk zo dat
  elke agent eigen bestanden heeft en start onafhankelijke agents tegelijk.
- Twee agents bewerken nooit hetzelfde bestand. Gedeelde afspraken staan in
  `src/core/` en in de `types.ts`-bestanden; wijzig die alleen vanuit de
  hoofdsessie.
- Alles moet echt werken: test in de browser voordat je iets af noemt.

## Voor wie

De gebruiker is een oudere irisfotograaf zonder Photoshop-kennis. Daarom:

- Overzichtelijk en simpel aan de oppervlakte: grote tekst, grote knoppen, één
  duidelijke volgende stap. Alle teksten in gewoon Nederlands, geen vakjargon.
- Wel volledig in mogelijkheden: geavanceerde opties staan achter "Meer opties"
  (`<Section advanced>`), niet weggelaten.
- Elke optie heeft een uitlegtekst (`help`-prop, verplicht op alle controls in
  `src/ui/controls.tsx`). Elke stap heeft een `intro` en `howTo` in
  `src/ui/steps/index.ts`. De ingebouwde uitleg/tutorial wordt daaruit opgebouwd.

## Apparatuur

Canon EOS 450D (12,2 MP, 4272 x 2848, APS-C, .CR2 14-bit) met Tamron SP AF Di
90mm f/2.8 macro (1:1). Een beeldvullende iris is ongeveer 2300 px breed.

## Techniek

- Vite + React + TypeScript, state in zustand + immer, WebGL2 voor beeld.
- Er is geen Node op deze machine: gebruik **bun** (`C:\Users\Admin\.bun\bin`).
  - `bun run --bun dev` start de dev-server
  - `bun run --bun build` controleert types en bouwt
  - `bun x --bun vitest run` draait de tests
- Pixels: `Raster` = RGBA, 16-bit, sRGB-gecodeerd (zie `src/core/types.ts`).
  Grote pixelbuffers staan in `src/core/assets.ts`, nooit in de store.

## Mappen

- `src/core/` gedeelde types, store (met ongedaan maken), assets, meetkunde
- `src/io/` importeren (JPEG/PNG/TIFF/CR2), exporteren, projectbestand
- `src/detect/` automatische iris- en pupildetectie
- `src/heal/` reflecties verwijderen
- `src/render/` WebGL2-weergave en export; `src/render/effects/` de effecten
- `src/compose/` sjablonen voor de compositie
- `src/upscale/`, `src/stack/` opschalen en focus stacking
- `src/ui/` schil, controls, en per stap een paneel in `src/ui/steps/`
- `src/demo/` kunstmatige testirissen (er zijn nog geen echte foto's)

## Uitgeven

De gebruiker wil een gewoon programma op de pc, niet iets dat in Edge of een
andere browser draait. Daarom is Iris Studio ingepakt met Electron (eigen
venster, eigen ingebouwde motor, niets anders nodig op de computer).

`bun run --bun release` (`scripts/build-desktop.ts`) maakt:

- `release/Iris Studio installeren.exe`: dit krijgt de buurvrouw. Nederlandse
  installatie (Inno Setup, `installer/iris-studio.iss`) zonder beheerdersrechten,
  met keuze voor de map, een pictogram op het bureaublad en het startmenu, en
  een verwijderprogramma.
- `release/Iris Studio/`: de programmamap waar het installatiebestand van wordt
  gemaakt

`desktop/main.cjs` is het startbestand: het serveert de app op `iris://app/`,
en toont bij opslaan het gewone "Opslaan als"-venster van Windows (de app valt
terug op een download omdat `showSaveFilePicker` daar is uitgezet).

### Bijwerken (updates)

De code staat in een openbare GitHub-repo (`irisRepo` in `package.json`). In het
programma zit rechtsboven de knop "Bijwerken" (`src/ui/UpdateButton.tsx`). Er
wordt nooit automatisch gecontroleerd: alleen na een klik vraagt
`desktop/update.cjs` de laatste uitgave op bij GitHub, haalt het
installatiebestand op en start het met `/SILENT /UPDATE=1`. De installatie wacht
tot het programma dicht is (`PrepareToInstall` in de .iss) en start het daarna
opnieuw. De afspraak tussen scherm en programma staat in `src/core/desktop.ts`
en `desktop/preload.cjs`.

- Nieuwe versie uitbrengen: `bun run --bun uitgeven 1.0.1 "Wat er nieuw is"`
  (`scripts/publish.ts`): versienummer in `package.json`, tests, bouwen, commit,
  tag, push en een GitHub-uitgave met het installatiebestand. De tekst komt in
  het venster onder "Wat is er nieuw", dus schrijf hem in gewoon Nederlands.
- Het versienummer staat alleen in `package.json`.
- Testen zonder GitHub: zet `IRIS_UPDATE_URL` op een eigen adres dat hetzelfde
  antwoord geeft als `releases/latest` (tag_name, body, assets met name, size en
  browser_download_url). Logboeken: `%APPDATA%\Iris Studio\bijwerken.log` en
  `installatie.log`.
- `testdata/`, `handover/`, `release/` en `build/` staan niet in de repo.

- Sluit het programma voordat je opnieuw bouwt, anders is de map vergrendeld.
- Testen: start de exe zoals een dubbelklik (`Start-Process`) met
  `--remote-debugging-port=9333`; stuur hem daarna aan
  via die poort (foto laten vallen, opslaan, venster sluiten).
- Installatie testen zonder iets achter te laten: `/VERYSILENT /DIR="..."` naar
  een testmap, daarna `unins000.exe /VERYSILENT`.
- Schrijf geen bestanden met backslashes via een bash-heredoc: die vallen weg.
- `launcher/` en `scripts/build-exe.ts` zijn de oude aanpak (een exe die de app
  in een Edge-venster opende). Niet meer gebruiken.
