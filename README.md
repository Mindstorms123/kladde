# Kladde

Linux-Client für OneNote-Notizbücher über Microsoft Graph – mit Stiftunterstützung (Druck, Radier-Ende, Handballen-Erkennung).
Kein Microsoft-Produkt; nutzt die offizielle Graph-Schnittstelle mit deiner eigenen App-Registrierung.

## Starten

```sh
npm install
npm start          # normal (Wayland, falls verfügbar)
npm run demo       # Demo-Modus mit Beispiel-Notizbuch, ohne Konto (PATCH-Befehle → ~/.config/Kladde-Demo/demo-patch.log)
npm test           # Tests (Änderungsbefehle, InkML, Stift-Geometrie)
npm run dist       # AppImage, RPM, DEB nach dist/
```

Installation je Distribution: [docs/INSTALLATION.md](docs/INSTALLATION.md).

## Einrichtung (einmalig)

1. [entra.microsoft.com](https://entra.microsoft.com) › App-Registrierungen › Neue Registrierung, Name „Kladde“,
   Kontotyp „beliebiges Organisationsverzeichnis und persönliche Microsoft-Konten“.
2. Umleitungs-URI: Plattform „Öffentlicher Client/nativ (mobil und Desktop)“, `http://localhost`.
3. Anwendungs-ID (Client-ID) in Kladde eintragen → Anmeldung im Browser.

Berechtigungen (delegiert): `Notes.ReadWrite`, `User.Read`. Die Anmeldung liegt verschlüsselt im Schlüsselbund (libsecret/KWallet).

## Was geht – und was (noch) nicht

| | |
|---|---|
| ✅ | Notizbücher, Abschnittsgruppen, Abschnitte, Seiten (mit Unterseiten-Ebenen) |
| ✅ | Seiten lesen mit Text, Listen, Tabellen, Bildern, Aufgaben-Kästchen; offline lesen aus dem Zwischenspeicher |
| ✅ | Text bearbeiten (fett, kursiv, Überschriften, Listen, Aufgaben), neue Textblöcke per Klick, Titel ändern |
| ✅ | Codeblöcke mit Live-Syntaxhervorhebung (highlight.js, Einrückung, Zeilennummern, Kopieren) – als einzellige Tabelle mit Inline-Farben in OneNote |
| ✅ | Code aus Dateien: „Code ▾ › Code aus Datei …“, „Datei …“ im Codeblock (ersetzen/anhängen) oder Quelltext-Datei auf Seite/Block ziehen; Sprache aus der Endung, Dateiname als Zeile über dem Block, UTF-8/BOM/UTF-16 mit Windows-1252-Rückfall, Binärdateien abgelehnt, Grenze 10 000 Zeilen / 300 KB (sonst nur der Anfang); „Als Datei …“ speichert den Code wieder als Datei |
| ✅ | Code beim Einfügen erkennen: Strg+V von Quelltext (Python, Java, C/C++, C#, JS/TS, HTML, CSS, SQL, Bash, JSON, VHDL, Verilog, Assembler, LaTeX) wird zum Codeblock mit passender Sprache – Struktur, Schlüsselwörter und highlight.js, Hinweise aus VS Code und `<pre><code class="language-…">`; Prosa, Listen, Formeln und Tabellen bleiben Text. „Als Text“ im Block oder Strg+Z macht normalen Text daraus, Strg+Umschalt+V fügt immer als Text ein, abschaltbar unter „Code ▾“ |
| ✅ | Neue Seiten anlegen; Seiten verschieben, kopieren und löschen (Rechtsklick in der Seitenliste oder Ziehen auf Abschnitt) |
| ✅ | Offline bearbeiten zwischengespeicherter Seiten (Text + Stift) mit Warteschlange, automatischem Abgleich und Offline-Kopie bei Konflikten |
| ✅ | Dateianhänge öffnen und über „Speichern unter …“ sichern |
| ✅ | Volltextsuche über alle Seiten (`Strg+F` / `Strg+K`, online + lokaler Index für zwischengespeicherte Seiten) |
| ✅ | Bilder einfügen (Werkzeugleiste, Zwischenablage, Drag & Drop), skalieren, verschieben, löschen, Vollbild-Lightbox & „Bild speichern unter …“ |
| ✅ | PDFs als Seiten-Ausdruck (via pdf.js) + Anhang sowie beliebige Dateien als Anhang einfügen |
| ✅ | Freie Platzierung: frei abgelegte Bilder/PDF-Seiten weichen Text, Bildern, Codeblöcken und Zeichnungen aus (unter das unterste überlappende Objekt, PDF-Seiten untereinander) |
| ✅ | Bild/PDF-Seite „Als Hintergrund festlegen“ / „Hintergrund lösen“ (Rechtsklick): liegt in Kladde fest hinter Text und Tinte, nicht auswählbar; frei eingefügte PDFs standardmäßig als Hintergrund (umschaltbar im Rechtsklick-Menü). In OneNote ein normales Bild an gleicher Stelle (Kennzeichen `data-id="kl-bg-…"`) |
| ✅ | HTML-Dateien interaktiv einbetten (Knopf „HTML“, Drag & Drop, Einfügen): Skripte, Knöpfe, Formulare und Canvas laufen live in der Seite; mit dem Stift darüber zeichnen (normale Kladde-Tinte). Kopfleiste: „✎ Zeichnen / ☝ Bedienen“ (was der Stift im Stiftmodus über der Datei tut – im Textmodus ist sie immer bedienbar), Neu laden, eigenes Fenster, Netz, Speichern unter, Entfernen; Griff unten rechts ändert die Größe, Ziehen am Dateinamen verschiebt. Details unten |
| ⚠️ | In **OneNote** erscheint eine eingebettete HTML-Datei als **Vorschaubild** (Bildschirmfoto in Einbettungsgröße) plus **Dateianhang** – interaktiv ist sie nur in Kladde |
| ✅ | Bilder und PDF-Seiten drehen (Rechtsklick: 90° rechts/links, 180°; `Strg+R` / `Strg+Umschalt+R`) – frisch eingefügte PDF-Seiten werden neu gerendert, sonst wird das Originalbild gedreht |
| ✅ | Stift: Druck, Farben, Textmarker, Radierer/Radier-Ende, Rückgängig; Finger scrollt |
| ✅ | Handschrift aus OneNote wird angezeigt (InkML), sofern Graph sie liefert |
| ✅ | Papier je Seite (Knopf neben ↶/↷): liniert (eng/normal/weit), kariert (4 mm/5 mm/1 cm), Punkte, Notenlinien, isometrisch; Linienfarbe, rote Randlinie, Standard für neue Seiten |
| ⚠️ | Papier ist **nur in Kladde** sichtbar: Graph kennt keine Seiten-Linien/-Gitternetz. Die Einstellung reist im Seitenanhang `kladde-ink.json` (Feld `paper`) zu anderen Kladde-Geräten. |
| ⚠️ | Neue Handschrift wird als **Bild** in OneNote gespeichert – Graph kann keine echte Tinte schreiben. In Kladde bleibt sie als Vektor bearbeitbar (lokal gespeichert). |
| ⚠️ | OneNote-Handschrift kann in Kladde nicht gelöscht/geändert werden |

## Eingebettete HTML-Dateien

**Darstellung in OneNote** (ein absolut positioniertes div je Einbettung):

```html
<div data-id="kl-html-<id>-<B>x<H>" style="position:absolute;left:…;top:…;width:…">
  <img data-id="kl-htmlimg-<id>[-net]" src="name:…" width="B" height="H" alt="HTML: datei.html (…)" />
  <object data-attachment="datei.html" type="text/html" data="name:…"></object>
</div>
```

Kladde erkennt die Kennung am div, blendet Bild und Anhang aus und zeigt die Datei live. Weil Graph divs nach dem Anlegen
nicht mehr ändern kann, stehen die aktuelle Größe (width/height) und die Netz-Freigabe (`-net`) am Vorschaubild: Größe
ändern ersetzt nur das Bild, Verschieben einer gespeicherten Einbettung leert das alte div und legt ein neues an.
Geht die Kennung verloren (z. B. in OneNote bearbeitet), zeigt Kladde wie gewohnt Bild + Anhang-Chip.
Offline eingefügte Einbettungen werden aus der Warteschlange übertragen und landen bei Konflikten auch in der Offline-Kopie.
Nach dem Speichern bleibt der Zustand der Live-Ansicht erhalten (der Rahmen wird beim Neuladen der Seite umgehängt).

**Sicherheit** – das HTML gilt als nicht vertrauenswürdig:
- `iframe sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"` – **ohne** `allow-same-origin`:
  undurchsichtiger Ursprung, kein Zugriff auf Kladde (`parent`, `window.kladde`), Speicher (localStorage/Cookies) oder andere Einbettungen;
  eigener Renderer-Prozess (Site-Isolation), kein Node, kein Preload.
- Auslieferung über `kladde-html://<zufallstoken>/` (je Einbettung eigener Token) mit eigener Content-Security-Policy im Header:
  `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:;
  media-src data: blob:; font-src data:; connect-src 'none'; worker-src blob: data:; frame-src 'none'; object-src 'none';
  form-action 'none'; base-uri 'none'; manifest-src 'none'; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox`.
  Kein `fetch`/XHR/WebSocket, kein Nachladen aus dem Netz, kein Zugriff auf `kladde-res://`.
- „Netz“ (je Einbettung, mit Rückfrage) erlaubt zusätzlich `http:`/`https:` (bzw. `ws:`/`wss:`) – nie `*`.
- Navigationen des Rahmens weg von `kladde-html:` werden blockiert; Popups/Links öffnen im externen Browser (nur http/https/mailto,
  gedrosselt: höchstens 1 je Sekunde und 5 je Minute). Keine Berechtigungen (Kamera, Mikrofon, Ort …) für eingebettetes HTML.
- Vorschaubild und „eigenes Fenster“ laufen in einer eigenen, flüchtigen Sitzung (`kladde-html`, ohne Zugriff auf Kladde-Daten).

**Grenzen:** nur einzelne HTML-Dateien (höchstens 5 MB) – Bilder/Skripte daneben (relative Pfade) werden nicht mitgeladen;
Inhalte deshalb als data:-URI oder inline einbetten. Skripte im Rahmen laufen in einem eigenen Prozess, eine Endlosschleife
blockiert daher nur die Einbettung. Tastenkürzel von Kladde (z. B. Strg+S) wirken nicht, solange der Fokus in der Einbettung liegt.

## Aufbau

- `src/main/` – Hauptprozess: Anmeldung (MSAL, PKCE über localhost), Graph-Zugriff mit Drosselungs-Wiederholung, Zwischenspeicher, `kladde-res://` für Bilder
- `src/renderer/` – Oberfläche; `page-view.js` (Seite anzeigen/bearbeiten), `patch.js` (Änderungen → Graph-PATCH-Befehle), `ink/` (Stift-Modul), `media/` (Bilder, PDFs, Anhänge), `code/` (Codeblöcke), `paper/` (Papier-Hintergründe), `html-embed/` (eingebettete HTML-Dateien; Hauptprozess-Teil in `src/main/html-embed/`), `vendor/pdfjs/` (PDF.js), `vendor/highlightjs/` (highlight.js)
- `build/`, `flatpak/`, `electron-builder.yml` – Pakete

## Lizenz

[PolyForm Noncommercial 1.0.0](LICENSE.md) – Quellcode frei einsehbar, nutzen, ändern und weitergeben für **nicht-kommerzielle** Zwecke
(privat, Studium, Schule, Forschung, gemeinnützige Organisationen). Kommerzielle Nutzung ist nicht erlaubt.
Damit ist Kladde „source-available“, aber nicht Open Source im Sinne der OSI.

„OneNote“ und „Microsoft“ sind Marken der Microsoft Corporation. Kladde steht in keiner Verbindung zu Microsoft.
