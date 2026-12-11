# Auftrag: Offline bearbeiten + Anhänge, Volltextsuche, Seiten verschieben

Projekt „Kladde“ (Electron 45, ES-Module, kein Bundler, Renderer mit CSP `script-src 'self'`). Lies zuerst `README.md`, dann
`src/main/main.js`, `src/main/graph.js`, `src/main/store.js`, `src/main/demo.js`, `src/preload.cjs`, `src/renderer/app.js`, `src/renderer/page-view.js`, `src/renderer/patch.js`.
Testen ohne Microsoft-Konto (Microsofts Zustimmungsseite ist gerade gestört): **nur im Demo-Modus** und mit `node --test`.

## Regeln
- Du darfst die oben genannten Dateien sowie `src/renderer/index.html`, `src/renderer/style.css` ändern und neue Dateien unter `src/` und `test/` anlegen.
- **Nicht anfassen:** `src/renderer/ink/**`, `src/renderer/ink-sync/**` (macht ein anderer Agent), `src/main/auth.js`, Paket-Dateien (`electron-builder.yml`, `build/`, `flatpak/`), `package.json`-Abhängigkeiten.
- Keine Commits, kein `git` außer `git status`/`git diff`. Kein `sudo`. Keine Zugangsdaten suchen, nichts gegen echte Graph-Endpunkte senden.
- Deutsch in Oberfläche und Kommentaren, Stil des bestehenden Codes beibehalten. Bestehende Tests müssen grün bleiben (`npm test`).
- Der Demo-Modus (`src/main/demo.js`) muss jede neue Funktion nachbilden, damit man sie ohne Konto ausprobieren kann.
- Testen mit separatem Datenordner, weil evtl. eine Kladde läuft (Einzelinstanz-Sperre):
  `KLADDE_USERDATA=/tmp/kl-test KLADDE_DEMO=1 KLADDE_SHOT=/tmp/kl-test/bild.png KLADDE_SHOT_JS=<skript.js> npx electron .`
  (`KLADDE_SHOT_JS` wird im Renderer ausgeführt, Rückgabewert landet als `[shot-js]` in der Konsole, danach Bildschirmfoto + Ende – siehe `createWindow` in main.js.)
  Für Offline-Tests im Demo: eine Umgebungsvariable `KLADDE_DEMO_OFFLINE=1` einführen, mit der `demo.api` wie `graph.js` einen `OfflineError` wirft (und zur Laufzeit umschaltbar, z. B. über eine IPC-Testhilfe nur im Demo-Modus).

## 1. Offline bearbeiten
Heute: offline wird eine zwischengespeicherte Seite nur lesend angezeigt; Speichern schlägt fehl.
Ziel:
- Zwischengespeicherte Seiten sind offline **bearbeitbar** (Text + Stift). Beim Speichern ohne Verbindung landen die Änderungen in einer **Warteschlange** (persistiert in `store.js`, je Seite), die Seite zeigt „Offline gespeichert – wird übertragen, sobald online“.
- Wichtig: Graph-PATCH-Befehle verwenden **generierte IDs**, die sich nach jeder Änderung ändern. Deshalb pro Seite **nicht** mehrere PATCH-Pakete hintereinander stapeln, die auf veralteten IDs beruhen. Stattdessen je Seite den **Ausgangszustand (Original-HTML + lastModified bei Ladezeit)** und den **aktuellen Bearbeitungsstand** speichern und beim Übertragen **einmal** die Befehle gegen den Ausgangszustand berechnen (die Logik in `patch.js`/`page-view.js buildSave` wiederverwenden; ggf. so umbauen, dass der Diff aus gespeichertem HTML ohne sichtbares DOM berechnet werden kann – DOMParser steht im Renderer zur Verfügung).
- Beim Übertragen: aktuelle `lastModifiedDateTime` der Seite holen. Unverändert seit Ausgangszustand → PATCH senden, Warteschlange leeren, Seite neu laden. **Geändert** (jemand hat online weitergeschrieben) → **nichts überschreiben**: den lokalen Stand als **neue Seite** „<Titel> (Offline-Kopie <Datum>)“ im selben Abschnitt anlegen und den Nutzer im Statusbereich darauf hinweisen.
- Wiederholung automatisch, wenn die Verbindung zurück ist (`online`-Ereignis im Renderer + periodisch alle 60 s, solange etwas wartet) und beim Start. Anzeige der Anzahl wartender Seiten in der Werkzeugleiste.
- Auch offline: neue Seiten anlegen ist **nicht** nötig (Knopf darf offline deaktiviert bleiben).
- Stift-Daten (`ink:save`) wie bisher lokal; die PNG-Bilder gehören mit in die Warteschlange (als Binärdaten über IPC, wie heute bei `onenote:patch`).

