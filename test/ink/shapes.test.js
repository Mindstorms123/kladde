import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHAPE_DEFINITIONS,
  buildShapeStrokes,
  recognizeShape,
  recognizeThreeStrokeArrow,
  recognizeTwoStrokeArrow,
} from '../../src/renderer/ink/shapes.js';

function createRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function wobblePoints(pts, noiseAmp, rng) {
  return pts.map((pt, i) => {
    const fade = i === 0 || i === pts.length - 1 ? 0.5 : 1;
    const dx = (rng() * 2 - 1) * noiseAmp * fade;
    const dy = (rng() * 2 - 1) * noiseAmp * fade;
    return { x: pt.x + dx, y: pt.y + dy, p: 0.2 + rng() * 0.6, t: i * 12 };
  });
}

function sampleSegment(a, b, steps = 20) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

function makePolygonStroke(vertices, noiseAmp, rng, { closed = true, overshoot = 0 } = {}) {
  const pts = [];
  const count = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < count; i++) {
    const seg = sampleSegment(vertices[i], vertices[(i + 1) % vertices.length], 16);
    if (i > 0) seg.shift();
    pts.push(...seg);
  }
  if (overshoot > 0 && pts.length > 4) {
    const end = pts[pts.length - 1];
    const dir = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
    const len = Math.hypot(dir.x, dir.y) || 1;
    pts.push({ x: end.x + (dir.x / len) * overshoot, y: end.y + (dir.y / len) * overshoot });
  }
  return wobblePoints(pts, noiseAmp, rng);
}

function makeEllipseStroke(cx, cy, rx, ry, angleRad, noiseAmp, rng, { arcRatio = 1.0, n = 64 } = {}) {
  const pts = [];
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  for (let i = 0; i <= n; i++) {
    const theta = (i / n) * Math.PI * 2 * arcRatio;
    const lx = rx * Math.cos(theta);
    const ly = ry * Math.sin(theta);
    pts.push({
      x: cx + lx * cosA - ly * sinA,
      y: cy + lx * sinA + ly * cosA,
    });
  }
  return wobblePoints(pts, noiseAmp, rng);
}

function makeRotatedRect(cx, cy, w, h, angleRad) {
  const hw = w / 2;
  const hh = h / 2;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [
    { x: cx - hw * c + hh * s, y: cy - hw * s - hh * c },
    { x: cx + hw * c + hh * s, y: cy + hw * s - hh * c },
    { x: cx + hw * c - hh * s, y: cy + hw * s + hh * c },
    { x: cx - hw * c - hh * s, y: cy - hw * s + hh * c },
  ];
}

function makeRhombus(cx, cy, rx, ry, angleRad) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [
    { x: cx + rx * c, y: cy + rx * s },
    { x: cx - ry * s, y: cy + ry * c },
    { x: cx - rx * c, y: cy - rx * s },
    { x: cx + ry * s, y: cy - ry * c },
  ];
}

