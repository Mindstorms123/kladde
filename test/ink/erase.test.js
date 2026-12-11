import test from 'node:test';
import assert from 'node:assert/strict';
import {
  distPointToSegment,
  eraseStrokeByCapsule,
  hitTestCapsule,
  polylineLength,
  segmentCapsuleIntersection,
} from '../../src/renderer/ink/erase.js';
import { planInkSave } from '../../src/renderer/ink/groups.js';

function makeIdGen(prefix = 'sub') {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

test('eraseStrokeByCapsule: split in the middle interpolates cut edges and pressure', () => {
  const stroke = {
    id: 's1',
    kind: 'pen',
    color: '#2f5fd0',
    width: 3,
    opacity: 1,
    groupId: 'grp-1',
    source: 'local',
    points: [
      { x: 0, y: 100, p: 0.2, t: 0 },
      { x: 100, y: 100, p: 0.8, t: 100 },
    ],
  };

  const res = eraseStrokeByCapsule(
    stroke,
    { x: 50, y: 100 },
    { x: 50, y: 100 },
    10,
    { generateId: makeIdGen() },
  );

  assert.equal(res.hit, true);
  assert.equal(res.strokes.length, 2);

  const [left, right] = res.strokes;
  assert.notEqual(left.id, stroke.id);
  assert.notEqual(right.id, stroke.id);
  assert.notEqual(left.id, right.id);
  assert.equal(left.groupId, 'grp-1');
  assert.equal(right.groupId, 'grp-1');
  assert.equal(left.kind, 'pen');
  assert.equal(left.color, '#2f5fd0');
  assert.equal(left.width, 3);
  assert.equal(left.opacity, 1);
  assert.equal(left.source, 'local');

  // Circle at x=50, r=10 cuts at x=40 (t=0.4 -> p=0.44) and x=60 (t=0.6 -> p=0.56)
  assert.equal(left.points.length, 2);
  assert.equal(left.points[0].x, 0);
  assert.ok(Math.abs(left.points[1].x - 40) < 1e-6);
  assert.ok(Math.abs(left.points[1].y - 100) < 1e-6);
  assert.ok(Math.abs(left.points[1].p - 0.44) < 1e-6);
  assert.equal(left.points[1].t, 40);

  assert.equal(right.points.length, 2);
  assert.ok(Math.abs(right.points[0].x - 60) < 1e-6);
  assert.ok(Math.abs(right.points[0].y - 100) < 1e-6);
  assert.ok(Math.abs(right.points[0].p - 0.56) < 1e-6);
  assert.equal(right.points[0].t, 60);
  assert.equal(right.points[1].x, 100);
});

test('eraseStrokeByCapsule: trim at start and end leaves single shortened stroke', () => {
  const stroke = {
    id: 's-trim',
    kind: 'highlighter',
    color: '#ffd400',
    width: 14,
    opacity: 0.35,
    groupId: 'grp-hl',
    points: [
      { x: 0, y: 50, p: 0.5, t: 0 },
      { x: 100, y: 50, p: 0.5, t: 100 },
    ],
  };

  // Erase start [0..15]
  const resStart = eraseStrokeByCapsule(
    stroke,
    { x: 5, y: 50 },
    { x: 5, y: 50 },
    10,
    { generateId: makeIdGen('a') },
  );
  assert.equal(resStart.hit, true);
  assert.equal(resStart.strokes.length, 1);
  assert.equal(resStart.strokes[0].kind, 'highlighter');
  assert.equal(resStart.strokes[0].opacity, 0.35);
  assert.equal(resStart.strokes[0].groupId, 'grp-hl');
  assert.ok(Math.abs(resStart.strokes[0].points[0].x - 15) < 1e-6);
  assert.equal(resStart.strokes[0].points[1].x, 100);

  // Erase end [85..100] of the trimmed stroke
  const resEnd = eraseStrokeByCapsule(
    resStart.strokes[0],
    { x: 95, y: 50 },
    { x: 95, y: 50 },
    10,
    { generateId: makeIdGen('b') },
  );
  assert.equal(resEnd.hit, true);
  assert.equal(resEnd.strokes.length, 1);
  assert.ok(Math.abs(resEnd.strokes[0].points[0].x - 15) < 1e-6);
  assert.ok(Math.abs(resEnd.strokes[0].points[1].x - 85) < 1e-6);
});

test('eraseStrokeByCapsule: multiple crossings split stroke into 3+ sub-strokes', () => {
  // Zig-zag crossing y=50 three times at x=20, x=60, x=100
  const zigZag = {
    id: 'zz',
    kind: 'pen',
    color: '#000000',
    width: 2,
    opacity: 1,
    groupId: 'grp-zz',
    points: [
      { x: 20, y: 0, p: 0.2, t: 0 },
      { x: 20, y: 100, p: 0.8, t: 10 },
      { x: 60, y: 100, p: 0.8, t: 20 },
      { x: 60, y: 0, p: 0.2, t: 30 },
      { x: 100, y: 0, p: 0.2, t: 40 },
      { x: 100, y: 100, p: 0.8, t: 50 },
    ],
  };

  // Horizontal fast swipe along y=50 from x=0 to x=120 with radius 8
  const res = eraseStrokeByCapsule(
    zigZag,
    { x: 0, y: 50 },
    { x: 120, y: 50 },
    8,
    { generateId: makeIdGen('zz') },
  );

  assert.equal(res.hit, true);
  assert.equal(res.strokes.length, 4);
  for (const s of res.strokes) {
    assert.equal(s.groupId, 'grp-zz');
    assert.ok(polylineLength(s.points) >= 2);
  }
  // First segment cut at y=42
  assert.ok(Math.abs(res.strokes[0].points[1].y - 42) < 1e-6);
  // Second part runs down to y=100, across to x=60, up to y=58
  assert.ok(Math.abs(res.strokes[1].points[0].y - 58) < 1e-6);
  assert.ok(Math.abs(res.strokes[1].points.at(-1).y - 58) < 1e-6);
  // Third part runs up to y=0, across to x=100, down to y=42
  assert.ok(Math.abs(res.strokes[2].points[0].y - 42) < 1e-6);
  assert.ok(Math.abs(res.strokes[2].points.at(-1).y - 42) < 1e-6);
  // Fourth part from y=58 to y=100
  assert.ok(Math.abs(res.strokes[3].points[0].y - 58) < 1e-6);
});

test('eraseStrokeByCapsule: fast swipe capsule test leaves no gap between distant sample points', () => {
  const stroke = {
    id: 'fast',
    kind: 'pen',
    color: '#1d2a44',
    width: 2.2,
    opacity: 1,
    points: [
      { x: 100, y: 0, p: 0.5, t: 0 },
      { x: 100, y: 200, p: 0.5, t: 20 },
    ],
  };

  // Eraser jumps 300px in one step from (0, 100) to (300, 100) with radius 7
  const res = eraseStrokeByCapsule(
    stroke,
    { x: 0, y: 100 },
    { x: 300, y: 100 },
    7,
    { generateId: makeIdGen('fast') },
  );

  assert.equal(res.hit, true);
  assert.equal(res.strokes.length, 2);
  assert.ok(Math.abs(res.strokes[0].points[1].y - 93) < 1e-6);
  assert.ok(Math.abs(res.strokes[1].points[0].y - 107) < 1e-6);
});

test('eraseStrokeByCapsule: discards short remnants (< 2px) while preserving untouched short strokes', () => {
  // Stroke from x=0 to x=21.5; erase at x=12 with radius 10 -> [0..2] (2px? no, let's leave 1.5px)
  const stroke = {
    id: 'short-rem',
    kind: 'pen',
    color: '#000',
    width: 2,
    opacity: 1,
    points: [
      { x: 0, y: 0, p: 0.5, t: 0 },
      { x: 21.5, y: 0, p: 0.5, t: 10 },
    ],
  };

  // Circle at (11.5, 0) with r=10 cuts [1.5 .. 21.5], leaving 1.5px at start (< 2px) -> discarded!
  const res = eraseStrokeByCapsule(stroke, { x: 11.5, y: 0 }, { x: 11.5, y: 0 }, 10);
  assert.equal(res.hit, true);
  assert.equal(res.strokes.length, 0);

  // Untouched single-point dot must NOT be discarded
  const dot = {
    id: 'dot',
    kind: 'pen',
    color: '#000',
    width: 2,
    opacity: 1,
    points: [{ x: 10, y: 10, p: 0.5, t: 0 }],
  };
  const untouched = eraseStrokeByCapsule(dot, { x: 200, y: 200 }, { x: 200, y: 200 }, 10);
  assert.equal(untouched.hit, false);
  assert.equal(untouched.strokes.length, 1);
  assert.equal(untouched.strokes[0], dot);

  // Touched single-point dot IS erased
  const erasedDot = eraseStrokeByCapsule(dot, { x: 13, y: 14 }, { x: 13, y: 14 }, 5);
  assert.equal(erasedDot.hit, true);
  assert.equal(erasedDot.strokes.length, 0);
});

test('eraseStrokeByCapsule + planInkSave: split group keeps groupId and plans replace', () => {
  const orig = {
    id: 'orig-1',
    groupId: 'grp-save',
    kind: 'pen',
    color: '#1d2a44',
    width: 2.5,
    opacity: 1,
    points: [
      { x: 50, y: 100, p: 0.4, t: 0 },
      { x: 250, y: 100, p: 0.9, t: 50 },
    ],
  };

  const localGroups = {
    'grp-save': {
      left: 40,
      top: 90,
      width: 220,
      height: 20,
      strokes: [orig],
    },
  };

  const res = eraseStrokeByCapsule(
    orig,
    { x: 150, y: 100 },
    { x: 150, y: 100 },
    14,
    { generateId: makeIdGen('part') },
  );
  assert.equal(res.strokes.length, 2);

  const plan = planInkSave(localGroups, res.strokes, makeIdGen('id'));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].action, 'replace');
  assert.equal(plan.actions[0].groupId, 'grp-save');
  assert.equal(plan.actions[0].strokes.length, 2);
});

