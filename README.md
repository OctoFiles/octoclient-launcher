# OctoClient

Modularer Minecraft-Launcher als **Rust + Tauri 2**-Desktop-App mit React/TypeScript/three.js.
Kein Shop und keine Dummy-Accounts: Konten starten leer.

---

## Voraussetzungen

| Tool | Version |
| --- | --- |
| Node.js + npm | ≥ 20 (getestet mit 26.13) |
| Rust | stable (MSVC-Toolchain unter Windows, gcc/clang unter Linux) |
| Visual Studio Build Tools | Windows: „Desktop development with C++“ (Linker) |
| WebView2 | Windows: auf Windows 10/11 vorinstalliert |
| WebKitGTK 4.1 + GTK 3 | Linux: siehe Systempakete unten |

Die Tauri-CLI liegt als devDependency im Projekt – eine globale Installation ist nicht nötig.

### Systempakete unter Linux

**Nobara / Fedora**

```bash
sudo dnf install webkit2gtk4.1-devel gtk3-devel libappindicator-gtk3-devel \
  librsvg2-devel dbus-devel openssl-devel patchelf file
sudo dnf group install "C Development Tools and Libraries"
```

**CachyOS / Arch**

```bash
sudo pacman -S --needed base-devel pkgconf webkit2gtk-4.1 gtk3 \
  libappindicator-gtk3 librsvg dbus openssl patchelf
```

Rust kommt entweder vom Distro-Paket (`sudo dnf install rust cargo` bzw.
`sudo pacman -S rust`) oder über rustup. `dbus-devel`/`dbus` wird nur zum Bauen
gebraucht: die Sitzung liegt unter Linux im Secret Service (KWallet bzw.
gnome-keyring), der über D-Bus angesprochen wird.

## Starten

```bash
npm install
```

**Browser-Vorschau** (schnell, ohne Rust – nutzt das Mock-Backend):

```bash
npm run dev        # http://127.0.0.1:1420
```

**Desktop-App** (echtes Rust-Backend, echter Login, echte Window-Controls):

```bash
npm run tauri dev
npm run tauri build   # Installer unter src-tauri/target/release/bundle
```

**Checks:**

```bash
npm run typecheck
npm run build
cd src-tauri && cargo check
```

---

## Linux (Nobara / CachyOS)

Die plattformspezifischen Stellen sind im Code getrennt (`cfg!(windows)` /
`cfg!(unix)`); für Linux sind Java-Erkennung, Mojang-Runtime, Sitzungsspeicher
und das private Login-Fenster entsprechend eingestellt. Windows bleibt
unverändert lauffähig.

**Entwickeln und starten**

```bash
npm install
npm run tauri dev            # echte Desktop-App mit Rust-Backend
npm run tauri build          # .deb + .rpm + .AppImage
npm run tauri build -- --bundles deb   # nur ein Format bauen
```

Ergebnis: `src-tauri/target/release/octoclient` und die Pakete unter
`src-tauri/target/release/bundle/{deb,rpm,appimage}/`. Das `.deb` und das `.rpm`
baut Tauri ohne Fremdwerkzeuge; der AppImage-Build lädt beim ersten Mal
`linuxdeploy` nach und braucht deshalb Netz.

Unter Wayland startet die App über das native Wayland-Backend von WebKitGTK.
Sollte eine Distribution nur X11 anbieten, hilft `WEBKIT_DISABLE_DMABUF_RENDERER=1`
gegen ein schwarzes Fenster (bekanntes WebKitGTK/NVIDIA-Thema).

**Was unter Linux anders ist**

