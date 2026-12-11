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
| ✅ | Bilder und PDF-Seiten drehen (Rechtsklick: 90° rechts/links, 180°; `Strg+R` / `Strg+Umschalt+R`) – frisch eingefügte PDF-Seiten werden neu gerendert, sonst wird das Originalbild gedreht |
| ✅ | Stift: Druck, Farben, Textmarker, Radierer/Radier-Ende, Rückgängig; Finger scrollt |
| ✅ | Handschrift aus OneNote wird angezeigt (InkML), sofern Graph sie liefert |
| ✅ | Papier je Seite (Knopf neben ↶/↷): liniert (eng/normal/weit), kariert (4 mm/5 mm/1 cm), Punkte, Notenlinien, isometrisch; Linienfarbe, rote Randlinie, Standard für neue Seiten |
| ⚠️ | Papier ist **nur in Kladde** sichtbar: Graph kennt keine Seiten-Linien/-Gitternetz. Die Einstellung reist im Seitenanhang `kladde-ink.json` (Feld `paper`) zu anderen Kladde-Geräten. |
| ⚠️ | Neue Handschrift wird als **Bild** in OneNote gespeichert – Graph kann keine echte Tinte schreiben. In Kladde bleibt sie als Vektor bearbeitbar (lokal gespeichert). |
| ⚠️ | OneNote-Handschrift kann in Kladde nicht gelöscht/geändert werden |

## Aufbau

- `src/main/` – Hauptprozess: Anmeldung (MSAL, PKCE über localhost), Graph-Zugriff mit Drosselungs-Wiederholung, Zwischenspeicher, `kladde-res://` für Bilder
- `src/renderer/` – Oberfläche; `page-view.js` (Seite anzeigen/bearbeiten), `patch.js` (Änderungen → Graph-PATCH-Befehle), `ink/` (Stift-Modul), `media/` (Bilder, PDFs, Anhänge), `code/` (Codeblöcke), `paper/` (Papier-Hintergründe), `vendor/pdfjs/` (PDF.js), `vendor/highlightjs/` (highlight.js)
- `build/`, `flatpak/`, `electron-builder.yml` – Pakete

## Lizenz

[PolyForm Noncommercial 1.0.0](LICENSE.md) – Quellcode frei einsehbar, nutzen, ändern und weitergeben für **nicht-kommerzielle** Zwecke
(privat, Studium, Schule, Forschung, gemeinnützige Organisationen). Kommerzielle Nutzung ist nicht erlaubt.
Damit ist Kladde „source-available“, aber nicht Open Source im Sinne der OSI.

„OneNote“ und „Microsoft“ sind Marken der Microsoft Corporation. Kladde steht in keiner Verbindung zu Microsoft.
