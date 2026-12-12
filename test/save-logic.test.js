import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTimestampConflict,
  isOpenPageConfirmedFresh,
  resolveFreshnessAfterLoad,
  decideBackgroundRefresh,
  planSaveBeforePatch,
} from '../src/renderer/save-logic.js';

test('isTimestampConflict erkennt identische, geänderte und gelöschte Stände', () => {
  assert.equal(isTimestampConflict('2026-12-10T09:00:00Z', '2026-12-10T09:00:00.0000000Z'), false);
  assert.equal(isTimestampConflict('2026-12-10T09:00:00Z', '2026-12-10T09:05:00Z'), true);
  assert.equal(isTimestampConflict('2026-12-10T09:00:00Z', null), true);
  assert.equal(isTimestampConflict('', '2026-12-10T09:05:00Z'), false);
});

test('resolveFreshnessAfterLoad unterscheidet Cache-Hit, Refresh-Load und Offline/Queue', () => {
  assert.deepEqual(
    resolveFreshnessAfterLoad({ pageId: 'p1', response: { fromCache: true } }),
    { freshPageId: null, checkInBackground: true },
  );
  assert.deepEqual(
    resolveFreshnessAfterLoad({ pageId: 'p1', response: { fromCache: false } }),
    { freshPageId: 'p1', checkInBackground: false },
  );
  assert.deepEqual(
    resolveFreshnessAfterLoad({ pageId: 'p1', response: { fromCache: true }, confirmedFresh: true }),
    { freshPageId: 'p1', checkInBackground: false },
  );
  assert.deepEqual(
    resolveFreshnessAfterLoad({ pageId: 'p1', response: { fromCache: true, offline: true } }),
    { freshPageId: null, checkInBackground: false },
  );
  assert.deepEqual(
    resolveFreshnessAfterLoad({ pageId: 'p1', response: { fromCache: true, queued: true } }),
    { freshPageId: null, checkInBackground: false },
  );
});

test('decideBackgroundRefresh schützt dirty Seiten und bestätigt unveränderte Stände', () => {
  assert.deepEqual(
    decideBackgroundRefresh({
      response: { unchanged: true, modified: '2026-12-10T09:00:00.000Z' },
      baseModified: '2026-12-10T09:00:00Z',
      isDirty: true,
    }),
    { action: 'confirm' },
  );

  assert.deepEqual(
    decideBackgroundRefresh({
      response: { unchanged: false, modified: '2026-12-10T10:00:00Z' },
      baseModified: '2026-12-10T09:00:00Z',
      isDirty: false,
    }),
    { action: 'reload' },
  );

  assert.deepEqual(
    decideBackgroundRefresh({
      response: { unchanged: false, modified: '2026-12-10T10:00:00Z' },
      baseModified: '2026-12-10T09:00:00Z',
      isDirty: true,
    }),
    { action: 'keep-dirty' },
  );

  // Cache hatte bereits neueren Zeitstempel als die offene dirty Ansicht
  assert.deepEqual(
    decideBackgroundRefresh({
      response: { unchanged: true, modified: '2026-12-10T10:00:00Z' },
      baseModified: '2026-12-10T09:00:00Z',
      isDirty: true,
    }),
    { action: 'keep-dirty' },
  );

  assert.deepEqual(
    decideBackgroundRefresh({ response: { offline: true }, baseModified: '2026-12-10T09:00:00Z' }),
    { action: 'offline' },
  );
});

test('planSaveBeforePatch überspringt Prüfung bei bestätigter Frische und erkennt Konflikte ohne PATCH', async () => {
  let called = 0;
  const freshPlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: 'p1',
    baseModified: '2026-12-10T09:00:00Z',
    verifyFresh: async () => { called++; return {}; },
  });
  assert.deepEqual(freshPlan, { action: 'patch', freshPageId: 'p1' });
  assert.equal(called, 0);
  assert.equal(isOpenPageConfirmedFresh({ pageId: 'p1', freshPageId: 'p1' }), true);

  // Unbestätigt, aber Remote unverändert -> patchen erlaubt
  const confirmedPlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: null,
    baseModified: '2026-12-10T09:00:00Z',
    verifyFresh: async () => ({ unchanged: true, modified: '2026-12-10T09:00:00.0000000Z' }),
  });
  assert.deepEqual(confirmedPlan, { action: 'patch', freshPageId: 'p1' });

  // Unbestätigt und Remote geändert -> Konfliktweg statt PATCH
  const conflictPlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: null,
    baseModified: '2026-12-10T09:00:00Z',
    verifyFresh: async () => ({ unchanged: false, modified: '2026-12-10T10:00:00Z' }),
  });
  assert.deepEqual(conflictPlan, { action: 'conflict', remoteModified: '2026-12-10T10:00:00Z' });

  // Seite auf Server gelöscht (404) -> Konfliktweg (Offline-Kopie retten)
  const deletedPlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: null,
    baseModified: '2026-12-10T09:00:00Z',
    verifyFresh: async () => { throw Object.assign(new Error('Not Found'), { status: 404 }); },
  });
  assert.deepEqual(deletedPlan, { action: 'conflict', remoteModified: null });

  // Offline während Prüfung -> offline vormerken
  const offlinePlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: null,
    baseModified: '2026-12-10T09:00:00Z',
    verifyFresh: async () => { throw Object.assign(new Error('Offline'), { code: 'OFFLINE' }); },
  });
  assert.deepEqual(offlinePlan, { action: 'offline' });

  // Fehlender Basis-Zeitstempel und Server musste neu laden -> vorsichtshalber Konfliktweg
  const emptyBasePlan = await planSaveBeforePatch({
    pageId: 'p1',
    freshPageId: null,
    baseModified: '',
    verifyFresh: async () => ({ unchanged: false, modified: '2026-12-10T10:00:00Z' }),
  });
  assert.deepEqual(emptyBasePlan, { action: 'conflict', remoteModified: '2026-12-10T10:00:00Z' });
});
