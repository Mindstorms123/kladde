# Auftrag: Stift-Modul (src/renderer/ink/)

Projekt: „Kladde“, ein Electron-Client für OneNote-Notizbücher (Microsoft Graph) unter Linux.
Ein anderer Agent baut parallel Hauptprozess, Anmeldung, Graph-Zugriff und Oberfläche.
**Du schreibst ausschließlich Dateien unter `src/renderer/ink/` und `test/ink/`.** Nichts anderes anfassen,
keine Abhängigkeiten in package.json eintragen, keine Commits, kein `git` außer `git status`/`git diff`.

## Laufzeitumgebung
- Renderer von Electron 45 (Chromium), geladen per `file://`, **ohne Bundler**: reine ES-Module (`.js`, `import … from './x.js'`).
- CSP: `script-src 'self'` – kein eval, keine Inline-Skripte, keine fremden Laufzeitbibliotheken.
  Glättung/variable Strichbreite selbst implementieren (z. B. Catmull-Rom/Quadratic-Bezier + Polygon-Umriss wie „perfect-freehand“, aber eigener Code).
- Zielgeräte: Lenovo Yoga 7 mit aktivem Stift (Fedora 44, GNOME, Wayland), aber auch Wacom-Tabletts und andere Distros.
  Chromium liefert `PointerEvent` mit `pointerType === 'pen'`, `pressure`, `tiltX/Y`; Radierer-Ende/Radiertaste als `buttons & 32` (bzw. `button === 5`).

## Öffentliche Schnittstelle (genau so exportieren)

### `src/renderer/ink/ink-layer.js`
```js
export class InkLayer {
  /**
   * host: das scrollende Seitenelement (position: relative). Die Ebene legt ein <canvas> absolut darüber,
   * das die volle Scrollgröße (host.scrollWidth/scrollHeight, mindestens 2000×3000 CSS-px, wächst beim Zeichnen nach unten/rechts mit) abdeckt.
   * scroller: das Element, das tatsächlich scrollt (für Touch-Scrollen), Standard = host.
   */
  constructor(host, { scroller = host, onChange = () => {} } = {})
  setEnabled(on)            // false: Canvas pointer-events:none, Text darunter bedienbar; Striche bleiben sichtbar
  setTool(tool)             // { kind: 'pen'|'highlighter'|'eraser', color: '#rrggbb', width: Zahl (CSS-px bei Druck 0.5) }
  getTool()
  setStrokes(strokes)       // vorhandene Striche anzeigen (aus InkML oder lokalem Speicher), ersetzt alles
  getStrokes()              // alle aktuell sichtbaren Striche (Kopie)
  undo(); redo(); canUndo(); canRedo()
  isDirty()                 // seit setStrokes/markSaved etwas geändert?
  markSaved()
  redraw()                  // nach Größen-/Zoomänderung
  destroy()
}
```
`onChange({ added: Stroke[], removed: Stroke[] })` nach jeder abgeschlossenen Aktion (Strich fertig, Radieren, Undo/Redo).

### Datentyp
```js
/** Stroke = {
 *   id: string,                // crypto.randomUUID()
 *   kind: 'pen'|'highlighter',
 *   color: '#rrggbb', width: number, opacity: number (pen 1, highlighter 0.35),
 *   points: Array<{ x: number, y: number, p: number /*0..1*/, t: number /*ms*/ }>,  // CSS-px relativ zur linken oberen Ecke von host-Inhalt (nicht Viewport!)
 *   source?: 'inkml'|'local',  // woher der Strich stammt
 *   groupId?: string           // gesetzt vom Aufrufer, nicht von dir verändern (nur mitkopieren)
 * } */
```

