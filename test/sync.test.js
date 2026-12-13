import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncManager } from '../src/main/sync.js';
import { htmlToPlainText } from '../src/main/search-logic.js';

function createMemoryStore() {
  const json = new Map();
  const blobs = new Map();
  const queue = new Map();
  let search = { pages: {} };

  const k = (kind, id) => `${kind}:${id}`;
  return {
    readJSON: (kind, id) => json.get(k(kind, id)) || null,
    writeJSON: (kind, id, val) => json.set(k(kind, id), structuredClone(val)),
    readBlob: (kind, id) => blobs.get(k(kind, id)) || null,
    writeBlob: (kind, id, val) => blobs.set(k(kind, id), val),
    readQueueItem: (pageId) => queue.get(pageId) || null,
    setQueueItem: (pageId, item) => queue.set(pageId, item),
    listQueue: () => [...queue.values()],
    readSearchIndexMap: () => ({ ...search.pages }),
    updateSearchIndexBatch: (entries) => {
      for (const e of entries) {
        search.pages[e.pageId] = { ...e, text: htmlToPlainText(e.html) };
      }
    },
    removeSearchIndexBatch: (ids) => {
      for (const id of ids) delete search.pages[id];
    },
  };
}

function makeFixture() {
  const tree = [
    {
      id: 'nb1',
      name: 'Studium',
      groups: [],
      sections: [
        { id: 's1', name: 'Mathe' },
        { id: 's2', name: 'Physik' },
      ],
    },
    {
      id: 'nb2',
      name: 'Privat',
      groups: [],
      sections: [{ id: 's3', name: 'Tagebuch' }],
    },
  ];
  const pagesBySection = {
    s1: [
      { id: 'p1', title: 'Eigenwerte', modified: '2026-12-10T10:00:00Z' },
      { id: 'p2', title: 'Integrale', modified: '2026-12-10T11:00:00Z' },
    ],
    s2: [{ id: 'p3', title: 'Mechanik', modified: '2026-12-10T12:00:00Z' }],
    s3: [{ id: 'p4', title: 'Geheim', modified: '2026-12-10T13:00:00Z' }],
  };
  const contents = {
    p1: {
      html: '<html><body><p>Vektorraum</p><img src="https://graph.microsoft.com/v1.0/me/onenote/resources/res-1/$value" /></body></html>',
      inkml: '<inkml/>',
    },
    p2: { html: '<html><body><p>Stammfunktion</p></body></html>', inkml: '' },
    p3: { html: '<html><body><p>Drehmoment</p></body></html>', inkml: '' },
    p4: { html: '<html><body><p>Privattext</p></body></html>', inkml: '' },
  };
  return { tree, pagesBySection, contents };
}

test('Sync holt Baum, sichtbare Abschnitte, Seiten, Ressourcen und füllt Suchindex inkrementell', async () => {
  const store = createMemoryStore();
  const { tree, pagesBySection, contents } = makeFixture();
  const fetchedPages = [];
  const fetchedRes = [];
  const progressEvents = [];
  const updates = [];

  const graph = {
    tree: async () => tree,
    pages: async (sid) => pagesBySection[sid] || [],
    pageContent: async (pid) => {
      fetchedPages.push(pid);
      return contents[pid];
    },
    resource: async (rid) => {
      fetchedRes.push(rid);
      return { type: 'image/png', data: Buffer.from('png') };
    },
  };

  const sync = createSyncManager({
    graph,
    store,
    getConfig: () => ({ closedNotebooks: ['nb2'] }),
    isSignedIn: async () => true,
    onProgress: (p) => progressEvents.push(p),
    onUpdated: (u) => updates.push(u),
    concurrency: 2,
  });

  const res1 = await sync.run();
  assert.equal(res1.ok, true);
  assert.equal(res1.pagesFetched, 3);
  assert.deepEqual(fetchedPages.sort(), ['p1', 'p2', 'p3']);
  assert.deepEqual(fetchedRes, ['res-1']);

  // Geschlossenes Notizbuch nb2 wurde nicht synchronisiert
  assert.equal(store.readJSON('seitenliste', 's3'), null);
  assert.equal(store.readJSON('seite', 'p4'), null);

  // Cache und Suchindex befüllt
  assert.ok(store.readJSON('baum', 'baum'));
  assert.ok(store.readJSON('seitenliste', 's1'));
  assert.equal(store.readJSON('seite', 'p1').data.inkml, '<inkml/>');
  assert.ok(store.readBlob('res', 'res-1'));
  assert.equal(store.readSearchIndexMap().p1.text, 'Vektorraum');

  // Fortschritt wurde gemeldet und am Ende wieder beendet
  assert.ok(progressEvents.some((e) => e.running && e.phase === 'content' && e.total === 3));
  assert.equal(progressEvents.at(-1).running, false);
  assert.ok(updates.some((u) => u.kind === 'tree'));
  assert.ok(updates.some((u) => u.kind === 'page' && u.pageId === 'p1'));

  // Zweiter Lauf ohne Änderungen: kein pageContent und keine Ressource mehr nötig
  fetchedPages.length = 0;
  fetchedRes.length = 0;
  updates.length = 0;
  const res2 = await sync.run();
  assert.equal(res2.pagesFetched, 0);
  assert.deepEqual(fetchedPages, []);
  assert.deepEqual(fetchedRes, []);
  assert.deepEqual(updates, []);

  // Nur geänderte Seite p2 wird neu geholt
  pagesBySection.s1[1] = { id: 'p2', title: 'Integrale', modified: '2026-12-11T09:00:00Z' };
  contents.p2 = { html: '<html><body><p>Riemann-Integral</p></body></html>', inkml: '' };
  const res3 = await sync.run();
  assert.equal(res3.pagesFetched, 1);
  assert.deepEqual(fetchedPages, ['p2']);
  assert.equal(store.readSearchIndexMap().p2.text, 'Riemann-Integral');
});

