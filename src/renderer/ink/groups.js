import { clusterStrokes, strokesBounds } from './render.js';

function stripStroke(s) {
  const { groupId, source, ...rest } = s;
  return rest;
}

function strokesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const sa = a[i];
    const sb = b[i];
    if (
      sa.id !== sb.id ||
      sa.kind !== sb.kind ||
      sa.color !== sb.color ||
      sa.width !== sb.width ||
      (sa.opacity ?? 1) !== (sb.opacity ?? 1)
    ) {
      return false;
    }
    const pa = sa.points || [];
    const pb = sb.points || [];
    if (pa.length !== pb.length) return false;
    for (let j = 0; j < pa.length; j++) {
      if (
        pa[j].x !== pb[j].x ||
        pa[j].y !== pb[j].y ||
        (pa[j].p ?? 0.5) !== (pb[j].p ?? 0.5)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Pure decision planner for saving ink groups to OneNote.
 *
 * Since an existing OneNote image container div has a fixed top-left corner (left, top),
 * any group whose strokes protrude above or to the left of its saved corner must be
 * deleted and recreated as new group(s); otherwise it can be updated in place via `replace`
 * with width/height expanded as needed.
 *
 * @param {Record<string, { left: number, top: number, width: number, height: number, strokes: Array<object> }>} localGroups
 * @param {Array<object>} strokes
 * @param {() => string} [generateId]
 * @returns {{ actions: Array<object>, groupsAfter: Record<string, object>, savedIds: Set<string> }}
 */
export function planInkSave(
  localGroups,
  strokes,
  generateId = () => globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16),
) {
  const groups = localGroups || {};
  const byGroup = new Map();
  const fresh = [];
  const savedIds = new Set();

  for (const s of strokes) {
    savedIds.add(s.id);
    if (s.groupId && groups[s.groupId]) {
      if (!byGroup.has(s.groupId)) byGroup.set(s.groupId, []);
      byGroup.get(s.groupId).push(s);
    } else {
      fresh.push(s);
    }
  }

  const final = new Map();
  for (const [gid, g] of Object.entries(groups)) {
    const now = byGroup.get(gid) || [];
    if (now.length === 0) {
      final.set(gid, {
        bounds: { left: g.left, top: g.top, width: g.width, height: g.height },
        strokes: [],
        existed: true,
        changed: true,
      });
      continue;
    }

    const changed = !strokesEqual(g.strokes || [], now);
    if (!changed) {
      final.set(gid, {
        bounds: { left: g.left, top: g.top, width: g.width, height: g.height },
        strokes: now,
        existed: true,
        changed: false,
      });
      continue;
    }

    const b0 = strokesBounds(now, 6);
    if (b0.left < g.left - 1e-6 || b0.top < g.top - 1e-6) {
      // Protrudes left or above the fixed top-left corner -> delete old image and re-cluster as fresh strokes
      final.set(gid, {
        bounds: { left: g.left, top: g.top, width: g.width, height: g.height },
        strokes: [],
        existed: true,
        changed: true,
      });
      for (const s of now) {
        fresh.push(stripStroke(s));
      }
    } else {
      const width = Math.max(g.width, Math.ceil(b0.left + b0.width) - g.left);
      const height = Math.max(g.height, Math.ceil(b0.top + b0.height) - g.top);
      final.set(gid, {
        bounds: { left: g.left, top: g.top, width, height },
        strokes: now,
        existed: true,
        changed: true,
      });
    }
  }

  const NAH = 48;
  for (const cluster of clusterStrokes(fresh, 32)) {
    const b0 = strokesBounds(cluster, 6);
    const b = {
      left: Math.floor(b0.left),
      top: Math.floor(b0.top),
      width: Math.ceil(b0.width),
      height: Math.ceil(b0.height),
    };
    let target = null;
    for (const f of final.values()) {
      if (!f.strokes.length) continue;
      const g = f.bounds;
      const near =
        b.left < g.left + g.width + NAH &&
        b.left + b.width > g.left - NAH &&
        b.top < g.top + g.height + NAH &&
        b.top + b.height > g.top - NAH;
      if (near && b.left >= g.left - 2 && b.top >= g.top - 2) {
        target = f;
        break;
      }
    }
    if (target) {
      const g = target.bounds;
      g.width = Math.max(g.left + g.width, b.left + b.width) - g.left;
      g.height = Math.max(g.top + g.height, b.top + b.height) - g.top;
      target.strokes.push(...cluster);
      target.changed = true;
    } else {
      final.set(generateId(), { bounds: b, strokes: [...cluster], existed: false, changed: true });
    }
  }

  const actions = [];
  const groupsAfter = {};
  for (const [gid, f] of final) {
    if (f.existed && !f.strokes.length) {
      actions.push({ action: 'delete', groupId: gid });
      continue;
    }
    if (f.changed) {
      const partName = f.existed ? `ink${gid}${generateId().slice(0, 6)}` : `ink${gid}`;
      actions.push({
        action: f.existed ? 'replace' : 'new',
        groupId: gid,
        partName,
        bounds: { ...f.bounds },
        strokes: f.strokes,
      });
    }
    groupsAfter[gid] = { ...f.bounds, strokes: f.strokes.map(stripStroke) };
  }

  return { actions, groupsAfter, savedIds };
}
