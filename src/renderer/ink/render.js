/**
 * Pure stroke geometry, smoothing, rendering, clustering, and hit-testing.
 * Contains no top-level DOM accesses so it can be imported directly in Node.js.
 */

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function strokeHalfWidth(stroke, p = 0.5) {
  const baseWidth = Number.isFinite(stroke?.width) && stroke.width > 0 ? stroke.width : 2;
  if (stroke?.kind === 'highlighter') {
    return baseWidth / 2;
  }
  const pressure = clamp(Number.isFinite(p) ? p : 0.5, 0, 1);
  // At p = 0.5 -> scale = 1.0 (matches spec: width = CSS-px at pressure 0.5)
  const scale = 0.25 + 1.5 * pressure;
  return Math.max(0.25, (baseWidth * scale) / 2);
}

export function maxStrokeHalfWidth(stroke) {
  const baseWidth = Number.isFinite(stroke?.width) && stroke.width > 0 ? stroke.width : 2;
  if (stroke?.kind === 'highlighter') return baseWidth / 2;
  return Math.max(0.25, (baseWidth * 1.75) / 2);
}

function deduplicatePoints(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const out = [{ x: points[0].x, y: points[0].y, p: points[0].p ?? 0.5 }];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist >= 0.5 || i === points.length - 1) {
      if (dist >= 0.01) {
        out.push({ x: curr.x, y: curr.y, p: curr.p ?? 0.5 });
      }
    }
  }
  return out;
}

function smoothPressures(points) {
  const n = points.length;
  if (n <= 2) return points.map((pt) => pt.p);
  const smoothed = new Array(n);
  smoothed[0] = points[0].p;
  for (let i = 1; i < n - 1; i++) {
    smoothed[i] = points[i - 1].p * 0.25 + points[i].p * 0.5 + points[i + 1].p * 0.25;
  }
  smoothed[n - 1] = points[n - 1].p;
  return smoothed;
}

function samplePathWithRadii(stroke) {
  const raw = deduplicatePoints(stroke?.points);
  if (raw.length === 0) return [];

  const pressures = smoothPressures(raw);
  const pts = raw.map((pt, i) => ({
    x: pt.x,
    y: pt.y,
    r: strokeHalfWidth(stroke, pressures[i]),
  }));

  if (pts.length === 1) return pts;

  if (pts.length === 2) {
    const a = pts[0];
    const b = pts[1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(2, Math.min(16, Math.ceil(len / 4)));
    const samples = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      samples.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        r: a.r + (b.r - a.r) * t,
      });
    }
    return samples;
  }

  // Quadratic Bezier midpoint smoothing across control points
  const samples = [pts[0]];
  let prevMid = {
    x: (pts[0].x + pts[1].x) / 2,
    y: (pts[0].y + pts[1].y) / 2,
    r: (pts[0].r + pts[1].r) / 2,
  };

  // First half-segment from pts[0] to first midpoint
  {
    const len = Math.hypot(prevMid.x - pts[0].x, prevMid.y - pts[0].y);
    const steps = Math.max(1, Math.min(8, Math.ceil(len / 4)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      samples.push({
        x: pts[0].x + (prevMid.x - pts[0].x) * t,
        y: pts[0].y + (prevMid.y - pts[0].y) * t,
        r: pts[0].r + (prevMid.r - pts[0].r) * t,
      });
    }
  }

  for (let i = 1; i < pts.length - 1; i++) {
    const ctrl = pts[i];
    const next = pts[i + 1];
    const nextMid = {
      x: (ctrl.x + next.x) / 2,
      y: (ctrl.y + next.y) / 2,
      r: (ctrl.r + next.r) / 2,
    };

    const segLen =
      Math.hypot(ctrl.x - prevMid.x, ctrl.y - prevMid.y) +
      Math.hypot(nextMid.x - ctrl.x, nextMid.y - ctrl.y);
    const steps = Math.max(2, Math.min(16, Math.ceil(segLen / 3.5)));

    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      samples.push({
        x: omt * omt * prevMid.x + 2 * omt * t * ctrl.x + t * t * nextMid.x,
        y: omt * omt * prevMid.y + 2 * omt * t * ctrl.y + t * t * nextMid.y,
        r: omt * omt * prevMid.r + 2 * omt * t * ctrl.r + t * t * nextMid.r,
      });
    }
    prevMid = nextMid;
  }

  // Last half-segment from last midpoint to final point
  const last = pts[pts.length - 1];
  {
    const len = Math.hypot(last.x - prevMid.x, last.y - prevMid.y);
    const steps = Math.max(1, Math.min(8, Math.ceil(len / 4)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      samples.push({
        x: prevMid.x + (last.x - prevMid.x) * t,
        y: prevMid.y + (last.y - prevMid.y) * t,
        r: prevMid.r + (last.r - prevMid.r) * t,
      });
    }
  }

  return samples;
}