test('Sync überschreibt weder Warteschlange noch ungespeicherte Seite', async () => {
  const store = createMemoryStore();
  const { tree, pagesBySection, contents } = makeFixture();
  store.setQueueItem('p1', { pageId: 'p1', title: 'Lokal bearbeitet' });
  store.writeJSON('seite', 'p1', { at: 1, data: { html: '<p>Lokal</p>', inkml: '' }, modified: '2026-12-01T00:00:00Z' });
  store.writeJSON('seite', 'p2', { at: 1, data: { html: '<p>Ungespeichert</p>', inkml: '' }, modified: '2026-12-01T00:00:00Z' });

  const fetched = [];
  const sync = createSyncManager({
    graph: {
      tree: async () => tree,
      pages: async (sid) => pagesBySection[sid] || [],
      pageContent: async (pid) => { fetched.push(pid); return contents[pid]; },
      resource: async () => ({ type: 'image/png', data: Buffer.from('x') }),
    },
    store,
    getConfig: () => ({ closedNotebooks: ['nb2'] }),
    isSignedIn: async () => true,
  });

  sync.setDirtyPage('p2');
  await sync.run();
  assert.deepEqual(fetched, ['p3']);
  assert.equal(store.readJSON('seite', 'p1').data.html, '<p>Lokal</p>');
  assert.equal(store.readJSON('seite', 'p2').data.html, '<p>Ungespeichert</p>');
});

test('Sync bricht bei OfflineError still ab und behält Zwischenstand', async () => {
  const store = createMemoryStore();
  const { tree, pagesBySection, contents } = makeFixture();
  const offlineErr = Object.assign(new Error('offline'), { code: 'OFFLINE' });

  const sync = createSyncManager({
    graph: {
      tree: async () => tree,
      pages: async (sid) => pagesBySection[sid] || [],
      pageContent: async (pid) => {
        if (pid === 'p2') throw offlineErr;
        return contents[pid];
      },
      resource: async () => ({ type: 'image/png', data: Buffer.from('x') }),
    },
    store,
    getConfig: () => ({ closedNotebooks: ['nb2'] }),
    isSignedIn: async () => true,
    concurrency: 1,
  });

  const res = await sync.run();
  assert.equal(res.offline, true);
  assert.ok(store.readJSON('seite', 'p1'));
  assert.equal(store.readJSON('seite', 'p2'), null);
  assert.equal(sync.status().running, false);
});

