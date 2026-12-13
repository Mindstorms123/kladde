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

/** Mindestgröße der offenen Editor-Blattfläche aus Text- und Strich-Boxen (Standard: 900 × 1200, +200/+600 Rand) */
export function pageContentSize(boxes, { minWidth = 900, minHeight = 1200, padRight = 200, padBottom = 600 } = {}) {
  let w = minWidth;
  let h = minHeight;
  for (const b of boxes || []) {
    if (!b || !(b.width > 0) || !(b.height > 0)) continue;
    w = Math.max(w, Math.ceil(b.left + b.width + padRight));
    h = Math.max(h, Math.ceil(b.top + b.height + padBottom));
  }
  return { w, h };
}

/** Begrenzungsrechteck eines Strichs (inkl. Strichbreite mit max. Druckfaktor, für Schnitt mit Ausgabeseiten) */
export function strokeBox(stroke) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const r = (stroke?.width || 2) * 1.75;
  for (const p of stroke?.points || []) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return { left: 0, top: 0, width: 0, height: 0 };
  return { left: minX - r, top: minY - r, width: maxX - minX + 2 * r, height: maxY - minY + 2 * r };
}

const TILE_BREAK_SEARCH_FRACTION = 0.30;
const TILE_BREAK_MIN_GAP = 2;
const TILE_BREAK_MIN_GOOD_GAP = 10;

/**
 * Sucht oberhalb der nominellen Seitengrenze `yStart + tileH` eine horizontale Lücke zwischen Blöcken/Strichen,
 * damit Zeilen und Striche beim Kacheln nicht halbiert werden. Bevorzugt die tiefste ausreichend große Lücke;
 * fällt auf den harten Schnitt zurück, falls keine Lücke im Suchfenster liegt.
 */
function findPageBreakY(yStart, tileH, scale, boxes, { searchFraction = TILE_BREAK_SEARCH_FRACTION } = {}) {
  const yNom = yStart + tileH;
  if (!boxes.length) return yNom;

  const k = scale > 0 ? scale : 1;
  const edgePad = Math.min(24, Math.max(4, 4 / k));
  const endPad = Math.min(16, Math.max(6, 6 / k));

  let crossesNom = false;
  let maxBottomAboveNom = -Infinity;
  let minTopBelowNom = Infinity;
  for (const b of boxes) {
    const top = b.top;
    const bottom = b.top + b.height;
    if (top < yNom && bottom > yNom) {
      crossesNom = true;
      break;
    }
    if (bottom <= yNom && bottom > maxBottomAboveNom) maxBottomAboveNom = bottom;
    if (top >= yNom && top < minTopBelowNom) minTopBelowNom = top;
  }

  if (!crossesNom && (minTopBelowNom - yNom) >= edgePad && (minTopBelowNom - maxBottomAboveNom) >= TILE_BREAK_MIN_GOOD_GAP) {
    return yNom;
  }

  const frac = Math.min(0.49, Math.max(0.05, searchFraction));
  const yMin = yStart + tileH * (1 - frac);
  const intervals = [];
  for (const b of boxes) {
    const s = Math.max(yMin, b.top);
    const e = Math.min(yNom, b.top + b.height);
    if (e > s) intervals.push([s, e]);
  }
  if (!intervals.length) return Math.max(yMin, yNom - endPad);

  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const gaps = [];
  let cursor = yMin;
  for (const [s, e] of intervals) {
    if (s > cursor) gaps.push({ start: cursor, end: s, size: s - cursor });
    if (e > cursor) cursor = e;
  }
  if (yNom > cursor) gaps.push({ start: cursor, end: yNom, size: yNom - cursor });

  const valid = gaps.filter((g) => g.size >= TILE_BREAK_MIN_GAP);
  if (!valid.length) return yNom;

  const good = valid.filter((g) => g.size >= TILE_BREAK_MIN_GOOD_GAP);
  const chosen = good.length
    ? good.reduce((best, g) => (g.end > best.end || (g.end === best.end && g.size > best.size) ? g : best))
    : valid.reduce((best, g) => (g.size > best.size || (g.size === best.size && g.end > best.end) ? g : best));

  return Math.max((chosen.start + chosen.end) / 2, chosen.end - endPad);
}

/**
 * Ausgabeseiten berechnen.
 * @param mode 'sheets' (Blätter des Seitenmodus) | 'tiles' (auf DIN-Format aufteilen) | 'single' (eine große Seite)
 * @param opts {
 *   layout, sheetCount (sheets),
 *   extent {width,height} (Inhaltsgröße ab 0/0; tiles/single),
 *   format, orientation, fitWidth (tiles),
 *   blocks, strokes, boxes (optional: für intelligente Seitenumbrüche in tiles und PDF-Blätter in sheets),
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
  const tileBoxes = [
    ...(opts.boxes || []),
    ...(opts.blocks || []),
    ...(opts.strokes || []).map(strokeBox),
  ].filter((b) => b && Number.isFinite(b.top) && Number.isFinite(b.height) && b.width > 0 && b.height > 0);

  const pages = [];
  let rows = 0;
  if (!tileBoxes.length) {
    rows = Math.max(1, Math.ceil(extent.height / tileH - 1e-6));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        pages.push({
          x: c * tileW, y: r * tileH, width: tileW, height: tileH, scale,
          pageWidthMm: mm.width, pageHeightMm: mm.height, pageWidthPx: pw, pageHeightPx: ph,
          format, orientation, row: r, col: c,
        });
      }
    }
  } else {
    let yStart = 0;
    while (rows === 0 || yStart < extent.height - 1e-6) {
      const isLast = yStart + tileH >= extent.height - 1e-6;
      const yEnd = isLast ? Math.max(yStart + tileH, extent.height) : findPageBreakY(yStart, tileH, scale, tileBoxes, opts);
      const rowH = Math.max(1, yEnd - yStart);
      for (let c = 0; c < cols; c++) {
        pages.push({
          x: c * tileW, y: yStart, width: tileW, height: rowH, scale,
          pageWidthMm: mm.width, pageHeightMm: mm.height, pageWidthPx: pw, pageHeightPx: ph,
          format, orientation, row: rows, col: c,
        });
      }
      rows++;
      if (isLast) break;
      yStart = yEnd;
    }
  }
  return { mode: 'tiles', pages, rows, cols };
}

/** Rechtecke schneiden sich? (halboffen: Berührung zählt nicht) */
export function intersects(a, b) {
  return a.left < b.x + b.width && a.left + a.width > b.x && a.top < b.y + b.height && a.top + a.height > b.y;
}
