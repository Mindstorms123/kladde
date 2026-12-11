/**
 * Pure geometry helpers for Smart Guides ("Einrasten") and snap targets.
 * Contains no DOM accesses so it can be imported directly in Node.js.
 */

import { clusterStrokes } from './render.js';
import { sampleArrowPoints, samplePolyline } from './shapes.js';
import { translateShapeMeta } from './lasso.js';

const DEG = Math.PI / 180;
const MIN_EQUAL_SIZE_PX = 6;
const MIN_SPACING_GAP_PX = 2;
const GUIDE_OVERHANG_PX = 10;

function makeRect(left, top, width, height) {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  return {
    left,
    top,
    width: w,
    height: h,
    right: left + w,
    bottom: top + h,
    cx: left + w / 2,
    cy: top + h / 2,
  };
}

function pointsFastBounds(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return makeRect(0, 0, 0, 0);
  return makeRect(minX, minY, maxX - minX, maxY - minY);
}

function rectsIntersect(a, b) {
  return (
    a.left <= b.left + b.width &&
    a.left + a.width >= b.left &&
    a.top <= b.top + b.height &&
    a.top + a.height >= b.top
  );
}

/**
 * Extracts tight geometric bounds and anchor points (corners, endpoints, edge midpoints)
 * from a stroke with optional `.shape` metadata.
 */
export function extractShapeGeometry(stroke) {
  const sh = stroke?.shape;
  if (!sh || typeof sh !== 'object') {
    const rect = pointsFastBounds(stroke?.points || []);
    return { rect, points: [] };
  }

  if ((sh.type === 'line' || sh.type === 'arrow' || sh.type === 'double-arrow') && sh.start && sh.end) {
    const a = sh.start;
    const b = sh.end;
    const minX = Math.min(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxX = Math.max(a.x, b.x);
    const maxY = Math.max(a.y, b.y);
    const rect = makeRect(minX, minY, maxX - minX, maxY - minY);
    const points = [
      { x: a.x, y: a.y, role: 'endpoint' },
      { x: b.x, y: b.y, role: 'endpoint' },
      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, role: 'midpoint' },
    ];
    return { rect, points };
  }

  if (Array.isArray(sh.vertices) && sh.vertices.length >= 2) {
    const verts = sh.vertices;
    const rect = pointsFastBounds(verts);
    const points = [];
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      points.push({ x: a.x, y: a.y, role: 'corner' });
      points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, role: 'midpoint' });
    }
    return { rect, points };
  }

  if ((sh.type === 'rectangle' || sh.type === 'square') && Number.isFinite(sh.left) && Number.isFinite(sh.top)) {
    const rect = makeRect(sh.left, sh.top, sh.width || 0, sh.height || 0);
    const points = [
      { x: rect.left, y: rect.top, role: 'corner' },
      { x: rect.right, y: rect.top, role: 'corner' },
      { x: rect.right, y: rect.bottom, role: 'corner' },
      { x: rect.left, y: rect.bottom, role: 'corner' },
      { x: rect.cx, y: rect.top, role: 'midpoint' },
      { x: rect.right, y: rect.cy, role: 'midpoint' },
      { x: rect.cx, y: rect.bottom, role: 'midpoint' },
      { x: rect.left, y: rect.cy, role: 'midpoint' },
    ];
    return { rect, points };
  }

  if (sh.type === 'circle' && Number.isFinite(sh.cx) && Number.isFinite(sh.cy) && Number.isFinite(sh.r)) {
    const r = Math.max(0, sh.r);
    const rect = makeRect(sh.cx - r, sh.cy - r, r * 2, r * 2);
    const points = [
      { x: sh.cx, y: sh.cy - r, role: 'midpoint' },
      { x: sh.cx + r, y: sh.cy, role: 'midpoint' },
      { x: sh.cx, y: sh.cy + r, role: 'midpoint' },
      { x: sh.cx - r, y: sh.cy, role: 'midpoint' },
    ];
    return { rect, points };
  }

  if (sh.type === 'ellipse' && Number.isFinite(sh.cx) && Number.isFinite(sh.cy)) {
    const rx = Math.max(0, sh.rx || 0);
    const ry = Math.max(0, sh.ry || 0);
    const angle = Number.isFinite(sh.angle) ? sh.angle : 0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const hw = Math.hypot(rx * cosA, ry * sinA);
    const hh = Math.hypot(rx * sinA, ry * cosA);
    const rect = makeRect(sh.cx - hw, sh.cy - hh, hw * 2, hh * 2);
    const points = [
      { x: sh.cx + rx * cosA, y: sh.cy + rx * sinA, role: 'midpoint' },
      { x: sh.cx - rx * cosA, y: sh.cy - rx * sinA, role: 'midpoint' },
      { x: sh.cx - ry * sinA, y: sh.cy + ry * cosA, role: 'midpoint' },
      { x: sh.cx + ry * sinA, y: sh.cy - ry * cosA, role: 'midpoint' },
    ];
    return { rect, points };
  }

  const rect = pointsFastBounds(stroke?.points || []);
  return { rect, points: [] };
}

/**
 * Computes the combined geometric bounding box of a set of strokes (without UI margin).
 *
 * @param {Array<object>} strokes
 * @returns {{ left: number, top: number, width: number, height: number, right: number, bottom: number, cx: number, cy: number } | null}
 */
export function strokesGeometricBounds(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    if (!s || !Array.isArray(s.points) || s.points.length === 0) continue;
    const { rect } = extractShapeGeometry(s);
    if (rect.left < minX) minX = rect.left;
    if (rect.top < minY) minY = rect.top;
    if (rect.right > maxX) maxX = rect.right;
    if (rect.bottom > maxY) maxY = rect.bottom;
  }
  if (!Number.isFinite(minX)) return null;
  return makeRect(minX, minY, maxX - minX, maxY - minY);
}