### `src/renderer/ink/render.js`
```js
export function strokeOutline(stroke)                 // Polygon-Punkte [[x,y],…] des Strichs (variable Breite nach Druck)
export function drawStrokes(ctx, strokes, { offsetX = 0, offsetY = 0, scale = 1 } = {})
export function strokesBounds(strokes, margin = 0)    // { left, top, width, height } in CSS-px, inkl. Strichbreite
export async function renderStrokesToPNG(strokes, bounds, scale = 2) // -> Blob (image/png, transparenter Hintergrund), OffscreenCanvas wenn vorhanden
export function clusterStrokes(strokes, margin = 24)  // -> Stroke[][]; Striche, deren (um margin erweiterte) Bounds sich überlappen, landen transitiv in einer Gruppe
export function hitTest(stroke, x, y, radius)          // true, wenn Punkt (x,y) den Strich im Radius berührt (Segmentabstand)
```

### `src/renderer/ink/inkml.js`
```js
export function parseInkML(xmlString)  // -> Stroke[] (source:'inkml'), Koordinaten in CSS-px (96 dpi)
```
- **Ohne DOMParser** (muss auch in Node für Tests laufen): kleinen eigenen Parser für die benötigten Elemente schreiben.
- Unterstützen: `inkml:definitions` mit `context`/`inkSource`/`traceFormat` (`channel name="X|Y|F" max="…" units="himetric|cm|mm|in|dev"`), `channelProperties` (resolution),
  `brush` mit `brushProperty` (`width`/`height` mit units, `color`, `transparency` 0–255, `tip`, `rasterOp`/„maskPen“ → highlighter),
  `traceGroup`/`trace` mit `contextRef`/`brushRef`, Namensräume mit und ohne `inkml:`-Präfix.
- Trace-Werte nach InkML-Spezifikation: Punkte durch Komma getrennt, Kanäle durch Leerzeichen; Präfixe `!` (explizit), `'` (erste Differenz), `"` (zweite Differenz); Werte können ohne Leerzeichen aneinanderstoßen (`'12-3` usw.). Bitte sauber nach W3C InkML 2011 §6 „trace“ umsetzen.
- Einheiten: himetric = 0,01 mm → px = v / 2540 * 96. cm → v/2.54*96, mm → v/25.4*96, in → v*96. Druck F auf 0..1 normieren (durch `max`, sonst 0.5).
- Strichbreite aus brush `width` (in px umrechnen), Farbe aus `color`.
- OneNote liefert die InkML z. B. so (Ausschnitt, Werte erfunden):
```xml
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
 <inkml:definitions>
  <inkml:context xml:id="ctxCoordinatesWithPressure">
   <inkml:inkSource xml:id="inkSrcCoordinatesWithPressure">
    <inkml:traceFormat>
     <inkml:channel name="X" type="integer" max="32767" units="himetric"/>
     <inkml:channel name="Y" type="integer" max="32767" units="himetric"/>
     <inkml:channel name="F" type="integer" max="32767" units="dev"/>
    </inkml:traceFormat>
    <inkml:channelProperties>
     <inkml:channelProperty channel="X" name="resolution" value="1" units="1/himetric"/>
     <inkml:channelProperty channel="Y" name="resolution" value="1" units="1/himetric"/>
     <inkml:channelProperty channel="F" name="resolution" value="1" units="1/dev"/>
    </inkml:channelProperties>
   </inkml:inkSource>
  </inkml:context>
  <inkml:brush xml:id="br0">
   <inkml:brushProperty name="width" value="0.05291" units="cm"/>
   <inkml:brushProperty name="height" value="0.05291" units="cm"/>
   <inkml:brushProperty name="color" value="#000000"/>
   <inkml:brushProperty name="transparency" value="0"/>
   <inkml:brushProperty name="tip" value="ellipse"/>
  </inkml:brush>
 </inkml:definitions>
 <inkml:traceGroup>
  <inkml:trace xml:id="st0" contextRef="#ctxCoordinatesWithPressure" brushRef="#br0">2540 2540 16000, '10 '5 '100, '3'2'0, 5000 5000 12000</inkml:trace>
 </inkml:traceGroup>
</inkml:ink>
```
  Sei robust: Unbekanntes ignorieren, kaputte Traces überspringen statt zu werfen.

