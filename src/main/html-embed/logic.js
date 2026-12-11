// Reine Logik für eingebettete HTML-Dateien im Hauptprozess (ohne Electron, in Node testbar).
//
// Sicherheitsmodell: Das HTML ist nicht vertrauenswürdig. Es wird über das eigene Schema kladde-html://<token>/
// ausgeliefert, und zwar mit einer strengen Content-Security-Policy im Antwort-Header:
//  - sandbox (eigener, undurchsichtiger Ursprung – auch wenn die Datei als eigenes Fenster geöffnet wird)
//  - Skripte/Stile nur inline bzw. data:/blob:, kein Nachladen aus dem Netz
//  - connect-src 'none': kein fetch/XHR/WebSocket (außer „Netzwerk erlauben“ ist je Einbettung gesetzt)
//  - keine Formular-Übermittlung, keine verschachtelten Frames, kein <base>

export const HTML_SCHEME = 'kladde-html';
export const MAX_HTML_BYTES = 5 * 1024 * 1024;
export const TOKEN_RE = /^[a-f0-9]{32}$/;

/** sandbox-Schlüsselwörter (für iframe-Attribut und CSP-Direktive identisch). Bewusst ohne allow-same-origin. */
export const SANDBOX_FLAGS = ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-popups-to-escape-sandbox'];

/** Content-Security-Policy für ein eingebettetes Dokument. */
export function buildEmbedCsp({ network = false } = {}) {
  const net = network ? ' https: http:' : '';
  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' data: blob:${net}`,
    `style-src 'unsafe-inline' data: blob:${net}`,
    `img-src data: blob:${net}`,
    `media-src data: blob:${net}`,
    `font-src data:${net}`,
    `connect-src ${network ? 'https: http: wss: ws:' : "'none'"}`,
    'worker-src blob: data:',
    `frame-src ${network ? 'https:' : "'none'"}`,
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "manifest-src 'none'",
    `sandbox ${SANDBOX_FLAGS.join(' ')}`,
  ];
  return directives.join('; ');
}

/** Antwort-Header für kladde-html:// */
export function embedResponseHeaders({ network = false, charset = 'utf-8' } = {}) {
  return {
    'Content-Type': charset ? `text/html; charset=${charset}` : 'text/html',
    'Content-Security-Policy': buildEmbedCsp({ network }),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}

/**
 * Zeichensatz bestimmen: BOM, sonst <meta charset> in den ersten 2 KB, sonst UTF-8.
 * Rückgabe '' = Browser soll selbst aus <meta> lesen (nicht-UTF-8-Angabe).
 */
export function guessCharset(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0xff && b[1] === 0xfe)) return '';
  const head = String.fromCharCode(...b.subarray(0, 2048));
  const m = /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9_-]+)/i.exec(head);
  if (m && !/^utf-?8$/i.test(m[1])) return '';
  return 'utf-8';
}

/** kladde-html://<token>/ zerlegen; nur die Wurzel (Index) wird ausgeliefert. */
export function parseEmbedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== `${HTML_SCHEME}:`) return null;
    const token = u.hostname.toLowerCase();
    if (!TOKEN_RE.test(token)) return null;
    return { token, path: u.pathname || '/' };
  } catch {
    return null;
  }
}

export const embedUrl = (token) => `${HTML_SCHEME}://${token}/`;

/** Vorschau-Maße begrenzen (Bildschirmfoto der gerenderten Datei). */
export function clampPreviewSize(width, height) {
  const w = Math.min(2400, Math.max(80, Math.round(Number(width) || 600)));
  const h = Math.min(2400, Math.max(60, Math.round(Number(height) || 400)));
  return { width: w, height: h };
}

/**
 * Drosselt das Öffnen externer Links (Popups/Navigationen aus Seiteninhalt und eingebettetem HTML – Skripte könnten
 * sonst beliebig viele Browser-Tabs öffnen): höchstens einer je intervalMs und maxPerWindow je windowMs.
 * Gibt eine Funktion zurück: true = erlaubt.
 */
export function createThrottle(intervalMs = 1000, now = () => Date.now(), { maxPerWindow = 5, windowMs = 60000 } = {}) {
  let last = -Infinity;
  const recent = [];
  return () => {
    const t = now();
    if (t - last < intervalMs) return false;
    while (recent.length && t - recent[0] >= windowMs) recent.shift();
    if (recent.length >= maxPerWindow) return false;
    last = t;
    recent.push(t);
    return true;
  };
}
