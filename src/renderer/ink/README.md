# Stift-Modul (`src/renderer/ink/`)

Reines ES-Modul-Paket für Freihand-Stifteingabe, InkML-Import und PNG-Gruppenexport im Electron-Renderer (ohne Bundler, CSP `script-src 'self'`).

## Dateien und Schnittstellen

### `ink-layer.js`
- `export class InkLayer`
  - `constructor(host, { scroller = host, onChange = () => {}, onSelectionChange = () => {}, recognizeShapes = false, snapEnabled = true } = {})`
    Legt ein Größen-Element (`>= 2000×3000` CSS-px, wächst beim Zeichnen nach unten/rechts mit) sowie zwei `<canvas>`-Ebenen (Hauptebene + inkrementelle Vorschau-Ebene) absolut in `host` an.
  - `setEnabled(on)` — bei `false` werden Pointer-Events durchgereicht (`pointer-events: none`) und eine aktive Auswahl aufgehoben; Striche bleiben sichtbar.
  - `setTool(tool)` / `getTool()` — `{ kind: 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'shape', shape?: string, color: '#rrggbb', width: number }`.
  - `setShapeRecognition(on)` / `getShapeRecognition()` — aktiviert bzw. deaktiviert automatische Freihand-Formerkennung beim Absetzen (zusätzlich gilt immer Halten-zum-Formen nach ~0,6 s Stillhalten).
  - `setSnapEnabled(on)` / `getSnapEnabled()` — aktiviert bzw. deaktiviert Hilfslinien und Einrasten („Smart Guides“) für Formwerkzeug, Auto-Form und Lasso-Verschieben/-Skalieren (`Alt` unterdrückt vorübergehend; Freihand-Striche rasten nie ein).
  - `setStrokes(strokes)` / `getStrokes()` — lädt bzw. kopiert alle Striche (inkl. `source`, optionalem `shape` und unverändertem `groupId`).
  - `hasSelection()`, `getSelection()`, `clearSelection()`, `deleteSelection()`, `recolorSelection(color)` — Auswahlverwaltung für das Lasso-Werkzeug (inkl. `onSelectionChange(ids)`-Callback).
  - `undo()`, `redo()`, `canUndo()`, `canRedo()` — Rückgängig/Wiederholen pro Strich, Radier-Wischbewegung bzw. Auswahlaktion (Verschieben, Skalieren, Löschen, Einfügen/Duplizieren, Umfärben).
  - `isDirty()`, `markSaved()` — Änderungsstatus seit `setStrokes`/`markSaved`.
  - `redraw()` — Aktualisiert Canvas-Geometrie (inkl. `devicePixelRatio`) und zeichnet sichtbare Striche neu.
  - `destroy()` — Entfernt Listener, `ResizeObserver`, Animations-Frames und erzeugte DOM-Elemente.

### `render.js` (ohne DOM-Zugriff auf Modulebene, direkt in Node importierbar)
- `strokeOutline(stroke)` — Polygon-Umriss `[[x, y], ...]` mit quadratischer Bézier-Glättung (Stift: druckabhängige Breite und runde Enden; Marker: konstante Breite und gerade Enden).
- `drawStrokes(ctx, strokes, { offsetX = 0, offsetY = 0, scale = 1 } = {})` — zeichnet Marker unter Stift-Strichen.
- `strokesBounds(strokes, margin = 0)` — `{ left, top, width, height }` in CSS-px inkl. Strichbreite.
- `renderStrokesToPNG(strokes, bounds, scale = 2)` — erzeugt transparentes PNG (`Blob`) über `OffscreenCanvas` (Fallback: `<canvas>`).
- `clusterStrokes(strokes, margin = 24)` — transitive Gruppierung überlappender, um `margin` erweiterter Bounds (`Stroke[][]`).
- `hitTest(stroke, x, y, radius)` — Segmentabstandsprüfung inkl. halber Strichbreite.

### `inkml.js` (ohne `DOMParser`, direkt in Node importierbar)
- `parseInkML(xmlString)` — liefert `Stroke[]` (`source: 'inkml'`) in CSS-px (96 dpi).
  Unterstützt `definitions` (`context`, `inkSource`, `traceFormat`, `channelProperties` mit `resolution`, `brush`/`brushProperty` inkl. `rasterOp="maskPen"` → `highlighter`), `traceGroup`/`trace` mit Vererbung von `contextRef`/`brushRef`, mit und ohne `inkml:`-Präfix, sowie W3C-InkML-2011-§6-Traces (`!`, `'`, `"` inkl. Sticky-Modus und aneinanderstoßenden Werten).

### `lasso.js` (ohne DOM-Zugriff auf Modulebene, direkt in Node importierbar)
- `pointInPolygon(x, y, polygon)` / `strokeInLasso(stroke, polygon)` / `selectStrokesInLasso(strokes, polygon)` — Ray-Casting-Auswahl (≥ 50 % der Punkte innerhalb).
- `translateStroke(stroke, dx, dy)` / `scaleStroke(stroke, anchorX, anchorY, scale)` / `computeProportionalScale(...)` / `hitTestSelectionBox(...)` — Verschieben, proportionales Skalieren (inkl. Strichbreite) und Griff-Treffertest.

