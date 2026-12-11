/**
 * Pure geometry helpers for freehand shape recognition and menu shape generation.
 * Contains no DOM accesses so it can be imported directly in Node.js.
 */

const MIN_SHAPE_SIZE_PX = 24;
const SAMPLE_STEP_PX = 4;
const CORNER_PAD_PX = 1.5;
const DEG = Math.PI / 180;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pathLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += dist(pts[i - 1], pts[i]);
  }
  return len;
}

function pointsBounds(pts) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  return { minX, minY, maxX, maxY, width, height, diag: Math.hypot(width, height) };
}

function deduplicate(pts, minDist = 0.5) {
  if (!Array.isArray(pts) || pts.length === 0) return [];
  const out = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1];
    const curr = pts[i];
    const d = dist(prev, curr);
    if (d >= minDist || (i === pts.length - 1 && d >= 0.05)) {
      out.push({ x: curr.x, y: curr.y });
    }
  }
  return out;
}

function resampleOpen(pts, count) {
  if (pts.length < 2 || count < 2) return pts.map((p) => ({ x: p.x, y: p.y }));
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + dist(pts[i - 1], pts[i]);
  }
  const total = cum[pts.length - 1];
  if (total < 1e-6) return pts.map((p) => ({ x: p.x, y: p.y }));

  const out = [{ x: pts[0].x, y: pts[0].y }];
  let seg = 0;
  for (let k = 1; k < count - 1; k++) {
    const target = (k / (count - 1)) * total;
    while (seg < pts.length - 2 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (target - cum[seg]) / segLen : 0;
    out.push({
      x: pts[seg].x + (pts[seg + 1].x - pts[seg].x) * t,
      y: pts[seg].y + (pts[seg + 1].y - pts[seg].y) * t,
    });
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}

function pointToSegmentDist(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return dist(p, a);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function snapAngle45(angle, toleranceRad = 6 * DEG) {
  const step = Math.PI / 4;
  const nearest = Math.round(angle / step) * step;
  return Math.abs(angle - nearest) <= toleranceRad ? nearest : angle;
}

function snapAngle15(angle) {
  const step = Math.PI / 12;
  return Math.round(angle / step) * step;
}

function makePt(x, y) {
  return { x, y, p: 0.5, t: 0 };
}

function sampleSegment(a, b, step = SAMPLE_STEP_PX, includeStart = true) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const out = [];
  if (len < 1e-4) {
    if (includeStart) out.push(makePt(a.x, a.y));
    return out;
  }
  const n = Math.max(1, Math.ceil(len / step));
  const ux = dx / len;
  const uy = dy / len;
  if (includeStart) out.push(makePt(a.x, a.y));
  if (len > CORNER_PAD_PX * 3) {
    out.push(makePt(a.x + ux * CORNER_PAD_PX, a.y + uy * CORNER_PAD_PX));
  }
  for (let i = 1; i < n; i++) {
    const d = (i / n) * len;
    if (d > CORNER_PAD_PX * 1.4 && len - d > CORNER_PAD_PX * 1.4) {
      out.push(makePt(a.x + ux * d, a.y + uy * d));
    }
  }
  if (len > CORNER_PAD_PX * 3) {
    out.push(makePt(b.x - ux * CORNER_PAD_PX, b.y - uy * CORNER_PAD_PX));
  }
  out.push(makePt(b.x, b.y));
  return out;
}

export function samplePolyline(vertices, closed = false, step = SAMPLE_STEP_PX) {
  if (!vertices || vertices.length === 0) return [];
  if (vertices.length === 1) return [makePt(vertices[0].x, vertices[0].y)];
  const out = [];
  const count = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < count; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const seg = sampleSegment(a, b, step, i === 0);
    for (const pt of seg) out.push(pt);
  }
  return out;
}

export function sampleEllipsePoints(cx, cy, rx, ry, angle = 0, step = SAMPLE_STEP_PX) {
  const approxCirc = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const n = clamp(Math.ceil(approxCirc / step), 24, 240);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const theta = (i / n) * Math.PI * 2;
    const lx = rx * Math.cos(theta);
    const ly = ry * Math.sin(theta);
    out.push(makePt(cx + lx * cosA - ly * sinA, cy + lx * sinA + ly * cosA));
  }
  return out;
}

export function sampleArrowPoints(a, b, { doubleEnded = false, headLen = null, step = SAMPLE_STEP_PX } = {}) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return [makePt(a.x, a.y)];

  const ux = dx / len;
  const uy = dy / len;
  const h = headLen ?? clamp(len * 0.18, 9, 26);
  const barbAngle = 28 * DEG;
  const cosB = Math.cos(barbAngle);
  const sinB = Math.sin(barbAngle);

  // Unit vector pointing backwards from b toward a, rotated by ±barbAngle
  const b1 = {
    x: b.x + (-ux * cosB + uy * sinB) * h,
    y: b.y + (-uy * cosB - ux * sinB) * h,
  };
  const b2 = {
    x: b.x + (-ux * cosB - uy * sinB) * h,
    y: b.y + (-uy * cosB + ux * sinB) * h,
  };

  if (!doubleEnded) {
    return samplePolyline([a, b, b1, b, b2], false, step);
  }

  const a1 = {
    x: a.x + (ux * cosB - uy * sinB) * h,
    y: a.y + (uy * cosB + ux * sinB) * h,
  };
  const a2 = {
    x: a.x + (ux * cosB + uy * sinB) * h,
    y: a.y + (uy * cosB - ux * sinB) * h,
  };
  return samplePolyline([a1, a, a2, a, b, b1, b, b2], false, step);
}

// ============================================================================
// Shape Recognition
// ============================================================================

function checkLineMetrics(pts) {
  if (pts.length < 2) return null;
  const start = pts[0];
  const end = pts[pts.length - 1];
  const d = dist(start, end);
  if (d < MIN_SHAPE_SIZE_PX) return null;

  const len = pathLength(pts);
  if (len / d > 1.15) return null;

  const ux = (end.x - start.x) / d;
  const uy = (end.y - start.y) / d;
  let maxDev = 0;
  let sumSq = 0;
  let maxSigned = -Infinity;
  let minSigned = Infinity;
  for (const p of pts) {
    const vx = p.x - start.x;
    const vy = p.y - start.y;
    const proj = vx * ux + vy * uy;
    if (proj < -0.08 * d || proj > 1.08 * d) return null;
    const perp = -vx * uy + vy * ux;
    const absPerp = Math.abs(perp);
    if (absPerp > maxDev) maxDev = absPerp;
    if (perp > maxSigned) maxSigned = perp;
    if (perp < minSigned) minSigned = perp;
    sumSq += perp * perp;
  }
  const rms = Math.sqrt(sumSq / pts.length);
  if (maxDev > Math.max(5, 0.048 * d)) return null;
  if (rms > Math.max(2.6, 0.026 * d)) return null;

  // Reject gentle one-sided arcs (like '(' or ')') whose sagitta exceeds 3.8% of chord
  if ((minSigned >= -1.5 && maxSigned > Math.max(4, 0.042 * d)) ||
      (maxSigned <= 1.5 && -minSigned > Math.max(4, 0.042 * d))) {
    return null;
  }

  return { start, end, length: d, rms, maxDev };
}

