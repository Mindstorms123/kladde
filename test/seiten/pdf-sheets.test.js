import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectPdfPrintouts,
  rawStrokeBounds,
  overlapWithPdf,
  groupOverflowItems,
  planPdfSheets,
  pagePointToView,
  viewPointToPage,
  strokeToView,
  strokeToPage,
} from '../../src/renderer/seiten/pdf-sheets.js';
import { needsAttachmentUpdate } from '../../src/renderer/seiten/model.js';
import { buildInkAttachmentCommands, INK_DATA_ID } from '../../src/renderer/ink-sync/commands.js';
import { serializeBlock } from '../../src/renderer/patch.js';
import { SeitenController } from '../../src/renderer/seiten/controller.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

const mkStroke = (id, pts, width = 2.2) => ({
  id,
  kind: 'pen',
  color: '#1d2a44',
  width,
  opacity: 1,
  points: pts.map(([x, y]) => ({ x, y, p: 0.5, t: 0 })),
});

test('detectPdfPrintouts erkennt Kladde-Ausdrucke, OneNote-Ausdrucke und ignoriert normale Bilder', () => {
  // 1. Kladde-PDF-Ausdruck + kleines normales Bild + Tinte
  const kladde = detectPdfPrintouts([
    { left: 48, top: 120, width: 600, height: 848, alt: 'Skript.pdf – Seite 1', isPrintout: true },
    { left: 48, top: 992, width: 600, height: 848, alt: 'Skript.pdf – Seite 2', isPrintout: true },
    { left: 700, top: 200, width: 120, height: 90, alt: 'Icon' },
    { left: 50, top: 130, width: 500, height: 500, isInkReplaced: true },
    { left: 700, top: 400, width: 640, height: 420, isHtmlPreview: true },
  ]);
  assert.equal(kladde.length, 2);
  assert.deepEqual(kladde.map((x) => x.top), [120, 992]);

  // 2. OneNote-Ausdruck (z. B. Blatt12): mehrere blattgroße Bilder untereinander ohne isPrintout
  const onenote = detectPdfPrintouts([
    { left: 48, top: 1000, width: 680, height: 960, alt: 'Seite 2 von 3' },
    { left: 48, top: 120, width: 680, height: 960, alt: '' },
    { left: 48, top: 1880, width: 680, height: 960, alt: '' },
    { left: 800, top: 200, width: 200, height: 150, alt: 'Skizze' },
  ]);
  assert.equal(onenote.length, 3);
  assert.deepEqual(onenote.map((x) => x.top), [120, 1000, 1880]);

  // 3. Seite ohne PDF-Ausdruck (nur Diagramm + kleiner Anhang) → []
  assert.deepEqual(detectPdfPrintouts([
    { left: 300, top: 1500, width: 300, height: 180, alt: 'Diagramm' },
    { left: 720, top: 140, width: 64, height: 64, alt: 'Beispielbild' },
  ], { hasPdfAttachment: true }), []);

  // 4. Einzelner Screenshot ohne PDF-Anhang → []
  assert.deepEqual(detectPdfPrintouts([
    { left: 48, top: 120, width: 500, height: 380, alt: 'Screenshot' },
  ], { hasPdfAttachment: false }), []);
});

test('overlapWithPdf trennt Kritzeleien auf dem PDF von Notizen knapp daneben', () => {
  const pdf = { left: 48, top: 120, width: 600, height: 848 };
  // Mitten auf dem PDF
  assert.equal(overlapWithPdf({ left: 120, top: 300, width: 80, height: 20 }, pdf).overlaps, true);
  // Rechts daneben (knapp streifend, 2 px von 200 px) → gehört zu den Notizen rechts
  assert.equal(overlapWithPdf({ left: 646, top: 300, width: 200, height: 30 }, pdf).overlaps, false);
  // Beginnend auf dem PDF (Hälfte drin) → gehört zum PDF
  assert.equal(overlapWithPdf({ left: 600, top: 300, width: 100, height: 20 }, pdf).overlaps, true);
});

