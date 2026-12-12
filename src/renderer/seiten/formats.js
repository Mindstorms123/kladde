// Seitenmodus: DIN-Formate, Blätter und Aufteilung – reines ES-Modul ohne DOM, in Node testbar.
//
// Koordinatenmodell: OneNote kennt nur eine endlose Seite mit absoluten CSS-Pixeln (96 dpi). Kladde legt im
// Seitenmodus ohne PDF-Ausdrucke die Blätter lückenlos untereinander auf diese Fläche (y ∈ [i·H, (i+1)·H)).
// Bei Seiten mit PDF-Ausdrucken (pdf-sheets.js) bildet jedes Blatt einen eigenen transformierten Ausschnitt.
import { planPdfSheets } from './pdf-sheets.js';

/** CSS-Pixel je Millimeter (96 dpi, wie OneNote-HTML) */
export const PX_PER_MM = 96 / 25.4;
/** PDF/Xournal++-Punkte je CSS-Pixel (72/96) */
export const PT_PER_PX = 0.75;

/** DIN-A-Reihe (ISO 216), Hochformat in mm */
export const DIN_A = {
  A0: [841, 1189],
  A1: [594, 841],
  A2: [420, 594],
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  A6: [105, 148],
};
export const FORMATS = Object.keys(DIN_A);
export const DEFAULT_LAYOUT = Object.freeze({ format: 'A4', orientation: 'portrait', sheets: 1 });
export const MAX_SHEETS = 500;
/** Papiermuster auf Folgeblättern beginnt 15 mm unter der Blattkante (Blatt 1: unter dem Titel wie bisher) */
export const SHEET_PAPER_TOP = Math.round(15 * PX_PER_MM);

/** Blattgröße in mm ({width,height}) – quer vertauscht Breite und Höhe */
export function sheetSizeMm(format = 'A4', orientation = 'portrait') {
  const [w, h] = DIN_A[format] || DIN_A.A4;
  return orientation === 'landscape' ? { width: h, height: w } : { width: w, height: h };
}

/** Blattgröße in ganzen CSS-Pixeln (A4 hoch = 794 × 1123) */
export function sheetSizePx(format = 'A4', orientation = 'portrait') {
  const mm = sheetSizeMm(format, orientation);
  return { width: Math.round(mm.width * PX_PER_MM), height: Math.round(mm.height * PX_PER_MM) };
}

/**
 * Seitenmodus-Einstellung prüfen und vereinheitlichen.
 * @returns {{format:string,orientation:'portrait'|'landscape',sheets:number}|null} null = Seitenmodus aus
 */
export function normalizeLayout(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const format = typeof raw.format === 'string' && DIN_A[raw.format.toUpperCase()] ? raw.format.toUpperCase() : null;
  if (!format) return null;
  const orientation = raw.orientation === 'landscape' ? 'landscape' : 'portrait';
  const n = Math.floor(Number(raw.sheets));
  const sheets = Number.isFinite(n) ? Math.min(MAX_SHEETS, Math.max(1, n)) : 1;
  return { format, orientation, sheets };
}

/** Gleiche Einstellung? (null/ungültig gelten als gleich) */
export function sameLayout(a, b) {
  const x = normalizeLayout(a);
  const y = normalizeLayout(b);
  if (!x || !y) return !x && !y;
  return x.format === y.format && x.orientation === y.orientation && x.sheets === y.sheets;
}

/** „A4 hoch · 3 Blätter“ */
export function layoutLabel(layout, sheets = null) {
  const l = normalizeLayout(layout);
  if (!l) return 'Endlose Seite';
  const n = sheets ?? l.sheets;
  return `${l.format} ${l.orientation === 'landscape' ? 'quer' : 'hoch'} · ${n} ${n === 1 ? 'Blatt' : 'Blätter'}`;
}

/** Rechtecke der Blätter in Seitenkoordinaten (lückenlos untereinander) */
export function sheetRects(layout, count = null) {
  const l = normalizeLayout(layout);
  if (!l) return [];
  const { width, height } = sheetSizePx(l.format, l.orientation);
  const n = count ?? l.sheets;
  return Array.from({ length: n }, (_, i) => ({ index: i, x: 0, y: i * height, width, height }));
}

