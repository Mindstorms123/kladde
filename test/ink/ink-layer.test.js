import test from 'node:test';
import assert from 'node:assert/strict';
import { InkLayer } from '../../src/renderer/ink/ink-layer.js';

function createMockDom() {
  function makeCtx() {
    return {
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      scale() {},
      translate() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      strokeRect() {},
      fillRect() {},
      setLineDash() {},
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
        ...event,
      };
      for (const fn of this.listeners.get(type) || []) {
        fn(ev);
      }
    }
    getContext() { return this._ctx; }
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left || '0') || 0;
      const top = Number.parseFloat(this.style.top || '0') || 0;
      const width = Number.parseFloat(this.style.width || '1200') || 1200;
      const height = Number.parseFloat(this.style.height || '800') || 800;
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
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Element: MockElement,
  };

  const docListeners = new Map();
  const doc = {
    defaultView: win,
    documentElement: null,
    body: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchKeyDown(event) {
      let defaultPrevented = false;
      const ev = {
        type: 'keydown',
        target: null,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      for (const fn of docListeners.get('keydown') || []) fn(ev);
      return defaultPrevented;
    },
  };

  const scroller = new MockElement('div', doc);
  const host = new MockElement('div', doc);
  scroller.appendChild(host);
  return { host, scroller, win, doc };
}

test('InkLayer: tool state, setStrokes/getStrokes copy & groupId, undo/redo, dirty tracking', () => {
  const { host, scroller } = createMockDom();
  const changes = [];
  const layer = new InkLayer(host, { scroller, onChange: (c) => changes.push(c) });

  assert.equal(layer.isDirty(), false);
  assert.equal(layer.canUndo(), false);
  assert.equal(layer.canRedo(), false);

  layer.setTool({ kind: 'highlighter', color: '#ffff00', width: 16 });
  assert.deepEqual(layer.getTool(), { kind: 'highlighter', color: '#ffff00', width: 16 });

  const initial = [
    {
      id: 's1',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      groupId: 'grp-42',
      source: 'inkml',
      points: [{ x: 10, y: 10, p: 0.5, t: 1 }],
    },
  ];
  layer.setStrokes(initial);
  initial[0].points[0].x = 999; // mutate caller array
  const got = layer.getStrokes();
  assert.equal(got.length, 1);
  assert.equal(got[0].points[0].x, 10);
  assert.equal(got[0].groupId, 'grp-42');
  assert.equal(got[0].source, 'inkml');
  assert.equal(layer.isDirty(), false);

  // Draw a mouse stroke on preview canvas
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];
  layer.setTool({ kind: 'pen', color: '#ff0000', width: 4 });
  preview.dispatch('pointerdown', {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: 100,
    clientY: 100,
    pressure: 0.9, // mouse must force p = 0.5
  });
  preview.dispatch('pointermove', {
    pointerId: 1,
    pointerType: 'mouse',
    buttons: 1,
    clientX: 150,
    clientY: 100,
    pressure: 0.9,
    getCoalescedEvents: () => [
      { pointerId: 1, pointerType: 'mouse', clientX: 125, clientY: 100, pressure: 0.9, timeStamp: 110 },
      { pointerId: 1, pointerType: 'mouse', clientX: 150, clientY: 100, pressure: 0.9, timeStamp: 120 },
    ],
  });
  preview.dispatch('pointerup', {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    clientX: 150,
    clientY: 100,
  });

  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[1].points.length, 3);
  assert.equal(layer.getStrokes()[1].points[0].p, 0.5);
  assert.equal(layer.isDirty(), true);
  assert.equal(layer.canUndo(), true);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].added.length, 1);

  // Undo returns to clean state (matching savedToken)
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.isDirty(), false);
  assert.equal(layer.canRedo(), true);

  // Redo and markSaved
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.isDirty(), true);
  layer.markSaved();
  assert.equal(layer.isDirty(), false);

  layer.destroy();
  assert.equal(host.children.length, 0);
});