## 2. Anhänge öffnen
`<object data-attachment="name.pdf" data="…/resources/{id}/$value" type="…">` wird heute nur als Hinweis-Chip angezeigt (siehe `sanitize` in page-view.js, Original-`data` wird entfernt – die Ressourcen-ID vorher als `data-kl-res` merken).
Ziel: Klick auf den Chip lädt die Datei über den Hauptprozess (`graph.resource`, zwischengespeichert), speichert sie unter `app.getPath('temp')/kladde-anhaenge/<sicherer-name>` und öffnet sie mit `shell.openPath`. Zusätzlich Kontextmenü/zweiter Knopf „Speichern unter …“ (`dialog.showSaveDialog`). Dateinamen säubern (kein Pfad-Traversal). Chips bleiben `contenteditable=false` und dürfen nicht in die Diff-Blöcke geraten (Attribut `data-kladde-ui` beibehalten).

## 3. Volltextsuche über alle Seiten
- Suchfeld oben in der Werkzeugleiste (Strg+F / Strg+K). Online: Graph unterstützt `GET /me/onenote/pages?search=<text>` (prüfe in der Doku, ob `search` für Seiten in v1.0 noch geht; Fallback `$filter=contains(tolower(title),'…')` für Titel). Offline bzw. zusätzlich: **lokale Suche** über alle zwischengespeicherten Seiten (Text aus dem gespeicherten HTML extrahieren, im Hauptprozess, einfacher Index im `store`).
- Ergebnisliste mit Seitentitel, Abschnitt/Notizbuch und Textausschnitt mit hervorgehobenem Treffer; Klick öffnet Abschnitt + Seite und scrollt zum Treffer.
- Demo: Suche über die Beispielseiten.

## 4. Seiten verschieben/kopieren
- Graph: `POST /me/onenote/pages/{id}/copyToSection` (Body `{ "id": "<Ziel-Abschnitt>" }`, asynchron, Antwort mit Operation → `GET /me/onenote/operations/{id}` abfragen bis `completed`). Verschieben = kopieren + Original löschen **erst nach erfolgreichem Kopieren**. Prüfe die Doku zu `copyToSection`, Rückgabe und Fehlerfällen.
- Oberfläche: Rechtsklick auf eine Seite in der Seitenliste öffnet ein kleines Menü (heute löscht Rechtsklick sofort nach Rückfrage – ersetzen durch Menü mit „Verschieben nach …“, „Kopieren nach …“, „Löschen“). Zielauswahl als Dialog mit dem Notizbuch-Baum. Drag & Drop einer Seite auf einen Abschnitt im Baum = verschieben (optional).
- Offline deaktiviert.

## Abschluss
- `npm test` grün, neue Tests für reine Logik (Warteschlange, Konflikt-Entscheidung, Suche/Ausschnitt, Dateinamen-Säuberung).
- Im Demo-Modus per `KLADDE_SHOT_JS`-Skript nachweisen: offline bearbeiten → online → übertragen; Konfliktfall → Offline-Kopie; Anhang öffnen (Demo-Anhang ergänzen); Suche findet Text; Seite verschieben. Bildschirmfotos unter `docs/forschung/screenshots/` ablegen.
- README-Tabelle „Was geht“ aktualisieren.
- Dann **Bericht** mit `hc send <ABSENDER> "…"`: was fertig ist, was getestet wurde, offene Punkte/Risiken. Bei Blockade sofort melden.