function tryRecognizeLine(pts) {
  const m = checkLineMetrics(pts);
  if (!m) return null;
  const cx = (m.start.x + m.end.x) / 2;
  const cy = (m.start.y + m.end.y) / 2;
  const angle = Math.atan2(m.end.y - m.start.y, m.end.x - m.start.x);
  const snappedAngle = snapAngle45(angle, 6 * DEG);
  const half = m.length / 2;
  const a = { x: cx - Math.cos(snappedAngle) * half, y: cy - Math.sin(snappedAngle) * half };
  const b = { x: cx + Math.cos(snappedAngle) * half, y: cy + Math.sin(snappedAngle) * half };
  return {
    type: 'line',
    points: samplePolyline([a, b], false),
    shape: { type: 'line', start: a, end: b },
  };
}

function isBarbStrokeCandidate(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return false;
  const d = dist(pts[0], pts[pts.length - 1]);
  if (d < 6) return false;
  return pathLength(pts) / d <= 1.25;
}

function tryRecognizeSingleStrokeArrow(pts) {
  if (pts.length < 6) return null;
  const start = pts[0];
  let tipIdx = 0;
  let maxDist = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(start, pts[i]);
    if (d > maxDist) {
      maxDist = d;
      tipIdx = i;
    } else if (maxDist >= MIN_SHAPE_SIZE_PX && d < maxDist - 5) {
      // Stop at the first reversal from the shaft tip (avoids picking second visit to tip)
      break;
    }
  }
  if (maxDist < MIN_SHAPE_SIZE_PX || tipIdx < 2 || tipIdx >= pts.length - 3) return null;

  const shaftPts = pts.slice(0, tipIdx + 1);
  const shaftMetrics = checkLineMetrics(shaftPts);
  if (!shaftMetrics) return null;

  const tip = pts[tipIdx];
  const ux = (tip.x - start.x) / maxDist;
  const uy = (tip.y - start.y) / maxDist;

  // Tail after tip must form two barbs on opposite sides of shaft, near tip and pointing backward
  let maxBarbDist = 0;
  let maxPosSide = 0;
  let maxNegSide = 0;
  let maxPosBack = 0;
  let maxNegBack = 0;
  let maxBackward = 0;
  for (let i = tipIdx + 1; i < pts.length; i++) {
    const vx = pts[i].x - tip.x;
    const vy = pts[i].y - tip.y;
    const dTip = Math.hypot(vx, vy);
    if (dTip > maxBarbDist) maxBarbDist = dTip;
    const along = vx * ux + vy * uy; // negative = pointing back along shaft
    const side = -vx * uy + vy * ux;
    if (along > maxDist * 0.12) return null;
    const back = -along;
    if (back > maxBackward) maxBackward = back;
    if (side > maxPosSide) maxPosSide = side;
    if (side > 0 && back > maxPosBack) maxPosBack = back;
    if (side < 0 && -side > maxNegSide) maxNegSide = -side;
    if (side < 0 && back > maxNegBack) maxNegBack = back;
  }

  if (maxBarbDist < 6 || maxBarbDist > maxDist * 0.52) return null;
  if (maxBackward < 5) return null;
  if (maxPosSide < 3.5 || maxNegSide < 3.5) return null;
  if (maxPosBack < 0.28 * maxPosSide || maxNegBack < 0.28 * maxNegSide) return null;
  if (Math.min(maxPosSide, maxNegSide) / Math.max(maxPosSide, maxNegSide) < 0.35) return null;

  const angle = Math.atan2(tip.y - start.y, tip.x - start.x);
  const snapped = snapAngle45(angle, 6 * DEG);
  const b = {
    x: start.x + Math.cos(snapped) * maxDist,
    y: start.y + Math.sin(snapped) * maxDist,
  };
  const headLen = clamp(maxBarbDist * 0.9, 9, 26);

  return {
    type: 'arrow',
    points: sampleArrowPoints(start, b, { headLen }),
    shape: { type: 'arrow', start: { x: start.x, y: start.y }, end: b },
  };
}

function extractShaftCandidates(lineStroke) {
  if (!lineStroke || !Array.isArray(lineStroke.points) || lineStroke.points.length < 2) return null;
  const st = lineStroke.shape?.type;
  if (st === 'double-arrow') return null;

  if (st === 'line' || st === 'arrow') {
    const start = lineStroke.shape.start || lineStroke.points[0];
    const end = lineStroke.shape.end || lineStroke.points[lineStroke.points.length - 1];
    const length = dist(start, end);
    if (length < MIN_SHAPE_SIZE_PX) return null;
    if (st === 'arrow') {
      // Only the tail (start) of an existing single arrow can receive a second tip
      return [{ start: end, end: start, length, existingType: 'arrow' }];
    }
    return [
      { start, end, length, existingType: 'line' },
      { start: end, end: start, length, existingType: 'line' },
    ];
  }

  if (st !== undefined) return null;

  const shaftPts = deduplicate(lineStroke.points, 0.5);
  const shaftMetrics = checkLineMetrics(shaftPts);
  if (!shaftMetrics || shaftMetrics.length < MIN_SHAPE_SIZE_PX) return null;
  return [
    { start: shaftMetrics.start, end: shaftMetrics.end, length: shaftMetrics.length, existingType: 'line' },
    { start: shaftMetrics.end, end: shaftMetrics.start, length: shaftMetrics.length, existingType: 'line' },
  ];
}

function matchTipArmsOnCandidate(cand, apex, arm1Pts, arm2Pts) {
  const d = cand.length;
  const arm1 = arm1Pts[arm1Pts.length - 1];
  const arm2 = arm2Pts[arm2Pts.length - 1];
  const l1 = dist(apex, arm1);
  const l2 = dist(apex, arm2);
  if (l1 < 5 || l2 < 5 || l1 > Math.max(45, d * 0.68) || l2 > Math.max(45, d * 0.68)) return null;
  if (Math.min(l1, l2) / Math.max(l1, l2) < 0.35) return null;
  if (pathLength(arm1Pts) / l1 > 1.28 || pathLength(arm2Pts) / l2 > 1.28) return null;

  const ux = (cand.end.x - cand.start.x) / d;
  const uy = (cand.end.y - cand.start.y) / d;
  const v1x = arm1.x - apex.x;
  const v1y = arm1.y - apex.y;
  const v2x = arm2.x - apex.x;
  const v2y = arm2.y - apex.y;

  const back1 = -(v1x * ux + v1y * uy);
  const back2 = -(v2x * ux + v2y * uy);
  const side1 = -v1x * uy + v1y * ux;
  const side2 = -v2x * uy + v2y * ux;

  if (back1 < 3 || back2 < 3) return null;
  if (side1 * side2 >= 0) return null;
  if (Math.abs(side1) < 3.5 || Math.abs(side2) < 3.5) return null;

  const cosOpen = clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
  const openAngle = Math.acos(cosOpen);
  if (openAngle < 25 * DEG || openAngle > 125 * DEG) return null;

  // Bisector of arms must point backward so tip points along shaft direction u
  const bx = -(v1x / l1 + v2x / l2);
  const by = -(v1y / l1 + v2y / l2);
  const bLen = Math.hypot(bx, by);
  if (bLen < 1e-4) return null;
  const bisectorDotU = (bx * ux + by * uy) / bLen;
  if (bisectorDotU < Math.cos(34 * DEG)) return null;

  // Proximity to shaft endpoint: either apex is close, or shaft end sits inside the straddling arms
  let minTipDist = Infinity;
  for (const p of arm1Pts) {
    const dd = dist(p, cand.end);
    if (dd < minTipDist) minTipDist = dd;
  }
  for (const p of arm2Pts) {
    const dd = dist(p, cand.end);
    if (dd < minTipDist) minTipDist = dd;
  }
  const maxNear = Math.max(12, Math.min(28, 0.22 * d));
  if (minTipDist > maxNear) return null;

  const dx = apex.x - cand.end.x;
  const dy = apex.y - cand.end.y;
  const along = dx * ux + dy * uy;
  const perp = -dx * uy + dy * ux;
  const apexDist = Math.hypot(dx, dy);
  const apexClose = apexDist <= Math.max(25, Math.min(30, 0.15 * d));
  const straddlingAhead = along > 0 && along <= Math.max(34, 0.3 * d) && Math.abs(perp) <= Math.max(16, 0.16 * d);
  if (!apexClose && !straddlingAhead) return null;

  const angle = Math.atan2(cand.end.y - cand.start.y, cand.end.x - cand.start.x);
  const snapped = snapAngle45(angle, 6 * DEG);
  const ext = along > 4 ? along : 0;
  const b = {
    x: cand.start.x + Math.cos(snapped) * (d + ext),
    y: cand.start.y + Math.sin(snapped) * (d + ext),
  };
  const headLen = clamp((l1 + l2) / 2, 9, 26);

  if (cand.existingType === 'arrow') {
    const startPt = b;
    const endPt = { x: cand.start.x, y: cand.start.y };
    return {
      type: 'double-arrow',
      points: sampleArrowPoints(startPt, endPt, { doubleEnded: true, headLen }),
      shape: { type: 'double-arrow', start: startPt, end: endPt },
    };
  }

  return {
    type: 'arrow',
    points: sampleArrowPoints(cand.start, b, { headLen }),
    shape: { type: 'arrow', start: { x: cand.start.x, y: cand.start.y }, end: b },
  };
}

