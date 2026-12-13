import { drawStrokes, maxStrokeHalfWidth, strokeOutline, strokesBounds } from './render.js';
import { eraseStrokeByCapsule, hitTestCapsule } from './erase.js';
import {
  OPPOSITE_CORNER,
  computeProportionalScale,
  hitTestSelectionBox,
  scaleStroke,
  selectStrokesInLasso,
  selectionBoxCorners,
  translateStroke,
} from './lasso.js';
import {
  buildShapeStrokes,
  recognizeShape,
  recognizeThreeStrokeArrow,
  recognizeTwoStrokeArrow,
} from './shapes.js';
import {
  collectSnapTargets,
  extractShapeGeometry,
  snapDragStart,
  snapPoint,
  snapRecognizedShape,
  snapRect,
  snapScale,
  snapSegmentDrag,
  strokesGeometricBounds,
} from './snap.js';

const MIN_LOGICAL_WIDTH = 2000;
const MIN_LOGICAL_HEIGHT = 3000;
const MAX_CANVAS_PX = 16384;
const VIEWPORT_BUFFER_CSS = 384;
const EDGE_MARGIN_CSS = 96;
const PALM_REJECTION_MS = 600;
const ERASER_RADIUS_PX = 8;
const HOLD_SHAPE_MS = 600;
const HOLD_MOVE_TOLERANCE_PX = 6;
const MIN_SHAPE_DRAG_PX = 4;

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
  if (stroke.shape !== undefined) {
    copy.shape = typeof globalThis.structuredClone === 'function'
      ? globalThis.structuredClone(stroke.shape)
      : JSON.parse(JSON.stringify(stroke.shape));
  }
  return copy;
}