test('Benutzerinteraktion pausiert Sync und Fokus zieht Abschnitt/Seite vor', async () => {
  const store = createMemoryStore();
  const { tree, pagesBySection, contents } = makeFixture();
  const order = [];
  let releasePage1;
  const page1Started = new Promise((r) => {
    // wird aufgerufen sobald erster Fetch startet
    releasePage1 = r;
  });
  let unblockWorker;
  const workerBlocked = new Promise((r) => { unblockWorker = r; });

  const sync = createSyncManager({
    graph: {
      tree: async () => tree,
      pages: async (sid) => pagesBySection[sid] || [],
      pageContent: async (pid) => {
        order.push(`sync:${pid}`);
        if (order.filter((x) => x.startsWith('sync:')).length === 1) {
          releasePage1();
          await workerBlocked;
        }
        return contents[pid];
      },
      resource: async () => ({ type: 'image/png', data: Buffer.from('x') }),
    },
    store,
    getConfig: () => ({ closedNotebooks: ['nb2'] }),
    isSignedIn: async () => true,
    concurrency: 1,
  });

  sync.setFocus({ notebookId: 'nb1', sectionId: 's1', pageId: 'p1' });
  const runPromise = sync.run();
  await page1Started;

  // Nutzer wechselt auf p3 und hat Vorrang vor dem nächsten Sync-Schritt
  sync.setFocus({ notebookId: 'nb1', sectionId: 's2', pageId: 'p3' });
  const userPromise = sync.withUserPriority(async () => {
    unblockWorker();
    await new Promise((r) => setTimeout(r, 15));
    order.push('user:action');
  });

  await Promise.all([userPromise, runPromise]);
  assert.equal(order[0], 'sync:p1');
  assert.equal(order[1], 'user:action');
  assert.equal(order[2], 'sync:p3');
});

test('Demo-Modus startet keinen automatischen Sync, erlaubt aber manuellen Lauf', async () => {
  const store = createMemoryStore();
  let calls = 0;
  const sync = createSyncManager({
    graph: {
      tree: async () => { calls++; return []; },
      pages: async () => [],
      pageContent: async () => ({ html: '', inkml: '' }),
      resource: async () => ({ type: 'image/png', data: Buffer.alloc(0) }),
    },
    store,
    getConfig: () => ({ closedNotebooks: [] }),
    isSignedIn: async () => true,
    demoEnabled: true,
  });

  sync.start();
  assert.equal(calls, 0);
  const autoRes = await sync.run({ manual: false });
  assert.equal(autoRes.skipped, true);
  assert.equal(calls, 0);

  await sync.run({ manual: true });
  assert.equal(calls, 1);
  sync.stop();
});

test('Sync lädt als stale markierte Seiten neu und überschreibt keinen währenddessen gepatchten Cache', async () => {
  const store = createMemoryStore();
  const { tree, pagesBySection, contents } = makeFixture();
  store.writeJSON('seite', 'p1', {
    at: 100,
    data: { html: '<p>Alt ohne Papier</p>', inkml: '' },
    modified: '2026-12-10T10:00:00Z',
    stale: true,
    patchedAt: 200,
  });

  const fetched = [];
  let releaseP2;
  const p2Started = new Promise((r) => { releaseP2 = r; });
  let finishP2;
  const p2Gate = new Promise((r) => { finishP2 = r; });

  const sync = createSyncManager({
    graph: {
      tree: async () => tree,
      pages: async (sid) => pagesBySection[sid] || [],
      pageContent: async (pid) => {
        fetched.push(pid);
        if (pid === 'p2') {
          releaseP2();
          await p2Gate;
          return { html: '<p>Veraltet vor Patch</p>', inkml: '' };
        }
        return contents[pid];
      },
      resource: async () => ({ type: 'image/png', data: Buffer.from('x') }),
    },
    store,
    getConfig: () => ({ closedNotebooks: ['nb2'] }),
    isSignedIn: async () => true,
    concurrency: 1,
  });

  const runPromise = sync.run();
  await p2Started;
  // Während p2 geladen wird, patcht der Nutzer p2 und markiert den Cache als stale
  store.writeJSON('seite', 'p2', {
    at: 50,
    data: { html: '<p>Vor Patch</p>', inkml: '' },
    modified: '2026-12-10T10:00:00Z',
    stale: true,
    patchedAt: Date.now() + 10,
  });
  finishP2();
  await runPromise;

  assert.ok(fetched.includes('p1'));
  assert.equal(store.readJSON('seite', 'p1').stale, undefined);
  assert.equal(store.readJSON('seite', 'p1').data.html, contents.p1.html);
  assert.equal(store.readJSON('seite', 'p2').stale, true);
});