/**
 * Generates a closed polygon outline [[x, y], ...] for a stroke.
 * Pen strokes have variable width from pressure and rounded caps.
 * Highlighter strokes have constant width and flat/straight ends.
 *
 * @param {object} stroke
 * @returns {Array<[number, number]>}
 */
export function strokeOutline(stroke) {
  const samples = samplePathWithRadii(stroke);
  if (samples.length === 0) return [];

  const isHighlighter = stroke?.kind === 'highlighter';

  if (samples.length === 1) {
    const { x, y, r } = samples[0];
    if (isHighlighter) {
      return [
        [x - r, y - r],
        [x + r, y - r],
        [x + r, y + r],
        [x - r, y + r],
      ];
    }
    const segs = 16;
    const poly = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      poly.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
    }
    return poly;
  }

  const n = samples.length;
  const left = [];
  const right = [];
  let prevTx = 1;
  let prevTy = 0;

  const tangents = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = samples[i === 0 ? 0 : i - 1];
    const b = samples[i === n - 1 ? n - 1 : i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    let tx, ty;
    if (len > 1e-6) {
      tx = dx / len;
      ty = dy / len;
      prevTx = tx;
      prevTy = ty;
    } else {
      tx = prevTx;
      ty = prevTy;
    }
    tangents[i] = [tx, ty];
    const nx = -ty;
    const ny = tx;
    const { x, y, r } = samples[i];
    left.push([x + nx * r, y + ny * r]);
    right.push([x - nx * r, y - ny * r]);
  }

  if (isHighlighter) {
    // Straight/flat ends for highlighter
    const outline = [...left];
    for (let i = right.length - 1; i >= 0; i--) {
      outline.push(right[i]);
    }
    return outline;
  }

  // Rounded end cap and start cap for pen
  const outline = [...left];
  const capSteps = 7;

  const endPt = samples[n - 1];
  const [etx, ety] = tangents[n - 1];
  const endAngle = Math.atan2(-etx, ety); // angle of right normal (-ety, etx) wait: normal is (-ty, tx)
  const leftEndAngle = Math.atan2(etx, -ety); // atan2(nx, ny)? Wait: nx = -ety, ny = etx => angle = atan2(etx, -ety)
  for (let s = 1; s < capSteps; s++) {
    const a = leftEndAngle - (s / capSteps) * Math.PI;
    outline.push([endPt.x + Math.cos(a) * endPt.r, endPt.y + Math.sin(a) * endPt.r]);
  }

  for (let i = right.length - 1; i >= 0; i--) {
    outline.push(right[i]);
  }

  const startPt = samples[0];
  const [stx, sty] = tangents[0];
  const rightStartAngle = Math.atan2(-stx, sty); // angle of (-nx, -ny) = (sty, -stx)
  for (let s = 1; s < capSteps; s++) {
    const a = rightStartAngle - (s / capSteps) * Math.PI;
    outline.push([startPt.x + Math.cos(a) * startPt.r, startPt.y + Math.sin(a) * startPt.r]);
  }

  return outline;
}

/**
 * Draws strokes onto a 2D canvas context.
 * Highlighters are always drawn underneath pen strokes.
 *
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {Array<object>} strokes
 * @param {{ offsetX?: number, offsetY?: number, scale?: number }} [options]
 */
export function drawStrokes(ctx, strokes, { offsetX = 0, offsetY = 0, scale = 1 } = {}) {
  if (!ctx || !Array.isArray(strokes) || strokes.length === 0) return;

  const highlighters = [];
  const pens = [];
  for (const s of strokes) {
    if (!s || !Array.isArray(s.points) || s.points.length === 0) continue;
    if (s.kind === 'highlighter') {
      highlighters.push(s);
    } else {
      pens.push(s);
    }
  }

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-offsetX, -offsetY);

  const renderList = (list) => {
    for (const stroke of list) {
      const outline = strokeOutline(stroke);
      if (outline.length < 3) continue;

      const defaultOpacity = stroke.kind === 'highlighter' ? 0.35 : 1;
      ctx.globalAlpha = Number.isFinite(stroke.opacity) ? clamp(stroke.opacity, 0, 1) : defaultOpacity;
      ctx.fillStyle = stroke.color || '#000000';

      ctx.beginPath();
      ctx.moveTo(outline[0][0], outline[0][1]);
      for (let i = 1; i < outline.length; i++) {
        ctx.lineTo(outline[i][0], outline[i][1]);
      }
      ctx.closePath();
      ctx.fill('nonzero');
    }
  };

  renderList(highlighters);
  renderList(pens);

  ctx.restore();
}