test('planPdfSheets („Blatt12“-Szenario): PDF-Seiten skaliert je Blatt, Tinte auf PDF bleibt exakt, Notizen rechts darunter', () => {
  const blocks = [
    { left: 48, top: 24, width: 600, height: 60, kind: 'title' },
    { left: 48, top: 90, width: 140, height: 24, isPdfAttachmentOnly: true },
    { left: 48, top: 120, width: 600, height: 848, kind: 'pdf' },
    { left: 48, top: 992, width: 600, height: 848, kind: 'pdf' },
    { left: 720, top: 160, width: 260, height: 80, kind: 'block' }, // Textbox rechts neben PDF 1
  ];
  const strokes = [
    // 0: Unterstreichung auf PDF 1 (Mitte bei x=200, y=400)
    mkStroke('on-pdf-1', [[150, 400], [250, 400]]),
    // 1: Markierung auf PDF 2
    mkStroke('on-pdf-2', [[100, 1200], [200, 1250]]),
    // 2: Handschrift rechts neben PDF 1
    mkStroke('note-1', [[720, 280], [950, 310]]),
    // 3: Handschrift rechts neben PDF 2 (weit unten, passt auf zweites Notizblatt oder gleiches wenn Platz reicht)
    mkStroke('note-2', [[720, 1400], [980, 1440]]),
  ];

  const plan = planPdfSheets({
    layout: { format: 'A4', orientation: 'portrait', sheets: 1 },
    blocks,
    strokes,
  });

  assert.equal(plan.isPdfMode, true);
  assert.equal(plan.width, 794);
  assert.equal(plan.height, 1123);
  // 2 PDF-Blätter + Notizblätter darunter (Span 160..1440 = 1280 > 1059 → 2 Notizblätter)
  assert.equal(plan.sheets.length, 4);
  assert.deepEqual(plan.sheets.map((s) => s.kind), ['pdf', 'pdf', 'overflow', 'overflow']);

  // PDF 1: proportional auf A4 (794 / 600 = 1.3233...) skaliert
  const s0 = plan.sheets[0];
  near(s0.scale, 794 / 600, 0.002);
  near(s0.offsetX, 0, 1);
  assert.deepEqual(s0.blockIndices, [2]);
  assert.deepEqual(s0.strokeIndices, [0]);

  // PDF 2:
  const s1 = plan.sheets[1];
  assert.deepEqual(s1.blockIndices, [3]);
  assert.deepEqual(s1.strokeIndices, [1]);

  // Relative Position des Strichs auf PDF 1 bleibt exakt erhalten:
  // Seitenkoord (150, 400) liegt bei (150-48)/600 = 17% der Breite und (400-120)/848 = 33.02% der Höhe des PDFs
  const v0 = pagePointToView({ x: 150, y: 400 }, s0);
  const pdfTopLeft = pagePointToView({ x: 48, y: 120 }, s0);
  const pdfBotRight = pagePointToView({ x: 648, y: 968 }, s0);
  near((v0.x - pdfTopLeft.x) / (pdfBotRight.x - pdfTopLeft.x), (150 - 48) / 600, 1e-6);
  near((v0.y - pdfTopLeft.y) / (pdfBotRight.y - pdfTopLeft.y), (400 - 120) / 848, 1e-6);

  // Notizblätter darunter enthalten Textbox + note-1 auf Blatt 3, note-2 auf Blatt 4 (Reihenfolge von oben nach unten)
  assert.deepEqual(plan.sheets[2].blockIndices, [4]);
  assert.deepEqual(plan.sheets[2].strokeIndices, [2]);
  assert.deepEqual(plan.sheets[3].blockIndices, []);
  assert.deepEqual(plan.sheets[3].strokeIndices, [3]);
  assert.equal(plan.sheets[2].scale, 1);
});

test('groupOverflowItems skaliert breite Notizen auf Blattbreite und zerschneidet keine Zeilen', () => {
  const items = [
    { kind: 'stroke', index: 0, box: { left: 700, top: 100, width: 1000, height: 30 } },
    { kind: 'stroke', index: 1, box: { left: 700, top: 132, width: 400, height: 25 } }, // direkt darunter (gap 2px → gleicher Block)
    { kind: 'stroke', index: 2, box: { left: 700, top: 1600, width: 500, height: 40 } },
  ];
  const groups = groupOverflowItems(items, 794, 1123, { pad: 32 });
  assert.equal(groups.length, 2);
  // Breite 1000 wird auf availW = 730 verkleinert
  near(groups[0].scale, 730 / 1000, 0.001);
  assert.deepEqual(groups[0].items.map((x) => x.index), [0, 1]);
  assert.equal(groups[1].scale, 1);
  assert.deepEqual(groups[1].items.map((x) => x.index), [2]);
});

test('Hin- und Rücktransformation von Strichen (inkl. Form-Metadaten) ist verlustfrei', () => {
  const plan = planPdfSheets({
    layout: { format: 'A4', orientation: 'portrait', sheets: 4 }, // 1 PDF + 1 Notiz + 2 leere Zusatzblätter
    blocks: [{ left: 48, top: 120, width: 600, height: 848, kind: 'pdf' }],
    strokes: [mkStroke('note', [[750, 200], [900, 250]])],
  });
  assert.equal(plan.sheets.length, 4);
  assert.equal(plan.sheets[3].kind, 'extra');

  const orig = {
    ...mkStroke('circle', [[200, 300], [300, 300], [300, 400]], 3),
    shape: { type: 'circle', cx: 250, cy: 350, r: 50 },
  };
  const viewS = strokeToView(orig, plan.sheets[0]);
  assert.ok(viewS.width > 3);
  const back = strokeToPage(viewS, plan.sheets, plan.height);
  near(back.width, orig.width, 1e-9);
  near(back.points[0].x, 200, 1e-9);
  near(back.points[0].y, 300, 1e-9);
  near(back.shape.cx, 250, 1e-9);
  near(back.shape.cy, 350, 1e-9);
  near(back.shape.r, 50, 1e-9);

  // Punkt auf einem leeren Zusatzblatt wird sauber unterhalb des Inhalts in Seitenkoordinaten zurückgerechnet
  const onExtra = viewPointToPage({ x: 100, y: 3 * plan.height + 50 }, plan.sheets, plan.height);
  assert.equal(onExtra.x, 100);
  assert.ok(onExtra.y > 968);
});