test('InkLayer: pen eraser button (buttons & 32 / button===5) and touch scroll + palm rejection', () => {
  const { host, scroller } = createMockDom();
  const layer = new InkLayer(host, { scroller });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  layer.setStrokes([
    {
      id: 'keep',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      points: [{ x: 10, y: 10, p: 0.5, t: 0 }, { x: 40, y: 10, p: 0.5, t: 10 }],
    },
    {
      id: 'erase-me',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      points: [{ x: 200, y: 200, p: 0.5, t: 0 }, { x: 260, y: 200, p: 0.5, t: 10 }],
    },
  ]);

  // Erase using pen eraser button (button 5 / buttons 32)
  preview.dispatch('pointerdown', {
    pointerId: 2,
    pointerType: 'pen',
    button: 5,
    buttons: 32,
    clientX: 230,
    clientY: 204,
  });
  preview.dispatch('pointerup', {
    pointerId: 2,
    pointerType: 'pen',
    button: 5,
    buttons: 0,
    clientX: 230,
    clientY: 204,
  });

  assert.deepEqual(layer.getStrokes().map((s) => s.id), ['keep']);
  assert.equal(layer.undo(), true);
  assert.deepEqual(layer.getStrokes().map((s) => s.id), ['keep', 'erase-me']);

  // Palm rejection: pen was just active (< 600ms), so touch must be ignored (no scroll, no stroke)
  scroller.scrollTop = 0;
  preview.dispatch('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: 100, clientY: 200 });
  preview.dispatch('pointermove', { pointerId: 9, pointerType: 'touch', clientX: 100, clientY: 150 });
  preview.dispatch('pointerup', { pointerId: 9, pointerType: 'touch', clientX: 100, clientY: 150 });
  assert.equal(scroller.scrollTop, 0);
  assert.equal(layer.getStrokes().length, 2);

  // setEnabled(false) sets pointer-events: none
  layer.setEnabled(false);
  assert.equal(preview.style.pointerEvents, 'none');
  layer.destroy();
});

test('InkLayer: pen Taste B (buttons 2/3) & middle button (buttons 4) trigger lasso, contextmenu suppressed', () => {
  const { host, scroller } = createMockDom();
  const selections = [];
  const layer = new InkLayer(host, { scroller, onSelectionChange: (ids) => selections.push(ids) });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  layer.setStrokes([
    {
      id: 's1',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      points: [{ x: 100, y: 100, p: 0.5, t: 0 }, { x: 120, y: 120, p: 0.5, t: 10 }],
    },
    {
      id: 's2',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      points: [{ x: 400, y: 400, p: 0.5, t: 0 }, { x: 420, y: 420, p: 0.5, t: 10 }],
    },
  ]);

  // Taste B pressed while pen touches (buttons: 3 = tip 1 | barrel 2) — must NOT erase s1!
  preview.dispatch('pointerdown', { pointerId: 3, pointerType: 'pen', button: 2, buttons: 2, clientX: 80, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 3, clientX: 150, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 3, clientX: 150, clientY: 150 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 3, clientX: 80, clientY: 150 });
  preview.dispatch('pointerup', { pointerId: 3, pointerType: 'pen', button: 2, buttons: 0, clientX: 80, clientY: 150 });

  assert.equal(layer.getStrokes().length, 2);
  assert.deepEqual(layer.getSelection(), ['s1']);
  assert.equal(layer.hasSelection(), true);
  assert.deepEqual(selections, [['s1']]);

  // Contextmenu suppressed right after pen event
  let ctxPrevented = false;
  preview.dispatch('contextmenu', { preventDefault() { ctxPrevented = true; } });
  assert.equal(ctxPrevented, true);

  // Middle pen button (buttons: 4) selects s2
  preview.dispatch('pointerdown', { pointerId: 4, pointerType: 'pen', button: 1, buttons: 4, clientX: 380, clientY: 380 });
  preview.dispatch('pointermove', { pointerId: 4, pointerType: 'pen', buttons: 4, clientX: 450, clientY: 380 });
  preview.dispatch('pointermove', { pointerId: 4, pointerType: 'pen', buttons: 4, clientX: 450, clientY: 450 });
  preview.dispatch('pointermove', { pointerId: 4, pointerType: 'pen', buttons: 4, clientX: 380, clientY: 450 });
  preview.dispatch('pointerup', { pointerId: 4, pointerType: 'pen', button: 1, buttons: 0, clientX: 380, clientY: 450 });

  assert.deepEqual(layer.getSelection(), ['s2']);
  layer.destroy();
});

test('InkLayer: lasso move, proportional scale, recolor, delete, and undo/redo', () => {
  const { host, scroller } = createMockDom();
  const changes = [];
  const layer = new InkLayer(host, { scroller, onChange: (c) => changes.push(c) });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  layer.setTool({ kind: 'lasso' });
  assert.equal(layer.getTool().kind, 'lasso');

  layer.setStrokes([
    {
      id: 'st1',
      groupId: 'grp-1',
      kind: 'pen',
      color: '#1d2a44',
      width: 4,
      opacity: 1,
      points: [{ x: 100, y: 100, p: 0.5, t: 0 }, { x: 200, y: 200, p: 0.5, t: 10 }],
    },
  ]);

  // Draw lasso around st1 with mouse
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 80, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 220, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 220, clientY: 220 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 80, clientY: 220 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 80, clientY: 220 });
  assert.deepEqual(layer.getSelection(), ['st1']);

  // Move selection by (+50, +30) by dragging inside box
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 150, clientY: 150 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 180 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 200, clientY: 180 });

  let s = layer.getStrokes()[0];
  assert.equal(s.id, 'st1');
  assert.equal(s.groupId, 'grp-1');
  assert.equal(s.points[0].x, 150);
  assert.equal(s.points[0].y, 130);
  assert.equal(changes.length, 1);

  // Undo move -> back to (100, 100)
  assert.equal(layer.undo(), true);
  s = layer.getStrokes()[0];
  assert.equal(s.points[0].x, 100);
  assert.equal(s.points[0].y, 100);
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes()[0].points[0].x, 150);

  // Scale using SE corner handle (bounds of st1 at 150..250, 130..230 with width 4 & margin 6)
  // Compute approximate SE corner: ~259, ~239
  const origWidth = layer.getStrokes()[0].width;
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 259, clientY: 239 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 310, clientY: 290 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 310, clientY: 290 });

  s = layer.getStrokes()[0];
  assert.equal(s.id, 'st1');
  assert.equal(s.groupId, 'grp-1');
  assert.ok(s.width > origWidth * 1.3, `expected scaled width (${s.width}) >> ${origWidth}`);

  // Recolor selection
  assert.equal(layer.recolorSelection('#c8322d'), true);
  assert.equal(layer.getStrokes()[0].color, '#c8322d');
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes()[0].color, '#1d2a44');
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes()[0].color, '#c8322d');

  // Delete selection
  assert.equal(layer.deleteSelection(), true);
  assert.equal(layer.getStrokes().length, 0);
  assert.equal(layer.hasSelection(), false);
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 1);

  layer.destroy();
});

