#!/usr/bin/env bash
# Baut die Linux-AppImage und installiert sie als "aktuelle Version":
#   $HOME/AppImages/octoclient.appimage   (fester Pfad, wird jedes Mal ersetzt)
#   $HOME/.local/share/applications/octoclient.desktop  (Eintrag für die Suche)
# Aufruf:  ./scripts/install-linux.sh            (baut + installiert)
#          ./scripts/install-linux.sh --skip-build (nimmt vorhandenen Build)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Nicht "APPDIR" nennen: das ist bei laufender AppImage-Runtime schon belegt.
APPS_DIR="${OCTOCLIENT_APPS_DIR:-$HOME/AppImages}"
STABLE="$APPS_DIR/octoclient.appimage"
ICON_DIR="$APPS_DIR/.icons"
ICON="$ICON_DIR/octoclient"
DESKTOP_DIR="$HOME/.local/share/applications"
DESKTOP="$DESKTOP_DIR/octoclient.desktop"

VERSION="$(node -p "require('$ROOT/package.json').version")"

if [[ "${1:-}" != "--skip-build" ]]; then
  echo ">> Baue OctoClient $VERSION (AppImage) ..."
  ( cd "$ROOT" && npx tauri build --bundles appimage )
fi

BUILT="$(ls -t "$ROOT"/src-tauri/target/release/bundle/appimage/*.AppImage 2>/dev/null | head -n1 || true)"
if [[ -z "$BUILT" ]]; then
  echo "!! Keine AppImage unter src-tauri/target/release/bundle/appimage/ gefunden." >&2
  exit 1
fi

mkdir -p "$APPS_DIR" "$ICON_DIR" "$DESKTOP_DIR"

# Fester Pfad: Suche/Desktop-Eintrag zeigt immer hierher -> immer der neueste Build.
cp -f "$BUILT" "$STABLE.tmp"
chmod +x "$STABLE.tmp"
mv -f "$STABLE.tmp" "$STABLE"

# Versionskopie zum Aufbewahren/Weitergeben.
cp -f "$BUILT" "$APPS_DIR/octoclient-$VERSION.appimage"
chmod +x "$APPS_DIR/octoclient-$VERSION.appimage"

# Icon aktualisieren (KDE braucht einen echten Dateipfad).
cp -f "$ROOT/src-tauri/icons/128x128.png" "$ICON"

cat > "$DESKTOP" <<EOF
[Desktop Entry]
Type=Application
Name=OctoClient
Comment=Modularer Minecraft-Launcher
Icon=$ICON
TryExec=$STABLE
Exec=env DESKTOPINTEGRATION=1 $STABLE
Terminal=false
Categories=Game;
StartupWMClass=octoclient
X-AppImage-Name=OctoClient
X-OctoClient-Version=$VERSION
EOF
chmod 644 "$DESKTOP"

# Suchindizes neu bauen (KDE: kbuildsycoca, allgemein: update-desktop-database).
update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
if command -v kbuildsycoca6 >/dev/null 2>&1; then
  kbuildsycoca6 >/dev/null 2>&1 || true
elif command -v kbuildsycoca5 >/dev/null 2>&1; then
  kbuildsycoca5 >/dev/null 2>&1 || true
fi

echo ">> Fertig: OctoClient $VERSION"
echo "   Suche/Start: $STABLE"
echo "   Eintrag:     $DESKTOP"
echo "   Kopie:       $APPS_DIR/octoclient-$VERSION.appimage"