test('segmentCapsuleIntersection and distPointToSegment edge cases', () => {
  assert.equal(distPointToSegment(5, 3, 0, 0, 10, 0), 3);
  assert.equal(distPointToSegment(-3, 4, 0, 0, 10, 0), 5);
  assert.equal(segmentCapsuleIntersection(0, 0, 10, 0, 5, 0, 5, 0, 0), null);
  assert.equal(segmentCapsuleIntersection(0, 20, 10, 20, 0, 0, 10, 0, 5), null);
  const full = segmentCapsuleIntersection(2, 1, 8, 1, 0, 0, 10, 0, 5);
  assert.deepEqual(full, { tEnter: 0, tExit: 1 });
});

test('hitTestCapsule: fast swipe hits stroke between sample points', () => {
  const stroke = {
    id: 'thin',
    kind: 'pen',
    color: '#000',
    width: 2,
    opacity: 1,
    points: [
      { x: 100, y: 0, p: 0.5, t: 0 },
      { x: 100, y: 200, p: 0.5, t: 10 },
    ],
  };
  assert.equal(hitTestCapsule(stroke, { x: 0, y: 100 }, { x: 200, y: 100 }, 4), true);
  assert.equal(hitTestCapsule(stroke, { x: 0, y: 250 }, { x: 200, y: 250 }, 4), false);
});