function addObjectTargets(targets, id, isShape, rect, points) {
  targets.objects.push({ id, isShape, rect });

  targets.xLines.push({ value: rect.left, minY: rect.top, maxY: rect.bottom, kind: 'left', objectId: id });
  if (rect.width > 1e-3) {
    targets.xLines.push({ value: rect.cx, minY: rect.top, maxY: rect.bottom, kind: 'center', objectId: id });
    targets.xLines.push({ value: rect.right, minY: rect.top, maxY: rect.bottom, kind: 'right', objectId: id });
  }

  targets.yLines.push({ value: rect.top, minX: rect.left, maxX: rect.right, kind: 'top', objectId: id });
  if (rect.height > 1e-3) {
    targets.yLines.push({ value: rect.cy, minX: rect.left, maxX: rect.right, kind: 'center', objectId: id });
    targets.yLines.push({ value: rect.bottom, minX: rect.left, maxX: rect.right, kind: 'bottom', objectId: id });
  }

  for (const p of points) {
    targets.points.push({ x: p.x, y: p.y, role: p.role || 'corner', objectId: id });
  }
}

function isAxesOrGridSubStroke(stroke) {
  const t = stroke?.shape?.type;
  return t === 'grid-line' || t === 'axis-x' || t === 'axis-y';
}

/**
 * Collects snap candidates (edges, centers, corners/endpoints, object bounds) from strokes,
 * excluding specified stroke IDs and optionally restricting to nearby visible strokes.
 *
 * @param {Array<object>} strokes
 * @param {Set<string> | Array<string> | null} [excludeIds=null]
 * @param {{ viewBounds?: { left: number, top: number, width: number, height: number }, viewPadding?: number, clusterMargin?: number }} [options={}]
 * @returns {{ objects: Array<object>, xLines: Array<object>, yLines: Array<object>, points: Array<object> }}
 */
export function collectSnapTargets(strokes, excludeIds = null, options = {}) {
  const targets = { objects: [], xLines: [], yLines: [], points: [] };
  if (!Array.isArray(strokes) || strokes.length === 0) return targets;

  const excluded = excludeIds instanceof Set
    ? excludeIds
    : new Set(Array.isArray(excludeIds) ? excludeIds : []);

  const viewPadding = Number.isFinite(options.viewPadding) ? options.viewPadding : 400;
  const vb = options.viewBounds && options.viewBounds.width > 0 && options.viewBounds.height > 0
    ? {
        left: options.viewBounds.left - viewPadding,
        top: options.viewBounds.top - viewPadding,
        width: options.viewBounds.width + viewPadding * 2,
        height: options.viewBounds.height + viewPadding * 2,
      }
    : null;

  const shapeStrokes = [];
  const gridStrokes = [];
  const freehandStrokes = [];

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s || excluded.has(s.id)) continue;
    if (!Array.isArray(s.points) || s.points.length === 0) continue;

    if (vb) {
      const approx = pointsFastBounds(s.points);
      if (!rectsIntersect(approx, vb)) continue;
    }

    if (s.shape && isAxesOrGridSubStroke(s)) {
      gridStrokes.push(s);
    } else if (s.shape) {
      shapeStrokes.push(s);
    } else {
      freehandStrokes.push(s);
    }
  }

  for (let i = 0; i < shapeStrokes.length; i++) {
    const s = shapeStrokes[i];
    const { rect, points } = extractShapeGeometry(s);
    addObjectTargets(targets, s.id || `shape-${i}`, true, rect, points);
  }

  if (gridStrokes.length > 0) {
    const gridGroups = clusterStrokes(gridStrokes, 8);
    for (let i = 0; i < gridGroups.length; i++) {
      const grp = gridGroups[i];
      const rect = strokesGeometricBounds(grp);
      if (!rect) continue;
      const pts = [
        { x: rect.cx, y: rect.top, role: 'endpoint' },
        { x: rect.cx, y: rect.bottom, role: 'endpoint' },
        { x: rect.left, y: rect.cy, role: 'endpoint' },
        { x: rect.right, y: rect.cy, role: 'endpoint' },
        { x: rect.cx, y: rect.cy, role: 'midpoint' },
      ];
      addObjectTargets(targets, `grid-${i}`, true, rect, pts);
    }
  }

  if (freehandStrokes.length > 0) {
    const clusterMargin = Number.isFinite(options.clusterMargin) ? options.clusterMargin : 24;
    const groups = clusterStrokes(freehandStrokes, clusterMargin);
    for (let i = 0; i < groups.length; i++) {
      const rect = strokesGeometricBounds(groups[i]);
      if (!rect) continue;
      addObjectTargets(targets, `group-${i}`, false, rect, []);
    }
  }

  return targets;
}

/**
 * Snaps a segment's angle (from `a` to `b`) to multiples of 45 degrees (0, 45, 90, 135, 180, ...)
 * when within `tolDeg`, returning the corrected endpoint and a dashed axis extension guide.
 *
 * @param {{ x: number, y: number }} a
 * @param {{ x: number, y: number }} b
 * @param {number} [tolDeg=5]
 */
