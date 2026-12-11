import test from 'node:test';
import assert from 'node:assert/strict';
import {
  strokeOutline,
  strokesBounds,
  clusterStrokes,
  hitTest,
} from '../../src/renderer/ink/render.js';

function makeStroke(points, { id = 's', kind = 'pen', width = 4, color = '#000000' } = {}) {
  return {
    id,
    kind,
    color,
    width,
    opacity: kind === 'highlighter' ? 0.35 : 1,
    points: points.map(([x, y, p = 0.5]) => ({ x, y, p, t: 0 })),
  };
}

test('strokeOutline: handles empty, single point, pen variable pressure, and highlighter', () => {
  assert.deepEqual(strokeOutline(makeStroke([])), []);

  const dot = makeStroke([[10, 20, 0.5]], { width: 10 });
  const dotPoly = strokeOutline(dot);
  assert.ok(dotPoly.length >= 8);

  const pen = makeStroke(
    [
      [0, 0, 0.0],
      [50, 0, 0.5],
      [100, 0, 1.0],
    ],
    { width: 10 },
  );
  const penPoly = strokeOutline(pen);
  assert.ok(penPoly.length > 10);

  // Width near x=100 (p=1.0) should be noticeably larger than near x=0 (p=0.0)
  const ysNearStart = penPoly.filter(([x]) => x >= 2 && x <= 8).map(([, y]) => y);
  const ysNearEnd = penPoly.filter(([x]) => x >= 92 && x <= 98).map(([, y]) => y);
  const startSpan = Math.max(...ysNearStart) - Math.min(...ysNearStart);
  const endSpan = Math.max(...ysNearEnd) - Math.min(...ysNearEnd);
  assert.ok(endSpan > startSpan * 2, `expected endSpan (${endSpan}) >> startSpan (${startSpan})`);

  // Highlighter: constant width, straight ends
  const hl = makeStroke(
    [
      [0, 0, 0.1],
      [100, 0, 0.9],
    ],
    { kind: 'highlighter', width: 20 },
  );
  const hlPoly = strokeOutline(hl);
  const minX = Math.min(...hlPoly.map(([x]) => x));
  const maxX = Math.max(...hlPoly.map(([x]) => x));
  const minY = Math.min(...hlPoly.map(([, y]) => y));
  const maxY = Math.max(...hlPoly.map(([, y]) => y));
  assert.ok(Math.abs(minX - 0) < 1e-6);
  assert.ok(Math.abs(maxX - 100) < 1e-6);
  assert.ok(Math.abs(minY - -10) < 1e-6);
  assert.ok(Math.abs(maxY - 10) < 1e-6);
});

test('strokesBounds: empty, single dot, multiple strokes, and margin', () => {
  assert.deepEqual(strokesBounds([]), { left: 0, top: 0, width: 0, height: 0 });

  const dot = makeStroke([[50, 60, 0.5]], { width: 10 });
  const b0 = strokesBounds([dot], 0);
  assert.ok(Math.abs(b0.left - 45) < 0.2);
  assert.ok(Math.abs(b0.top - 55) < 0.2);
  assert.ok(Math.abs(b0.width - 10) < 0.2);
  assert.ok(Math.abs(b0.height - 10) < 0.2);

  const b5 = strokesBounds([dot], 5);
  assert.ok(Math.abs(b5.left - 40) < 0.2);
  assert.ok(Math.abs(b5.top - 50) < 0.2);
  assert.ok(Math.abs(b5.width - 20) < 0.2);
  assert.ok(Math.abs(b5.height - 20) < 0.2);

  const s1 = makeStroke([[10, 10], [30, 10]], { width: 4 });
  const s2 = makeStroke([[80, 90], [100, 110]], { width: 4 });
  const combined = strokesBounds([s1, s2], 0);
  assert.ok(combined.left <= 8.5);
  assert.ok(combined.top <= 8.5);
  assert.ok(combined.left + combined.width >= 101.5);
  assert.ok(combined.top + combined.height >= 111.5);
});

test('clusterStrokes: transitive clustering with margin and preserving separate groups', () => {
  assert.deepEqual(clusterStrokes([]), []);

  // A (0..10), B (30..40), C (60..70): with margin=12 -> expanded A: -12..22, B: 18..52 (overlaps A!), C: 48..82 (overlaps B!)
  // D (300..320) is separate
  const a = makeStroke([[0, 0], [10, 0]], { id: 'A', width: 2 });
  const b = makeStroke([[30, 0], [40, 0]], { id: 'B', width: 2 });
  const c = makeStroke([[60, 0], [70, 0]], { id: 'C', width: 2 });
  const d = makeStroke([[300, 300], [320, 300]], { id: 'D', width: 2 });

  const groups = clusterStrokes([a, d, b, c], 12);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups[0].map((s) => s.id),
    ['A', 'B', 'C'],
  );
  assert.deepEqual(
    groups[1].map((s) => s.id),
    ['D'],
  );

  // With tiny margin=2, A, B, C, D are all separate
  const separate = clusterStrokes([a, b, c, d], 2);
  assert.equal(separate.length, 4);
});

test('hitTest: segment distance, endpoints, single point, and stroke width', () => {
  const line = makeStroke(
    [
      [0, 0, 0.5],
      [100, 0, 0.5],
    ],
    { width: 4 },
  );

  // On segment
  assert.equal(hitTest(line, 50, 0, 1), true);
  // Within radius + halfWidth (8 + 2 = 10)
  assert.equal(hitTest(line, 50, 9, 8), true);
  // Outside radius + halfWidth
  assert.equal(hitTest(line, 50, 12, 8), false);
  // Beyond endpoint along line axis (x=109, dist to (100,0) = 9 <= 10; x=112 -> false)
  assert.equal(hitTest(line, 109, 0, 8), true);
  assert.equal(hitTest(line, 112, 0, 8), false);

  // Thick stroke touched within its own width even with radius=0
  const thick = makeStroke([[0, 0], [50, 0]], { kind: 'highlighter', width: 20 });
  assert.equal(hitTest(thick, 25, 9, 0), true);
  assert.equal(hitTest(thick, 25, 11, 0), false);

  // Single-point stroke
  const dot = makeStroke([[20, 30]], { width: 4 });
  assert.equal(hitTest(dot, 25, 30, 4), true);
  assert.equal(hitTest(dot, 28, 30, 4), false);
});
