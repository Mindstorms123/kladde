import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToPlainText, makeSnippet, searchIndexEntries, mergeSearchResults } from '../src/main/search-logic.js';

test('htmlToPlainText extrahiert Text ohne Tags und Skripte', () => {
  const html = '<html><head><title>Titel</title><style>.x{}</style></head><body><h1>Überschrift</h1><p>Ein <b>Vektor</b> &amp; Eigenwert</p><script>evil()</script><object data-attachment="Skript.pdf"></object></body></html>';
  assert.equal(htmlToPlainText(html), 'Überschrift Ein Vektor & Eigenwert Skript.pdf');
});

test('htmlToPlainText dekodiert nummerische und benannte Entitäten', () => {
  assert.equal(htmlToPlainText('<p>A&nbsp;&ndash;&nbsp;&#955;&#x21;</p>'), 'A – λ!');
});

test('makeSnippet erzeugt Ausschnitt rund um den Treffer', () => {
  const text = 'Dies ist ein längerer Einführungstext über lineare Algebra, bevor das wichtige Wort Eigenwerte hier erscheint und danach noch mehr Text folgt.';
  const s = makeSnippet(text, 'eigenwerte', 60);
  assert.equal(s.match, 'Eigenwerte');
  assert.ok(s.before.length > 0);
  assert.ok(s.after.length > 0);
});

test('makeSnippet ohne Treffer im Text liefert gekürzten Anfang', () => {
  const s = makeSnippet('Kurzer Absatz über Flipflops.', 'nichtda', 20);
  assert.equal(s.match, '');
  assert.ok(s.before.endsWith('…'));
});

test('searchIndexEntries findet im Titel und Text und ordnet Titeltreffer höher', () => {
  const entries = [
    { pageId: 'p1', title: 'Mathe', sectionId: 's1', sectionName: 'S1', text: 'Hier geht es um Eigenwerte.', modified: '2026-12-01' },
    { pageId: 'p2', title: 'Eigenwerte Zusammenfassung', sectionId: 's1', sectionName: 'S1', text: 'Formeln', modified: '2026-11-01' },
    { pageId: 'p3', title: 'GTI', sectionId: 's2', sectionName: 'S2', text: 'Flipflops', modified: '2026-12-10' },
  ];
  const res = searchIndexEntries(entries, 'eigenwerte');
  assert.equal(res.length, 2);
  assert.equal(res[0].pageId, 'p2');
  assert.equal(res[1].pageId, 'p1');
  assert.equal(res[1].snippet.match, 'Eigenwerte');
});

test('mergeSearchResults dedupliziert und behält lokalen Textausschnitt', () => {
  const local = [{ pageId: 'p1', title: 'T1', sectionId: 's1', snippet: { before: 'a ', match: 'Test', after: ' b' }, source: 'local' }];
  const online = [
    { pageId: 'p1', title: 'T1', sectionId: 's1', sectionName: 'Mathe', notebookName: 'Studium', snippet: { before: '', match: '', after: '' }, source: 'online' },
    { pageId: 'p2', title: 'Test 2', sectionId: 's2', sectionName: 'GTI', notebookName: 'Studium', snippet: { before: '', match: '', after: '' }, source: 'online' },
  ];
  const merged = mergeSearchResults(online, local);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].snippet.match, 'Test');
  assert.equal(merged[0].sectionName, 'Mathe');
  assert.equal(merged[0].source, 'both');
  assert.equal(merged[1].pageId, 'p2');
});
