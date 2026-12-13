// Kladde – Hauptprozess
import { app, BrowserWindow, ipcMain, protocol, session, shell, Menu, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, setConfig } from './config.js';
import { BUILTIN_CLIENT_ID } from './config-logic.js';
import * as auth from './auth.js';
import * as realGraph from './graph.js';
import * as demo from './demo.js';
import fs from 'node:fs';
import * as store from './store.js';
import { sanitizeFilename } from './filename.js';
import { searchIndexEntries, mergeSearchResults } from './search-logic.js';
import { isModifiedConflict, formatConflictTitle } from './queue-logic.js';
import { createSyncManager } from './sync.js';
import { sameModified } from './sync-logic.js';
import * as htmlEmbed from './html-embed/index.js';
import { HTML_SCHEME, createThrottle } from './html-embed/logic.js';
import { renderPdf, printHtml, capturePng, MAX_PDF_PX } from './export/render.js';
import { saveExportFiles } from './export/files.js';
import { createUpdateManager, readPackageType } from './updater.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(here, '..', 'renderer');

app.setName('Kladde');
const graph = demo.enabled ? demo.api : realGraph;
if (demo.enabled) app.setPath('userData', path.join(app.getPath('appData'), 'Kladde-Demo'));
if (process.env.KLADDE_USERDATA) app.setPath('userData', process.env.KLADDE_USERDATA); // für Tests parallel zu einer laufenden Kladde

// X11 erzwingen (Fallback für Stiftdruck): Electron muss dafür mit dem Schalter neu starten.
if (getConfig().forceX11 && !process.argv.includes('--ozone-platform=x11')) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'kladde-res', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  htmlEmbed.privilegedScheme,
]);

let win = null;

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const sync = createSyncManager({
  graph,
  store,
  getConfig,
  isSignedIn: async () => (demo.enabled ? true : (await auth.status()).signedIn),
  demoEnabled: demo.enabled,
  onProgress: (p) => sendToRenderer('sync:progress', p),
  onUpdated: (u) => sendToRenderer('sync:updated', u),
});

