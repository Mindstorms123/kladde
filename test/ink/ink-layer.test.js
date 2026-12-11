import test from 'node:test';
import assert from 'node:assert/strict';
import { InkLayer } from '../../src/renderer/ink/ink-layer.js';

function createMockDom() {
  function makeCtx() {
    return {
      globalAlpha: 1,
      fillStyle: '#000',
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

  const doc = {
    defaultView: win,
    documentElement: null,
    body: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
  };

  const scroller = new MockElement('div', doc);
  const host = new MockElement('div', doc);
  scroller.appendChild(host);
  return { host, scroller, win };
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