export function snapAngle(a, b, tolDeg = 5) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return {
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      snapped: false,
      angleDeg: 0,
      angleRad: 0,
      guides: [],
    };
  }

  const angle = Math.atan2(dy, dx);
  const step = Math.PI / 4;
  const nearest = Math.round(angle / step) * step;
  const tolRad = Math.max(0, tolDeg) * DEG;

  if (Math.abs(angle - nearest) > tolRad) {
    return {
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      snapped: false,
      angleDeg: (angle * 180) / Math.PI,
      angleRad: angle,
      guides: [],
    };
  }

  const cosA = Math.abs(Math.cos(nearest)) < 1e-12 ? 0 : Math.cos(nearest);
  const sinA = Math.abs(Math.sin(nearest)) < 1e-12 ? 0 : Math.sin(nearest);
  const snappedB = {
    x: a.x + cosA * len,
    y: a.y + sinA * len,
  };

  const ext = 32;
  const guide = {
    kind: 'angle',
    x1: a.x - cosA * ext,
    y1: a.y - sinA * ext,
    x2: snappedB.x + cosA * ext,
    y2: snappedB.y + sinA * ext,
    angleDeg: Math.round((nearest * 180) / Math.PI),
  };

  return {
    a: { x: a.x, y: a.y },
    b: snappedB,
    snapped: true,
    angleDeg: guide.angleDeg,
    angleRad: nearest,
    guides: [guide],
  };
}

/**
 * Snaps a point `p` to the closest corner, endpoint, or edge midpoint in `targets` within `tolerance`.
 *
 * @param {{ x: number, y: number }} p
 * @param {{ points?: Array<{ x: number, y: number, role?: string, objectId?: string }> }} targets
 * @param {number} [tolerance=6]
 */
export function snapPoint(p, targets, tolerance = 6) {
  const pts = targets?.points;
  if (!p || !Array.isArray(pts) || pts.length === 0 || tolerance < 0) {
    return { x: p?.x ?? 0, y: p?.y ?? 0, snapped: false, dist: Infinity, target: null, guides: [] };
  }

  let best = null;
  let bestDist = tolerance;
  for (let i = 0; i < pts.length; i++) {
    const t = pts[i];
    const d = Math.hypot(t.x - p.x, t.y - p.y);
    if (d <= bestDist) {
      bestDist = d;
      best = t;
    }
  }

  if (!best) {
    return { x: p.x, y: p.y, snapped: false, dist: Infinity, target: null, guides: [] };
  }

  return {
    x: best.x,
    y: best.y,
    snapped: true,
    dist: bestDist,
    target: best,
    guides: [{ kind: 'point', x: best.x, y: best.y, role: best.role || 'corner' }],
  };
}

function intervalsOverlap(a1, a2, b1, b2) {
  return Math.min(a2, b2) > Math.max(a1, b1);
}

