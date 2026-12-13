import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPageCached, patchPageAndInvalidate } from '../src/main/page-cache.js';
import { resolvePaper } from '../src/renderer/paper/model.js';
import { resolveLayout } from '../src/renderer/seiten/model.js';
import { findInkAttachment, mergeInkSources } from '../src/renderer/ink-sync/commands.js';
import { encodeInkPayload, decodeInkPayload } from '../src/renderer/ink-sync/codec.js';
import { resolveFreshnessAfterLoad, decideBackgroundRefresh } from '../src/renderer/save-logic.js';

function createMemoryStore() {
  const data = new Map();
  const queue = new Map();
  return {
    readJSON: (kind, id) => {
      const v = data.get(`${kind}:${id}`);
      return v ? structuredClone(v) : null;
    },
    writeJSON: (kind, id, val) => data.set(`${kind}:${id}`, structuredClone(val)),
    readQueueItem: (pageId) => queue.get(pageId) || null,
  };
}

test('Regression: Papier & Layout setzen, patchen, Seitenwechsel, wieder öffnen (online & offline bei altem Cache)', async () => {
  const store = createMemoryStore();
  let clock = 1000;
  const now = () => clock;

  let serverModified = '2026-12-10T09:00:00Z';
  let serverHtml = '<html><body><p>Hallo</p></body></html>';
  const serverAttachments = new Map();
  let offline = false;

  const graph = {
    pageContent: async () => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'OFFLINE' });
      return { html: serverHtml, inkml: '' };
    },
    pageMeta: async () => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'OFFLINE' });
      return { id: 'p1', title: 'Seite 1', modified: serverModified, sectionId: 's1' };
    },
    patchPage: async (_pageId, commands, binaries = []) => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'OFFLINE' });
      // Simuliert OneNote: PATCH fügt kladde-ink.json hinzu und aktualisiert modified
      const bin = binaries[0];
      assert.ok(commands.length > 0);
      assert.ok(bin);
      serverAttachments.set('res-ink-1', Buffer.from(bin.data));
      serverHtml = '<html><body><p>Hallo</p><div data-id="kl-inkdata-box"><object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="https://graph.microsoft.com/v1.0/me/onenote/resources/res-ink-1/$value" type="application/json"></object></div></body></html>';
      serverModified = '2026-12-10T09:05:00Z';
    },
  };

  // 1. Seite erstmalig öffnen → Cache ohne Papier wird bei t=1000 angelegt
  const initial = await loadPageCached({ pageId: 'p1', store, graph, now });
  assert.equal(initial.fromCache, false);
  assert.equal(findInkAttachment(initial.data.html).found, false);

  // 2. Nutzer wählt Karo-Papier & A4-Seitenmodus und wechselt die Seite → save() patcht + speichert lokal
  const paper = { pattern: 'grid-5', color: 'blue', margin: false };
  const layout = { format: 'A4', orientation: 'portrait', sheets: 1 };
  const { bytes } = encodeInkPayload({ groups: {}, paper, layout }, { updatedAt: 2000 });
  clock = 2000;
  await patchPageAndInvalidate({
    pageId: 'p1',
    commands: [{ target: 'body', action: 'append', content: '<div data-id="kl-inkdata-box"><object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="name:ink1" type="application/json"></object></div>' }],
    binaries: [{ name: 'ink1', type: 'application/json', data: bytes }],
    store,
    graph,
    now,
  });
  const localInk = { groups: {}, paper, layout, savedAt: 2000 };
  store.writeJSON('stift', 'p1', localInk);

  // Cache ist noch alt (ohne Anhang), aber als stale markiert
  const cachedAfterPatch = store.readJSON('seite', 'p1');
  assert.equal(cachedAfterPatch.stale, true);
  assert.equal(findInkAttachment(cachedAfterPatch.data.html).found, false);

  // 3a. Zurückwechseln im Offline-Fallback: alter Cache (1000) + lokaler Stand (2000) → Papier & Layout bleiben erhalten
  offline = true;
  clock = 2500;
  const reopenedOffline = await loadPageCached({ pageId: 'p1', store, graph, now });
  assert.equal(reopenedOffline.offline, true);
  assert.equal(reopenedOffline.fromCache, true);
  assert.equal(reopenedOffline.stale, true);
  const attOff = findInkAttachment(reopenedOffline.data.html);
  assert.equal(attOff.found, false);
  assert.deepEqual(
    resolvePaper({ remoteInk: null, attachmentFound: attOff.found, localInk, stale: reopenedOffline.stale, cachedAt: reopenedOffline.cachedAt }),
    paper,
  );
  assert.deepEqual(
    resolveLayout({ remoteInk: null, attachmentFound: attOff.found, localInk, stale: reopenedOffline.stale, cachedAt: reopenedOffline.cachedAt }),
    layout,
  );

  // 3b. Zurückwechseln online: stale-Flag erzwingt frisches Laden ohne Hintergrund-Flackern → Papier & Layout bleiben
  offline = false;
  clock = 3000;
  const reopenedOnline = await loadPageCached({ pageId: 'p1', store, graph, now });
  assert.equal(reopenedOnline.fromCache, false);
  assert.equal(reopenedOnline.stale, false);
  assert.equal(reopenedOnline.modified, serverModified);
  assert.equal(resolveFreshnessAfterLoad({ pageId: 'p1', response: reopenedOnline }).checkInBackground, false);

  const attOn = findInkAttachment(reopenedOnline.data.html);
  assert.equal(attOn.found, true);
  const remoteInk = decodeInkPayload(serverAttachments.get(attOn.resourceId));
  const merged = mergeInkSources({
    remoteInk,
    localInk,
    pageHtml: reopenedOnline.data.html,
    stale: reopenedOnline.stale,
    cachedAt: reopenedOnline.cachedAt,
  });
  assert.deepEqual(
    resolvePaper({ remoteInk: remoteInk, attachmentFound: attOn.found, localInk, stale: reopenedOnline.stale, cachedAt: reopenedOnline.cachedAt }),
    paper,
  );
  assert.deepEqual(
    resolveLayout({ remoteInk: remoteInk, attachmentFound: attOn.found, localInk, stale: reopenedOnline.stale, cachedAt: reopenedOnline.cachedAt }),
    layout,
  );
  assert.deepEqual(merged.paper, paper);
  assert.deepEqual(merged.layout, layout);
});

