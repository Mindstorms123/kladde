#!/usr/bin/env bash
set -euo pipefail

export TMPDIR="${XDG_RUNTIME_DIR:-/tmp}/app/${FLATPAK_ID:-io.github.mindstorms123.Kladde}"
mkdir -p "$TMPDIR"

has_ozone_flag=0
for arg in "$@"; do
  case "$arg" in
    --ozone-platform=*|--ozone-platform-hint=*)
      has_ozone_flag=1
      break
      ;;
  esac
done

if [ "$has_ozone_flag" -eq 0 ]; then
  set -- --ozone-platform-hint=auto "$@"
fi

exec zypak-wrapper /app/main/kladde "$@"
