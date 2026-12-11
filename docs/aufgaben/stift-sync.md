# Auftrag: Bessere Synchronisierung der Handschrift (Recherche + Prototyp)

Projekt: „Kladde“ (Electron-Client für OneNote über Microsoft Graph, Repo-Wurzel = aktueller Ordner). Lies zuerst
`README.md`, `src/renderer/page-view.js` (Methode `buildSave`), `src/renderer/patch.js`, `src/main/graph.js`.

## Ist-Zustand (das Problem)
- Graph kann laut Doku **keine echte Tinte (InkML) schreiben**, nur lesen (`GET …/pages/{id}/content?includeInkML=true`).
- Kladde speichert neue Striche deshalb als **PNG** in einem absolut positionierten `<div data-id="kl-inkbox-…"><img data-id="kl-ink-…"></div>`.
  Die **Vektordaten** liegen nur **lokal** (`~/.config/Kladde/speicher/stift/…`).
- Folgen: In OneNote (Windows/Web/Handy) ist es nur ein Bild; auf einem zweiten Rechner mit Kladde sind die Striche nicht mehr als Vektoren bearbeitbar;
  OneNote-Handschrift kann Kladde nicht ändern/löschen.

## Frage
Finde die **beste machbare Lösung**, Handschrift so zu speichern, dass sie (a) in OneNote gut aussieht, (b) auf anderen Geräten mit Kladde wieder als Vektoren bearbeitbar ist,
und (c) idealerweise in OneNote **echte Tinte** ist. Untersuche mindestens:

1. **Echte Tinte über Graph**: Gibt es (auch undokumentiert/Beta) einen Weg, InkML beim Anlegen oder PATCH einer Seite mitzuschicken (multipart-Teil `application/inkml+xml`, `<object>`, Beta-Endpunkte `graph.microsoft.com/beta/…/onenote`)? Quellen: learn.microsoft.com, GitHub-Issues, Stack Overflow, Microsoft Q&A. Belege mit Links.
2. **Vektordaten auf der Seite mitspeichern**, z. B.
   - als Dateianhang `<object data-attachment="kladde-ink.json" data="name:…" type="application/json">` (sichtbar als Anhang-Symbol – Nachteil?),
   - im PNG selbst (tEXt/iTXt-Chunk) – bleibt der PNG-Inhalt bei OneNote byte-genau erhalten oder wird umkodiert? (Doku/Erfahrungsberichte),
   - als SVG-Bild statt PNG (nimmt OneNote SVG an? wird es gerastert?),
   - Attribute/`alt`/`data-*` am Bild (welche überleben laut Ausgabe-HTML-Doku?).
3. **Vektordaten im App-Ordner von OneDrive** (`Files.ReadWrite.AppFolder`, `/me/drive/special/approot`) je Seite – synchronisiert zwischen Kladde-Installationen, OneNote sieht weiter das PNG.
4. **Natives OneNote-Format** (MS-ONESTORE/MS-ONE, FSSHTTP/MS-FSSHTTPB): realistischer Aufwand, um echte Tinte in eine Seite zu schreiben; gibt es Bibliotheken mit Schreibunterstützung? Nur Einschätzung, kein Bau.
5. Bewertung je Variante: Aufwand, Risiko (Datenverlust in echten Notizbüchern!), Nutzen, nötige Berechtigungen/Scopes.

## Prototyp (nur wenn eine Variante klar überzeugt und ohne Microsoft-Konto testbar ist)
- Neue Dateien **nur** unter `src/renderer/ink-sync/` und `test/ink-sync/` (z. B. Kodieren/Dekodieren von Vektordaten in PNG-Chunks oder kompaktes JSON-Format mit Tests via `node --test`).
- **Bestehende Dateien nicht ändern.** Keine Abhängigkeiten in package.json, keine Commits, kein `git` außer `git status`/`git diff`.
- Es gibt **keinen** Zugang zu einem Microsoft-Konto (die Zustimmungsseite von Microsoft ist gerade gestört) – nichts gegen echte Graph-Endpunkte testen, keine Zugangsdaten suchen.

## Ergebnis
`docs/forschung/stift-sync.md` (Deutsch): Kurzfazit oben (Empfehlung in 3–5 Sätzen), dann Varianten-Tabelle, Belege mit Links, konkreter Umsetzungsplan für die empfohlene Variante (welche Dateien in Kladde wie geändert werden müssten).
Dann **Bericht** mit `hc send <ABSENDER> "…"`: Empfehlung in 2–3 Sätzen + Pfad zur Datei. Bei Blockade sofort melden.
