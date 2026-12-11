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
| ✅ | Seitenmodus je Seite (Menü „Seite ▾“ neben „Papier“): die endlose Seite als Blätter in DIN A0–A6, hoch/quer, wie in Xournal++ – „+ Blatt darunter“, leeres letztes Blatt entfernen, Papiermuster je Blatt, Warnmarken für Inhalt über Blattgrenzen oder rechts außerhalb, Standard für neue Seiten |
| ✅ | Eigenes Drucken (`Strg+P` oder „Seite ▾“ → Drucken …): Blätter des Seitenmodus in exakter DIN-Größe, endlose Seite auf DIN-Seiten aufgeteilt (auf Breite verkleinern oder Originalgröße) oder als eine große Seite |
| ✅ | Export als PDF (auch eine riesige Einzelseite), PNG (je Blatt oder ein großes Bild, 1×/2×/3×), eigenständige HTML-Datei (Bilder eingebettet, Tinte als SVG) und Xournal++ (.xopp) |
| ⚠️ | Papier ist **nur in Kladde** sichtbar: Graph kennt keine Seiten-Linien/-Gitternetz. Die Einstellung reist im Seitenanhang `kladde-ink.json` (Feld `paper`) zu anderen Kladde-Geräten. |
| ⚠️ | Neue Handschrift wird als **Bild** in OneNote gespeichert – Graph kann keine echte Tinte schreiben. In Kladde bleibt sie als Vektor bearbeitbar (lokal gespeichert). |
| ⚠️ | OneNote-Handschrift kann in Kladde nicht gelöscht/geändert werden |

## Seitenmodus, Drucken & Exportieren

- **Koordinaten:** OneNote kennt nur eine endlose Seite mit absoluten Pixeln (96 dpi). Kladde legt die Blätter lückenlos
  darauf: Blatt *i* belegt `y ∈ [i·H, (i+1)·H)`, `x ∈ [0, W)` (A4 hoch = 794 × 1123 px). Nichts wird verschoben – die
  Trennlinie zwischen den Blättern ist nur gezeichnet. In OneNote bleibt die Seite unverändert; die Einstellung
  (`{format, orientation, sheets}`) reist im Anhang `kladde-ink.json` (Feld `layout`, fehlt = Seitenmodus aus) zu
  anderen Kladde-Geräten.
- **Drucken/PDF/PNG/HTML** bauen ein eigenes Ausgabedokument (eine Seite je Blatt bzw. Kachel, Text/Bilder/Code an
  ihrer gemessenen Position, Tinte als Vektor-SVG, Papier optional) und lassen es in einem unsichtbaren Fenster drucken
  (`webContents.print`), als PDF schreiben (`printToPDF`) oder kachelweise fotografieren (PNG). Eine einzelne
  PDF-Seite darf höchstens 75 000 px (≈ 19,8 m) lang sein, sonst wird automatisch auf DIN A4 aufgeteilt; viele
  PDF-Programme zeigen Seiten über 200 Zoll (≈ 5 m) ohnehin nicht an. Sehr große PNGs werden in mehrere Dateien
  (`name-01.png`, …) geteilt.
- **Xournal++ (.xopp, gzip-XML):**
  - *PDF als Hintergrund* (Standard, wie „PDF annotieren“): `name.xopp` + daneben `name.xopp.bg.pdf`
    (`<background type="pdf" domain="attach" filename="bg.pdf" pageno="N"/>` – Xournal++ sucht „attach“-Dateien als
    „Pfad der .xopp“ + „.“ + filename). Beide Dateien zusammen verschieben. Das PDF enthält Text, Bilder, Code und
    Papier; nur die Handschrift ist als Xournal++-Striche bearbeitbar (je Seite verschoben).
  - *Eine Datei ohne PDF*: Text/Bilder/Code als eingebettete PNG-Bilder (je Block ausgeschnitten, verschiebbar),
    Papier als Xournal++-Hintergrund (liniert → `ruled`, mit Rand → `lined`, kariert → `graph`, Punkte → `dotted`,
    Noten → `staves`, isometrisch → `isograph`).
  - Striche: `width="Nennbreite w1 … w(n−1)"` mit der Breite je Punkt aus dem Stiftdruck, 1 px = 0,75 pt. Text wird
    bewusst nicht als `<text>` exportiert (Formatierung, Listen, Tabellen, Code gingen verloren).
- Testhilfen: `KLADDE_EXPORT_DIR=<ordner>` schreibt Exporte ohne Speichern-Dialog dorthin,
  `KLADDE_PRINT_PDF=<datei.pdf>` druckt in eine PDF-Datei statt den Druckdialog zu öffnen.

## Aufbau

- `src/main/` – Hauptprozess: Anmeldung (MSAL, PKCE über localhost), Graph-Zugriff mit Drosselungs-Wiederholung, Zwischenspeicher, `kladde-res://` für Bilder, `export/` (unsichtbares Druck-/Renderfenster, Dateien schreiben)
- `src/renderer/` – Oberfläche; `page-view.js` (Seite anzeigen/bearbeiten), `patch.js` (Änderungen → Graph-PATCH-Befehle), `ink/` (Stift-Modul), `media/` (Bilder, PDFs, Anhänge), `code/` (Codeblöcke), `paper/` (Papier-Hintergründe), `seiten/` (Seitenmodus, DIN-Formate), `export/` (Drucken, PDF, PNG, HTML, Xournal++), `vendor/pdfjs/` (PDF.js), `vendor/highlightjs/` (highlight.js)
- `build/`, `flatpak/`, `electron-builder.yml` – Pakete

## Lizenz

[PolyForm Noncommercial 1.0.0](LICENSE.md) – Quellcode frei einsehbar, nutzen, ändern und weitergeben für **nicht-kommerzielle** Zwecke
(privat, Studium, Schule, Forschung, gemeinnützige Organisationen). Kommerzielle Nutzung ist nicht erlaubt.
Damit ist Kladde „source-available“, aber nicht Open Source im Sinne der OSI.

„OneNote“ und „Microsoft“ sind Marken der Microsoft Corporation. Kladde steht in keiner Verbindung zu Microsoft.
