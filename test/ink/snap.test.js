import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectSnapTargets,
  equalSpacing,
  snapAngle,
  snapPoint,
  snapRect,
  snapScale,
} from '../../src/renderer/ink/snap.js';
import { buildShapeStrokes } from '../../src/renderer/ink/shapes.js';
import { translateStroke } from '../../src/renderer/ink/lasso.js';
import { InkLayer } from '../../src/renderer/ink/ink-layer.js';

function makeRectStroke(id, left, top, width, height) {
  const [s] = buildShapeStrokes('rectangle', { x: left, y: top }, { x: left + width, y: top + height });
  return { ...s, id };
}

function makeTriangleStroke(id, left, top, width, height) {
  const [s] = buildShapeStrokes('triangle', { x: left, y: top }, { x: left + width, y: top + height });
  return { ...s, id };
}

function makeLineStroke(id, ax, ay, bx, by) {
  const [s] = buildShapeStrokes('line', { x: ax, y: ay }, { x: bx, y: by });
  return { ...s, id };
}

function createMockDom({ zoom = 1 } = {}) {
  const drawOps = [];
  function makeCtx() {
    return {
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      setTransform() {},
      clearRect() { drawOps.push({ op: 'clearRect' }); },
      save() {},
      restore() {},
      scale() {},
      translate() {},
      beginPath() {},
      moveTo(x, y) { drawOps.push({ op: 'moveTo', x, y }); },
      lineTo(x, y) { drawOps.push({ op: 'lineTo', x, y }); },
      arc(x, y, r) { drawOps.push({ op: 'arc', x, y, r }); },
      closePath() {},
      fill() {},
      stroke() { drawOps.push({ op: 'stroke', style: this.strokeStyle, lw: this.lineWidth, dash: this._dash }); },
      strokeRect() {},
      fillRect() {},
      fillText(text, x, y) { drawOps.push({ op: 'fillText', text, x, y }); },
      measureText(t) { return { width: t.length * 6 }; },
      setLineDash(d) { this._dash = d ? d.slice() : []; },
      rect() {},
      clip() {},
    };
  }

  class MockElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.style = { position: 'relative' };
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.attrs = {};
      this.width = 0;
      this.height = 0;
      this.scrollWidth = 1000;
      this.scrollHeight = 1000;
      this.scrollLeft = 0;
      this.scrollTop = 0;
      this.clientLeft = 0;
      this.clientTop = 0;
      this.captured = new Set();
      this._ctx = makeCtx();
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type, event) {
      const ev = {
        type,
        preventDefault() {},
        timeStamp: 100,
        buttons: 0,
        button: 0,
        pressure: 0.5,
        shiftKey: false,
        altKey: false,
        ...event,
      };
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    getContext() { return this._ctx; }
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left || '0') || 0;
      const top = Number.parseFloat(this.style.top || '0') || 0;
      const width = (Number.parseFloat(this.style.width || '1200') || 1200) * zoom;
      const height = (Number.parseFloat(this.style.height || '800') || 800) * zoom;
      return { left, top, right: left + width, bottom: top + height, width, height };
    }
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) { this.captured.delete(id); }
  }

  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    devicePixelRatio: 2,
    listeners: new Map(),
    getComputedStyle: (el) => ({ position: el.style.position || 'relative' }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Element: MockElement,
  };

  const docListeners = new Map();
  const doc = {
    defaultView: win,
    documentElement: null,
    body: null,
    createElement(tag) { return new MockElement(tag, doc); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchKey(type, event) {
      const ev = {
        type,
        target: null,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of docListeners.get(type) || []) fn(ev);
    },
  };

  const scroller = new MockElement('div', doc);
  const host = new MockElement('div', doc);
  scroller.appendChild(host);
  return { host, scroller, doc, drawOps };
}

