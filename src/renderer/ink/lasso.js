/**
 * Pure geometry helpers for lasso selection, bounding boxes, hit-testing,
 * and stroke transformations (translate / proportional scale).
 * Contains no DOM accesses so it can be imported directly in Node.js.
 */

/**
 * Ray-casting point-in-polygon test (even-odd rule).
 *
 * @param {number} x
 * @param {number} y
 * @param {Array<{ x: number, y: number }>} polygon
 * @returns {boolean}
 */
export function pointInPolygon(x, y, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Returns true when at least 50% of a stroke's points lie inside the polygon.
 *
 * @param {object} stroke
 * @param {Array<{ x: number, y: number }>} polygon
 * @returns {boolean}
 */
export function strokeInLasso(stroke, polygon) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length === 0) return false;
  let inside = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pointInPolygon(pts[i].x, pts[i].y, polygon)) inside++;
  }
  return inside * 2 >= pts.length;
}

/**
 * Returns IDs of all strokes whose points are >= 50% inside the lasso polygon.
 *
 * @param {Array<object>} strokes
 * @param {Array<{ x: number, y: number }>} polygon
 * @returns {Array<string>}
 */
export function selectStrokesInLasso(strokes, polygon) {
  if (!Array.isArray(strokes) || !Array.isArray(polygon) || polygon.length < 3) return [];
  const ids = [];
  for (const s of strokes) {
    if (strokeInLasso(s, polygon)) ids.push(s.id);
  }
  return ids;
}

export function translateShapeMeta(shape, dx, dy) {
  if (!shape || typeof shape !== 'object') return shape;
  const next = { ...shape };
  if (shape.start) next.start = { x: shape.start.x + dx, y: shape.start.y + dy };
  if (shape.end) next.end = { x: shape.end.x + dx, y: shape.end.y + dy };
  if (shape.center) next.center = { x: shape.center.x + dx, y: shape.center.y + dy };
  if (Number.isFinite(shape.cx)) next.cx = shape.cx + dx;
  if (Number.isFinite(shape.cy)) next.cy = shape.cy + dy;
  if (Number.isFinite(shape.left)) next.left = shape.left + dx;
  if (Number.isFinite(shape.top)) next.top = shape.top + dy;
  if (Array.isArray(shape.vertices)) {
    next.vertices = shape.vertices.map((v) => ({ x: v.x + dx, y: v.y + dy }));
  }
  return next;
}

export function scaleShapeMeta(shape, anchorX, anchorY, scale) {
  if (!shape || typeof shape !== 'object') return shape;
  const sx = (x) => anchorX + (x - anchorX) * scale;
  const sy = (y) => anchorY + (y - anchorY) * scale;
  const next = { ...shape };
  if (shape.start) next.start = { x: sx(shape.start.x), y: sy(shape.start.y) };
  if (shape.end) next.end = { x: sx(shape.end.x), y: sy(shape.end.y) };
  if (shape.center) next.center = { x: sx(shape.center.x), y: sy(shape.center.y) };
  if (Number.isFinite(shape.cx)) next.cx = sx(shape.cx);
  if (Number.isFinite(shape.cy)) next.cy = sy(shape.cy);
  if (Number.isFinite(shape.left)) next.left = sx(shape.left);
  if (Number.isFinite(shape.top)) next.top = sy(shape.top);
  if (Number.isFinite(shape.width)) next.width = shape.width * scale;
  if (Number.isFinite(shape.height)) next.height = shape.height * scale;
  if (Number.isFinite(shape.r)) next.r = shape.r * scale;
  if (Number.isFinite(shape.rx)) next.rx = shape.rx * scale;
  if (Number.isFinite(shape.ry)) next.ry = shape.ry * scale;
  if (Array.isArray(shape.vertices)) {
    next.vertices = shape.vertices.map((v) => ({ x: sx(v.x), y: sy(v.y) }));
  }
  return next;
}

/**
 * Translates a stroke by (dx, dy), returning a new stroke object.
 *
 * @param {object} stroke
 * @param {number} dx
 * @param {number} dy
 * @returns {object}
 */
