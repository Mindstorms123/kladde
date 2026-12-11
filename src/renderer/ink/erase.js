import { hitTest, maxStrokeHalfWidth, strokeHalfWidth } from './render.js';

/**
 * Pure stroke erasing geometry: capsule-segment intersection, stroke splitting,
 * pressure interpolation, and whole-stroke capsule hit-testing.
 * Contains no DOM accesses so it can be imported directly in Node.js.
 */

const DEFAULT_MIN_REMNANT_PX = 2;
const EPS = 1e-9;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function clonePoint(pt) {
  return {
    x: pt.x,
    y: pt.y,
    p: Number.isFinite(pt.p) ? clamp(pt.p, 0, 1) : 0.5,
    t: Number.isFinite(pt.t) ? pt.t : 0,
  };
}

function interpolatePoint(a, b, t) {
  const pa = Number.isFinite(a.p) ? a.p : 0.5;
  const pb = Number.isFinite(b.p) ? b.p : 0.5;
  const ta = Number.isFinite(a.t) ? a.t : 0;
  const tb = Number.isFinite(b.t) ? b.t : 0;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    p: clamp(pa + (pb - pa) * t, 0, 1),
    t: Math.round(ta + (tb - ta) * t),
  };
}

/**
 * Euclidean distance from point P(px, py) to line segment AB.
 */
export function distPointToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-12) {
    t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  }
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Total polyline arc length in CSS-px.
 */
export function polylineLength(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  return total;
}

function segmentCircleInterval(ax, ay, bx, by, cx, cy, radius) {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;
  const a = dx * dx + dy * dy;
  const rSq = radius * radius;

  if (a <= 1e-12) {
    return fx * fx + fy * fy <= rSq ? [0, 1] : null;
  }

  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - rSq;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  const lo = Math.max(0, t1);
  const hi = Math.min(1, t2);
  return lo <= hi ? [lo, hi] : null;
}

/**
 * Computes the sub-interval [tEnter, tExit] in [0, 1] where segment AB lies inside
 * the capsule defined by sweeping a disk of `radius` from E0 to E1.
 * Since a capsule is convex, the intersection is always a single interval or null.
 *
 * @returns {{ tEnter: number, tExit: number } | null}
 */
export function segmentCapsuleIntersection(ax, ay, bx, by, ex0, ey0, ex1, ey1, radius) {
  if (!Number.isFinite(radius) || radius <= 0) return null;

  const ux = ex1 - ex0;
  const uy = ey1 - ey0;
  const capLen = Math.hypot(ux, uy);

  if (capLen <= EPS) {
    const iv = segmentCircleInterval(ax, ay, bx, by, ex0, ey0, radius);
    if (!iv || iv[1] - iv[0] <= EPS) return null;
    return { tEnter: iv[0], tExit: iv[1] };
  }

  let tMin = Infinity;
  let tMax = -Infinity;
  const merge = (iv) => {
    if (!iv) return;
    if (iv[0] < tMin) tMin = iv[0];
    if (iv[1] > tMax) tMax = iv[1];
  };

  merge(segmentCircleInterval(ax, ay, bx, by, ex0, ey0, radius));
  merge(segmentCircleInterval(ax, ay, bx, by, ex1, ey1, radius));

  // Rectangular body of capsule: 0 <= s <= capLen, |d| <= radius
  const uHatX = ux / capLen;
  const uHatY = uy / capLen;
  const nHatX = -uHatY;
  const nHatY = uHatX;

  const dx = bx - ax;
  const dy = by - ay;
  const rx = ax - ex0;
  const ry = ay - ey0;

  const s0 = rx * uHatX + ry * uHatY;
  const ds = dx * uHatX + dy * uHatY;
  const d0 = rx * nHatX + ry * nHatY;
  const dd = dx * nHatX + dy * nHatY;

  let rMin = 0;
  let rMax = 1;
  let valid = true;

  const clipLinear = (p, q) => {
    if (!valid) return;
    if (Math.abs(p) <= 1e-12) {
      if (q < 0) valid = false;
      return;
    }
    const r = q / p;
    if (p < 0) {
      if (r > rMin) rMin = r;
    } else if (r < rMax) {
      rMax = r;
    }
    if (rMin > rMax) valid = false;
  };

  clipLinear(-ds, s0);
  clipLinear(ds, capLen - s0);
  clipLinear(-dd, radius + d0);
  clipLinear(dd, radius - d0);

  if (valid && rMin <= rMax) {
    merge([rMin, rMax]);
  }

  if (!Number.isFinite(tMin) || tMax - tMin <= EPS) {
    return null;
  }

  return { tEnter: tMin, tExit: tMax };
}

function closestSegmentParams(ax, ay, bx, by, ex0, ey0, ex1, ey1) {
  const d1x = bx - ax;
  const d1y = by - ay;
  const d2x = ex1 - ex0;
  const d2y = ey1 - ey0;
  const rx = ax - ex0;
  const ry = ay - ey0;

  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;

  let s = 0;
  let t = 0;

  if (a <= 1e-12 && e <= 1e-12) {
    return { dist: Math.hypot(rx, ry), s: 0 };
  }
  if (a <= 1e-12) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry;
    if (e <= 1e-12) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y;
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }

  const cx = ax + s * d1x - (ex0 + t * d2x);
  const cy = ay + s * d1y - (ey0 + t * d2y);
  return { dist: Math.hypot(cx, cy), s };
}

/**
 * Checks whether a capsule (from `fromPt` to `toPt` with `radius`) touches a stroke
 * (including stroke half-width), for whole-stroke erasing without gaps on fast swipes.
 *
 * @param {object} stroke
 * @param {{ x: number, y: number } | null} fromPt
 * @param {{ x: number, y: number }} toPt
 * @param {number} [radius=0]
 * @returns {boolean}
 */
