import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIN_A, FORMATS, PX_PER_MM, sheetSizeMm, sheetSizePx, normalizeLayout, sameLayout, layoutLabel, sheetRects, sheetIndexAt,
  sheetsForContent, contentIssues, sheetIsEmpty, contentExtent, planOutput, intersects, MAX_SHEETS,
} from '../../src/renderer/seiten/formats.js';
import {
  needsAttachmentUpdate, attachmentHasAnyContent, resolveLayout, loadDefaultLayout, saveDefaultLayout,
} from '../../src/renderer/seiten/model.js';
import { encodeInkPayload, decodeInkPayload } from '../../src/renderer/ink-sync/codec.js';
import { mergeInkSources } from '../../src/renderer/ink-sync/commands.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('DIN A0–A6 in mm (hoch und quer), A-Reihe halbiert sich', () => {
  assert.deepEqual(FORMATS, ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
  assert.deepEqual(sheetSizeMm('A4'), { width: 210, height: 297 });
  assert.deepEqual(sheetSizeMm('A4', 'landscape'), { width: 297, height: 210 });
  assert.deepEqual(sheetSizeMm('A0'), { width: 841, height: 1189 });
  assert.deepEqual(sheetSizeMm('A6', 'landscape'), { width: 148, height: 105 });
  for (let i = 0; i < FORMATS.length - 1; i++) {
    const [w, h] = DIN_A[FORMATS[i]];
    const [w2, h2] = DIN_A[FORMATS[i + 1]];
    assert.equal(h2, w, `${FORMATS[i + 1]}: lange Seite = kurze Seite von ${FORMATS[i]}`);
    assert.ok(Math.abs(w2 - Math.floor(h / 2)) <= 1);
  }
  assert.deepEqual(sheetSizeMm('B5'), { width: 210, height: 297 }, 'unbekannt → A4');
});

test('Blattgröße in CSS-px bei 96 dpi: A4 = 794 × 1123', () => {
  assert.deepEqual(sheetSizePx('A4'), { width: 794, height: 1123 });
  assert.deepEqual(sheetSizePx('A4', 'landscape'), { width: 1123, height: 794 });
  assert.deepEqual(sheetSizePx('A3', 'landscape'), { width: 1587, height: 1123 });
  assert.deepEqual(sheetSizePx('A5'), { width: 559, height: 794 });
  assert.deepEqual(sheetSizePx('A0'), { width: 3179, height: 4494 });
  near(PX_PER_MM, 3.7795, 0.0001);
});

test('normalizeLayout / sameLayout / layoutLabel', () => {
  assert.equal(normalizeLayout(null), null);
  assert.equal(normalizeLayout({}), null);
  assert.equal(normalizeLayout({ format: 'B4' }), null);
  assert.deepEqual(normalizeLayout({ format: 'a3' }), { format: 'A3', orientation: 'portrait', sheets: 1 });
  assert.deepEqual(normalizeLayout({ format: 'A4', orientation: 'landscape', sheets: '3' }), { format: 'A4', orientation: 'landscape', sheets: 3 });
  assert.equal(normalizeLayout({ format: 'A4', sheets: 0 }).sheets, 1);
  assert.equal(normalizeLayout({ format: 'A4', sheets: 1e9 }).sheets, MAX_SHEETS);
  assert.equal(normalizeLayout({ format: 'A4', orientation: 'schief' }).orientation, 'portrait');
  assert.ok(sameLayout(null, undefined));
  assert.ok(sameLayout({ format: 'A4' }, { format: 'A4', orientation: 'portrait', sheets: 1 }));
  assert.ok(!sameLayout({ format: 'A4' }, { format: 'A4', sheets: 2 }));
  assert.ok(!sameLayout({ format: 'A4' }, null));
  assert.equal(layoutLabel({ format: 'A4', sheets: 3 }), 'A4 hoch · 3 Blätter');
  assert.equal(layoutLabel({ format: 'A3', orientation: 'landscape' }), 'A3 quer · 1 Blatt');
  assert.equal(layoutLabel(null), 'Endlose Seite');
});

test('Blätter liegen lückenlos in Seitenkoordinaten (keine versteckte Verschiebung)', () => {
  const l = { format: 'A4', sheets: 3 };
  const r = sheetRects(l);
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], { index: 0, x: 0, y: 0, width: 794, height: 1123 });
  assert.equal(r[1].y, 1123);
  assert.equal(r[2].y, 2246);
  for (let i = 1; i < r.length; i++) assert.equal(r[i].y, r[i - 1].y + r[i - 1].height);
  assert.equal(sheetIndexAt(l, 0), 0);
  assert.equal(sheetIndexAt(l, 1122.9), 0);
  assert.equal(sheetIndexAt(l, 1123), 1);
  assert.equal(sheetIndexAt(l, 5000), 4);
  assert.equal(sheetIndexAt(null, 10), -1);
  assert.equal(sheetRects({ format: 'A4', sheets: 2 }, 5).length, 5);
});

