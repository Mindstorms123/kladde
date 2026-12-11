// Kladde – Hauptprozess
import { app, BrowserWindow, ipcMain, protocol, shell, Menu, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, setConfig } from './config.js';
import * as auth from './auth.js';
import * as realGraph from './graph.js';
import * as demo from './demo.js';
import fs from 'node:fs';
import * as store from './store.js';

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
]);

let win = null;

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
  win.loadFile(path.join(RENDERER, 'index.html'), process.env.KLADDE_STIFT_DIAGNOSE ? { hash: 'stiftdiagnose' } : undefined);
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
    openExternal(url);
    return { action: 'deny' };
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

const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.txt': 'text/plain', '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeFromPath = (p) => MIME_BY_EXT[path.extname(p).toLowerCase()] || 'application/octet-stream';

function registerIpc() {
  ipcMain.handle('config:get', wrap(async () => getConfig()));
  ipcMain.handle('config:set', wrap(async (patch) => {
    const before = getConfig();
    const next = setConfig(patch);
    if (before.forceX11 !== next.forceX11) {
      app.relaunch();
      app.exit(0);
    }
    return next;
  }));

  ipcMain.handle('auth:status', wrap(() => (demo.enabled ? demo.status() : auth.status())));
  ipcMain.handle('auth:login', wrap(async () => {
    const acc = await auth.login(win);
    win?.focus();
    return acc;
  }));
  ipcMain.handle('auth:logout', wrap(async () => {
    await auth.logout();
    store.clearAll();
  }));

  ipcMain.handle('onenote:tree', wrap(async ({ refresh = false } = {}) => {
    if (!refresh) {
      const cached = store.readJSON('baum', 'baum');
      if (cached) return { data: cached.data, cachedAt: cached.at, fromCache: true };
    }
    try {
      const data = await graph.tree();
      store.writeJSON('baum', 'baum', { at: Date.now(), data });
      return { data, cachedAt: Date.now(), fromCache: false };
    } catch (e) {
      const cached = store.readJSON('baum', 'baum');
      if (isOffline(e) && cached) return { data: cached.data, cachedAt: cached.at, fromCache: true, offline: true };
      throw e;
    }
  }));

  ipcMain.handle('onenote:pages', wrap(async (sectionId, { refresh = false } = {}) => {
    if (!refresh) {
      const cached = store.readJSON('seitenliste', sectionId);
      if (cached) return { data: cached.data, cachedAt: cached.at, fromCache: true };
    }
    try {
      const data = await graph.pages(sectionId);
      store.writeJSON('seitenliste', sectionId, { at: Date.now(), data });
      return { data, cachedAt: Date.now(), fromCache: false };
    } catch (e) {
      const cached = store.readJSON('seitenliste', sectionId);
      if (isOffline(e) && cached) return { data: cached.data, cachedAt: cached.at, fromCache: true, offline: true };
      throw e;
    }
  }));

  // Seite: immer frisch laden (IDs ändern sich nach Änderungen); Zwischenspeicher nur offline
  ipcMain.handle('onenote:page', wrap(async (pageId) => {
    try {
      const data = await graph.pageContent(pageId);
      store.writeJSON('seite', pageId, { at: Date.now(), data });
      return { data, cachedAt: Date.now(), fromCache: false };
    } catch (e) {
      const cached = store.readJSON('seite', pageId);
      if (isOffline(e) && cached) return { data: cached.data, cachedAt: cached.at, fromCache: true, offline: true };
      throw e;
    }
  }));

  ipcMain.handle('onenote:patch', wrap(async (pageId, commands, binaries = []) => {
    if (!Array.isArray(commands) || !commands.length) return null;
    await graph.patchPage(pageId, commands, binaries);
    return null;
  }));
  ipcMain.handle('onenote:createPage', wrap((sectionId, title) => graph.createPage(sectionId, title)));
  ipcMain.handle('onenote:deletePage', wrap(async (pageId) => {
    await graph.deletePage(pageId);
    store.removeJSON('seite', pageId);
    store.removeJSON('stift', pageId);
  }));
  ipcMain.handle('onenote:createSection', wrap((notebookId, name) => graph.createSection(notebookId, name)));

  // Lokale Stift-Daten (Vektoren der von Kladde erzeugten Zeichnungen)
  ipcMain.handle('ink:load', wrap(async (pageId) => store.readJSON('stift', pageId) || { groups: {} }));
  ipcMain.handle('ink:save', wrap(async (pageId, data) => { store.writeJSON('stift', pageId, data); }));

  ipcMain.handle('media:pickFiles', wrap(async ({ title = 'Datei auswählen', filters = [], multiple = true } = {}) => {
    const properties = multiple ? ['openFile', 'multiSelections'] : ['openFile'];
    const res = await dialog.showOpenDialog(win, { title, filters, properties });
    if (res.canceled || !res.filePaths.length) return [];
    return Promise.all(res.filePaths.map(async (p) => ({
      name: path.basename(p),
      type: mimeFromPath(p),
      data: new Uint8Array(await fs.promises.readFile(p)),
    })));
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
    const res = await dialog.showSaveDialog(win, { defaultPath: safeName });
    if (res.canceled || !res.filePath) return { saved: false };
    await fs.promises.writeFile(res.filePath, Buffer.from(data));
    return { saved: true, name: path.basename(res.filePath) };
  }));

  ipcMain.handle('app:openExternal', wrap(async (url) => openExternal(url)));
  ipcMain.handle('app:info', wrap(async () => ({
    version: app.getVersion(),
    platform: process.env.XDG_SESSION_TYPE || '',
    ozone: app.commandLine.getSwitchValue('ozone-platform') || 'auto',
    electron: process.versions.electron,
  })));
}

function registerProtocol() {
  // kladde-res://r/<resourceId>  → Bild/Datei aus Graph (mit Token), zwischengespeichert
  protocol.handle('kladde-res', async (req) => {
    const u = new URL(req.url);
    const id = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (u.hostname !== 'r' || !id) return new Response('Nicht gefunden', { status: 404 });
    let blob = store.readBlob('res', id);
    if (!blob) {
      try {
        blob = await graph.resource(id);
        store.writeBlob('res', id, blob);
      } catch (e) {
        return new Response(e.message, { status: e.status || 502 });
      }
    }
    return new Response(blob.data, { headers: { 'Content-Type': blob.type, 'Cache-Control': 'max-age=86400' } });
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

app.on('window-all-closed', () => app.quit());
