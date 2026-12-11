// Reine Logik für Bilder, PDFs und Dateianhänge (ohne DOM, in Node testbar)

export const MAX_IMAGE_WIDTH = 1200;
export const DEFAULT_DISPLAY_WIDTH = 600;
export const PDF_DPI = 150;
export const PDF_WARN_PAGES = 30;
export const PDF_MAX_PAGES = 60;

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  zip: 'application/zip',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
};

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
};

export function mimeFromFilename(name, reportedType = '') {
  const clean = String(reportedType || '').split(';')[0].trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream') return clean;
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || '').trim());
  const ext = m ? m[1].toLowerCase() : '';
  return MIME_BY_EXT[ext] || clean || 'application/octet-stream';
}

export function extensionForMime(mime) {
  const clean = String(mime || '').split(';')[0].trim().toLowerCase();
  return EXT_BY_MIME[clean] || 'bin';
}

export function classifyFile(name, type = '') {
  const mime = mimeFromFilename(name, type);
  if (mime === 'application/pdf' || /\.pdf$/i.test(String(name || ''))) return 'pdf';
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(String(name || ''))) return 'image';
  return 'file';
}

/** Große Bilder proportional auf maxWidth (Standard 1200 px) begrenzen. */
export function fitImageDimensions(naturalWidth, naturalHeight, maxWidth = MAX_IMAGE_WIDTH) {
  const w = Math.max(1, Math.round(naturalWidth || 1));
  const h = Math.max(1, Math.round(naturalHeight || 1));
  if (w <= maxWidth) return { width: w, height: h, scaled: false };
  const scale = maxWidth / w;
  return {
    width: maxWidth,
    height: Math.max(1, Math.round(h * scale)),
    scaled: true,
  };
}

/** Anfangsgröße auf der Seite (damit breite Bilder sauber in Blöcke passen). */
export function initialDisplayDimensions(width, height, maxDisplayWidth = DEFAULT_DISPLAY_WIDTH) {
  const { width: w, height: h } = fitImageDimensions(width, height, maxDisplayWidth);
  return { width: w, height: h };
}

/** Proportionale Skalierung über einen Eckgriff ('nw' | 'ne' | 'sw' | 'se'). */
export function scaleDimensionsByCorner(startW, startH, dx, dy, corner = 'se', minSize = 24) {
  const w0 = Math.max(minSize, startW || minSize);
  const h0 = Math.max(minSize, startH || minSize);
  const ratio = w0 / h0;
  const sx = corner.includes('e') ? 1 : -1;
  const sy = corner.includes('s') ? 1 : -1;
  const wFromX = w0 + sx * dx;
  const wFromY = (h0 + sy * dy) * ratio;
  const chosenW = Math.abs(wFromX - w0) >= Math.abs(wFromY - w0) ? wFromX : wFromY;
  const minW = Math.max(minSize, Math.round(minSize * ratio));
  const width = Math.max(minW, Math.round(chosenW));
  const height = Math.max(minSize, Math.round(width / ratio));
  return { width, height };
}

/** Prüft, ob RGBA-Pixeldaten mindestens ein halbtransparentes/transparentes Pixel enthalten. */
export function hasTransparentPixels(rgba, step = 1) {
  const stride = Math.max(1, step) * 4;
  for (let i = 3; i < rgba.length; i += stride) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

/** Render-Faktor für PDF-Seiten (~150 dpi, Breite maximal maxWidth px). */
export function pdfRenderScale(pageWidthPts, dpi = PDF_DPI, maxWidth = MAX_IMAGE_WIDTH) {
  const base = dpi / 72;
  if (!pageWidthPts || pageWidthPts <= 0) return base;
  return Math.min(base, maxWidth / pageWidthPts);
}

/** Seitenzahl prüfen: Warnung ab 30 Seiten, Obergrenze für gerenderte Bilder. */
export function checkPdfPageCount(numPages, warnAt = PDF_WARN_PAGES, maxPages = PDF_MAX_PAGES) {
  const n = Math.max(0, Math.floor(numPages || 0));
  return {
    numPages: n,
    warn: n >= warnAt,
    exceedsMax: n > maxPages,
    renderPages: Math.min(n, maxPages),
  };
}

/** Alle in PATCH-Befehlen referenzierten Multipart-Teile ("name:<teil>") einsammeln. */
export function collectReferencedParts(commands) {
  const parts = new Set();
  const re = /\b(?:src|data)="name:([A-Za-z0-9_-]+)"/g;
  for (const cmd of commands || []) {
    const content = String(cmd?.content || '');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(content))) parts.add(m[1]);
  }
  return parts;
}

// ---------- Freie Platzierung ----------

export const PLACE_GAP = 24;
export const PAGE_MARGIN_LEFT = 48;
export const MIN_FREE_TOP = 80;

