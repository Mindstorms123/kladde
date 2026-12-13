import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_DEFAULT,
  ZOOM_STEPS,
  clampZoom,
  formatZoomPercent,
  stepZoom,
  wheelZoomFactor,
  computeZoomAtPoint,
  screenPointToPage,
  screenDeltaToPage,
  effectivePageZoom,
  zoomStageLayout,
} from '../src/renderer/zoom-logic.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('clampZoom begrenzt auf 25 % – 400 % und fällt bei ungültigen Werten auf 1 zurück', () => {
  assert.equal(ZOOM_MIN, 0.25);
  assert.equal(ZOOM_MAX, 4);
  assert.equal(ZOOM_DEFAULT, 1);
  assert.equal(clampZoom(0.1), 0.25);
  assert.equal(clampZoom(10), 4);
  assert.equal(clampZoom(1.5), 1.5);
  assert.equal(clampZoom(0), 1);
  assert.equal(clampZoom(-2), 1);
  assert.equal(clampZoom(NaN), 1);
  assert.equal(clampZoom(Infinity), 1);
});

test('formatZoomPercent rundet sauber', () => {
  assert.equal(formatZoomPercent(1), '100 %');
  assert.equal(formatZoomPercent(1.246), '125 %');
  assert.equal(formatZoomPercent(0.1), '25 %');
  assert.equal(formatZoomPercent(5), '400 %');
});

test('stepZoom schaltet sinnvoll durch ZOOM_STEPS für Strg+Plus und Strg+Minus', () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(1.25, 1), 1.5);
  assert.equal(stepZoom(1.25, -1), 1.1);
  assert.equal(stepZoom(1.2, 1), 1.25);
  assert.equal(stepZoom(1.2, -1), 1.1);
  assert.equal(stepZoom(ZOOM_MAX, 1), ZOOM_MAX);
  assert.equal(stepZoom(ZOOM_MIN, -1), ZOOM_MIN);
  assert.equal(stepZoom(1, 0), 1);
  assert.ok(ZOOM_STEPS[0] === ZOOM_MIN && ZOOM_STEPS[ZOOM_STEPS.length - 1] === ZOOM_MAX);
});

test('wheelZoomFactor verarbeitet Mausrad und feine Touchpad-Pinch-Schritte symmetrisch', () => {
  assert.equal(wheelZoomFactor(0), 1);
  assert.equal(wheelZoomFactor(NaN), 1);

  const inMouse = wheelZoomFactor(-100, 0);
  const outMouse = wheelZoomFactor(100, 0);
  assert.ok(inMouse > 1.1 && inMouse < 1.35);
  near(inMouse * outMouse, 1, 1e-9);

  // Touchpad-Pinch liefert viele kleine deltaY-Werte (stufenlos & flüssig)
  const inPinch = wheelZoomFactor(-4, 0);
  const outPinch = wheelZoomFactor(4, 0);
  assert.ok(inPinch > 1 && inPinch < 1.05);
  near(inPinch * outPinch, 1, 1e-9);

  // Zeilen-Modus (deltaMode === 1) skaliert sinnvoll
  const lineZoom = wheelZoomFactor(-3, 1);
  assert.ok(lineZoom > 1.05 && lineZoom < 1.3);
});

test('computeZoomAtPoint hält den Punkt unter dem Cursor fixiert', () => {
  // Ausgangslage: 100 %, Scroll (200, 100), Cursor bei (300, 150) → Seitenpunkt (500, 250)
  const res = computeZoomAtPoint({
    currentZoom: 1,
    targetZoom: 2,
    anchorX: 300,
    anchorY: 150,
    scrollLeft: 200,
    scrollTop: 100,
  });
  assert.equal(res.changed, true);
  assert.equal(res.zoom, 2);
  // Seitenpunkt (500, 250) bei 200 % liegt bei (1000, 500) minus Cursor (300, 150) → Scroll (700, 350)
  assert.equal(res.scrollLeft, 700);
  assert.equal(res.scrollTop, 350);
  // Prüfe Invarianz: (anchor + scroll) / zoom == const
  near((300 + res.scrollLeft) / res.zoom, 500);
  near((150 + res.scrollTop) / res.zoom, 250);

  // Rauszoomen begrenzt Scroll auf >= 0
  const out = computeZoomAtPoint({
    currentZoom: 1,
    targetZoom: 0.25,
    anchorX: 400,
    anchorY: 200,
    scrollLeft: 50,
    scrollTop: 50,
  });
  assert.equal(out.changed, true);
  assert.equal(out.zoom, 0.25);
  assert.equal(out.scrollLeft, 0);
  assert.equal(out.scrollTop, 0);

  // An der Grenze keine Änderung melden
  const clamped = computeZoomAtPoint({
    currentZoom: ZOOM_MAX,
    targetZoom: 5,
    anchorX: 100,
    anchorY: 100,
    scrollLeft: 40,
    scrollTop: 40,
  });
  assert.equal(clamped.changed, false);
  assert.equal(clamped.zoom, ZOOM_MAX);
});

test('screenPointToPage und screenDeltaToPage rechnen Koordinaten zoomunabhängig um', () => {
  const pt = screenPointToPage(350, 220, { left: 100, top: 20 }, 2.5);
  near(pt.x, 100);
  near(pt.y, 80);

  const delta = screenDeltaToPage(50, -25, 0.5);
  near(delta.x, 100);
  near(delta.y, -50);
});

test('zoomStageLayout berechnet Bühne und Seite im endlosen und im Seitenmodus korrekt', () => {
  // Endloser Modus bei 50 % Zoom auf großem Bildschirm: Seite füllt Viewport aus, Bühne bleibt inhaltsgroß
  const endlessOut = zoomStageLayout({
    contentWidth: 2000,
    contentHeight: 3000,
    viewportWidth: 1400,
    viewportHeight: 900,
    zoom: 0.5,
    endless: true,
  });
  assert.equal(endlessOut.stageMinWidth, 1000);
  assert.equal(endlessOut.stageMinHeight, 1500);
  assert.equal(endlessOut.pageWidth, 2800);
  assert.equal(endlessOut.pageHeight, 3000);

  // Seitenmodus bei 200 % Zoom mit Einrückung (32, 108)
  const sheetIn = zoomStageLayout({
    contentWidth: 944,
    contentHeight: 1233,
    viewportWidth: 1000,
    viewportHeight: 800,
    offsetLeft: 32,
    offsetTop: 108,
    zoom: 2,
    endless: false,
  });
  assert.equal(sheetIn.pageLeft, 64);
  assert.equal(sheetIn.pageTop, 216);
  assert.equal(sheetIn.pageWidth, 944);
  assert.equal(sheetIn.pageHeight, 1233);
  assert.equal(sheetIn.stageMinWidth, (32 + 944) * 2);
  assert.equal(sheetIn.stageMinHeight, (108 + 1233) * 2);
});

test('effectivePageZoom liest echten CSS-Skalierungsfaktor mit sauberem Fallback', () => {
  assert.equal(effectivePageZoom({ offsetWidth: 800, getBoundingClientRect: () => ({ width: 2000 }) }, 1), 2.5);
  assert.equal(effectivePageZoom({ offsetWidth: 0, getBoundingClientRect: () => ({ width: 0 }) }, 1.5), 1.5);
  assert.equal(effectivePageZoom(null, 2), 2);
});