test('InkLayer: touch drags selection when not palm rejected, keyboard shortcuts (arrows, Esc, Del, Ctrl+C/X/V/D)', () => {
  const { host, scroller, doc } = createMockDom();
  const layer = new InkLayer(host, { scroller });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  layer.setStrokes([
    {
      id: 'st1',
      groupId: 'grp-9',
      kind: 'pen',
      color: '#000000',
      width: 3,
      opacity: 1,
      points: [{ x: 100, y: 100, p: 0.5, t: 0 }, { x: 140, y: 140, p: 0.5, t: 10 }],
    },
  ]);

  // Select with lasso
  layer.setTool({ kind: 'lasso' });
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 80, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 160, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 160, clientY: 160 });
  preview.dispatch('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 80, clientY: 160 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 80, clientY: 160 });
  assert.deepEqual(layer.getSelection(), ['st1']);

  // Touch drag inside selection box moves stroke (no pen active so not palm rejected)
  preview.dispatch('pointerdown', { pointerId: 10, pointerType: 'touch', clientX: 120, clientY: 120 });
  preview.dispatch('pointermove', { pointerId: 10, pointerType: 'touch', clientX: 130, clientY: 140 });
  preview.dispatch('pointerup', { pointerId: 10, pointerType: 'touch', clientX: 130, clientY: 140 });
  assert.equal(layer.getStrokes()[0].points[0].x, 110);
  assert.equal(layer.getStrokes()[0].points[0].y, 120);

  // Arrow keys: 1px normal, 10px with Shift
  assert.equal(doc.dispatchKeyDown({ key: 'ArrowRight' }), true);
  assert.equal(layer.getStrokes()[0].points[0].x, 111);
  assert.equal(doc.dispatchKeyDown({ key: 'ArrowDown', shiftKey: true }), true);
  assert.equal(layer.getStrokes()[0].points[0].y, 130);

  // Ctrl+D duplicates with new ID and NO groupId
  assert.equal(doc.dispatchKeyDown({ key: 'd', ctrlKey: true }), true);
  assert.equal(layer.getStrokes().length, 2);
  const dup = layer.getStrokes()[1];
  assert.notEqual(dup.id, 'st1');
  assert.equal(dup.groupId, undefined);
  assert.deepEqual(layer.getSelection(), [dup.id]);

  // Ctrl+C & Ctrl+V pastes with new ID and NO groupId
  assert.equal(doc.dispatchKeyDown({ key: 'c', ctrlKey: true }), true);
  assert.equal(doc.dispatchKeyDown({ key: 'v', ctrlKey: true }), true);
  assert.equal(layer.getStrokes().length, 3);
  const pasted = layer.getStrokes()[2];
  assert.notEqual(pasted.id, dup.id);
  assert.equal(pasted.groupId, undefined);

  // Ctrl+X cuts selected pasted stroke
  assert.equal(doc.dispatchKeyDown({ key: 'x', ctrlKey: true }), true);
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.hasSelection(), false);

  // Ctrl+V pastes from cut clipboard
  assert.equal(doc.dispatchKeyDown({ key: 'v', ctrlKey: true }), true);
  assert.equal(layer.getStrokes().length, 3);
  assert.equal(layer.hasSelection(), true);

  // Escape clears selection
  assert.equal(doc.dispatchKeyDown({ key: 'Escape' }), true);
  assert.equal(layer.hasSelection(), false);

  // Ignored when target is an input
  assert.equal(doc.dispatchKeyDown({ key: 'v', ctrlKey: true, target: { closest: () => ({}) } }), false);
  assert.equal(layer.getStrokes().length, 3);

  layer.destroy();
});