const updater = createUpdateManager({
  appVersion: app.getVersion(),
  isPackaged: app.isPackaged,
  platform: process.platform,
  env: process.env,
  packageType: app.isPackaged ? readPackageType() : '',
  demoEnabled: demo.enabled,
  getConfig,
  setConfig,
  onState: (s) => sendToRenderer('updater:state', s),
  onRequestCloseForRestart: () => {
    if (win && !win.isDestroyed()) win.close();
  },
});

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    title: 'Kladde',
    backgroundColor: '#f6f1e4',
    autoHideMenuBar: true,
    icon: path.join(here, '..', '..', 'build', 'icons', '512x512.png'),
    webPreferences: {
      preload: path.join(here, '..', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.webContents.session.setSpellCheckerLanguages(['de-DE', 'en-US']);
  // Browser-/Pinch-Seitenzoom für die gesamte UI abschalten (Kladde zoomt nur die Notizseite im Renderer)
  win.webContents.setVisualZoomLevelLimits(1, 1).catch?.(() => {});
  win.webContents.setZoomFactor(1);
  win.loadFile(path.join(RENDERER, 'index.html'), process.env.KLADDE_STIFT_DIAGNOSE ? { hash: 'stiftdiagnose' } : undefined);
  win.webContents.once('did-finish-load', () => {
    if (!demo.enabled && !process.env.KLADDE_SHOT) {
      sync.start();
      updater.start();
    }
  });
  win.on('closed', () => {
    win = null;
  });
  if (process.env.KLADDE_STIFT_DIAGNOSE) {
    win.webContents.on('console-message', (e) => { if (e.message.startsWith('[stift]')) console.log(e.message); });
  }
  // Testhilfe: KLADDE_SHOT=<datei.png> [KLADDE_SHOT_JS=<datei.js>] → Skript ausführen, Bildschirmfoto, beenden
  if (process.env.KLADDE_SHOT) {
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 1500));
      if (process.env.KLADDE_SHOT_JS) {
        try {
          const out = await win.webContents.executeJavaScript(fs.readFileSync(process.env.KLADDE_SHOT_JS, 'utf8'));
          console.log('[shot-js]', JSON.stringify(out));
        } catch (e) { console.log('[shot-js] Fehler', e.message); }
        // Unterrahmen (z. B. eingebettetes HTML): Ursprung und Prozess zur Kontrolle der Isolation
        const frames = win.webContents.mainFrame.framesInSubtree.filter((f) => f !== win.webContents.mainFrame);
        if (frames.length) console.log('[shot-frames]', JSON.stringify(frames.map((f) => ({ url: f.url.slice(0, 40), origin: f.origin, pid: f.osProcessId, mainPid: win.webContents.mainFrame.osProcessId }))));
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.KLADDE_SHOT, img.toPNG());
      app.exit(0);
    });
  }

  // Keine Navigation weg von der App; Links extern öffnen.
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      e.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalThrottled(url);
    return { action: 'deny' };
  });
  // Unterrahmen (eingebettete HTML-Dateien): nur kladde-html:// bzw. about:, sonst gedrosselt extern öffnen
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    const url = String(e.url || '');
    if (url.startsWith(`${HTML_SCHEME}:`) || /^about:(blank|srcdoc)$/.test(url)) return;
    e.preventDefault();
    openExternalThrottled(url);
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // Ungespeicherte Änderungen: Der Renderer startet beim Schließen ein Speichern und hält das Fenster offen.
  // Ohne Rückfrage ließe sich das Fenster nie schließen, wenn das Speichern scheitert – daher fragen.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Abbrechen', 'Ohne Speichern beenden'],
      defaultId: 0,
      cancelId: 0,
      title: 'Ungespeicherte Änderungen',
      message: 'Die offene Seite hat ungespeicherte Änderungen.',
      detail: 'Kladde versucht gerade zu speichern. „Abbrechen“ lässt das Fenster offen (danach erneut schließen); „Ohne Speichern beenden“ verwirft die Änderungen.',
    });
    if (choice === 1) e.preventDefault(); // preventDefault ignoriert hier das beforeunload → Fenster schließt
    else updater.cancelPendingRestart();
  });
  win.webContents.on('context-menu', (_e, params) => {
    const items = [];
    for (const s of params.dictionarySuggestions.slice(0, 5)) {
      items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
    }
    if (params.misspelledWord) {
      items.push({ label: 'Zum Wörterbuch hinzufügen', click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
      items.push({ type: 'separator' });
    }
    if (params.isEditable) {
      items.push({ role: 'undo', label: 'Rückgängig' }, { role: 'redo', label: 'Wiederholen' }, { type: 'separator' },
        { role: 'cut', label: 'Ausschneiden' }, { role: 'copy', label: 'Kopieren' }, { role: 'paste', label: 'Einfügen' },
        { role: 'pasteAndMatchStyle', label: 'Als Text einfügen' }, { role: 'selectAll', label: 'Alles auswählen' });
    } else if (params.selectionText) {
      items.push({ role: 'copy', label: 'Kopieren' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (['http:', 'https:', 'mailto:', 'onenote:'].includes(u.protocol)) shell.openExternal(url);
  } catch { /* ungültig */ }
}

// Popups/Navigationen aus Seiteninhalt und eingebettetem HTML: höchstens ein externer Aufruf je Sekunde, 5 je Minute
const externalThrottle = createThrottle(1000);
function openExternalThrottled(url) {
  if (externalThrottle()) openExternal(url);
}

// Fehler so zurückgeben, dass der Renderer sie unterscheiden kann
function wrap(fn) {
  return async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      return { ok: false, error: { code: err.code || 'ERROR', status: err.status || 0, message: err.message || String(err) } };
    }
  };
}

const isOffline = (e) => e?.code === 'OFFLINE';

function sectionMapFromTree() {
  const tree = store.readJSON('baum', 'baum')?.data || [];
  const map = new Map();
  const walk = (node, nb) => {
    for (const s of node.sections || []) {
      map.set(s.id, { sectionName: s.name, notebookId: nb.id, notebookName: nb.name });
    }
    for (const g of node.groups || []) walk(g, nb);
  };
  for (const nb of tree) walk(nb, nb);
  return map;
}

function overlayQueuedTitles(list) {
  return (list || []).map((p) => {
    const q = store.readQueueItem(p.id);
    return q ? { ...p, title: q.title || p.title } : p;
  });
}

function indexPage({ pageId, title, html, sectionId, modified }) {
  const secInfo = sectionId ? sectionMapFromTree().get(sectionId) : null;
  const docTitle = title || (/<title>([\s\S]*?)<\/title>/i.exec(html || '')?.[1] || '');
  store.updateSearchIndex({
    pageId,
    title: docTitle,
    html,
    sectionId: sectionId || '',
    sectionName: secInfo?.sectionName || '',
    notebookId: secInfo?.notebookId || '',
    notebookName: secInfo?.notebookName || '',
    modified: modified || '',
  });
}

async function loadResourceCached(resId) {
  let blob = store.readBlob('res', resId);
  if (!blob) {
    blob = await sync.withUserPriority(() => graph.resource(resId));
    store.writeBlob('res', resId, blob);
  }
  return blob;
}

const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
  '.pdf': 'application/pdf', '.html': 'text/html', '.htm': 'text/html', '.zip': 'application/zip', '.txt': 'text/plain', '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeFromPath = (p) => MIME_BY_EXT[path.extname(p).toLowerCase()] || 'application/octet-stream';

function registerIpc() {
  ipcMain.handle('config:get', wrap(async () => ({ ...getConfig(), builtinClientId: BUILTIN_CLIENT_ID })));
  ipcMain.handle('config:set', wrap(async (patch) => {
    const before = getConfig();
    const next = setConfig(patch);
    if (before.forceX11 !== next.forceX11) {
      app.relaunch();
      app.exit(0);
    }
    const reopened = (before.closedNotebooks || []).some((id) => !(next.closedNotebooks || []).includes(id));
    if (reopened && !demo.enabled) sync.run({ manual: false });
    return next;
  }));

  ipcMain.handle('auth:status', wrap(() => (demo.enabled ? demo.status() : auth.status())));
  ipcMain.handle('auth:login', wrap(async () => {
    const acc = await auth.login(win);
    win?.focus();
    if (!demo.enabled) sync.start();
    return acc;
  }));
  ipcMain.handle('auth:logout', wrap(async () => {
    sync.stop();
    await auth.logout();
    store.clearAll();
  }));

  ipcMain.handle('onenote:tree', wrap(async ({ refresh = false } = {}) => {
    if (!refresh) {
      const cached = store.readJSON('baum', 'baum');
      if (cached) return { data: cached.data, cachedAt: cached.at, fromCache: true };
    }
    try {
      const data = await sync.withUserPriority(() => graph.tree());
      store.writeJSON('baum', 'baum', { at: Date.now(), data });
      return { data, cachedAt: Date.now(), fromCache: false };
    } catch (e) {
      const cached = store.readJSON('baum', 'baum');
      if (isOffline(e) && cached) return { data: cached.data, cachedAt: cached.at, fromCache: true, offline: true };
      throw e;
    }
  }));

  ipcMain.handle('onenote:pages', wrap(async (sectionId, { refresh = false } = {}) => {
    sync.setFocus({ sectionId });
    if (!refresh) {
      const cached = store.readJSON('seitenliste', sectionId);
      if (cached) return { data: overlayQueuedTitles(cached.data), cachedAt: cached.at, fromCache: true };
    }
    try {
      const data = await sync.withUserPriority(() => graph.pages(sectionId));
      store.writeJSON('seitenliste', sectionId, { at: Date.now(), data });
      return { data: overlayQueuedTitles(data), cachedAt: Date.now(), fromCache: false };
    } catch (e) {
      const cached = store.readJSON('seitenliste', sectionId);
      if (isOffline(e) && cached) return { data: overlayQueuedTitles(cached.data), cachedAt: cached.at, fromCache: true, offline: true };
      throw e;
    }
  }));

  // Seite: sofort aus dem Cache antworten (wenn vorhanden); Aktualisierung per refresh/Sync
  ipcMain.handle('onenote:page', wrap(async (pageId, { refresh = false, ifModified = false } = {}) => {
    const queued = store.readQueueItem(pageId);
    const cached = store.readJSON('seite', pageId);
    sync.setFocus({ pageId, sectionId: queued?.sectionId || cached?.sectionId || undefined });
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
        offline: demo.enabled ? demo.isOffline() : false,
      };
    }
    if (!refresh && cached) {
      return {
        data: cached.data,
        modified: cached.modified || '',
        sectionId: cached.sectionId || '',
        cachedAt: cached.at,
        fromCache: true,
      };
    }
    return sync.withUserPriority(async () => {
      try {
        let meta = null;
        if (ifModified && cached?.modified && typeof cached?.data?.html === 'string') {
          meta = await graph.pageMeta(pageId).catch((e) => { if (isOffline(e)) throw e; return null; });
          if (meta && sameModified(cached.modified, meta.modified)) {
            return {
              data: cached.data,
              modified: cached.modified,
              sectionId: cached.sectionId || meta.sectionId || '',
              cachedAt: cached.at,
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
        store.writeJSON('seite', pageId, { at: Date.now(), data, modified, sectionId });
        indexPage({ pageId, title: fetchedMeta?.title, html: data.html, sectionId, modified });
        return { data, modified, sectionId, cachedAt: Date.now(), fromCache: false, unchanged: false };
      } catch (e) {
        if (isOffline(e) && cached) {
          return {
            data: cached.data,
            modified: cached.modified || '',
            sectionId: cached.sectionId || '',
            cachedAt: cached.at,
            fromCache: true,
            offline: true,
          };
        }
        throw e;
      }
    });
  }));

  ipcMain.handle('onenote:patch', wrap(async (pageId, commands, binaries = []) => {
    if (!Array.isArray(commands) || !commands.length) return null;
    await sync.withUserPriority(() => graph.patchPage(pageId, commands, binaries));
    return null;
  }));
  ipcMain.handle('onenote:createPage', wrap(async (sectionId, title) => {
    const p = await sync.withUserPriority(() => graph.createPage(sectionId, title));
    const cachedList = store.readJSON('seitenliste', sectionId);
    if (cachedList?.data) {
      store.writeJSON('seitenliste', sectionId, { at: Date.now(), data: [...cachedList.data, p] });
    }
    indexPage({ pageId: p.id, title: p.title, html: '', sectionId, modified: p.modified });
    return p;
  }));
  ipcMain.handle('onenote:deletePage', wrap(async (pageId) => {
    sync.markPageDeleted(pageId);
    await sync.withUserPriority(() => graph.deletePage(pageId));
    store.removeJSON('seite', pageId);
    store.removeJSON('stift', pageId);
    store.removeQueueItem(pageId);
    store.removeSearchIndex(pageId);
  }));
  ipcMain.handle('onenote:copyPage', wrap(async (pageId, targetSectionId) => {
    const res = await sync.withUserPriority(() => graph.copyPageToSection(pageId, targetSectionId));
    if (res.newPageId) {
      const ink = store.readJSON('stift', pageId);
      if (ink?.groups && Object.keys(ink.groups).length) store.writeJSON('stift', res.newPageId, ink);
    }
    store.removeJSON('seitenliste', targetSectionId);
    return res;
  }));
  ipcMain.handle('onenote:movePage', wrap(async (pageId, targetSectionId) => {
    sync.markPageDeleted(pageId);
    const ink = store.readJSON('stift', pageId);
    const res = await sync.withUserPriority(() => graph.movePage(pageId, targetSectionId));
    if (res.newPageId && ink?.groups && Object.keys(ink.groups).length) {
      store.writeJSON('stift', res.newPageId, ink);
    }
    store.removeJSON('seite', pageId);
    store.removeJSON('stift', pageId);
    store.removeQueueItem(pageId);
    store.removeSearchIndex(pageId);
    store.removeJSON('seitenliste', targetSectionId);
    return res;
  }));
  ipcMain.handle('onenote:createSection', wrap((notebookId, name) => sync.withUserPriority(() => graph.createSection(notebookId, name))));

  ipcMain.handle('onenote:search', wrap(async (query) => {
    const q = String(query || '').trim();
    if (!q) return { results: [], offline: false };
    const closed = new Set(getConfig().closedNotebooks || []);
    const secMap = sectionMapFromTree();
    const entries = store.readSearchIndex().map((e) => {
      const info = e.sectionId ? secMap.get(e.sectionId) : null;
      return {
        ...e,
        sectionName: e.sectionName || info?.sectionName || '',
        notebookId: e.notebookId || info?.notebookId || '',
        notebookName: e.notebookName || info?.notebookName || '',
      };
    }).filter((e) => !e.notebookId || !closed.has(e.notebookId));
    const local = searchIndexEntries(entries, q);
    try {
      const onlineRaw = await sync.withUserPriority(() => graph.searchPages(q));
      const online = onlineRaw.map((r) => {
        const info = r.sectionId ? secMap.get(r.sectionId) : null;
        return {
          ...r,
          sectionName: r.sectionName || info?.sectionName || '',
          notebookId: r.notebookId || info?.notebookId || '',
          notebookName: r.notebookName || info?.notebookName || '',
        };
      }).filter((r) => !r.notebookId || !closed.has(r.notebookId));
      return { results: mergeSearchResults(online, local), offline: false };
    } catch (e) {
      if (isOffline(e)) return { results: local, offline: true };
      throw e;
    }
  }));

  // Hintergrund-Synchronisierung
  ipcMain.handle('sync:run', wrap(async ({ manual = true } = {}) => sync.run({ manual })));
  ipcMain.handle('sync:status', wrap(async () => sync.status()));
  ipcMain.handle('sync:setDirtyPage', wrap(async (pageId) => { sync.setDirtyPage(pageId || null); return null; }));
  ipcMain.handle('sync:setFocus', wrap(async (focus) => { sync.setFocus(focus || {}); return null; }));

  // Offline-Warteschlange
  ipcMain.handle('queue:list', wrap(async () => store.listQueue().map((q) => ({
    pageId: q.pageId,
    sectionId: q.sectionId,
    title: q.title,
    baseModified: q.baseModified,
    baseHtml: q.baseHtml,
    currentHtml: q.currentHtml,
    baseInk: q.baseInk,
    inkAfter: q.inkAfter,
    updatedAt: q.updatedAt,
  }))));
  ipcMain.handle('queue:save', wrap(async (entry, binaries = []) => {
    const saved = store.writeQueueItem(entry.pageId, entry, binaries);
    store.writeJSON('stift', entry.pageId, saved.inkAfter);
    indexPage({ pageId: saved.pageId, title: saved.title, html: saved.currentHtml, sectionId: saved.sectionId });
    return { count: store.listQueue().length };
  }));
  ipcMain.handle('queue:commitPatch', wrap(async (pageId, textCommands = []) => {
    const q = store.readQueueItem(pageId);
    if (!q) return { skipped: true };
    return sync.withUserPriority(async () => {
      let remoteMeta = null;
      try {
        remoteMeta = await graph.pageMeta(pageId);
      } catch (e) {
        if (e?.status === 404) remoteMeta = null;
        else throw e;
      }
      if (isModifiedConflict(q.baseModified, remoteMeta ? remoteMeta.modified : null)) {
        return { conflict: true, remoteModified: remoteMeta?.modified || null };
      }
      const binaries = store.readQueueBinaries(pageId, q.binaryMeta);
      const commands = [...textCommands, ...(q.inkCommands || [])];
      if (commands.length) await graph.patchPage(pageId, commands, binaries);
      store.writeJSON('stift', pageId, q.inkAfter);
      store.removeQueueItem(pageId);
      try {
        const [data, meta] = await Promise.all([graph.pageContent(pageId), graph.pageMeta(pageId)]);
        store.writeJSON('seite', pageId, { at: Date.now(), data, modified: meta.modified, sectionId: meta.sectionId });
        indexPage({ pageId, title: meta.title, html: data.html, sectionId: meta.sectionId, modified: meta.modified });
      } catch {
        store.removeJSON('seite', pageId);
        indexPage({ pageId, title: q.title, html: q.currentHtml, sectionId: q.sectionId });
      }
      return { conflict: false, synced: true };
    });
  }));
  ipcMain.handle('queue:commitConflictCopy', wrap(async (pageId, sectionId, copyTitle, copyHtml, binaries = [], inkAfter = { groups: {} }) => {
    const q = store.readQueueItem(pageId);
    const targetSection = sectionId || q?.sectionId;
    if (!targetSection) throw new Error('Zielabschnitt für die Offline-Kopie fehlt');
    const title = copyTitle || formatConflictTitle(q?.title || '');
    // Offline eingefügte Medien/HTML-Dateien (src/data="name:…") aus der Warteschlange mitschicken
    if (q?.binaryMeta?.length) {
      const have = new Set((binaries || []).map((b) => b.name));
      const used = new Set([...String(copyHtml || '').matchAll(/\b(?:src|data)="name:([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
      for (const b of store.readQueueBinaries(pageId, q.binaryMeta)) {
        if (used.has(b.name) && !have.has(b.name)) binaries = [...binaries, b];
      }
    }
    const newPage = await sync.withUserPriority(() => graph.createPageWithContent(targetSection, title, copyHtml, binaries));
    store.writeJSON('stift', newPage.id, inkAfter);
    store.writeJSON('stift', pageId, q?.baseInk || { groups: {} });
    store.removeQueueItem(pageId);
    indexPage({ pageId: newPage.id, title: newPage.title, html: copyHtml, sectionId: targetSection, modified: newPage.modified });
    store.removeJSON('seitenliste', targetSection);
    return { newPage };
  }));

  // Anhänge öffnen / speichern
  ipcMain.handle('attachment:open', wrap(async (resId, filename) => {
    if (!resId) throw new Error('Ressourcen-ID fehlt');
    const blob = await loadResourceCached(resId);
    const safeName = sanitizeFilename(filename);
    const dir = path.join(app.getPath('temp'), 'kladde-anhaenge');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, safeName);
    if (!path.resolve(target).startsWith(path.resolve(dir) + path.sep)) {
      throw new Error('Ungültiger Dateipfad');
    }
    fs.writeFileSync(target, blob.data);
    const openError = await shell.openPath(target);
    return { path: target, name: safeName, openError: openError || '' };
  }));
  ipcMain.handle('attachment:saveAs', wrap(async (resId, filename) => {
    if (!resId) throw new Error('Ressourcen-ID fehlt');
    const blob = await loadResourceCached(resId);
    const safeName = sanitizeFilename(filename);
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: safeName });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, blob.data);
    return { saved: true, path: filePath, name: path.basename(filePath) };
  }));

  // Lokale Stift-Daten (Vektoren der von Kladde erzeugten Zeichnungen)
  ipcMain.handle('ink:load', wrap(async (pageId) => store.readJSON('stift', pageId) || { groups: {} }));
  ipcMain.handle('ink:save', wrap(async (pageId, data) => { store.writeJSON('stift', pageId, data); }));

  ipcMain.handle('media:pickFiles', wrap(async ({ title = 'Datei auswählen', filters = [], multiple = true, maxBytes = 0 } = {}) => {
    const properties = multiple ? ['openFile', 'multiSelections'] : ['openFile'];
    // Testhilfe (nur Demo): KLADDE_TEST_OPEN_FILE=<pfad> ersetzt den Dateidialog
    const testFile = demo.enabled && process.env.KLADDE_TEST_OPEN_FILE;
    const res = testFile
      ? { canceled: false, filePaths: [testFile] }
      : await dialog.showOpenDialog(win, { title, filters, properties });
    if (res.canceled || !res.filePaths.length) return [];
    return Promise.all(res.filePaths.map(async (p) => {
      const size = (await fs.promises.stat(p)).size;
      // Zu große Dateien gar nicht erst einlesen (der Aufrufer meldet das)
      if (maxBytes > 0 && size > maxBytes) return { name: path.basename(p), type: mimeFromPath(p), size, tooLarge: true, data: new Uint8Array(0) };
      return { name: path.basename(p), type: mimeFromPath(p), size, data: new Uint8Array(await fs.promises.readFile(p)) };
    }));
  }));
  ipcMain.handle('media:showImageMenu', wrap(() => new Promise((resolve) => {
    let choice = null;
    const menu = Menu.buildFromTemplate([
      { label: 'In Originalgröße anzeigen', click: () => { choice = 'lightbox'; } },
      { type: 'separator' },
      { label: 'Bild speichern unter …', click: () => { choice = 'save'; } },
    ]);
    menu.popup({ window: win, callback: () => resolve(choice) });
  })));
  ipcMain.handle('media:saveFile', wrap(async ({ defaultName = 'bild.png', data } = {}) => {
    const safeName = path.basename(String(defaultName || 'bild.png')) || 'bild.png';
    // Testhilfe (nur Demo): KLADDE_TEST_SAVE_DIR=<ordner> speichert ohne Dialog dorthin
    const testDir = demo.enabled && process.env.KLADDE_TEST_SAVE_DIR;
    const res = testDir
      ? { canceled: false, filePath: path.join(testDir, safeName) }
      : await dialog.showSaveDialog(win, { defaultPath: safeName });
    if (res.canceled || !res.filePath) return { saved: false };
    await fs.promises.writeFile(res.filePath, Buffer.from(data));
    return { saved: true, name: path.basename(res.filePath) };
  }));

  // Eingebettete HTML-Dateien (kladde-html://)
  ipcMain.handle('html:register', wrap(async (bytes, opts = {}) => htmlEmbed.register(bytes, { network: !!opts?.network })));
  ipcMain.handle('html:release', wrap(async (tokens) => htmlEmbed.release(tokens)));
  ipcMain.handle('html:preview', wrap(async (token, width, height) => htmlEmbed.renderPreview(token, width, height)));
  ipcMain.handle('html:openWindow', wrap(async (token, opts = {}) => htmlEmbed.openWindow(token, {
    title: String(opts?.title || 'HTML').slice(0, 120),
    width: opts?.width,
    height: opts?.height,
    parent: win,
    icon: path.join(here, '..', '..', 'build', 'icons', '512x512.png'),
    openExternal: openExternalThrottled,
  })));
  // Drucken & Exportieren (Dokument baut der Renderer, siehe src/renderer/export/)
  ipcMain.handle('export:limits', wrap(async () => ({ maxPdfPx: MAX_PDF_PX })));
  ipcMain.handle('export:print', wrap(async (html, opts) => printHtml(String(html || ''), opts || {})));
  ipcMain.handle('export:renderPdf', wrap(async (html) => renderPdf(String(html || ''))));
  ipcMain.handle('export:capture', wrap(async (html, sections, opts) => capturePng(String(html || ''), sections || [], opts || {})));
  // Bilddaten für die eigenständige HTML-Datei (kladde-res:// ist von file:// aus nicht per fetch lesbar)
  ipcMain.handle('export:resource', wrap(async (resId) => {
    const blob = await loadResourceCached(String(resId || ''));
    return { type: blob.type, data: new Uint8Array(blob.data) };
  }));
  ipcMain.handle('export:save', wrap(async (req) => saveExportFiles(win, req || {})));

  ipcMain.handle('app:openExternal', wrap(async (url) => openExternal(url)));
  ipcMain.handle('app:info', wrap(async () => ({
    version: app.getVersion(),
    platform: process.env.XDG_SESSION_TYPE || '',
    ozone: app.commandLine.getSwitchValue('ozone-platform') || 'auto',
    electron: process.versions.electron,
    demo: demo.enabled,
    flatpak: Boolean(process.env.FLATPAK_ID),
  })));

  ipcMain.handle('updater:getState', wrap(async () => updater.getState()));
  ipcMain.handle('updater:check', wrap(async (opts = {}) => updater.check(opts || {})));
  ipcMain.handle('updater:download', wrap(async () => updater.download()));
  ipcMain.handle('updater:cancelDownload', wrap(async () => updater.cancelDownload()));
  ipcMain.handle('updater:skipVersion', wrap(async (version) => updater.skipVersion(version)));
  ipcMain.handle('updater:remindLater', wrap(async () => updater.remindLater()));
  ipcMain.handle('updater:installOnQuit', wrap(async () => updater.installOnQuit()));
  ipcMain.handle('updater:installNow', wrap(async () => updater.installNow()));

  if (demo.enabled) {
    ipcMain.handle('demo:setOffline', wrap(async (v) => demo.setOffline(v)));
    ipcMain.handle('demo:getOffline', wrap(async () => demo.isOffline()));
    ipcMain.handle('demo:touchPage', wrap(async (pageId, modified) => demo.touchPage(pageId, modified)));
  }
}

// Eingebettetes HTML (undurchsichtiger Ursprung „null“ bzw. kladde-html:) bekommt keine Berechtigungen
function denyEmbedPermissions() {
  const ses = session.defaultSession;
  const isEmbed = (url, origin) => String(url || '').startsWith(`${HTML_SCHEME}:`)
    || String(origin || '').startsWith(`${HTML_SCHEME}:`) || origin === 'null';
  ses.setPermissionRequestHandler((_wc, _perm, cb, details) => cb(!isEmbed(details?.requestingUrl, details?.requestingOrigin)));
  ses.setPermissionCheckHandler((_wc, _perm, origin, details) => !isEmbed(details?.requestingUrl, origin));
}

function registerProtocol() {
  htmlEmbed.setup(protocol);
  denyEmbedPermissions();
  // kladde-res://r/<resourceId>  → Bild/Datei aus Graph (mit Token), zwischengespeichert
  protocol.handle('kladde-res', async (req) => {
    const u = new URL(req.url);
    const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (u.hostname !== 'r' || !id) return new Response('Nicht gefunden', { status: 404 });
    try {
      const blob = await loadResourceCached(id);
      return new Response(blob.data, { headers: { 'Content-Type': blob.type, 'Cache-Control': 'max-age=86400' } });
    } catch (e) {
      return new Response(e.message, { status: e.status || 502 });
    }
  });
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerProtocol();
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => {
  sync.stop();
  updater.stop();
  if (updater.hasPendingInstallOnClose()) {
    const res = updater.runInstallOnClose();
    if (!res.ok) {
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        buttons: ['Release-Seite öffnen', 'Kladde wieder öffnen', 'Beenden'],
        defaultId: 0,
        cancelId: 2,
        title: 'Update konnte nicht installiert werden',
        message: res.error.message,
        detail: res.error.detail
          ? `Technische Details: ${res.error.detail}\n\nRelease-Seite: ${res.error.releaseUrl}`
          : `Release-Seite: ${res.error.releaseUrl}`,
      });
      if (choice === 0) {
        openExternal(res.error.releaseUrl);
        app.quit();
        return;
      }
      if (choice === 1) {
        createWindow();
        return;
      }
    }
    if (res.ok) return;
  }
  app.quit();
});