/**
 * Optionally combines a line (or existing single arrow) and a newly drawn V-shaped tip stroke
 * into a single arrow or double-arrow shape.
 *
 * @param {object} lineStroke
 * @param {Array<{ x: number, y: number }>} tipRawPoints
 * @returns {{ type: 'arrow' | 'double-arrow', points: Array<object>, shape: object } | null}
 */
export function recognizeTwoStrokeArrow(lineStroke, tipRawPoints) {
  const candidates = extractShaftCandidates(lineStroke);
  if (!candidates) return null;

  const tipPts = deduplicate(tipRawPoints, 0.5);
  if (tipPts.length < 3) return null;
  const shaftLen = candidates[0].length;
  const tipLen = pathLength(tipPts);
  if (tipLen < 12 || tipLen > Math.max(80, shaftLen * 1.4)) return null;

  // Locate the V apex as the point farthest from the tip's endpoint chord
  const tStart = tipPts[0];
  const tEnd = tipPts[tipPts.length - 1];
  let apexIdx = -1;
  let maxChordDist = 0;
  for (let i = 1; i < tipPts.length - 1; i++) {
    const cd = pointToSegmentDist(tipPts[i], tStart, tEnd);
    if (cd > maxChordDist) {
      maxChordDist = cd;
      apexIdx = i;
    }
  }
  if (apexIdx <= 0 || maxChordDist < 5) return null;

  const arm1Pts = tipPts.slice(0, apexIdx + 1).reverse();
  const arm2Pts = tipPts.slice(apexIdx);
  for (const cand of candidates) {
    const res = matchTipArmsOnCandidate(cand, tipPts[apexIdx], arm1Pts, arm2Pts);
    if (res) return res;
  }
  return null;
}

/**
 * Combines a line (or existing single arrow) and two separate straight barb strokes
 * (e.g. "\" and "/") meeting at an endpoint into an arrow or double-arrow.
 *
 * @param {object} lineStroke
 * @param {Array<{ x: number, y: number }>} barb1RawPoints
 * @param {Array<{ x: number, y: number }>} barb2RawPoints
 * @returns {{ type: 'arrow' | 'double-arrow', points: Array<object>, shape: object } | null}
 */
export function recognizeThreeStrokeArrow(lineStroke, barb1RawPoints, barb2RawPoints) {
  const candidates = extractShaftCandidates(lineStroke);
  if (!candidates) return null;

  const b1 = deduplicate(barb1RawPoints, 0.5);
  const b2 = deduplicate(barb2RawPoints, 0.5);
  if (!isBarbStrokeCandidate(b1) || !isBarbStrokeCandidate(b2)) return null;

  const len1 = dist(b1[0], b1[b1.length - 1]);
  const len2 = dist(b2[0], b2[b2.length - 1]);
  const ends1 = [
    { pt: b1[0], arm: b1.slice() },
    { pt: b1[b1.length - 1], arm: b1.slice().reverse() },
  ];
  const ends2 = [
    { pt: b2[0], arm: b2.slice() },
    { pt: b2[b2.length - 1], arm: b2.slice().reverse() },
  ];

  let bestPair = null;
  let bestGap = Infinity;
  for (const e1 of ends1) {
    for (const e2 of ends2) {
      const g = dist(e1.pt, e2.pt);
      if (g < bestGap) {
        bestGap = g;
        bestPair = { e1, e2 };
      }
    }
  }
  if (!bestPair || bestGap > Math.max(16, 0.35 * Math.min(len1, len2))) return null;

  const apex = {
    x: (bestPair.e1.pt.x + bestPair.e2.pt.x) / 2,
    y: (bestPair.e1.pt.y + bestPair.e2.pt.y) / 2,
  };
  const arm1Pts = [apex, ...bestPair.e1.arm];
  const arm2Pts = [apex, ...bestPair.e2.arm];

  for (const cand of candidates) {
    const res = matchTipArmsOnCandidate(cand, apex, arm1Pts, arm2Pts);
    if (res) return res;
  }
  return null;
}

function extractClosedLoop(pts) {
  const n = pts.length;
  if (n < 6) return null;
  const bounds = pointsBounds(pts);
  if (bounds.diag < MIN_SHAPE_SIZE_PX || Math.max(bounds.width, bounds.height) < MIN_SHAPE_SIZE_PX) {
    return null;
  }

  const totalLen = pathLength(pts);
  const startEndDist = dist(pts[0], pts[n - 1]);
  if (startEndDist > Math.max(36, 0.45 * bounds.diag)) return null;

  // Trim overlapping / overshot ends by finding the closest approach near the ends
  let loopPts = pts;
  const maxHead = Math.floor(n * 0.2);
  const minTail = Math.ceil(n * 0.74);
  let bestI = 0;
  let bestJ = n - 1;
  let bestD = startEndDist;
  for (let i = 0; i <= maxHead; i++) {
    for (let j = minTail; j < n; j++) {
      if (j - i < Math.max(6, Math.floor(n * 0.55))) continue;
      const d = dist(pts[i], pts[j]);
      if (d < bestD) {
        bestD = d;
        bestI = i;
        bestJ = j;
      }
    }
  }
  if (bestD < startEndDist * 0.8 || startEndDist > Math.max(14, 0.16 * bounds.diag)) {
    if (bestD > Math.max(24, 0.28 * bounds.diag)) return null;
    loopPts = pts.slice(bestI, bestJ + 1);
  }

  const loopLen = pathLength(loopPts);
  if (loopLen < 0.72 * totalLen) return null;
  const closedDist = dist(loopPts[0], loopPts[loopPts.length - 1]);
  if (closedDist > Math.max(26, 0.34 * bounds.diag) || closedDist > 0.28 * loopLen) {
    return null;
  }

  // Uniformly resample closed loop
  const closedInput = [...loopPts, loopPts[0]];
  const resampled = resampleOpen(closedInput, 73).slice(0, 72);
  const loopBounds = pointsBounds(resampled);
  if (loopBounds.diag < MIN_SHAPE_SIZE_PX || Math.min(loopBounds.width, loopBounds.height) < 10) {
    return null;
  }

  // Signed area & isoperimetric quotient
  let signedArea2 = 0;
  let cx = 0;
  let cy = 0;
  const m = resampled.length;
  for (let i = 0; i < m; i++) {
    const a = resampled[i];
    const b = resampled[(i + 1) % m];
    signedArea2 += a.x * b.y - b.x * a.y;
    cx += a.x;
    cy += a.y;
  }
  cx /= m;
  cy /= m;
  const area = Math.abs(signedArea2) / 2;
  const perim = pathLength([...resampled, resampled[0]]);
  const iq = (4 * Math.PI * area) / (perim * perim);
  if (iq < 0.28) return null;

  // Winding check around centroid: must sweep ~2π once and stay mostly monotonic
  let totalAngle = 0;
  let posSteps = 0;
  let negSteps = 0;
  for (let i = 0; i < m; i++) {
    const a = resampled[i];
    const b = resampled[(i + 1) % m];
    const ax = a.x - cx;
    const ay = a.y - cy;
    const bx = b.x - cx;
    const by = b.y - cy;
    const da = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    totalAngle += da;
    if (da > 0.005) posSteps++;
    else if (da < -0.005) negSteps++;
  }
  const absTotal = Math.abs(totalAngle);
  if (absTotal < 4.9 || absTotal > 7.6) return null;
  const dominantSteps = totalAngle >= 0 ? posSteps : negSteps;
  if (dominantSteps / Math.max(1, posSteps + negSteps) < 0.76) return null;

  return { pts: resampled, bounds: loopBounds, centroid: { x: cx, y: cy }, area, perim, iq };
}