/**
 * Computes the tight bounding box in CSS-px for a list of strokes, including stroke widths.
 *
 * @param {Array<object>} strokes
 * @param {number} [margin=0]
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function strokesBounds(strokes, margin = 0) {
  if (!Array.isArray(strokes) || strokes.length === 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
    const outline = strokeOutline(stroke);
    if (outline.length > 0) {
      for (const [x, y] of outline) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    } else {
      const r = maxStrokeHalfWidth(stroke);
      for (const pt of stroke.points) {
        if (pt.x - r < minX) minX = pt.x - r;
        if (pt.y - r < minY) minY = pt.y - r;
        if (pt.x + r > maxX) maxX = pt.x + r;
        if (pt.y + r > maxY) maxY = pt.y + r;
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  const pad = Number.isFinite(margin) ? margin : 0;
  return {
    left: minX - pad,
    top: minY - pad,
    width: Math.max(0, maxX - minX + 2 * pad),
    height: Math.max(0, maxY - minY + 2 * pad),
  };
}

/**
 * Renders strokes into a transparent PNG Blob using OffscreenCanvas when available.
 *
 * @param {Array<object>} strokes
 * @param {{ left: number, top: number, width: number, height: number }} [bounds]
 * @param {number} [scale=2]
 * @returns {Promise<Blob>}
 */
export async function renderStrokesToPNG(strokes, bounds, scale = 2) {
  const effectiveBounds = bounds || strokesBounds(strokes, 4);
  const pixelWidth = Math.max(1, Math.ceil((effectiveBounds.width || 1) * scale));
  const pixelHeight = Math.max(1, Math.ceil((effectiveBounds.height || 1) * scale));

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
    const ctx = canvas.getContext('2d');
    drawStrokes(ctx, strokes, {
      offsetX: effectiveBounds.left,
      offsetY: effectiveBounds.top,
      scale,
    });
    return canvas.convertToBlob({ type: 'image/png' });
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const ctx = canvas.getContext('2d');
    drawStrokes(ctx, strokes, {
      offsetX: effectiveBounds.left,
      offsetY: effectiveBounds.top,
      scale,
    });
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('PNG export failed'))),
        'image/png',
      );
    });
  }

  throw new Error('renderStrokesToPNG requires OffscreenCanvas or DOM canvas');
}

/**
 * Transitively clusters strokes whose bounds (expanded by `margin`) overlap.
 *
 * @param {Array<object>} strokes
 * @param {number} [margin=24]
 * @returns {Array<Array<object>>}
 */
export function clusterStrokes(strokes, margin = 24) {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];

  const n = strokes.length;
  const boxes = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = strokesBounds([strokes[i]], margin);
    boxes[i] = {
      left: b.left,
      top: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
    };
  }

  const parent = new Int32Array(n);
  const rank = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  function find(x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }

  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) parent[ra] = rb;
    else if (rank[ra] > rank[rb]) parent[rb] = ra;
    else {
      parent[rb] = ra;
      rank[ra]++;
    }
  }

  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((a, b) => boxes[a].left - boxes[b].left);

  for (let i = 0; i < n; i++) {
    const idxA = order[i];
    const boxA = boxes[idxA];
    for (let j = i + 1; j < n; j++) {
      const idxB = order[j];
      const boxB = boxes[idxB];
      if (boxB.left > boxA.right) break;
      if (boxB.top <= boxA.bottom && boxB.bottom >= boxA.top) {
        union(idxA, idxB);
      }
    }
  }

  const groupsByRoot = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let grp = groupsByRoot.get(r);
    if (!grp) {
      grp = [];
      groupsByRoot.set(r, grp);
    }
    grp.push(strokes[i]);
  }

  return Array.from(groupsByRoot.values());
}

/**
 * Checks whether point (x, y) touches a stroke within `radius` (segment distance + stroke half-width).
 *
 * @param {object} stroke
 * @param {number} x
 * @param {number} y
 * @param {number} [radius=0]
 * @returns {boolean}
 */
export function hitTest(stroke, x, y, radius = 0) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length === 0) return false;

  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  const maxHalfW = maxStrokeHalfWidth(stroke);
  const pad = r + maxHalfW;

  // Quick AABB rejection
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
  if (x < minX - pad || x > maxX + pad || y < minY - pad || y > maxY + pad) {
    return false;
  }

  if (pts.length === 1) {
    const hw = strokeHalfWidth(stroke, pts[0].p ?? 0.5);
    return Math.hypot(x - pts[0].x, y - pts[0].y) <= r + hw;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;

    let t = 0;
    if (lenSq > 1e-9) {
      t = clamp(((x - a.x) * dx + (y - a.y) * dy) / lenSq, 0, 1);
    }
    const projX = a.x + t * dx;
    const projY = a.y + t * dy;
    const dist = Math.hypot(x - projX, y - projY);

    const pa = a.p ?? 0.5;
    const pb = b.p ?? 0.5;
    const hw = strokeHalfWidth(stroke, pa + t * (pb - pa));

    if (dist <= r + hw) {
      return true;
    }
  }

  return false;
}
