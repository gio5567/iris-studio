# Iris Studio

Fotobewerkingsprogramma voor irisfotografie: van macrofoto van een oog naar een
printklaar kunstwerk. Het is een gewoon Windows-programma; foto's blijven op de
eigen computer.

## Installeren

Download bij [Releases](../../releases/latest) het bestand
**Iris.Studio.installeren.exe** en dubbelklik erop. Verschijnt "Windows heeft uw
pc beschermd", kies dan "Meer informatie" en "Toch uitvoeren".

## Bijwerken

In het programma zit rechtsboven de knop **Bijwerken**. Die kijkt of er een
nieuwe versie is en installeert hem.

## Zelf bouwen en een nieuwe versie uitbrengen

Nodig: [bun](https://bun.sh), git en de GitHub-tool (`gh auth login`).

    bun install
    bun run --bun dev                     de app in de browser, om te ontwikkelen
    bun x --bun vitest run                de tests
    bun run --bun release                 het installatiebestand in de map release
    bun run --bun uitgeven 1.0.1 "Wat er nieuw is"

`uitgeven` verhoogt het versienummer, test, bouwt, zet alles op GitHub en maakt
daar de uitgave. Daarna vindt de knop Bijwerken de nieuwe versie.