## Verhalten der Zeichenebene
- **Nur Stift und Maus zeichnen.** Touch (`pointerType==='touch'`) zeichnet nie: Ein Finger scrollt den `scroller` manuell (Canvas hat `touch-action:none`, daher Scrollen selbst umsetzen, mit Schwung/Trägheit wäre schön, ist aber optional). Zwei Finger: ignorieren.
- **Handballen-Erkennung:** Solange ein Stift in der Nähe ist oder in den letzten 600 ms aktiv war (`pointerType==='pen'` inkl. Hover-`pointermove`), Touch komplett ignorieren (auch nicht scrollen).
- Sanfte Linien: `getCoalescedEvents()` auswerten; während des Zeichnens nur den aktuellen Strich inkrementell auf eine Vorschau-Ebene zeichnen (zweites Canvas), nach `pointerup` in die Hauptebene übernehmen. `setPointerCapture` nutzen.
- Variable Breite nach Druck (Maus: p = 0.5). Highlighter: konstante Breite, Deckkraft 0.35, gerade Enden, wird unter Stift-Strichen gezeichnet.
- **Radierer:** Werkzeug `eraser` **oder** Stift-Radierende/Radiertaste (`buttons & 32` bzw. `button===5`) → ganze Striche löschen, die berührt werden (hitTest mit Radius ~8 px). Radieren ist eine rückgängig machbare Aktion pro Wischbewegung.
- Undo/Redo-Stapel über Hinzufügen/Löschen.
- Hohe Auflösung: Canvas mit `devicePixelRatio` skalieren; bei sehr großen Seiten nicht über 16384 px Kantenlänge (dann Canvas nur den sichtbaren Bereich plus Puffer abdecken lassen und beim Scrollen neu zeichnen – oder von Anfang an so bauen).
- Cursor: Stift = kleiner Kreis in Strichfarbe, Radierer = Kreis-Umriss.
- Kein globaler Zustand, mehrere Instanzen möglich, `destroy()` entfernt alle Listener und Elemente.

## Testseite
`src/renderer/ink/demo.html` + `demo.js`: Vollbild-Seite mit etwas Blindtext darunter, Werkzeugleiste (Stift schwarz/blau/rot, Marker gelb, Radierer, Breite, Rückgängig/Wiederholen, „Text bearbeiten“-Schalter = setEnabled(false), „InkML laden“ mit eingebautem Beispiel, „Als PNG exportieren“ → zeigt Gruppen als Bilder an).
Starten mit `npx electron src/renderer/ink/demo-main.cjs` (kleines CommonJS-Hauptskript, das nur demo.html in einem BrowserWindow öffnet, `--ozone-platform-hint=auto`). In demo.html dieselbe CSP: `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'">`.

## Tests
`test/ink/*.test.js` mit `node:test` (ES-Module): parseInkML (absolute Werte, `'`- und `"`-Differenzen, aneinanderstoßende Werte, Einheitenumrechnung, Farbe/Breite, fehlender Druckkanal, kaputte Eingabe), clusterStrokes, strokesBounds, hitTest. `render.js` darf in Node importierbar sein (keine DOM-Zugriffe auf Modulebene). Ausführen: `node --test test/ink/`.

## Abschluss
- Alle Tests grün, Demo startet ohne Konsolenfehler (`npx electron … ` kurz starten, wenn möglich; Electron ist unter node_modules installiert).
- Kurze Datei `src/renderer/ink/README.md`: Schnittstelle, bekannte Grenzen.
- Dann **Bericht** mit `hc send <ABSENDER> "…"`: was fertig ist, Testergebnis, offene Punkte. Bei Blockade ebenfalls sofort melden.
