import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sameModified,
  filterVisibleNotebooks,
  collectSections,
  prioritizeSections,
  prioritizePages,
  pickNextIndex,
  needsPageContentFetch,
  extractResourceIds,
  extractTitleFromHtml,
} from '../src/main/sync-logic.js';

test('sameModified vergleicht Zeitstempel unabhängig von ISO-Genauigkeit', () => {
  assert.equal(sameModified('2026-12-10T09:00:00Z', '2026-12-10T09:00:00.0000000Z'), true);
  assert.equal(sameModified('2026-12-10T09:00:00Z', '2026-12-10T09:01:00Z'), false);
  assert.equal(sameModified('', '2026-12-10T09:00:00Z'), false);
  assert.equal(sameModified(null, null), false);
});

test('filterVisibleNotebooks und collectSections schließen geschlossene Notizbücher aus', () => {
  const tree = [
    {
      id: 'nb1',
      name: 'Offen',
      sections: [{ id: 's1', name: 'S1', modified: '2026-12-01' }],
      groups: [{ id: 'g1', name: 'G1', sections: [{ id: 's2', name: 'S2' }], groups: [] }],
    },
    {
      id: 'nb2',
      name: 'Geschlossen',
      sections: [{ id: 's3', name: 'S3' }],
      groups: [],
    },
  ];
  const visible = filterVisibleNotebooks(tree, ['nb2']);
  assert.deepEqual(visible.map((n) => n.id), ['nb1']);
  const sections = collectSections(visible);
  assert.deepEqual(sections.map((s) => s.sectionId), ['s1', 's2']);
  assert.equal(sections[1].notebookId, 'nb1');
  assert.equal(sections[1].notebookName, 'Offen');
});

test('prioritizeSections und prioritizePages ziehen Fokus nach vorne', () => {
  const sections = [
    { sectionId: 's1', notebookId: 'nb1' },
    { sectionId: 's2', notebookId: 'nb2' },
    { sectionId: 's3', notebookId: 'nb2' },
  ];
  assert.deepEqual(prioritizeSections(sections, 's3', 'nb2').map((s) => s.sectionId), ['s3', 's2', 's1']);

  const pages = [
    { pageId: 'p1', sectionId: 's1' },
    { pageId: 'p2', sectionId: 's2' },
    { pageId: 'p3', sectionId: 's2' },
  ];
  assert.deepEqual(prioritizePages(pages, 'p3', 's2').map((p) => p.pageId), ['p3', 'p2', 'p1']);
  assert.equal(pickNextIndex(pages, (p) => (p.pageId === 'p2' ? 0 : 1)), 1);
});

test('needsPageContentFetch beachtet Cache, lastModifiedDateTime, Warteschlange und Dirty-Status', () => {
  const page = { id: 'p1', modified: '2026-12-10T09:00:00Z' };
  assert.equal(needsPageContentFetch({ page, cachedPage: null }), true);
  assert.equal(needsPageContentFetch({ page, cachedPage: { data: { html: '<p>a</p>' }, modified: '2026-12-10T09:00:00.0000000Z' } }), false);
  assert.equal(needsPageContentFetch({ page, cachedPage: { data: { html: '<p>a</p>' }, modified: '2026-12-10T09:00:00.0000000Z', stale: true } }), true);
  assert.equal(needsPageContentFetch({ page, cachedPage: { data: { html: '<p>a</p>' }, modified: '2026-12-09T09:00:00Z' } }), true);
  assert.equal(needsPageContentFetch({ page, cachedPage: null, isQueued: true }), false);
  assert.equal(needsPageContentFetch({ page, cachedPage: null, isDirty: true }), false);
});

test('extractResourceIds findet Bilder, Fullres-Bilder und kladde-ink.json ohne Duplikate', () => {
  const html = `
    <html><head><title>Testseite</title></head><body>
      <img src="https://graph.microsoft.com/v1.0/me/onenote/resources/img-1/$value" data-fullres-src="https://graph.microsoft.com/v1.0/me/onenote/resources/img-full/$value" />
      <img src="https://graph.microsoft.com/v1.0/me/onenote/resources/img-1/content" />
      <object data-attachment="Skript.pdf" data="https://graph.microsoft.com/v1.0/me/onenote/resources/pdf-1/$value" type="application/pdf"></object>
      <object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="https://graph.microsoft.com/v1.0/me/onenote/resources/ink%2D1/$value" type="application/json"></object>
    </body></html>`;
  assert.deepEqual(extractResourceIds(html), ['img-1', 'img-full', 'ink-1']);
  assert.equal(extractTitleFromHtml(html), 'Testseite');
});