const finiteRect = (r) => r && [r.left, r.top, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;

/** Überlappen sich zwei Rechtecke {left,top,width,height}? margin vergrößert b nach allen Seiten. */
export function rectsOverlap(a, b, margin = 0) {
  return a.left < b.left + b.width + margin
    && a.left + a.width > b.left - margin
    && a.top < b.top + b.height + margin
    && a.top + a.height > b.top - margin;
}

/**
 * Erste freie Stelle für einen Block w×h ab der Wunschposition: überlappt er belegte Rechtecke,
 * wird er unter das unterste überlappende Objekt (mit Abstand gap) gesetzt – so lange, bis er frei ist.
 * Die linke Kante bleibt (Ablagepunkt bzw. Seitenrand).
 */
export function findFreeSpot({ left, top, width, height }, occupied = [], {
  gap = PLACE_GAP, margin = 8, minTop = MIN_FREE_TOP, minLeft = 0,
} = {}) {
  const x = Math.max(minLeft, Math.round(Number.isFinite(left) ? left : PAGE_MARGIN_LEFT));
  let y = Math.max(minTop, Math.round(Number.isFinite(top) ? top : minTop));
  const w = Math.max(1, width || 1);
  const h = Math.max(1, height || 1);
  const rects = occupied.filter(finiteRect);
  for (let guard = 0; guard <= rects.length + 1; guard++) {
    const cand = { left: x, top: y, width: w, height: h };
    const hits = rects.filter((r) => rectsOverlap(cand, r, margin));
    if (!hits.length) break;
    y = Math.round(Math.max(...hits.map((r) => r.top + r.height)) + gap);
  }
  return { left: x, top: y };
}

/**
 * Mehrere Blöcke (z. B. Anhang + PDF-Seiten) untereinander frei platzieren: Reihenfolge bleibt erhalten,
 * jeder Block beginnt frühestens gap unter dem vorherigen und weicht belegten Flächen aus.
 */
export function stackBlocks(blocks, start, occupied = [], opts = {}) {
  const gap = opts.gap ?? PLACE_GAP;
  const taken = [...occupied];
  const out = [];
  let top = start.top;
  for (const b of blocks) {
    const pos = findFreeSpot({ left: start.left, top, width: b.width, height: b.height }, taken, opts);
    out.push(pos);
    const rect = { left: pos.left, top: pos.top, width: b.width, height: b.height };
    taken.push(rect);
    top = pos.top + b.height + gap;
  }
  return out;
}

/** Belegte Fläche von Stiftstrichen (je Strich ein Rechteck, Punkte in Seitenkoordinaten). */
export function strokeRects(strokes, pad = 2) {
  const out = [];
  for (const s of strokes || []) {
    const pts = s?.points;
    if (!Array.isArray(pts) || !pts.length) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minX)) continue;
    const r = (Number.isFinite(s.width) && s.width > 0 ? s.width : 2) + pad;
    out.push({ left: minX - r, top: minY - r, width: maxX - minX + 2 * r, height: maxY - minY + 2 * r });
  }
  return out;
}

// ---------- Hintergrund (Kennzeichnung über die data-id der Medienbox) ----------

export const MEDIABOX_PREFIX = 'kl-mediabox-';
export const BACKGROUND_PREFIX = 'kl-bg-';

export const isBackgroundDataId = (dataId) => String(dataId || '').startsWith(BACKGROUND_PREFIX);
export const isMediaBoxDataId = (dataId) => String(dataId || '').startsWith(MEDIABOX_PREFIX) || isBackgroundDataId(dataId);

/** data-id einer Medienbox mit/ohne Hintergrund-Kennzeichnung (die eindeutige Kennung bleibt). */
export function mediaBoxDataId(id, background = false) {
  const core = String(id || '').replace(/^kl-(?:mediabox|bg)-/, '');
  return `${background ? BACKGROUND_PREFIX : MEDIABOX_PREFIX}${core}`;
}

/**
 * Wie wird „Als Hintergrund festlegen/lösen“ umgesetzt?
 *  - 'none':     schon im gewünschten Zustand
 *  - 'retag':    neue (noch ungespeicherte) Box mit nur diesem Bild → nur data-id ändern
 *  - 'recreate': gespeicherte Box oder Bild in Textblock → Bild per replace '' entfernen und in neuer Box
 *                (kl-bg-… bzw. kl-mediabox-…) an gleicher Stelle anlegen; Position/data-id sind per Graph nicht änderbar
 *  - 'blocked':  Bild liegt direkt im body (Graph kann es nicht entfernen)
 */
export function backgroundTogglePlan({ dataId = '', isNewBox = false, onlyChild = false, inBody = false }, background) {
  if (inBody) return 'blocked';
  if (isMediaBoxDataId(dataId) && isBackgroundDataId(dataId) === !!background) return 'none';
  if (isNewBox && onlyChild && isMediaBoxDataId(dataId)) return 'retag';
  return 'recreate';
}

// ---------- Drehen ----------

/** Winkel auf 0/90/180/270 normalisieren. */
export function normalizeRotation(deg) {
  const r = Math.round((Number(deg) || 0) / 90) * 90;
  return ((r % 360) + 360) % 360;
}

/** Maße nach Drehung (90°/270° vertauschen Breite und Höhe). */
export function rotatedDimensions(width, height, deg) {
  const r = normalizeRotation(deg);
  return r === 90 || r === 270 ? { width: height, height: width } : { width, height };
}

/**
 * Canvas-Transformation zum Drehen eines Bildes w×h im Uhrzeigersinn:
 * ctx.translate(tx, ty); ctx.rotate(angle); ctx.drawImage(bild, 0, 0, w, h)
 */
export function rotationTransform(width, height, deg) {
  const r = normalizeRotation(deg);
  const dims = rotatedDimensions(width, height, r);
  const tx = r === 90 ? height : r === 180 ? width : 0;
  const ty = r === 180 ? height : r === 270 ? width : 0;
  return { ...dims, tx, ty, angle: (r * Math.PI) / 180, rotation: r };
}

/** Dreht einen Punkt (x,y) des Originalbildes w×h mit der Transformation aus rotationTransform. */
export function rotatePoint(x, y, width, height, deg) {
  const t = rotationTransform(width, height, deg);
  const c = Math.round(Math.cos(t.angle));
  const s = Math.round(Math.sin(t.angle));
  return { x: t.tx + c * x - s * y, y: t.ty + s * x + c * y };
}
