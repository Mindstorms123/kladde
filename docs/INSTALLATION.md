# Installation von Kladde unter Linux

Kladde ist ein Electron-Client für OneNote-Notizbücher unter Linux mit Stiftunterstützung.

---

## 1. Fedora (RPM – empfohlen für Fedora 44+)

Das RPM-Paket installiert die Anwendung nach `/opt/Kladde/`, legt einen Starter unter `/usr/bin/kladde` an und richtet Desktop-Eintrag, Icons sowie AppStream-Metadaten ein.

```bash
sudo dnf install ./dist/kladde-*.rpm
```

Starten über das Anwendungsmenü (**Kladde**) oder im Terminal:

```bash
kladde --ozone-platform-hint=auto
```

---

## 2. Ubuntu / Debian / Linux Mint (DEB)

Das DEB-Paket bringt die Abhängigkeit `libsecret-1-0` für den sicheren System-Schlüsselbund mit.

```bash
sudo apt install ./dist/kladde_*_amd64.deb
```

Alternativ mit `dpkg` (anschließend fehlende Abhängigkeiten auflösen):

```bash
sudo dpkg -i ./dist/kladde_*_amd64.deb
sudo apt-get install -f
```

---

## 3. AppImage (alle Distributionen)

Das AppImage läuft ohne Installation auf nahezu jeder aktuellen Linux-Distribution (`x86_64`):

```bash
chmod +x ./dist/Kladde-*.AppImage
./dist/Kladde-*.AppImage
```

### Hinweis zu FUSE / Fedora 44 ohne `libfuse2`

Fedora 44 liefert standardmäßig nur `fuse3` aus, jedoch kein `fuse-libs` (`libfuse.so.2`).  
Kladde verwendet deshalb in `electron-builder.yml` die neuere statische AppImage-Laufzeit (`toolsets.appimage: "1.0.3"`), die unter Fedora 44 direkt ohne `libfuse2` startet.

Falls auf einem System (z. B. in Containern oder Minimal-Installationen ohne FUSE) dennoch eine FUSE-Fehlermeldung erscheint, kann das AppImage ohne FUSE-Mount direkt entpackt und gestartet werden:

```bash
./dist/Kladde-*.AppImage --appimage-extract-and-run
```

---

## 4. Flatpak

Das Flatpak-Manifest liegt unter `flatpak/io.github.mindstorms123.Kladde.yml` und basiert auf `org.freedesktop.Platform` (`25.08`) sowie `org.electronjs.Electron2.BaseApp` (`25.08`).

### Voraussetzungen

- `flatpak` und `flatpak-builder` installiert:
  - Fedora: `sudo dnf install flatpak flatpak-builder`
  - Ubuntu/Debian: `sudo apt install flatpak flatpak-builder`
- Flathub-Remote eingerichtet:
  ```bash
  flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
  ```

### Bauen und lokal installieren

```bash
./scripts/pakete/flatpak.sh
flatpak install --user --reinstall ./dist/kladde-x86_64.flatpak
```

Starten:

```bash
flatpak run io.github.mindstorms123.Kladde
```

---

## 5. Wayland & X11 (Stiftdruck-Hinweis)

Die Desktop-Starter und der Flatpak-Wrapper übergeben standardmäßig `--ozone-platform-hint=auto`. Damit nutzt Kladde automatisch **Wayland**, wenn eine Wayland-Sitzung aktiv ist, und fällt ansonsten auf X11 zurück.

Falls unter Wayland der **Stiftdruck** (`pressure`), die Neigung (`tilt`) oder bestimmte Tablett-Tasten nicht erkannt werden (oder Grafikartefakte auftreten), kann Kladde explizit im X11-/XWayland-Modus gestartet werden:

- **RPM / DEB (Terminal):**
  ```bash
  kladde --ozone-platform=x11
  ```
- **AppImage:**
  ```bash
  ./dist/Kladde-*.AppImage --ozone-platform=x11
  ```
- **Flatpak:**
  ```bash
  flatpak run io.github.mindstorms123.Kladde --ozone-platform=x11
  ```

Für eine dauerhafte Umstellung bei RPM/DEB kann der Starter nach `~/.local/share/applications/kladde.desktop` kopiert und dort in der `Exec=`-Zeile `--ozone-platform-hint=auto` durch `--ozone-platform=x11` ersetzt werden.

---

## 6. Deinstallation

- **Fedora (RPM):**
  ```bash
  sudo dnf remove kladde
  ```
- **Ubuntu / Debian (DEB):**
  ```bash
  sudo apt remove kladde
  ```
- **AppImage:**  
  Die `.AppImage`-Datei einfach löschen.
- **Flatpak:**
  ```bash
  flatpak uninstall io.github.mindstorms123.Kladde
  ```

Benutzereinstellungen und lokale Zwischenspeicher liegen (je nach Installationsart) unter `~/.config/Kladde` bzw. `~/.var/app/io.github.mindstorms123.Kladde` und können bei Bedarf manuell entfernt werden.

---

## 7. Updates & Releases

### Updates in der App

- **AppImage, DEB und RPM:** Kladde prüft beim Start (kurz verzögert) sowie regelmäßig im Hintergrund gegen die GitHub Releases. Neue Versionen werden nicht automatisch heruntergeladen – bei einem Fund erscheint ein Hinweis mit den Optionen **„Jetzt aktualisieren“**, **„Später erinnern“** (nach 24 Stunden) oder **„Diese Version überspringen“**. Über **Konto → Nach Updates suchen…** lässt sich jederzeit manuell prüfen.
  - Bei **DEB** und **RPM** fragt das System zur Paket-Installation eine Administrator-Berechtigung über `pkexec` (Polkit) ab.
  - Ungespeicherte Notizänderungen werden vor einem Update-Neustart durch den normalen Schließ-Ablauf geschützt.
- **Flatpak:** Im Flatpak-Paket ist das Selbst-Update deaktiviert; Aktualisierungen erfolgen regulär über `flatpak update io.github.mindstorms123.Kladde` bzw. das Software-Center.

### Neuen GitHub-Release auslösen

Die Pakete (`AppImage`, `rpm`, `deb`) und die Update-Metadaten (`latest-linux.yml`) werden automatisch über `.github/workflows/release.yml` gebaut und veröffentlicht, sobald ein Versions-Tag gepusht wird:

1. Version in `package.json` und `package-lock.json` aktualisieren (optional auch `<releases>` in `build/io.github.mindstorms123.Kladde.metainfo.xml` ergänzen):
   ```bash
   npm version 0.3.0 --no-git-tag-version
   ```
2. Änderungen auf `main` committen und nach GitHub pushen.
3. Passenden Tag im Format `vX.Y.Z` erstellen und pushen:
   ```bash
   git tag v0.3.0
   git push origin v0.3.0
   ```

Für einen manuellen Test-Build ohne Veröffentlichung lässt sich der Workflow in GitHub Actions zusätzlich über **Run workflow** (`workflow_dispatch`) starten.
