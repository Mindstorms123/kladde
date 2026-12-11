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