test('Regression Speicherfehler: Umschalten auf Ausgangszustand erzeugt keine Änderungen; kein leeres replace/$content', () => {
  // 1. Seite ohne Anhang: Seitenmodus aus → ein → aus zurück zum Ausgangszustand → kein Update nötig
  assert.equal(needsAttachmentUpdate({ layout: null, layoutBase: null }), false);
  assert.equal(needsAttachmentUpdate({ layout: { format: 'A4', sheets: 1 }, layoutBase: { format: 'A4', orientation: 'portrait', sheets: 1 } }), false);

  // 2. Anhang-Befehle verwenden kein self-closing <object ... /> und niemals content: ""
  const createCmds = buildInkAttachmentCommands({
    existing: { found: false, hasBox: false },
    hasGroups: true,
    partName: 'kladdeink12',
  });
  assert.ok(!createCmds[0].content.includes('/>'), 'kein self-closing <object />');
  assert.match(createCmds[0].content, /<object [^>]+><\/object>/);

  const clearCmds = buildInkAttachmentCommands({
    existing: { found: true, hasBox: true, dataId: INK_DATA_ID },
    hasGroups: false,
    partName: 'kladdeink99',
  });
  assert.equal(clearCmds.length, 1);
  assert.notEqual(clearCmds[0].content, '');
  assert.match(clearCmds[0].content, /data="name:kladdeink99"/);
  assert.match(clearCmds[0].content, /<\/object>$/);

  // 3. Ohne bestehenden Anhang und ohne Inhalt: gar kein Befehl
  assert.deepEqual(buildInkAttachmentCommands({ existing: { found: false, hasBox: false }, hasGroups: false }), []);
});

test('serializeBlock stellt data-kl-orig-style wieder her (keine PATCH-Änderung durch Blatt-Transformation)', () => {
  function mkEl(tag, attrs = {}, text = '') {
    const map = new Map(Object.entries(attrs));
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      children: [],
      get attributes() { return [...map.entries()].map(([name, value]) => ({ name, value })); },
      hasAttribute: (k) => map.has(k),
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      querySelectorAll: () => [],
      classList: { remove: () => {} },
      cloneNode() { return mkEl(tag, Object.fromEntries(map), text); },
      get outerHTML() {
        const a = [...map.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
        return `<${tag}${a ? ` ${a}` : ''}>${text}</${tag}>`;
      },
    };
    return el;
  }

  const orig = mkEl('p', { style: 'color:red' }, 'Hallo');
  const styled = mkEl('p', {
    style: 'color:red; transform: translate(10px, 20px)',
    'data-kl-orig-style': 'color:red',
    'data-kl-sheet-styled': '1',
  }, 'Hallo');
  assert.equal(serializeBlock(styled), serializeBlock(orig));
});

test('SeitenController: Ein-/Ausschalten stellt horizontale Scrollposition wieder her und lässt Ansicht unverschoben', () => {
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevMo = globalThis.MutationObserver;
  const mkNode = (tag) => {
    const classes = new Set();
    const attrs = new Map();
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      children: [],
      style: {},
      classList: {
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? classes.add(c) : classes.delete(c))),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      addEventListener: () => {},
      removeEventListener: () => {},
      prepend: (...kids) => node.children.unshift(...kids),
      append: (...kids) => node.children.push(...kids),
      replaceChildren: (...kids) => { node.children = [...kids]; },
      remove: () => {},
      querySelectorAll: () => [],
      querySelector: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 1200 }),
    };
    return node;
  };
  globalThis.document = {
    createElement: mkNode,
    createDocumentFragment: () => ({ children: [], append(...k) { this.children.push(...k); } }),
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.MutationObserver = class { observe() {} disconnect() {} };

  try {
    const scroller = { scrollLeft: 120, scrollTop: 0, scrollTo: () => {} };
    const page = mkNode('div');
    const contentEl = mkNode('div');
    const view = { page, contentEl, scroller, paper: null, _fitPage: () => {} };
    const ctrl = new SeitenController(view);
    ctrl.attach(page, { layout: null, layoutBase: null });

    assert.equal(ctrl.isDirty(), false);
    ctrl.setLayout({ format: 'A4', orientation: 'portrait', sheets: 1 });
    assert.equal(ctrl.isDirty(), true);
    assert.equal(scroller.scrollLeft, 0, 'beim Einschalten auf x=0');
    // Nutzer scrollt im Seitenmodus nach rechts
    scroller.scrollLeft = 240;
    ctrl.setLayout(null);
    assert.equal(ctrl.isDirty(), false, 'beim Ausschalten zurück zum Ausgangszustand nicht mehr dirty');
    assert.equal(scroller.scrollLeft, 120, 'Scrollposition vor Seitenmodus exakt wiederhergestellt');
  } finally {
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    globalThis.MutationObserver = prevMo;
  }
});