export function translateStroke(stroke, dx, dy) {
  const next = {
    ...stroke,
    points: (stroke.points || []).map((pt) => ({
      x: pt.x + dx,
      y: pt.y + dy,
      p: pt.p ?? 0.5,
      t: pt.t ?? 0,
    })),
  };
  if (stroke.shape !== undefined) {
    next.shape = translateShapeMeta(stroke.shape, dx, dy);
  }
  return next;
}

/**
 * Proportionally scales a stroke around (anchorX, anchorY), including its width.
 *
 * @param {object} stroke
 * @param {number} anchorX
 * @param {number} anchorY
 * @param {number} scale
 * @returns {object}
 */
export function scaleStroke(stroke, anchorX, anchorY, scale) {
  const baseWidth = Number.isFinite(stroke.width) && stroke.width > 0 ? stroke.width : 2;
  const next = {
    ...stroke,
    width: Math.max(0.25, baseWidth * scale),
    points: (stroke.points || []).map((pt) => ({
      x: anchorX + (pt.x - anchorX) * scale,
      y: anchorY + (pt.y - anchorY) * scale,
      p: pt.p ?? 0.5,
      t: pt.t ?? 0,
    })),
  };
  if (stroke.shape !== undefined) {
    next.shape = scaleShapeMeta(stroke.shape, anchorX, anchorY, scale);
  }
  return next;
}

/**
 * Computes corner coordinates of a bounding box.
 *
 * @param {{ left: number, top: number, width: number, height: number }} bounds
 */
export function selectionBoxCorners(bounds) {
  const right = bounds.left + bounds.width;
  const bottom = bounds.top + bounds.height;
  return {
    nw: { x: bounds.left, y: bounds.top },
    ne: { x: right, y: bounds.top },
    sw: { x: bounds.left, y: bottom },
    se: { x: right, y: bottom },
  };
}

export const OPPOSITE_CORNER = {
  nw: 'se',
  ne: 'sw',
  sw: 'ne',
  se: 'nw',
};

/**
 * Computes a proportional scale factor by projecting the dragged corner vector onto the diagonal.
 *
 * @param {{ x: number, y: number }} anchor
 * @param {{ x: number, y: number }} startCorner
 * @param {{ x: number, y: number }} startPt
 * @param {{ x: number, y: number }} currPt
 * @param {number} [minScale=0.1]
 * @returns {number}
 */
export function computeProportionalScale(anchor, startCorner, startPt, currPt, minScale = 0.1) {
  const ox = startCorner.x - anchor.x;
  const oy = startCorner.y - anchor.y;
  const lenSq = ox * ox + oy * oy;
  if (lenSq < 1e-6) return 1;
  const nx = startCorner.x + (currPt.x - startPt.x) - anchor.x;
  const ny = startCorner.y + (currPt.y - startPt.y) - anchor.y;
  const raw = (nx * ox + ny * oy) / lenSq;
  return Math.max(minScale, raw);
}

/**
 * Hit-tests a selection bounding box and its four corner handles.
 *
 * @param {{ left: number, top: number, width: number, height: number }} bounds
 * @param {number} x
 * @param {number} y
 * @param {number} [handleRadius=12]
 * @returns {{ type: 'handle', corner: 'nw'|'ne'|'sw'|'se' } | { type: 'box' } | null}
 */
export function hitTestSelectionBox(bounds, x, y, handleRadius = 12) {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;

  const r = Math.min(handleRadius, Math.max(6, Math.min(bounds.width, bounds.height) / 2.5));
  const corners = selectionBoxCorners(bounds);
  let bestCorner = null;
  let bestDist = r;
  for (const key of ['nw', 'ne', 'sw', 'se']) {
    const c = corners[key];
    const d = Math.hypot(x - c.x, y - c.y);
    if (d <= bestDist) {
      bestDist = d;
      bestCorner = key;
    }
  }
  if (bestCorner) return { type: 'handle', corner: bestCorner };

  if (
    x >= bounds.left &&
    x <= bounds.left + bounds.width &&
    y >= bounds.top &&
    y <= bounds.top + bounds.height
  ) {
    return { type: 'box' };
  }
  return null;
}