- **Sitzung:** Microsoft-Tokens liegen im Secret Service (KWallet oder
gnome-keyring). Ist keiner erreichbar, schreibt der Launcher sie wie bisher
zusätzlich nach `auth-session.json` und protokolliert das. In KWallet muss die
Secret-Service-Schnittstelle aktiv sein (KWallet-Einstellungen → „Secret Service“).
- **Fenster:** Die Titelleiste ist frameless und wird selbst gezeichnet. Unter
KWin lässt sich das Fenster weiterhin mit `Alt`+Rechtsklick-Griff oder über die
Maximieren-Schaltfläche vergrößern.
- **Java:** erkannt werden `JAVA_HOME`, `PATH`, die Distro-Pakete unter
`/usr/lib/jvm` (Fedora/Nobara) bzw. `/usr/lib/jvm`, `/usr/lib64/jvm`, `/usr/java`,
`/opt` (Arch/CachyOS), SDKMAN und `~/.jdks`. Fehlt ein passendes JDK, lädt der
Launcher Mojangs Runtime nach – inklusive Ausführungsrecht für `bin/java`.
- **Daten:** `~/.config/OctoClient` (Einstellungen) und
`~/.local/share/OctoClient` (Skins, Instanzen, Sitzungsdatei). Spielstände liegen
wie gewohnt unter `~/.minecraft` bzw. im Instanzordner.
- **Login-Fenster:** „privat öffnen“ startet unter Linux Chrome/Chromium/Brave/
Edge/Vivaldi mit `--incognito` oder Firefox mit `--private-window`.

## Projektstruktur

```
src/
  App.tsx                       Seitenwechsel + App-Gerüst
  components/
    galaxy/GalaxyCanvas.tsx     Milchstraße, Sterne, Sternschnuppen, Ringplanet
    navigation/Sidebar.tsx      Navigation (Spielen, Instanzen, News, Skins, Settings)
    ui/                         Button, Field, Select, Slider, Toggle, Modal, SkinHead …
    window/TitleBar.tsx         Frameless-Titelleiste + Window-Controls
  features/
    play/
      PlayView.tsx              Favoriten-Switcher, PLAY-Button, rechte Seitenleiste
      PlayerStage.tsx           three.js-Bühne, Nametag-Projektion, Drag-Rotation
      minecraft/
        skinLayout.ts           kanonisches 64×64-UV-Layout (einzige Quelle)
        skin.ts                 prozedurale Skins (SKINS-Liste)
        cape.ts                 Cape-Texturen (CAPES-Liste)
        player.ts               Rig, Cape-Physik, Idle-Animation
    instances/InstancesView.tsx Instanzen: Version + Mod-Profil, Favoriten, aktiv setzen
    news/NewsView.tsx           Filter, Suche, aufklappbare Changelogs
    skins/SkinsView.tsx         Live-Vorschau + Skin-/Cape-Auswahl
    settings/SettingsView.tsx   5 Tabs (Java/RAM, Spiel, Verhalten, Darstellung, System)
    auth/AuthModal.tsx          Device-Code-Login, Account, Abmelden
  lib/
    bridge.ts                   invoke-Wrapper + Event-Listener
    bridge-types.ts             IPC-Vertrag (Typen, eine Quelle für beide Seiten)
    mock-backend.ts             Browser-Implementierung desselben Vertrags
    defaults.ts                 Default-Config (Spiegel von config.rs)
    instances.ts                Instanz-Helfer (aktivieren, anlegen, Favoriten)
    types.ts                    Domänentypen
  state/LauncherProvider.tsx    zentraler Zustand, Debounced-Autosave, Auth-Events
  data/news.ts                  lokaler News-Feed
  data/versions.ts              bekannte Versionen/Profile
  styles/                       Tokens, UI, App-Layout (app.css lädt vor Feature-CSS)

src-tauri/src/
  lib.rs                       Builder, Command-Registrierung, Setup
  state.rs                     AppState: Config, Pfade, HTTP, Auth
  paths.rs                     %APPDATA%-Pfade (config, data, skins)
  storage.rs                   atomares JSON-Lesen/Schreiben
  config.rs                    Settings-Modell, Defaults, normalized()
  error.rs                     einheitliche Fehler -> { code, message }
  auth/
    mod.rs                     AuthManager, PendingLogin, Refresh
    microsoft.rs               Device-Code-Flow (OAuth2)
    xbox.rs                    Xbox Live -> XSTS -> Minecraft Services
    account.rs                 Account-Modell + Skin-Avatar
    store.rs                   Keyring-Speicherung + Datei-Fallback
  launcher.rs                  Java-Erkennung, Versions-Scan, Startbefehl
  news.rs                      Remote-Feed-Fetch
  commands/
    config.rs  auth.rs  instances.rs  launcher.rs  news.rs  system.rs
```

