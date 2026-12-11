import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeProportionalScale,
  hitTestSelectionBox,
  pointInPolygon,
  scaleStroke,
  selectStrokesInLasso,
  strokeInLasso,
  translateStroke,
} from '../../src/renderer/ink/lasso.js';

test('pointInPolygon: convex, concave, and degenerate polygons', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  assert.equal(pointInPolygon(50, 50, square), true);
  assert.equal(pointInPolygon(150, 50, square), false);
  assert.equal(pointInPolygon(-10, 50, square), false);

  // L-shaped concave polygon
  const lShape = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 40 },
    { x: 40, y: 40 },
    { x: 40, y: 100 },
    { x: 0, y: 100 },
  ];
  assert.equal(pointInPolygon(20, 80, lShape), true);
  assert.equal(pointInPolygon(80, 80, lShape), false);
  assert.equal(pointInPolygon(10, 10, [{ x: 0, y: 0 }, { x: 10, y: 10 }]), false);
});

test('strokeInLasso & selectStrokesInLasso: >= 50% points threshold', () => {
  const poly = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  // 2 of 4 points inside (50%) -> selected
  const half = {
    id: 'half',
    points: [
      { x: 20, y: 20 },
      { x: 50, y: 50 },
      { x: 120, y: 50 },
      { x: 150, y: 50 },
    ],
  };
  // 1 of 4 points inside (25%) -> not selected
  const quarter = {
    id: 'quarter',
    points: [
      { x: 50, y: 50 },
      { x: 120, y: 50 },
      { x: 150, y: 50 },
      { x: 180, y: 50 },
    ],
  };
  // 0 points -> not selected
  const empty = { id: 'empty', points: [] };

  assert.equal(strokeInLasso(half, poly), true);
  assert.equal(strokeInLasso(quarter, poly), false);
  assert.equal(strokeInLasso(empty, poly), false);
  assert.deepEqual(selectStrokesInLasso([half, quarter, empty], poly), ['half']);
});

test('translateStroke, scaleStroke, and computeProportionalScale', () => {
  const s = {
    id: 's1',
    groupId: 'g1',
    kind: 'pen',
    color: '#123456',
    width: 4,
    opacity: 1,
    points: [
      { x: 10, y: 20, p: 0.4, t: 5 },
      { x: 30, y: 40, p: 0.8, t: 10 },
    ],
  };

  const moved = translateStroke(s, 15, -5);
  assert.equal(moved.id, 's1');
  assert.equal(moved.groupId, 'g1');
  assert.deepEqual(moved.points[0], { x: 25, y: 15, p: 0.4, t: 5 });
  assert.deepEqual(moved.points[1], { x: 45, y: 35, p: 0.8, t: 10 });

  const scaled = scaleStroke(s, 10, 20, 2);
  assert.equal(scaled.id, 's1');
  assert.equal(scaled.groupId, 'g1');
  assert.equal(scaled.width, 8);
  assert.deepEqual(scaled.points[0], { x: 10, y: 20, p: 0.4, t: 5 });
  assert.deepEqual(scaled.points[1], { x: 50, y: 60, p: 0.8, t: 10 });

  const factor = computeProportionalScale(
    { x: 0, y: 0 },
    { x: 100, y: 100 },
    { x: 100, y: 100 },
    { x: 200, y: 200 },
  );
  assert.equal(factor, 2);

  const clamped = computeProportionalScale(
    { x: 0, y: 0 },
    { x: 100, y: 100 },
    { x: 100, y: 100 },
    { x: -50, y: -50 },
    0.1,
  );
  assert.equal(clamped, 0.1);
});

test('hitTestSelectionBox: corner handles, interior box, and outside', () => {
  const bounds = { left: 100, top: 200, width: 120, height: 80 };
  assert.deepEqual(hitTestSelectionBox(bounds, 102, 202), { type: 'handle', corner: 'nw' });
  assert.deepEqual(hitTestSelectionBox(bounds, 222, 198), { type: 'handle', corner: 'ne' });
  assert.deepEqual(hitTestSelectionBox(bounds, 98, 281), { type: 'handle', corner: 'sw' });
  assert.deepEqual(hitTestSelectionBox(bounds, 219, 279), { type: 'handle', corner: 'se' });
  assert.deepEqual(hitTestSelectionBox(bounds, 160, 240), { type: 'box' });
  assert.equal(hitTestSelectionBox(bounds, 50, 50), null);
});