test('InkLayer: shape tool (pen, mouse, touch, Shift 1:1, Esc cancel, Taste B lasso, eraser)', () => {
  const { host, scroller, doc } = createMockDom();
  const layer = new InkLayer(host, { scroller });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  layer.setTool({ kind: 'shape', shape: 'rectangle', color: '#2f5fd0', width: 2.2 });
  assert.deepEqual(layer.getTool(), { kind: 'shape', shape: 'rectangle', color: '#2f5fd0', width: 2.2 });

  // Draw rectangle with pen + Shift (1:1 square)
  preview.dispatch('pointerdown', {
    pointerId: 1,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 100,
    clientY: 100,
    shiftKey: true,
  });
  preview.dispatch('pointermove', {
    pointerId: 1,
    pointerType: 'pen',
    buttons: 1,
    clientX: 240,
    clientY: 160,
    shiftKey: true,
  });
  preview.dispatch('pointerup', {
    pointerId: 1,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 240,
    clientY: 160,
    shiftKey: true,
  });

  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape?.type, 'square');
  assert.equal(layer.getStrokes()[0].color, '#2f5fd0');
  // Tool stays active after drawing
  assert.equal(layer.getTool().kind, 'shape');
  assert.equal(layer.getTool().shape, 'rectangle');

  // Escape cancels an in-progress shape drag without adding a stroke
  preview.dispatch('pointerdown', {
    pointerId: 2,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: 300,
    clientY: 300,
  });
  preview.dispatch('pointermove', {
    pointerId: 2,
    pointerType: 'mouse',
    buttons: 1,
    clientX: 400,
    clientY: 380,
  });
  assert.equal(doc.dispatchKeyDown({ key: 'Escape' }), true);
  preview.dispatch('pointerup', {
    pointerId: 2,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    clientX: 400,
    clientY: 380,
  });
  assert.equal(layer.getStrokes().length, 1);

  // Touch drag draws shape when not palm rejected (advance past palm rejection window via new layer)
  const { host: host2, scroller: scroller2 } = createMockDom();
  const layer2 = new InkLayer(host2, { scroller: scroller2 });
  const preview2 = host2.children.filter((c) => c.tagName === 'CANVAS')[1];
  layer2.setTool({ kind: 'shape', shape: 'ellipse', color: '#c8322d', width: 2.2 });
  preview2.dispatch('pointerdown', { pointerId: 20, pointerType: 'touch', clientX: 50, clientY: 50 });
  preview2.dispatch('pointermove', { pointerId: 20, pointerType: 'touch', clientX: 150, clientY: 130 });
  preview2.dispatch('pointerup', { pointerId: 20, pointerType: 'touch', clientX: 150, clientY: 130 });
  assert.equal(layer2.getStrokes().length, 1);
  assert.equal(layer2.getStrokes()[0].shape?.type, 'ellipse');
  layer2.destroy();

  // Taste B (buttons 2) still triggers lasso while shape tool is active
  preview.dispatch('pointerdown', {
    pointerId: 3,
    pointerType: 'pen',
    button: 2,
    buttons: 2,
    clientX: 80,
    clientY: 80,
  });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 2, clientX: 260, clientY: 80 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 2, clientX: 260, clientY: 260 });
  preview.dispatch('pointermove', { pointerId: 3, pointerType: 'pen', buttons: 2, clientX: 80, clientY: 260 });
  preview.dispatch('pointerup', { pointerId: 3, pointerType: 'pen', button: 2, buttons: 0, clientX: 80, clientY: 260 });
  assert.equal(layer.getSelection().length, 1);

  layer.clearSelection();
  // Pen eraser (buttons 32 / button 5) still erases while shape tool is active
  preview.dispatch('pointerdown', {
    pointerId: 4,
    pointerType: 'pen',
    button: 5,
    buttons: 32,
    clientX: 100,
    clientY: 100,
  });
  preview.dispatch('pointerup', {
    pointerId: 4,
    pointerType: 'pen',
    button: 5,
    buttons: 0,
    clientX: 100,
    clientY: 100,
  });
  assert.equal(layer.getStrokes().length, 0);

  layer.destroy();
});