test('Gegenprobe: Auf anderem Gerät entferntes Papier verschwindet weiterhin (kein Stale-Schutz bei frischem Cache)', async () => {
  const store = createMemoryStore();
  let clock = 1000;
  const now = () => clock;

  const paper = { pattern: 'grid-5', color: 'blue', margin: false };
  const layout = { format: 'A4', orientation: 'portrait', sheets: 1 };
  let serverModified = '2026-12-10T09:05:00Z';
  let serverHtml = '<html><body><p>Hallo</p><div data-id="kl-inkdata-box"><object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="https://graph.microsoft.com/v1.0/me/onenote/resources/res-ink-1/$value" type="application/json"></object></div></body></html>';

  const graph = {
    pageContent: async () => ({ html: serverHtml, inkml: '' }),
    pageMeta: async () => ({ id: 'p1', title: 'Seite 1', modified: serverModified, sectionId: 's1' }),
    patchPage: async () => {},
  };

  // Stand auf Gerät A geladen und gecacht (t=1000)
  await loadPageCached({ pageId: 'p1', store, graph, now });
  const localInk = { groups: {}, paper, layout, savedAt: 900 };

  // Gerät B entfernt den Anhang kladde-ink.json auf dem Server
  serverHtml = '<html><body><p>Hallo</p></body></html>';
  serverModified = '2026-12-10T09:10:00Z';

  // Gerät A öffnet Cache-first + Hintergrundprüfung
  clock = 2000;
  const cachedResp = await loadPageCached({ pageId: 'p1', store, graph, now });
  assert.equal(cachedResp.fromCache, true);
  const bg = await loadPageCached({ pageId: 'p1', refresh: true, ifModified: true, store, graph, now });
  assert.equal(bg.unchanged, false);
  const decision = decideBackgroundRefresh({ response: bg, baseModified: cachedResp.modified, isDirty: false, isSaving: false });
  assert.equal(decision.action, 'reload');

  // Nach Reload lädt Seite den frischen Stand ohne Anhang → Papier & Layout verschwinden
  const afterReload = await loadPageCached({ pageId: 'p1', store, graph, now });
  assert.equal(afterReload.stale, false);
  const att = findInkAttachment(afterReload.data.html);
  assert.equal(att.found, false);
  assert.equal(
    resolvePaper({ remoteInk: null, attachmentFound: att.found, localInk, stale: afterReload.stale, cachedAt: afterReload.cachedAt }),
    null,
  );
  assert.equal(
    resolveLayout({ remoteInk: null, attachmentFound: att.found, localInk, stale: afterReload.stale, cachedAt: afterReload.cachedAt }),
    null,
  );
});

test('ifModified ignoriert veralteten Cache (stale: true) und lädt frischen Serverstand', async () => {
  const store = createMemoryStore();
  store.writeJSON('seite', 'p1', {
    at: 1000,
    modified: '2026-12-10T09:00:00Z',
    sectionId: 's1',
    data: { html: '<html><body>alt</body></html>', inkml: '' },
    stale: true,
    patchedAt: 1500,
  });

  let fetchedContent = 0;
  const graph = {
    pageMeta: async () => ({ id: 'p1', title: 'Seite 1', modified: '2026-12-10T09:00:00Z', sectionId: 's1' }),
    pageContent: async () => {
      fetchedContent++;
      return { html: '<html><body>frisch</body></html>', inkml: '' };
    },
  };

  const res = await loadPageCached({ pageId: 'p1', refresh: true, ifModified: true, store, graph, now: () => 2000 });
  assert.equal(fetchedContent, 1);
  assert.equal(res.unchanged, false);
  assert.equal(res.stale, false);
  assert.equal(res.data.html, '<html><body>frisch</body></html>');
  assert.equal(store.readJSON('seite', 'p1').stale, undefined);
});