function fitOrientedEllipse(loop) {
  const { pts, centroid, bounds } = loop;
  const m = pts.length;
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (const p of pts) {
    const dx = p.x - centroid.x;
    const dy = p.y - centroid.y;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  cxx /= m;
  cyy /= m;
  cxy /= m;

  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const local = new Array(m);
  for (let i = 0; i < m; i++) {
    const dx = pts[i].x - centroid.x;
    const dy = pts[i].y - centroid.y;
    const u = dx * cosA + dy * sinA;
    const v = -dx * sinA + dy * cosA;
    local[i] = { u, v };
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  // Refine center slightly using rotated box midpoint
  const offU = (minU + maxU) / 2;
  const offV = (minV + maxV) / 2;
  const cx = centroid.x + offU * cosA - offV * sinA;
  const cy = centroid.y + offU * sinA + offV * cosA;

  // Least-squares fit A*u^2 + B*v^2 = 1
  let sUU = 0;
  let sVV = 0;
  let sUV = 0;
  let sU1 = 0;
  let sV1 = 0;
  for (let i = 0; i < m; i++) {
    const u = local[i].u - offU;
    const v = local[i].v - offV;
    local[i] = { u, v };
    const u2 = u * u;
    const v2 = v * v;
    sUU += u2 * u2;
    sVV += v2 * v2;
    sUV += u2 * v2;
    sU1 += u2;
    sV1 += v2;
  }

  const det = sUU * sVV - sUV * sUV;
  let rx = (maxU - minU) / 2;
  let ry = (maxV - minV) / 2;
  if (det > 1e-6) {
    const A = (sU1 * sVV - sV1 * sUV) / det;
    const B = (sUU * sV1 - sUV * sU1) / det;
    if (A > 1e-9 && B > 1e-9) {
      rx = 1 / Math.sqrt(A);
      ry = 1 / Math.sqrt(B);
    }
  }

  if (rx < 4 || ry < 4) return null;
  const aspect = Math.min(rx, ry) / Math.max(rx, ry);
  if (aspect < 0.22) return null;

  // Compute Sampson geometric distance error
  let sumSq = 0;
  let maxErr = 0;
  const meanAxis = (rx + ry) / 2;
  for (let i = 0; i < m; i++) {
    const { u, v } = local[i];
    const f = (u * u) / (rx * rx) + (v * v) / (ry * ry) - 1;
    const grad = Math.hypot((2 * u) / (rx * rx), (2 * v) / (ry * ry));
    const d = grad > 1e-9 ? Math.abs(f) / grad : meanAxis;
    sumSq += d * d;
    if (d > maxErr) maxErr = d;
  }
  const rms = Math.sqrt(sumSq / m);

  return {
    cx,
    cy,
    rx,
    ry,
    angle,
    aspect,
    rms,
    rmsNorm: rms / meanAxis,
    maxNorm: maxErr / meanAxis,
    diag: bounds.diag,
  };
}

function dpSimplifyOpen(pts, eps) {
  if (pts.length <= 2) return pts.slice();
  const a = pts[0];
  const b = pts[pts.length - 1];
  let maxD = -1;
  let idx = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i], a, b);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps && idx > 0) {
    const left = dpSimplifyOpen(pts.slice(0, idx + 1), eps);
    const right = dpSimplifyOpen(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

function fitLineToPoints(pts) {
  const n = pts.length;
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return { x: mx, y: my, dx: Math.cos(angle), dy: Math.sin(angle) };
}

function intersectLines(l1, l2) {
  const denom = l1.dx * l2.dy - l1.dy * l2.dx;
  if (Math.abs(denom) < 0.22) return null;
  const t = ((l2.x - l1.x) * l2.dy - (l2.y - l1.y) * l2.dx) / denom;
  return { x: l1.x + t * l1.dx, y: l1.y + t * l1.dy };
}

function extractPolygonVertices(loop) {
  const { pts, centroid, bounds } = loop;
  const m = pts.length;

  // Split closed loop at point A farthest from centroid and opposite point B
  let idxA = 0;
  let maxDistA = -1;
  for (let i = 0; i < m; i++) {
    const d = dist(pts[i], centroid);
    if (d > maxDistA) {
      maxDistA = d;
      idxA = i;
    }
  }
  const rotated = [...pts.slice(idxA), ...pts.slice(0, idxA)];
  let idxB = Math.floor(m / 2);
  let maxDistB = -1;
  for (let i = 2; i < m - 2; i++) {
    const d = dist(rotated[0], rotated[i]);
    if (d > maxDistB) {
      maxDistB = d;
      idxB = i;
    }
  }

  const eps = Math.max(3.5, 0.028 * bounds.diag);
  const part1 = dpSimplifyOpen(rotated.slice(0, idxB + 1), eps);
  const part2 = dpSimplifyOpen([...rotated.slice(idxB), rotated[0]], eps);
  let verts = [...part1.slice(0, -1), ...part2.slice(0, -1)];

  // Map vertices back to indices in `rotated` for edge refinement
  const minEdgeLen = Math.max(6, 0.065 * bounds.diag);
  const minAngleRad = 22 * DEG;

  // Iteratively merge close vertices or shallow bends
  let changed = true;
  while (changed && verts.length > 3) {
    changed = false;

    // Merge shortest edge if below minEdgeLen
    let shortIdx = -1;
    let shortLen = minEdgeLen;
    for (let i = 0; i < verts.length; i++) {
      const len = dist(verts[i], verts[(i + 1) % verts.length]);
      if (len < shortLen) {
        shortLen = len;
        shortIdx = i;
      }
    }
    if (shortIdx >= 0) {
      const next = (shortIdx + 1) % verts.length;
      const merged = {
        x: (verts[shortIdx].x + verts[next].x) / 2,
        y: (verts[shortIdx].y + verts[next].y) / 2,
      };
      if (next === 0) {
        verts[0] = merged;
        verts.pop();
      } else {
        verts.splice(shortIdx, 2, merged);
      }
      changed = true;
      continue;
    }

    // Remove flattest corner (turning angle < 22 deg or tiny chord deviation)
    let flatIdx = -1;
    let flatScore = Infinity;
    for (let i = 0; i < verts.length; i++) {
      const prev = verts[(i - 1 + verts.length) % verts.length];
      const curr = verts[i];
      const next = verts[(i + 1) % verts.length];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-4 || l2 < 1e-4) {
        flatIdx = i;
        break;
      }
      const cosAng = clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
      const turn = Math.acos(cosAng);
      const dev = pointToSegmentDist(curr, prev, next);
      if ((turn < minAngleRad || dev < Math.max(3.5, 0.032 * bounds.diag)) && turn < flatScore) {
        flatScore = turn;
        flatIdx = i;
      }
    }
    if (flatIdx >= 0) {
      verts.splice(flatIdx, 1);
      changed = true;
    }
  }

  if (verts.length < 3 || verts.length > 8) return null;

  // Refine corners by fitting lines to the interior of each edge and intersecting
  const vertIdx = verts.map((v) => {
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < m; i++) {
      const d = dist(rotated[i], v);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    return bestI;
  });

  // Sort indices monotonically along loop so edge slices are clean
  const order = verts.map((_, i) => i).sort((a, b) => vertIdx[a] - vertIdx[b]);
  const orderedIdx = order.map((i) => vertIdx[i]);
  verts = order.map((i) => verts[i]);

  const edgeLines = [];
  for (let i = 0; i < verts.length; i++) {
    const startI = orderedIdx[i];
    const endI = i + 1 < verts.length ? orderedIdx[i + 1] : orderedIdx[0] + m;
    const span = endI - startI;
    const trim = Math.max(1, Math.floor(span * 0.15));
    const slice = [];
    for (let k = startI + trim; k <= endI - trim; k++) {
      slice.push(rotated[k % m]);
    }
    edgeLines.push(slice.length >= 3 ? fitLineToPoints(slice) : null);
  }

  const refined = verts.map((v, i) => {
    const lPrev = edgeLines[(i - 1 + verts.length) % verts.length];
    const lCurr = edgeLines[i];
    if (lPrev && lCurr) {
      const inter = intersectLines(lPrev, lCurr);
      if (inter && dist(inter, v) <= Math.max(12, 0.12 * bounds.diag)) {
        return inter;
      }
    }
    return v;
  });

  // Evaluate polygon fit error and outward edge sagitta
  let sumSq = 0;
  let maxErr = 0;
  const edgeSagSum = new Float64Array(refined.length);
  const edgeSagCnt = new Int32Array(refined.length);

  for (const p of pts) {
    let bestD = Infinity;
    let bestEdge = 0;
    let bestSigned = 0;
    for (let e = 0; e < refined.length; e++) {
      const a = refined[e];
      const b = refined[(e + 1) % refined.length];
      const d = pointToSegmentDist(p, a, b);
      if (d < bestD) {
        bestD = d;
        bestEdge = e;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-6) {
          // Outward normal relative to centroid
          let nx = dy / len;
          let ny = -dx / len;
          const midX = (a.x + b.x) / 2;
          const midY = (a.y + b.y) / 2;
          if ((midX - centroid.x) * nx + (midY - centroid.y) * ny < 0) {
            nx = -nx;
            ny = -ny;
          }
          bestSigned = (p.x - a.x) * nx + (p.y - a.y) * ny;
        }
      }
    }
    sumSq += bestD * bestD;
    if (bestD > maxErr) maxErr = bestD;
    edgeSagSum[bestEdge] += bestSigned;
    edgeSagCnt[bestEdge] += 1;
  }

  let sagRatioSum = 0;
  let sagEdges = 0;
  for (let e = 0; e < refined.length; e++) {
    if (edgeSagCnt[e] === 0) continue;
    const edgeLen = dist(refined[e], refined[(e + 1) % refined.length]);
    if (edgeLen > 1e-4) {
      sagRatioSum += (edgeSagSum[e] / edgeSagCnt[e]) / edgeLen;
      sagEdges++;
    }
  }
  const outwardSagittaRatio = sagEdges > 0 ? sagRatioSum / sagEdges : 0;

  // Measure chord sagitta and vertex-vs-edge-interior turning concentration on the loop itself
  let chordSagSum = 0;
  let chordSagEdges = 0;
  let sumVertexTurn = 0;
  let sumMidTurn = 0;
  let sharpCornerCount = 0;
  const nVerts = refined.length;
  for (let i = 0; i < nVerts; i++) {
    const startI = orderedIdx[i];
    const endI = i + 1 < nVerts ? orderedIdx[i + 1] : orderedIdx[0] + m;
    const span = endI - startI;
    const midI = startI + Math.floor(span / 2);
    const pStart = rotated[startI % m];
    const pMid = rotated[midI % m];
    const pEnd = rotated[endI % m];

    const a1x = pMid.x - pStart.x;
    const a1y = pMid.y - pStart.y;
    const a2x = pEnd.x - pMid.x;
    const a2y = pEnd.y - pMid.y;
    const midTurn = Math.abs(Math.atan2(a1x * a2y - a1y * a2x, a1x * a2x + a1y * a2y));
    sumMidTurn += midTurn;

    const chordLen = dist(pStart, pEnd);
    if (chordLen > 1e-4 && span >= 3) {
      let nx = (pEnd.y - pStart.y) / chordLen;
      let ny = -(pEnd.x - pStart.x) / chordLen;
      const mx = (pStart.x + pEnd.x) / 2;
      const my = (pStart.y + pEnd.y) / 2;
      if ((mx - centroid.x) * nx + (my - centroid.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const s1 = startI + Math.floor(span * 0.25);
      const s2 = startI + Math.ceil(span * 0.75);
      let sagSum = 0;
      let cnt = 0;
      for (let k = s1; k <= s2; k++) {
        const p = rotated[k % m];
        sagSum += (p.x - pStart.x) * nx + (p.y - pStart.y) * ny;
        cnt++;
      }
      chordSagSum += (sagSum / Math.max(1, cnt)) / chordLen;
      chordSagEdges++;
    }

    const prevStartI = i === 0 ? orderedIdx[nVerts - 1] - m : orderedIdx[i - 1];
    const prevMidI = prevStartI + Math.floor((startI - prevStartI) / 2);
    const pPrevMid = rotated[(prevMidI + m) % m];
    const v1x = pStart.x - pPrevMid.x;
    const v1y = pStart.y - pPrevMid.y;
    const vTurn = Math.abs(Math.atan2(v1x * a1y - v1y * a1x, v1x * a1x + v1y * a1y));
    sumVertexTurn += vTurn;
    if (vTurn >= 24 * DEG && vTurn >= 2.0 * Math.max(midTurn, 0.08)) {
      sharpCornerCount++;
    }
  }

  const chordSagRatio = chordSagEdges > 0 ? chordSagSum / chordSagEdges : 0;
  const cornerConcentration = sumVertexTurn / Math.max(1e-4, sumVertexTurn + sumMidTurn);
  const turnRatio = sumVertexTurn / Math.max(1e-4, sumMidTurn);

  return {
    vertices: refined,
    rms: Math.sqrt(sumSq / m),
    maxErr,
    outwardSagittaRatio,
    chordSagRatio,
    cornerConcentration,
    turnRatio,
    sharpCornerCount,
  };
}

function isConvexPolygon(verts) {
  let sign = 0;
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const c = verts[(i + 2) % n];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-4) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return sign !== 0;
}

function classifyAndSnapPolygon(poly, loop) {
  const verts = poly.vertices;
  const n = verts.length;
  const diag = loop.bounds.diag;
  if (!isConvexPolygon(verts)) return null;

  // Ensure counter-clockwise orientation
  let signed2 = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    signed2 += a.x * b.y - b.x * a.y;
  }
  const ccw = signed2 >= 0 ? verts.slice() : verts.slice().reverse();

  // Compute edge lengths & interior angles
  const lengths = [];
  const angles = [];
  for (let i = 0; i < n; i++) {
    const prev = ccw[(i - 1 + n) % n];
    const curr = ccw[i];
    const next = ccw[(i + 1) % n];
    lengths.push(dist(curr, next));
    const ux = prev.x - curr.x;
    const uy = prev.y - curr.y;
    const vx = next.x - curr.x;
    const vy = next.y - curr.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    const cosA = lu > 1e-6 && lv > 1e-6 ? clamp((ux * vx + uy * vy) / (lu * lv), -1, 1) : 1;
    angles.push(Math.acos(cosA));
  }

  const minLen = Math.min(...lengths);
  const maxLen = Math.max(...lengths);
  if (minLen < Math.max(8, 0.08 * diag)) return null;

  if (n === 3) {
    if (poly.rms / diag > 0.058 || poly.maxErr / diag > 0.13) return null;
    if (Math.min(...angles) < 16 * DEG) return null;

    let snapped = ccw;
    // Center at centroid
    const cx = (ccw[0].x + ccw[1].x + ccw[2].x) / 3;
    const cy = (ccw[0].y + ccw[1].y + ccw[2].y) / 3;

    if (maxLen / minLen <= 1.16) {
      // Snap to equilateral triangle
      const r = (dist(ccw[0], { x: cx, y: cy }) + dist(ccw[1], { x: cx, y: cy }) + dist(ccw[2], { x: cx, y: cy })) / 3;
      const baseAngle = Math.atan2(ccw[0].y - cy, ccw[0].x - cx);
      // Check if an edge is close to horizontal/vertical/45deg
      const edgeAngle = Math.atan2(ccw[1].y - ccw[0].y, ccw[1].x - ccw[0].x);
      const snappedEdge = snapAngle45(edgeAngle, 7 * DEG);
      const rot = baseAngle + (snappedEdge - edgeAngle);
      snapped = [0, 1, 2].map((k) => {
        const a = rot + (k * 2 * Math.PI) / 3;
        return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
      });
    } else {
      // Check for right triangle (one angle near 90°)
      let rightIdx = -1;
      let bestDiff = 9 * DEG;
      for (let i = 0; i < 3; i++) {
        const diff = Math.abs(angles[i] - Math.PI / 2);
        if (diff < bestDiff) {
          bestDiff = diff;
          rightIdx = i;
        }
      }
      if (rightIdx >= 0) {
        const corner = ccw[rightIdx];
        const pPrev = ccw[(rightIdx + 2) % 3];
        const pNext = ccw[(rightIdx + 1) % 3];
        const a1 = Math.atan2(pPrev.y - corner.y, pPrev.x - corner.x);
        const l1 = dist(corner, pPrev);
        const l2 = dist(corner, pNext);
        const s1 = snapAngle45(a1, 7 * DEG);
        // Pick perpendicular direction matching pNext
        const cross = (pPrev.x - corner.x) * (pNext.y - corner.y) - (pPrev.y - corner.y) * (pNext.x - corner.x);
        const s2 = s1 + (cross >= 0 ? Math.PI / 2 : -Math.PI / 2);
        snapped = [
          corner,
          { x: corner.x + l1 * Math.cos(s1), y: corner.y + l1 * Math.sin(s1) },
          { x: corner.x + l2 * Math.cos(s2), y: corner.y + l2 * Math.sin(s2) },
        ];
      } else {
        // Gentle orientation snap if one edge is near 0/45/90°
        let bestEdgeDiff = 6 * DEG;
        let rotDelta = 0;
        for (let i = 0; i < 3; i++) {
          const ea = Math.atan2(ccw[(i + 1) % 3].y - ccw[i].y, ccw[(i + 1) % 3].x - ccw[i].x);
          const sa = snapAngle45(ea, bestEdgeDiff);
          if (sa !== ea && Math.abs(sa - ea) < bestEdgeDiff) {
            bestEdgeDiff = Math.abs(sa - ea);
            rotDelta = sa - ea;
          }
        }
        if (rotDelta !== 0) {
          const c = Math.cos(rotDelta);
          const s = Math.sin(rotDelta);
          snapped = ccw.map((v) => ({
            x: cx + (v.x - cx) * c - (v.y - cy) * s,
            y: cy + (v.x - cx) * s + (v.y - cy) * c,
          }));
        }
      }
    }

    return {
      type: 'triangle',
      points: samplePolyline(snapped, true),
      shape: { type: 'triangle', vertices: snapped },
    };
  }

  if (n === 4) {
    if (poly.rms / diag > 0.058 || poly.maxErr / diag > 0.13) return null;

    const cx = (ccw[0].x + ccw[1].x + ccw[2].x + ccw[3].x) / 4;
    const cy = (ccw[0].y + ccw[1].y + ccw[2].y + ccw[3].y) / 4;

    const oppRatio02 = Math.abs(lengths[0] - lengths[2]) / Math.max(lengths[0], lengths[2]);
    const oppRatio13 = Math.abs(lengths[1] - lengths[3]) / Math.max(lengths[1], lengths[3]);
    const maxRightDev = Math.max(...angles.map((a) => Math.abs(a - Math.PI / 2)));
    const diag0 = dist(ccw[0], ccw[2]);
    const diag1 = dist(ccw[1], ccw[3]);
    const diagDiff = Math.abs(diag0 - diag1) / Math.max(diag0, diag1);

    // Check Rectangle / Square first
    if (oppRatio02 <= 0.24 && oppRatio13 <= 0.24 && (maxRightDev <= 20 * DEG || diagDiff <= 0.18)) {
      // Compute orientation from edge vectors (e0 and opposite -e2, plus e1-90° and -e3-90°)
      const e0x = ccw[1].x - ccw[0].x;
      const e0y = ccw[1].y - ccw[0].y;
      const e2x = ccw[2].x - ccw[3].x;
      const e2y = ccw[2].y - ccw[3].y;
      const e1x = ccw[2].x - ccw[1].x;
      const e1y = ccw[2].y - ccw[1].y;
      const e3x = ccw[3].x - ccw[0].x;
      const e3y = ccw[3].y - ccw[0].y;
      // Rotate e1, e3 by -90 deg so they align with e0
      const ux = e0x + e2x + e1y + e3y;
      const uy = e0y + e2y - e1x - e3x;
      const theta = snapAngle45(Math.atan2(uy, ux), 7 * DEG);

      let w = (lengths[0] + lengths[2]) / 2;
      let h = (lengths[1] + lengths[3]) / 2;
      const isSquare = Math.min(w, h) / Math.max(w, h) >= 0.85;
      if (isSquare) {
        w = h = (w + h) / 2;
      }

      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const hw = w / 2;
      const hh = h / 2;
      const corners = [
        { x: cx - hw * cosT + hh * sinT, y: cy - hw * sinT - hh * cosT },
        { x: cx + hw * cosT + hh * sinT, y: cy + hw * sinT - hh * cosT },
        { x: cx + hw * cosT - hh * sinT, y: cy + hw * sinT + hh * cosT },
        { x: cx - hw * cosT - hh * sinT, y: cy - hw * sinT + hh * cosT },
      ];
      const type = isSquare ? 'square' : 'rectangle';
      return {
        type,
        points: samplePolyline(corners, true),
        shape: { type, center: { x: cx, y: cy }, width: w, height: h, angle: theta, vertices: corners },
      };
    }

    // Check Rhombus (Raute): 4 roughly equal sides + roughly perpendicular diagonals + non-90° angles
    const sideRatio = minLen / maxLen;
    const d0x = ccw[2].x - ccw[0].x;
    const d0y = ccw[2].y - ccw[0].y;
    const d1x = ccw[3].x - ccw[1].x;
    const d1y = ccw[3].y - ccw[1].y;
    const diagCos = (diag0 > 1e-6 && diag1 > 1e-6)
      ? Math.abs((d0x * d1x + d0y * d1y) / (diag0 * diag1))
      : 1;
    const diagPerpAngle = Math.acos(clamp(diagCos, 0, 1)); // 90° means perpendicular

    if (sideRatio >= 0.76 && diagPerpAngle >= 70 * DEG && maxRightDev > 10 * DEG) {
      // Align major diagonal and snap to 0/45/90°
      const theta = snapAngle45(Math.atan2(d0y, d0x), 7 * DEG);
      const rx = diag0 / 2;
      const ry = diag1 / 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const corners = [
        { x: cx + rx * cosT, y: cy + rx * sinT },
        { x: cx - ry * sinT, y: cy + ry * cosT },
        { x: cx - rx * cosT, y: cy - rx * sinT },
        { x: cx + ry * sinT, y: cy - ry * cosT },
      ];
      return {
        type: 'diamond',
        points: samplePolyline(corners, true),
        shape: { type: 'diamond', center: { x: cx, y: cy }, rx, ry, angle: theta, vertices: corners },
      };
    }

    return null;
  }

  // General polygon (5–8 corners)
  if (n >= 5 && n <= 8) {
    if (poly.rms / diag > 0.048 || poly.maxErr / diag > 0.11) return null;
    if (poly.outwardSagittaRatio > 0.055) return null;

    let cx = 0;
    let cy = 0;
    for (const v of ccw) {
      cx += v.x;
      cy += v.y;
    }
    cx /= n;
    cy /= n;

    const radii = ccw.map((v) => dist(v, { x: cx, y: cy }));
    const meanR = radii.reduce((a, b) => a + b, 0) / n;
    const stdR = Math.sqrt(radii.reduce((s, r) => s + (r - meanR) ** 2, 0) / n);
    let snapped = ccw;

    // Snap to regular N-gon if radii & side lengths are fairly uniform
    if (stdR / meanR <= 0.16 && minLen / maxLen >= 0.62) {
      // Circular average of vertex angle offsets (mod 2π/n)
      const sector = (2 * Math.PI) / n;
      let sumCos = 0;
      let sumSin = 0;
      for (let i = 0; i < n; i++) {
        const a = Math.atan2(ccw[i].y - cy, ccw[i].x - cx) - i * sector;
        sumCos += Math.cos(a * n);
        sumSin += Math.sin(a * n);
      }
      let baseAngle = Math.atan2(sumSin, sumCos) / n;
      // Snap upright if near -π/2 or 0
      const step = Math.PI / 4;
      const nearest45 = Math.round(baseAngle / step) * step;
      if (Math.abs(baseAngle - nearest45) <= 7 * DEG) baseAngle = nearest45;

      snapped = Array.from({ length: n }, (_, i) => {
        const a = baseAngle + i * sector;
        return { x: cx + meanR * Math.cos(a), y: cy + meanR * Math.sin(a) };
      });
    }

    return {
      type: 'polygon',
      points: samplePolyline(snapped, true),
      shape: { type: 'polygon', sides: n, vertices: snapped },
    };
  }

  return null;
}