function makeRegularPoly(cx, cy, r, sides, angleRad) {
  return Array.from({ length: sides }, (_, i) => {
    const a = angleRad + (i * 2 * Math.PI) / sides;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

function makeOneStrokeArrow(a, b, headLen, noiseAmp, rng) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const ang = (28 * Math.PI) / 180;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const b1 = { x: b.x + (-ux * c + uy * s) * headLen, y: b.y + (-uy * c - ux * s) * headLen };
  const b2 = { x: b.x + (-ux * c - uy * s) * headLen, y: b.y + (-uy * c + ux * s) * headLen };
  return makePolygonStroke([a, b, b1, b, b2], noiseAmp, rng, { closed: false });
}

test('recognizeShape: positive shapes across sizes, rotations, and synthetic noise', () => {
  const rng = createRng(1337);
  const cases = [];

  // Lines (various lengths, angles, noise)
  for (const [len, ang, noise] of [
    [50, 0.04, 1.2],
    [160, Math.PI / 2 - 0.03, 2.0],
    [220, Math.PI / 4 + 0.05, 2.5],
    [320, 0.37, 3.0],
    [90, -2.2, 1.5],
    [140, 1.15, 2.0],
  ]) {
    const pts = makePolygonStroke(
      [{ x: 200, y: 200 }, { x: 200 + len * Math.cos(ang), y: 200 + len * Math.sin(ang) }],
      noise,
      rng,
      { closed: false },
    );
    cases.push({ name: `line len=${len}`, pts, expected: ['line'] });
  }

  // Single-stroke arrows
  for (const [len, ang, hLen, noise] of [
    [120, 0, 18, 1.5],
    [200, Math.PI / 4, 22, 2.0],
    [180, -Math.PI / 3, 20, 1.8],
    [90, Math.PI, 15, 1.2],
    [260, 0.55, 24, 2.2],
  ]) {
    const a = { x: 150, y: 150 };
    const b = { x: 150 + len * Math.cos(ang), y: 150 + len * Math.sin(ang) };
    cases.push({
      name: `arrow len=${len}`,
      pts: makeOneStrokeArrow(a, b, hLen, noise, rng),
      expected: ['arrow'],
    });
  }

  // Circles (various radii & noise, slight unclosed/overshoot)
  for (const [r, noise, arc] of [
    [20, 1.0, 0.98],
    [45, 2.0, 1.0],
    [80, 3.0, 0.96],
    [140, 4.0, 1.04],
    [60, 2.5, 0.94],
  ]) {
    cases.push({
      name: `circle r=${r}`,
      pts: makeEllipseStroke(300, 300, r, r * 0.95, 0.2, noise, rng, { arcRatio: arc }),
      expected: ['circle'],
    });
  }

  // Ellipses (rotated & various eccentricities)
  for (const [rx, ry, ang, noise] of [
    [80, 40, 0.03, 2.0],
    [110, 50, Math.PI / 4, 2.5],
    [60, 30, -0.6, 1.5],
    [140, 65, 1.1, 3.0],
    [55, 26, Math.PI / 2, 1.5],
  ]) {
    cases.push({
      name: `ellipse ${rx}x${ry}`,
      pts: makeEllipseStroke(300, 300, rx, ry, ang, noise, rng, { arcRatio: 0.98 }),
      expected: ['ellipse'],
    });
  }

  // Triangles (equilateral, right-angled, general, rotated)
  for (const [verts, noise, label] of [
    [makeRegularPoly(200, 200, 50, 3, -Math.PI / 2), 1.8, 'equilateral 50'],
    [makeRegularPoly(200, 200, 110, 3, 0.4), 2.8, 'equilateral rotated'],
    [[{ x: 100, y: 100 }, { x: 100, y: 220 }, { x: 240, y: 220 }], 2.0, 'right triangle'],
    [[{ x: 100, y: 100 }, { x: 240, y: 140 }, { x: 150, y: 260 }], 2.2, 'general triangle'],
    [[{ x: 50, y: 50 }, { x: 95, y: 55 }, { x: 70, y: 95 }], 1.0, 'small triangle'],
  ]) {
    cases.push({
      name: `triangle (${label})`,
      pts: makePolygonStroke(verts, noise, rng),
      expected: ['triangle'],
    });
  }

  // Squares & Rectangles (axis-aligned and rotated)
  for (const [w, h, ang, noise, expected] of [
    [60, 60, 0.04, 1.8, 'square'],
    [140, 140, Math.PI / 4, 2.8, 'square'],
    [110, 105, 0.35, 2.2, 'square'],
    [160, 80, 0.03, 2.5, 'rectangle'],
    [180, 95, 0.52, 2.8, 'rectangle'],
    [120, 55, -0.7, 2.0, 'rectangle'],
    [40, 30, 0.0, 1.0, 'rectangle'],
  ]) {
    cases.push({
      name: `${expected} ${w}x${h} ang=${ang.toFixed(2)}`,
      pts: makePolygonStroke(makeRotatedRect(250, 250, w, h, ang), noise, rng),
      expected: [expected],
    });
  }

  // Rhombuses / Diamonds
  for (const [rx, ry, ang, noise] of [
    [90, 45, 0.02, 2.0],
    [120, 55, Math.PI / 2, 2.4],
    [100, 48, 0.45, 2.0],
    [70, 32, -0.35, 1.6],
  ]) {
    cases.push({
      name: `diamond ${rx}x${ry}`,
      pts: makePolygonStroke(makeRhombus(250, 250, rx, ry, ang), noise, rng),
      expected: ['diamond'],
    });
  }

  // General polygons (5–8 sides, regular and slightly irregular)
  for (const [sides, r, ang, noise] of [
    [5, 70, -Math.PI / 2, 1.8],
    [5, 110, 0.3, 2.2],
    [6, 75, 0.02, 1.6],
    [6, 120, 0.5, 2.2],
    [7, 90, -0.2, 1.6],
    [8, 100, 0.1, 1.5],
  ]) {
    cases.push({
      name: `polygon sides=${sides}`,
      pts: makePolygonStroke(makeRegularPoly(250, 250, r, sides, ang), noise, rng),
      expected: ['polygon'],
      sides,
    });
  }

  // Irregular convex pentagon & hexagon
  cases.push({
    name: 'irregular pentagon',
    pts: makePolygonStroke(
      [
        { x: 200, y: 120 },
        { x: 295, y: 165 },
        { x: 270, y: 265 },
        { x: 145, y: 260 },
        { x: 115, y: 175 },
      ],
      1.8,
      rng,
    ),
    expected: ['polygon'],
    sides: 5,
  });
  cases.push({
    name: 'irregular hexagon',
    pts: makePolygonStroke(
      [
        { x: 170, y: 110 },
        { x: 255, y: 115 },
        { x: 300, y: 190 },
        { x: 250, y: 265 },
        { x: 160, y: 260 },
        { x: 120, y: 185 },
      ],
      1.8,
      rng,
    ),
    expected: ['polygon'],
    sides: 6,
  });

  let passed = 0;
  const failures = [];
  for (const c of cases) {
    const res = recognizeShape(c.pts);
    const ok =
      res &&
      c.expected.includes(res.type) &&
      (c.sides === undefined || res.shape?.sides === c.sides);
    if (ok) {
      passed++;
      // Verify output points have constant pressure 0.5 and dense sampling
      assert.ok(res.points.length >= 4);
      for (const p of res.points) {
        assert.equal(p.p, 0.5);
      }
    } else {
      failures.push(`${c.name}: got ${res ? `${res.type}(sides=${res.shape?.sides})` : 'null'}`);
    }
  }

  const rate = passed / cases.length;
  console.log(`  [shapes] positive recognition rate: ${passed}/${cases.length} (${(rate * 100).toFixed(1)}%)`);
  assert.equal(failures.length, 0, `Unexpected misses:\n${failures.join('\n')}`);
});

test('recognizeShape: negative examples (handwriting, digits, checkmarks, short strokes) must NOT match', () => {
  const rng = createRng(99);
  const negatives = [];

  // 1. Short strokes / tiny letters (< 24 px)
  negatives.push({
    name: 'tiny circle (14px)',
    pts: makeEllipseStroke(100, 100, 7, 7, 0, 0.3, rng),
  });
  negatives.push({
    name: 'short dash (18px)',
    pts: sampleSegment({ x: 100, y: 100 }, { x: 118, y: 102 }, 8),
  });
  negatives.push({
    name: 'tiny square (16px)',
    pts: makePolygonStroke(makeRotatedRect(100, 100, 16, 16, 0), 0.3, rng),
  });

  // 2. Cursive-like wave ("mnm" / sine loop)
  {
    const pts = [];
    for (let i = 0; i <= 80; i++) {
      const t = i / 80;
      pts.push({
        x: 50 + t * 180 + Math.sin(t * Math.PI * 6) * 8,
        y: 120 - Math.abs(Math.sin(t * Math.PI * 3.5)) * 38 + Math.cos(t * Math.PI * 5) * 6,
      });
    }
    negatives.push({ name: 'cursive loops', pts });
  }

  // 3. Sine wave
  {
    const pts = [];
    for (let i = 0; i <= 60; i++) {
      const x = 40 + i * 3;
      pts.push({ x, y: 100 + Math.sin(i * 0.35) * 24 });
    }
    negatives.push({ name: 'sine wave', pts });
  }

  // 4. Checkmarks (✓) & hooks
  negatives.push({
    name: 'checkmark',
    pts: makePolygonStroke([{ x: 100, y: 140 }, { x: 122, y: 170 }, { x: 175, y: 105 }], 1.0, rng, { closed: false }),
  });
  negatives.push({
    name: 'caret >',
    pts: makePolygonStroke([{ x: 100, y: 100 }, { x: 145, y: 130 }, { x: 100, y: 160 }], 1.0, rng, { closed: false }),
  });
  negatives.push({
    name: 'L-shape',
    pts: makePolygonStroke([{ x: 100, y: 100 }, { x: 100, y: 170 }, { x: 160, y: 170 }], 1.0, rng, { closed: false }),
  });
  negatives.push({
    name: 'open C-curve',
    pts: makeEllipseStroke(150, 150, 40, 45, 0, 1.0, rng, { arcRatio: 0.65 }),
  });
  negatives.push({
    name: 'open U-curve',
    pts: [
      ...sampleSegment({ x: 100, y: 100 }, { x: 100, y: 165 }, 10),
      ...Array.from({ length: 16 }, (_, i) => {
        const a = Math.PI - (i / 15) * Math.PI;
        return { x: 130 + 30 * Math.cos(a), y: 165 + 25 * Math.sin(a) };
      }),
      ...sampleSegment({ x: 160, y: 165 }, { x: 160, y: 100 }, 10),
    ],
  });

  // 5. Digits (1 with serif, 2, 3, 5, 6, 7, 8, 9, Z)
  negatives.push({
    name: 'digit 1 with hook',
    pts: makePolygonStroke([{ x: 115, y: 125 }, { x: 135, y: 100 }, { x: 135, y: 190 }], 0.8, rng, { closed: false }),
  });
  negatives.push({
    name: 'digit 2',
    pts: [
      ...Array.from({ length: 20 }, (_, i) => {
        const a = -Math.PI * 0.85 + (i / 19) * Math.PI * 1.15;
        return { x: 130 + 25 * Math.cos(a), y: 125 + 22 * Math.sin(a) };
      }),
      ...sampleSegment({ x: 148, y: 140 }, { x: 105, y: 185 }, 12),
      ...sampleSegment({ x: 105, y: 185 }, { x: 160, y: 185 }, 12),
    ],
  });
  negatives.push({
    name: 'digit 3',
    pts: [
      ...Array.from({ length: 18 }, (_, i) => {
        const a = -Math.PI * 0.75 + (i / 17) * Math.PI * 1.25;
        return { x: 130 + 24 * Math.cos(a), y: 125 + 20 * Math.sin(a) };
      }),
      ...Array.from({ length: 18 }, (_, i) => {
        const a = -Math.PI * 0.5 + (i / 17) * Math.PI * 1.3;
        return { x: 130 + 26 * Math.cos(a), y: 165 + 22 * Math.sin(a) };
      }),
    ],
  });
  negatives.push({
    name: 'digit 5',
    pts: makePolygonStroke(
      [{ x: 155, y: 100 }, { x: 110, y: 100 }, { x: 110, y: 140 }, { x: 150, y: 140 }, { x: 150, y: 185 }, { x: 105, y: 185 }],
      1.0,
      rng,
      { closed: false },
    ),
  });
  negatives.push({
    name: 'digit 7',
    pts: makePolygonStroke([{ x: 100, y: 100 }, { x: 160, y: 100 }, { x: 120, y: 190 }], 1.0, rng, { closed: false }),
  });
  negatives.push({
    name: 'digit 8 (figure-eight)',
    pts: Array.from({ length: 72 }, (_, i) => {
      const t = (i / 72) * Math.PI * 2;
      return { x: 150 + 30 * Math.sin(t), y: 150 + 48 * Math.sin(t) * Math.cos(t) * 2 };
    }),
  });
  negatives.push({
    name: 'digit 6',
    pts: [
      ...sampleSegment({ x: 155, y: 95 }, { x: 115, y: 155 }, 16),
      ...makeEllipseStroke(135, 165, 22, 22, 0, 0.6, rng, { arcRatio: 1.0, n: 32 }),
    ],
  });
  negatives.push({
    name: 'digit 9',
    pts: [
      ...makeEllipseStroke(135, 125, 22, 22, 0, 0.6, rng, { arcRatio: 1.0, n: 32 }),
      ...sampleSegment({ x: 157, y: 125 }, { x: 150, y: 195 }, 16),
    ],
  });
  negatives.push({
    name: 'digit 4',
    pts: makePolygonStroke(
      [{ x: 150, y: 95 }, { x: 105, y: 155 }, { x: 168, y: 155 }, { x: 150, y: 120 }, { x: 150, y: 195 }],
      0.8,
      rng,
      { closed: false },
    ),
  });
  negatives.push({
    name: 'spiral / @-like double loop',
    pts: Array.from({ length: 90 }, (_, i) => {
      const a = (i / 90) * Math.PI * 3.6;
      const r = 12 + i * 0.45;
      return { x: 200 + r * Math.cos(a), y: 200 + r * Math.sin(a) };
    }),
  });
  negatives.push({
    name: 'digit Z',
    pts: makePolygonStroke(
      [{ x: 100, y: 100 }, { x: 165, y: 100 }, { x: 100, y: 170 }, { x: 165, y: 170 }],
      1.0,
      rng,
      { closed: false },
    ),
  });
  negatives.push({
    name: 'zigzag scribble',
    pts: makePolygonStroke(
      [
        { x: 50, y: 100 },
        { x: 80, y: 160 },
        { x: 110, y: 95 },
        { x: 140, y: 165 },
        { x: 170, y: 100 },
        { x: 200, y: 160 },
      ],
      1.0,
      rng,
      { closed: false },
    ),
  });

  const falsePositives = [];
  for (const neg of negatives) {
    const res = recognizeShape(neg.pts);
    if (res) {
      falsePositives.push(`${neg.name}: falsely recognized as ${res.type}`);
    }
  }

  console.log(`  [shapes] negative rejection: ${negatives.length - falsePositives.length}/${negatives.length} rejected`);
  assert.equal(falsePositives.length, 0, `False positives:\n${falsePositives.join('\n')}`);
});

test('recognizeShape: gentle snapping behavior', () => {
  const rng = createRng(7);

  // Nearly horizontal line snaps to exact 0°
  const line = recognizeShape(makePolygonStroke([{ x: 100, y: 200 }, { x: 260, y: 207 }], 0.5, rng, { closed: false }));
  assert.equal(line?.type, 'line');
  assert.ok(Math.abs(line.shape.start.y - line.shape.end.y) < 1e-6);

  // Nearly square rectangle snaps to square (equal width and height)
  const sq = recognizeShape(makePolygonStroke(makeRotatedRect(200, 200, 100, 92, 0.03), 0.8, rng));
  assert.equal(sq?.type, 'square');
  assert.ok(Math.abs(sq.shape.width - sq.shape.height) < 1e-6);
});

test('recognizeTwoStrokeArrow: combines straight line + V-tip', () => {
  const shaft = {
    id: 's1',
    kind: 'pen',
    color: '#1d2a44',
    width: 2.2,
    points: sampleSegment({ x: 100, y: 200 }, { x: 260, y: 200 }, 20).map((p) => ({ ...p, p: 0.5, t: 0 })),
    shape: { type: 'line', start: { x: 100, y: 200 }, end: { x: 260, y: 200 } },
  };
  const vTip = [
    ...sampleSegment({ x: 242, y: 186 }, { x: 261, y: 200 }, 6),
    ...sampleSegment({ x: 261, y: 200 }, { x: 242, y: 214 }, 6).slice(1),
  ];
  const arrow = recognizeTwoStrokeArrow(shaft, vTip);
  assert.equal(arrow?.type, 'arrow');
  assert.ok(arrow.points.length > 20);

  // Crossbar in middle of line (like 'T' or '+') must NOT become an arrow
  const crossbar = sampleSegment({ x: 180, y: 170 }, { x: 180, y: 230 }, 10);
  assert.equal(recognizeTwoStrokeArrow(shaft, crossbar), null);
});

test('buildShapeStrokes: generates all menu shapes with Shift 1:1 / 15° snapping', () => {
  assert.equal(SHAPE_DEFINITIONS.length, 12);

  for (const def of SHAPE_DEFINITIONS) {
    const strokes = buildShapeStrokes(def.id, { x: 100, y: 100 }, { x: 260, y: 190 }, {
      color: '#2f5fd0',
      width: 2.2,
      shift: false,
    });
    assert.ok(strokes.length >= 1, `${def.id} produced no strokes`);
    for (const s of strokes) {
      assert.equal(s.color, '#2f5fd0');
      assert.ok(s.points.length >= 2);
      for (const p of s.points) assert.equal(p.p, 0.5);
    }
  }

  // Shift on rectangle -> square (equal width and height)
  const sq = buildShapeStrokes('rectangle', { x: 100, y: 100 }, { x: 240, y: 150 }, { shift: true });
  assert.equal(sq[0].shape.type, 'square');
  assert.equal(sq[0].shape.width, sq[0].shape.height);

  // Shift on line -> snaps angle to 15° increment (e.g. 17° -> 15°)
  const rad17 = (17 * Math.PI) / 180;
  const line15 = buildShapeStrokes(
    'line',
    { x: 100, y: 100 },
    { x: 100 + 100 * Math.cos(rad17), y: 100 + 100 * Math.sin(rad17) },
    { shift: true },
  );
  const actualAngleDeg =
    (Math.atan2(
      line15[0].shape.end.y - line15[0].shape.start.y,
      line15[0].shape.end.x - line15[0].shape.start.x,
    ) *
      180) /
    Math.PI;
  assert.ok(Math.abs(actualAngleDeg - 15) < 1e-6, `expected 15°, got ${actualAngleDeg}`);

  // Grid produces grid lines + 2 axis arrows
  const grid = buildShapeStrokes('grid', { x: 50, y: 50 }, { x: 250, y: 250 }, { shift: true });
  assert.ok(grid.length > 4);
});

test('recognizeShape: dense low-pressure pen circles with wobble, overshoot, and slight gap never become 7-/8-gons', () => {
  const rng = createRng(2026);
  const makeRealisticCircle = ({ r, aspect = 1, arc = 1, wobble = 0.08, jitter = 1.2, n = 260 }) => {
    const p1 = rng() * Math.PI * 2;
    const p2 = rng() * Math.PI * 2;
    const a1 = (rng() * 2 - 1) * wobble;
    const a2 = (rng() * 2 - 1) * wobble * 0.6;
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const th = (i / n) * Math.PI * 2 * arc;
      const mod = 1 + a1 * Math.cos(th + p1) + a2 * Math.cos(2 * th + p2);
      pts.push({
        x: 300 + r * mod * Math.cos(th) + (rng() * 2 - 1) * jitter,
        y: 300 + r * aspect * mod * Math.sin(th) + (rng() * 2 - 1) * jitter,
        p: 0.01 + rng() * 0.08,
        t: i * 4,
      });
    }
    return pts;
  };

  for (const cfg of [
    { r: 36, aspect: 0.96, arc: 0.91, wobble: 0.07, jitter: 1.0, n: 240 },
    { r: 54, aspect: 0.92, arc: 1.15, wobble: 0.08, jitter: 1.2, n: 300 },
    { r: 72, aspect: 0.95, arc: 1.04, wobble: 0.09, jitter: 1.4, n: 360 },
    { r: 95, aspect: 0.89, arc: 1.18, wobble: 0.07, jitter: 1.5, n: 400 },
    { r: 64, aspect: 0.98, arc: 0.89, wobble: 0.06, jitter: 1.0, n: 280 },
  ]) {
    const res = recognizeShape(makeRealisticCircle(cfg));
    assert.ok(res, `circle missed for ${JSON.stringify(cfg)}`);
    assert.equal(res.type, 'circle', `expected circle, got ${res.type}(sides=${res.shape?.sides})`);
  }

  // Elliptical stroke (aspect ~0.55) with overshoot still becomes ellipse, never polygon
  const ell = recognizeShape(makeRealisticCircle({ r: 90, aspect: 0.55, arc: 1.12, wobble: 0.05, jitter: 1.2, n: 280 }));
  assert.equal(ell?.type, 'ellipse');
});

test('recognizeTwoStrokeArrow & recognizeThreeStrokeArrow: tips, double-arrows, and handwriting negatives', () => {
  const rng = createRng(314);
  const makeLine = (a, b, { recognized = true } = {}) => ({
    id: 'l1',
    kind: 'pen',
    color: '#000000',
    width: 2.5,
    points: sampleSegment(a, b, 24).map((p, i) => ({ ...p, p: recognized ? 0.5 : 0.04, t: recognized ? 0 : i * 8 })),
    ...(recognized ? { shape: { type: 'line', start: a, end: b } } : {}),
  });

  // 1. V-tip straddling / extending slightly past vertical line end (real pen style)
  const vShaft = makeLine({ x: 704, y: 391 }, { x: 704, y: 499 });
  const straddleTip = [
    ...sampleSegment({ x: 686, y: 409 }, { x: 701, y: 362 }, 25),
    ...sampleSegment({ x: 701, y: 362 }, { x: 726, y: 426 }, 25).slice(1),
  ].map((p, i) => ({ ...p, p: 0.05 + (i % 5) * 0.02, t: i * 4 }));
  const straddleArrow = recognizeTwoStrokeArrow(vShaft, straddleTip);
  assert.equal(straddleArrow?.type, 'arrow');
  assert.ok(straddleArrow.shape.end.y < 370);

  // 2. Tip on un-snapped straight line
  const rawShaft = makeLine({ x: 100, y: 300 }, { x: 240, y: 302 }, { recognized: false });
  const vTipLeft = [
    ...sampleSegment({ x: 118, y: 286 }, { x: 99, y: 300 }, 8),
    ...sampleSegment({ x: 99, y: 300 }, { x: 118, y: 314 }, 8).slice(1),
  ];
  assert.equal(recognizeTwoStrokeArrow(rawShaft, vTipLeft)?.type, 'arrow');

  // 3. Three-stroke arrow: line + "\" + "/"
  const hShaft = makeLine({ x: 100, y: 200 }, { x: 240, y: 200 });
  const barb1 = sampleSegment({ x: 220, y: 182 }, { x: 240, y: 200 }, 10);
  const barb2 = sampleSegment({ x: 220, y: 218 }, { x: 240, y: 200 }, 10);
  const threeArrow = recognizeThreeStrokeArrow(hShaft, barb1, barb2);
  assert.equal(threeArrow?.type, 'arrow');

  // 4. Double arrow: second tip at tail end of an existing arrow (both 2-stroke and 3-stroke)
  const singleArrow = {
    id: 'a1',
    kind: 'pen',
    color: '#000000',
    width: 2.5,
    points: threeArrow.points,
    shape: threeArrow.shape,
  };
  const tailV = [
    ...sampleSegment({ x: 118, y: 185 }, { x: 100, y: 200 }, 8),
    ...sampleSegment({ x: 100, y: 200 }, { x: 118, y: 215 }, 8).slice(1),
  ];
  const dbl2 = recognizeTwoStrokeArrow(singleArrow, tailV);
  assert.equal(dbl2?.type, 'double-arrow');

  const tailB1 = sampleSegment({ x: 118, y: 185 }, { x: 100, y: 200 }, 8);
  const tailB2 = sampleSegment({ x: 118, y: 215 }, { x: 100, y: 200 }, 8);
  const dbl3 = recognizeThreeStrokeArrow(singleArrow, tailB1, tailB2);
  assert.equal(dbl3?.type, 'double-arrow');

  // Already double-arrow must not match again
  const alreadyDbl = { ...singleArrow, shape: dbl2.shape, points: dbl2.points };
  assert.equal(recognizeTwoStrokeArrow(alreadyDbl, tailV), null);

  // 5. Handwriting & letter negatives near a line (must NEVER become arrows)
  const underline = makeLine({ x: 100, y: 200 }, { x: 280, y: 200 });
  // Checkmark ✓ near end of underline
  const checkmark = [
    ...sampleSegment({ x: 255, y: 180 }, { x: 268, y: 194 }, 8),
    ...sampleSegment({ x: 268, y: 194 }, { x: 295, y: 160 }, 10).slice(1),
  ];
  assert.equal(recognizeTwoStrokeArrow(underline, checkmark), null);

  // Letter 'v' sitting above underline
  const letterV = [
    ...sampleSegment({ x: 248, y: 168 }, { x: 262, y: 192 }, 8),
    ...sampleSegment({ x: 262, y: 192 }, { x: 276, y: 168 }, 8).slice(1),
  ];
  assert.equal(recognizeTwoStrokeArrow(underline, letterV), null);

  // Letter '<' pointing wrong way / above underline
  const letterLtAbove = [
    ...sampleSegment({ x: 276, y: 168 }, { x: 256, y: 180 }, 8),
    ...sampleSegment({ x: 256, y: 180 }, { x: 276, y: 192 }, 8).slice(1),
  ];
  assert.equal(recognizeTwoStrokeArrow(underline, letterLtAbove), null);

  // Letter 'x' (crossing two strokes) at end of underline
  const x1 = sampleSegment({ x: 260, y: 182 }, { x: 284, y: 216 }, 10);
  const x2 = sampleSegment({ x: 284, y: 182 }, { x: 260, y: 216 }, 10);
  assert.equal(recognizeThreeStrokeArrow(underline, x1, x2), null);

  // Letter 'k' (vertical stem + '<' at middle)
  const kStem = makeLine({ x: 100, y: 100 }, { x: 100, y: 180 });
  const kHook = [
    ...sampleSegment({ x: 122, y: 124 }, { x: 101, y: 140 }, 8),
    ...sampleSegment({ x: 101, y: 140 }, { x: 122, y: 158 }, 8).slice(1),
  ];
  assert.equal(recognizeTwoStrokeArrow(kStem, kHook), null);

  // Standalone 'v', '<', 'k', 'x' remain unrecognized by recognizeShape
  assert.equal(recognizeShape(wobblePoints(letterV, 0.5, rng)), null);
  assert.equal(recognizeShape(wobblePoints(letterLtAbove, 0.5, rng)), null);
  assert.equal(recognizeShape(wobblePoints(kHook, 0.5, rng)), null);
});
