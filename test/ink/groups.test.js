import test from 'node:test';
import assert from 'node:assert/strict';
import { planInkSave } from '../../src/renderer/ink/groups.js';
import { strokesBounds } from '../../src/renderer/ink/render.js';

function makeStroke(id, points, { groupId, color = '#000000', width = 4 } = {}) {
  const s = {
    id,
    kind: 'pen',
    color,
    width,
    opacity: 1,
    points: points.map(([x, y]) => ({ x, y, p: 0.5, t: 0 })),
  };
  if (groupId !== undefined) s.groupId = groupId;
  return s;
}

function makeGroup(gid, strokes) {
  const b0 = strokesBounds(strokes, 6);
  return {
    left: Math.floor(b0.left),
    top: Math.floor(b0.top),
    width: Math.ceil(b0.width),
    height: Math.ceil(b0.height),
    strokes: strokes.map(({ groupId, ...rest }) => rest),
  };
}

function idSeq(prefix = 'id') {
  let i = 0;
  return () => `${prefix}${++i}`;
}

test('planInkSave: unchanged group produces no commands', () => {
  const s1 = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1' });
  const localGroups = { g1: makeGroup('g1', [s1]) };
  const plan = planInkSave(localGroups, [s1], idSeq());
  assert.deepEqual(plan.actions, []);
  assert.ok(plan.groupsAfter.g1);
  assert.equal(plan.groupsAfter.g1.strokes.length, 1);
});

test('planInkSave: deleted group emits delete action', () => {
  const s1 = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1' });
  const localGroups = { g1: makeGroup('g1', [s1]) };
  const plan = planInkSave(localGroups, [], idSeq());
  assert.deepEqual(plan.actions, [{ action: 'delete', groupId: 'g1' }]);
  assert.equal(plan.groupsAfter.g1, undefined);
});

test('planInkSave: group moved right/down uses replace and expands width/height', () => {
  const orig = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1' });
  const g1 = makeGroup('g1', [orig]);
  const moved = makeStroke('s1', [[160, 150], [200, 170]], { groupId: 'g1' });

  const plan = planInkSave({ g1 }, [moved], idSeq('u'));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].action, 'replace');
  assert.equal(plan.actions[0].groupId, 'g1');
  assert.equal(plan.actions[0].bounds.left, g1.left);
  assert.equal(plan.actions[0].bounds.top, g1.top);
  assert.ok(plan.actions[0].bounds.width > g1.width);
  assert.ok(plan.actions[0].bounds.height > g1.height);
  assert.equal(plan.groupsAfter.g1.left, g1.left);
  assert.equal(plan.groupsAfter.g1.top, g1.top);
});

test('planInkSave: group recolored uses replace even though IDs stay identical', () => {
  const orig = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1', color: '#000000' });
  const g1 = makeGroup('g1', [orig]);
  const recolored = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1', color: '#c8322d' });

  const plan = planInkSave({ g1 }, [recolored], idSeq('u'));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].action, 'replace');
  assert.equal(plan.actions[0].groupId, 'g1');
  assert.equal(plan.groupsAfter.g1.strokes[0].color, '#c8322d');
});

test('planInkSave: group protruding left or up deletes old image and creates new group', () => {
  const orig = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1' });
  const g1 = makeGroup('g1', [orig]);

  // Moved left past g1.left
  const movedLeft = makeStroke('s1', [[60, 110], [100, 130]], { groupId: 'g1' });
  const leftPlan = planInkSave({ g1 }, [movedLeft], idSeq('newg'));
  assert.equal(leftPlan.actions.length, 2);
  assert.deepEqual(leftPlan.actions[0], { action: 'delete', groupId: 'g1' });
  assert.equal(leftPlan.actions[1].action, 'new');
  assert.equal(leftPlan.actions[1].groupId, 'newg1');
  assert.ok(leftPlan.actions[1].bounds.left < g1.left);
  assert.equal(leftPlan.groupsAfter.g1, undefined);
  assert.ok(leftPlan.groupsAfter.newg1);

  // Moved up past g1.top
  const movedUp = makeStroke('s1', [[110, 50], [150, 70]], { groupId: 'g1' });
  const upPlan = planInkSave({ g1 }, [movedUp], idSeq('newg'));
  assert.equal(upPlan.actions.length, 2);
  assert.deepEqual(upPlan.actions[0], { action: 'delete', groupId: 'g1' });
  assert.equal(upPlan.actions[1].action, 'new');
  assert.ok(upPlan.actions[1].bounds.top < g1.top);
});

test('planInkSave: fresh strokes nearby attach to right/down of existing group, far ones form new group', () => {
  const orig = makeStroke('s1', [[100, 100], [140, 120]], { groupId: 'g1' });
  const g1 = makeGroup('g1', [orig]);
  const nearFresh = makeStroke('s2', [[150, 110], [180, 130]]);
  const farFresh = makeStroke('s3', [[500, 500], [540, 520]]);

  const plan = planInkSave({ g1 }, [orig, nearFresh, farFresh], idSeq('ng'));
  const byAction = new Map(plan.actions.map((a) => [a.action, a]));
  assert.equal(plan.actions.length, 2);
  assert.equal(byAction.get('replace').groupId, 'g1');
  assert.equal(byAction.get('replace').strokes.length, 2);
  assert.equal(byAction.get('new').strokes.length, 1);
});
