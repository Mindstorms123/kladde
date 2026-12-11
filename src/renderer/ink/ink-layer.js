import { drawStrokes, hitTest, strokesBounds } from './render.js';

const MIN_LOGICAL_WIDTH = 2000;
const MIN_LOGICAL_HEIGHT = 3000;
const MAX_CANVAS_PX = 16384;
const VIEWPORT_BUFFER_CSS = 384;
const EDGE_MARGIN_CSS = 96;
const PALM_REJECTION_MS = 600;
const ERASER_RADIUS_PX = 8;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function clonePoint(pt) {
  return { x: pt.x, y: pt.y, p: pt.p ?? 0.5, t: pt.t ?? 0 };
}

function cloneStroke(stroke) {
  const copy = {
    id: stroke.id,
    kind: stroke.kind === 'highlighter' ? 'highlighter' : 'pen',
    color: stroke.color || '#000000',
    width: Number.isFinite(stroke.width) ? stroke.width : 2,
    opacity: Number.isFinite(stroke.opacity)
      ? stroke.opacity
      : stroke.kind === 'highlighter'
        ? 0.35
        : 1,
    points: Array.isArray(stroke.points) ? stroke.points.map(clonePoint) : [],
  };
  if (stroke.source !== undefined) copy.source = stroke.source;
  if (stroke.groupId !== undefined) copy.groupId = stroke.groupId;
  return copy;
}