test('snapAngle: snaps near 0, 45, 90 degrees and emits dashed axis guide', () => {
  // ~3° off horizontal
  const a = { x: 100, y: 100 };
  const bHoriz = { x: 200, y: 105 };
  const h = snapAngle(a, bHoriz, 5);
  assert.equal(h.snapped, true);
  assert.equal(h.angleDeg, 0);
  assert.equal(h.b.y, 100);
  assert.ok(Math.abs(h.b.x - 200.125) < 0.1);
  assert.equal(h.guides.length, 1);
  assert.equal(h.guides[0].kind, 'angle');
  assert.equal(h.guides[0].y1, 100);
  assert.equal(h.guides[0].y2, 100);

  // ~4° off 45°
  const rad41 = (41 * Math.PI) / 180;
  const d45 = snapAngle(a, { x: 100 + 100 * Math.cos(rad41), y: 100 + 100 * Math.sin(rad41) }, 5);
  assert.equal(d45.snapped, true);
  assert.equal(d45.angleDeg, 45);
  assert.ok(Math.abs((d45.b.x - 100) - (d45.b.y - 100)) < 1e-6);

  // ~3° off vertical
  const v = snapAngle(a, { x: 104, y: 200 }, 5);
  assert.equal(v.snapped, true);
  assert.equal(v.angleDeg, 90);
  assert.equal(v.b.x, 100);

  // 18° is outside 5° tolerance -> untouched
  const rad18 = (18 * Math.PI) / 180;
  const free = snapAngle(a, { x: 100 + 100 * Math.cos(rad18), y: 100 + 100 * Math.sin(rad18) }, 5);
  assert.equal(free.snapped, false);
  assert.equal(free.guides.length, 0);
});

test('collectSnapTargets & snapRect: edge/center alignment, exclusion, and viewport filtering', () => {
  const r1 = makeRectStroke('r1', 100, 100, 100, 80); // x: 100..200 (cx=150), y: 100..180 (cy=140)
  const r2 = makeRectStroke('r2', 300, 300, 80, 60);
  const far = makeRectStroke('far', 4000, 4000, 100, 100);

  const targets = collectSnapTargets([r1, r2, far], new Set(['r2']), {
    viewBounds: { left: 0, top: 0, width: 1000, height: 800 },
  });
  assert.equal(targets.objects.length, 1);
  assert.equal(targets.objects[0].id, 'r1');

  // Move rect near left=100 and top=100 (within 6px; width=70 so cx=139 is far from 150)
  const moved = snapRect({ left: 104, top: 96, width: 70, height: 60 }, targets, 6);
  assert.equal(moved.snapped, true);
  assert.equal(moved.rect.left, 100);
  assert.equal(moved.rect.top, 100);
  assert.equal(moved.guides.filter((g) => g.kind === 'align').length, 2);

  // Center alignment (cx=150)
  const centerMoved = snapRect({ left: 112, top: 240, width: 80, height: 60 }, targets, 6); // cx = 152 -> snaps to 150
  assert.equal(centerMoved.snappedX, true);
  assert.equal(centerMoved.rect.cx, 150);
  const vGuide = centerMoved.guides.find((g) => g.kind === 'align' && g.axis === 'x');
  assert.ok(vGuide);
  assert.ok(vGuide.y1 <= 100 && vGuide.y2 >= 300);

  // Resize equal size (width=100, height=80)
  const resized = snapRect(
    { left: 260, top: 260, width: 97, height: 83 },
    targets,
    6,
    { mode: 'resize', fixedEdges: { left: true, top: true } },
  );
  assert.equal(resized.rect.width, 100);
  assert.equal(resized.rect.height, 80);
  assert.equal(resized.guides.filter((g) => g.kind === 'size').length, 2);
});

test('snapPoint: snaps to corners, endpoints, and edge midpoints of shapes', () => {
  const rect = makeRectStroke('rect1', 100, 100, 100, 80);
  const tri = makeTriangleStroke('tri1', 300, 100, 80, 80);
  const line = makeLineStroke('line1', 50, 300, 150, 340);
  const targets = collectSnapTargets([rect, tri, line]);

  // Corner of rectangle (200, 100)
  const cSnap = snapPoint({ x: 196, y: 103 }, targets, 6);
  assert.equal(cSnap.snapped, true);
  assert.deepEqual({ x: cSnap.x, y: cSnap.y }, { x: 200, y: 100 });
  assert.equal(cSnap.guides[0].kind, 'point');

  // Edge midpoint of rectangle (150, 180)
  const mSnap = snapPoint({ x: 153, y: 177 }, targets, 6);
  assert.equal(mSnap.snapped, true);
  assert.deepEqual({ x: mSnap.x, y: mSnap.y }, { x: 150, y: 180 });

  // Apex of triangle (340, 100)
  const tSnap = snapPoint({ x: 342, y: 104 }, targets, 6);
  assert.equal(tSnap.snapped, true);
  assert.deepEqual({ x: tSnap.x, y: tSnap.y }, { x: 340, y: 100 });

  // Endpoint of line (50, 300)
  const lSnap = snapPoint({ x: 54, y: 298 }, targets, 6);
  assert.equal(lSnap.snapped, true);
  assert.deepEqual({ x: lSnap.x, y: lSnap.y }, { x: 50, y: 300 });
});