/** Blattnummer (0-basiert) zu einer y-Koordinate */
export function sheetIndexAt(layout, y) {
  const l = normalizeLayout(layout);
  if (!l) return -1;
  const { height } = sheetSizePx(l.format, l.orientation);
  return Math.max(0, Math.floor(y / height));
}

/** Wie viele Blätter braucht Inhalt bis `bottom` (mindestens die eingestellte Zahl)? */
export function sheetsForContent(layout, bottom) {
  const l = normalizeLayout(layout);
  if (!l) return 0;
  const { height } = sheetSizePx(l.format, l.orientation);
  const need = bottom > 0 ? Math.ceil((bottom - 0.5) / height) : 1;
  return Math.min(MAX_SHEETS, Math.max(l.sheets, need));
}

/**
 * Inhalt, der über eine Blattgrenze ragt oder rechts über das Blatt hinausgeht.
 * @param boxes [{left, top, width, height, ...}] in Seitenkoordinaten
 * @returns [{box, kind:'cross'|'outside', sheet}] (ein Eintrag je Box und Art)
 */
export function contentIssues(layout, boxes, tolerance = 1) {
  const l = normalizeLayout(layout);
  if (!l) return [];
  const { width, height } = sheetSizePx(l.format, l.orientation);
  const out = [];
  for (const box of boxes || []) {
    if (!box || !(box.width > 0) || !(box.height > 0)) continue;
    const top = box.top;
    const bottom = box.top + box.height;
    const first = Math.floor((top + tolerance) / height);
    const last = Math.floor((bottom - tolerance) / height);
    if (last > first) out.push({ box, kind: 'cross', sheet: first, y: (first + 1) * height });
    if (box.left + box.width > width + tolerance || box.left < -tolerance) out.push({ box, kind: 'outside', sheet: Math.max(0, first) });
  }
  return out;
}

/** Ist das Blatt `index` leer (keine Box schneidet es)? */
export function sheetIsEmpty(layout, index, boxes) {
  const r = sheetRects(layout, index + 1)[index];
  if (!r) return true;
  return !(boxes || []).some((b) => b && b.width > 0 && b.height > 0
    && b.top < r.y + r.height && b.top + b.height > r.y);
}

/** Umgebendes Rechteck aller Boxen (ab 0/0, d. h. Seitenursprung bleibt erhalten) */
export function contentExtent(boxes, { minWidth = 0, minHeight = 0, margin = 0 } = {}) {
  let right = minWidth;
  let bottom = minHeight;
  for (const b of boxes || []) {
    if (!b || !(b.width > 0) || !(b.height > 0)) continue;
    right = Math.max(right, b.left + b.width + margin);
    bottom = Math.max(bottom, b.top + b.height + margin);
  }
  return { width: Math.ceil(right), height: Math.ceil(bottom) };
}

/**
 * Ausgabeseiten berechnen.
 * @param mode 'sheets' (Blätter des Seitenmodus) | 'tiles' (auf DIN-Format aufteilen) | 'single' (eine große Seite)
 * @param opts {
 *   layout, sheetCount (sheets),
 *   extent {width,height} (Inhaltsgröße ab 0/0; tiles/single),
 *   format, orientation, fitWidth (tiles),
 *   maxPx (single: größte Seitenkante in px, sonst Rückfall auf tiles)
 * }
 * @returns {{pages: Array<{x,y,width,height,scale,pageWidthMm?,pageHeightMm?,pageWidthPx,pageHeightPx}>, mode, fallback?:string}}
 *   x/y/width/height: Ausschnitt in Seitenkoordinaten; scale: Seiten-px → Ausgabe-px;
 *   pageWidthPx/pageHeightPx: Größe der Ausgabeseite in CSS-px (bei DIN exakt aus mm, also nicht ganzzahlig)
 */