function buildCursorCss(tool, forceEraser = false) {
  const kind = forceEraser ? 'eraser' : tool.kind;
  const size = 32;
  const half = size / 2;

  let svg;
  if (kind === 'eraser') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<circle cx="${half}" cy="${half}" r="8" fill="none" stroke="#ffffff" stroke-width="3"/>` +
      `<circle cx="${half}" cy="${half}" r="8" fill="none" stroke="#222222" stroke-width="1.5"/>` +
      `</svg>`;
  } else if (kind === 'highlighter') {
    const r = clamp((tool.width || 12) / 2, 4, 12);
    const color = tool.color || '#ffe600';
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<rect x="${half - r}" y="${half - r}" width="${r * 2}" height="${r * 2}" rx="2" fill="${color}" fill-opacity="0.55" stroke="#222222" stroke-width="1"/>` +
      `</svg>`;
  } else {
    const r = clamp((tool.width || 2) / 2, 2.5, 11);
    const color = tool.color || '#000000';
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<circle cx="${half}" cy="${half}" r="${r + 1}" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.9"/>` +
      `<circle cx="${half}" cy="${half}" r="${r}" fill="${color}" stroke="#000000" stroke-width="0.6" stroke-opacity="0.35"/>` +
      `</svg>`;
  }

  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${half} ${half}, crosshair`;
}

function rectsOverlap(a, b) {
  return (
    a.left <= b.left + b.width &&
    a.left + a.width >= b.left &&
    a.top <= b.top + b.height &&
    a.top + a.height >= b.top
  );
}

/**
 * Interactive ink canvas overlay supporting pen, mouse, touch scroll + palm rejection,
 * eraser gestures, undo/redo, and high-DPI / large-page viewport tiling.
 */
// Radieren mit dem Stift: Radier-Ende (buttons 32 / button 5) oder Seitentaste(n),
// die unter Linux je nach Treiber als rechte (2) oder mittlere (4) Taste ankommen. Maus bleibt unberührt.
const PEN_ERASE_BUTTONS = 32 | 2 | 4;
function penEraseHeld(e) {
  if (e.pointerType !== 'pen') return (e.buttons & 32) !== 0;
  return (e.buttons & PEN_ERASE_BUTTONS) !== 0 || e.button === 5 || e.button === 2 || e.button === 1;
}
function penEraseHover(e) {
  return e.pointerType === 'pen' ? (e.buttons & PEN_ERASE_BUTTONS) !== 0 : (e.buttons & 32) !== 0;
}

export class InkLayer {
  /**
   * @param {HTMLElement} host - Page element (position: relative).
   * @param {{ scroller?: HTMLElement, onChange?: (delta: { added: Array<object>, removed: Array<object> }) => void }} [options]
   */
  constructor(host, { scroller = host, onChange = () => {} } = {}) {
    if (!host) throw new Error('InkLayer requires a host element');

    this._host = host;
    this._scroller = scroller || host;
    this._onChange = typeof onChange === 'function' ? onChange : () => {};
    this._destroyed = false;

    const doc = host.ownerDocument;
    const win = doc.defaultView || globalThis;
    this._doc = doc;
    this._win = win;

    // Ensure host establishes positioning context
    const computedPos = win.getComputedStyle ? win.getComputedStyle(host).position : host.style.position;
    this._restoredPosition = null;
    if (!computedPos || computedPos === 'static') {
      this._restoredPosition = host.style.position;
      host.style.position = 'relative';
    }

    this._baseHostW = Math.max(MIN_LOGICAL_WIDTH, host.scrollWidth || 0);
    this._baseHostH = Math.max(MIN_LOGICAL_HEIGHT, host.scrollHeight || 0);
    this._logicalW = this._baseHostW;
    this._logicalH = this._baseHostH;

    // Elements
    this._sizer = doc.createElement('div');
    this._sizer.setAttribute('aria-hidden', 'true');
    Object.assign(this._sizer.style, {
      position: 'absolute',
      top: '0px',
      left: '0px',
      width: `${this._logicalW}px`,
      height: `${this._logicalH}px`,
      pointerEvents: 'none',
      visibility: 'hidden',
      zIndex: '0',
    });

    this._mainCanvas = doc.createElement('canvas');
    Object.assign(this._mainCanvas.style, {
      position: 'absolute',
      top: '0px',
      left: '0px',
      pointerEvents: 'none',
      userSelect: 'none',
      zIndex: '10',
    });

    this._previewCanvas = doc.createElement('canvas');
    Object.assign(this._previewCanvas.style, {
      position: 'absolute',
      top: '0px',
      left: '0px',
      pointerEvents: 'auto',
      touchAction: 'none',
      userSelect: 'none',
      zIndex: '11',
    });

    host.appendChild(this._sizer);
    host.appendChild(this._mainCanvas);
    host.appendChild(this._previewCanvas);

    this._mainCtx = this._mainCanvas.getContext('2d');
    this._previewCtx = this._previewCanvas.getContext('2d');

    // State
    this._enabled = true;
    this._tool = { kind: 'pen', color: '#000000', width: 2.5 };
    this._strokes = [];
    this._strokeBoundsCache = new WeakMap();
    this._undoStack = [];
    this._redoStack = [];
    this._currentToken = Symbol('state');
    this._savedToken = this._currentToken;

    // Active canvas viewport placement
    this._canvasLeft = 0;
    this._canvasTop = 0;
    this._canvasCssW = 0;
    this._canvasCssH = 0;
    this._canvasDpr = 0;

    // Active drawing / erasing state
    this._activePointerId = null;
    this._activeMode = null; // 'draw' | 'erase'
    this._activeStroke = null;
    this._prevPreviewBounds = null;
    this._erasedInGesture = [];
    this._lastErasePos = null;

    // Palm rejection & touch scrolling
    this._penInProximity = false;
    this._lastPenTime = -Infinity;
    this._hoverEraserActive = false;
    this._activeTouches = new Map();
    this._touchScrolling = false;
    this._touchScrollPointerId = null;
    this._lastTouchX = 0;
    this._lastTouchY = 0;
    this._lastTouchT = 0;
    this._touchVx = 0;
    this._touchVy = 0;
    this._inertiaRaf = null;

    this._updateCursor();
    this._bindEvents();
    this.redraw();
  }

  _bindEvents() {
    const pc = this._previewCanvas;
    this._onPointerDown = (e) => this._handlePointerDown(e);
    this._onPointerMove = (e) => this._handlePointerMove(e);
    this._onPointerUp = (e) => this._handlePointerUpOrCancel(e, false);
    this._onPointerCancel = (e) => this._handlePointerUpOrCancel(e, true);
    this._onPointerEnter = (e) => this._handlePenProximity(e, true);
    this._onPointerLeave = (e) => this._handlePenProximity(e, false);
    // Seitentaste des Stifts löst sonst ein Kontextmenü aus
    this._onContextMenu = (e) => {
      if (this._activeMode || performance.now() - this._lastPenTime < 800) e.preventDefault();
    };
    this._onScroll = () => this._handleScroll();
    this._onResize = () => this.redraw();

    pc.addEventListener('pointerdown', this._onPointerDown);
    pc.addEventListener('pointermove', this._onPointerMove);
    pc.addEventListener('pointerup', this._onPointerUp);
    pc.addEventListener('pointercancel', this._onPointerCancel);
    pc.addEventListener('pointerenter', this._onPointerEnter);
    pc.addEventListener('pointerover', this._onPointerEnter);
    pc.addEventListener('pointerleave', this._onPointerLeave);
    pc.addEventListener('pointerout', this._onPointerLeave);
    pc.addEventListener('contextmenu', this._onContextMenu);

    this._scroller.addEventListener('scroll', this._onScroll, { passive: true });
    if (this._scroller !== this._win) {
      this._win.addEventListener('scroll', this._onScroll, { passive: true });
    }
    this._win.addEventListener('resize', this._onResize, { passive: true });

    if (typeof this._win.ResizeObserver === 'function') {
      this._resizeObserver = new this._win.ResizeObserver(() => {
        if (!this._destroyed) this.redraw();
      });
      this._resizeObserver.observe(this._host);
      if (this._scroller !== this._host && this._scroller instanceof this._win.Element) {
        this._resizeObserver.observe(this._scroller);
      }
    }
  }

  setEnabled(on) {
    if (this._destroyed) return;
    const next = Boolean(on);
    if (this._enabled === next) return;
    this._enabled = next;

    if (!next) {
      this._cancelActiveInteractions(true);
      this._mainCanvas.style.pointerEvents = 'none';
      this._previewCanvas.style.pointerEvents = 'none';
    } else {
      this._mainCanvas.style.pointerEvents = 'none';
      this._previewCanvas.style.pointerEvents = 'auto';
      this._updateCursor();
    }
  }

  setTool(tool) {
    if (!tool || typeof tool !== 'object') return;
    const kind =
      tool.kind === 'highlighter' || tool.kind === 'eraser' || tool.kind === 'pen'
        ? tool.kind
        : this._tool.kind;
    const color = typeof tool.color === 'string' && tool.color ? tool.color : this._tool.color;
    const width = Number.isFinite(tool.width) && tool.width > 0 ? tool.width : this._tool.width;
    this._tool = { kind, color, width };
    this._updateCursor();
  }

  getTool() {
    return { ...this._tool };
  }

  setStrokes(strokes) {
    if (this._destroyed) return;
    this._cancelActiveInteractions();
    this._strokes = Array.isArray(strokes) ? strokes.map(cloneStroke) : [];
    this._strokeBoundsCache = new WeakMap();
    this._undoStack = [];
    this._redoStack = [];
    this._currentToken = Symbol('state');
    this._savedToken = this._currentToken;
    this._recomputeLogicalSize();
    this.redraw();
  }

  getStrokes() {
    return this._strokes.map(cloneStroke);
  }

  canUndo() {
    return this._undoStack.length > 0;
  }

  canRedo() {
    return this._redoStack.length > 0;
  }

  undo() {
    if (this._destroyed || this._undoStack.length === 0) return false;
    this._cancelActiveInteractions();
    const entry = this._undoStack.pop();
    this._redoStack.push({
      ...entry,
      stateToken: this._currentToken,
    });
    this._currentToken = entry.prevToken;

    let added = [];
    let removed = [];
    if (entry.type === 'add') {
      const ids = new Set(entry.strokes.map((s) => s.id));
      removed = this._strokes.filter((s) => ids.has(s.id)).map(cloneStroke);
      this._strokes = this._strokes.filter((s) => !ids.has(s.id));
    } else if (entry.type === 'erase') {
      // Restore erased strokes in exact reverse removal order
      for (let i = entry.items.length - 1; i >= 0; i--) {
        const { index, stroke } = entry.items[i];
        const copy = cloneStroke(stroke);
        const pos = clamp(index, 0, this._strokes.length);
        this._strokes.splice(pos, 0, copy);
        added.push(cloneStroke(copy));
      }
    }

    this._recomputeLogicalSize();
    this.redraw();
    this._onChange({ added, removed });
    return true;
  }

  redo() {
    if (this._destroyed || this._redoStack.length === 0) return false;
    this._cancelActiveInteractions();
    const entry = this._redoStack.pop();
    this._undoStack.push({
      type: entry.type,
      strokes: entry.strokes,
      items: entry.items,
      prevToken: this._currentToken,
    });
    this._currentToken = entry.stateToken;

    let added = [];
    let removed = [];
    if (entry.type === 'add') {
      for (const s of entry.strokes) {
        const copy = cloneStroke(s);
        this._strokes.push(copy);
        added.push(cloneStroke(copy));
      }
    } else if (entry.type === 'erase') {
      const ids = new Set(entry.items.map((it) => it.stroke.id));
      removed = this._strokes.filter((s) => ids.has(s.id)).map(cloneStroke);
      this._strokes = this._strokes.filter((s) => !ids.has(s.id));
    }

    this._recomputeLogicalSize();
    this.redraw();
    this._onChange({ added, removed });
    return true;
  }

  isDirty() {
    return this._currentToken !== this._savedToken;
  }

  markSaved() {
    this._savedToken = this._currentToken;
  }

  redraw() {
    if (this._destroyed) return;
    this._syncCanvasGeometry(true);
    this._renderMainCanvas();
    if (this._activeStroke) {
      this._renderFullPreview();
    }
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._cancelActiveInteractions();

    const pc = this._previewCanvas;
    pc.removeEventListener('pointerdown', this._onPointerDown);
    pc.removeEventListener('pointermove', this._onPointerMove);
    pc.removeEventListener('pointerup', this._onPointerUp);
    pc.removeEventListener('pointercancel', this._onPointerCancel);
    pc.removeEventListener('pointerenter', this._onPointerEnter);
    pc.removeEventListener('pointerover', this._onPointerEnter);
    pc.removeEventListener('pointerleave', this._onPointerLeave);
    pc.removeEventListener('pointerout', this._onPointerLeave);
    pc.removeEventListener('contextmenu', this._onContextMenu);

    this._scroller.removeEventListener('scroll', this._onScroll);
    if (this._scroller !== this._win) {
      this._win.removeEventListener('scroll', this._onScroll);
    }
    this._win.removeEventListener('resize', this._onResize);

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this._sizer.remove();
    this._mainCanvas.remove();
    this._previewCanvas.remove();

    if (this._restoredPosition !== null) {
      this._host.style.position = this._restoredPosition;
    }
  }

  _updateCursor(forceEraser = this._hoverEraserActive) {
    if (!this._previewCanvas) return;
    this._previewCanvas.style.cursor = buildCursorCss(this._tool, forceEraser);
  }

  _getStrokeBounds(stroke) {
    let b = this._strokeBoundsCache.get(stroke);
    if (!b) {
      b = strokesBounds([stroke], 4);
      this._strokeBoundsCache.set(stroke, b);
    }
    return b;
  }

  _recomputeLogicalSize() {
    let maxRight = 0;
    let maxBottom = 0;
    for (const s of this._strokes) {
      const b = this._getStrokeBounds(s);
      if (b.left + b.width > maxRight) maxRight = b.left + b.width;
      if (b.top + b.height > maxBottom) maxBottom = b.top + b.height;
    }

    this._logicalW = Math.max(MIN_LOGICAL_WIDTH, this._baseHostW, Math.ceil(maxRight + 300));
    this._logicalH = Math.max(MIN_LOGICAL_HEIGHT, this._baseHostH, Math.ceil(maxBottom + 300));
    this._sizer.style.width = `${this._logicalW}px`;
    this._sizer.style.height = `${this._logicalH}px`;
  }

  _growLogicalSizeForPoint(x, y) {
    const pad = 350;
    let changed = false;
    if (x + 150 > this._logicalW) {
      this._logicalW = Math.ceil(x + pad);
      this._sizer.style.width = `${this._logicalW}px`;
      changed = true;
    }
    if (y + 150 > this._logicalH) {
      this._logicalH = Math.ceil(y + pad);
      this._sizer.style.height = `${this._logicalH}px`;
      changed = true;
    }
    if (changed) {
      const rightEdge = this._canvasLeft + this._canvasCssW;
      const bottomEdge = this._canvasTop + this._canvasCssH;
      if (x > rightEdge - 64 || y > bottomEdge - 64) {
        this._syncCanvasGeometry(true);
        this._renderMainCanvas();
        if (this._activeStroke) this._renderFullPreview();
      }
    }
  }

  _getVisibleContentRect() {
    const hostRect = this._host.getBoundingClientRect();
    const isRootScroller =
      this._scroller === this._doc.documentElement || this._scroller === this._doc.body;
    const scrollerRect = isRootScroller
      ? {
          left: 0,
          top: 0,
          right: this._win.innerWidth,
          bottom: this._win.innerHeight,
          width: this._win.innerWidth,
          height: this._win.innerHeight,
        }
      : this._scroller.getBoundingClientRect();

    if (hostRect.width === 0 && hostRect.height === 0 && scrollerRect.width === 0) {
      return { left: 0, top: 0, right: this._logicalW, bottom: this._logicalH };
    }

    const originX = hostRect.left + (this._host.clientLeft || 0) - (this._host.scrollLeft || 0);
    const originY = hostRect.top + (this._host.clientTop || 0) - (this._host.scrollTop || 0);

    const visLeft = clamp(scrollerRect.left - originX, 0, this._logicalW);
    const visTop = clamp(scrollerRect.top - originY, 0, this._logicalH);
    const visRight = clamp(scrollerRect.right - originX, visLeft, this._logicalW);
    const visBottom = clamp(scrollerRect.bottom - originY, visTop, this._logicalH);

    return { left: visLeft, top: visTop, right: visRight, bottom: visBottom };
  }

  _syncCanvasGeometry(force = false) {
    const dpr = Math.max(1, this._win.devicePixelRatio || 1);
    const vis = this._getVisibleContentRect();
    const maxCssDim = Math.floor(MAX_CANVAS_PX / dpr);

    if (!force && dpr === this._canvasDpr && this._canvasCssW > 0 && this._canvasCssH > 0) {
      const needLeft = vis.left < this._canvasLeft + EDGE_MARGIN_CSS && this._canvasLeft > 0;
      const needTop = vis.top < this._canvasTop + EDGE_MARGIN_CSS && this._canvasTop > 0;
      const needRight =
        vis.right > this._canvasLeft + this._canvasCssW - EDGE_MARGIN_CSS &&
        this._canvasLeft + this._canvasCssW < this._logicalW;
      const needBottom =
        vis.bottom > this._canvasTop + this._canvasCssH - EDGE_MARGIN_CSS &&
        this._canvasTop + this._canvasCssH < this._logicalH;
      if (!needLeft && !needTop && !needRight && !needBottom) {
        return false;
      }
    }

    let left = Math.max(0, Math.floor(vis.left - VIEWPORT_BUFFER_CSS));
    let top = Math.max(0, Math.floor(vis.top - VIEWPORT_BUFFER_CSS));
    let right = Math.min(this._logicalW, Math.ceil(vis.right + VIEWPORT_BUFFER_CSS));
    let bottom = Math.min(this._logicalH, Math.ceil(vis.bottom + VIEWPORT_BUFFER_CSS));

    let cssW = Math.max(1, right - left);
    let cssH = Math.max(1, bottom - top);

    if (cssW > maxCssDim) {
      const center = (vis.left + vis.right) / 2;
      left = Math.max(0, Math.min(this._logicalW - maxCssDim, Math.floor(center - maxCssDim / 2)));
      cssW = maxCssDim;
    }
    if (cssH > maxCssDim) {
      const center = (vis.top + vis.bottom) / 2;
      top = Math.max(0, Math.min(this._logicalH - maxCssDim, Math.floor(center - maxCssDim / 2)));
      cssH = maxCssDim;
    }

    const pixelW = Math.min(MAX_CANVAS_PX, Math.max(1, Math.round(cssW * dpr)));
    const pixelH = Math.min(MAX_CANVAS_PX, Math.max(1, Math.round(cssH * dpr)));

    const sameRect =
      left === this._canvasLeft &&
      top === this._canvasTop &&
      cssW === this._canvasCssW &&
      cssH === this._canvasCssH &&
      dpr === this._canvasDpr &&
      this._mainCanvas.width === pixelW &&
      this._mainCanvas.height === pixelH;

    if (sameRect) return false;

    this._canvasLeft = left;
    this._canvasTop = top;
    this._canvasCssW = cssW;
    this._canvasCssH = cssH;
    this._canvasDpr = dpr;

    for (const canvas of [this._mainCanvas, this._previewCanvas]) {
      canvas.style.left = `${left}px`;
      canvas.style.top = `${top}px`;
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    return true;
  }

  _renderMainCanvas() {
    const ctx = this._mainCtx;
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._mainCanvas.width, this._mainCanvas.height);

    if (this._strokes.length === 0) return;

    const viewBox = {
      left: this._canvasLeft,
      top: this._canvasTop,
      width: this._canvasCssW,
      height: this._canvasCssH,
    };

    const visible = [];
    for (const s of this._strokes) {
      if (rectsOverlap(this._getStrokeBounds(s), viewBox)) {
        visible.push(s);
      }
    }

    if (visible.length > 0) {
      drawStrokes(ctx, visible, {
        offsetX: this._canvasLeft,
        offsetY: this._canvasTop,
        scale: this._canvasDpr,
      });
    }
  }

  _clearPreviewCanvas() {
    const ctx = this._previewCtx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    this._prevPreviewBounds = null;
  }

  _renderFullPreview() {
    const ctx = this._previewCtx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    if (!this._activeStroke) return;

    drawStrokes(ctx, [this._activeStroke], {
      offsetX: this._canvasLeft,
      offsetY: this._canvasTop,
      scale: this._canvasDpr,
    });
    this._prevPreviewBounds = strokesBounds([this._activeStroke], 6);
  }

  _renderIncrementalPreview() {
    const ctx = this._previewCtx;
    if (!ctx || !this._activeStroke) return;

    const currBounds = strokesBounds([this._activeStroke], 6);
    const prev = this._prevPreviewBounds;

    let dirtyLeft = currBounds.left;
    let dirtyTop = currBounds.top;
    let dirtyRight = currBounds.left + currBounds.width;
    let dirtyBottom = currBounds.top + currBounds.height;

    if (prev) {
      dirtyLeft = Math.min(dirtyLeft, prev.left);
      dirtyTop = Math.min(dirtyTop, prev.top);
      dirtyRight = Math.max(dirtyRight, prev.left + prev.width);
      dirtyBottom = Math.max(dirtyBottom, prev.top + prev.height);
    }

    const dpr = this._canvasDpr || 1;
    const clearX = Math.max(0, Math.floor((dirtyLeft - this._canvasLeft) * dpr) - 2);
    const clearY = Math.max(0, Math.floor((dirtyTop - this._canvasTop) * dpr) - 2);
    const clearR = Math.min(
      this._previewCanvas.width,
      Math.ceil((dirtyRight - this._canvasLeft) * dpr) + 2,
    );
    const clearB = Math.min(
      this._previewCanvas.height,
      Math.ceil((dirtyBottom - this._canvasTop) * dpr) + 2,
    );

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (clearR > clearX && clearB > clearY) {
      ctx.clearRect(clearX, clearY, clearR - clearX, clearB - clearY);
      ctx.beginPath();
      ctx.rect(clearX, clearY, clearR - clearX, clearB - clearY);
      ctx.clip();
    }
    drawStrokes(ctx, [this._activeStroke], {
      offsetX: this._canvasLeft,
      offsetY: this._canvasTop,
      scale: dpr,
    });
    ctx.restore();

    this._prevPreviewBounds = currBounds;
  }

  _handleScroll() {
    if (this._destroyed) return;
    if (this._syncCanvasGeometry(false)) {
      this._renderMainCanvas();
      if (this._activeStroke) {
        this._renderFullPreview();
      }
    }
  }

  _isPalmRejected() {
    if (this._penInProximity) return true;
    return performance.now() - this._lastPenTime < PALM_REJECTION_MS;
  }

  _handlePenProximity(e, entering) {
    if (e.pointerType !== 'pen') return;
    this._lastPenTime = performance.now();
    this._penInProximity = entering;
    if (entering) {
      this._stopTouchScrolling();
      const eraseBtn = penEraseHover(e);
      if (eraseBtn !== this._hoverEraserActive) {
        this._hoverEraserActive = eraseBtn;
        this._updateCursor();
      }
    } else if (this._hoverEraserActive) {
      this._hoverEraserActive = false;
      this._updateCursor();
    }
  }

  _eventToPoint(e) {
    const rect = this._previewCanvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? this._canvasCssW / rect.width : 1;
    const scaleY = rect.height > 0 ? this._canvasCssH / rect.height : 1;
    const x = (e.clientX - rect.left) * scaleX + this._canvasLeft;
    const y = (e.clientY - rect.top) * scaleY + this._canvasTop;
    const p =
      e.pointerType === 'mouse'
        ? 0.5
        : clamp(Number.isFinite(e.pressure) ? e.pressure : 0.5, 0, 1);
    const t = Math.round(e.timeStamp || performance.now());
    return { x, y, p, t };
  }

  _stopInertia() {
    if (this._inertiaRaf !== null) {
      this._win.cancelAnimationFrame(this._inertiaRaf);
      this._inertiaRaf = null;
    }
  }

  _stopTouchScrolling() {
    this._stopInertia();
    this._touchScrolling = false;
    this._touchScrollPointerId = null;
    this._activeTouches.clear();
  }

  _startTouchInertia() {
    this._stopInertia();
    let vx = this._touchVx;
    let vy = this._touchVy;
    let lastT = performance.now();

    const step = (now) => {
      if (this._destroyed || this._touchScrolling || this._isPalmRejected()) {
        this._inertiaRaf = null;
        return;
      }
      const dt = Math.min(32, Math.max(1, now - lastT));
      lastT = now;

      this._scroller.scrollLeft += vx * dt;
      this._scroller.scrollTop += vy * dt;

      const decay = Math.pow(0.93, dt / 16);
      vx *= decay;
      vy *= decay;

      if (Math.hypot(vx, vy) < 0.03) {
        this._inertiaRaf = null;
        return;
      }
      this._inertiaRaf = this._win.requestAnimationFrame(step);
    };

    this._inertiaRaf = this._win.requestAnimationFrame(step);
  }

  _handlePointerDown(e) {
    if (this._destroyed || !this._enabled) return;

    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      this._penInProximity = true;
      this._stopTouchScrolling();
    }

    if (e.pointerType === 'touch') {
      if (this._isPalmRejected()) return;
      this._stopInertia();
      this._activeTouches.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

      if (this._activeTouches.size === 1) {
        this._touchScrolling = true;
        this._touchScrollPointerId = e.pointerId;
        this._lastTouchX = e.clientX;
        this._lastTouchY = e.clientY;
        this._lastTouchT = performance.now();
        this._touchVx = 0;
        this._touchVy = 0;
        try {
          this._previewCanvas.setPointerCapture(e.pointerId);
        } catch {}
      } else {
        // Two or more fingers: ignore scrolling
        this._touchScrolling = false;
        this._touchScrollPointerId = null;
      }
      return;
    }

    if (e.pointerType !== 'pen' && e.pointerType !== 'mouse') return;
    if (this._activePointerId !== null) return;

    const isEraser =
      this._tool.kind === 'eraser' || penEraseHeld(e);
    if (!isEraser && e.button !== 0 && (e.buttons & 1) === 0) return;

    e.preventDefault();
    this._activePointerId = e.pointerId;
    try {
      this._previewCanvas.setPointerCapture(e.pointerId);
    } catch {}

    const pt = this._eventToPoint(e);

    if (isEraser) {
      this._activeMode = 'erase';
      this._erasedInGesture = [];
      this._lastErasePos = { x: pt.x, y: pt.y };
      this._hoverEraserActive = true;
      this._updateCursor(true);
      this._eraseAtPoint(pt.x, pt.y);
      return;
    }

    this._activeMode = 'draw';
    const isHighlighter = this._tool.kind === 'highlighter';
    this._activeStroke = {
      id: globalThis.crypto.randomUUID(),
      kind: isHighlighter ? 'highlighter' : 'pen',
      color: this._tool.color || '#000000',
      width: this._tool.width || 2,
      opacity: isHighlighter ? 0.35 : 1,
      points: [pt],
      source: 'local',
    };
    this._growLogicalSizeForPoint(pt.x, pt.y);
    this._renderIncrementalPreview();
  }

  _handlePointerMove(e) {
    if (this._destroyed || !this._enabled) return;

    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      this._penInProximity = true;
      this._stopTouchScrolling();
      const eraseBtn = penEraseHover(e);
      if (eraseBtn !== this._hoverEraserActive && this._activeMode !== 'erase') {
        this._hoverEraserActive = eraseBtn;
        this._updateCursor();
      }
    }

    if (e.pointerType === 'touch') {
      if (this._isPalmRejected()) {
        this._stopTouchScrolling();
        return;
      }
      if (
        this._touchScrolling &&
        this._activeTouches.size === 1 &&
        e.pointerId === this._touchScrollPointerId
      ) {
        const dx = this._lastTouchX - e.clientX;
        const dy = this._lastTouchY - e.clientY;
        const now = performance.now();
        const dt = Math.max(1, now - this._lastTouchT);

        this._scroller.scrollLeft += dx;
        this._scroller.scrollTop += dy;

        this._touchVx = this._touchVx * 0.55 + (dx / dt) * 0.45;
        this._touchVy = this._touchVy * 0.55 + (dy / dt) * 0.45;
        this._lastTouchX = e.clientX;
        this._lastTouchY = e.clientY;
        this._lastTouchT = now;
      }
      return;
    }

    if (e.pointerId !== this._activePointerId || !this._activeMode) return;

    const coalesced =
      typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    const events = coalesced && coalesced.length > 0 ? coalesced : [e];

    if (this._activeMode === 'erase') {
      for (const ev of events) {
        const pt = this._eventToPoint(ev);
        this._eraseAlongSegment(this._lastErasePos, pt);
        this._lastErasePos = { x: pt.x, y: pt.y };
      }
      return;
    }

    if (this._activeMode === 'draw' && this._activeStroke) {
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const ev of events) {
        const pt = this._eventToPoint(ev);
        this._activeStroke.points.push(pt);
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
      if (Number.isFinite(maxX)) {
        this._growLogicalSizeForPoint(maxX, maxY);
      }
      this._renderIncrementalPreview();
    }
  }

  _handlePointerUpOrCancel(e, isCancel) {
    if (this._destroyed) return;

    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      if (isCancel) this._penInProximity = false;
      const eraseBtn = !isCancel && penEraseHover(e);
      if (eraseBtn !== this._hoverEraserActive) {
        this._hoverEraserActive = eraseBtn;
        this._updateCursor();
      }
    }

    if (e.pointerType === 'touch') {
      this._activeTouches.delete(e.pointerId);
      try {
        if (this._previewCanvas.hasPointerCapture?.(e.pointerId)) {
          this._previewCanvas.releasePointerCapture(e.pointerId);
        }
      } catch {}

      if (this._touchScrolling && e.pointerId === this._touchScrollPointerId) {
        this._touchScrolling = false;
        this._touchScrollPointerId = null;
        if (
          !isCancel &&
          !this._isPalmRejected() &&
          performance.now() - this._lastTouchT < 80 &&
          Math.hypot(this._touchVx, this._touchVy) > 0.12
        ) {
          this._startTouchInertia();
        }
      }
      return;
    }

    if (e.pointerId !== this._activePointerId) return;

    try {
      if (this._previewCanvas.hasPointerCapture?.(e.pointerId)) {
        this._previewCanvas.releasePointerCapture(e.pointerId);
      }
    } catch {}

    const mode = this._activeMode;
    this._activePointerId = null;
    this._activeMode = null;

    if (mode === 'erase') {
      if (!isCancel) {
        const pt = this._eventToPoint(e);
        this._eraseAlongSegment(this._lastErasePos, pt);
      }
      this._lastErasePos = null;
      const erased = this._erasedInGesture;
      this._erasedInGesture = [];
      this._hoverEraserActive = false;
      this._updateCursor();

      if (erased.length > 0) {
        const prevToken = this._currentToken;
        this._currentToken = Symbol('state');
        this._undoStack.push({
          type: 'erase',
          items: erased,
          strokes: erased.map((it) => it.stroke),
          prevToken,
        });
        this._redoStack = [];
        this._recomputeLogicalSize();
        const removed = erased.map((it) => cloneStroke(it.stroke));
        this._onChange({ added: [], removed });
      }
      return;
    }

    if (mode === 'draw') {
      const stroke = this._activeStroke;
      this._activeStroke = null;
      this._clearPreviewCanvas();

      if (!isCancel && stroke && stroke.points.length > 0) {
        const pt = this._eventToPoint(e);
        const last = stroke.points[stroke.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.5) {
          stroke.points.push(pt);
          this._growLogicalSizeForPoint(pt.x, pt.y);
        }

        const prevToken = this._currentToken;
        this._currentToken = Symbol('state');
        this._strokes.push(stroke);
        this._undoStack.push({
          type: 'add',
          strokes: [cloneStroke(stroke)],
          prevToken,
        });
        this._redoStack = [];
        this._recomputeLogicalSize();
        this._renderMainCanvas();
        this._onChange({ added: [cloneStroke(stroke)], removed: [] });
      }
    }
  }

  _cancelActiveInteractions(commitErase = false) {
    if (this._activePointerId !== null) {
      try {
        if (this._previewCanvas.hasPointerCapture?.(this._activePointerId)) {
          this._previewCanvas.releasePointerCapture(this._activePointerId);
        }
      } catch {}
    }

    let committedRemoved = null;
    if (commitErase && this._activeMode === 'erase' && this._erasedInGesture.length > 0) {
      const erased = this._erasedInGesture;
      const prevToken = this._currentToken;
      this._currentToken = Symbol('state');
      this._undoStack.push({
        type: 'erase',
        items: erased,
        strokes: erased.map((it) => it.stroke),
        prevToken,
      });
      this._redoStack = [];
      committedRemoved = erased.map((it) => cloneStroke(it.stroke));
    }

    this._activePointerId = null;
    this._activeMode = null;
    this._activeStroke = null;
    this._erasedInGesture = [];
    this._lastErasePos = null;
    this._clearPreviewCanvas();
    this._stopTouchScrolling();

    if (committedRemoved) {
      this._recomputeLogicalSize();
      this._onChange({ added: [], removed: committedRemoved });
    }
  }

  _eraseAlongSegment(fromPos, toPos) {
    if (!fromPos) {
      this._eraseAtPoint(toPos.x, toPos.y);
      return;
    }
    const dist = Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y);
    const stepSize = Math.max(2, ERASER_RADIUS_PX * 0.5);
    const steps = Math.max(1, Math.ceil(dist / stepSize));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this._eraseAtPoint(
        fromPos.x + (toPos.x - fromPos.x) * t,
        fromPos.y + (toPos.y - fromPos.y) * t,
      );
    }
  }

  _eraseAtPoint(x, y) {
    if (this._strokes.length === 0) return;
    const radius =
      this._tool.kind === 'eraser' && Number.isFinite(this._tool.width)
        ? Math.max(ERASER_RADIUS_PX, this._tool.width / 2)
        : ERASER_RADIUS_PX;

    let hitAny = false;
    for (let i = this._strokes.length - 1; i >= 0; i--) {
      const stroke = this._strokes[i];
      if (hitTest(stroke, x, y, radius)) {
        this._strokes.splice(i, 1);
        this._erasedInGesture.push({ index: i, stroke: cloneStroke(stroke) });
        hitAny = true;
      }
    }

    if (hitAny) {
      this._renderMainCanvas();
    }
  }
}