test('equalSpacing: snaps third object to equal horizontal and vertical spacing', () => {
  const a = makeRectStroke('a', 100, 100, 80, 60); // x: 100..180
  const b = makeRectStroke('b', 220, 100, 80, 60); // x: 220..300 (gap = 40)
  const targets = collectSnapTargets([a, b]);

  // 3rd object right of b -> expected left = 340
  const rightCand = equalSpacing({ left: 344, top: 100, width: 80, height: 60 }, targets, 6);
  assert.equal(rightCand.snappedX, true);
  assert.equal(rightCand.rect.left, 340);
  assert.equal(rightCand.guides[0].kind, 'spacing');
  assert.equal(rightCand.guides[0].gap, 40);
  assert.equal(rightCand.guides[0].segments.length, 2);

  // 3rd object between wide objects (100..160 and 300..360 -> space 140, width 60 -> gap 40 -> left 200)
  const wideA = makeRectStroke('wa', 100, 100, 60, 60);
  const wideB = makeRectStroke('wb', 300, 100, 60, 60);
  const midTargets = collectSnapTargets([wideA, wideB]);
  const midCand = equalSpacing({ left: 196, top: 100, width: 60, height: 60 }, midTargets, 6);
  assert.equal(midCand.snappedX, true);
  assert.equal(midCand.rect.left, 200);
  assert.equal(midCand.guides[0].gap, 40);

  // Vertical column equal spacing
  const v1 = makeRectStroke('v1', 100, 100, 80, 50); // y: 100..150
  const v2 = makeRectStroke('v2', 100, 180, 80, 50); // y: 180..230 (gap = 30)
  const vTargets = collectSnapTargets([v1, v2]);
  const v3 = equalSpacing({ left: 100, top: 257, width: 80, height: 50 }, vTargets, 6);
  assert.equal(v3.snappedY, true);
  assert.equal(v3.rect.top, 260);
  assert.equal(v3.guides[0].gap, 30);
});

