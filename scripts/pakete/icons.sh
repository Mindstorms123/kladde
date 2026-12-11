#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SVG_FILE="$ROOT_DIR/build/icon.svg"
OUT_DIR="$ROOT_DIR/build/icons"
SIZES=(16 24 32 48 64 128 256 512)

if [ ! -f "$SVG_FILE" ]; then
  echo "Fehler: SVG-Vorlage nicht gefunden: $SVG_FILE" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

if command -v rsvg-convert >/dev/null 2>&1; then
  TOOL="rsvg-convert"
elif command -v magick >/dev/null 2>&1; then
  TOOL="magick"
elif command -v convert >/dev/null 2>&1; then
  TOOL="convert"
else
  echo "Fehler: Weder rsvg-convert noch ImageMagick (magick/convert) gefunden." >&2
  echo "Unter Fedora installieren mit: sudo dnf install librsvg2-tools" >&2
  exit 1
fi

echo "Erzeuge PNG-Icons aus $SVG_FILE mit $TOOL..."
for size in "${SIZES[@]}"; do
  out="$OUT_DIR/${size}x${size}.png"
  case "$TOOL" in
    rsvg-convert)
      rsvg-convert -w "$size" -h "$size" "$SVG_FILE" -o "$out"
      ;;
    magick)
      magick -background none -density 384 "$SVG_FILE" -resize "${size}x${size}" "$out"
      ;;
    convert)
      convert -background none -density 384 "$SVG_FILE" -resize "${size}x${size}" "$out"
      ;;
  esac
  echo "  -> $out"
done
