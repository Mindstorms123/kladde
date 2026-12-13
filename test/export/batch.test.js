import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  truncateSegmentUtf8,
  uniqueSegment,
  buildPagePrefixes,
  findExportScope,
  planScopeStructure,
  planSectionPageTargets,
  formatBatchProgress,
  computeRetryDelayMs,
} from '../../src/main/export/batch-logic.js';
import { nextAvailableName, planXoppFolderTarget } from '../../src/main/export/logic.js';

test('Xournal++ Ordner-Zielplanung: Name ohne Endung, Kollisionsnummerierung', () => {
  const fresh = planXoppFolderTarget('/tmp/export/Eigenwerte.xopp', () => false);
  assert.equal(fresh.stem, 'Eigenwerte');
  assert.equal(fresh.dir, '/tmp/export/Eigenwerte');
  assert.equal(fresh.chosen, '/tmp/export/Eigenwerte/Eigenwerte.xopp');
  assert.equal(fresh.exists, false);

  const taken = new Set(['/tmp/export/Eigenwerte', '/tmp/export/Eigenwerte (2)']);
  const dup = planXoppFolderTarget('/tmp/export/Eigenwerte.xopp', (p) => taken.has(p));
  assert.equal(dup.exists, true);
  assert.equal(dup.uniqueStem, 'Eigenwerte (3)');
  assert.equal(dup.uniqueDir, '/tmp/export/Eigenwerte (3)');
  assert.equal(dup.uniqueChosen, '/tmp/export/Eigenwerte (3)/Eigenwerte (3).xopp');

  const noExt = planXoppFolderTarget('/tmp/export/CON', () => false);
  assert.equal(noExt.stem, '_CON');
  assert.equal(noExt.chosen, '/tmp/export/_CON/_CON.xopp');

  const next = nextAvailableName('Notiz', (n) => n === 'Notiz.pdf' || n === 'Notiz (2).pdf', { ext: '.pdf' });
  assert.equal(next, 'Notiz (3)');
});

test('UTF-8-sichere Segmentkürzung und Kollisionsauflösung', () => {
  const emojis = '😀'.repeat(60); // je 4 Bytes UTF-8, je 2 UTF-16 Code-Units
  const cut = truncateSegmentUtf8(emojis, { maxChars: 100, maxBytes: 40 });
  assert.ok(Buffer.byteLength(cut, 'utf8') <= 40);
  // Kein kaputter Surrogate am Ende
  assert.equal(cut, Buffer.from(cut, 'utf8').toString('utf8'));

  const withExt = truncateSegmentUtf8(`${'ä'.repeat(100)}.pdf`, { maxChars: 50, maxBytes: 40, keepExt: true });
  assert.ok(withExt.endsWith('.pdf'));
  assert.ok(Buffer.byteLength(withExt, 'utf8') <= 40);

  const used = new Set();
  const a = uniqueSegment('Mathe: 1/2', used, { ext: '.pdf' });
  const b = uniqueSegment('mathe: 1?2', used, { ext: '.pdf' }); // Groß-/Kleinschreibung + gleiche Sanitisierung
  const c = uniqueSegment('Mathe: 1*2', used, { ext: '.pdf' });
  assert.equal(a.name, 'Mathe_ 1_2.pdf');
  assert.equal(b.name, 'mathe_ 1_2 (2).pdf');
  assert.equal(c.name, 'Mathe_ 1_2 (3).pdf');
});

