// Reine Logik für interaktiv eingebettete HTML-Dateien (ohne DOM, in Node testbar).
//
// Darstellung in OneNote (über Graph):
//   <div data-id="kl-html-<id>-<B>x<H>" style="position:absolute;left:…;top:…;width:…">
//     <img data-id="kl-htmlimg-<id>[-net]" src="name:<vorschau>" width="B" height="H" alt="HTML: datei.html (…)" />
//     <object data-attachment="datei.html" type="text/html" data="name:<datei>"></object>
//   </div>
// OneNote zeigt das Vorschaubild (Bildschirmfoto der gerenderten Datei) und den Anhang.
// Kladde erkennt die Kennung am div, blendet Bild und Anhang aus und zeigt die Datei live (sandboxed iframe).
// Die Kennung am div ist nach dem Anlegen fest (Graph kann divs nicht ändern) – die aktuelle Größe und die
// Netzwerk-Freigabe stehen deshalb am Vorschaubild (per replace austauschbar); die Größe im div ist nur Rückfall.

export const HTML_BOX_PREFIX = 'kl-html-';
export const HTML_IMG_PREFIX = 'kl-htmlimg-';
export const MAX_HTML_BYTES = 5 * 1024 * 1024;
export const DEFAULT_EMBED_WIDTH = 640;
export const DEFAULT_EMBED_HEIGHT = 420;
export const MIN_EMBED_WIDTH = 160;
export const MIN_EMBED_HEIGHT = 100;
export const MAX_EMBED_WIDTH = 1600;
export const MAX_EMBED_HEIGHT = 1600;

/** iframe-sandbox: Skripte und Formulare ja, aber eigener (undurchsichtiger) Ursprung – kein allow-same-origin. */
export const IFRAME_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
/** Berechtigungs-Richtlinie für den Rahmen: keine Geräte, kein Vollbild, keine Zwischenablage. */
export const IFRAME_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; fullscreen 'none'; "
  + "clipboard-read 'none'; clipboard-write 'none'; usb 'none'; serial 'none'; hid 'none'; payment 'none'; midi 'none'";

const ID_RE = /^[a-z0-9]{6,32}$/;

export function isHtmlFile(name = '', type = '') {
  const t = String(type || '').split(';')[0].trim().toLowerCase();
  return t === 'text/html' || t === 'application/xhtml+xml' || /\.(html?|xhtml)$/i.test(String(name || '').trim());
}

export const isHtmlBoxDataId = (dataId) => parseHtmlBoxDataId(dataId) !== null;

export function clampEmbedSize(width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  return {
    width: Math.min(MAX_EMBED_WIDTH, Math.max(MIN_EMBED_WIDTH, Number.isFinite(w) ? w : DEFAULT_EMBED_WIDTH)),
    height: Math.min(MAX_EMBED_HEIGHT, Math.max(MIN_EMBED_HEIGHT, Number.isFinite(h) ? h : DEFAULT_EMBED_HEIGHT)),
  };
}

/** data-id des Container-divs: kl-html-<id>-<B>x<H> */
export function htmlBoxDataId(id, width, height) {
  const core = String(id || '').toLowerCase();
  if (!ID_RE.test(core)) throw new Error('Ungültige Einbettungs-ID');
  const s = clampEmbedSize(width, height);
  return `${HTML_BOX_PREFIX}${core}-${s.width}x${s.height}`;
}

/** → { id, width, height } oder null (auch für fremde/ältere Formen ohne Größe: width/height = null). */
export function parseHtmlBoxDataId(dataId) {
  const m = /^kl-html-([a-z0-9]{6,32})(?:-(\d{1,5})x(\d{1,5}))?$/.exec(String(dataId || ''));
  if (!m) return null;
  return { id: m[1], width: m[2] ? Number(m[2]) : null, height: m[3] ? Number(m[3]) : null };
}

/** data-id des Vorschaubildes: kl-htmlimg-<id> bzw. kl-htmlimg-<id>-net (Netzwerk erlaubt). */
export function previewDataId(id, { network = false } = {}) {
  return `${HTML_IMG_PREFIX}${String(id || '').toLowerCase()}${network ? '-net' : ''}`;
}

export function parsePreviewDataId(dataId) {
  const m = /^kl-htmlimg-([a-z0-9]{6,32})(-net)?$/.exec(String(dataId || ''));
  return m ? { id: m[1], network: !!m[2] } : null;
}