**Datenfluss:** UI → `lib/bridge.ts` (`invoke`) → `commands/*.rs` → Module.
`bridge-types.ts` ist der Vertrag; `mock-backend.ts` implementiert ihn für den Browser.
Damit lässt sich die Oberfläche ohne Rust entwickeln, ohne UI-Code zu duplizieren.

---

## Funktionsumfang

- **Spielen** – 3D-Charakter (Kopf, Overlay, Arme, Beine, Cape) rahmenlos auf dem Galaxy-
  Hintergrund, Vanilla-Nametag, Drag-Rotation, großer PLAY-Button. Über den Pfeil über dem
  Button wechselst du zwischen favorisierten Instanzen; Version/Mod-Profil stehen nicht mehr hier.
- **Instanzen** – beliebig viele Setups aus Minecraft-Version + Mod-Profil, Favoriten markieren,
  aktive Instanz wählen, umbenennen/löschen. Die aktive Instanz wird gestartet.
- **News & Patches** – Kategorien (Patch/Update/Info), Suche, Datum, Version, aufklappbare Changelogs.
- **Skins & Capes** – 5 Skins, 5 Capes, Live-3D-Vorschau; Auswahl wird gespeichert.
- **Einstellungen** – Java-Pfad + Erkennung, RAM-Slider, JVM-Args, Auflösung, Spielverzeichnis,
  Startverhalten, Discord-RPC-Schalter, Galaxy-Performance, Autosave, Config-Reset.
  Version und Mod-Profil liegen bewusst nicht hier, sondern im Tab **Instanzen**.
- **Microsoft-Login** – Device-Code-Flow, Token-Refresh, Username/UUID/Avatar, Abmelden.
- **Fenster** – frameless, eigene Minimieren/Maximieren/Schließen-Buttons über Tauri-APIs.

---

## Microsoft-Login einrichten

Der Flow ist vollständig implementiert (Device Code → Xbox Live → XSTS → Minecraft Services).
Als Public Client ist `e16699bb-2aa8-46da-b5e3-45cbcce29091` fest eingetragen; die
Device-Code-Anfrage gegen `login.microsoftonline.com/consumers` wurde erfolgreich geprüft.
Der Login funktioniert damit ohne weitere Einrichtung für persönliche Microsoft-Konten.

Für eine **eigene** Azure-/Entra-App:

1. Entra ID → App registration, Kontotyp „Personal Microsoft accounts“.
2. Plattform „Mobile and desktop applications“, **Allow public client flows = Yes** (Device Code).
3. API-Berechtigung **Xbox Live → XboxLive.signin** (delegated) + `offline_access`.
4. Client-ID eintragen: Einstellungen → *System & Integrationen* → Microsoft Client-ID,
   oder Umgebungsvariable `FROST_MS_CLIENT_ID` (überschreibt den Default).

> Hinweis: Die Client-ID ist kein Geheimnis (Public Client), aber die App muss
> „Allow public client flows“ aktiviert haben – sonst lehnt Microsoft den Device Code ab.
> Es wird nie ein Fake-Account erzeugt; Fehler werden im Login-Dialog angezeigt.

Tokens liegen im Windows Credential Manager (`frost-client-launcher` / `microsoft-account`).
Ist kein Keyring verfügbar, greift `auth-session.json` im App-Data-Verzeichnis (Warnung im Log).

**Angemeldet bleiben:** Der Access-Token wird beim Start und danach alle 10 Minuten
geprüft. Läuft er in weniger als 2 Stunden ab, erneuert ihn ein Hintergrund-Task still
über den Refresh-Token (Microsoft rotiert ihn dabei, der neue wird sofort gespeichert).
Die Sitzung bleibt also bestehen, bis du dich abmeldest oder Microsoft den Refresh-Token
ablehnt (z. B. nach einem Passwortwechsel). Die frühere Zeile „Token gültig bis“ war nur
die Access-Token-Laufzeit und heißt jetzt „Sitzung: Bleibt aktiv“.

## Persistenz

| Datei | Inhalt |
| --- | --- |
| `config.json` | Einstellungen, Skin, Cape, Instanzen (Version + Mod-Profil) und aktive Instanz |
| Keyring / `auth-session.json` | Microsoft-Session + Refresh-Token |