test('InkLayer: shape tool snapping, Alt disables snap, Shift takes priority, and freehand never snaps', () => {
  const { host, scroller, doc, drawOps } = createMockDom();
  const layer = new InkLayer(host, { scroller });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  const base = makeRectStroke('base', 100, 100, 100, 80);
  layer.setStrokes([base]);
  layer.setTool({ kind: 'shape', shape: 'rectangle', color: '#1d2a44', width: 2.2 });

  // 1. Draw rectangle near top=100, width=100, height=80 -> snaps and shows guides during drag
  drawOps.length = 0;
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 240, clientY: 103 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 337, clientY: 177 });

  // Guides should be drawn on preview canvas during drag (dashed accent strokes)
  const guideStrokesDuringDrag = drawOps.filter((o) => o.op === 'stroke' && o.style === '#2f5fd0');
  assert.ok(guideStrokesDuringDrag.length > 0);

  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 337, clientY: 177 });
  const strokesAfter = layer.getStrokes();
  assert.equal(strokesAfter.length, 2);
  assert.equal(strokesAfter[1].shape.top, 100);
  assert.equal(strokesAfter[1].shape.width, 100);
  assert.equal(strokesAfter[1].shape.height, 80);

  // 2. Holding Alt disables snapping completely
  preview.dispatch('pointerdown', { pointerId: 2, pointerType: 'mouse', button: 0, buttons: 1, clientX: 400, clientY: 103, altKey: true });
  preview.dispatch('pointermove', { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 497, clientY: 177, altKey: true });
  preview.dispatch('pointerup', { pointerId: 2, pointerType: 'mouse', button: 0, buttons: 0, clientX: 497, clientY: 177, altKey: true });

  const altRect = layer.getStrokes()[2];
  assert.equal(altRect.shape.top, 103);
  assert.equal(altRect.shape.width, 97);
  assert.equal(altRect.shape.height, 74);

  // 3. Alt pressed mid-drag cancels snap live
  preview.dispatch('pointerdown', { pointerId: 3, pointerType: 'mouse', button: 0, buttons: 1, clientX: 550, clientY: 103 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'mouse', buttons: 1, clientX: 647, clientY: 177 });
  doc.dispatchKey('keydown', { key: 'Alt', altKey: true });
  preview.dispatch('pointerup', { pointerId: 3, pointerType: 'mouse', button: 0, buttons: 0, clientX: 647, clientY: 177, altKey: true });
  const midAltRect = layer.getStrokes()[3];
  assert.equal(midAltRect.shape.top, 103);
  assert.equal(midAltRect.shape.width, 97);

  // 4. Shift 1:1 takes priority over non-square snapping
  preview.dispatch('pointerdown', { pointerId: 4, pointerType: 'mouse', button: 0, buttons: 1, clientX: 100, clientY: 250, shiftKey: true });
  preview.dispatch('pointermove', { pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: 197, clientY: 290, shiftKey: true });
  preview.dispatch('pointerup', { pointerId: 4, pointerType: 'mouse', button: 0, buttons: 0, clientX: 197, clientY: 290, shiftKey: true });
  const sq = layer.getStrokes()[4];
  assert.equal(sq.shape.type, 'square');
  assert.equal(sq.shape.width, sq.shape.height);

  // 5. Freehand pen strokes NEVER snap, even near angles/endpoints/edges
  layer.setTool({ kind: 'pen', color: '#000000', width: 2.5 });
  preview.dispatch('pointerdown', { pointerId: 5, pointerType: 'pen', button: 0, buttons: 1, clientX: 102, clientY: 102 });
  preview.dispatch('pointermove', { pointerId: 5, pointerType: 'pen', buttons: 1, clientX: 150, clientY: 104 });
  preview.dispatch('pointerup', { pointerId: 5, pointerType: 'pen', button: 0, buttons: 0, clientX: 198, clientY: 103 });
  const freehand = layer.getStrokes()[5];
  assert.equal(freehand.shape, undefined);
  assert.equal(freehand.points[0].x, 102);
  assert.equal(freehand.points[0].y, 102);
  assert.equal(freehand.points[2].x, 198);
  assert.equal(freehand.points[2].y, 103);

  layer.destroy();
});