export function planOutput(mode, opts = {}) {
  if (mode === 'sheets') {
    const l = normalizeLayout(opts.layout);
    if (!l) return planOutput('tiles', opts);
    const mm = sheetSizeMm(l.format, l.orientation);
    const pw = mm.width * PX_PER_MM;
    const ph = mm.height * PX_PER_MM;
    if (opts.blocks?.length) {
      const pdfPlan = planPdfSheets({
        layout: l,
        blocks: opts.blocks,
        strokes: opts.strokes || [],
        hasPdfAttachment: !!opts.hasPdfAttachment,
        sheetCount: opts.sheetCount ?? l.sheets,
      });
      if (pdfPlan.isPdfMode) {
        const fitRatio = Math.min(pw / pdfPlan.width, ph / pdfPlan.height);
        return {
          mode,
          isPdfMode: true,
          pages: pdfPlan.sheets.map((s) => {
            const outScale = s.kind === 'pdf' && s.pdfRect
              ? Math.min(pw / s.pdfRect.width, ph / s.pdfRect.height)
              : s.scale * fitRatio;
            const outOffsetX = s.kind === 'pdf' && s.pdfRect
              ? (pw - s.pdfRect.width * outScale) / 2
              : s.offsetX * fitRatio;
            const outOffsetY = s.kind === 'pdf' && s.pdfRect
              ? (ph - s.pdfRect.height * outScale) / 2
              : s.offsetY * fitRatio;
            return {
              x: s.dx,
              y: s.dy,
              width: pw / outScale,
              height: ph / outScale,
              scale: outScale,
              offsetX: outOffsetX,
              offsetY: outOffsetY,
              pageWidthMm: mm.width,
              pageHeightMm: mm.height,
              pageWidthPx: pw,
              pageHeightPx: ph,
              format: l.format,
              orientation: l.orientation,
              sheetKind: s.kind,
              blockIndices: s.blockIndices,
              strokeIndices: s.strokeIndices,
            };
          }),
        };
      }
    }
    const rects = sheetRects(l, opts.sheetCount ?? l.sheets);
    return {
      mode,
      pages: rects.map((r) => ({
        x: r.x, y: r.y, width: r.width, height: r.height,
        scale: Math.min(pw / r.width, ph / r.height),
        pageWidthMm: mm.width, pageHeightMm: mm.height, pageWidthPx: pw, pageHeightPx: ph,
        format: l.format, orientation: l.orientation,
      })),
    };
  }
  const extent = {
    width: Math.max(1, Math.ceil(opts.extent?.width || 1)),
    height: Math.max(1, Math.ceil(opts.extent?.height || 1)),
  };
  if (mode === 'single') {
    const maxPx = opts.maxPx ?? Infinity;
    if (extent.width > maxPx || extent.height > maxPx) {
      const res = planOutput('tiles', { ...opts, format: opts.format || 'A4', fitWidth: true });
      return { ...res, fallback: 'too-large' };
    }
    return {
      mode,
      pages: [{ x: 0, y: 0, width: extent.width, height: extent.height, scale: 1, pageWidthPx: extent.width, pageHeightPx: extent.height,
        pageWidthMm: extent.width / PX_PER_MM, pageHeightMm: extent.height / PX_PER_MM }],
    };
  }
  // tiles
  const format = DIN_A[opts.format] ? opts.format : 'A4';
  const orientation = opts.orientation === 'landscape' ? 'landscape' : 'portrait';
  const mm = sheetSizeMm(format, orientation);
  const pw = mm.width * PX_PER_MM;
  const ph = mm.height * PX_PER_MM;
  // Auf Breite skalieren: nur verkleinern (größer ziehen würde Text unnatürlich aufblähen)
  const scale = opts.fitWidth ? Math.min(1, pw / extent.width) : 1;
  const tileW = pw / scale;
  const tileH = ph / scale;
  const cols = opts.fitWidth ? 1 : Math.max(1, Math.ceil(extent.width / tileW - 1e-6));
  const rows = Math.max(1, Math.ceil(extent.height / tileH - 1e-6));
  const pages = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pages.push({
        x: c * tileW, y: r * tileH, width: tileW, height: tileH, scale,
        pageWidthMm: mm.width, pageHeightMm: mm.height, pageWidthPx: pw, pageHeightPx: ph,
        format, orientation, row: r, col: c,
      });
    }
  }
  return { mode: 'tiles', pages, rows, cols };
}

/** Rechtecke schneiden sich? (halboffen: Berührung zählt nicht) */
export function intersects(a, b) {
  return a.left < b.x + b.width && a.left + a.width > b.x && a.top < b.y + b.height && a.top + a.height > b.y;
}