Ablage über Tauri `app_config_dir` / `app_data_dir` (Windows: `%APPDATA%\gg.frostclient.launcher`,
Linux: `~/.config/OctoClient` und `~/.local/share/OctoClient`).
Alle Dateien werden versioniert und tolerant gelesen; defekte Werte fallen auf Defaults zurück.

---

## Updates über die eigene API

Launcher-Updates laufen über den Cloudflare-Worker (`server/`), nicht über GitHub.
Die Builds liegen im R2-Bucket `octoclient-releases`:

| Pfad | Inhalt |
| --- | --- |
| `latest.json` | Version, Notizen, Prüfsummen, Dateinamen |
| `files/<name>` | Windows-Setup, AppImage, `.deb`, `.rpm` |

Der Launcher fragt beim Start (wenn „Automatisch aktualisieren“ an ist) und in
*Einstellungen → Updates* `GET /v1/updates/latest` ab. „Herunterladen &
installieren“ lädt die passende Datei, prüft die SHA-256-Summe und startet dann:

- **Windows:** das NSIS-Setup läuft still über den bisherigen Ordner, der Launcher beendet sich.
- **Linux (AppImage):** die neue AppImage-Datei ersetzt die laufende und startet neu.
- **Linux (.deb/.rpm):** der Launcher installiert das Paket selbst über `pkexec dnf`/`apt-get`; nach dem Passwort startet er in der neuen Version neu.

`FROST_UPDATE_API` überschreibt die Server-Adresse (Standard:
`https://octoclient-api.octofiles.workers.dev`).

**Einmalig einrichten**

```bash
cd server
npx wrangler r2 bucket create octoclient-releases
npx wrangler deploy            # bindet RELEASES an den Worker
```

**Release veröffentlichen**

```bash
npm run tauri build
node scripts/publish-release.mjs --notes "Was neu ist"
```

Das Skript nimmt die neuesten Dateien aus
`src-tauri/target/release/bundle/{nsis,appimage,deb,rpm}`, berechnet die
Prüfsummen und lädt zuerst die Dateien, dann `latest.json` hoch. `--dry-run`
zeigt das Manifest nur an. Auf jedem Rechner, auf dem veröffentlicht wird, muss
`npm ci` in `server/` einmal gelaufen sein (Wrangler liegt dort).

## Platzhalter & Erweiterungspunkte

Diese Stellen sind bewusst als Schnittstelle vorbereitet und funktionieren ohne Server lokal weiter:

### 1. Remote-News (`news.rs`)
`integrations.newsFeedUrl` setzen (HTTPS, lokal auch `http://localhost`).
Antwort: `NewsItem[]` oder `{ "items": [...] }` mit
`id, title, category ("patch"|"update"|"info"), version, date, summary, body[], tags[], url`.
Ohne URL bleibt der lokale Feed aus `src/data/news.ts` aktiv.

### 2. Discord Rich Presence
Die App-ID der eigenen Discord-App ist vorbelegt (`DEFAULT_DISCORD_APP_ID` in
`config.rs`, Discord-App `OctoClient`). Im Feld `discord.appId` lässt sie sich
durch eine andere ID ersetzen (Developer Portal → Applications → New
Application); der **Name der Discord-App** ist der Name, den Freunde in Discord
sehen. `discord.rs` verbindet sich per IPC
(`discord-ipc-0..9`, inklusive Flatpak-Socket) und aktualisiert die Presence alle
20 s mit Instanz und Minecraft-Version. Als Bild zeigt Discord das **App-Icon** der Discord-App (Developer Portal →
General Information → App Icon) automatisch, weil der Launcher bewusst keine
Art Assets mitschickt. Ein eigenes Bild ließe sich als `assets.large_image`
ergänzen, müsste dann aber unter *Rich Presence → Art Assets* hochgeladen sein —
einen Key, den es dort nicht gibt, verwirft Discord still. Ein leeres Feld fällt auf die Standard-ID zurück; *Einstellungen → System
& Integrationen → Discord RPC → „Jetzt testen“* zeigt sofort, ob Discord die
Verbindung akzeptiert.

### 3. Spiel-Download/Installer (`launcher.rs`)
`build_plan` startet **installierte** Versionen (`versions/<id>/<id>.json`) mit dem echten
Minecraft-Token. Fehlt die Version, kommt ein klarer Fehler. Der dokumentierte Erweiterungspunkt
ist ein Downloader für Manifest, Libraries, Assets und Natives direkt vor `build_plan`.

