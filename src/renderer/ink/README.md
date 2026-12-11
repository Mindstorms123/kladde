# Stift-Modul (`src/renderer/ink/`)

Reines ES-Modul-Paket für Freihand-Stifteingabe, InkML-Import und PNG-Gruppenexport im Electron-Renderer (ohne Bundler, CSP `script-src 'self'`).

## Dateien und Schnittstellen

### `ink-layer.js`
- `export class InkLayer`
  - `constructor(host, { scroller = host, onChange = () => {} } = {})`
    Legt ein Größen-Element (`>= 2000×3000` CSS-px, wächst beim Zeichnen nach unten/rechts mit) sowie zwei `<canvas>`-Ebenen (Hauptebene + inkrementelle Vorschau-Ebene) absolut in `host` an.
  - `setEnabled(on)` — bei `false` werden Pointer-Events durchgereicht (`pointer-events: none`), Striche bleiben sichtbar.
  - `setTool(tool)` / `getTool()` — `{ kind: 'pen' | 'highlighter' | 'eraser', color: '#rrggbb', width: number }`.
  - `setStrokes(strokes)` / `getStrokes()` — lädt bzw. kopiert alle Striche (inkl. `source` und unverändertem `groupId`).
  - `undo()`, `redo()`, `canUndo()`, `canRedo()` — Rückgängig/Wiederholen pro Strich bzw. pro Radier-Wischbewegung.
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

### Demo
- Starten mit `npx electron src/renderer/ink/demo-main.cjs` (lädt `demo.html` + `demo.js`).

## Bekannte Grenzen
- **Canvas-Kachelung:** Haupt- und Vorschau-Canvas decken den sichtbaren `scroller`-Bereich plus 384 CSS-px Puffer ab (Kantenlänge begrenzt auf `16384` Gerätepixel), statt ein einzelnes riesiges Canvas für sehr große Seiten anzulegen.
- **Radiergummi:** Löscht jeweils ganze berührte Striche (kein Teilstrich-Zerschneiden).
- **Cursor-Darstellung:** Verwendet SVG-Data-URLs in CSS `cursor`, setzt also `img-src data:` in der CSP voraus (Fallback ist `crosshair`).
- **InkML-Umfang:** Unterstützt die für Freihand/OneNote relevanten Elemente (`X`, `Y`, `F`, `T`, Standard-Längeneinheiten, `dev` mit `1/<einheit>`-Auflösung); fortgeschrittene InkML-Features wie `mapping`-Matrizen, `brushProperty` für variable Marker-Tip-Rotation oder `canvasTransform` werden ignoriert.
- **Touch-Eingabe:** Ein-Finger-Scrollen mit Trägheit; Zwei-Finger-Gesten (Pinch-Zoom) werden ignoriert. Bei aktivem oder in den letzten 600 ms gesehenem Stift werden Touch-Events zur Handballen-Unterdrückung verworfen.
