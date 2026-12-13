// Automatische Hintergrund-Synchronisierung für Kladde (Baum, Seitenlisten, Seiteninhalte, Ressourcen, Suchindex)
import {
  sameModified,
  filterVisibleNotebooks,
  collectSections,
  pickNextIndex,
  needsPageContentFetch,
  extractResourceIds,
  extractTitleFromHtml,
} from './sync-logic.js';

const DEFAULT_INTERVAL_MS = 12 * 60 * 1000;
const DEFAULT_CONCURRENCY = 2;
const INDEX_BATCH_SIZE = 15;

class CancelledError extends Error {
  constructor() { super('Synchronisierung abgebrochen'); this.code = 'CANCELLED'; }
}

const isOfflineErr = (e) => e?.code === 'OFFLINE';
const isAuthErr = (e) => e?.code === 'GRAPH' && e?.status === 401;

export function createSyncManager({
  graph,
  store,
  getConfig,
  isSignedIn,
  demoEnabled = false,
  onProgress = () => {},
  onUpdated = () => {},
  intervalMs = DEFAULT_INTERVAL_MS,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  let timer = null;
  let activeRun = null;
  let generation = 0;
  let interactiveCount = 0;
  let exportBusy = false;
  let waiters = [];
  let dirtyPageId = null;
  const deletedPages = new Set();
  const focus = { notebookId: null, sectionId: null, pageId: null };
  let progress = { running: false, phase: 'idle', done: 0, total: 0 };

  function emitProgress(next) {
    progress = { ...next };
    onProgress({ ...progress });
  }

  function closedSet() {
    return new Set(getConfig?.()?.closedNotebooks || []);
  }

  function overlayTitles(list) {
    return (list || []).map((p) => {
      const q = store.readQueueItem(p.id);
      return q ? { ...p, title: q.title || p.title } : p;
    });
  }

  function wakeWaitersIfIdle() {
    if (interactiveCount === 0 && !exportBusy && waiters.length) {
      const wake = waiters;
      waiters = [];
      for (const w of wake) w();
    }
  }

  async function waitIfUserBusy() {
    while (interactiveCount > 0 || exportBusy) {
      await new Promise((resolve) => waiters.push(resolve));
    }
  }

  async function withUserPriority(fn) {
    interactiveCount++;
    try {
      return await fn();
    } finally {
      interactiveCount--;
      wakeWaitersIfIdle();
    }
  }

  function setExportBusy(busy) {
    exportBusy = !!busy;
    wakeWaitersIfIdle();
  }

  function setFocus({ notebookId, sectionId, pageId } = {}) {
    if (notebookId !== undefined) focus.notebookId = notebookId || null;
    if (sectionId !== undefined) focus.sectionId = sectionId || null;
    if (pageId !== undefined) focus.pageId = pageId || null;
  }

  function setDirtyPage(pageId) {
    dirtyPageId = pageId || null;
  }

  function markPageDeleted(pageId) {
    if (pageId) deletedPages.add(pageId);
  }

  async function runOnce(myGen) {
    const isCancelled = () => myGen !== generation;
    const gated = async (fn) => {
      await waitIfUserBusy();
      if (isCancelled()) throw new CancelledError();
      return fn();
    };

    deletedPages.clear();
    const pendingIndexBatch = [];
    const flushIndexBatch = () => {
      if (!pendingIndexBatch.length) return;
      const batch = pendingIndexBatch.splice(0, pendingIndexBatch.length);
      store.updateSearchIndexBatch(batch);
    };

    try {
      if (!(await isSignedIn())) return { skipped: true };
      if (isCancelled()) return { cancelled: true };

      // 1. Baum laden
      emitProgress({ running: true, phase: 'tree', done: 0, total: 0 });
      const prevTree = store.readJSON('baum', 'baum')?.data || null;
      const nextTree = await gated(() => graph.tree());
      if (isCancelled()) return { cancelled: true };

      store.writeJSON('baum', 'baum', { at: Date.now(), data: nextTree });
      if (JSON.stringify(prevTree) !== JSON.stringify(nextTree)) {
        onUpdated({ kind: 'tree', data: nextTree });
      }

      // 2. Sichtbare Abschnitte einsammeln (geschlossene Notizbücher auslassen)
      const visibleNotebooks = filterVisibleNotebooks(nextTree, closedSet());
      const pendingSections = collectSections(visibleNotebooks);
      if (!pendingSections.length) return { ok: true, pagesFetched: 0 };

      // 3. Seitenlisten je Abschnitt holen (priorisiert nach aktivem Fokus)
      const totalSections = pendingSections.length;
      let sectionsDone = 0;
      const sectionResults = [];
      let abortError = null;
      emitProgress({ running: true, phase: 'pages', done: 0, total: totalSections });

      const sectionWorker = async () => {
        while (!abortError && !isCancelled()) {
          const idx = pickNextIndex(pendingSections, (s) => {
            if (focus.sectionId && s.sectionId === focus.sectionId) return 0;
            if (focus.notebookId && s.notebookId === focus.notebookId) return 1;
            return 2;
          });
          if (idx < 0) return;
          const [sec] = pendingSections.splice(idx, 1);
          if (closedSet().has(sec.notebookId)) {
            sectionsDone++;
            emitProgress({ running: true, phase: 'pages', done: sectionsDone, total: totalSections });
            continue;
          }
          try {
            const prevPages = store.readJSON('seitenliste', sec.sectionId)?.data || null;
            const list = await gated(() => graph.pages(sec.sectionId));
            if (isCancelled()) return;
            store.writeJSON('seitenliste', sec.sectionId, { at: Date.now(), data: list });
            if (JSON.stringify(prevPages) !== JSON.stringify(list)) {
              onUpdated({ kind: 'pages', sectionId: sec.sectionId, data: overlayTitles(list) });
            }
            sectionResults.push({ section: sec, pages: list });
          } catch (e) {
            if (e instanceof CancelledError || isOfflineErr(e) || isAuthErr(e)) {
              abortError = e;
              return;
            }
            // Einzelnen defekten/gelöschten Abschnitt überspringen
          }
          sectionsDone++;
          emitProgress({ running: true, phase: 'pages', done: sectionsDone, total: totalSections });
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, pendingSections.length) }, () => sectionWorker()),
      );
      if (abortError) throw abortError;
      if (isCancelled()) return { cancelled: true };

      // 4. Inkrementellen Bedarf ermitteln (Seiteninhalte + fehlende Ressourcen + Suchindex)
      const searchMap = store.readSearchIndexMap();
      const queuedIds = new Set(store.listQueue().map((q) => q.pageId));
      const deletedFromIndex = [];
      const workItems = [];

      for (const { section, pages } of sectionResults) {
        if (closedSet().has(section.notebookId)) continue;
        const pageIdSet = new Set(pages.map((p) => p.id));
        for (const entry of Object.values(searchMap)) {
          if (entry?.sectionId === section.sectionId && !pageIdSet.has(entry.pageId) && !queuedIds.has(entry.pageId)) {
            deletedFromIndex.push(entry.pageId);
          }
        }
        for (const page of pages) {
          const isQueued = queuedIds.has(page.id) || !!store.readQueueItem(page.id);
          const isDirty = dirtyPageId === page.id;
          const cached = store.readJSON('seite', page.id);
          const fetchContent = needsPageContentFetch({ page, cachedPage: cached, isQueued, isDirty });
          const missingRes = !fetchContent && cached?.data?.html
            ? extractResourceIds(cached.data.html).filter((id) => !store.readBlob('res', id))
            : [];
          if (!fetchContent && cached?.data?.html && !isQueued && !isDirty && !searchMap[page.id]) {
            pendingIndexBatch.push({
              pageId: page.id,
              title: page.title || extractTitleFromHtml(cached.data.html),
              html: cached.data.html,
              sectionId: section.sectionId,
              sectionName: section.sectionName,
              notebookId: section.notebookId,
              notebookName: section.notebookName,
              modified: page.modified || cached.modified || '',
            });
          }
          if (fetchContent || missingRes.length) {
            workItems.push({ page, section, fetchContent, missingRes });
          }
        }
      }

      if (deletedFromIndex.length) store.removeSearchIndexBatch(deletedFromIndex);
      flushIndexBatch();

      if (!workItems.length) return { ok: true, pagesFetched: 0 };

      // 5. Seiteninhalte und Ressourcen parallel (begrenzt) holen
      const totalItems = workItems.length;
      let itemsDone = 0;
      let pagesFetched = 0;
      emitProgress({ running: true, phase: 'content', done: 0, total: totalItems });

      const contentWorker = async () => {
        while (!abortError && !isCancelled()) {
          const idx = pickNextIndex(workItems, (item) => {
            if (focus.pageId && item.page.id === focus.pageId) return 0;
            if (focus.sectionId && item.section.sectionId === focus.sectionId) return 1;
            if (focus.notebookId && item.section.notebookId === focus.notebookId) return 2;
            return 3;
          });
          if (idx < 0) return;
          const [item] = workItems.splice(idx, 1);
          const { page, section } = item;

          if (closedSet().has(section.notebookId) || deletedPages.has(page.id)) {
            itemsDone++;
            emitProgress({ running: true, phase: 'content', done: itemsDone, total: totalItems });
            continue;
          }

          let resIds = item.missingRes;
          try {
            if (item.fetchContent) {
              const latestCached = store.readJSON('seite', page.id);
              const stillNeeded = needsPageContentFetch({
                page,
                cachedPage: latestCached,
                isQueued: !!store.readQueueItem(page.id),
                isDirty: dirtyPageId === page.id,
              });
              if (stillNeeded && !deletedPages.has(page.id)) {
                const fetchStartedAt = Date.now();
                const data = await gated(() => graph.pageContent(page.id));
                if (isCancelled()) return;
                const afterCached = store.readJSON('seite', page.id);
                const patchedDuringFetch = !!(afterCached?.stale && Number(afterCached?.patchedAt) >= fetchStartedAt);
                if (!store.readQueueItem(page.id) && dirtyPageId !== page.id && !deletedPages.has(page.id) && !patchedDuringFetch) {
                  store.writeJSON('seite', page.id, {
                    at: Date.now(),
                    data,
                    modified: page.modified || '',
                    sectionId: section.sectionId,
                  });
                  pagesFetched++;
                  pendingIndexBatch.push({
                    pageId: page.id,
                    title: page.title || extractTitleFromHtml(data.html),
                    html: data.html,
                    sectionId: section.sectionId,
                    sectionName: section.sectionName,
                    notebookId: section.notebookId,
                    notebookName: section.notebookName,
                    modified: page.modified || '',
                  });
                  if (pendingIndexBatch.length >= INDEX_BATCH_SIZE) flushIndexBatch();
                  const changed = latestCached?.data?.html !== data.html
                    || latestCached?.data?.inkml !== data.inkml
                    || !sameModified(latestCached?.modified, page.modified);
                  if (changed) {
                    onUpdated({ kind: 'page', pageId: page.id, sectionId: section.sectionId, modified: page.modified || '' });
                  }
                }
                resIds = extractResourceIds(data.html).filter((id) => !store.readBlob('res', id));
              } else if (latestCached?.data?.html) {
                resIds = extractResourceIds(latestCached.data.html).filter((id) => !store.readBlob('res', id));
              }
            }

            for (const resId of resIds) {
              if (abortError || isCancelled() || closedSet().has(section.notebookId)) break;
              if (store.readBlob('res', resId)) continue;
              try {
                const blob = await gated(() => graph.resource(resId));
                if (isCancelled()) return;
                store.writeBlob('res', resId, blob);
              } catch (e) {
                if (e instanceof CancelledError || isOfflineErr(e) || isAuthErr(e)) {
                  abortError = e;
                  break;
                }
                // Einzelne fehlerhafte Ressource überspringen
              }
            }
          } catch (e) {
            if (e instanceof CancelledError || isOfflineErr(e) || isAuthErr(e)) {
              abortError = e;
              return;
            }
            // Einzelne fehlerhafte Seite überspringen
          }

          itemsDone++;
          emitProgress({ running: true, phase: 'content', done: itemsDone, total: totalItems });
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, workItems.length) }, () => contentWorker()),
      );
      if (abortError) throw abortError;
      if (isCancelled()) return { cancelled: true };

      return { ok: true, pagesFetched };
    } catch (e) {
      if (e instanceof CancelledError) return { cancelled: true };
      if (isOfflineErr(e)) return { offline: true };
      if (isAuthErr(e)) return { authError: true };
      return { error: e.message || String(e) };
    } finally {
      if (!isCancelled()) {
        flushIndexBatch();
        emitProgress({ running: false, phase: 'idle', done: 0, total: 0 });
      }
    }
  }

  function run({ manual = false } = {}) {
    if (demoEnabled && !manual) return Promise.resolve({ skipped: true });
    if (activeRun) return activeRun;
    const myGen = generation;
    const promise = runOnce(myGen).finally(() => {
      if (activeRun === promise) activeRun = null;
    });
    activeRun = promise;
    return promise;
  }

  function start() {
    if (demoEnabled) return;
    if (!timer) {
      timer = setInterval(() => { run({ manual: false }); }, intervalMs);
      timer.unref?.();
    }
    run({ manual: false });
  }

  function stop() {
    generation++;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    activeRun = null;
    if (waiters.length) {
      const wake = waiters;
      waiters = [];
      for (const w of wake) w();
    }
    emitProgress({ running: false, phase: 'idle', done: 0, total: 0 });
  }

  return {
    start,
    stop,
    run,
    setFocus,
    setDirtyPage,
    setExportBusy,
    markPageDeleted,
    withUserPriority,
    status: () => ({ ...progress }),
  };
}
