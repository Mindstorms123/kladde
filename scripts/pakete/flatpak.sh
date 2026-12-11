#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANIFEST="$ROOT_DIR/flatpak/io.github.mindstorms123.Kladde.yml"
BUILD_DIR="$ROOT_DIR/flatpak/build-dir"
REPO_DIR="$ROOT_DIR/flatpak/repo"
UNPACKED_DIR="$ROOT_DIR/dist/linux-unpacked"
APP_ID="io.github.mindstorms123.Kladde"

if ! command -v flatpak-builder >/dev/null 2>&1; then
  echo "Fehler: 'flatpak-builder' ist nicht installiert." >&2
  echo "Bitte installieren:" >&2
  echo "  Fedora:        sudo dnf install flatpak-builder" >&2
  echo "  Ubuntu/Debian: sudo apt install flatpak-builder" >&2
  exit 1
fi

if ! command -v flatpak >/dev/null 2>&1; then
  echo "Fehler: 'flatpak' ist nicht installiert." >&2
  exit 1
fi

if [ ! -d "$UNPACKED_DIR" ]; then
  echo "Hinweis: $UNPACKED_DIR fehlt – erzeuge entpacktes Linux-Build mit electron-builder..."
  (cd "$ROOT_DIR" && npx electron-builder --linux dir)
fi

mkdir -p "$ROOT_DIR/dist"

echo "Baue Flatpak aus $MANIFEST..."
flatpak-builder \
  --force-clean \
  --user \
  --install-deps-from=flathub \
  --repo="$REPO_DIR" \
  "$BUILD_DIR" \
  "$MANIFEST"

BUNDLE_PATH="$ROOT_DIR/dist/kladde-x86_64.flatpak"
echo "Erzeuge Flatpak-Bundle: $BUNDLE_PATH"
flatpak build-bundle "$REPO_DIR" "$BUNDLE_PATH" "$APP_ID"

echo "Fertig: $BUNDLE_PATH"
echo "Testweise lokal (nur für aktuellen Benutzer) installieren:"
echo "  flatpak install --user --reinstall \"$BUNDLE_PATH\""