test('InkLayer: freehand shape recognition, undo restores freehand, two-stroke arrow, and hold-to-shape', async () => {
  const { host, scroller } = createMockDom();
  const layer = new InkLayer(host, { scroller, recognizeShapes: true });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];
  assert.equal(layer.getShapeRecognition(), true);

  // Draw a freehand circle
  layer.setTool({ kind: 'pen', color: '#2e8b57', width: 3 });
  const cx = 250;
  const cy = 250;
  const r = 60;
  const pts = Array.from({ length: 37 }, (_, i) => {
    const a = (i / 36) * Math.PI * 2;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), pressure: 0.8 };
  });
  preview.dispatch('pointerdown', {
    pointerId: 1,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: pts[0].x,
    clientY: pts[0].y,
    pressure: pts[0].pressure,
  });
  for (let i = 1; i < pts.length - 1; i++) {
    preview.dispatch('pointermove', {
      pointerId: 1,
      pointerType: 'pen',
      buttons: 1,
      clientX: pts[i].x,
      clientY: pts[i].y,
      pressure: pts[i].pressure,
    });
  }
  preview.dispatch('pointerup', {
    pointerId: 1,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: pts[pts.length - 1].x,
    clientY: pts[pts.length - 1].y,
    pressure: 0.8,
  });

  assert.equal(layer.getStrokes().length, 1);
  const circleStroke = layer.getStrokes()[0];
  assert.equal(circleStroke.shape?.type, 'circle');
  assert.equal(circleStroke.color, '#2e8b57');
  assert.equal(circleStroke.width, 3);
  assert.equal(circleStroke.points[0].p, 0.5);

  // First undo brings back freehand stroke; second undo removes it
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape, undefined);
  assert.equal(layer.getStrokes()[0].points[0].p, 0.8);
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 0);
  assert.equal(layer.isDirty(), false);

  // Redo twice brings circle back
  assert.equal(layer.redo(), true);
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes()[0].shape?.type, 'circle');

  // Hold-to-shape works even with recognizeShapes = false
  layer.setShapeRecognition(false);
  preview.dispatch('pointerdown', {
    pointerId: 2,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 400,
    clientY: 100,
    pressure: 0.7,
  });
  preview.dispatch('pointermove', {
    pointerId: 2,
    pointerType: 'pen',
    buttons: 1,
    clientX: 540,
    clientY: 100,
    pressure: 0.7,
  });
  await new Promise((res) => setTimeout(res, 650));
  preview.dispatch('pointerup', {
    pointerId: 2,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 540,
    clientY: 100,
    pressure: 0.7,
  });

  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[1].shape?.type, 'line');
  // Undo brings back the freehand line
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes()[1].shape, undefined);

  // Two-stroke arrow: line + V-tip drawn shortly after with recognizeShapes = true
  layer.setShapeRecognition(true);
  preview.dispatch('pointerdown', {
    pointerId: 3,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 525,
    clientY: 85,
  });
  preview.dispatch('pointermove', {
    pointerId: 3,
    pointerType: 'pen',
    buttons: 1,
    clientX: 540,
    clientY: 100,
  });
  preview.dispatch('pointermove', {
    pointerId: 3,
    pointerType: 'pen',
    buttons: 1,
    clientX: 525,
    clientY: 115,
  });
  preview.dispatch('pointerup', {
    pointerId: 3,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 525,
    clientY: 115,
  });
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[1].shape?.type, 'arrow');

  // Single undo brings back BOTH the line and the V-tip; redo restores the arrow
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 3);
  assert.equal(layer.getStrokes()[1].shape, undefined);
  assert.equal(layer.getStrokes()[2].shape, undefined);
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[1].shape?.type, 'arrow');

  layer.destroy();
});

