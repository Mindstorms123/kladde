# Auftrag: Radierer – ganzer Strich **und** Bereichs-Radierer mit Größen

Projekt „Kladde“ (Electron-Client für OneNote, Repo-Wurzel = aktueller Ordner, **eigener Git-Worktree auf Branch `radierer`**).
Lies `src/renderer/ink/README.md`, `src/renderer/ink/ink-layer.js` (Werkzeug `eraser`, `penEraseHeld/penEraseHover`, Undo/Redo, `onChange`), `src/renderer/ink/render.js` (`hitTest`, `strokeOutline`), `src/renderer/ink/groups.js` (`planInkSave`, Bedeutung von `groupId`), `src/renderer/app.js` + `src/renderer/index.html` (Knopf `[data-eraser]`).

## Wunsch des Nutzers
„Nicht nur Strich, sondern auch Radierer mit Größen, der in dem Bereich radiert, wo er ist, nicht die ganze Linie – also beides.“

## Funktion (wie OneNote: „Strichradierer“ und „Punktradierer“ klein/mittel/groß)
- Radierer-Knopf bekommt ein kleines Aufklappmenü (wie das Formen-Menü): **Strich-Radierer** (löscht ganze Striche, heutiges Verhalten) und **Bereichs-Radierer** in Größen **klein / mittel / groß** (z. B. 6 / 14 / 28 px Durchmesser, zoomunabhängig in Seiten-Koordinaten umgerechnet), optional Schieberegler. Wahl in `localStorage` merken; Knopf zeigt aktuelle Art („Radierer ▾“ / „Radierer · M ▾“).
- **Bereichs-Radierer**: entfernt nur die Teile von Strichen, die der Kreis unter dem Stift überstreicht (auch zwischen zwei Abtastpunkten – Kapsel/Segment-Test, damit schnelles Wischen keine Lücken lässt). Ein Strich wird dabei in **mehrere Teilstriche geteilt**; Schnittkanten genau an der Kreisgrenze interpolieren (inkl. Druck), sehr kurze Reste (< ~2 px) verwerfen. Textmarker genauso.
- Teilstriche: neue IDs, **`groupId` des Ursprungsstrichs behalten** (gehören zum selben gespeicherten Bild → `planInkSave` macht daraus ein `replace`), `kind/color/width/opacity` übernehmen.
- Cursor-Vorschau: Kreis in Radierergröße folgt dem Stift/der Maus (Hover), auch beim Radier-Ende des Stifts.
- **Radier-Ende/Taste A des Stifts** (`buttons 32` / `button 5`) nutzt die **aktuell gewählte** Radierer-Art; Taste B bleibt Lasso.
- Ein Radiervorgang (Aufsetzen bis Abheben) = **eine** Undo-Einheit; Leistung: nur Striche prüfen, deren Bounding-Box den Radierer berührt; Vorschau flüssig auch bei vielen Strichen (nur betroffene Bereiche neu zeichnen).
- Lasso-Auswahl, Formen, Auto-Form und Hilfslinien dürfen nicht kaputtgehen.

## Regeln
- Ändern erlaubt: `src/renderer/ink/**`, `test/ink/**`, `src/renderer/app.js`, `src/renderer/index.html`, `src/renderer/style.css` (nur Radierer-Menü). **Nicht** `page-view.js`, `patch.js`, `src/main/**`. Parallel arbeiten zwei andere Agenten in `ink-layer.js` (Hilfslinien/Einrasten; Formerkennung) → Änderungen dort **klein und gut abgegrenzt** halten, neue Logik in eigene Datei, z. B. `src/renderer/ink/erase.js` (reine Geometrie, ohne DOM, testbar).
- Keine Abhängigkeiten, kein `sudo`. Commits **nur auf Branch `radierer`** in diesem Worktree (kein push, kein Wechsel auf main).
- Tests `test/ink/erase.test.js`: Teilen in der Mitte, am Anfang/Ende, mehrfaches Teilen, schnelles Wischen zwischen Abtastpunkten, Reste verwerfen, groupId bleibt, Druck interpoliert; `npm test` komplett grün.
- Demo: `KLADDE_USERDATA=/tmp/kl-rad KLADDE_DEMO=1 KLADDE_SHOT=/tmp/kl-rad/bild.png KLADDE_SHOT_JS=<skript.js> npx electron .` (Renderer-Skript, Rückgabe `[shot-js]`, dann Bildschirmfoto). Strich zeichnen, mit Bereichs-Radierer mittendurch wischen (`pointerType:'pen'`, auch mit `buttons:32`), speichern → PATCH in `/tmp/kl-rad/demo-patch.log` ist ein `replace` des Bildes; Bildschirmfoto ansehen.

## Abschluss
README kurz ergänzen, Commit auf `radierer`. Dann **Bericht** mit `hc send <ABSENDER> "…"`. Bei Blockade sofort melden.