test('Reihenfolge und hierarchische Unterseiten-Präfixe (nummeriert und unnummeriert)', () => {
  const pages = [
    { id: 'p5', title: 'Determinanten', level: 0, order: 4 },
    { id: 'p2', title: 'Übung 1', level: 1, order: 1 },
    { id: 'p4', title: 'Detail', level: 2, order: 3 },
    { id: 'p1', title: 'Eigenwerte', level: 0, order: 0 },
    { id: 'p3', title: 'Übung 2', level: 1, order: 2 },
  ];
  const numbered = buildPagePrefixes(pages, { numbered: true });
  assert.deepEqual(numbered.map((x) => `${x.prefix}${x.page.title}`), [
    '01 Eigenwerte',
    '01.01 Übung 1',
    '01.02 Übung 2',
    '01.02.01 Detail',
    '02 Determinanten',
  ]);
  // Lexikographische Sortierung entspricht OneNote-Reihenfolge
  const sortedLex = [...numbered.map((x) => `${x.prefix}${x.page.title}`)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(sortedLex, numbered.map((x) => `${x.prefix}${x.page.title}`));

  // Verwaiste Unterseite + Ebenensprung
  const weird = buildPagePrefixes([
    { id: 'a', title: 'Waise', level: 1, order: 0 },
    { id: 'b', title: 'Haupt', level: 0, order: 1 },
    { id: 'c', title: 'Sprung', level: 2, order: 2 },
  ], { numbered: true });
  assert.deepEqual(weird.map((x) => x.prefix), ['00.01 ', '01 ', '01.00.01 ']);

  // Ohne Nummerierung: Unterseiten per '-- ' gekennzeichnet
  const plain = buildPagePrefixes(pages, { numbered: false });
  assert.deepEqual(plain.map((x) => `${x.prefix}${x.page.title}`), [
    'Eigenwerte',
    '-- Übung 1',
    '-- Übung 2',
    '-- -- Detail',
    'Determinanten',
  ]);
});

test('Baum-Bereich finden und Ordnerstruktur planen (Notizbuch, Gruppe, Abschnitt)', () => {
  const tree = [{
    id: 'nb1',
    name: 'Studium: 2026',
    sections: [{ id: 's1', name: 'Mathe' }],
    groups: [{
      id: 'g1',
      name: 'Semester 3',
      sections: [{ id: 's2', name: 'GTI' }],
      groups: [{ id: 'g2', name: 'Wahlfächer/Alt', sections: [{ id: 's3', name: 'Physik' }], groups: [] }],
    }, {
      id: 'g_dup',
      name: 'Mathe', // kollidiert mit Abschnitt 'Mathe' auf derselben Ebene
      sections: [{ id: 's4', name: 'Lineare Algebra' }],
      groups: [],
    }],
  }];

  const nbScope = findExportScope(tree, { kind: 'notebook', id: 'nb1' });
  const nbPlan = planScopeStructure(nbScope, '/export/Studium_ 2026');
  assert.deepEqual(nbPlan.sections.map((s) => ({ id: s.id, relDir: s.relDir })), [
    { id: 's1', relDir: 'Mathe' },
    { id: 's2', relDir: 'Semester 3/GTI' },
    { id: 's3', relDir: 'Semester 3/Wahlfächer_Alt/Physik' },
    { id: 's4', relDir: 'Mathe (2)/Lineare Algebra' },
  ]);

  const grpScope = findExportScope(tree, { kind: 'group', id: 'g1' });
  const grpPlan = planScopeStructure(grpScope, '/export/Semester 3');
  assert.deepEqual(grpPlan.sections.map((s) => ({ id: s.id, relDir: s.relDir })), [
    { id: 's2', relDir: 'GTI' },
    { id: 's3', relDir: 'Wahlfächer_Alt/Physik' },
  ]);

  const secScope = findExportScope(tree, { kind: 'section', id: 's2' });
  const secPlan = planScopeStructure(secScope, '/export/GTI');
  assert.deepEqual(secPlan.sections, [
    { id: 's2', name: 'GTI', notebookId: 'nb1', dir: '/export/GTI', relDir: '' },
  ]);
});

test('Seitenzielplanung: .xopp-Ordner vs. embed vs. PDF, Kollisionen und Pfadlänge', () => {
  const pages = [
    { id: 'p1', title: 'Eigenwerte', level: 0, order: 0 },
    { id: 'p2', title: 'Eigenwerte', level: 0, order: 1 },
    { id: 'p3', title: '', level: 1, order: 2 },
  ];

  // .xopp im Ordner-Modus
  const xoppTargets = planSectionPageTargets(pages, '/exp/Studium/Mathe', { format: 'xopp', xoppMode: 'pdf', numbered: true });
  assert.equal(xoppTargets[0].isFolder, true);
  assert.equal(xoppTargets[0].dir, '/exp/Studium/Mathe/01 Eigenwerte');
  assert.equal(xoppTargets[0].chosen, '/exp/Studium/Mathe/01 Eigenwerte/01 Eigenwerte.xopp');
  assert.equal(xoppTargets[0].pdfFilename, '01 Eigenwerte.pdf');
  assert.equal(xoppTargets[2].chosen, '/exp/Studium/Mathe/02.01 Ohne Titel/02.01 Ohne Titel.xopp');

  // .xopp im embed-Modus (einzelne Datei)
  const embedTargets = planSectionPageTargets(pages, '/exp/Studium/Mathe', { format: 'xopp', xoppMode: 'embed', numbered: false });
  assert.equal(embedTargets[0].isFolder, false);
  assert.equal(embedTargets[0].chosen, '/exp/Studium/Mathe/Eigenwerte.xopp');
  assert.equal(embedTargets[1].chosen, '/exp/Studium/Mathe/Eigenwerte (2).xopp');
  assert.equal(embedTargets[2].chosen, '/exp/Studium/Mathe/-- Ohne Titel.xopp');

  // Überlange Pfade werden sauber auf Pfadbudget gekürzt und bleiben eindeutig
  const deepDir = `/exp/${'Ordner_'.repeat(18)}Abschnitt`;
  const longPages = [
    { id: 'l1', title: 'Sehr_langer_Seitentitel_'.repeat(10), level: 0, order: 0 },
    { id: 'l2', title: 'Sehr_langer_Seitentitel_'.repeat(10), level: 0, order: 1 },
  ];
  const longTargets = planSectionPageTargets(longPages, deepDir, { format: 'xopp', xoppMode: 'pdf', numbered: true, maxPathChars: 240 });
  assert.notEqual(longTargets[0].chosen, longTargets[1].chosen);
  assert.ok(longTargets[0].stem.startsWith('01 '));
  assert.ok(longTargets[1].stem.startsWith('02 '));
  assert.ok(longTargets[0].chosen.length <= Math.max(deepDir.length + 48, 240));
  assert.ok(path.basename(longTargets[0].dir).length <= 120);
});

test('Fortschrittstext und 429-Retry-After-Berechnung', () => {
  assert.equal(formatBatchProgress({ done: 12, total: 87, sectionName: 'Mathe' }), 'Seite 12 von 87 – Mathe');
  assert.equal(computeRetryDelayMs('4', 0), 4000);
  assert.equal(computeRetryDelayMs('120', 0, { maxRetryAfterSec: 60 }), 60000);
  assert.equal(computeRetryDelayMs(null, 2, { baseMs: 1500 }), 6000);
  const future = new Date(1_700_000_010_000).toUTCString();
  assert.equal(computeRetryDelayMs(future, 0, { nowMs: 1_700_000_000_000 }), 10000);
});