/** Größe: Vorschaubild (aktuell) vor Kennung am div (Stand beim Anlegen) vor Standard. */
export function resolveEmbedSize({ marker = null, imgWidth = null, imgHeight = null } = {}) {
  const iw = Number(imgWidth);
  const ih = Number(imgHeight);
  if (iw > 0 && ih > 0) return clampEmbedSize(iw, ih);
  if (marker?.width && marker?.height) return clampEmbedSize(marker.width, marker.height);
  return clampEmbedSize(DEFAULT_EMBED_WIDTH, DEFAULT_EMBED_HEIGHT);
}

export function checkHtmlSize(byteLength, max = MAX_HTML_BYTES) {
  const n = Number(byteLength) || 0;
  if (n <= 0) return { ok: false, message: 'Die HTML-Datei ist leer' };
  if (n > max) {
    // Aufrunden, damit „5,01 MB“ statt „5 MB“ über einer 5-MB-Grenze steht
    const mb = (x) => (Math.ceil((x / 1048576) * 100) / 100).toLocaleString('de-DE', { maximumFractionDigits: 2 });
    return { ok: false, message: `Die HTML-Datei ist zu groß (${mb(n)} MB, erlaubt sind höchstens ${mb(max)} MB)` };
  }
  return { ok: true, message: '' };
}

export function previewAlt(name) {
  return `HTML: ${String(name || 'datei.html')} (Vorschau – in Kladde interaktiv)`;
}

/** Attribute des Vorschaubildes (Reihenfolge egal; serializeBlock sortiert). */
export function previewImgAttrs({ id, part, width, height, name, network = false }) {
  const s = clampEmbedSize(width, height);
  return {
    'data-id': previewDataId(id, { network }),
    src: `name:${part}`,
    width: String(s.width),
    height: String(s.height),
    alt: previewAlt(name),
  };
}

/** Attribute des Anhangs (die HTML-Datei selbst). */
export function htmlObjectAttrs({ part, name }) {
  return { 'data-attachment': String(name || 'datei.html'), type: 'text/html', data: `name:${part}` };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const attrString = (attrs) => Object.keys(attrs).sort().map((k) => `${k}="${esc(attrs[k])}"`).join(' ');

/** Inhalt des Container-divs als HTML (z. B. für Tests und Offline-Kopien). */
export function htmlBoxInnerHtml({ id, previewPart, htmlPart, width, height, name, network = false }) {
  return `<img ${attrString(previewImgAttrs({ id, part: previewPart, width, height, name, network }))} />`
    + `<object ${attrString(htmlObjectAttrs({ part: htmlPart, name }))}></object>`;
}

/**
 * Was lässt sich aus einem geladenen Container machen?
 *  { live: true, … }  → interaktiv anzeigen (Quelle: Ressourcen-ID, data:-URI oder ungespeicherte Bytes)
 *  { live: false, reason } → Rückfall: Bild + Anhang-Chip wie bei normalen Medien
 */
export function describeHtmlBox({ dataId, img = null, object = null }) {
  const marker = parseHtmlBoxDataId(dataId);
  if (!marker) return { live: false, reason: 'keine Kennung' };
  if (!object) return { live: false, reason: 'Anhang fehlt' };
  const source = object.part ? { part: object.part }
    : object.resId ? { resId: object.resId }
      : /^data:/i.test(object.dataUrl || '') ? { dataUrl: object.dataUrl } : null;
  if (!source) return { live: false, reason: 'Quelle fehlt' };
  const prev = parsePreviewDataId(img?.dataId);
  const size = resolveEmbedSize({ marker, imgWidth: img?.width, imgHeight: img?.height });
  return {
    live: true,
    id: marker.id,
    ...size,
    network: !!prev?.network,
    name: object.name || 'datei.html',
    source,
  };
}

/** data:-URI → { type, bytes } */
export function decodeDataUrl(url) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/is.exec(String(url || ''));
  if (!m) return null;
  const type = (m[1] || 'text/plain').toLowerCase();
  let bytes;
  if (m[3]) {
    const bin = typeof atob === 'function' ? atob(m[4].replace(/\s+/g, '')) : Buffer.from(m[4], 'base64').toString('binary');
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(m[4]));
  }
  return { type, bytes };
}

/** Neue Größe beim Ziehen am Griff (Seitenverhältnis frei). */
export function resizeBy(startW, startH, dx, dy) {
  return clampEmbedSize(startW + dx, startH + dy);
}
