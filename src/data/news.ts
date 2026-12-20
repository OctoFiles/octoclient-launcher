import type { NewsItem } from "../lib/types";

/**
 * Curated local feed — always available offline.
 * A remote feed can be configured in the settings; its items are merged by id.
 */
export const NEWS_ITEMS: NewsItem[] = [
  {
    id: "octo-0-7-15",
    title: "OctoClient 0.7.15 — Grafikkarte jetzt wirklich an",
    category: "update",
    version: "0.7.15",
    date: "2026-12-09",
    summary:
      "Die Abschaltung aus 0.7.12 wurde beim Selbst-Update vom alten Prozess mitgeschleppt. Jetzt löscht der Launcher sie beim Start. Die Figur zeichnet außerdem wieder in jedem Bild.",
    body: [
      "Ein Selbst-Update startet die neue Fassung aus der alten. Dabei erbt der neue Prozess die Umgebung des alten — auch den Schalter, der WebKit die Grafikkarte wegnehmen sollte. Deshalb hat 0.7.14 den Schalter zwar nicht mehr gesetzt, ihn aber noch gehabt.",
      "0.7.15 räumt den Schalter beim Start weg, bevor WebKit ihn liest. Gemessen danach: rund 10 Prozent eines Kerns statt 97.",
      "Die 3D-Figur zeichnete seit 0.7.13 nur 30-mal pro Sekunde. Auf einem 120-Hz-Bildschirm sieht das zäh aus. Sie zeichnet wieder in jedem Bild.",
    ],
    tags: ["Launcher", "Performance"],
  },
  {
    id: "octo-0-7-14",
    title: "OctoClient 0.7.14 — Lag-Ursache gefunden: Grafik wieder über die GPU",
    category: "update",
    version: "0.7.14",
    date: "2026-12-09",
    summary:
      "Seit 0.7.12 hat der Launcher WebKit die schnelle Bildausgabe abgeschaltet. Jetzt zeichnet er wieder auf der Grafikkarte – gemessen mit rund einem Zehntel der Prozessorlast.",
    body: [
      "Die Abschaltung kam in 0.7.12 dazu und sollte eine schwarze Figur auf NVIDIA-Karten verhindern. Sie hat aber den ganzen Fensteraufbau auf die CPU gelegt: ein voller Kern Dauerlast, deshalb das Ruckeln.",
      "In 0.7.11 war die Zeile nicht da. Gemessen mit derselben 0.7.13: ohne sie 10 % eines Kerns, mit ihr 97 %.",
    ],
    tags: ["Launcher", "Performance"],
  },
  {
    id: "octo-0-7-13",
    title: "OctoClient 0.7.13 — ruhiger, weniger Last",
    category: "update",
    version: "0.7.13",
    date: "2026-12-09",
    summary:
      "Die 3D-Figur und der Sternenhimmel zeichnen nicht mehr unnötig oft, und die Unschärfe der Glasflächen kostet weniger.",
    body: [
      "Die Bühne zeichnet im Hintergrund keine Bilder mehr und läuft mit weniger Bildern pro Sekunde. Damit entfällt der größte Teil der Dauerlast, die den Launcher zäh gemacht hat.",
    ],
    tags: ["Launcher", "Performance"],
  },
  {
    id: "octo-0-7-12",
    title: "OctoClient 0.7.12 — Mod-Update erkennt jede neue Datei",
    category: "update",
    version: "0.7.12",
    date: "2026-12-09",
    summary:
      "Der Update-Knopf für die Mod vergleicht jetzt die Prüfsumme der Datei, nicht mehr nur die Versionsnummer.",
    body: [
      "Jede Mod-Fassung heißt 1.0.0. Vorher hat der Launcher nur diesen Text gesehen und die Mod als aktuell gemeldet. Jetzt zählt der Inhalt der Jar: Ist die Prüfsumme anders als online, gilt sie als Update.",
    ],
    tags: ["Launcher", "Updates"],
  },
  {
    id: "octo-0-7-11",
    title: "OctoClient 0.7.11 — Test des reparierten Downloads",
    category: "update",
    version: "0.7.11",
    date: "2026-12-08",
    summary:
      "Diese Fassung ändert nur diese Notiz. Wenn sie nach dem Update hier steht, lief der Download über 30 Sekunden hinaus sauber durch.",
    body: [
      "Der Launcher hat sein Paket geladen, die SHA-256-Prüfsumme geprüft und sich selbst ausgetauscht. Genau dieser Weg war vorher nach 30 Sekunden abgebrochen.",
    ],
    tags: ["Launcher", "Updates"],
  },
  {
    id: "octo-0-7-10",
    title: "OctoClient 0.7.10 — Download bricht nicht mehr ab",
    category: "update",
    version: "0.7.10",
    date: "2026-12-08",
    summary:
      "Große Pakete liefen vorher nach 30 Sekunden in einen Netzwerkfehler. Jetzt dürfen Launcher- und Mod-Download so lange laufen, wie sie brauchen.",
    body: [
      "Ursache war eine Frist von 30 Sekunden auf allen Anfragen des Launchers. Sie galt auch für den Datei-Download selbst, deshalb stoppte der Balken bei etwa 70 bis 80 Prozent.",
      "Für Downloads gilt jetzt nur noch eine Frist von 30 Sekunden für den Verbindungsaufbau. Ein Abbruch mitten im Laden wird dadurch nicht mehr ausgelöst.",
    ],
    tags: ["Launcher", "Updates"],
  },
  {
    id: "octo-0-7-9",
    title: "OctoClient 0.7.9 — Update-Knopf testen",
    category: "update",
    version: "0.7.9",
    date: "2026-12-08",
    summary:
      "Reine Testfassung: neu ist nur diese Notiz. Sie zeigt, dass der Update-Knopf von 0.7.8 auf 0.7.9 wirklich durchläuft.",
    body: [
      "Launcher und Mod laden ihre Pakete jetzt von octoclient-api.octoclient.workers.dev. Das Freundes-System bleibt unverändert.",
      "Wenn du diese Notiz nach dem Update liest, hat der Launcher sein Paket selbst geladen, die SHA-256-Prüfsumme geprüft und sich ausgetauscht.",
    ],
    tags: ["Launcher", "Updates"],
  },
  {
    id: "octo-0-7-8",
    title: "OctoClient 0.7.8 — Test-Update",
    category: "update",
    version: "0.7.8",
    date: "2026-12-08",
    summary:
      "Eine kleine Fassung: sie prüft den Update-Weg von 0.7.7 auf 0.7.8 über die OctoClient-API. Wer sie hier stehen hat, hat den Selbst-Update erfolgreich hinter sich.",
    body: [
      "Inhaltlich bleibt fast alles wie in 0.7.7. Geändert hat sich vor allem der Weg dorthin: der Launcher meldet sich, lädt sein eigenes Paket, prüft die SHA-256-Prüfsumme und tauscht sich dann selbst aus.",
      "Wer diese Notiz liest, hat den Sprung also schon geschafft – ab hier ist die Versionsanzeige unter Einstellungen → Updates der schnellste Weg zu prüfen, welche Fassung gerade läuft.",
    ],
    tags: ["Launcher", "Updates"],
  },
  {
    id: "octo-0-7-6",
    title: "OctoClient 0.7.6 — der Launcher aktualisiert sich selbst",
    category: "update",
    version: "0.7.6",
    date: "2026-12-05",
    summary:
      "Neue Versionen liegen ab jetzt auf der OctoClient-API: der Launcher fragt dort nach, prüft die SHA-256-Prüfsumme und installiert sich mit einem Klick. Dazu Klick-Töne und ein eigener Tab für Haustiere.",
    body: [
      "Unter Einstellungen → Verhalten → Updates steht neben der Version jetzt „Herunterladen & installieren“. Der Launcher holt sich die neueste Fassung von der OctoClient-API, zeigt den Fortschritt in einem Balken und prüft die Datei vor dem Start über ihre SHA-256-Prüfsumme.",
      "Unter Linux tauscht sich die AppImage selbst aus und startet neu; deb- und rpm-Pakete installiert der Launcher selbst über den Paketmanager (einmal Passwort), danach startet er neu. Unter Windows läuft der NSIS-Installer im Hintergrund und startet den Launcher danach neu.",
      "Steht für dein System (noch) kein Paket bereit, zeigt der Launcher kein Update an, statt einen Knopf ins Leere zu führen. Jede Plattform lädt ihre eigene Datei, die Anzeige bleibt trotzdem eine gemeinsame Version.",
      "Beim Start prüft der Launcher automatisch – abschaltbar über „Automatisch aktualisieren“. Die Mod aktualisiert sich weiterhin selbst beim Spielstart.",
      "Neu in der Oberfläche: kurze, leise Klick-Töne für Buttons, Tabs und Schalter, ein- und ausschaltbar in den Einstellungen unter Darstellung → Klang.",
      "Bei den Cosmetics gibt es jetzt einen eigenen Tab „Pets“: Hunde, Fledermäuse, Schmetterlinge und die übrigen Begleiter liegen nicht mehr zwischen den Accessoires, die sich damit wieder auf Hüte und echte Accessoires beschränken.",
    ],
    tags: ["Launcher", "Updates", "Cosmetics"],
  },
  {
    id: "octo-0-7-5",
    title: "Updates ohne Store: wie der Launcher aktuell bleibt",
    category: "info",
    version: "",
    date: "2026-12-04",
    summary:
      "Die neueste Fassung liegt als Manifest plus Dateien auf der OctoClient-API. Der Launcher vergleicht Versionen, lädt nur sein eigenes Paket und prüft es, bevor er es startet.",
    body: [
      "Die API liefert eine kleine latest.json mit Version, Notizen und je Plattform Dateiname, Größe und SHA-256. Die eigentlichen Pakete liegen daneben im Speicher und werden nur beim Update geladen.",
      "Linux: AppImage, .deb und .rpm. Windows: NSIS-Setup. Jedes System bekommt genau die Datei, die es installieren kann.",
      "Ist die Prüfsumme falsch oder bricht der Download ab, wird nichts installiert – der Launcher bleibt auf der alten Version und meldet den Fehler.",
      "Die Windows-Warnung von SmartScreen bleibt bei unsignierten Installern bestehen; eine Signatur ist weiterhin nicht eingerichtet.",
    ],
    tags: ["Updates", "Windows", "Linux"],
  },
  {
    id: "octo-0-7-4",
    title: "OctoClient 0.7.4 — Cosmetics sind zurück, mit eigener Ansicht",
    category: "update",
    version: "0.7.4",
    date: "2026-11-27",
    summary:
      "Capes, Hüte, Wings und mehr wieder auswählbar: der Skin-Tab hat jetzt zwei Ansichten – „Skin“ und „Capes & Cosmetics“ mit Live-Vorschau.",
    body: [
      "Oben im Skin-Tab wechselst du zwischen „Skin“ und „Capes & Cosmetics“ – nichts ist mehr hinter einem Fenster versteckt.",
      "Die Cosmetics-Ansicht zeigt links deine Figur als Live-Vorschau: was du rechts anklickst, liegt sofort an – im Launcher und im Spiel.",
      "Alle sechs Kategorien (Capes, Accessories, Heads, Bandanas, Wings, Schilde) sind als Chips erreichbar; ein Punkt markiert, wo du gerade etwas trägst.",
      "Suche nach Name, Typ oder ID, „Aus Spiel laden“ holt deine aktuelle Auswahl aus Minecraft, und jederzeit lässt sich ein Cosmetic auch wieder ablegen.",
      "Die Galerie deiner eigenen Skins bleibt wie gewohnt unter der Skin-Ansicht.",
    ],
    tags: ["Launcher", "Skins", "Cosmetics"],
  },
  {
    id: "octo-0-7-3",
    title: "OctoClient 0.7.3 — der Skin-Tab in neuem Gewand",
    category: "update",
    version: "0.7.3",
    date: "2026-11-27",
    summary:
      "Bühne, Ablage-Zone und eine Galerie deiner Skins: der Skin-Tab zeigt jetzt, was du wirklich anziehst – als ganze Figur, mit einem Klick.",
    body: [
      "Die Vorschau ist eine eigene Bühne mit Namensschild unten: Skin-Name, Arm-Modell und Quelle (eigene Datei, Microsoft-Konto oder Launcher-Skin).",
      "PNG-Dateien kannst du jetzt einfach ins Fenster ziehen – die Ablage-Zone nimmt sie an und übernimmt den Skin sofort.",
      "Unter „Deine Skins“ liegt eine Galerie mit jeder gespeicherten Figur als Ganzes, Modell und Datum, Löschen erscheint beim Überfahren.",
      "Das Arm-Modell erklärt sich selbst: Slim zeigt 3 px breite Arme, Classic 4 px.",
      "Leerer Verlauf? Statt einer leeren Fläche steht dort jetzt ein Hinweis, wie du den ersten Skin lädst.",
    ],
    tags: ["Launcher", "Skins", "Design"],
  },
  {
    id: "octo-0-7-2",
    title: "OctoClient 0.7.2 — Nachrichten direkt beantworten",
    category: "update",
    version: "0.7.2",
    date: "2026-11-27",
    summary:
      "Der Hinweis unten rechts zeigt jetzt den Text der Nachricht und öffnet beim Klick den Chat. Dazu neue Widget-Optik: Skins als ganze Figur, News mit Aufmacher.",
    body: [
      "Neue Nachrichten erscheinen unten rechts im Klartext („Alex: hast du Zeit?“) statt als allgemeiner Hinweis – Bilder und GIFs als „Bild“ bzw. „GIF“.",
      "Ein Klick auf den Hinweis wechselt zu Freunde, öffnet genau diesen Chat oder die Gruppe und setzt den Cursor ins Eingabefeld.",
      "Das Skins-Widget zeigt jetzt die komplette Figur statt nur der Textur: Kopf, Körper, Arme und Beine, Classic wie Slim.",
      "Das News-Widget hat einen Aufmacher mit Version, Datum und „Neu“-Badge; Freunde zeigt oben, wie viele gerade online sind.",
      "Widgets heben sich beim Überfahren mit Akzentrahmen und Schatten leicht ab.",
    ],
    tags: ["Launcher", "Chat", "Layout"],
  },
  {
    id: "octo-0-7-1",
    title: "OctoClient 0.7.1 — Widgets im eigenen Stil",
    category: "update",
    version: "0.7.1",
    date: "2026-11-27",
    summary:
      "Widgets bekommen eigene Farben, Schrift, Größe und Ecken – einstellbar in den Einstellungen unter „Darstellung“. Und sie lassen sich jetzt überall wieder schließen.",
    body: [
      "Neuer Bereich „Widgets“ in den Einstellungen: Akzentfarbe, Hintergrund, Deckkraft, Schriftfarbe, Schriftart, Schriftgröße und Eckenradius, mit Live-Vorschau.",
      "Die Widget-Farben sind unabhängig vom Launcher-Theme, damit sich die Kacheln auf der Bühne abheben können.",
      "Jedes Widget zeigt beim Überfahren ein X und lässt sich damit jederzeit entfernen – nicht mehr nur im Anpassen-Modus.",
      "In der Palette schaltet ein Klick ein Widget auch wieder aus; der alte Haken-Fehler, der das X blockierte, ist behoben.",
      "„Anpassen“ führt jetzt zusätzlich direkt zum Widget-Stil in den Einstellungen.",
    ],
    tags: ["Launcher", "Layout", "Design"],
  },
  {
    id: "octo-0-7-0",
    title: "OctoClient 0.7.0 — Mods verwalten, CurseForge und dein eigenes Layout",
    category: "update",
    version: "0.7.0",
    date: "2026-11-27",
    summary:
      "Mods an- und ausschalten, Versionen direkt in der Instanz wechseln, CurseForge als zweite Quelle, feste Fabric-Loader-Versionen und Widgets, die du dir auf der Spielen-Seite frei hinlegst.",
    body: [
      "Jeder installierte Mod hat jetzt einen Schalter: ausgeschaltet wird die Datei nur umbenannt, gelöscht wird nichts.",
      "Unter Mods, Resource Packs und Shadern zeigt ein Pfeil die anderen Versionen des Projekts – ein Klick installiert sie und räumt die alte Datei weg.",
      "Neben Modrinth kannst du jetzt auch CurseForge durchsuchen und installieren.",
      "Fabric-Instanzen merken sich ihre Loader-Version (z. B. 0.16.9); „Neueste (automatisch)“ bleibt der Standard.",
      "Neu auf der Spielen-Seite: „Anpassen“ legt Widgets für Freunde, News, Instanzen und Skins ab. Ziehen platziert sie frei, das Layout bleibt gespeichert.",
      "Das Instanzen-Widget startet jede Favoriten-Instanz direkt, das Skin-Widget wechselt mit einem Klick zwischen deinen gespeicherten Skins.",
    ],
    tags: ["Launcher", "Mods", "Layout"],
  },
  {
    id: "octo-0-6-2",
    title: "OctoClient 0.6.2 — die Bühne hat jetzt einen Raum",
    category: "patch",
    version: "0.6.2",
    date: "2026-11-26",
    summary:
      "Die Spielen-Seite wirkt nicht mehr leer: Bodenraster, Lichtring und Marken-Wasserzeichen hinter der Figur, dazu ein ruhiger Status und die neueste Meldung.",
    body: [
      "Unter der Figur liegt ein perspektivisches Raster mit einem atmenden Lichtring – der leere Bereich liest sich jetzt als Bühne.",
      "Hinter dem Charakter steht groß und kaum sichtbar OCTOCLIENT, passend zur Pixel-Schrift des Nametags.",
      "Oben rechts zeigt ein kleiner Status, ob du bereit bist oder welche Instanz gerade läuft.",
      "Unter dem PLAY-Button steht die neueste Meldung; ein Klick öffnet die News.",
      "Die doppelte Versionszeile unter PLAY ist weg – die Version steht weiter im Instanz-Schalter.",
    ],
    tags: ["Launcher", "Design"],
  },
  {
    id: "octo-0-6-1",
    title: "OctoClient 0.6.1 — richtiger Abstand und echter Nametag",
    category: "patch",
    version: "0.6.1",
    date: "2026-11-26",
    summary:
      "Die Figur startet nicht mehr zu nah dran, der Nametag nutzt eine Pixel-Schrift und die beiden Knöpfe über der Bühne sind weg.",
    body: [
      "Die Kamera startet zwei Mausrad-Stufen weiter hinten, sodass Kopf und Hut beim Öffnen komplett im Bild sind.",
      "Nametag wie im Spiel: Pixel-Schrift, weißer Text mit hartem Schatten, dunkler Balken ohne runde Ecken, direkt über dem Kopf.",
      "Die Knöpfe „Instanzen“ und „Anpassen“ auf der Spielen-Seite sind entfernt.",
    ],
    tags: ["Launcher", "Bühne"],
  },
  {
    id: "octo-0-6-0",
    title: "OctoClient 0.6.0 — Feinschliff am ganzen Launcher",
    category: "update",
    version: "0.6.0",
    date: "2026-11-26",
    summary:
      "Aufgeräumte Spielen-Seite, Skin-Modell direkt in Minecraft, Cosmetics kommen bei Freunden an und die Einstellungen sind kompakter.",
    body: [
      "Die Spielen-Seite zeigt nur noch die Bühne: Kontokarte, RAM- und Versions-Chips sind weg, die Figur steht mittig.",
      "Classic und Slim werden beim Umschalten sofort an Minecraft übertragen, statt erst beim nächsten Skin-Wechsel zu greifen.",
      "Das Cosmetic-Loadout wird bei jeder Änderung neu veröffentlicht und regelmäßig wiederholt – Freunde sehen die aktuelle Ausstattung zuverlässig.",
      "Nametag im Minecraft-Stil und der Kopf folgt der Maus jetzt auch nach oben und unten richtig.",
      "Einstellungen: Java und JVM-Argumente sind einklappbar und unten einsortiert, der Speicher-Hinweis und der Integrationsbereich sind entfernt.",
      "Settings sitzt unten links in der Seitenleiste; der Größenregler bei Skins ist weg.",
    ],
    tags: ["Launcher", "Skins", "Cosmetics", "Einstellungen"],
  },
  {
    id: "octo-0-5-0",
    title: "OctoClient 0.5.0 — Favoriten-Server & mitgelieferte Mod",
    category: "update",
    version: "0.5.0",
    date: "2026-11-26",
    summary:
      "Server mit einem Stern in der Minecraft-Serverliste markieren und im Launcher neben PLAY mit einem Klick betreten.",
    body: [
      "In der Serverliste steht jetzt rechts unten an jedem Eintrag ein Stern. Ein Klick markiert den Server als Favorit, noch ein Klick nimmt die Markierung zurück.",
      "Der Launcher liest die Favoriten direkt aus dem Spielordner und zeigt sie neben dem PLAY-Button als Karten, die nach hinten kleiner werden. Ein Klick startet Minecraft und verbindet sofort mit dem Server.",
      "Die OctoClient-Mod installiert sich beim Start selbst in der passenden Version für die gewählte Minecraft-Version – wie Sodium und die anderen Performance-Mods. Alte Kopien werden dabei entfernt, damit Fabric nicht an doppelten Mods scheitert.",
    ],
    tags: ["Mod", "Server", "Favoriten"],
  },
  {
    id: "octo-0-4-0",
    title: "OctoClient 0.4.0 — Chats über Cloudflare",
    category: "update",
    version: "0.4.0",
    date: "2026-11-26",
    summary:
      "Freunde, Gruppen und Party laufen jetzt auf Cloudflare statt PythonAnywhere: Nachrichten kommen in Sekundenbruchteilen an, statt alle paar Sekunden abgefragt zu werden.",
    body: [
      "Der Launcher hält eine dauerhafte Verbindung zum Server. Neue Nachrichten erscheinen sofort, der 3-Sekunden-Takt ist nur noch Notfall-Fallback.",
      "Bilder und GIFs werden als echte Datei hochgeladen statt als Text verpackt — große Animationen kommen dadurch schneller an und belasten den Server nicht.",
      "Freundesliste, Gruppenchats und Party ziehen mit: Status, Tippen und neue Nachrichten kommen ohne Wartezeit.",
      "Alle bisherigen Funktionen bleiben: Skin-Vorschau, Cosmetics, Capes und die Party-Bühne.",
    ],
    tags: ["Freunde", "Chat", "Server"],
  },

  {
    id: "octo-0-3-5",
    title: "OctoClient 0.3.5 — zweites Konto ohne Umweg",
    category: "update",
    version: "0.3.5",
    date: "2026-11-24",
    summary:
      "„Konto hinzufügen“ öffnet die Microsoft-Anmeldung in einem Fenster ohne gespeicherte Sitzung — so landest du nicht mehr automatisch im Hauptkonto samt Passkey.",
    body: [
      "Das Anmeldefenster im Launcher läuft jetzt im privaten Modus: keine Cookies, keine alte Microsoft-Sitzung, kein Sprung ins Hauptkonto.",
      "Neuer Knopf „Privates Fenster“ öffnet die Anmeldeseite in einem Edge-InPrivate-Fenster, wenn du lieber im Browser arbeitest.",
      "Jeder neue Login startet frisch: das alte Anmeldefenster wird vorher geschlossen, damit kein Konto „kleben“ bleibt.",
      "Passkeys lassen sich im privaten Fenster nicht nutzen — dort geht es mit Passwort oder E-Mail-Code weiter.",
    ],
    tags: ["Konto", "Anmeldung"],
  },
  {
    id: "octo-0-3-4",
    title: "OctoClient 0.3.4 — die Werkstatt",
    category: "update",
    version: "0.3.4",
    date: "2026-11-24",
    summary:
      "Neue Seite „Werkstatt“: wie lange du gespielt hast, welches Profil wie viel Platz frisst und was im letzten Spiel-Log schiefging.",
    body: [
      "Spielzeit und Fortschritt direkt aus den Welt-Statistiken: Stunden, abgebaute Blöcke, Mobs, Tode und zurückgelegte Strecke — pro Welt und insgesamt.",
      "Speicherplatz pro Profil inklusive der drei größten Unterordner; ein Klick öffnet den Ordner im Explorer.",
      "Log-Viewer für logs/latest.log mit Filter auf Fehler und Warnungen, farbigen Zeilen und Kopieren-Knopf.",
      "Alles nur lesend: die Werkstatt ändert oder löscht keine Dateien.",
    ],
    tags: ["Werkstatt", "Diagnose"],
  },
  {
    id: "frost-0-3-1",
    title: "OctoClient 0.3.1 — Performance-Mods kommen automatisch",
    category: "update",
    version: "0.3.1",
    date: "2026-11-24",
    summary:
      "Jede Fabric-Instanz bekommt beim ersten Start ein kuratiertes Performance-Paket. Im Mod-Fenster zeigen Häkchen, was schon installiert ist.",
    body: [
      "Automatisch installiert: ModernFix, Sodium, Lithium, Fabric API, Mod Menu, FerriteCore, Krypton, ImmediatelyFast, EntityCulling und Ksyxis.",
      "Immer passend zu Minecraft-Version und Fabric-Loader — fehlt ein Build, wird der Mod übersprungen und später erneut versucht.",
      "Schon vorhandene Mods werden erkannt; wer einen Mod im Launcher löscht, bekommt ihn nicht zurück.",
      "Modpacks bleiben unangetastet, weil dort eigene Mod-Versionen gelten.",
      "Modrinth-Treffer zeigen jetzt „Installiert“ statt eines zweiten Installieren-Buttons, die eigene Liste hat ein Häkchen.",
    ],
    tags: ["Performance", "Mods"],
  },
  {
    id: "frost-0-2-2",
    title: "OctoClient 0.2.2 — GIFs im Chat",
    category: "update",
    version: "0.2.2",
    date: "2026-11-24",
    summary:
      "Der Freunde-Chat hat eine echte GIF-Auswahl: Trending und Suche über KLIPY, ein Klick und das GIF ist unterwegs.",
    body: [
      "Film-Symbol im Chat öffnet die GIF-Auswahl mit Trending-GIFs und Suchfeld.",
      "Der Schlüssel steckt im Launcher — niemand muss sich irgendwo anmelden.",
      "GIF-Links von außen werden jetzt überall angezeigt, auch in Gruppenchats.",
      "Animierte GIF-Hintergründe laufen wieder flüssig.",
      "Raster und Suchfeld der Auswahl wurden neu gebaut — keine gequetschten Vorschauen mehr.",
    ],
    tags: ["Chat", "GIFs"],
  },
  {
    id: "frost-0-1-9",
    title: "OctoClient 0.1.9 — Gruppenchats, Status & eigene GIFs",
    category: "update",
    version: "0.1.9",
    date: "2026-11-23",
    summary:
      "Chats können jetzt zu mehreren geführt werden, der Status ist für Freunde sichtbar und Dateien gehen als Bild oder GIF raus.",
    body: [
      "Gruppenchats mit bis zu 32 Mitgliedern: erstellen, schreiben, tippen, bearbeiten, löschen, verlassen.",
      "Status Online, Im Spiel, Abwesend und Offline wird an Freunde übertragen.",
      "Bilder und GIFs direkt aus dem Chat senden (bis 6 MB) — in Einzel- und Gruppenchats.",
      "Ungelesen-Zähler am Freunde-Tab und Hinweis-Popup bei neuen Nachrichten.",
      "Tipp-Indikator, Nachrichten bearbeiten und löschen.",
    ],
    tags: ["Chat", "Freunde"],
  },
  {
    id: "windows-warnung",
    title: "Windows warnt beim Installer? Das steckt dahinter",
    category: "info",
    version: "",
    date: "2026-11-24",
    summary:
      "SmartScreen und Smart App Control blocken unsignierte Programme. Der Installer selbst ist in Ordnung — es fehlt nur eine Signatur.",
    body: [
      "SmartScreen: „Weitere Informationen“ → „Trotzdem ausführen“. Alternativ die Datei unter Eigenschaften entsperren.",
      "Smart App Control kennt keine Ausnahme pro App — dort hilft nur eine Code-Signatur des Installers.",
      "Der Installer aus dem Projektordner hat keinen Internet-Marker und startet ohne Nachfrage.",
    ],
    tags: ["Windows", "Hilfe"],
  },
  {
    id: "frost-0-1-0",
    title: "OctoClient 0.1.0 — Der Launcher ist da",
    category: "update",
    version: "0.1.0",
    date: "2026-11-22",
    summary:
      "Der neue Launcher bringt echten Microsoft-Login, eine überarbeitete 3D-Bühne mit Cape-Physik und ein aufgeräumtes Einstellungsmenü.",
    body: [
      "Microsoft-Anmeldung über den offiziellen Device-Code-Flow inklusive Token-Refresh.",
      "3D-Spielerfigur neu aufgebaut: Kopf, Overlay und Nametag sitzen jetzt Pixel-genau.",
      "Capes hängen an den Schultern und schwingen physikalisch statt starr zu rotieren.",
      "Freundesliste startet leer und wird lokal gespeichert.",
      "Shop entfernt — der Launcher konzentriert sich auf Spielen, News, Kosmetik und Einstellungen.",
    ],
    tags: ["Launcher", "Release"],
  },
  {
    id: "mc-1-21-10",
    title: "Minecraft 1.21.10 Support",
    category: "patch",
    version: "1.21.10",
    date: "2026-10-02",
    summary:
      "OctoClient unterstützt 1.21.10 vollständig — inklusive aktualisierter Startargumente und Asset-Indizes.",
    body: [
      "Neue Version als Standardprofil hinterlegt.",
      "Java 21 wird für 1.21.10 empfohlen.",
      "Mod-Profile werden beim Wechsel der Version neu aufgelöst.",
    ],
    tags: ["Minecraft", "Kompatibilität"],
  },
  {
    id: "cape-aurora",
    title: "Neue Capes: Aurora & Void",
    category: "info",
    version: "0.1.0",
    date: "2026-09-18",
    summary:
      "Zwei neue Capes sind im Bereich Skins & Kosmetik verfügbar und lassen sich direkt in der 3D-Vorschau testen.",
    body: [
      "Aurora: Gradient aus Cyan und Violett mit Schneekristall-Emblem.",
      "Void: tiefschwarzer Stoff mit Sternenstaub.",
      "Capes werden lokal gespeichert und beim nächsten Start wieder geladen.",
    ],
    tags: ["Kosmetik", "Capes"],
  },
  {
    id: "performance-mode",
    title: "Galaxy-Hintergrund mit Performance-Stufen",
    category: "patch",
    version: "0.1.0",
    date: "2026-08-30",
    summary:
      "Der Sternenhimmel lässt sich in drei Stufen betreiben — für schwache Systeme ohne Einbußen beim Launcher-Feeling.",
    body: [
      "Hoch: Parallaxe, Sternschnuppen und feiner Nebel.",
      "Ausgewogen: ruhige Sterne mit gelegentlichen Sternschnuppen.",
      "Niedrig: statisches Bild, minimaler Verbrauch.",
      "Zusätzlich lässt sich „Bewegung reduzieren“ aktivieren.",
    ],
    tags: ["Performance", "UI"],
  },
  {
    id: "account-security",
    title: "So speichert der Launcher deine Sitzung",
    category: "info",
    version: "0.1.0",
    date: "2026-08-12",
    summary:
      "Refresh-Tokens liegen im Windows-Anmeldeinformationsspeicher — nicht im Klartext im Projektordner.",
    body: [
      "Die Anmeldung läuft ausschließlich über Microsoft; Passwörter sieht der Launcher nie.",
      "Der Refresh-Token wird im OS-Schlüsselspeicher abgelegt.",
      "Abmelden löscht die gespeicherte Sitzung vollständig.",
      "Fällt kein Schlüsselspeicher verfügbar aus, wird eine Datei mit Hinweis im Log verwendet.",
    ],
    tags: ["Sicherheit", "Account"],
  },
];

export const NEWS_CATEGORY_LABELS: Record<NewsItem["category"], string> = {
  patch: "Patch",
  update: "Update",
  info: "Info",
};