/**
 * Attempts to recognize a freehand stroke as a geometric shape.
 * Conservative by design: returns null if the stroke resembles handwriting,
 * digits, hooks, or is smaller than ~24 px.
 *
 * @param {Array<{ x: number, y: number, p?: number, t?: number }>} rawPoints
 * @returns {{ type: string, points: Array<{ x: number, y: number, p: number, t: number }>, shape: object } | null}
 */
export function recognizeShape(rawPoints) {
  const pts = deduplicate(rawPoints, 0.5);
  if (pts.length < 2) return null;

  const bounds = pointsBounds(pts);
  if (bounds.diag < MIN_SHAPE_SIZE_PX || Math.max(bounds.width, bounds.height) < MIN_SHAPE_SIZE_PX) {
    return null;
  }

  // 1. Open straight line
  const line = tryRecognizeLine(pts);
  if (line) return line;

  // 2. Single-stroke arrow (straight shaft + two backward barbs at tip)
  const arrow = tryRecognizeSingleStrokeArrow(pts);
  if (arrow) return arrow;

  // 3. Closed shapes (circle/ellipse, triangle, square/rectangle, diamond, polygon 5–8)
  const loop = extractClosedLoop(pts);
  if (!loop) return null;

  const ellipse = fitOrientedEllipse(loop);
  const poly = extractPolygonVertices(loop);
  const polyCandidate = poly ? classifyAndSnapPolygon(poly, loop) : null;

  // Decide between ellipse/circle and polygon using fit error, chord sagitta, and corner concentration
  const ellipseOk = ellipse && ellipse.rmsNorm <= 0.11 && ellipse.maxNorm <= 0.23;

  if (polyCandidate && poly) {
    const n = poly.vertices.length;
    const hasCorners =
      n <= 4
        ? poly.chordSagRatio <= 0.08 && poly.cornerConcentration >= 0.68
        : n <= 6
          ? poly.sharpCornerCount >= n - 1 &&
            poly.cornerConcentration >= 0.72 &&
            poly.chordSagRatio <= 0.048
          : poly.sharpCornerCount >= n - 1 &&
            poly.cornerConcentration >= 0.76 &&
            poly.turnRatio >= 2.6 &&
            poly.chordSagRatio <= 0.034;

    if (hasCorners) {
      if (n >= 7 && ellipse && !(poly.rms < ellipse.rms * 0.65)) {
        // Never classify a shape as a 7-/8-gon unless it fits much tighter than an ellipse
      } else if (!ellipseOk) {
        return polyCandidate;
      } else if (n <= 4) {
        // Triangles and quads with lower fit error than ellipse win clearly
        if (poly.rms < ellipse.rms * 0.85 || poly.rms / loop.bounds.diag < 0.042) {
          return polyCandidate;
        }
      } else if (n <= 6) {
        if (
          poly.outwardSagittaRatio <= 0.048 &&
          poly.rms / loop.bounds.diag <= 0.036 &&
          poly.rms < ellipse.rms * 0.78
        ) {
          return polyCandidate;
        }
      } else {
        // 7-/8-gons require very straight edges and a much tighter fit than an ellipse
        if (
          poly.outwardSagittaRatio <= 0.036 &&
          poly.rms / loop.bounds.diag <= 0.028 &&
          poly.rms < ellipse.rms * 0.65
        ) {
          return polyCandidate;
        }
      }
    }
  }

  if (ellipseOk) {
    const isCircle = ellipse.aspect >= 0.85;
    if (isCircle) {
      const r = (ellipse.rx + ellipse.ry) / 2;
      return {
        type: 'circle',
        points: sampleEllipsePoints(ellipse.cx, ellipse.cy, r, r, 0),
        shape: { type: 'circle', cx: ellipse.cx, cy: ellipse.cy, r },
      };
    }
    const angle = snapAngle45(ellipse.angle, 7 * DEG);
    return {
      type: 'ellipse',
      points: sampleEllipsePoints(ellipse.cx, ellipse.cy, ellipse.rx, ellipse.ry, angle),
      shape: { type: 'ellipse', cx: ellipse.cx, cy: ellipse.cy, rx: ellipse.rx, ry: ellipse.ry, angle },
    };
  }

  return null;
}