function findEqualSpacingAxis(rect, objects, axis, tolerance, options = {}) {
  if (!Array.isArray(objects) || objects.length < 2) return null;

  const isX = axis === 'x';
  const rMin = isX ? rect.left : rect.top;
  const rMax = isX ? rect.right : rect.bottom;
  const rSize = isX ? rect.width : rect.height;
  const rCrossMin = isX ? rect.top : rect.left;
  const rCrossMax = isX ? rect.bottom : rect.right;

  const mode = options.mode === 'resize' ? 'resize' : 'move';
  const fixedMin = Boolean(options.fixedMin);
  const fixedMax = Boolean(options.fixedMax);

  // Objects in the same row/column band as `rect`
  const band = [];
  for (const obj of objects) {
    const o = obj.rect;
    const oCrossMin = isX ? o.top : o.left;
    const oCrossMax = isX ? o.bottom : o.right;
    if (intervalsOverlap(rCrossMin, rCrossMax, oCrossMin, oCrossMax)) {
      band.push(o);
    }
  }
  if (band.length < 2) return null;

  band.sort((a, b) => (isX ? a.left - b.left : a.top - b.top));

  let best = null;

  const consider = (delta, gap, segs) => {
    const absD = Math.abs(delta);
    if (absD > tolerance) return;
    if (!best || absD < best.absDelta - 1e-4) {
      best = { delta, absDelta: absD, gap, segs };
    }
  };

  for (let i = 0; i < band.length; i++) {
    const a = band[i];
    const aMax = isX ? a.right : a.bottom;
    for (let j = i + 1; j < band.length; j++) {
      const b = band[j];
      const bMin = isX ? b.left : b.top;
      const bMax = isX ? b.right : b.bottom;
      const gap = bMin - aMax;
      if (gap < MIN_SPACING_GAP_PX) continue;

      // Ensure no third object in the band overlaps the open interval (aMax, bMin)
      let blocked = false;
      for (let k = 0; k < band.length; k++) {
        if (k === i || k === j) continue;
        const m = band[k];
        const mMin = isX ? m.left : m.top;
        const mMax = isX ? m.right : m.bottom;
        if (mMax > aMax + 1 && mMin < bMin - 1) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const crossMidAB = isX
        ? (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2
        : (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;

      const aCrossMid = isX
        ? (Math.max(a.top, rCrossMin) + Math.min(a.bottom, rCrossMax)) / 2
        : (Math.max(a.left, rCrossMin) + Math.min(a.right, rCrossMax)) / 2;

      const bCrossMid = isX
        ? (Math.max(b.top, rCrossMin) + Math.min(b.bottom, rCrossMax)) / 2
        : (Math.max(b.left, rCrossMin) + Math.min(b.right, rCrossMax)) / 2;

      // 1. Rect to the right/below B: expected rMin = bMax + gap
      if (mode === 'move' || !fixedMin) {
        const expectedMin = bMax + gap;
        const delta = expectedMin - rMin;
        const seg1 = isX
          ? { x1: aMax, y1: crossMidAB, x2: bMin, y2: crossMidAB }
          : { x1: crossMidAB, y1: aMax, x2: crossMidAB, y2: bMin };
        const seg2 = isX
          ? { x1: bMax, y1: bCrossMid, x2: expectedMin, y2: bCrossMid }
          : { x1: bCrossMid, y1: bMax, x2: bCrossMid, y2: expectedMin };
        consider(delta, gap, [seg1, seg2]);
      }

      // 2. Rect to the left/above A: expected rMax = aMin - gap
      const aMin = isX ? a.left : a.top;
      if (mode === 'move' || !fixedMax) {
        const expectedMax = aMin - gap;
        const delta = expectedMax - rMax;
        const seg1 = isX
          ? { x1: expectedMax, y1: aCrossMid, x2: aMin, y2: aCrossMid }
          : { x1: aCrossMid, y1: expectedMax, x2: aCrossMid, y2: aMin };
        const seg2 = isX
          ? { x1: aMax, y1: crossMidAB, x2: bMin, y2: crossMidAB }
          : { x1: crossMidAB, y1: aMax, x2: crossMidAB, y2: bMin };
        consider(delta, gap, [seg1, seg2]);
      }

      // 3. Rect strictly between A and B (only when moving)
      if (mode === 'move' && gap > rSize + MIN_SPACING_GAP_PX * 2) {
        const halfGap = (gap - rSize) / 2;
        const expectedMin = aMax + halfGap;
        const delta = expectedMin - rMin;
        const expectedMax = expectedMin + rSize;
        const seg1 = isX
          ? { x1: aMax, y1: aCrossMid, x2: expectedMin, y2: aCrossMid }
          : { x1: aCrossMid, y1: aMax, x2: aCrossMid, y2: expectedMin };
        const seg2 = isX
          ? { x1: expectedMax, y1: bCrossMid, x2: bMin, y2: bCrossMid }
          : { x1: bCrossMid, y1: expectedMax, x2: bCrossMid, y2: bMin };
        consider(delta, halfGap, [seg1, seg2]);
      }
    }
  }

  return best;
}

/**
 * Checks whether `rect` can snap to equal horizontal or vertical spacing relative to
 * two objects already arranged in a row or column.
 *
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {{ objects?: Array<object> }} targets
 * @param {number} [tolerance=6]
 * @param {object} [options={}]
 */
export function equalSpacing(rect, targets, tolerance = 6, options = {}) {
  const norm = makeRect(rect.left, rect.top, rect.width, rect.height);
  const objects = targets?.objects || [];
  if (objects.length < 2 || tolerance < 0) {
    return { rect: norm, dx: 0, dy: 0, snappedX: false, snappedY: false, snapped: false, guides: [] };
  }

  const xMatch = findEqualSpacingAxis(norm, objects, 'x', tolerance, options);
  const yMatch = findEqualSpacingAxis(norm, objects, 'y', tolerance, options);

  const dx = xMatch ? xMatch.delta : 0;
  const dy = yMatch ? yMatch.delta : 0;
  const guides = [];
  if (xMatch) {
    guides.push({
      kind: 'spacing',
      axis: 'x',
      gap: xMatch.gap,
      segments: xMatch.segs.map((s) => ({ ...s, y1: s.y1 + (yMatch ? dy * 0.5 : 0), y2: s.y2 + (yMatch ? dy * 0.5 : 0) })),
    });
  }
  if (yMatch) {
    guides.push({
      kind: 'spacing',
      axis: 'y',
      gap: yMatch.gap,
      segments: yMatch.segs.map((s) => ({ ...s, x1: s.x1 + (xMatch ? dx * 0.5 : 0), x2: s.x2 + (xMatch ? dx * 0.5 : 0) })),
    });
  }

  const outRect = makeRect(norm.left + dx, norm.top + dy, norm.width, norm.height);
  return {
    rect: outRect,
    dx,
    dy,
    snappedX: Boolean(xMatch),
    snappedY: Boolean(yMatch),
    snapped: Boolean(xMatch || yMatch),
    guides,
  };
}

function buildAlignGuides(snappedRect, targets, snappedX, snappedY) {
  const guides = [];
  const eps = 0.5;

  if (snappedX && Array.isArray(targets?.xLines)) {
    const xKeys = [snappedRect.left, snappedRect.cx, snappedRect.right];
    const matchedByVal = new Map();
    for (const line of targets.xLines) {
      for (const xk of xKeys) {
        if (Math.abs(line.value - xk) <= eps) {
          const bucketKey = Math.round(xk * 100);
          let entry = matchedByVal.get(bucketKey);
          if (!entry) {
            entry = { value: xk, minY: snappedRect.top, maxY: snappedRect.bottom };
            matchedByVal.set(bucketKey, entry);
          }
          if (line.minY < entry.minY) entry.minY = line.minY;
          if (line.maxY > entry.maxY) entry.maxY = line.maxY;
        }
      }
    }
    for (const entry of matchedByVal.values()) {
      guides.push({
        kind: 'align',
        axis: 'x',
        value: entry.value,
        x1: entry.value,
        y1: entry.minY - GUIDE_OVERHANG_PX,
        x2: entry.value,
        y2: entry.maxY + GUIDE_OVERHANG_PX,
      });
    }
  }

  if (snappedY && Array.isArray(targets?.yLines)) {
    const yKeys = [snappedRect.top, snappedRect.cy, snappedRect.bottom];
    const matchedByVal = new Map();
    for (const line of targets.yLines) {
      for (const yk of yKeys) {
        if (Math.abs(line.value - yk) <= eps) {
          const bucketKey = Math.round(yk * 100);
          let entry = matchedByVal.get(bucketKey);
          if (!entry) {
            entry = { value: yk, minX: snappedRect.left, maxX: snappedRect.right };
            matchedByVal.set(bucketKey, entry);
          }
          if (line.minX < entry.minX) entry.minX = line.minX;
          if (line.maxX > entry.maxX) entry.maxX = line.maxX;
        }
      }
    }
    for (const entry of matchedByVal.values()) {
      guides.push({
        kind: 'align',
        axis: 'y',
        value: entry.value,
        x1: entry.minX - GUIDE_OVERHANG_PX,
        y1: entry.value,
        x2: entry.maxX + GUIDE_OVERHANG_PX,
        y2: entry.value,
      });
    }
  }

  return guides;
}

function buildSizeGuides(snappedRect, objects, matchWidth, matchHeight) {
  const guides = [];
  const eps = 0.5;
  const offset = 10;

  if (matchWidth) {
    let refObj = null;
    let bestDist = Infinity;
    for (const o of objects) {
      if (o.rect.width < MIN_EQUAL_SIZE_PX) continue;
      if (Math.abs(o.rect.width - snappedRect.width) <= eps) {
        const d = Math.hypot(o.rect.cx - snappedRect.cx, o.rect.cy - snappedRect.cy);
        if (d < bestDist) {
          bestDist = d;
          refObj = o.rect;
        }
      }
    }
    if (refObj) {
      const yRef = refObj.bottom + offset;
      const yCur = snappedRect.bottom + offset;
      guides.push({
        kind: 'size',
        axis: 'w',
        size: snappedRect.width,
        segments: [
          { x1: refObj.left, y1: yRef, x2: refObj.right, y2: yRef },
          { x1: snappedRect.left, y1: yCur, x2: snappedRect.right, y2: yCur },
        ],
      });
    }
  }

  if (matchHeight) {
    let refObj = null;
    let bestDist = Infinity;
    for (const o of objects) {
      if (o.rect.height < MIN_EQUAL_SIZE_PX) continue;
      if (Math.abs(o.rect.height - snappedRect.height) <= eps) {
        const d = Math.hypot(o.rect.cx - snappedRect.cx, o.rect.cy - snappedRect.cy);
        if (d < bestDist) {
          bestDist = d;
          refObj = o.rect;
        }
      }
    }
    if (refObj) {
      const xRef = refObj.right + offset;
      const xCur = snappedRect.right + offset;
      guides.push({
        kind: 'size',
        axis: 'h',
        size: snappedRect.height,
        segments: [
          { x1: xRef, y1: refObj.top, x2: xRef, y2: refObj.bottom },
          { x1: xCur, y1: snappedRect.top, x2: xCur, y2: snappedRect.bottom },
        ],
      });
    }
  }

  return guides;
}

/**
 * Snaps a rectangle against target edges/centers, equal spacing, and (in resize mode) equal width/height.
 *
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {{ objects?: Array<object>, xLines?: Array<object>, yLines?: Array<object> }} targets
 * @param {number} [tolerance=6]
 * @param {{ mode?: 'move' | 'resize', fixedEdges?: { left?: boolean, right?: boolean, top?: boolean, bottom?: boolean }, equalSize?: boolean, equalSpacing?: boolean }} [options={}]
 */
export function snapRect(rect, targets, tolerance = 6, options = {}) {
  const norm = makeRect(rect.left, rect.top, rect.width, rect.height);
  if (!targets || tolerance < 0) {
    return { rect: norm, dx: 0, dy: 0, snappedX: false, snappedY: false, snapped: false, guides: [] };
  }

  const mode = options.mode === 'resize' ? 'resize' : 'move';
  const fixed = options.fixedEdges || {};
  const checkSpacing = options.equalSpacing !== false;
  const checkSize = options.equalSize !== undefined ? Boolean(options.equalSize) : mode === 'resize';

  const xLines = targets.xLines || [];
  const yLines = targets.yLines || [];
  const objects = targets.objects || [];

  let bestX = null; // { delta, absDelta, kind: 'align'|'spacing'|'size' }
  let bestY = null;

  const considerX = (delta, kind) => {
    const absD = Math.abs(delta);
    if (absD > tolerance) return;
    if (!bestX || absD < bestX.absDelta - 1e-4) {
      bestX = { delta, absDelta: absD, kind };
    }
  };
  const considerY = (delta, kind) => {
    const absD = Math.abs(delta);
    if (absD > tolerance) return;
    if (!bestY || absD < bestY.absDelta - 1e-4) {
      bestY = { delta, absDelta: absD, kind };
    }
  };

  if (mode === 'move') {
    const xKeys = [norm.left, norm.cx, norm.right];
    for (let i = 0; i < xLines.length; i++) {
      const val = xLines[i].value;
      for (let k = 0; k < 3; k++) {
        considerX(val - xKeys[k], 'align');
      }
    }
    const yKeys = [norm.top, norm.cy, norm.bottom];
    for (let i = 0; i < yLines.length; i++) {
      const val = yLines[i].value;
      for (let k = 0; k < 3; k++) {
        considerY(val - yKeys[k], 'align');
      }
    }

    if (checkSpacing && objects.length >= 2) {
      const spX = findEqualSpacingAxis(norm, objects, 'x', tolerance, { mode: 'move' });
      if (spX) considerX(spX.delta, 'spacing');
      const spY = findEqualSpacingAxis(norm, objects, 'y', tolerance, { mode: 'move' });
      if (spY) considerY(spY.delta, 'spacing');
    }

    const dx = bestX ? bestX.delta : 0;
    const dy = bestY ? bestY.delta : 0;
    const snappedRect = makeRect(norm.left + dx, norm.top + dy, norm.width, norm.height);

    const guides = buildAlignGuides(snappedRect, targets, Boolean(bestX), Boolean(bestY));
    if (checkSpacing && objects.length >= 2) {
      const spRes = equalSpacing(snappedRect, targets, 0.5, { mode: 'move' });
      if (bestX?.kind === 'spacing') {
        for (const g of spRes.guides) if (g.axis === 'x') guides.push(g);
      }
      if (bestY?.kind === 'spacing') {
        for (const g of spRes.guides) if (g.axis === 'y') guides.push(g);
      }
    }

    return {
      rect: snappedRect,
      dx,
      dy,
      snappedX: Boolean(bestX),
      snappedY: Boolean(bestY),
      snapped: Boolean(bestX || bestY),
      guides,
    };
  }

  // Resize mode: anchored on fixed edges, moving opposite edges
  const moveLeft = !fixed.left;
  const moveRight = !fixed.right;
  const moveTop = !fixed.top;
  const moveBottom = !fixed.bottom;

  if (moveLeft !== moveRight) {
    const movingEdge = moveRight ? norm.right : norm.left;
    const sign = moveRight ? 1 : -1;
    for (let i = 0; i < xLines.length; i++) {
      const val = xLines[i].value;
      // Moving edge aligns directly
      considerX(val - movingEdge, 'align');
      // Resulting center aligns: (fixed + moving + delta)/2 = val => delta = 2*(val - cx)
      considerX(2 * (val - norm.cx), 'align');
    }
    if (checkSize) {
      for (let i = 0; i < objects.length; i++) {
        const w = objects[i].rect.width;
        if (w < MIN_EQUAL_SIZE_PX) continue;
        considerX(sign * (w - norm.width), 'size');
      }
    }
    if (checkSpacing && objects.length >= 2) {
      const spX = findEqualSpacingAxis(norm, objects, 'x', tolerance, {
        mode: 'resize',
        fixedMin: fixed.left,
        fixedMax: fixed.right,
      });
      if (spX) considerX(spX.delta, 'spacing');
    }
  }

  if (moveTop !== moveBottom) {
    const movingEdge = moveBottom ? norm.bottom : norm.top;
    const sign = moveBottom ? 1 : -1;
    for (let i = 0; i < yLines.length; i++) {
      const val = yLines[i].value;
      considerY(val - movingEdge, 'align');
      considerY(2 * (val - norm.cy), 'align');
    }
    if (checkSize) {
      for (let i = 0; i < objects.length; i++) {
        const h = objects[i].rect.height;
        if (h < MIN_EQUAL_SIZE_PX) continue;
        considerY(sign * (h - norm.height), 'size');
      }
    }
    if (checkSpacing && objects.length >= 2) {
      const spY = findEqualSpacingAxis(norm, objects, 'y', tolerance, {
        mode: 'resize',
        fixedMin: fixed.top,
        fixedMax: fixed.bottom,
      });
      if (spY) considerY(spY.delta, 'spacing');
    }
  }

  let newLeft = norm.left;
  let newRight = norm.right;
  let newTop = norm.top;
  let newBottom = norm.bottom;

  const dx = bestX ? bestX.delta : 0;
  const dy = bestY ? bestY.delta : 0;

  if (bestX) {
    if (moveRight && !moveLeft) newRight = Math.max(newLeft + 1, newRight + dx);
    else if (moveLeft && !moveRight) newLeft = Math.min(newRight - 1, newLeft + dx);
  }
  if (bestY) {
    if (moveBottom && !moveTop) newBottom = Math.max(newTop + 1, newBottom + dy);
    else if (moveTop && !moveBottom) newTop = Math.min(newBottom - 1, newTop + dy);
  }

  const snappedRect = makeRect(newLeft, newTop, newRight - newLeft, newBottom - newTop);
  const guides = buildAlignGuides(snappedRect, targets, Boolean(bestX), Boolean(bestY));

  if (checkSize && (bestX?.kind === 'size' || bestY?.kind === 'size')) {
    guides.push(...buildSizeGuides(snappedRect, objects, bestX?.kind === 'size', bestY?.kind === 'size'));
  }

  if (checkSpacing && objects.length >= 2) {
    const spRes = equalSpacing(snappedRect, targets, 0.5, { mode: 'move' });
    for (const g of spRes.guides) guides.push(g);
  }

  return {
    rect: snappedRect,
    dx,
    dy,
    snappedX: Boolean(bestX),
    snappedY: Boolean(bestY),
    snapped: Boolean(bestX || bestY),
    guides,
  };
}

/**
 * Snaps proportional scaling around `anchor` (preserving aspect ratio) to align moving edges,
 * centers, or match a neighbor's width/height.
 *
 * @param {{ left: number, top: number, width: number, height: number, right?: number, bottom?: number }} origRect
 * @param {{ x: number, y: number }} anchor
 * @param {'nw'|'ne'|'sw'|'se'} corner
 * @param {number} rawScale
 * @param {{ objects?: Array<object>, xLines?: Array<object>, yLines?: Array<object> }} targets
 * @param {number} [tolerance=6]
 * @param {number} [minScale=0.1]
 */
export function snapScale(origRect, anchor, corner, rawScale, targets, tolerance = 6, minScale = 0.1) {
  const orig = makeRect(origRect.left, origRect.top, origRect.width, origRect.height);
  const rectAtScale = (sc) => {
    const l = anchor.x + (orig.left - anchor.x) * sc;
    const t = anchor.y + (orig.top - anchor.y) * sc;
    const r = anchor.x + (orig.right - anchor.x) * sc;
    const b = anchor.y + (orig.bottom - anchor.y) * sc;
    return makeRect(Math.min(l, r), Math.min(t, b), Math.abs(r - l), Math.abs(b - t));
  };

  const rawRect = rectAtScale(rawScale);
  if (!targets || tolerance < 0) {
    return { scale: rawScale, rect: rawRect, snapped: false, guides: [] };
  }

  const moveRight = corner === 'ne' || corner === 'se';
  const moveBottom = corner === 'sw' || corner === 'se';
  const origEdgeX = moveRight ? orig.right : orig.left;
  const origEdgeY = moveBottom ? orig.bottom : orig.top;
  const spanX = origEdgeX - anchor.x;
  const spanY = origEdgeY - anchor.y;
  const rawEdgeX = moveRight ? rawRect.right : rawRect.left;
  const rawEdgeY = moveBottom ? rawRect.bottom : rawRect.top;

  let best = null; // { scale, err, kind, axis }

  const consider = (candScale, err, kind, axis) => {
    if (!Number.isFinite(candScale) || candScale < minScale) return;
    if (err > tolerance) return;
    if (!best || err < best.err - 1e-4) {
      best = { scale: candScale, err, kind, axis };
    }
  };

  if (Math.abs(spanX) > 1e-4) {
    for (const line of targets.xLines || []) {
      const cand = (line.value - anchor.x) / spanX;
      consider(cand, Math.abs(line.value - rawEdgeX), 'align', 'x');
    }
  }
  if (Math.abs(spanY) > 1e-4) {
    for (const line of targets.yLines || []) {
      const cand = (line.value - anchor.y) / spanY;
      consider(cand, Math.abs(line.value - rawEdgeY), 'align', 'y');
    }
  }

  for (const obj of targets.objects || []) {
    if (orig.width > 1 && obj.rect.width >= MIN_EQUAL_SIZE_PX) {
      const cand = obj.rect.width / orig.width;
      consider(cand, Math.abs(obj.rect.width - rawRect.width), 'size', 'w');
    }
    if (orig.height > 1 && obj.rect.height >= MIN_EQUAL_SIZE_PX) {
      const cand = obj.rect.height / orig.height;
      consider(cand, Math.abs(obj.rect.height - rawRect.height), 'size', 'h');
    }
  }

  if (!best) {
    return { scale: rawScale, rect: rawRect, snapped: false, guides: [] };
  }

  const snappedRect = rectAtScale(best.scale);
  const guides = buildAlignGuides(snappedRect, targets, true, true);
  if (best.kind === 'size') {
    guides.push(...buildSizeGuides(snappedRect, targets.objects || [], best.axis === 'w', best.axis === 'h'));
  }

  return { scale: best.scale, rect: snappedRect, snapped: true, guides };
}

/**
 * Snaps a starting pointer position on pointerdown (for shape-draw) to corners/midpoints,
 * alignment lines, or equal-spacing start edges.
 */
export function snapDragStart(pt, shapeType, targets, tolerance = 6) {
  if (!targets || tolerance < 0) return { x: pt.x, y: pt.y, snapped: false, guides: [] };

  const ptSnap = snapPoint(pt, targets, tolerance);
  if (ptSnap.snapped) {
    return { x: ptSnap.x, y: ptSnap.y, snapped: true, guides: ptSnap.guides };
  }

  let x = pt.x;
  let y = pt.y;
  let bestDx = tolerance;
  let bestDy = tolerance;
  let snappedX = false;
  let snappedY = false;

  for (const line of targets.xLines || []) {
    const d = Math.abs(line.value - pt.x);
    if (d <= bestDx) {
      bestDx = d;
      x = line.value;
      snappedX = true;
    }
  }
  for (const line of targets.yLines || []) {
    const d = Math.abs(line.value - pt.y);
    if (d <= bestDy) {
      bestDy = d;
      y = line.value;
      snappedY = true;
    }
  }

  // Also check equal-spacing start X/Y for box shapes when two objects already form a gap
  if (shapeType !== 'line' && shapeType !== 'arrow' && shapeType !== 'double-arrow') {
    const objs = targets.objects || [];
    if (objs.length >= 2) {
      for (let i = 0; i < objs.length; i++) {
        const a = objs[i].rect;
        for (let j = i + 1; j < objs.length; j++) {
          const b = objs[j].rect;
          if (intervalsOverlap(a.top, a.bottom, b.top, b.bottom) && intervalsOverlap(y - 20, y + 20, a.top, a.bottom)) {
            const leftObj = a.left <= b.left ? a : b;
            const rightObj = a.left <= b.left ? b : a;
            const gap = rightObj.left - leftObj.right;
            if (gap >= MIN_SPACING_GAP_PX) {
              const candX = rightObj.right + gap;
              const d = Math.abs(candX - pt.x);
              if (d <= bestDx) {
                bestDx = d;
                x = candX;
                snappedX = true;
              }
            }
          }
          if (intervalsOverlap(a.left, a.right, b.left, b.right) && intervalsOverlap(x - 20, x + 20, a.left, a.right)) {
            const topObj = a.top <= b.top ? a : b;
            const botObj = a.top <= b.top ? b : a;
            const gap = botObj.top - topObj.bottom;
            if (gap >= MIN_SPACING_GAP_PX) {
              const candY = botObj.bottom + gap;
              const d = Math.abs(candY - pt.y);
              if (d <= bestDy) {
                bestDy = d;
                y = candY;
                snappedY = true;
              }
            }
          }
        }
      }
    }
  }

  return { x, y, snapped: snappedX || snappedY, guides: [] };
}

/**
 * Snaps a line/arrow endpoint `currPt` (anchored at `startPt`) against point targets,
 * 45° angle snapping, and axis alignment lines.
 */
export function snapSegmentDrag(startPt, currPt, targets, tolerance = 6, angleTolDeg = 5) {
  const guides = [];
  const ptSnap = snapPoint(currPt, targets, tolerance);
  if (ptSnap.snapped) {
    return { x: ptSnap.x, y: ptSnap.y, snapped: true, guides: ptSnap.guides };
  }

  const ang = snapAngle(startPt, currPt, angleTolDeg);
  let end = ang.b;
  if (ang.snapped) {
    guides.push(...ang.guides);
  }

  // Align endpoint to xLines / yLines while preserving strict horizontal/vertical angle lock
  const isHoriz = ang.snapped && Math.abs(end.y - startPt.y) < 1e-6;
  const isVert = ang.snapped && Math.abs(end.x - startPt.x) < 1e-6;
  const allowX = !ang.snapped || isHoriz;
  const allowY = !ang.snapped || isVert;

  let snappedX = false;
  let snappedY = false;
  let bestDx = tolerance;
  let bestDy = tolerance;
  let alignedX = end.x;
  let alignedY = end.y;

  if (allowX && targets?.xLines) {
    for (const line of targets.xLines) {
      const d = Math.abs(line.value - end.x);
      if (d <= bestDx) {
        bestDx = d;
        alignedX = line.value;
        snappedX = true;
      }
    }
  }
  if (allowY && targets?.yLines) {
    for (const line of targets.yLines) {
      const d = Math.abs(line.value - end.y);
      if (d <= bestDy) {
        bestDy = d;
        alignedY = line.value;
        snappedY = true;
      }
    }
  }

  if (snappedX) end = { x: alignedX, y: end.y };
  if (snappedY) end = { x: end.x, y: alignedY };

  if (snappedX || snappedY) {
    const ptRect = makeRect(end.x, end.y, 0, 0);
    guides.push(...buildAlignGuides(ptRect, targets, snappedX, snappedY));
  }

  return {
    x: end.x,
    y: end.y,
    snapped: ang.snapped || snappedX || snappedY,
    guides,
  };
}

/**
 * Snaps the result of `recognizeShape` / `recognizeTwoStrokeArrow` against `targets`
 * (endpoints/corners, angle, edge/center alignment, equal spacing).
 *
 * @param {{ type: string, points: Array<object>, shape: object }} match
 * @param {{ objects?: Array<object>, xLines?: Array<object>, yLines?: Array<object>, points?: Array<object> }} targets
 * @param {number} [tolerance=6]
 * @param {number} [angleTolDeg=5]
 * @returns {{ match: object, snapped: boolean, guides: Array<object> }}
 */
export function snapRecognizedShape(match, targets, tolerance = 6, angleTolDeg = 5) {
  if (!match || !match.shape || !targets) {
    return { match, snapped: false, guides: [] };
  }

  const sh = match.shape;
  if ((sh.type === 'line' || sh.type === 'arrow' || sh.type === 'double-arrow') && sh.start && sh.end) {
    const startSnap = snapPoint(sh.start, targets, tolerance);
    const a = startSnap.snapped ? { x: startSnap.x, y: startSnap.y } : { x: sh.start.x, y: sh.start.y };
    const endSnap = snapSegmentDrag(a, sh.end, targets, tolerance, angleTolDeg);
    const b = { x: endSnap.x, y: endSnap.y };
    const guides = [...startSnap.guides, ...endSnap.guides];
    if (!startSnap.snapped && !endSnap.snapped) {
      return { match, snapped: false, guides: [] };
    }
    const points = sh.type === 'line'
      ? samplePolyline([a, b], false)
      : sampleArrowPoints(a, b, { doubleEnded: sh.type === 'double-arrow' });
    return {
      match: {
        ...match,
        points,
        shape: { ...sh, start: a, end: b },
      },
      snapped: true,
      guides,
    };
  }

  // Closed shapes: check corner-to-point snap for vertex shapes, and rect alignment/equalSpacing
  const { rect, points: shapePts } = extractShapeGeometry({ shape: sh, points: match.points });
  const rectSnap = snapRect(rect, targets, tolerance, { mode: 'move' });

  let ptBest = null;
  if (Array.isArray(sh.vertices) && shapePts.length > 0) {
    for (const vp of shapePts) {
      if (vp.role !== 'corner') continue;
      const sp = snapPoint(vp, targets, tolerance);
      if (sp.snapped && (!ptBest || sp.dist < ptBest.dist)) {
        ptBest = { dist: sp.dist, dx: sp.x - vp.x, dy: sp.y - vp.y, guides: sp.guides };
      }
    }
  }

  const rectDisp = rectSnap.snapped ? Math.hypot(rectSnap.dx, rectSnap.dy) : Infinity;
  let dx = 0;
  let dy = 0;
  let guides = [];
  let snapped = false;

  if (ptBest && ptBest.dist <= rectDisp) {
    dx = ptBest.dx;
    dy = ptBest.dy;
    guides = ptBest.guides;
    snapped = true;
  } else if (rectSnap.snapped) {
    dx = rectSnap.dx;
    dy = rectSnap.dy;
    guides = rectSnap.guides;
    snapped = true;
  }

  if (!snapped) {
    return { match, snapped: false, guides: [] };
  }

  const movedPoints = match.points.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy }));
  return {
    match: {
      ...match,
      points: movedPoints,
      shape: translateShapeMeta(sh, dx, dy),
    },
    snapped: true,
    guides,
  };
}
