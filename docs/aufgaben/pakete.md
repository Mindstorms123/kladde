# Auftrag: Pakete für alle Linux-Distributionen

Projekt: „Kladde“, ein Electron-45-Client (Node 26, ES-Module, Einstieg `src/main/main.js`) für OneNote-Notizbücher unter Linux.
Ein anderer Agent baut parallel den Programmcode. **Du schreibst ausschließlich:**
`electron-builder.yml`, `build/` (Icons, .desktop-Vorlage, AppStream), `flatpak/`, `scripts/pakete/`, `docs/INSTALLATION.md`.
**package.json nicht anfassen** (Skript `dist` ruft `electron-builder --linux AppImage rpm deb` auf und liest `electron-builder.yml`).
Keine Commits, kein `git` außer `git status`/`git diff`. Kein `sudo`. Wenn ein Werkzeug fehlt (z. B. flatpak-builder), nicht installieren, sondern im Bericht nennen.

## Ziel
1. **RPM für Fedora** (Hauptziel, Fedora 44 x86_64) – installierbar mit `sudo dnf install ./dist/kladde-*.rpm`.
2. **AppImage** für alle anderen Distros. Achtung: Fedora 44 hat kein `fuse-libs` (libfuse2) installiert, nur fuse3 – prüfe, ob die von electron-builder 26 verwendete AppImage-Laufzeit ohne libfuse2 startet; sonst in INSTALLATION.md `--appimage-extract-and-run` bzw. die Abhilfe beschreiben.
3. **DEB** für Debian/Ubuntu.
4. **Flatpak-Manifest** `flatpak/io.github.mindstorms123.Kladde.yml` auf Basis `org.freedesktop.Platform` 25.08 + `org.electronjs.Electron2.BaseApp` (aktuelle passende Branch selbst ermitteln), das die bereits gebauten electron-builder-Dateien (`dist/linux-unpacked`) verpackt (Typ „dir“-Quelle) – kein npm-Offline-Build nötig. Rechte: `--socket=wayland --socket=fallback-x11 --share=ipc --device=dri --share=network --talk-name=org.freedesktop.secrets --talk-name=org.kde.kwalletd6 --talk-name=org.kde.kwalletd5 --filesystem=xdg-download` (Begründung je Recht als Kommentar). Zusätzlich `--device=all` NUR falls nötig für Stift/Tablet – unter Wayland kommen Stiftereignisse über den Compositor, also eigentlich nicht nötig; begründen. Ein Skript `scripts/pakete/flatpak.sh` baut es (falls flatpak-builder fehlt: klare Meldung).

## Details
- App-ID `io.github.mindstorms123.Kladde`, Produktname „Kladde“, Kategorie Office;Notes (bzw. `Office;TextEditor;` gültig nach freedesktop-Spezifikation prüfen), Kommentar „Notizbücher aus OneNote unter Linux – mit Stift“.
  **Keine Microsoft-Logos oder -Namen im Icon**, eigenes Icon: schlichtes SVG (aufgeschlagenes Heft/Kladde mit Stift, Farbe Tinte-Blau #2f4f8f auf Papier #f6f1e4), daraus PNGs 16–512 erzeugen (rsvg-convert oder ImageMagick, falls vorhanden; sonst Skript dafür beilegen) nach `build/icons/`.
- .desktop: `StartupWMClass=Kladde`, `Exec=kladde %U`; MIME-/URL-Handler nicht nötig.
- Electron-Startoptionen für Wayland: In electron-builder `executableArgs: ["--ozone-platform-hint=auto"]` (für RPM/DEB in die Starter-Skripte; prüfe, ob electron-builder das für Linux-Ziele unterstützt, sonst über ein Wrapper-Skript). Für das Flatpak über `command`-Wrapper mit `zypak-wrapper`.
- `electron-builder.yml`: appId, productName, `files` (src/**, package.json, node_modules nur Produktiv-Abhängigkeiten – Standard), `asar: true`, linux targets AppImage/rpm/deb für x64 (arm64 optional als Kommentar), `rpm.depends` minimal halten (libsecret für Passwortspeicher: `libsecret`), `deb.depends` analog (`libsecret-1-0`), `synopsis`, `description`, `category`, `maintainer`, `vendor`. AppStream-Metadaten `build/io.github.mindstorms123.Kladde.metainfo.xml` (gültig nach `appstreamcli validate`, falls vorhanden).
- `rpm` baut electron-builder über fpm; prüfe, ob das unter Fedora 44 ohne Ruby-Systempaket funktioniert (electron-builder lädt fpm selbst herunter). rpmbuild ist installiert.

## Testen
- Ein Platzhalter-Hauptprozess existiert vielleicht noch nicht vollständig – zum Testen der Paketierung reicht es, dass `src/main/main.js` existiert. Baue mit `npx electron-builder --linux rpm AppImage deb` (dauert; Ausgabe nach `dist/`). Prüfe mit `rpm -qlp dist/*.rpm | head`, ob .desktop und Icons drin sind, und starte das AppImage einmal kurz mit `--appimage-extract-and-run`/normal und beende es wieder (nur prüfen, dass es startet; Fenster darf leer sein).
- **Nichts systemweit installieren.**

## Abschluss
`docs/INSTALLATION.md` (Deutsch): Installation je Distro (Fedora RPM, Ubuntu/Debian DEB, AppImage überall, Flatpak), Wayland/X11-Hinweis (`--ozone-platform=x11` falls der Stiftdruck unter Wayland fehlt), Deinstallation.
Dann **Bericht** mit `hc send <ABSENDER> "…"`: was gebaut wurde (Dateinamen und Größen), was getestet ist, was offen/blockiert ist.