// ============================================================================
// Menu Shape Builders (kind: 'shape')
// ============================================================================

function regularUnitPolygon(n, startAngleRad) {
  const raw = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = startAngleRad + (i * 2 * Math.PI) / n;
    const x = Math.cos(a);
    const y = Math.sin(a);
    raw.push({ x, y });
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const w = maxX - minX || 1;
  const h = maxY - minY || 1;
  return raw.map((p) => ({ x: (p.x - minX) / w, y: (p.y - minY) / h }));
}

function normalizedBox(startPt, currPt, keepSquare) {
  let dx = currPt.x - startPt.x;
  let dy = currPt.y - startPt.y;
  if (keepSquare) {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx >= 0 ? 1 : -1) * size;
    dy = (dy >= 0 ? 1 : -1) * size;
  }
  const endX = startPt.x + dx;
  const endY = startPt.y + dy;
  const left = Math.min(startPt.x, endX);
  const top = Math.min(startPt.y, endY);
  const width = Math.abs(dx);
  const height = Math.abs(dy);
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function snappedSegmentEnd(startPt, currPt, snap15) {
  const dx = currPt.x - startPt.x;
  const dy = currPt.y - startPt.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return { x: currPt.x, y: currPt.y };
  if (!snap15) return { x: currPt.x, y: currPt.y };
  const angle = snapAngle15(Math.atan2(dy, dx));
  return { x: startPt.x + Math.cos(angle) * len, y: startPt.y + Math.sin(angle) * len };
}