test('sheetsForContent: Inhalt unter dem letzten Blatt vergrößert die Anzeige', () => {
  const l = { format: 'A4', sheets: 2 };
  assert.equal(sheetsForContent(l, 100), 2);
  assert.equal(sheetsForContent(l, 2246), 2);
  assert.equal(sheetsForContent(l, 2247), 3);
  assert.equal(sheetsForContent(l, 0), 2);
  assert.equal(sheetsForContent(null, 5000), 0);
});

test('contentIssues: über Blattgrenze und rechts außerhalb', () => {
  const l = { format: 'A4', sheets: 3 };
  const boxes = [
    { left: 48, top: 120, width: 600, height: 200 }, // ok
    { left: 48, top: 1100, width: 300, height: 60 }, // kreuzt 1123
    { left: 720, top: 140, width: 260, height: 40 }, // rechts außerhalb
    { left: 48, top: 1123, width: 100, height: 1123 }, // genau Blatt 2 → ok
  ];
  const is = contentIssues(l, boxes);
  assert.deepEqual(is.map((x) => [boxes.indexOf(x.box), x.kind]), [[1, 'cross'], [2, 'outside']]);
  assert.equal(is[0].y, 1123);
  assert.deepEqual(contentIssues(null, boxes), []);
  assert.ok(sheetIsEmpty(l, 2, boxes));
  assert.ok(!sheetIsEmpty(l, 1, boxes));
});

test('contentExtent beginnt immer bei 0/0', () => {
  assert.deepEqual(contentExtent([{ left: 100, top: 200, width: 50, height: 50 }], { margin: 10 }), { width: 160, height: 260 });
  assert.deepEqual(contentExtent([], { minWidth: 5, minHeight: 7 }), { width: 5, height: 7 });
});

test('planOutput sheets: eine Seite je Blatt in exakter DIN-Größe', () => {
  const p = planOutput('sheets', { layout: { format: 'A4', sheets: 3 } });
  assert.equal(p.mode, 'sheets');
  assert.equal(p.pages.length, 3);
  assert.equal(p.pages[1].y, 1123);
  assert.equal(p.pages[0].pageWidthMm, 210);
  assert.equal(p.pages[0].pageHeightMm, 297);
  near(p.pages[0].scale, 0.9996, 0.001);
  const q = planOutput('sheets', { layout: { format: 'A3', orientation: 'landscape', sheets: 1 }, sheetCount: 2 });
  assert.equal(q.pages.length, 2);
  assert.equal(q.pages[0].pageWidthMm, 420);
  assert.equal(q.pages[0].orientation, 'landscape');
  // ohne Seitenmodus → DIN-Aufteilung
  assert.equal(planOutput('sheets', { layout: null, extent: { width: 700, height: 3000 } }).mode, 'tiles');
});

test('planOutput tiles: auf Breite verkleinern oder in Originalgröße nebeneinander', () => {
  const fit = planOutput('tiles', { extent: { width: 1588, height: 4000 }, format: 'A4', fitWidth: true });
  near(fit.pages[0].scale, 0.5, 0.001);
  assert.equal(fit.cols, 1);
  near(fit.pages[0].height, 2245.89, 0.1);
  assert.equal(fit.pages.length, 2);
  // schmaler Inhalt wird nicht vergrößert
  const small = planOutput('tiles', { extent: { width: 400, height: 1000 }, format: 'A4', fitWidth: true });
  assert.equal(small.pages[0].scale, 1);
  assert.equal(small.pages.length, 1);
  const orig = planOutput('tiles', { extent: { width: 1588, height: 2000 }, format: 'A4', fitWidth: false });
  assert.equal(orig.cols, 3);
  assert.equal(orig.rows, 2);
  assert.equal(orig.pages.length, 6);
  assert.equal(orig.pages[1].col, 1);
  near(orig.pages[1].x, 793.7, 0.1);
  const land = planOutput('tiles', { extent: { width: 700, height: 2000 }, format: 'A4', orientation: 'landscape', fitWidth: true });
  assert.equal(land.pages[0].pageWidthMm, 297);
  assert.equal(land.pages.length, 3);
  // Kacheln decken den Inhalt lückenlos ab
  const last = orig.pages[orig.pages.length - 1];
  assert.ok(last.x + last.width >= 1588 && last.y + last.height >= 2000);
});

test('planOutput single: eine riesige Seite, über der Grenze Rückfall auf A4-Teilung', () => {
  const s = planOutput('single', { extent: { width: 900, height: 20000 }, maxPx: 75000 });
  assert.equal(s.mode, 'single');
  assert.equal(s.pages.length, 1);
  assert.equal(s.pages[0].pageHeightPx, 20000);
  near(s.pages[0].pageHeightMm, 20000 / PX_PER_MM);
  const big = planOutput('single', { extent: { width: 900, height: 100000 }, maxPx: 75000 });
  assert.equal(big.fallback, 'too-large');
  assert.equal(big.mode, 'tiles');
  assert.ok(big.pages.length > 50);
});

test('intersects ist halboffen', () => {
  assert.ok(intersects({ left: 0, top: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }));
  assert.ok(!intersects({ left: 0, top: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }));
});