test('InkLayer: arrows on older lines (no time window), 3-stroke arrows, double arrows, undo, and handwriting negatives', () => {
  const { host, scroller } = createMockDom();
  const layer = new InkLayer(host, { scroller, recognizeShapes: true });
  const preview = host.children.filter((c) => c.tagName === 'CANVAS')[1];

  const drawPts = (id, pts) => {
    preview.dispatch('pointerdown', {
      pointerId: id,
      pointerType: 'pen',
      button: 0,
      buttons: 1,
      clientX: pts[0].x,
      clientY: pts[0].y,
      pressure: 0.05,
    });
    for (let i = 1; i < pts.length - 1; i++) {
      preview.dispatch('pointermove', {
        pointerId: id,
        pointerType: 'pen',
        buttons: 1,
        clientX: pts[i].x,
        clientY: pts[i].y,
        pressure: 0.05,
      });
    }
    const last = pts[pts.length - 1];
    preview.dispatch('pointerup', {
      pointerId: id,
      pointerType: 'pen',
      button: 0,
      buttons: 0,
      clientX: last.x,
      clientY: last.y,
      pressure: 0.05,
    });
  };

  // Pre-existing recognized line from earlier (no time window constraint)
  layer.setStrokes([
    {
      id: 'old-line',
      kind: 'pen',
      color: '#000000',
      width: 2.5,
      opacity: 1,
      points: [
        { x: 100, y: 200, p: 0.5, t: 0 },
        { x: 260, y: 200, p: 0.5, t: 0 },
      ],
      shape: { type: 'line', start: { x: 100, y: 200 }, end: { x: 260, y: 200 } },
    },
  ]);

  // Draw 3-stroke tip ("\" and "/") at right end of old-line (each barb > 24 px, so standalone = 'line')
  drawPts(1, [{ x: 238, y: 180 }, { x: 249, y: 190 }, { x: 260, y: 200 }]);
  assert.equal(layer.getStrokes().length, 2);
  drawPts(2, [{ x: 238, y: 220 }, { x: 249, y: 210 }, { x: 260, y: 200 }]);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape?.type, 'arrow');

  // Single undo restores all 3 previous strokes (old-line + barb1 + barb2)
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 3);
  assert.equal(layer.getStrokes()[0].shape?.type, 'line');
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape?.type, 'arrow');

  // Add second V-tip at the left end -> becomes double-arrow
  drawPts(3, [{ x: 118, y: 185 }, { x: 100, y: 200 }, { x: 118, y: 215 }]);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape?.type, 'double-arrow');

  // Single undo brings back the single arrow + V-tip
  assert.equal(layer.undo(), true);
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[0].shape?.type, 'arrow');
  assert.equal(layer.redo(), true);
  assert.equal(layer.getStrokes().length, 1);
  assert.equal(layer.getStrokes()[0].shape?.type, 'double-arrow');

  // Checkmark ✓ and 'v' above a separate underline must NOT become arrows
  drawPts(4, [{ x: 400, y: 200 }, { x: 480, y: 200 }, { x: 560, y: 200 }]);
  assert.equal(layer.getStrokes().length, 2);
  assert.equal(layer.getStrokes()[1].shape?.type, 'line');
  drawPts(5, [{ x: 530, y: 180 }, { x: 542, y: 194 }, { x: 570, y: 162 }]);
  drawPts(6, [{ x: 420, y: 170 }, { x: 432, y: 192 }, { x: 444, y: 170 }]);
  assert.equal(layer.getStrokes().length, 4);
  assert.equal(layer.getStrokes()[1].shape?.type, 'line');
  assert.equal(layer.getStrokes()[2].shape, undefined);
  assert.equal(layer.getStrokes()[3].shape, undefined);

  layer.destroy();
});