### 4. Cape-/Skin-Server
Skins und Capes werden lokal prozedural erzeugt (`skin.ts`, `cape.ts`).
Ein Cape-Server/Cape-Upload lässt sich in `SkinsView` + einem neuen Command anbinden;
die Texturen sind bereits als Canvas/Data-URL kapseln.

### 6. Browser-Vorschau
`mock-backend.ts` beantwortet alle Commands lokal (localStorage). Der Login endet dort bewusst
mit dem Hinweis „nur in der Desktop-App“ – kein Fake-Account. Window-Controls sind im Browser
ohne Funktion (in Tauri echt).

### 7. Build/Signierung
Icons werden per `npm run icons` erzeugt. Code-Signing und Installer-Branding sind
nicht konfiguriert; Launcher-Updates laufen über die eigene API (siehe
**Updates über die eigene API**).

---

## SmartScreen (nur Windows)

Betrifft ausschließlich den Windows-Installer; unter Linux gibt es weder
SmartScreen noch Mark-of-the-Web – `.deb`, `.rpm` und `.AppImage` starten direkt.

Der Installer ist nicht signiert (kein Code-Signing-Zertifikat), deshalb zeigt Windows beim
ersten Start die Warnung „Windows hat den PC geschützt“ / „Microsoft Defender SmartScreen hat
eine nicht erkannte App am Start gehindert“. Starten ist trotzdem möglich:

1. **Weitere Informationen** anklicken.
2. **Trotzdem ausführen** anklicken.

**Wichtig – zwei verschiedene Sperren:**

- *SmartScreen* (blaues Fenster „Windows hat den PC geschützt“): „Weitere Informationen“ →
  „Trotzdem ausführen“ funktioniert.
- *Smart App Control* („Intelligente App-Steuerung“, Meldung „Eine Anwendungssteuerungsrichtlinie
  hat diese Datei blockiert“): blockt unsignierte Programme hart – **kein** „Trotzdem ausführen“,
  keine Ausnahme pro App, auch das Entsperren der Datei hilft nicht. Ausschalten über
  Windows-Sicherheit → *App- und Browsersteuerung* → *Smart App Control-Einstellungen* → **Aus**
  (Admin nötig). Status prüfen: `VerifiedAndReputablePolicyState` unter
  `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy` (1 = an, 2 = Beobachtung, 0 = aus).
  `installer\Setup-starten.cmd` erkennt diesen Fall und zeigt die Anleitung an.

Ganz ohne Warnung geht es so:

- **Setup über das Skript starten:** `installer\Setup-starten.cmd` doppelklicken. Es entfernt
die Internet-Markierung (Mark-of-the-Web) von den Setups im Ordner und startet das neueste
Setup direkt – SmartScreen prüft nur Dateien mit dieser Markierung.
- **Vor dem Entpacken zulassen:** Rechtsklick auf die heruntergeladene ZIP → **Eigenschaften**
→ unten **Zulassen** (bzw. „Entsperren“) → **OK**, danach entpacken. Windows vererbt die
Markierung sonst an alle Dateien im Archiv.

Dauerhaft verschwindet die Warnung nur mit einem Code-Signing-Zertifikat (EV- bzw. OV-Zertifikat,
Signatur von Setup und `OctoClient.exe` plus Reputation bei Microsoft). Ohne Zertifikat bleibt
„Trotzdem ausführen“ der offizielle Weg.

## Erweitern

- **Neuer Skin/Cape:** Eintrag in `SKINS`/`CAPES` ergänzen – UVs kommen ausschließlich aus
  `skinLayout.ts`, Malerei und 3D-Modell bleiben synchron.
- **Neue Seite:** Komponente unter `src/features/<name>/`, Eintrag in `Sidebar.tsx` und im
  Seiten-Router in `App.tsx`.
- **Neuer Command:** Funktion in `commands/*.rs`, Registrierung in `lib.rs`, Typ in
  `bridge-types.ts`, Wrapper in `bridge.ts`, Mock in `mock-backend.ts`.
- **Neue Einstellung:** Feld in `config.rs` (+ `normalized()` und Default), Spiegel in
  `lib/defaults.ts`, UI in `SettingsView.tsx`.