export function hitTestCapsule(stroke, fromPt, toPt, radius = 0) {
  if (!toPt) return false;
  const e0 = fromPt || toPt;
  const e1 = toPt;
  if (Math.hypot(e1.x - e0.x, e1.y - e0.y) <= 1e-6) {
    return hitTest(stroke, e1.x, e1.y, radius);
  }

  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length === 0) return false;

  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  const pad = r + maxStrokeHalfWidth(stroke);

  const capMinX = Math.min(e0.x, e1.x) - pad;
  const capMaxX = Math.max(e0.x, e1.x) + pad;
  const capMinY = Math.min(e0.y, e1.y) - pad;
  const capMaxY = Math.max(e0.y, e1.y) + pad;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const px = pts[i].x;
    const py = pts[i].y;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  if (maxX < capMinX || minX > capMaxX || maxY < capMinY || minY > capMaxY) {
    return false;
  }

  if (pts.length === 1) {
    const hw = strokeHalfWidth(stroke, pts[0].p ?? 0.5);
    return distPointToSegment(pts[0].x, pts[0].y, e0.x, e0.y, e1.x, e1.y) <= r + hw;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const { dist, s } = closestSegmentParams(a.x, a.y, b.x, b.y, e0.x, e0.y, e1.x, e1.y);
    const pa = a.p ?? 0.5;
    const pb = b.p ?? 0.5;
    const hw = strokeHalfWidth(stroke, pa + s * (pb - pa));
    if (dist <= r + hw) {
      return true;
    }
  }

  return false;
}

/**
 * Erases parts of `stroke` covered by the capsule from `fromPt` to `toPt` with `radius`.
 * Splits the stroke into sub-strokes at exact circle/capsule boundaries (interpolating
 * coordinates, pressure, and timestamps), discards remnants shorter than `minRemnantLength`,
 * assigns new IDs, and preserves `groupId`, `kind`, `color`, `width`, `opacity`, and `source`.
 *
 * @param {object} stroke
 * @param {{ x: number, y: number } | null} fromPt
 * @param {{ x: number, y: number }} toPt
 * @param {number} radius
 * @param {{ minRemnantLength?: number, generateId?: () => string }} [options]
 * @returns {{ hit: boolean, strokes: Array<object> }}
 */
export function eraseStrokeByCapsule(
  stroke,
  fromPt,
  toPt,
  radius,
  { minRemnantLength = DEFAULT_MIN_REMNANT_PX, generateId = () => globalThis.crypto.randomUUID() } = {},
) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length === 0 || !Number.isFinite(radius) || radius <= 0) {
    return { hit: false, strokes: stroke ? [stroke] : [] };
  }

  const e0 = fromPt || toPt;
  const e1 = toPt || fromPt;
  if (!e0 || !e1) {
    return { hit: false, strokes: [stroke] };
  }

  const capMinX = Math.min(e0.x, e1.x) - radius;
  const capMaxX = Math.max(e0.x, e1.x) + radius;
  const capMinY = Math.min(e0.y, e1.y) - radius;
  const capMaxY = Math.max(e0.y, e1.y) + radius;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const px = pts[i].x;
    const py = pts[i].y;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  if (maxX < capMinX || minX > capMaxX || maxY < capMinY || minY > capMaxY) {
    return { hit: false, strokes: [stroke] };
  }

  if (pts.length === 1) {
    if (distPointToSegment(pts[0].x, pts[0].y, e0.x, e0.y, e1.x, e1.y) <= radius) {
      return { hit: true, strokes: [] };
    }
    return { hit: false, strokes: [stroke] };
  }

  let anyHit = false;
  const parts = [];
  let current = [];

  const pushPt = (arr, pt) => {
    if (arr.length > 0) {
      const prev = arr[arr.length - 1];
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1e-6) return;
    }
    arr.push(pt);
  };

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const hit = segmentCapsuleIntersection(a.x, a.y, b.x, b.y, e0.x, e0.y, e1.x, e1.y, radius);

    if (!hit) {
      if (current.length === 0) pushPt(current, clonePoint(a));
      pushPt(current, clonePoint(b));
      continue;
    }

    anyHit = true;
    const { tEnter, tExit } = hit;

    if (tEnter > EPS) {
      if (current.length === 0) pushPt(current, clonePoint(a));
      pushPt(current, interpolatePoint(a, b, tEnter));
    }
    if (current.length > 0) {
      parts.push(current);
      current = [];
    }

    if (tExit < 1 - EPS) {
      pushPt(current, interpolatePoint(a, b, tExit));
      pushPt(current, clonePoint(b));
    }
  }

  if (current.length > 0) {
    parts.push(current);
  }

  if (!anyHit) {
    return { hit: false, strokes: [stroke] };
  }

  const minLen = Number.isFinite(minRemnantLength) ? Math.max(0, minRemnantLength) : DEFAULT_MIN_REMNANT_PX;
  const outStrokes = [];
  for (const part of parts) {
    if (part.length < 2 || polylineLength(part) < minLen) {
      continue;
    }
    const next = {
      id: generateId(),
      kind: stroke.kind === 'highlighter' ? 'highlighter' : 'pen',
      color: stroke.color || '#000000',
      width: Number.isFinite(stroke.width) ? stroke.width : 2,
      opacity: Number.isFinite(stroke.opacity)
        ? stroke.opacity
        : stroke.kind === 'highlighter'
          ? 0.35
          : 1,
      points: part,
    };
    if (stroke.groupId !== undefined) next.groupId = stroke.groupId;
    if (stroke.source !== undefined) next.source = stroke.source;
    outStrokes.push(next);
  }

  return { hit: true, strokes: outStrokes };
}