function buildCursorCss(tool, overrideKind = null, eraserRadiusPx = ERASER_RADIUS_PX, eraserMode = 'stroke') {
  const kind = overrideKind || tool.kind;
  if (kind === 'shape') return 'crosshair';
  const size = kind === 'eraser' ? Math.max(32, Math.ceil(eraserRadiusPx * 2 + 12)) : 32;
  const half = size / 2;

  let svg;
  if (kind === 'eraser') {
    const r = clamp(eraserRadiusPx, 2, half - 4);
    const dash = eraserMode === 'area' ? '' : ' stroke-dasharray="3 3"';
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<circle cx="${half}" cy="${half}" r="${r}" fill="none" stroke="#ffffff" stroke-width="2.6"${dash}/>` +
      `<circle cx="${half}" cy="${half}" r="${r}" fill="none" stroke="#222222" stroke-width="1.3"${dash}/>` +
      `</svg>`;
  } else if (kind === 'lasso') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<circle cx="${half}" cy="${half}" r="7.5" fill="none" stroke="#ffffff" stroke-width="3" stroke-dasharray="3.5 2.5"/>` +
      `<circle cx="${half}" cy="${half}" r="7.5" fill="none" stroke="#2f5fd0" stroke-width="1.6" stroke-dasharray="3.5 2.5"/>` +
      `<circle cx="${half}" cy="${half}" r="1.5" fill="#2f5fd0"/>` +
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
// Radieren mit dem Stift: nur Radier-Ende (buttons 32 / button 5).
// Lasso mit dem Stift: Seitentaste B (buttons 2 / button 2, beim Aufsetzen auch buttons 3) oder mittlere Taste (buttons 4 / button 1).
function penEraseHeld(e) {
  if (e.pointerType !== 'pen') return (e.buttons & 32) !== 0;
  return (e.buttons & 32) !== 0 || e.button === 5;
}
function penEraseHover(e) {
  return (e.buttons & 32) !== 0;
}
const PEN_LASSO_BUTTONS = 2 | 4;
function penLassoHeld(e) {
  if (e.pointerType !== 'pen') return false;
  return (e.buttons & PEN_LASSO_BUTTONS) !== 0 || e.button === 2 || e.button === 1;
}
function penLassoHover(e) {
  return e.pointerType === 'pen' && (e.buttons & PEN_LASSO_BUTTONS) !== 0;
}

export class InkLayer {
  /**
   * @param {HTMLElement} host - Page element (position: relative).
   * @param {{ scroller?: HTMLElement, onChange?: (delta: { added: Array<object>, removed: Array<object>, updated?: Array<object> }) => void, onSelectionChange?: (ids: Array<string>) => void, onSizeChange?: () => void, zoom?: number, recognizeShapes?: boolean, snapEnabled?: boolean }} [options]
   */
  constructor(host, { scroller = host, onChange = () => {}, onSelectionChange = () => {}, onSizeChange = () => {}, zoom = 1, recognizeShapes = false, snapEnabled = true } = {}) {
    if (!host) throw new Error('InkLayer requires a host element');

    this._host = host;
    this._scroller = scroller || host;
    this._onChange = typeof onChange === 'function' ? onChange : () => {};
    this._onSelectionChange = typeof onSelectionChange === 'function' ? onSelectionChange : () => {};
    this._onSizeChange = typeof onSizeChange === 'function' ? onSizeChange : () => {};
    this._destroyed = false;
    this._zoom = clamp(Number.isFinite(zoom) && zoom > 0 ? zoom : 1, 0.1, 10);
    this._zoomExplicit = Number.isFinite(zoom) && zoom !== 1;
    this._zoomRaf = null;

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
    this._contentRight = 0;
    this._contentBottom = 0;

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
    this._eraserMode = 'stroke';
    this._eraserSize = 14;
    this._recognizeShapes = Boolean(recognizeShapes);
    this._snapEnabled = Boolean(snapEnabled);
    this._activeSnapGuides = [];
    this._lastAltKey = false;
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

    // Active drawing / erasing / lasso / shape state
    this._activePointerId = null;
    this._activeMode = null; // 'draw' | 'erase' | 'lasso-draw' | 'lasso-move' | 'lasso-scale' | 'shape-draw'
    this._activeStroke = null;
    this._shapeDraft = null;
    this._holdShapeState = null;
    this._lastCommittedStrokeTime = -Infinity;
    this._prevPreviewBounds = null;
    this._prevEraserCursorRect = null;
    this._eraserCursorPos = null;
    this._eraseSession = null;
    this._lastErasePos = null;
    this._selectedIds = new Set();
    this._lassoPoints = [];
    this._dragTransform = null;
    this._clipboard = [];
    this._pasteCount = 0;
    this._lastPointerPos = null;
    this._pointerMovedSinceCopy = false;

    // Palm rejection & touch scrolling
    this._penInProximity = false;
    this._lastPenTime = -Infinity;
    this._hoverEraserActive = false;
    this._hoverLassoActive = false;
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
      if (
        this._activeMode ||
        this._hoverLassoActive ||
        this._tool.kind === 'lasso' ||
        performance.now() - this._lastPenTime < 800
      ) {
        e.preventDefault();
      }
    };
    this._onScroll = () => this._handleScroll();
    this._onResize = () => this.redraw();
    this._onKeyDown = (e) => this._handleKeyDown(e);
    this._onKeyUp = (e) => this._handleKeyUp(e);

    pc.addEventListener('pointerdown', this._onPointerDown);
    pc.addEventListener('pointermove', this._onPointerMove);
    pc.addEventListener('pointerup', this._onPointerUp);
    pc.addEventListener('pointercancel', this._onPointerCancel);
    pc.addEventListener('pointerenter', this._onPointerEnter);
    pc.addEventListener('pointerover', this._onPointerEnter);
    pc.addEventListener('pointerleave', this._onPointerLeave);
    pc.addEventListener('pointerout', this._onPointerLeave);
    pc.addEventListener('contextmenu', this._onContextMenu);

    this._doc.addEventListener?.('keydown', this._onKeyDown, true);
    this._doc.addEventListener?.('keyup', this._onKeyUp, true);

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
      this.clearSelection();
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
      tool.kind === 'highlighter' ||
      tool.kind === 'eraser' ||
      tool.kind === 'pen' ||
      tool.kind === 'lasso' ||
      tool.kind === 'shape'
        ? tool.kind
        : this._tool.kind;
    const color = typeof tool.color === 'string' && tool.color ? tool.color : this._tool.color;
    const width = Number.isFinite(tool.width) && tool.width > 0 ? tool.width : this._tool.width;
    if (tool.eraserMode === 'stroke' || tool.eraserMode === 'area') {
      this._eraserMode = tool.eraserMode;
    }
    if (Number.isFinite(tool.eraserSize) && tool.eraserSize > 0) {
      this._eraserSize = clamp(tool.eraserSize, 2, 128);
    }
    if (kind === 'shape') {
      const shape = typeof tool.shape === 'string' && tool.shape ? tool.shape : this._tool.shape || 'rectangle';
      this._tool = { kind, shape, color, width };
    } else {
      this._tool = { kind, color, width };
    }
    if (kind !== 'eraser' && !this._hoverEraserActive && this._eraserCursorPos) {
      this._eraserCursorPos = null;
      this._renderPreviewOverlay();
    } else if (this._isEraserCursorVisible()) {
      this._renderEraserPreview();
    }
    this._updateCursor();
  }

  getTool() {
    if (this._tool.kind === 'eraser') {
      return { ...this._tool, eraserMode: this._eraserMode, eraserSize: this._eraserSize };
    }
    return { ...this._tool };
  }

  setEraserConfig({ mode, size } = {}) {
    if (mode === 'stroke' || mode === 'area') {
      this._eraserMode = mode;
    }
    if (Number.isFinite(size) && size > 0) {
      this._eraserSize = clamp(size, 2, 128);
    }
    if (this._isEraserCursorVisible()) {
      this._renderEraserPreview();
    }
    this._updateCursor();
  }

  getEraserConfig() {
    return { mode: this._eraserMode, size: this._eraserSize };
  }

  setShapeRecognition(on) {
    this._recognizeShapes = Boolean(on);
  }

  getShapeRecognition() {
    return this._recognizeShapes;
  }

  setSnapEnabled(on) {
    this._snapEnabled = Boolean(on);
    if (!this._snapEnabled) {
      this._activeSnapGuides = [];
    }
  }

  getSnapEnabled() {
    return this._snapEnabled;
  }

  _isSnapActive(altKey = false) {
    return this._snapEnabled && !altKey;
  }

  _getSnapToleranceCss(screenPx = 6) {
    return screenPx * this._getPageScale();
  }

  /** Zoomfaktor der Zeichenfläche setzen; bei immediate=false gebündelt pro Animationsbild neu rastern. */
  setZoom(zoom, { immediate = true } = {}) {
    if (this._destroyed) return;
    const next = clamp(Number.isFinite(zoom) && zoom > 0 ? zoom : 1, 0.1, 10);
    this._zoomExplicit = true;
    const changed = Math.abs(next - this._zoom) >= 1e-6;
    this._zoom = next;

    if (immediate) {
      if (this._zoomRaf !== null) {
        this._win.cancelAnimationFrame?.(this._zoomRaf);
        this._zoomRaf = null;
      }
      if (changed) {
        this.redraw();
        this._updateCursor();
      }
      return;
    }

    if (!changed) return;
    if (this._zoomRaf === null && typeof this._win.requestAnimationFrame === 'function') {
      this._zoomRaf = this._win.requestAnimationFrame(() => {
        this._zoomRaf = null;
        if (this._destroyed) return;
        this.redraw();
        this._updateCursor();
      });
    }
  }

  _getZoom() {
    if (this._zoomExplicit) return this._zoom;
    if (this._previewCanvas && this._canvasCssW > 0) {
      const rect = this._previewCanvas.getBoundingClientRect();
      if (rect.width > 0) return clamp(rect.width / this._canvasCssW, 0.1, 10);
    }
    return this._zoom || 1;
  }

  _getSnapViewBounds() {
    if (this._canvasCssW > 0 && this._canvasCssH > 0) {
      return {
        left: this._canvasLeft,
        top: this._canvasTop,
        width: this._canvasCssW,
        height: this._canvasCssH,
      };
    }
    return null;
  }

  hasSelection() {
    return this._selectedIds.size > 0;
  }

  getSelection() {
    if (this._selectedIds.size === 0) return [];
    return this._strokes.filter((s) => this._selectedIds.has(s.id)).map((s) => s.id);
  }

  clearSelection() {
    return this._setSelection([]);
  }

  deleteSelection() {
    if (this._destroyed || this._selectedIds.size === 0) return false;
    this._cancelActiveInteractions();
    const items = [];
    for (let i = this._strokes.length - 1; i >= 0; i--) {
      if (this._selectedIds.has(this._strokes[i].id)) {
        const [removedStroke] = this._strokes.splice(i, 1);
        items.push({ index: i, stroke: cloneStroke(removedStroke) });
      }
    }
    if (items.length === 0) {
      this._setSelection([]);
      return false;
    }

    const prevToken = this._currentToken;
    this._currentToken = Symbol('state');
    this._undoStack.push({
      type: 'erase',
      items,
      strokes: items.map((it) => it.stroke),
      prevToken,
    });
    this._redoStack = [];
    this._selectedIds.clear();
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    this._renderPreviewOverlay();
    this._notifySelectionChange();
    this._onChange({ added: [], removed: items.map((it) => cloneStroke(it.stroke)) });
    return true;
  }

  recolorSelection(color) {
    if (this._destroyed || typeof color !== 'string' || !color || this._selectedIds.size === 0) {
      return false;
    }
    this._cancelActiveInteractions();
    const items = [];
    for (let i = 0; i < this._strokes.length; i++) {
      const s = this._strokes[i];
      if (!this._selectedIds.has(s.id)) continue;
      if (s.color === color) continue;
      const before = cloneStroke(s);
      const after = cloneStroke({ ...s, color });
      this._strokes[i] = after;
      items.push({ before, after });
    }
    if (items.length === 0) return false;

    const prevToken = this._currentToken;
    this._currentToken = Symbol('state');
    this._undoStack.push({
      type: 'update',
      items,
      prevToken,
    });
    this._redoStack = [];
    this._renderMainCanvas();
    this._renderPreviewOverlay();
    this._onChange({ added: [], removed: [], updated: items.map((it) => cloneStroke(it.after)) });
    return true;
  }

  setStrokes(strokes) {
    if (this._destroyed) return;
    this._cancelActiveInteractions();
    const hadSelection = this._selectedIds.size > 0;
    this._selectedIds.clear();
    this._strokes = Array.isArray(strokes) ? strokes.map(cloneStroke) : [];
    this._strokeBoundsCache = new WeakMap();
    this._undoStack = [];
    this._redoStack = [];
    this._currentToken = Symbol('state');
    this._savedToken = this._currentToken;
    this._recomputeLogicalSize();
    this.redraw();
    if (hadSelection) this._notifySelectionChange();
  }

  getStrokes() {
    return this._strokes.map(cloneStroke);
  }

  hasActiveInteraction() {
    return this._activeMode !== null;
  }

  /**
   * Bildet alle vorhandenen Striche (inkl. Rückgängig-/Wiederholen-Verlauf und Zwischenablage) über eine
   * Funktion ab, ohne den Speicherstatus (isDirty) oder die Verlaufshistorie zu verändern.
   * @param {(stroke: object) => object} mapStroke
   */
  remapStrokes(mapStroke) {
    if (this._destroyed || typeof mapStroke !== 'function') return;
    const mapList = (list) => (Array.isArray(list) ? list.map((s) => cloneStroke(mapStroke(s))) : list);
    const mapEntry = (entry) => {
      if (!entry) return entry;
      if (entry.type === 'add') return { ...entry, strokes: mapList(entry.strokes) };
      if (entry.type === 'erase') {
        return { ...entry, items: entry.items.map((it) => ({ ...it, stroke: cloneStroke(mapStroke(it.stroke)) })) };
      }
      if (entry.type === 'update') {
        return {
          ...entry,
          items: entry.items.map((it) => ({
            before: cloneStroke(mapStroke(it.before)),
            after: cloneStroke(mapStroke(it.after)),
          })),
        };
      }
      if (entry.type === 'replace') {
        return {
          ...entry,
          addedStrokes: mapList(entry.addedStrokes),
          removedItems: entry.removedItems.map((it) => ({ ...it, stroke: cloneStroke(mapStroke(it.stroke)) })),
        };
      }
      return entry;
    };
    this._strokes = mapList(this._strokes);
    this._undoStack = this._undoStack.map(mapEntry);
    this._redoStack = this._redoStack.map(mapEntry);
    this._clipboard = mapList(this._clipboard);
    this._strokeBoundsCache = new WeakMap();
    this._recomputeLogicalSize();
    this.redraw();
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
    let updated = [];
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
    } else if (entry.type === 'update') {
      const byId = new Map(entry.items.map((it) => [it.before.id, it.before]));
      for (let i = 0; i < this._strokes.length; i++) {
        const prevStroke = byId.get(this._strokes[i].id);
        if (prevStroke) {
          const copy = cloneStroke(prevStroke);
          this._strokes[i] = copy;
          updated.push(cloneStroke(copy));
        }
      }
    } else if (entry.type === 'replace') {
      const addedIds = new Set(entry.addedStrokes.map((s) => s.id));
      removed = this._strokes.filter((s) => addedIds.has(s.id)).map(cloneStroke);
      this._strokes = this._strokes.filter((s) => !addedIds.has(s.id));
      for (const { index, stroke } of entry.removedItems) {
        const copy = cloneStroke(stroke);
        const pos = clamp(index, 0, this._strokes.length);
        this._strokes.splice(pos, 0, copy);
        added.push(cloneStroke(copy));
      }
    }

    const selectionChanged = this._pruneSelection();
    this._recomputeLogicalSize();
    this.redraw();
    if (selectionChanged) this._notifySelectionChange();
    this._onChange(updated.length > 0 ? { added, removed, updated } : { added, removed });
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
      removedItems: entry.removedItems,
      addedStrokes: entry.addedStrokes,
      prevToken: this._currentToken,
    });
    this._currentToken = entry.stateToken;

    let added = [];
    let removed = [];
    let updated = [];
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
    } else if (entry.type === 'update') {
      const byId = new Map(entry.items.map((it) => [it.after.id, it.after]));
      for (let i = 0; i < this._strokes.length; i++) {
        const nextStroke = byId.get(this._strokes[i].id);
        if (nextStroke) {
          const copy = cloneStroke(nextStroke);
          this._strokes[i] = copy;
          updated.push(cloneStroke(copy));
        }
      }
    } else if (entry.type === 'replace') {
      const remIds = new Set(entry.removedItems.map((it) => it.stroke.id));
      removed = this._strokes.filter((s) => remIds.has(s.id)).map(cloneStroke);
      this._strokes = this._strokes.filter((s) => !remIds.has(s.id));
      for (const s of entry.addedStrokes) {
        const copy = cloneStroke(s);
        this._strokes.push(copy);
        added.push(cloneStroke(copy));
      }
    }

    const selectionChanged = this._pruneSelection();
    this._recomputeLogicalSize();
    this.redraw();
    if (selectionChanged) this._notifySelectionChange();
    this._onChange(updated.length > 0 ? { added, removed, updated } : { added, removed });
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
    this._syncLogicalToHost();
    this._syncCanvasGeometry(true);
    this._renderMainCanvas();
    this._renderPreviewOverlay();
  }

  getContentBounds() {
    return { left: 0, top: 0, width: this._contentRight, height: this._contentBottom };
  }

  _syncLogicalToHost() {
    const hostW = Math.max(MIN_LOGICAL_WIDTH, this._baseHostW, Math.ceil(this._contentRight + 300), this._host.clientWidth || 0);
    const hostH = Math.max(MIN_LOGICAL_HEIGHT, this._baseHostH, Math.ceil(this._contentBottom + 300), this._host.clientHeight || 0);
    if (hostW !== this._logicalW) {
      this._logicalW = hostW;
      this._sizer.style.width = `${hostW}px`;
    }
    if (hostH !== this._logicalH) {
      this._logicalH = hostH;
      this._sizer.style.height = `${hostH}px`;
    }
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._zoomRaf !== null) {
      this._win.cancelAnimationFrame?.(this._zoomRaf);
      this._zoomRaf = null;
    }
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
    this._doc.removeEventListener?.('keydown', this._onKeyDown, true);
    this._doc.removeEventListener?.('keyup', this._onKeyUp, true);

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

  _isEraserCursorVisible() {
    return (
      this._enabled &&
      this._eraserCursorPos !== null &&
      (this._activeMode === 'erase' ||
        this._hoverEraserActive ||
        (!this._activeMode && this._tool.kind === 'eraser'))
    );
  }

  _updateCursor(hoverPoint = null) {
    if (!this._previewCanvas) return;
    let nextCursor;
    const isEraserActive =
      this._activeMode === 'erase' ||
      this._hoverEraserActive ||
      (!this._activeMode && this._tool.kind === 'eraser');
    if (isEraserActive) {
      if (this._eraserCursorPos) {
        nextCursor = 'none';
      } else {
        const radiusScreenPx = this._eraserMode === 'area' ? this._eraserSize / 2 : ERASER_RADIUS_PX;
        nextCursor = buildCursorCss(this._tool, 'eraser', radiusScreenPx, this._eraserMode);
      }
    } else if (this._hoverLassoActive) {
      nextCursor = buildCursorCss(this._tool, 'lasso');
    } else if (hoverPoint && this._selectedIds.size > 0 && this._tool.kind !== 'eraser') {
      const hit = this._hitTestSelection(hoverPoint.x, hoverPoint.y);
      if (hit?.type === 'handle') {
        nextCursor = hit.corner === 'nw' || hit.corner === 'se' ? 'nwse-resize' : 'nesw-resize';
      } else if (hit?.type === 'box') {
        nextCursor = 'move';
      } else {
        nextCursor = buildCursorCss(this._tool, null);
      }
    } else {
      nextCursor = buildCursorCss(this._tool, null);
    }
    if (this._previewCanvas.style.cursor !== nextCursor) {
      this._previewCanvas.style.cursor = nextCursor;
    }
  }

  _getSelectedStrokes(strokes = this._strokes) {
    if (this._selectedIds.size === 0) return [];
    return strokes.filter((s) => this._selectedIds.has(s.id));
  }

  _getSelectionBounds(strokes = null) {
    const sel = strokes || this._getSelectedStrokes();
    return sel.length > 0 ? strokesBounds(sel, 6) : null;
  }

  _hitTestSelection(x, y) {
    const bounds = this._getSelectionBounds();
    return bounds ? hitTestSelectionBox(bounds, x, y, 12 * this._getPageScale()) : null;
  }

  _notifySelectionChange() {
    this._onSelectionChange(this.getSelection());
  }

  _pruneSelection() {
    if (this._selectedIds.size === 0) return false;
    const valid = new Set(this._strokes.map((s) => s.id));
    let removed = false;
    for (const id of this._selectedIds) {
      if (!valid.has(id)) {
        this._selectedIds.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  _setSelection(ids, notify = true) {
    const valid = new Set(this._strokes.map((s) => s.id));
    const next = new Set();
    for (const id of ids) {
      if (valid.has(id)) next.add(id);
    }
    let changed = next.size !== this._selectedIds.size;
    if (!changed) {
      for (const id of next) {
        if (!this._selectedIds.has(id)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    this._selectedIds = next;
    this._renderPreviewOverlay();
    if (notify) this._notifySelectionChange();
    return true;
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
    const prevW = this._logicalW;
    const prevH = this._logicalH;
    const prevR = this._contentRight;
    const prevB = this._contentBottom;
    let maxRight = 0;
    let maxBottom = 0;
    for (const s of this._strokes) {
      const b = this._getStrokeBounds(s);
      if (b.left + b.width > maxRight) maxRight = b.left + b.width;
      if (b.top + b.height > maxBottom) maxBottom = b.top + b.height;
    }

    this._contentRight = maxRight;
    this._contentBottom = maxBottom;
    this._logicalW = Math.max(MIN_LOGICAL_WIDTH, this._baseHostW, Math.ceil(maxRight + 300));
    this._logicalH = Math.max(MIN_LOGICAL_HEIGHT, this._baseHostH, Math.ceil(maxBottom + 300));
    this._sizer.style.width = `${this._logicalW}px`;
    this._sizer.style.height = `${this._logicalH}px`;

    if (this._logicalW !== prevW || this._logicalH !== prevH || maxRight !== prevR || maxBottom !== prevB) {
      this._onSizeChange();
      this._syncLogicalToHost();
    }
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
      if (x > this._contentRight) this._contentRight = x;
      if (y > this._contentBottom) this._contentBottom = y;
      const rightEdge = this._canvasLeft + this._canvasCssW;
      const bottomEdge = this._canvasTop + this._canvasCssH;
      if (x > rightEdge - 64 || y > bottomEdge - 64) {
        this._syncCanvasGeometry(true);
        this._renderMainCanvas();
        if (this._activeStroke) this._renderFullPreview();
      }
      this._onSizeChange();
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

    const zoom = this._getZoom();
    const originX = hostRect.left + (this._host.clientLeft || 0) - (this._host.scrollLeft || 0) * zoom;
    const originY = hostRect.top + (this._host.clientTop || 0) - (this._host.scrollTop || 0) * zoom;

    const visLeft = clamp((scrollerRect.left - originX) / zoom, 0, this._logicalW);
    const visTop = clamp((scrollerRect.top - originY) / zoom, 0, this._logicalH);
    const visRight = clamp((scrollerRect.right - originX) / zoom, visLeft, this._logicalW);
    const visBottom = clamp((scrollerRect.bottom - originY) / zoom, visTop, this._logicalH);

    return { left: visLeft, top: visTop, right: visRight, bottom: visBottom };
  }

  _syncCanvasGeometry(force = false) {
    const baseDpr = Math.max(1, this._win.devicePixelRatio || 1);
    const zoom = this._getZoom();
    const dpr = Math.max(0.25, baseDpr * zoom);
    const vis = this._getVisibleContentRect();
    const maxCssDim = Math.floor(MAX_CANVAS_PX / dpr);
    const bufferCss = clamp(Math.round(VIEWPORT_BUFFER_CSS / zoom), 64, 1536);
    const edgeMarginCss = clamp(Math.round(EDGE_MARGIN_CSS / zoom), 16, 384);

    if (!force && dpr === this._canvasDpr && this._canvasCssW > 0 && this._canvasCssH > 0) {
      const needLeft = vis.left < this._canvasLeft + edgeMarginCss && this._canvasLeft > 0;
      const needTop = vis.top < this._canvasTop + edgeMarginCss && this._canvasTop > 0;
      const needRight =
        vis.right > this._canvasLeft + this._canvasCssW - edgeMarginCss &&
        this._canvasLeft + this._canvasCssW < this._logicalW;
      const needBottom =
        vis.bottom > this._canvasTop + this._canvasCssH - edgeMarginCss &&
        this._canvasTop + this._canvasCssH < this._logicalH;
      if (!needLeft && !needTop && !needRight && !needBottom) {
        return false;
      }
    }

    let left = Math.max(0, Math.floor(vis.left - bufferCss));
    let top = Math.max(0, Math.floor(vis.top - bufferCss));
    let right = Math.min(this._logicalW, Math.ceil(vis.right + bufferCss));
    let bottom = Math.min(this._logicalH, Math.ceil(vis.bottom + bufferCss));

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

  _renderMainCanvas(dirtyRect = null) {
    const ctx = this._mainCtx;
    if (!ctx) return;

    const dpr = this._canvasDpr || 1;
    const viewBox = {
      left: this._canvasLeft,
      top: this._canvasTop,
      width: this._canvasCssW,
      height: this._canvasCssH,
    };

    if (dirtyRect) {
      const clearX = Math.max(0, Math.floor((dirtyRect.left - this._canvasLeft) * dpr) - 2);
      const clearY = Math.max(0, Math.floor((dirtyRect.top - this._canvasTop) * dpr) - 2);
      const clearR = Math.min(
        this._mainCanvas.width,
        Math.ceil((dirtyRect.left + dirtyRect.width - this._canvasLeft) * dpr) + 2,
      );
      const clearB = Math.min(
        this._mainCanvas.height,
        Math.ceil((dirtyRect.top + dirtyRect.height - this._canvasTop) * dpr) + 2,
      );
      if (clearR <= clearX || clearB <= clearY) return;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(clearX, clearY, clearR - clearX, clearB - clearY);
      if (this._strokes.length > 0) {
        ctx.beginPath();
        ctx.rect(clearX, clearY, clearR - clearX, clearB - clearY);
        ctx.clip();

        const clipBox = {
          left: this._canvasLeft + clearX / dpr,
          top: this._canvasTop + clearY / dpr,
          width: (clearR - clearX) / dpr,
          height: (clearB - clearY) / dpr,
        };
        const hidingSelected = Boolean(this._dragTransform);
        const visible = [];
        for (const s of this._strokes) {
          if (hidingSelected && this._selectedIds.has(s.id)) continue;
          if (rectsOverlap(this._getStrokeBounds(s), clipBox)) {
            visible.push(s);
          }
        }
        if (visible.length > 0) {
          drawStrokes(ctx, visible, {
            offsetX: this._canvasLeft,
            offsetY: this._canvasTop,
            scale: dpr,
          });
        }
      }
      ctx.restore();
      return;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._mainCanvas.width, this._mainCanvas.height);

    if (this._strokes.length === 0) return;

    const hidingSelected = Boolean(this._dragTransform);
    const visible = [];
    for (const s of this._strokes) {
      if (hidingSelected && this._selectedIds.has(s.id)) continue;
      if (rectsOverlap(this._getStrokeBounds(s), viewBox)) {
        visible.push(s);
      }
    }

    if (visible.length > 0) {
      drawStrokes(ctx, visible, {
        offsetX: this._canvasLeft,
        offsetY: this._canvasTop,
        scale: dpr,
      });
    }
  }

  _clearPreviewCanvas() {
    const ctx = this._previewCtx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    this._prevPreviewBounds = null;
    this._prevEraserCursorRect = null;
    this._activeSnapGuides = [];
  }

  _renderPreviewOverlay() {
    if (this._activeMode === 'draw' && this._activeStroke) {
      this._renderFullPreview();
    } else if (this._activeMode === 'shape-draw' && this._shapeDraft) {
      this._renderShapePreview();
    } else if (this._activeMode === 'lasso-draw' && this._lassoPoints.length > 0) {
      this._renderLassoPreview();
    } else if (this._dragTransform) {
      this._renderDragPreview();
    } else if (this._isEraserCursorVisible()) {
      this._renderEraserPreview(true);
    } else if (this._selectedIds.size > 0) {
      this._renderSelectionOverlay();
    } else {
      this._clearPreviewCanvas();
    }
  }

  _renderSnapGuides(ctx, guides) {
    if (!ctx || !Array.isArray(guides) || guides.length === 0) return;
    const dpr = this._canvasDpr || 1;
    const ps = this._getPageScale();
    const accent = '#2f5fd0';

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(-this._canvasLeft, -this._canvasTop);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const g of guides) {
      if (!g) continue;
      if (g.kind === 'align' || g.kind === 'angle') {
        ctx.setLineDash?.([5 * ps, 4 * ps]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.lineWidth = 2 * ps;
        ctx.beginPath();
        ctx.moveTo(g.x1, g.y1);
        ctx.lineTo(g.x2, g.y2);
        ctx.stroke();

        ctx.strokeStyle = accent;
        ctx.lineWidth = 1 * ps;
        ctx.beginPath();
        ctx.moveTo(g.x1, g.y1);
        ctx.lineTo(g.x2, g.y2);
        ctx.stroke();
      } else if (g.kind === 'point') {
        ctx.setLineDash?.([]);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.6 * ps;
        if (typeof ctx.arc === 'function') {
          ctx.beginPath();
          ctx.arc(g.x, g.y, 4.5 * ps, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(g.x, g.y, 1.5 * ps, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(g.x - 4 * ps, g.y - 4 * ps, 8 * ps, 8 * ps);
          ctx.strokeRect(g.x - 4 * ps, g.y - 4 * ps, 8 * ps, 8 * ps);
        }
      } else if (g.kind === 'spacing' || g.kind === 'size') {
        ctx.setLineDash?.([]);
        const labelText = g.kind === 'spacing' ? `${Math.round(g.gap)}` : `${Math.round(g.size)}`;
        for (const seg of g.segments || []) {
          const dx = seg.x2 - seg.x1;
          const dy = seg.y2 - seg.y1;
          const len = Math.hypot(dx, dy);
          if (len < 1) continue;
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;

          ctx.strokeStyle = accent;
          ctx.lineWidth = 1 * ps;
          ctx.beginPath();
          ctx.moveTo(seg.x1, seg.y1);
          ctx.lineTo(seg.x2, seg.y2);
          ctx.moveTo(seg.x1 - nx * 4 * ps, seg.y1 - ny * 4 * ps);
          ctx.lineTo(seg.x1 + nx * 4 * ps, seg.y1 + ny * 4 * ps);
          ctx.moveTo(seg.x2 - nx * 4 * ps, seg.y2 - ny * 4 * ps);
          ctx.lineTo(seg.x2 + nx * 4 * ps, seg.y2 + ny * 4 * ps);

          if (len >= 12 * ps) {
            const ah = 4 * ps;
            const aw = 2.5 * ps;
            ctx.moveTo(seg.x1 + ux * ah + nx * aw, seg.y1 + uy * ah + ny * aw);
            ctx.lineTo(seg.x1, seg.y1);
            ctx.lineTo(seg.x1 + ux * ah - nx * aw, seg.y1 + uy * ah - ny * aw);

            ctx.moveTo(seg.x2 - ux * ah + nx * aw, seg.y2 - uy * ah + ny * aw);
            ctx.lineTo(seg.x2, seg.y2);
            ctx.lineTo(seg.x2 - ux * ah - nx * aw, seg.y2 - uy * ah - ny * aw);
          }
          ctx.stroke();

          if (g.kind === 'spacing' && typeof ctx.fillText === 'function') {
            const mx = (seg.x1 + seg.x2) / 2;
            const my = (seg.y1 + seg.y2) / 2;
            const fontPx = Math.max(4, Math.round(10 * ps * 10) / 10);
            ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
            const tw = typeof ctx.measureText === 'function'
              ? ctx.measureText(labelText).width
              : labelText.length * 6 * ps;
            const pw = tw + 6 * ps;
            const ph = 13 * ps;
            ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
            ctx.fillRect(mx - pw / 2, my - ph / 2, pw, ph);
            ctx.fillStyle = accent;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, mx, my + 0.5 * ps);
          }
        }
      }
    }

    ctx.restore();
  }

  _drawEraserCursor(ctx) {
    const pos = this._eraserCursorPos;
    if (!pos) return;
    const dpr = this._canvasDpr || 1;
    const ps = this._getPageScale();
    const r = this._getEraserRadius();
    const isArea = this._eraserMode === 'area';

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(-this._canvasLeft, -this._canvasTop);

    const traceCircle = () => {
      ctx.beginPath();
      if (typeof ctx.arc === 'function') {
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      } else {
        const segs = 24;
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const px = pos.x + Math.cos(a) * r;
          const py = pos.y + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
    };

    traceCircle();
    ctx.fillStyle = isArea ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.12)';
    ctx.fill();

    if (!isArea) ctx.setLineDash?.([3 * ps, 3 * ps]);
    traceCircle();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 2.6 * ps;
    ctx.stroke();

    traceCircle();
    ctx.strokeStyle = '#222222';
    ctx.lineWidth = 1.25 * ps;
    ctx.stroke();
    ctx.setLineDash?.([]);

    if (!isArea) {
      const d = 3 * ps;
      ctx.beginPath();
      ctx.moveTo(pos.x - d, pos.y - d);
      ctx.lineTo(pos.x + d, pos.y + d);
      ctx.moveTo(pos.x + d, pos.y - d);
      ctx.lineTo(pos.x - d, pos.y + d);
      ctx.strokeStyle = '#222222';
      ctx.lineWidth = 1.25 * ps;
      ctx.stroke();
    }

    ctx.restore();
  }

  _renderEraserPreview(forceFull = false) {
    const ctx = this._previewCtx;
    if (!ctx) return;
    if (!this._isEraserCursorVisible()) {
      this._renderPreviewOverlay();
      return;
    }

    const pos = this._eraserCursorPos;
    const r = this._getEraserRadius() + 4 * this._getPageScale();
    const currRect = {
      left: pos.x - r,
      top: pos.y - r,
      width: r * 2,
      height: r * 2,
    };

    if (forceFull || this._selectedIds.size > 0 || !this._prevEraserCursorRect) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
      if (this._selectedIds.size > 0) {
        const selected = this._getSelectedStrokes();
        if (selected.length > 0) this._drawSelectionOverlay(ctx, selected);
      }
      this._drawEraserCursor(ctx);
      this._prevEraserCursorRect = currRect;
      return;
    }

    const prev = this._prevEraserCursorRect;
    const dirtyLeft = Math.min(currRect.left, prev.left);
    const dirtyTop = Math.min(currRect.top, prev.top);
    const dirtyRight = Math.max(currRect.left + currRect.width, prev.left + prev.width);
    const dirtyBottom = Math.max(currRect.top + currRect.height, prev.top + prev.height);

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
    this._drawEraserCursor(ctx);
    ctx.restore();
    this._prevEraserCursorRect = currRect;
  }

  _renderShapePreview() {
    const ctx = this._previewCtx;
    if (!ctx || !this._shapeDraft) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    const strokes = this._shapeDraft.previewStrokes;
    if (strokes && strokes.length > 0) {
      drawStrokes(ctx, strokes, {
        offsetX: this._canvasLeft,
        offsetY: this._canvasTop,
        scale: this._canvasDpr,
      });
    }
    this._renderSnapGuides(ctx, this._shapeDraft.guides);
  }

  _drawSelectionOverlay(ctx, strokes) {
    if (!strokes || strokes.length === 0) return;
    const dpr = this._canvasDpr || 1;
    const ps = this._getPageScale();
    const bounds = strokesBounds(strokes, 6);

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(-this._canvasLeft, -this._canvasTop);

    // Highlight selected strokes with a soft accent halo
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(47, 95, 208, 0.42)';
    ctx.lineWidth = 4 * ps;
    for (const s of strokes) {
      const outline = strokeOutline(s);
      if (outline.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(outline[0][0], outline[0][1]);
      for (let i = 1; i < outline.length; i++) {
        ctx.lineTo(outline[i][0], outline[i][1]);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Bounding box
    ctx.fillStyle = 'rgba(47, 95, 208, 0.04)';
    ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);

    ctx.setLineDash?.([5 * ps, 4 * ps]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 2.5 * ps;
    ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);

    ctx.strokeStyle = '#2f5fd0';
    ctx.lineWidth = 1.5 * ps;
    ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.setLineDash?.([]);

    // Corner handles
    const handleSize = 9 * ps;
    const half = handleSize / 2;
    const corners = selectionBoxCorners(bounds);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#2f5fd0';
    ctx.lineWidth = 1.5 * ps;
    for (const key of ['nw', 'ne', 'sw', 'se']) {
      const c = corners[key];
      ctx.fillRect(c.x - half, c.y - half, handleSize, handleSize);
      ctx.strokeRect(c.x - half, c.y - half, handleSize, handleSize);
    }

    ctx.restore();
  }

  _renderSelectionOverlay() {
    const ctx = this._previewCtx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    const selected = this._getSelectedStrokes();
    if (selected.length > 0) {
      this._drawSelectionOverlay(ctx, selected);
    }
  }

  _renderDragPreview() {
    const ctx = this._previewCtx;
    if (!ctx || !this._dragTransform) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);

    const strokes = this._dragTransform.previewStrokes;
    if (strokes.length > 0) {
      drawStrokes(ctx, strokes, {
        offsetX: this._canvasLeft,
        offsetY: this._canvasTop,
        scale: this._canvasDpr,
      });
      this._drawSelectionOverlay(ctx, strokes);
      this._renderSnapGuides(ctx, this._dragTransform.guides);
    }
  }

  _renderLassoPreview() {
    const ctx = this._previewCtx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._previewCanvas.width, this._previewCanvas.height);
    const pts = this._lassoPoints;
    if (pts.length < 2) return;

    const dpr = this._canvasDpr || 1;
    const ps = this._getPageScale();
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(-this._canvasLeft, -this._canvasTop);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.closePath();

    ctx.fillStyle = 'rgba(47, 95, 208, 0.08)';
    ctx.fill();

    ctx.setLineDash?.([6 * ps, 4 * ps]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 3 * ps;
    ctx.stroke();

    ctx.strokeStyle = '#2f5fd0';
    ctx.lineWidth = 1.75 * ps;
    ctx.stroke();
    ctx.restore();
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
    if (this._holdShapeState?.snapped && this._activeSnapGuides.length > 0) {
      this._renderSnapGuides(ctx, this._activeSnapGuides);
    }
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
      this._renderPreviewOverlay();
    }
  }

  _isPalmRejected() {
    if (this._penInProximity) return true;
    return performance.now() - this._lastPenTime < PALM_REJECTION_MS;
  }

  _handlePenProximity(e, entering) {
    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      this._penInProximity = entering;
      if (entering) {
        this._stopTouchScrolling();
        const eraseBtn = penEraseHover(e);
        const lassoBtn = !eraseBtn && penLassoHover(e);
        if (eraseBtn !== this._hoverEraserActive || lassoBtn !== this._hoverLassoActive) {
          this._hoverEraserActive = eraseBtn;
          this._hoverLassoActive = lassoBtn;
          this._updateCursor();
        }
      } else if (this._hoverEraserActive || this._hoverLassoActive) {
        this._hoverEraserActive = false;
        this._hoverLassoActive = false;
        this._updateCursor();
      }
    }
    if (!entering && (e.pointerType === 'pen' || e.pointerType === 'mouse') && this._eraserCursorPos) {
      this._eraserCursorPos = null;
      this._updateCursor();
      this._renderPreviewOverlay();
    }
  }

  _eventToPoint(e) {
    const rect = this._previewCanvas.getBoundingClientRect();
    const fallback = 1 / this._getZoom();
    const scaleX = rect.width > 0 ? this._canvasCssW / rect.width : fallback;
    const scaleY = rect.height > 0 ? this._canvasCssH / rect.height : fallback;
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

  _startSelectionTransform(hit, pt, pointerId, altKey = false) {
    const selected = this._getSelectedStrokes();
    if (selected.length === 0) return false;
    const baseBounds = strokesBounds(selected, 6);
    const origContentRect = strokesGeometricBounds(selected) || baseBounds;
    const corners = selectionBoxCorners(baseBounds);
    const mode = hit.type === 'handle' ? 'lasso-scale' : 'lasso-move';
    const opp = hit.type === 'handle' ? OPPOSITE_CORNER[hit.corner] : null;
    const targets = collectSnapTargets(this._strokes, this._selectedIds, {
      viewBounds: this._getSnapViewBounds(),
    });

    this._activePointerId = pointerId;
    this._activeMode = mode;
    this._dragTransform = {
      mode,
      startPt: { x: pt.x, y: pt.y },
      lastPt: { x: pt.x, y: pt.y },
      altKey: Boolean(altKey),
      baseBounds,
      origContentRect,
      targets,
      guides: [],
      corner: hit.corner || null,
      anchor: opp ? corners[opp] : null,
      startCorner: hit.corner ? corners[hit.corner] : null,
      origStrokes: selected.map(cloneStroke),
      previewStrokes: selected.map(cloneStroke),
      changed: false,
    };
    this._renderMainCanvas();
    this._renderDragPreview();
    return true;
  }

  _updateSelectionTransform(pt, altKey) {
    const dt = this._dragTransform;
    if (!dt) return;
    if (pt) dt.lastPt = { x: pt.x, y: pt.y };
    if (altKey !== undefined) dt.altKey = Boolean(altKey);

    const currPt = dt.lastPt || dt.startPt;
    const snapActive = this._isSnapActive(dt.altKey);
    const tol = this._getSnapToleranceCss(6);

    let previewStrokes;
    let changed = false;
    let guides = [];

    if (dt.mode === 'lasso-move') {
      let dx = currPt.x - dt.startPt.x;
      let dy = currPt.y - dt.startPt.y;
      if (snapActive && dt.origContentRect) {
        const movedRect = {
          left: dt.origContentRect.left + dx,
          top: dt.origContentRect.top + dy,
          width: dt.origContentRect.width,
          height: dt.origContentRect.height,
        };
        const rectSnap = snapRect(movedRect, dt.targets, tol, { mode: 'move' });
        let bestDisp = rectSnap.snapped ? Math.hypot(rectSnap.dx, rectSnap.dy) : Infinity;
        let snapDx = rectSnap.snapped ? rectSnap.dx : 0;
        let snapDy = rectSnap.snapped ? rectSnap.dy : 0;
        guides = rectSnap.guides;

        if (dt.origStrokes.length === 1 && dt.origStrokes[0].shape) {
          const { points: shapePts } = extractShapeGeometry(dt.origStrokes[0]);
          for (const sp0 of shapePts) {
            if (sp0.role === 'midpoint') continue;
            const movedPt = { x: sp0.x + dx, y: sp0.y + dy };
            const ptSnap = snapPoint(movedPt, dt.targets, tol);
            if (ptSnap.snapped && ptSnap.dist < bestDisp) {
              bestDisp = ptSnap.dist;
              snapDx = ptSnap.x - movedPt.x;
              snapDy = ptSnap.y - movedPt.y;
              guides = ptSnap.guides;
            }
          }
        }
        dx += snapDx;
        dy += snapDy;
      }
      changed = Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6;
      previewStrokes = dt.origStrokes.map((s) => translateStroke(s, dx, dy));
    } else {
      let scale = computeProportionalScale(dt.anchor, dt.startCorner, dt.startPt, currPt, 0.1);
      if (snapActive && dt.origContentRect && dt.corner) {
        const sc = snapScale(dt.origContentRect, dt.anchor, dt.corner, scale, dt.targets, tol, 0.1);
        if (sc.snapped) {
          scale = sc.scale;
          guides = sc.guides;
        }
      }
      changed = Math.abs(scale - 1) > 1e-4;
      previewStrokes = dt.origStrokes.map((s) => scaleStroke(s, dt.anchor.x, dt.anchor.y, scale));
    }

    dt.guides = guides;
    dt.previewStrokes = previewStrokes;
    dt.changed = changed;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of previewStrokes) {
      for (const p of s.points) {
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (Number.isFinite(maxX)) {
      this._growLogicalSizeForPoint(maxX, maxY);
    }
    this._renderDragPreview();
  }

  _commitSelectionTransform(isCancel) {
    const dt = this._dragTransform;
    this._dragTransform = null;
    if (!dt) return;

    if (isCancel || !dt.changed) {
      this._renderMainCanvas();
      this._renderPreviewOverlay();
      return;
    }

    const beforeById = new Map(dt.origStrokes.map((s) => [s.id, s]));
    const afterById = new Map(dt.previewStrokes.map((s) => [s.id, s]));
    const items = [];
    for (let i = 0; i < this._strokes.length; i++) {
      const s = this._strokes[i];
      const next = afterById.get(s.id);
      if (!next) continue;
      const before = cloneStroke(beforeById.get(s.id));
      const after = cloneStroke(next);
      this._strokes[i] = after;
      items.push({ before, after });
    }

    if (items.length > 0) {
      const prevToken = this._currentToken;
      this._currentToken = Symbol('state');
      this._undoStack.push({
        type: 'update',
        items,
        prevToken,
      });
      this._redoStack = [];
      this._recomputeLogicalSize();
      this._renderMainCanvas();
      this._renderPreviewOverlay();
      this._onChange({ added: [], removed: [], updated: items.map((it) => cloneStroke(it.after)) });
    } else {
      this._renderMainCanvas();
      this._renderPreviewOverlay();
    }
  }

  _handlePointerDown(e) {
    if (this._destroyed || !this._enabled) return;
    this._lastAltKey = Boolean(e.altKey);

    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      this._penInProximity = true;
      this._stopTouchScrolling();
    }

    if (e.pointerType === 'touch') {
      if (this._isPalmRejected()) return;
      this._stopInertia();
      if (this._activeTouches.size === 0 && this._activePointerId === null && this.hasSelection()) {
        const pt = this._eventToPoint(e);
        const hit = this._hitTestSelection(pt.x, pt.y);
        if (hit) {
          e.preventDefault();
          try {
            this._previewCanvas.setPointerCapture(e.pointerId);
          } catch {}
          this._startSelectionTransform(hit, pt, e.pointerId, Boolean(e.altKey));
          return;
        }
      }

      if (this._activeTouches.size === 0 && this._activePointerId === null && this._tool.kind === 'shape') {
        e.preventDefault();
        const pt = this._eventToPoint(e);
        this.clearSelection();
        this._startShapeDraw(pt, e.pointerId, Boolean(e.shiftKey), Boolean(e.altKey));
        return;
      }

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

    const eraseBtn = penEraseHeld(e);
    const lassoBtn = !eraseBtn && penLassoHeld(e);
    const isEraser = eraseBtn || (!lassoBtn && this._tool.kind === 'eraser');
    const isLasso = !isEraser && (lassoBtn || this._tool.kind === 'lasso');
    const isShape = !isEraser && !isLasso && this._tool.kind === 'shape';
    if (!isEraser && !lassoBtn && e.button !== 0 && (e.buttons & 1) === 0) return;

    e.preventDefault();
    const pt = this._eventToPoint(e);
    this._lastPointerPos = { x: pt.x, y: pt.y };

    if (!isEraser && !lassoBtn && this.hasSelection()) {
      const hit = this._hitTestSelection(pt.x, pt.y);
      if (hit) {
        try {
          this._previewCanvas.setPointerCapture(e.pointerId);
        } catch {}
        this._startSelectionTransform(hit, pt, e.pointerId, Boolean(e.altKey));
        return;
      }
      this.clearSelection();
    }

    if (isShape) {
      this._startShapeDraw(pt, e.pointerId, Boolean(e.shiftKey), Boolean(e.altKey));
      return;
    }

    this._activePointerId = e.pointerId;
    try {
      this._previewCanvas.setPointerCapture(e.pointerId);
    } catch {}

    if (isEraser) {
      this._activeMode = 'erase';
      this._startEraseSession();
      this._lastErasePos = { x: pt.x, y: pt.y };
      this._eraserCursorPos = { x: pt.x, y: pt.y };
      this._hoverEraserActive = true;
      this._hoverLassoActive = false;
      this._updateCursor();
      this._eraseAlongSegment(null, pt);
      this._renderEraserPreview();
      return;
    }

    if (isLasso) {
      this._activeMode = 'lasso-draw';
      this._lassoPoints = [{ x: pt.x, y: pt.y }];
      if (lassoBtn) {
        this._hoverLassoActive = true;
        this._updateCursor();
      }
      this._renderLassoPreview();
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
    this._startHoldShapeTimer(pt);
    this._growLogicalSizeForPoint(pt.x, pt.y);
    this._renderIncrementalPreview();
  }

  _startShapeDraw(pt, pointerId, shiftKey, altKey = false) {
    this._activePointerId = pointerId;
    try {
      this._previewCanvas.setPointerCapture(pointerId);
    } catch {}
    this._activeMode = 'shape-draw';
    const shape = this._tool.shape || 'rectangle';
    const targets = collectSnapTargets(this._strokes, null, {
      viewBounds: this._getSnapViewBounds(),
    });
    const tol = this._getSnapToleranceCss(6);
    const startSnap = snapDragStart(pt, shape, targets, tol);
    this._shapeDraft = {
      shape,
      startPt: { x: pt.x, y: pt.y },
      rawStartPt: { x: pt.x, y: pt.y },
      snappedStartPt: { x: startSnap.x, y: startSnap.y },
      startSnapGuides: startSnap.guides,
      currPt: { x: pt.x, y: pt.y },
      buildStart: { x: pt.x, y: pt.y },
      buildEnd: { x: pt.x, y: pt.y },
      buildShift: Boolean(shiftKey),
      shiftKey: Boolean(shiftKey),
      altKey: Boolean(altKey),
      targets,
      guides: [],
      previewStrokes: [],
    };
    this._updateShapeDraft(pt, shiftKey, altKey);
  }

  _updateShapeDraft(pt, shiftKey, altKey) {
    const draft = this._shapeDraft;
    if (!draft) return;
    if (pt) draft.currPt = { x: pt.x, y: pt.y };
    if (shiftKey !== undefined) draft.shiftKey = Boolean(shiftKey);
    if (altKey !== undefined) draft.altKey = Boolean(altKey);

    const snapActive = this._isSnapActive(draft.altKey);
    const startPt = snapActive ? draft.snappedStartPt : draft.rawStartPt;
    draft.startPt = startPt;

    let buildStart = startPt;
    let buildEnd = draft.currPt;
    let buildShift = draft.shiftKey;
    let guides = [];

    const isSegment =
      draft.shape === 'line' || draft.shape === 'arrow' || draft.shape === 'double-arrow';
    const dragDist = Math.hypot(draft.currPt.x - startPt.x, draft.currPt.y - startPt.y);

    if (snapActive && dragDist >= 1) {
      const tol = this._getSnapToleranceCss(6);
      if (isSegment) {
        if (!draft.shiftKey) {
          const segSnap = snapSegmentDrag(startPt, draft.currPt, draft.targets, tol, 5);
          buildEnd = { x: segSnap.x, y: segSnap.y };
          guides = [...draft.startSnapGuides, ...segSnap.guides];
        }
      } else {
        let dx = draft.currPt.x - startPt.x;
        let dy = draft.currPt.y - startPt.y;
        if (draft.shiftKey) {
          const size = Math.max(Math.abs(dx), Math.abs(dy));
          dx = (dx >= 0 ? 1 : -1) * size;
          dy = (dy >= 0 ? 1 : -1) * size;
        }
        const ex = startPt.x + dx;
        const ey = startPt.y + dy;
        const rawBox = {
          left: Math.min(startPt.x, ex),
          top: Math.min(startPt.y, ey),
          width: Math.abs(dx),
          height: Math.abs(dy),
        };
        if (rawBox.width >= 2 && rawBox.height >= 2) {
          if (draft.shiftKey) {
            const corner = `${ey >= startPt.y ? 's' : 'n'}${ex >= startPt.x ? 'e' : 'w'}`;
            const sc = snapScale(rawBox, startPt, corner, 1, draft.targets, tol, 0.1);
            if (sc.snapped) {
              buildStart = { x: sc.rect.left, y: sc.rect.top };
              buildEnd = { x: sc.rect.right, y: sc.rect.bottom };
              guides = [...draft.startSnapGuides, ...sc.guides];
            } else {
              guides = [...draft.startSnapGuides];
            }
          } else {
            const res = snapRect(rawBox, draft.targets, tol, {
              mode: 'resize',
              fixedEdges: {
                left: ex >= startPt.x,
                right: ex < startPt.x,
                top: ey >= startPt.y,
                bottom: ey < startPt.y,
              },
              equalSize: true,
              equalSpacing: true,
            });
            buildStart = { x: res.rect.left, y: res.rect.top };
            buildEnd = { x: res.rect.right, y: res.rect.bottom };
            guides = [...draft.startSnapGuides, ...res.guides];
          }
        } else {
          guides = [...draft.startSnapGuides];
        }
      }
    }

    const built = buildShapeStrokes(draft.shape, buildStart, buildEnd, {
      color: this._tool.color || '#1d2a44',
      width: this._tool.width || 2.2,
      shift: buildShift,
    });
    draft.buildStart = buildStart;
    draft.buildEnd = buildEnd;
    draft.buildShift = buildShift;
    draft.guides = guides;
    draft.previewStrokes = built.map((s) => ({
      ...s,
      id: s.id || 'preview',
      source: 'local',
    }));
    let maxX = draft.currPt.x;
    let maxY = draft.currPt.y;
    for (const s of draft.previewStrokes) {
      for (const p of s.points) {
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    this._growLogicalSizeForPoint(maxX, maxY);
    this._renderShapePreview();
  }

  _clearHoldShapeTimer() {
    if (this._holdShapeState?.timer) {
      clearTimeout(this._holdShapeState.timer);
      this._holdShapeState.timer = null;
    }
  }

  _startHoldShapeTimer(pt) {
    this._clearHoldShapeTimer();
    const state = {
      timer: null,
      anchor: { x: pt.x, y: pt.y },
      snapped: null,
      rawPoints: null,
    };
    state.timer = setTimeout(() => this._onHoldShapeTimeout(), HOLD_SHAPE_MS);
    this._holdShapeState = state;
  }

  _resetHoldShapeTimer(pt) {
    if (!this._holdShapeState || this._holdShapeState.snapped) return;
    this._clearHoldShapeTimer();
    this._holdShapeState.anchor = { x: pt.x, y: pt.y };
    this._holdShapeState.timer = setTimeout(() => this._onHoldShapeTimeout(), HOLD_SHAPE_MS);
  }

  _onHoldShapeTimeout() {
    const hs = this._holdShapeState;
    if (hs) hs.timer = null;
    if (this._destroyed || this._activeMode !== 'draw' || !this._activeStroke || !hs || hs.snapped) {
      return;
    }
    let match = recognizeShape(this._activeStroke.points);
    if (!match) return;

    let guides = [];
    if (this._isSnapActive(this._lastAltKey)) {
      const targets = collectSnapTargets(this._strokes, null, {
        viewBounds: this._getSnapViewBounds(),
      });
      const snapped = snapRecognizedShape(match, targets, this._getSnapToleranceCss(6), 5);
      match = snapped.match;
      guides = snapped.guides;
    }

    hs.rawPoints = this._activeStroke.points.map(clonePoint);
    hs.snapped = match;
    this._activeSnapGuides = guides;
    this._activeStroke.points = match.points.map(clonePoint);
    this._activeStroke.shape = match.shape;

    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of this._activeStroke.points) {
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    if (Number.isFinite(maxX)) {
      this._growLogicalSizeForPoint(maxX, maxY);
    }
    this._renderFullPreview();
  }

  _handlePointerMove(e) {
    if (this._destroyed || !this._enabled) return;
    this._lastAltKey = Boolean(e.altKey);

    if (e.pointerType === 'pen') {
      this._lastPenTime = performance.now();
      this._penInProximity = true;
      this._stopTouchScrolling();
      const eraseBtn = penEraseHover(e);
      const lassoBtn = !eraseBtn && penLassoHover(e);
      if (
        (eraseBtn !== this._hoverEraserActive && this._activeMode !== 'erase') ||
        (lassoBtn !== this._hoverLassoActive && this._activeMode !== 'lasso-draw')
      ) {
        this._hoverEraserActive = eraseBtn;
        this._hoverLassoActive = lassoBtn;
        this._updateCursor();
      }
    }

    if (e.pointerType === 'touch' && e.pointerId !== this._activePointerId) {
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

    if (!this._activeMode) {
      if (e.pointerType === 'pen' || e.pointerType === 'mouse') {
        const pt = this._eventToPoint(e);
        this._lastPointerPos = { x: pt.x, y: pt.y };
        this._pointerMovedSinceCopy = true;
        const showEraser = this._tool.kind === 'eraser' || this._hoverEraserActive;
        if (showEraser) {
          this._eraserCursorPos = { x: pt.x, y: pt.y };
          this._renderEraserPreview();
        } else if (this._eraserCursorPos) {
          this._eraserCursorPos = null;
          this._renderPreviewOverlay();
        }
        this._updateCursor(pt);
      }
      return;
    }

    if (e.pointerId !== this._activePointerId) return;

    const coalesced =
      typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    const events = coalesced && coalesced.length > 0 ? coalesced : [e];

    if (this._activeMode === 'erase') {
      let dirtyRect = null;
      let lastPt = null;
      for (const ev of events) {
        const pt = this._eventToPoint(ev);
        const segDirty = this._eraseAlongSegment(this._lastErasePos, pt, { deferRender: true });
        if (segDirty) {
          dirtyRect = this._unionRects(dirtyRect, segDirty);
        }
        this._lastErasePos = { x: pt.x, y: pt.y };
        lastPt = pt;
      }
      if (dirtyRect) {
        this._renderMainCanvas(dirtyRect);
      }
      if (lastPt) {
        this._eraserCursorPos = { x: lastPt.x, y: lastPt.y };
        this._renderEraserPreview();
      }
      return;
    }

    if (this._activeMode === 'lasso-draw') {
      const minStep = 2 * this._getPageScale();
      for (const ev of events) {
        const pt = this._eventToPoint(ev);
        const last = this._lassoPoints[this._lassoPoints.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= minStep) {
          this._lassoPoints.push({ x: pt.x, y: pt.y });
        }
      }
      this._renderLassoPreview();
      return;
    }

    if (this._activeMode === 'lasso-move' || this._activeMode === 'lasso-scale') {
      const lastEv = events[events.length - 1];
      const pt = this._eventToPoint(lastEv);
      this._updateSelectionTransform(pt, Boolean(e.altKey));
      return;
    }

    if (this._activeMode === 'shape-draw' && this._shapeDraft) {
      const lastEv = events[events.length - 1];
      const pt = this._eventToPoint(lastEv);
      this._updateShapeDraft(pt, Boolean(e.shiftKey), Boolean(e.altKey));
      return;
    }

    if (this._activeMode === 'draw' && this._activeStroke) {
      if (this._holdShapeState?.snapped) {
        return;
      }
      let maxX = -Infinity;
      let maxY = -Infinity;
      let lastPt = null;
      for (const ev of events) {
        const pt = this._eventToPoint(ev);
        this._activeStroke.points.push(pt);
        lastPt = pt;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
      if (
        lastPt &&
        this._holdShapeState &&
        Math.hypot(lastPt.x - this._holdShapeState.anchor.x, lastPt.y - this._holdShapeState.anchor.y) >
          HOLD_MOVE_TOLERANCE_PX * this._getPageScale()
      ) {
        this._resetHoldShapeTimer(lastPt);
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
      const lassoBtn = !isCancel && !eraseBtn && penLassoHover(e);
      if (eraseBtn !== this._hoverEraserActive || lassoBtn !== this._hoverLassoActive) {
        this._hoverEraserActive = eraseBtn;
        this._hoverLassoActive = lassoBtn;
        this._updateCursor();
      }
    }

    if (e.pointerType === 'touch' && e.pointerId !== this._activePointerId) {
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
        this._eraserCursorPos =
          this._tool.kind === 'eraser' || (e.pointerType === 'pen' && penEraseHover(e))
            ? { x: pt.x, y: pt.y }
            : null;
      } else {
        this._eraserCursorPos = null;
      }
      this._lastErasePos = null;
      this._hoverEraserActive = !isCancel && e.pointerType === 'pen' && penEraseHover(e);
      this._commitEraseSession();
      this._updateCursor();
      return;
    }

    if (mode === 'lasso-draw') {
      if (!isCancel) {
        const pt = this._eventToPoint(e);
        const last = this._lassoPoints[this._lassoPoints.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1) {
          this._lassoPoints.push({ x: pt.x, y: pt.y });
        }
      }
      const poly = this._lassoPoints;
      this._lassoPoints = [];
      this._hoverLassoActive = false;
      this._updateCursor();

      let ids = [];
      if (!isCancel && poly.length >= 3) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of poly) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        if (maxX - minX >= 3 || maxY - minY >= 3) {
          ids = selectStrokesInLasso(this._strokes, poly);
        }
      }
      const changed = this._setSelection(ids);
      if (!changed) this._renderPreviewOverlay();
      return;
    }

    if (mode === 'lasso-move' || mode === 'lasso-scale') {
      if (!isCancel) {
        const pt = this._eventToPoint(e);
        this._updateSelectionTransform(pt, Boolean(e.altKey));
      }
      this._commitSelectionTransform(isCancel);
      return;
    }

    if (mode === 'shape-draw') {
      const draft = this._shapeDraft;
      if (!isCancel && draft) {
        const pt = this._eventToPoint(e);
        this._updateShapeDraft(pt, Boolean(e.shiftKey ?? draft.shiftKey), Boolean(e.altKey));
      }
      this._shapeDraft = null;
      this._clearPreviewCanvas();
      if (!isCancel && draft) {
        const dragDist = Math.hypot(
          (draft.buildEnd?.x ?? draft.currPt.x) - (draft.buildStart?.x ?? draft.startPt.x),
          (draft.buildEnd?.y ?? draft.currPt.y) - (draft.buildStart?.y ?? draft.startPt.y),
        );
        if (dragDist >= MIN_SHAPE_DRAG_PX) {
          const built = buildShapeStrokes(
            draft.shape,
            draft.buildStart || draft.startPt,
            draft.buildEnd || draft.currPt,
            {
              color: this._tool.color || '#1d2a44',
              width: this._tool.width || 2.2,
              shift: Boolean(draft.buildShift),
            },
          );
          if (built.length > 0) {
            const committed = built.map((s) => ({
              ...s,
              id: globalThis.crypto.randomUUID(),
              source: 'local',
            }));
            const prevToken = this._currentToken;
            this._currentToken = Symbol('state');
            for (const s of committed) this._strokes.push(s);
            this._undoStack.push({
              type: 'add',
              strokes: committed.map(cloneStroke),
              prevToken,
            });
            this._redoStack = [];
            this._recomputeLogicalSize();
            this._renderMainCanvas();
            this._onChange({ added: committed.map(cloneStroke), removed: [] });
          }
        }
      }
      return;
    }

    if (mode === 'draw') {
      this._clearHoldShapeTimer();
      const holdState = this._holdShapeState;
      this._holdShapeState = null;
      const stroke = this._activeStroke;
      this._activeStroke = null;
      this._clearPreviewCanvas();

      if (!isCancel && stroke && stroke.points.length > 0) {
        const now = performance.now();
        if (holdState?.snapped) {
          const freehandStroke = cloneStroke({
            id: stroke.id,
            kind: stroke.kind,
            color: stroke.color,
            width: stroke.width,
            opacity: stroke.opacity,
            points: holdState.rawPoints,
            source: stroke.source,
          });
          this._commitRecognizedShape(freehandStroke, cloneStroke(stroke), now);
          return;
        }

        const pt = this._eventToPoint(e);
        const last = stroke.points[stroke.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.5) {
          stroke.points.push(pt);
          this._growLogicalSizeForPoint(pt.x, pt.y);
        }

        if (this._recognizeShapes) {
          let match = recognizeShape(stroke.points);
          if (this._tryCombineArrow(stroke, match, now)) {
            return;
          }
          if (match) {
            if (this._isSnapActive(e.altKey)) {
              const targets = collectSnapTargets(this._strokes, null, {
                viewBounds: this._getSnapViewBounds(),
              });
              match = snapRecognizedShape(match, targets, this._getSnapToleranceCss(6), 5).match;
            }
            const freehandStroke = cloneStroke(stroke);
            const shapeStroke = cloneStroke({
              ...stroke,
              points: match.points.map(clonePoint),
              shape: match.shape,
            });
            this._commitRecognizedShape(freehandStroke, shapeStroke, now);
            return;
          }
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
        this._lastCommittedStrokeTime = now;
        this._recomputeLogicalSize();
        this._renderMainCanvas();
        this._onChange({ added: [cloneStroke(stroke)], removed: [] });
      }
    }
  }

  _tryCombineArrow(stroke, match, now) {
    if (!match) {
      for (let i = this._strokes.length - 1; i >= 0; i--) {
        const cand = this._strokes[i];
        if (cand.kind !== stroke.kind || cand.color !== stroke.color) continue;
        const twoArrow = recognizeTwoStrokeArrow(cand, stroke.points);
        if (twoArrow) {
          this._commitCombinedArrow([i], stroke, twoArrow, now);
          return true;
        }
      }
    }

    if (!match || match.type === 'line') {
      const barbCandidates = [];
      for (let i = this._strokes.length - 1; i >= 0; i--) {
        const s = this._strokes[i];
        if (s.kind !== stroke.kind || s.color !== stroke.color) continue;
        if (!s.shape || s.shape.type === 'line') {
          barbCandidates.push(i);
          if (barbCandidates.length >= 6) break;
        }
      }
      for (let i = this._strokes.length - 1; i >= 0; i--) {
        const shaft = this._strokes[i];
        if (shaft.kind !== stroke.kind || shaft.color !== stroke.color) continue;
        for (const bIdx of barbCandidates) {
          if (bIdx === i) continue;
          const threeArrow = recognizeThreeStrokeArrow(shaft, this._strokes[bIdx].points, stroke.points);
          if (threeArrow) {
            this._commitCombinedArrow([i, bIdx], stroke, threeArrow, now);
            return true;
          }
        }
      }
    }

    return false;
  }

  _commitCombinedArrow(replaceIndices, newStroke, arrowResult, now) {
    const newIdx = this._strokes.length;
    const sorted = [...replaceIndices].sort((a, b) => a - b);
    const shaftStroke = this._strokes[replaceIndices[0]];
    const tipCopy = cloneStroke(newStroke);
    const existingRemoved = sorted.map((idx) => ({
      index: idx,
      stroke: cloneStroke(this._strokes[idx]),
    }));
    const insertAt = sorted[0];
    for (let k = sorted.length - 1; k >= 0; k--) {
      this._strokes.splice(sorted[k], 1);
    }

    const arrowStroke = cloneStroke({
      id: shaftStroke.id,
      kind: shaftStroke.kind,
      color: shaftStroke.color,
      width: shaftStroke.width,
      opacity: shaftStroke.opacity,
      points: arrowResult.points.map(clonePoint),
      shape: arrowResult.shape,
      source: 'local',
    });
    this._strokes.splice(insertAt, 0, arrowStroke);

    const removedItems = [...existingRemoved, { index: newIdx, stroke: tipCopy }];
    const t0 = this._currentToken;
    const tMid = Symbol('state');
    this._currentToken = Symbol('state');
    this._undoStack.push({
      type: 'add',
      strokes: [cloneStroke(tipCopy)],
      prevToken: t0,
    });
    this._undoStack.push({
      type: 'replace',
      removedItems,
      addedStrokes: [cloneStroke(arrowStroke)],
      prevToken: tMid,
    });
    this._redoStack = [];
    this._lastCommittedStrokeTime = now;
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    this._onChange({
      added: [cloneStroke(arrowStroke)],
      removed: existingRemoved.map((it) => cloneStroke(it.stroke)),
    });
  }

  _commitRecognizedShape(freehandStroke, shapeStroke, now) {
    const idx = this._strokes.length;
    const t0 = this._currentToken;
    const tMid = Symbol('state');
    this._currentToken = Symbol('state');
    this._strokes.push(shapeStroke);
    this._undoStack.push({
      type: 'add',
      strokes: [cloneStroke(freehandStroke)],
      prevToken: t0,
    });
    this._undoStack.push({
      type: 'replace',
      removedItems: [{ index: idx, stroke: cloneStroke(freehandStroke) }],
      addedStrokes: [cloneStroke(shapeStroke)],
      prevToken: tMid,
    });
    this._redoStack = [];
    this._lastCommittedStrokeTime = now;
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    this._onChange({ added: [cloneStroke(shapeStroke)], removed: [] });
  }

  _cancelActiveInteractions(commitErase = false) {
    if (this._activePointerId !== null) {
      try {
        if (this._previewCanvas.hasPointerCapture?.(this._activePointerId)) {
          this._previewCanvas.releasePointerCapture(this._activePointerId);
        }
      } catch {}
    }

    let committedErase = false;
    if (commitErase && this._activeMode === 'erase' && this._eraseSession?.removedOrig.size > 0) {
      this._commitEraseSession(true);
      committedErase = true;
    }

    const hadDragTransform = Boolean(this._dragTransform);
    this._clearHoldShapeTimer();
    this._holdShapeState = null;
    this._shapeDraft = null;
    this._activePointerId = null;
    this._activeMode = null;
    this._activeStroke = null;
    this._lassoPoints = [];
    this._dragTransform = null;
    if (!committedErase) {
      this._eraseSession = null;
    }
    this._lastErasePos = null;
    this._eraserCursorPos = null;
    this._stopTouchScrolling();

    if (hadDragTransform) {
      this._renderMainCanvas();
    }
    this._renderPreviewOverlay();
  }

  _copySelection() {
    const sel = this._getSelectedStrokes();
    if (sel.length === 0) return false;
    this._clipboard = sel.map(cloneStroke);
    this._pasteCount = 0;
    this._pointerMovedSinceCopy = false;
    return true;
  }

  _cutSelection() {
    if (!this._copySelection()) return false;
    return this.deleteSelection();
  }

  _insertClonedStrokes(sourceStrokes, dx, dy) {
    if (!sourceStrokes || sourceStrokes.length === 0) return false;
    const inserted = sourceStrokes.map((s) => {
      const shifted = translateStroke(cloneStroke(s), dx, dy);
      shifted.id = globalThis.crypto.randomUUID();
      delete shifted.groupId;
      shifted.source = 'local';
      return shifted;
    });

    const prevToken = this._currentToken;
    this._currentToken = Symbol('state');
    for (const s of inserted) {
      this._strokes.push(s);
    }
    this._undoStack.push({
      type: 'add',
      strokes: inserted.map(cloneStroke),
      prevToken,
    });
    this._redoStack = [];
    this._selectedIds = new Set(inserted.map((s) => s.id));
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    this._renderPreviewOverlay();
    this._notifySelectionChange();
    this._onChange({ added: inserted.map(cloneStroke), removed: [] });
    return true;
  }

  _pasteClipboard() {
    if (this._clipboard.length === 0) return false;
    this._pasteCount += 1;
    let dx;
    let dy;
    if (this._pointerMovedSinceCopy && this._lastPointerPos) {
      const b = strokesBounds(this._clipboard, 0);
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const cascade = (this._pasteCount - 1) * 16;
      dx = this._lastPointerPos.x - cx + cascade;
      dy = this._lastPointerPos.y - cy + cascade;
    } else {
      dx = 20 * this._pasteCount;
      dy = 20 * this._pasteCount;
    }
    return this._insertClonedStrokes(this._clipboard, dx, dy);
  }

  _duplicateSelection() {
    const sel = this._getSelectedStrokes();
    if (sel.length === 0) return false;
    return this._insertClonedStrokes(sel, 20, 20);
  }

  _nudgeSelection(dx, dy) {
    if (this._selectedIds.size === 0 || (dx === 0 && dy === 0)) return false;
    const items = [];
    for (let i = 0; i < this._strokes.length; i++) {
      const s = this._strokes[i];
      if (!this._selectedIds.has(s.id)) continue;
      const before = cloneStroke(s);
      const after = cloneStroke(translateStroke(s, dx, dy));
      this._strokes[i] = after;
      items.push({ before, after });
    }
    if (items.length === 0) return false;

    const prevToken = this._currentToken;
    this._currentToken = Symbol('state');
    this._undoStack.push({
      type: 'update',
      items,
      prevToken,
    });
    this._redoStack = [];
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    this._renderPreviewOverlay();
    this._onChange({ added: [], removed: [], updated: items.map((it) => cloneStroke(it.after)) });
    return true;
  }

  _handleKeyDown(e) {
    if (this._destroyed || !this._enabled) return;
    const t = e.target;
    if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"]'))) {
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    const key = typeof e.key === 'string' ? e.key : '';
    const lower = key.toLowerCase();

    if (key === 'Escape') {
      if (
        this._activeMode === 'lasso-draw' ||
        this._activeMode === 'lasso-move' ||
        this._activeMode === 'lasso-scale' ||
        this._activeMode === 'shape-draw'
      ) {
        this._cancelActiveInteractions();
        e.preventDefault();
        e.stopPropagation?.();
        return;
      }
      if (this.hasSelection()) {
        this.clearSelection();
        e.preventDefault();
        e.stopPropagation?.();
      }
      return;
    }

    if (key === 'Shift' && this._activeMode === 'shape-draw' && this._shapeDraft) {
      this._updateShapeDraft(null, true);
      return;
    }

    if (key === 'Alt') {
      this._lastAltKey = true;
      if (this._activeMode === 'shape-draw' && this._shapeDraft) {
        this._updateShapeDraft(null, undefined, true);
      } else if ((this._activeMode === 'lasso-move' || this._activeMode === 'lasso-scale') && this._dragTransform) {
        this._updateSelectionTransform(null, true);
      }
      return;
    }

    if ((key === 'Delete' || key === 'Backspace') && !mod && !e.altKey) {
      if (this.hasSelection()) {
        this.deleteSelection();
        e.preventDefault();
      }
      return;
    }

    if (mod && !e.altKey && !e.shiftKey) {
      if (lower === 'c' && this.hasSelection()) {
        this._copySelection();
        e.preventDefault();
        return;
      }
      if (lower === 'x' && this.hasSelection()) {
        this._cutSelection();
        e.preventDefault();
        return;
      }
      if (lower === 'v' && this._clipboard.length > 0) {
        this._pasteClipboard();
        e.preventDefault();
        return;
      }
      if (lower === 'd' && this.hasSelection()) {
        this._duplicateSelection();
        e.preventDefault();
        return;
      }
    }

    if (!mod && !e.altKey && this.hasSelection()) {
      const step = e.shiftKey ? 10 : 1;
      if (key === 'ArrowLeft') {
        this._nudgeSelection(-step, 0);
        e.preventDefault();
      } else if (key === 'ArrowRight') {
        this._nudgeSelection(step, 0);
        e.preventDefault();
      } else if (key === 'ArrowUp') {
        this._nudgeSelection(0, -step);
        e.preventDefault();
      } else if (key === 'ArrowDown') {
        this._nudgeSelection(0, step);
        e.preventDefault();
      }
    }
  }

  _handleKeyUp(e) {
    if (this._destroyed || !this._enabled) return;
    if (e.key === 'Shift' && this._activeMode === 'shape-draw' && this._shapeDraft) {
      this._updateShapeDraft(null, false);
      return;
    }
    if (e.key === 'Alt') {
      this._lastAltKey = false;
      if (this._activeMode === 'shape-draw' && this._shapeDraft) {
        this._updateShapeDraft(null, undefined, false);
      } else if ((this._activeMode === 'lasso-move' || this._activeMode === 'lasso-scale') && this._dragTransform) {
        this._updateSelectionTransform(null, false);
      }
    }
  }

  _getPageScale() {
    if (this._zoomExplicit) return 1 / this._zoom;
    if (this._previewCanvas && this._canvasCssW > 0 && this._canvasCssH > 0) {
      const rect = this._previewCanvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return (this._canvasCssW / rect.width + this._canvasCssH / rect.height) / 2;
      }
    }
    return 1;
  }

  _getEraserRadius() {
    const scale = this._getPageScale();
    if (this._eraserMode === 'area') {
      return Math.max(1, (this._eraserSize / 2) * scale);
    }
    const baseRadius =
      this._tool.kind === 'eraser' && Number.isFinite(this._tool.width)
        ? Math.max(ERASER_RADIUS_PX, this._tool.width / 2)
        : ERASER_RADIUS_PX;
    return baseRadius * scale;
  }

  _unionRects(a, b) {
    if (!a) return b ? { left: b.left, top: b.top, width: b.width, height: b.height } : null;
    if (!b) return a;
    const right = Math.max(a.left + a.width, b.left + b.width);
    const bottom = Math.max(a.top + a.height, b.top + b.height);
    const left = Math.min(a.left, b.left);
    const top = Math.min(a.top, b.top);
    return { left, top, width: right - left, height: bottom - top };
  }

  _startEraseSession() {
    const origIndexById = new Map();
    for (let i = 0; i < this._strokes.length; i++) {
      origIndexById.set(this._strokes[i].id, i);
    }
    this._eraseSession = {
      origIndexById,
      removedOrig: new Map(),
      createdIds: new Set(),
    };
  }

  _eraseAlongSegment(fromPos, toPos, { deferRender = false } = {}) {
    if (this._strokes.length === 0 || !this._eraseSession || !toPos) return null;
    const e0 = fromPos || toPos;
    const e1 = toPos;
    const radius = this._getEraserRadius();
    const isArea = this._eraserMode === 'area';
    const session = this._eraseSession;

    const capBox = {
      left: Math.min(e0.x, e1.x) - radius,
      top: Math.min(e0.y, e1.y) - radius,
      width: Math.abs(e1.x - e0.x) + radius * 2,
      height: Math.abs(e1.y - e0.y) + radius * 2,
    };

    let dirtyRect = null;
    for (let i = this._strokes.length - 1; i >= 0; i--) {
      const stroke = this._strokes[i];
      const sBounds = this._getStrokeBounds(stroke);
      if (!rectsOverlap(sBounds, capBox)) continue;

      if (!isArea) {
        if (!hitTestCapsule(stroke, e0, e1, radius)) continue;
        this._strokes.splice(i, 1);
        if (session.createdIds.has(stroke.id)) {
          session.createdIds.delete(stroke.id);
        } else if (!session.removedOrig.has(stroke.id)) {
          session.removedOrig.set(stroke.id, {
            index: session.origIndexById.get(stroke.id) ?? i,
            stroke: cloneStroke(stroke),
          });
        }
        dirtyRect = this._unionRects(dirtyRect, sBounds);
        continue;
      }

      const res = eraseStrokeByCapsule(stroke, e0, e1, radius);
      if (!res.hit) continue;

      if (session.createdIds.has(stroke.id)) {
        session.createdIds.delete(stroke.id);
      } else if (!session.removedOrig.has(stroke.id)) {
        session.removedOrig.set(stroke.id, {
          index: session.origIndexById.get(stroke.id) ?? i,
          stroke: cloneStroke(stroke),
        });
      }

      this._strokes.splice(i, 1, ...res.strokes);
      for (const next of res.strokes) {
        session.createdIds.add(next.id);
      }

      if (res.strokes.length === 0 || (sBounds.width <= 400 && sBounds.height <= 400)) {
        dirtyRect = this._unionRects(dirtyRect, sBounds);
      } else {
        const pad = maxStrokeHalfWidth(stroke) + 16;
        dirtyRect = this._unionRects(dirtyRect, {
          left: capBox.left - pad,
          top: capBox.top - pad,
          width: capBox.width + pad * 2,
          height: capBox.height + pad * 2,
        });
      }
    }

    if (dirtyRect && !deferRender) {
      this._renderMainCanvas(dirtyRect);
    }
    return dirtyRect;
  }

  _commitEraseSession(skipPreview = false) {
    const session = this._eraseSession;
    this._eraseSession = null;
    if (!session || session.removedOrig.size === 0) {
      if (!skipPreview) this._renderPreviewOverlay();
      return;
    }

    const removedItems = Array.from(session.removedOrig.values())
      .sort((a, b) => a.index - b.index);
    const addedStrokes = this._strokes
      .filter((s) => session.createdIds.has(s.id))
      .map(cloneStroke);

    const prevToken = this._currentToken;
    this._currentToken = Symbol('state');

    if (addedStrokes.length === 0) {
      const items = [...removedItems].reverse();
      this._undoStack.push({
        type: 'erase',
        items,
        strokes: items.map((it) => it.stroke),
        prevToken,
      });
    } else {
      this._undoStack.push({
        type: 'replace',
        removedItems,
        addedStrokes,
        prevToken,
      });
    }
    this._redoStack = [];

    const selChanged = this._pruneSelection();
    this._recomputeLogicalSize();
    this._renderMainCanvas();
    if (!skipPreview) this._renderPreviewOverlay();
    if (selChanged) this._notifySelectionChange();
    this._onChange({
      added: addedStrokes.map(cloneStroke),
      removed: removedItems.map((it) => cloneStroke(it.stroke)),
    });
  }
}