### `groups.js` (ohne DOM-Zugriff auf Modulebene, direkt in Node importierbar)
- `planInkSave(localGroups, strokes, generateId)` — Entscheidungslogik zum Speichern von Gruppen (bei Herauswandern nach links/oben altes Bild löschen und neu gruppieren, sonst per `replace` aktualisieren).

### `shapes.js` (ohne DOM-Zugriff auf Modulebene, direkt in Node importierbar)
- `recognizeShape(rawPoints)` — erkennt aus Freihandpunkten Linie, Pfeil, Kreis/Ellipse, Dreieck, Rechteck/Quadrat (auch gedreht), Raute und konvexe Vielecke (5–8 Ecken) mit leichtem Einrasten; unterscheidet runde Striche über Ellipsen-vs.-Vieleck-Fit, Sehnen-Durchbiegung und Eckenkonzentration (kein ungewolltes 7-/8-Eck bei Kreisen), toleriert leichten Überstand/Lücke am Kreisende und schließt kurze Striche (< 24 px) sowie Handschrift/Ziffern konservativ aus.
- `recognizeTwoStrokeArrow(lineStroke, tipRawPoints)` / `recognizeThreeStrokeArrow(lineStroke, barb1RawPoints, barb2RawPoints)` — fasst eine vorhandene (auch ältere oder bereits erkannte) Linie bzw. einen Pfeil mit einer neuen V-Spitze oder zwei Einzelstrich-Haken (`\` und `/`) am Linienende zu einem Pfeil oder Doppelpfeil zusammen (ein Undo-Schritt stellt die vorherigen Striche wieder her).
- `buildShapeStrokes(shapeType, startPt, currPt, { color, width, shift })` / `SHAPE_DEFINITIONS` — erzeugt dicht abgetastete Normalstriche (konstanter Druck) für das Formen-Menü (`line`, `arrow`, `double-arrow`, `rectangle`, `ellipse`, `triangle`, `right-triangle`, `diamond`, `pentagon`, `hexagon`, `axes`, `grid`), inkl. 1:1-/15°-Umschalt-Einrasten.

### `snap.js` (ohne DOM-Zugriff auf Modulebene, direkt in Node importierbar)
- `collectSnapTargets(strokes, excludeIds, options)` — sammelt Kanten, Mitten, Ecken/Endpunkte/Kantenmittelpunkte und Objekt-Bounds anderer Formen und Strichgruppen (optional auf den sichtbaren Bereich gefiltert).
- `snapAngle(a, b, tolDeg)` — rastet Linien auf 0°/45°/90°-Vielfache ein und liefert eine gestrichelte Achsverlängerung.
- `snapPoint(p, targets, tolerance)` — rastet Endpunkte/Ecken an Ecken, Endpunkten und Kantenmittelpunkten anderer Formen ein (Kreisanzeige).
- `snapRect(rect, targets, tolerance, options)` / `snapScale(...)` / `equalSpacing(rect, targets, tolerance)` — Kanten-/Mittenausrichtung, gleiche Abstände (`↔`) und gleiche Breite/Höhe (Maßlinie) inkl. Hilfslinien-Deskriptoren.
- `snapRecognizedShape(match, targets, tolerance, angleTolDeg)` — richtet Auto-Form-Ergebnisse vor dem Übernehmen an Zielen aus.

### Demo
- Starten mit `npx electron src/renderer/ink/demo-main.cjs` (lädt `demo.html` + `demo.js`).

## Bekannte Grenzen
- **Canvas-Kachelung:** Haupt- und Vorschau-Canvas decken den sichtbaren `scroller`-Bereich plus 384 CSS-px Puffer ab (Kantenlänge begrenzt auf `16384` Gerätepixel), statt ein einzelnes riesiges Canvas für sehr große Seiten anzulegen.
- **Radiergummi:** Löscht jeweils ganze berührte Striche (kein Teilstrich-Zerschneiden); nur Stift-Radierende (`buttons 32` / `button 5`).
- **Lasso-Auswahl:** Über Werkzeug `lasso` oder temporär per Stift-Seitentaste B (`buttons 2`/`3`, `button 2`) bzw. mittlerer Taste (`buttons 4`, `button 1`). Verschieben im Rahmen (Stift/Maus/Finger), proportionales Skalieren an den Ecken, Tastatur (`Entf`/`Rücktaste`, `Strg+C`/`X`/`V`/`D`, `Esc`, Pfeiltasten ±1 px bzw. ±10 px mit `Umschalt`). Drehen ist nicht implementiert.
- **Cursor-Darstellung:** Verwendet SVG-Data-URLs in CSS `cursor`, setzt also `img-src data:` in der CSP voraus (Fallback ist `crosshair`).
- **InkML-Umfang:** Unterstützt die für Freihand/OneNote relevanten Elemente (`X`, `Y`, `F`, `T`, Standard-Längeneinheiten, `dev` mit `1/<einheit>`-Auflösung); fortgeschrittene InkML-Features wie `mapping`-Matrizen, `brushProperty` für variable Marker-Tip-Rotation oder `canvasTransform` werden ignoriert.
- **Touch-Eingabe:** Ein-Finger-Scrollen mit Trägheit; Zwei-Finger-Gesten (Pinch-Zoom) werden ignoriert. Bei aktivem oder in den letzten 600 ms gesehenem Stift werden Touch-Events zur Handballen-Unterdrückung verworfen.