/**
 * Generates strokes for an interactive shape drag from `startPt` to `currPt`.
 *
 * @param {string} shapeType
 * @param {{ x: number, y: number }} startPt
 * @param {{ x: number, y: number }} currPt
 * @param {{ color?: string, width?: number, shift?: boolean }} [options]
 * @returns {Array<object>}
 */
export function buildShapeStrokes(shapeType, startPt, currPt, { color = '#1d2a44', width = 2.2, shift = false } = {}) {
  const makeStroke = (points, shapeMeta, overrides = {}) => ({
    kind: 'pen',
    color,
    width,
    opacity: 1,
    points,
    shape: shapeMeta,
    ...overrides,
  });

  if (shapeType === 'line' || shapeType === 'arrow' || shapeType === 'double-arrow') {
    const a = { x: startPt.x, y: startPt.y };
    const b = snappedSegmentEnd(startPt, currPt, shift);
    if (shapeType === 'line') {
      return [makeStroke(samplePolyline([a, b], false), { type: 'line', start: a, end: b })];
    }
    const doubleEnded = shapeType === 'double-arrow';
    return [
      makeStroke(sampleArrowPoints(a, b, { doubleEnded }), {
        type: shapeType,
        start: a,
        end: b,
      }),
    ];
  }

  const box = normalizedBox(startPt, currPt, shift);
  const { left, top, width: w, height: h, right, bottom } = box;
  const cx = left + w / 2;
  const cy = top + h / 2;

  switch (shapeType) {
    case 'rectangle': {
      const verts = [
        { x: left, y: top },
        { x: right, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
      ];
      const type = shift || Math.abs(w - h) < 1 ? 'square' : 'rectangle';
      return [makeStroke(samplePolyline(verts, true), { type, left, top, width: w, height: h })];
    }

    case 'ellipse': {
      const rx = w / 2;
      const ry = h / 2;
      if (rx < 1 || ry < 1) return [];
      const type = shift || Math.abs(rx - ry) < 1 ? 'circle' : 'ellipse';
      return [
        makeStroke(sampleEllipsePoints(cx, cy, rx, ry, 0), {
          type,
          cx,
          cy,
          rx,
          ry,
        }),
      ];
    }

    case 'triangle': {
      const verts = [
        { x: cx, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
      ];
      return [makeStroke(samplePolyline(verts, true), { type: 'triangle', vertices: verts })];
    }

    case 'right-triangle': {
      const verts = [
        { x: left, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
      ];
      return [makeStroke(samplePolyline(verts, true), { type: 'right-triangle', vertices: verts })];
    }

    case 'diamond': {
      const verts = [
        { x: cx, y: top },
        { x: right, y: cy },
        { x: cx, y: bottom },
        { x: left, y: cy },
      ];
      return [makeStroke(samplePolyline(verts, true), { type: 'diamond', vertices: verts })];
    }

    case 'pentagon': {
      const unit = regularUnitPolygon(5, -Math.PI / 2);
      const verts = unit.map((p) => ({ x: left + p.x * w, y: top + p.y * h }));
      return [makeStroke(samplePolyline(verts, true), { type: 'polygon', sides: 5, vertices: verts })];
    }

    case 'hexagon': {
      const unit = regularUnitPolygon(6, -Math.PI / 2);
      const verts = unit.map((p) => ({ x: left + p.x * w, y: top + p.y * h }));
      return [makeStroke(samplePolyline(verts, true), { type: 'polygon', sides: 6, vertices: verts })];
    }

    case 'axes':
    case 'grid': {
      const strokes = [];
      if (shapeType === 'grid') {
        const minDim = Math.min(w, h);
        const step = clamp(minDim / 6, 18, 36);
        const gridW = Math.max(0.8, width * 0.55);
        const gridOpacity = 0.25;

        for (let x = cx - step; x >= left + 2; x -= step) {
          strokes.push(
            makeStroke(
              samplePolyline([{ x, y: top }, { x, y: bottom }], false, 12),
              { type: 'grid-line' },
              { width: gridW, opacity: gridOpacity },
            ),
          );
        }
        for (let x = cx + step; x <= right - 2; x += step) {
          strokes.push(
            makeStroke(
              samplePolyline([{ x, y: top }, { x, y: bottom }], false, 12),
              { type: 'grid-line' },
              { width: gridW, opacity: gridOpacity },
            ),
          );
        }
        for (let y = cy - step; y >= top + 2; y -= step) {
          strokes.push(
            makeStroke(
              samplePolyline([{ x: left, y }, { x: right, y }], false, 12),
              { type: 'grid-line' },
              { width: gridW, opacity: gridOpacity },
            ),
          );
        }
        for (let y = cy + step; y <= bottom - 2; y += step) {
          strokes.push(
            makeStroke(
              samplePolyline([{ x: left, y }, { x: right, y }], false, 12),
              { type: 'grid-line' },
              { width: gridW, opacity: gridOpacity },
            ),
          );
        }
      }

      const headX = clamp(w * 0.1, 8, 18);
      const headY = clamp(h * 0.1, 8, 18);
      strokes.push(
        makeStroke(
          sampleArrowPoints({ x: left, y: cy }, { x: right, y: cy }, { headLen: headX }),
          { type: 'axis-x' },
        ),
      );
      strokes.push(
        makeStroke(
          sampleArrowPoints({ x: cx, y: bottom }, { x: cx, y: top }, { headLen: headY }),
          { type: 'axis-y' },
        ),
      );
      return strokes;
    }

    default:
      return [];
  }
}

export const SHAPE_DEFINITIONS = [
  { id: 'line', label: 'Linie' },
  { id: 'arrow', label: 'Pfeil' },
  { id: 'double-arrow', label: 'Doppelpfeil' },
  { id: 'rectangle', label: 'Rechteck' },
  { id: 'ellipse', label: 'Kreis / Ellipse' },
  { id: 'triangle', label: 'Dreieck' },
  { id: 'right-triangle', label: 'Rechtwinkliges Dreieck' },
  { id: 'diamond', label: 'Raute' },
  { id: 'pentagon', label: 'Fünfeck' },
  { id: 'hexagon', label: 'Sechseck' },
  { id: 'axes', label: 'Koordinatenachsen' },
  { id: 'grid', label: 'Koordinatensystem' },
];
