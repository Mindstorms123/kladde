// Reine Seiten-Cache- und Patch-Invalidierungslogik (ohne Electron – in Node testbar)
import { sameModified } from './sync-logic.js';

/** Markiert eine vorhandene gecachte Seite nach eigenem PATCH als veraltet, behält sie aber als Offline-Fallback. */
export function markPageCacheStale(store, pageId, patchedAt = Date.now()) {
  const cached = store.readJSON('seite', pageId);
  if (!cached) return null;
  const next = { ...cached, stale: true, patchedAt };
  store.writeJSON('seite', pageId, next);
  return next;
}

/** Führt einen Seiten-PATCH gegen Graph aus und markiert den lokalen Seiten-Cache als veraltet. */
export async function patchPageAndInvalidate({
  pageId,
  commands,
  binaries = [],
  store,
  graph,
  withUserPriority = (fn) => fn(),
  now = () => Date.now(),
}) {
  if (!Array.isArray(commands) || !commands.length) return null;
  await withUserPriority(() => graph.patchPage(pageId, commands, binaries));
  markPageCacheStale(store, pageId, now());
  return null;
}

/** Lädt eine Seite Cache-first, lädt bei `refresh` oder `stale` frisch nach und fällt offline auf den Cache zurück. */
export async function loadPageCached({
  pageId,
  refresh = false,
  ifModified = false,
  store,
  graph,
  withUserPriority = (fn) => fn(),
  isOffline = (e) => e?.code === 'OFFLINE',
  isDemoOffline = () => false,
  onFocus = () => {},
  onIndexPage = () => {},
  now = () => Date.now(),
}) {
  const queued = store.readQueueItem(pageId);
  const cached = store.readJSON('seite', pageId);
  onFocus({ pageId, sectionId: queued?.sectionId || cached?.sectionId || undefined });
  if (queued) {
    return {
      data: { html: queued.currentHtml, inkml: cached?.data?.inkml || '' },
      baseHtml: queued.baseHtml,
      baseModified: queued.baseModified,
      baseInk: queued.baseInk,
      modified: queued.baseModified,
      sectionId: queued.sectionId || cached?.sectionId || '',
      queued: true,
      fromCache: true,
      offline: isDemoOffline(),
    };
  }
  if (!refresh && cached && !cached.stale) {
    return {
      data: cached.data,
      modified: cached.modified || '',
      sectionId: cached.sectionId || '',
      cachedAt: cached.at,
      stale: false,
      fromCache: true,
    };
  }
  return withUserPriority(async () => {
    try {
      let meta = null;
      if (ifModified && !cached?.stale && cached?.modified && typeof cached?.data?.html === 'string') {
        meta = await graph.pageMeta(pageId).catch((e) => { if (isOffline(e)) throw e; return null; });
        if (meta && sameModified(cached.modified, meta.modified)) {
          return {
            data: cached.data,
            modified: cached.modified,
            sectionId: cached.sectionId || meta.sectionId || '',
            cachedAt: cached.at,
            stale: false,
            fromCache: false,
            unchanged: true,
          };
        }
      }
      const [data, fetchedMeta] = await Promise.all([
        graph.pageContent(pageId),
        meta ? Promise.resolve(meta) : graph.pageMeta(pageId).catch((e) => { if (isOffline(e)) throw e; return null; }),
      ]);
      const modified = fetchedMeta?.modified || '';
      const sectionId = fetchedMeta?.sectionId || cached?.sectionId || '';
      const fetchedAt = now();
      store.writeJSON('seite', pageId, { at: fetchedAt, data, modified, sectionId });
      onIndexPage({ pageId, title: fetchedMeta?.title, html: data.html, sectionId, modified });
      return { data, modified, sectionId, cachedAt: fetchedAt, stale: false, fromCache: false, unchanged: false };
    } catch (e) {
      if (isOffline(e) && cached) {
        return {
          data: cached.data,
          modified: cached.modified || '',
          sectionId: cached.sectionId || '',
          cachedAt: cached.at,
          stale: !!cached.stale,
          fromCache: true,
          offline: true,
        };
      }
      throw e;
    }
  });
}