test('Codec: Feld layout ist optional und abwärtskompatibel', () => {
  const groups = {};
  const withLayout = decodeInkPayload(encodeInkPayload({ groups, layout: { format: 'a3', orientation: 'landscape', sheets: 2 } }).json);
  assert.deepEqual(withLayout.layout, { format: 'A3', orientation: 'landscape', sheets: 2 });
  const off = decodeInkPayload(encodeInkPayload({ groups, layout: null }).json);
  assert.ok(Object.prototype.hasOwnProperty.call(off, 'layout'));
  assert.equal(off.layout, null);
  // älterer Schreiber ohne Feld → Feld fehlt auch im Ergebnis
  const old = decodeInkPayload(JSON.stringify({ format: 'kladde-ink', v: 1, groups: {} }));
  assert.ok(!Object.prototype.hasOwnProperty.call(old, 'layout'));
  // neuer Schreiber, alter Leser: unbekannte Felder stören nicht (gleiche Version)
  const json = JSON.parse(encodeInkPayload({ groups, paper: { pattern: 'grid-5' }, layout: { format: 'A4' } }).json);
  assert.equal(json.v, 1);
  assert.deepEqual(json.layout, { format: 'A4', orientation: 'portrait', sheets: 1 });
  assert.deepEqual(json.paper, { pattern: 'grid-5', color: 'blue', margin: false });
  // ungültig → aus
  assert.equal(decodeInkPayload(JSON.stringify({ format: 'kladde-ink', v: 1, groups: {}, layout: { format: 'Z9' } })).layout, null);
});

test('mergeInkSources trägt layout wie paper weiter', () => {
  const html = '<img data-id="kl-ink-g1">';
  const g = { g1: { left: 0, top: 0, width: 1, height: 1, strokes: [{ id: 's', points: [{ x: 0, y: 0 }] }] } };
  assert.deepEqual(mergeInkSources({ remoteInk: { groups: g, layout: { format: 'A4' } }, localInk: { groups: {}, layout: null }, pageHtml: html }).layout, { format: 'A4' });
  assert.equal(mergeInkSources({ remoteInk: { groups: g, layout: null }, localInk: { groups: {}, layout: { format: 'A4' } }, pageHtml: html }).layout, null);
  assert.deepEqual(mergeInkSources({ remoteInk: { groups: g }, localInk: { groups: {}, layout: { format: 'A5' } }, pageHtml: html }).layout, { format: 'A5' });
  assert.ok(!('layout' in mergeInkSources({ remoteInk: { groups: g }, localInk: { groups: {} }, pageHtml: html })));
});

test('Anhang wird auch bei reiner Seitenmodus-Änderung geschrieben', () => {
  assert.ok(!needsAttachmentUpdate({}));
  assert.ok(needsAttachmentUpdate({ layout: { format: 'A4' }, layoutBase: null }));
  assert.ok(needsAttachmentUpdate({ layout: null, layoutBase: { format: 'A4' } }));
  assert.ok(needsAttachmentUpdate({ layout: { format: 'A4', sheets: 2 }, layoutBase: { format: 'A4' } }));
  assert.ok(!needsAttachmentUpdate({ layout: { format: 'A4' }, layoutBase: { format: 'A4', sheets: 1 } }));
  assert.ok(needsAttachmentUpdate({ strokeCommandCount: 1 }));
  assert.ok(needsAttachmentUpdate({ paper: { pattern: 'grid-5' } }));
  assert.ok(attachmentHasAnyContent({}, null, { format: 'A4' }));
  assert.ok(!attachmentHasAnyContent({}, null, null));
  assert.ok(attachmentHasAnyContent({}, { pattern: 'dots' }, null));
});

test('resolveLayout: Anhang maßgeblich, sonst lokal bzw. aus', () => {
  const local = { layout: { format: 'A5' } };
  assert.deepEqual(resolveLayout({ remoteInk: { layout: { format: 'A3' } }, attachmentFound: true, localInk: local }), { format: 'A3', orientation: 'portrait', sheets: 1 });
  assert.equal(resolveLayout({ remoteInk: { layout: null }, attachmentFound: true, localInk: local }), null);
  assert.deepEqual(resolveLayout({ remoteInk: { groups: {} }, attachmentFound: true, localInk: local }).format, 'A5');
  assert.equal(resolveLayout({ remoteInk: null, attachmentFound: false, localInk: local }), null);
  assert.equal(resolveLayout({ remoteInk: null, attachmentFound: true, localInk: local }).format, 'A5');
  assert.equal(resolveLayout({ remoteInk: { layout: null }, queued: true, localInk: local }).format, 'A5');
});

test('Standard-Seitenmodus für neue Seiten (immer 1 Blatt)', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  assert.equal(loadDefaultLayout(storage), null);
  saveDefaultLayout(storage, { format: 'A5', orientation: 'landscape', sheets: 4 });
  assert.deepEqual(loadDefaultLayout(storage), { format: 'A5', orientation: 'landscape', sheets: 1 });
  saveDefaultLayout(storage, null);
  assert.equal(loadDefaultLayout(storage), null);
  storage.setItem('seitenmodusStandard', '{kaputt');
  assert.equal(loadDefaultLayout(storage), null);
});