test('Zoom: Canvas-Auflösung (DPR * Zoom), sichtbarer Ausschnitt und Zeiger-Koordinatenumrechnung', () => {
  const { host, doc } = createMockDom();
  const scroller = doc.createElement('div');
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });
  const layer = new InkLayer(host, { scroller });

  // Bei 100 % und DPR 2: Backing-Canvas = cssW * 2
  const baseCanvasW = layer._mainCanvas.width;
  const baseCssW = layer._canvasCssW;
  assert.equal(baseCanvasW, baseCssW * 2);

  // Hineinzoomen auf 300 %: kleinere logische Kachel, aber DPR * 3 = 6x Backing-Auflösung
  layer.setZoom(3, { immediate: true });
  assert.equal(layer._canvasDpr, 6);
  assert.equal(layer._mainCanvas.width, Math.round(layer._canvasCssW * 6));

  // Herauszoomen auf 50 %: sichtbarer logischer Ausschnitt verdoppelt sich (800 / 0.5 = 1600)
  layer.setZoom(0.5, { immediate: true });
  assert.equal(layer._canvasDpr, 1); // dpr 2 * 0.5 = 1
  const vis = layer._getVisibleContentRect();
  assert.equal(vis.right, 1600);
  assert.equal(vis.bottom, 1200);

  // Zeigereingabe bei simuliertem CSS-Scale (getBoundingClientRect liefert 2× Größe)
  layer.setZoom(2, { immediate: true });
  const preview = layer._previewCanvas;
  preview.getBoundingClientRect = () => ({
    left: layer._canvasLeft * 2,
    top: layer._canvasTop * 2,
    width: layer._canvasCssW * 2,
    height: layer._canvasCssH * 2,
    right: (layer._canvasLeft + layer._canvasCssW) * 2,
    bottom: (layer._canvasTop + layer._canvasCssH) * 2,
  });
  preview.dispatch('pointerdown', { pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: 200, clientY: 160, pressure: 0.5 });
  preview.dispatch('pointerup', { pointerId: 1, pointerType: 'pen', button: 0, buttons: 0, clientX: 400, clientY: 320, pressure: 0.5 });
  const strokes = layer.getStrokes();
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].points[0].x, 100);
  assert.equal(strokes[0].points[0].y, 80);
  assert.equal(strokes[0].points[1].x, 200);
  assert.equal(strokes[0].points[1].y, 160);

  layer.destroy();
});

