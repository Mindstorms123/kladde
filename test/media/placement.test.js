import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKGROUND_PREFIX,
  MEDIABOX_PREFIX,
  PLACE_GAP,
  backgroundTogglePlan,
  findFreeSpot,
  isBackgroundDataId,
  isMediaBoxDataId,
  mediaBoxDataId,
  normalizeRotation,
  rectsOverlap,
  rotatePoint,
  rotatedDimensions,
  rotationTransform,
  stackBlocks,
  strokeRects,
} from '../../src/renderer/media/logic.js';
import { diffContainer, newMediaBoxCommand } from '../../src/renderer/patch.js';

const overlapsAny = (r, rects) => rects.some((o) => rectsOverlap(r, o));

test('Freie Platzierung: freie Wunschposition bleibt', () => {
  const occ = [{ left: 48, top: 120, width: 600, height: 200 }];
  assert.deepEqual(findFreeSpot({ left: 700, top: 150, width: 200, height: 100 }, occ), { left: 700, top: 150 });
});

test('Freie Platzierung: Überlappung → unter das unterste überlappende Objekt mit Abstand', () => {
  const text = { left: 48, top: 120, width: 600, height: 200 };
  const bild = { left: 300, top: 300, width: 300, height: 150 }; // ragt unter den Text
  const pos = findFreeSpot({ left: 100, top: 200, width: 400, height: 300 }, [text, bild]);
  assert.equal(pos.left, 100);
  assert.equal(pos.top, 450 + PLACE_GAP);
  assert.ok(!overlapsAny({ ...pos, width: 400, height: 300 }, [text, bild]));
});

test('Freie Platzierung: Kette von Hindernissen (Code, Tinte) wird durchlaufen', () => {
  const occ = [
    { left: 48, top: 120, width: 600, height: 100 }, // Text
    { left: 48, top: 240, width: 500, height: 80 }, // Codeblock (Abstand 20 < Blockhöhe)
    { left: 200, top: 350, width: 50, height: 40 }, // Stiftgruppe
  ];
  const pos = findFreeSpot({ left: 48, top: 130, width: 600, height: 200 }, occ);
  assert.ok(!overlapsAny({ ...pos, width: 600, height: 200 }, occ));
  assert.equal(pos.top, 390 + PLACE_GAP);
});

test('Freie Platzierung: Mindestabstand oben und ungültige Rechtecke', () => {
  const pos = findFreeSpot({ left: 10, top: 5, width: 50, height: 50 }, [null, { left: 0, top: 0, width: 0, height: 0 }]);
  assert.deepEqual(pos, { left: 10, top: 80 });
});

test('Mehrere PDF-Seiten: Reihenfolge bleibt, untereinander mit Abstand, keine Überlappung', () => {
  const occ = [{ left: 48, top: 120, width: 600, height: 300 }];
  const blocks = [{ width: 320, height: 30 }, { width: 600, height: 848 }, { width: 600, height: 848 }, { width: 848, height: 600 }];
  const pos = stackBlocks(blocks, { left: 48, top: 200 }, occ);
  assert.equal(pos.length, 4);
  for (let i = 0; i < pos.length; i++) {
    const r = { ...pos[i], width: blocks[i].width, height: blocks[i].height };
    assert.equal(pos[i].left, 48);
    assert.ok(!overlapsAny(r, occ), `Block ${i} überlappt Bestand`);
    if (i > 0) {
      assert.ok(pos[i].top >= pos[i - 1].top + blocks[i - 1].height + PLACE_GAP, `Block ${i} hat zu wenig Abstand`);
    }
  }
  assert.equal(pos[0].top, 420 + PLACE_GAP);
});

test('Mehrere PDF-Seiten: Hindernis zwischen den Seiten wird übersprungen', () => {
  const occ = [{ left: 0, top: 700, width: 900, height: 100 }]; // z. B. Stiftgruppe weiter unten
  const blocks = [{ width: 600, height: 400 }, { width: 600, height: 400 }];
  const pos = stackBlocks(blocks, { left: 48, top: 120 }, occ);
  assert.equal(pos[0].top, 120);
  assert.equal(pos[1].top, 800 + PLACE_GAP);
});

test('Stiftstriche ergeben belegte Rechtecke', () => {
  const rects = strokeRects([
    { width: 2, points: [{ x: 10, y: 20 }, { x: 30, y: 60 }] },
    { points: [] },
    { width: 4, points: [{ x: 100, y: 100 }] },
  ], 0);
  assert.equal(rects.length, 2);
  assert.deepEqual(rects[0], { left: 8, top: 18, width: 24, height: 44 });
  assert.deepEqual(rects[1], { left: 96, top: 96, width: 8, height: 8 });
});

test('Drehen: Winkel normalisieren und Maße vertauschen', () => {
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(normalizeRotation(180), 180);
  assert.deepEqual(rotatedDimensions(600, 848, 90), { width: 848, height: 600 });
  assert.deepEqual(rotatedDimensions(600, 848, -90), { width: 848, height: 600 });
  assert.deepEqual(rotatedDimensions(600, 848, 180), { width: 600, height: 848 });
  assert.deepEqual(rotatedDimensions(600, 848, 360), { width: 600, height: 848 });
});

