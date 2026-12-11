import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isModifiedConflict, formatConflictTitle, normalizeQueueEntry, sortQueueEntries } from '../src/main/queue-logic.js';

test('isModifiedConflict erkennt unveränderte Zeitstempel trotz unterschiedlichem ISO-Format', () => {
  assert.equal(isModifiedConflict('2026-12-10T09:00:00Z', '2026-12-10T09:00:00.0000000Z'), false);
});

test('isModifiedConflict erkennt geänderte Zeitstempel und gelöschte Seiten', () => {
  assert.equal(isModifiedConflict('2026-12-10T09:00:00Z', '2026-12-10T09:05:00Z'), true);
  assert.equal(isModifiedConflict('2026-12-10T09:00:00Z', null), true);
  assert.equal(isModifiedConflict('', '2026-12-10T09:05:00Z'), false);
});

test('formatConflictTitle hängt deutsches Datum an', () => {
  const d = new Date(2026, 11, 11, 8, 5);
  assert.equal(formatConflictTitle('Eigenwerte', d), 'Eigenwerte (Offline-Kopie 11.12.2026 08:05)');
  assert.equal(formatConflictTitle('', d), 'Ohne Titel (Offline-Kopie 11.12.2026 08:05)');
});

test('normalizeQueueEntry und sortQueueEntries ordnen älteste zuerst', () => {
  const a = normalizeQueueEntry({ pageId: 'p2', updatedAt: 200 });
  const b = normalizeQueueEntry({ pageId: 'p1', updatedAt: 100 });
  assert.deepEqual(sortQueueEntries([a, b]).map((x) => x.pageId), ['p1', 'p2']);
  assert.throws(() => normalizeQueueEntry({}), /pageId/);
});