test('InkLayer: auto-form snaps recognized shapes, lasso move/scale snaps, and setSnapEnabled(false) disables', () => {
  const { host, scroller } = createMockDom();
  const layer = new InkLayer(host, { scroller, recognizeShapes: true });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  const box = makeRectStroke('box', 100, 100, 100, 80); // corners (100,100)..(200,180)
  layer.setStrokes([box]);

  // Draw a freehand line from near box's right midpoint (202, 142) to (320, 144) -> auto-form + snap!
  layer.setTool({ kind: 'pen', color: '#1d2a44', width: 2.2 });
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: 202, clientY: 142 });
  for (let x = 220; x <= 300; x += 20) {
    preview.dispatch('pointermove', { pointerId: 1, pointerType: 'pen', buttons: 1, clientX: x, clientY: 142 });
  }
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'pen', button: 0, buttons: 0, clientX: 320, clientY: 143 });

  const line = layer.getStrokes()[1];
  assert.equal(line.shape?.type, 'line');
  assert.equal(line.shape.start.x, 200);
  assert.equal(line.shape.start.y, 140);
  assert.equal(line.shape.end.y, 140);

  // Undo still restores the unsnapped freehand stroke
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes()[1].shape, undefined);
  assert.equal(layer.getStrokes()[1].points[0].x, 202);
  assert.equal(layer.redo(), true);

  // Lasso move: add a second rectangle and drag it to align with `box`
  const movable = makeRectStroke('mov', 260, 220, 100, 80);
  layer.setStrokes([box, movable]);
  layer.setTool({ kind: 'lasso' });
  // Lasso around movable (250..370, 210..310)
  preview.dispatch('pointerdown', { pointerId: 2, pointerType: 'mouse', button: 0, buttons: 1, clientX: 250, clientY: 210 });
  preview.dispatch('pointermove', { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 370, clientY: 210 });
  preview.dispatch('pointermove', { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 370, clientY: 310 });
  preview.dispatch('pointermove', { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 250, clientY: 310 });
  preview.dispatch('pointerup', { pointerId: 2, pointerType: 'mouse', button: 0, buttons: 0, clientX: 250, clientY: 310 });
  assert.deepEqual(layer.getSelection(), ['mov']);

  // Drag movable from (310, 260) by dx=-207 (left: 260-207=53? no: dx=-157 -> left=103), dy=-118 (top=102)
  preview.dispatch('pointerdown', { pointerId: 3, pointerType: 'mouse', button: 0, buttons: 1, clientX: 310, clientY: 260 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'mouse', buttons: 1, clientX: 310 - 157, clientY: 260 - 118 });
  preview.dispatch('pointerup', { pointerId: 3, pointerType: 'mouse', button: 0, buttons: 0, clientX: 310 - 157, clientY: 260 - 118 });

  const movedBox = layer.getStrokes()[1];
  assert.equal(movedBox.shape.left, 100);
  assert.equal(movedBox.shape.top, 100);
  // translateStroke updated shape metadata so points match shape
  assert.equal(movedBox.points[0].x, 100);
  assert.equal(movedBox.points[0].y, 100);

  // Verify translateStroke directly updates shape metadata
  const shifted = translateStroke(box, 50, 25);
  assert.equal(shifted.shape.left, 150);
  assert.equal(shifted.shape.top, 125);

  // Verify setSnapEnabled(false) disables snapping
  layer.clearSelection();
  layer.setSnapEnabled(false);
  assert.equal(layer.getSnapEnabled(), false);
  layer.setTool({ kind: 'shape', shape: 'rectangle', color: '#1d2a44', width: 2.2 });
  preview.dispatch('pointerdown', { pointerId: 4, pointerType: 'mouse', button: 0, buttons: 1, clientX: 300, clientY: 103 });
  preview.dispatch('pointermove', { pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: 397, clientY: 177 });
  preview.dispatch('pointerup', { pointerId: 4, pointerType: 'mouse', button: 0, buttons: 0, clientX: 397, clientY: 177 });
  assert.equal(layer.getStrokes()[2].shape.top, 103);
  assert.equal(layer.getStrokes()[2].shape.width, 97);

  layer.destroy();
});

test('snapScale & zoom-independent tolerance', () => {
  const target = makeRectStroke('t', 100, 100, 120, 80);
  const targets = collectSnapTargets([target]);
  // Scale a 100x80 rect around anchor (300, 100) so width ~ 118 -> snaps to 120
  const res = snapScale({ left: 300, top: 100, width: 100, height: 80 }, { x: 300, y: 100 }, 'se', 1.18, targets, 6);
  assert.equal(res.snapped, true);
  assert.ok(Math.abs(res.rect.width - 120) < 1e-6);
  assert.ok(res.guides.some((g) => g.kind === 'size'));

  // At 2x zoom, 6 screen px equals 3 logical px -> 4 logical px difference should NOT snap!
  const { host, scroller } = createMockDom({ zoom: 2 });
  const layer = new InkLayer(host, { scroller });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];
  layer.setStrokes([makeRectStroke('z1', 100, 100, 100, 80)]);
  layer.setTool({ kind: 'shape', shape: 'rectangle', color: '#1d2a44', width: 2.2 });
  // Client coordinates scaled by zoom=2: logical 240 -> client 480, logical 104 -> client 208
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 480, clientY: 208 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 688, clientY: 360 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 688, clientY: 360 });
  const z2 = layer.getStrokes()[1];
  assert.equal(z2.shape.top, 104); // 4 logical px = 8 screen px > 6 screen px tolerance
  layer.destroy();
});