test('Drehen: Canvas-Transformation bildet Ecken korrekt ab', () => {
  const w = 300, h = 200;
  // 90° rechts: oben links → oben rechts, unten links → oben links
  assert.deepEqual(rotatePoint(0, 0, w, h, 90), { x: 200, y: 0 });
  assert.deepEqual(rotatePoint(0, h, w, h, 90), { x: 0, y: 0 });
  assert.deepEqual(rotatePoint(w, h, w, h, 90), { x: 0, y: 300 });
  // 90° links
  assert.deepEqual(rotatePoint(0, 0, w, h, -90), { x: 0, y: 300 });
  assert.deepEqual(rotatePoint(w, 0, w, h, -90), { x: 0, y: 0 });
  // 180°
  assert.deepEqual(rotatePoint(0, 0, w, h, 180), { x: 300, y: 200 });
  const t = rotationTransform(w, h, 270);
  assert.equal(t.width, 200);
  assert.equal(t.height, 300);
  // Alle Ecken landen innerhalb der neuen Fläche
  for (const deg of [90, 180, 270]) {
    const d = rotatedDimensions(w, h, deg);
    for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]]) {
      const p = rotatePoint(x, y, w, h, deg);
      assert.ok(p.x >= 0 && p.x <= d.width && p.y >= 0 && p.y <= d.height, `${deg}° (${x},${y})`);
    }
  }
});

test('Hintergrund-Kennzeichnung über die data-id', () => {
  assert.equal(mediaBoxDataId('abc', true), `${BACKGROUND_PREFIX}abc`);
  assert.equal(mediaBoxDataId('abc'), `${MEDIABOX_PREFIX}abc`);
  assert.equal(mediaBoxDataId('kl-mediabox-abc', true), 'kl-bg-abc');
  assert.equal(mediaBoxDataId('kl-bg-abc', false), 'kl-mediabox-abc');
  assert.ok(isBackgroundDataId('kl-bg-abc'));
  assert.ok(!isBackgroundDataId('kl-mediabox-abc'));
  assert.ok(isMediaBoxDataId('kl-bg-abc') && isMediaBoxDataId('kl-mediabox-x'));
  assert.ok(!isMediaBoxDataId('kl-inkbox-x') && !isMediaBoxDataId('kl-text-x') && !isMediaBoxDataId('_default'));
});

test('Hintergrund festlegen/lösen: Plan je nach Box', () => {
  const plan = backgroundTogglePlan;
  assert.equal(plan({ dataId: 'kl-mediabox-a', isNewBox: true, onlyChild: true }, true), 'retag');
  assert.equal(plan({ dataId: 'kl-bg-a', isNewBox: true, onlyChild: true }, false), 'retag');
  assert.equal(plan({ dataId: 'kl-bg-a', isNewBox: true, onlyChild: true }, true), 'none');
  // gespeichert: data-id und Position per Graph nicht änderbar → neu anlegen
  assert.equal(plan({ dataId: 'kl-mediabox-a', isNewBox: false, onlyChild: true }, true), 'recreate');
  assert.equal(plan({ dataId: 'kl-bg-a', isNewBox: false, onlyChild: true }, false), 'recreate');
  // Bild in einem Textblock
  assert.equal(plan({ dataId: '', isNewBox: false, onlyChild: false }, true), 'recreate');
  // Bild direkt im body: nicht entfernbar
  assert.equal(plan({ inBody: true }, true), 'blocked');
});

test('Hintergrund ↔ PATCH-Befehle: neue Box anlegen, alte per replace leeren', () => {
  const imgHtml = '<img alt="blatt.pdf – Seite 1" height="848" src="name:m1" width="600">';
  const create = newMediaBoxCommand({ dataId: mediaBoxDataId('x1', true), left: 48, top: 450, width: 600, html: imgHtml });
  assert.equal(create.target, 'body');
  assert.equal(create.action, 'append');
  assert.match(create.content, /^<div data-id="kl-bg-x1" style="position:absolute;left:48px;top:450px;width:600px">/);
  assert.ok(create.content.includes(imgHtml));

  // Gespeicherte Box wird geleert: replace '' auf das Bild (Graph kennt kein delete)
  const del = diffContainer('#kl-mediabox-x0', [{ id: 'img:{a}{1}', html: '<img src="x">' }], []);
  assert.deepEqual(del, [{ target: 'img:{a}{1}', action: 'replace', content: '' }]);
});

test('Drehen gespeicherter Bilder: replace des img mit neuem Teil und vertauschten Maßen', () => {
  const orig = [{ id: 'img:{a}{1}', html: '<img height="848" src="https://graph/x" width="600">' }];
  const curr = [{ id: 'img:{a}{1}', html: '<img height="600" src="name:m2" width="848">' }];
  const cmds = diffContainer('#kl-bg-x', orig, curr);
  assert.deepEqual(cmds, [{ target: 'img:{a}{1}', action: 'replace', content: curr[0].html }]);
});

test('Selbstschließende <object … /> von Graph werden vor dem Parsen geschlossen', async () => {
  const { closeSelfClosingObjects } = await import('../../src/renderer/patch.js');
  const html = '<div data-id="kl-inkdata-box"><object data-id="kl-ink-data" data="https://x/$value" type="application/json" /></div><div data-id="kl-bg-1"><img src="a"></div>';
  assert.equal(closeSelfClosingObjects(html),
    '<div data-id="kl-inkdata-box"><object data-id="kl-ink-data" data="https://x/$value" type="application/json"></object></div><div data-id="kl-bg-1"><img src="a"></div>');
  // bereits geschlossene Objekte und Attribute mit "/>" im Wert bleiben unverändert
  assert.equal(closeSelfClosingObjects('<object data="a"></object>'), '<object data="a"></object>');
  assert.equal(closeSelfClosingObjects('<object data-attachment="a/>b.pdf" />'), '<object data-attachment="a/>b.pdf"></object>');
  assert.equal(closeSelfClosingObjects(null), '');
});
