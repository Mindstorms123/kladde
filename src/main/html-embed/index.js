// Eingebettete HTML-Dateien: Auslieferung über kladde-html://<token>/, Vorschaubild, eigenes Fenster.
// Siehe logic.js für das Sicherheitsmodell (CSP-Header mit sandbox, kein Netz, kein Node, kein Preload).
import { BrowserWindow, session } from 'electron';
import crypto from 'node:crypto';
import {
  HTML_SCHEME, MAX_HTML_BYTES, clampPreviewSize, embedResponseHeaders, embedUrl, guessCharset, parseEmbedUrl,
} from './logic.js';

/** Eigene, flüchtige Sitzung für Vorschau und eigenes Fenster (kein Zugriff auf kladde-res://, keine Anmeldedaten). */
export const HTML_PARTITION = 'kladde-html';
const MAX_DOCS = 64;
const docs = new Map(); // token → { bytes: Buffer, network: boolean }

export const privilegedScheme = { scheme: HTML_SCHEME, privileges: { standard: true, secure: true } };

export function register(bytes, { network = false } = {}) {
  const buf = Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []));
  if (!buf.length) throw new Error('Die HTML-Datei ist leer');
  if (buf.length > MAX_HTML_BYTES) throw new Error(`Die HTML-Datei ist zu groß (höchstens ${Math.round(MAX_HTML_BYTES / 1048576)} MB)`);
  const token = crypto.randomBytes(16).toString('hex');
  docs.set(token, { bytes: buf, network: !!network });
  while (docs.size > MAX_DOCS) docs.delete(docs.keys().next().value);
  return token;
}

export function release(tokens = []) {
  for (const t of [].concat(tokens || [])) docs.delete(String(t));
}

function notFound() {
  return new Response('Nicht gefunden', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
}

async function handle(req) {
  const parsed = parseEmbedUrl(req.url);
  const doc = parsed && docs.get(parsed.token);
  if (!doc || (parsed.path !== '/' && parsed.path !== '/index.html') || req.method !== 'GET') return notFound();
  return new Response(doc.bytes, { headers: embedResponseHeaders({ network: doc.network, charset: guessCharset(doc.bytes) }) });
}

function hardenSession(ses) {
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // Nur unser Schema, data:/blob: und (falls je Einbettung erlaubt, per CSP geregelt) http(s)/ws(s)
  ses.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(kladde-html|data|blob|https?|wss?|devtools|chrome-extension|about):/i.test(details.url);
    cb({ cancel: !ok });
  });
}

let embedSession = null;

/** Nach app.whenReady(): Schema im Standard-Sitzungskontext (iframes im Hauptfenster) und in der HTML-Sitzung. */
export function setup(defaultProtocol) {
  defaultProtocol.handle(HTML_SCHEME, handle);
  embedSession = session.fromPartition(HTML_PARTITION);
  embedSession.protocol.handle(HTML_SCHEME, handle);
  hardenSession(embedSession);
}

const isEmbedUrl = (url) => String(url || '').startsWith(`${HTML_SCHEME}:`);

/** Fenster für fremdes HTML absichern: keine Navigation weg, Popups nur gedrosselt extern. */
function lockDown(win, openExternal) {
  const wc = win.webContents;
  wc.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (!isEmbedUrl(url)) openExternal(url);
  });
  wc.on('will-redirect', (e, url) => { if (!isEmbedUrl(url)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
}

/** Bildschirmfoto des gerenderten HTML in width×height (Skripte laufen kurz an). → { type, data } */
export async function renderPreview(token, width, height, { settleMs = 900, timeoutMs = 12000 } = {}) {
  const doc = docs.get(String(token));
  if (!doc) throw new Error('HTML-Einbettung nicht (mehr) bekannt');
  const { width: w, height: h } = clampPreviewSize(width, height);
  // Doppelte Auflösung (scharf in OneNote), bei sehr großen Einbettungen einfach
  const scale = w * h <= 1400 * 1100 ? 2 : 1;
  const win = new BrowserWindow({
    show: false,
    width: w * scale,
    height: h * scale,
    useContentSize: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition: HTML_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true,
      backgroundThrottling: false,
      spellcheck: false,
      devTools: false,
      zoomFactor: scale,
    },
  });
  lockDown(win, () => {});
  let lastPaint = null;
  win.webContents.on('paint', (_e, _dirty, image) => { lastPaint = image; });
  win.webContents.setAudioMuted(true);
  try {
    const run = (async () => {
      await win.loadURL(embedUrl(token));
      await new Promise((r) => setTimeout(r, settleMs));
      let img = null;
      try { img = await win.webContents.capturePage(); } catch { img = null; }
      if (!img || img.isEmpty()) img = lastPaint;
      if (!img || img.isEmpty()) throw new Error('Vorschau konnte nicht erzeugt werden');
      const size = img.getSize();
      if (size.width !== w * scale || size.height !== h * scale) img = img.resize({ width: w * scale, height: h * scale, quality: 'best' });
      return { type: 'image/png', data: new Uint8Array(img.toPNG()), width: w, height: h };
    })();
    let timer;
    const timeout = new Promise((_r, rej) => { timer = setTimeout(() => rej(new Error('Zeitüberschreitung bei der Vorschau')), timeoutMs); });
    try { return await Promise.race([run, timeout]); } finally { clearTimeout(timer); }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** HTML in eigenem Fenster öffnen (eigene Kopie, damit Freigeben der Einbettung das Fenster nicht leert). */
export function openWindow(token, { title = 'HTML', width = 900, height = 700, parent = null, icon, openExternal = () => {} } = {}) {
  const doc = docs.get(String(token));
  if (!doc) throw new Error('HTML-Einbettung nicht (mehr) bekannt');
  const own = register(doc.bytes, { network: doc.network });
  const { width: w, height: h } = clampPreviewSize(width, height);
  const win = new BrowserWindow({
    width: Math.max(480, w + 40),
    height: Math.max(360, h + 80),
    title: `${title} – Kladde`,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    icon,
    webPreferences: {
      partition: HTML_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (parent && !parent.isDestroyed()) win.setMenu(null);
  lockDown(win, openExternal);
  win.webContents.on('page-title-updated', (e) => e.preventDefault());
  win.on('closed', () => release([own]));
  win.loadURL(embedUrl(own));
  return { opened: true };
}

export const _test = { docs, handle };
