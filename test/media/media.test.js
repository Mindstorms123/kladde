import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMAGE_WIDTH,
  PDF_DPI,
  PDF_MAX_PAGES,
  PDF_WARN_PAGES,
  checkPdfPageCount,
  classifyFile,
  collectReferencedParts,
  extensionForMime,
  fitImageDimensions,
  hasTransparentPixels,
  initialDisplayDimensions,
  mimeFromFilename,
  pdfRenderScale,
  scaleDimensionsByCorner,
} from '../../src/renderer/media/logic.js';
import { diffContainer, newMediaBoxCommand } from '../../src/renderer/patch.js';

test('Dateityp-Erkennung und MIME-Zuordnung', () => {
  assert.equal(classifyFile('foto.jpg', ''), 'image');
  assert.equal(classifyFile('grafik.PNG', 'image/png'), 'image');
  assert.equal(classifyFile('skript.pdf', ''), 'pdf');
  assert.equal(classifyFile('blatt', 'application/pdf'), 'pdf');
  assert.equal(classifyFile('bericht.docx', ''), 'file');
  assert.equal(classifyFile('archiv.zip', 'application/octet-stream'), 'file');

  assert.equal(mimeFromFilename('a.docx', ''), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(mimeFromFilename('a.xlsx', 'application/octet-stream'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(mimeFromFilename('a.bin', ''), 'application/octet-stream');
  assert.equal(extensionForMime('image/jpeg'), 'jpg');
  assert.equal(extensionForMime('image/png; charset=utf-8'), 'png');
});

test('Bildgrößen auf max. 1200 px Breite begrenzen', () => {
  assert.deepEqual(fitImageDimensions(800, 600), { width: 800, height: 600, scaled: false });
  assert.deepEqual(fitImageDimensions(1200, 900), { width: 1200, height: 900, scaled: false });
  assert.deepEqual(fitImageDimensions(2400, 1800), { width: MAX_IMAGE_WIDTH, height: 900, scaled: true });
  assert.deepEqual(fitImageDimensions(3000, 1), { width: MAX_IMAGE_WIDTH, height: 1, scaled: true });
  assert.deepEqual(initialDisplayDimensions(1200, 800), { width: 600, height: 400 });
  assert.deepEqual(initialDisplayDimensions(320, 240), { width: 320, height: 240 });
});

test('Proportionales Skalieren über Eckgriffe', () => {
  assert.deepEqual(scaleDimensionsByCorner(400, 200, 100, 20, 'se'), { width: 500, height: 250 });
  assert.deepEqual(scaleDimensionsByCorner(400, 200, -100, -10, 'nw'), { width: 500, height: 250 });
  assert.deepEqual(scaleDimensionsByCorner(400, 200, -50, 0, 'sw'), { width: 450, height: 225 });
  assert.deepEqual(scaleDimensionsByCorner(400, 200, 50, -50, 'ne'), { width: 500, height: 250 });
  const tiny = scaleDimensionsByCorner(100, 100, -500, -500, 'se', 24);
  assert.equal(tiny.width >= 24 && tiny.height >= 24, true);
});

test('Transparenz-Erkennung auf RGBA-Pixeln', () => {
  const opaque = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
  assert.equal(hasTransparentPixels(opaque), false);
  const alpha = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]);
  assert.equal(hasTransparentPixels(alpha), true);
});

test('PDF-Auflösung (~150 dpi) und Seitenzahl-Begrenzung', () => {
  const sNormal = pdfRenderScale(500);
  assert.ok(Math.abs(sNormal - PDF_DPI / 72) < 1e-6);
  const sWide = pdfRenderScale(842); // A4 quer in pt → 842 * (150/72) > 1200
  assert.ok(Math.abs(842 * sWide - MAX_IMAGE_WIDTH) < 1e-6);

  assert.deepEqual(checkPdfPageCount(10), { numPages: 10, warn: false, exceedsMax: false, renderPages: 10 });
  assert.deepEqual(checkPdfPageCount(PDF_WARN_PAGES), { numPages: 30, warn: true, exceedsMax: false, renderPages: 30 });
  assert.deepEqual(checkPdfPageCount(80), { numPages: 80, warn: true, exceedsMax: true, renderPages: PDF_MAX_PAGES });
});

test('Medien-Befehle: Einfügen im Absatz, freies div, Skalieren, Löschen und Verschieben', () => {
  // 1. Im Textblock nach Absatz einfügen
  const origOutline = [{ id: 'p:{1}', html: '<p>Text</p>' }];
  const currOutline = [
    { id: 'p:{1}', html: '<p>Text</p>' },
    { id: null, html: '<img src="name:m1" width="400" height="300" alt="Bild">' },
  ];
  const insertCmds = diffContainer('div:{1}', origOutline, currOutline);
  assert.deepEqual(insertCmds, [{
    target: 'p:{1}',
    action: 'insert',
    position: 'after',
    content: '<img src="name:m1" width="400" height="300" alt="Bild">',
  }]);

  // 2. Freies Medien-div (Anhang + Bild)
  const boxCmd = newMediaBoxCommand({
    dataId: 'kl-mediabox-1',
    left: 100.4,
    top: 220.6,
    width: 600,
    html: '<object data-attachment="skript.pdf" data="name:p0" type="application/pdf"></object><img src="name:p1" width="600" height="800">',
  });
  assert.equal(boxCmd.target, 'body');
  assert.equal(boxCmd.action, 'append');
  assert.match(boxCmd.content, /position:absolute;left:100px;top:221px;width:600px/);
  assert.deepEqual([...collectReferencedParts([...insertCmds, boxCmd])].sort(), ['m1', 'p0', 'p1']);

  // 3. Skalieren eines vorhandenen Bilds im div → replace
  const origBox = [{ id: 'img:{2}', html: '<img src="https://graph/r/1/$value" width="400" height="300" alt="B">' }];
  const resized = [{ id: 'img:{2}', html: '<img src="https://graph/r/1/$value" width="500" height="375" alt="B">' }];
  assert.deepEqual(diffContainer('#kl-mediabox-1', origBox, resized), [{
    target: 'img:{2}',
    action: 'replace',
    content: '<img src="https://graph/r/1/$value" width="500" height="375" alt="B">',
  }]);

  // 4. Löschen (oder Alt-Stand beim Verschieben) → replace mit leerem Inhalt
  assert.deepEqual(diffContainer('#kl-mediabox-1', origBox, []), [{
    target: 'img:{2}',
    action: 'replace',
    content: '',
  }]);
});