test('InkLayer: getContentBounds und onSizeChange wachsen mit, ohne Endlosschleife bei redraw', () => {
  const { host, scroller } = createMockDom();
  let sizeChanges = 0;
  const layer = new InkLayer(host, {
    scroller,
    onSizeChange: () => {
      sizeChanges++;
      host.clientWidth = Math.max(900, Math.ceil(layer.getContentBounds().width + 200));
      host.clientHeight = Math.max(1200, Math.ceil(layer.getContentBounds().height + 600));
      layer.redraw();
    },
  });

  assert.deepEqual(layer.getContentBounds(), { left: 0, top: 0, width: 0, height: 0 });
  assert.equal(sizeChanges, 0);

  // Vorhandene Striche unterhalb der Standardhöhe melden Größenänderung, ohne dirty zu markieren
  layer.setStrokes([
    { id: 'deep', kind: 'pen', color: '#000', width: 2, points: [{ x: 100, y: 1500, p: 0.5 }, { x: 850, y: 1800, p: 0.5 }] },
  ]);
  assert.equal(layer.isDirty(), false);
  assert.equal(sizeChanges, 1);
  assert.ok(layer.getContentBounds().width > 850 && layer.getContentBounds().height > 1800);
  assert.ok(host.clientHeight > 2400);

  // Zeichnen über die aktuelle logische Grenze hinaus löst weiteres Wachstum aus
  const pc = host.children[2];
  pc.dispatch('pointerdown', { pointerId: 1, pointerType: 'pen', clientX: 200, clientY: 2200, pressure: 0.5, buttons: 1 });
  pc.dispatch('pointermove', { pointerId: 1, pointerType: 'pen', clientX: 200, clientY: 2600, pressure: 0.5, buttons: 1 });
  pc.dispatch('pointerup', { pointerId: 1, pointerType: 'pen', clientX: 200, clientY: 2600, pressure: 0.5, buttons: 0 });
  assert.ok(sizeChanges >= 2);
  assert.ok(layer.getContentBounds().height > 2600);

  // Rückgängig schrumpft Inhaltsgrenze wieder sauber
  assert.equal(layer.undo(), true);
  assert.ok(layer.getContentBounds().height < 2000);

  layer.destroy();
});
