// PDF-Ausdruck-Seitenmodus: Erkennung von PDF-Ausdruck-Bildern, Zuordnung überlappender und
// danebenstehender Inhalte sowie affine Koordinaten-Transformation je Blatt – rein funktional, Node-testbar.
//
// Die OneNote-Seite wird dabei nicht umgebaut: alle Elemente behalten ihre Seitenkoordinaten.
// Jedes PDF-Blatt wird ein eigenes Blatt im gewählten DIN-Format (proportional auf Blattgröße skaliert);
// überlappende Tinte/Texte werden mit demselben Maßstab und Versatz abgebildet, sodass sie exakt auf
// derselben Stelle des PDFs bleiben. Nicht überlappende Inhalte (z. B. Notizen rechts daneben) werden
// in Reihenfolge von oben nach unten sinnvoll auf eigene Blätter darunter verteilt.
import { normalizeLayout, sheetSizeMm, sheetSizePx, PX_PER_MM, MAX_SHEETS } from './formats.js';

const EXPLICIT_PRINTOUT_RE = /\.pdf\s*[–-]\s*seite\s+\d+/i;
const PAGE_OF_RE = /\b(?:seite|page)\s+\d+\s+(?:von|of)\s+\d+/i;

function isPageSized(img) {
  if (!img || !(img.width > 0) || !(img.height > 0)) return false;
  const aspect = img.width / img.height;
  return img.width >= 380 && img.height >= 280 && aspect >= 0.45 && aspect <= 1.85;
}

function isExplicitPrintout(img) {
  if (!img || img.isInkReplaced || img.isHtmlPreview) return false;
  if (!(img.width > 0) || !(img.height > 0)) return false;
  if (img.isPrintout) return true;
  const alt = String(img.alt || '');
  return EXPLICIT_PRINTOUT_RE.test(alt) || PAGE_OF_RE.test(alt);
}

/**
 * Erkennt PDF-Ausdruck-Bilder auf einer Seite (sowohl von Kladde eingefügte als auch OneNote-„Ausdrucke“).
 * Seiten ohne PDF-Ausdrucke liefern [] → bisheriges Verhalten (lückenlose Blätter) bleibt erhalten.
 * @param {Array<{left,top,width,height,alt?,isPrintout?,isInkReplaced?,isHtmlPreview?}>} images
 * @param {{ hasPdfAttachment?: boolean }} [opts]
 */
export function detectPdfPrintouts(images, { hasPdfAttachment = false } = {}) {
  const valid = (images || []).filter(
    (img) => img && !img.isInkReplaced && !img.isHtmlPreview && img.width > 0 && img.height > 0,
  );
  if (!valid.length) return [];

  const explicit = valid.filter(isExplicitPrintout);
  const picked = new Set(explicit);

  if (explicit.length > 0) {
    // Weitere blattgroße Bilder in derselben vertikalen Spalte mitnehmen (z. B. wenn OneNote alt weglässt)
    for (const cand of valid) {
      if (picked.has(cand) || !isPageSized(cand)) continue;
      const matchesColumn = explicit.some(
        (ref) => Math.abs(cand.width - ref.width) <= 80 && Math.abs(cand.left - ref.left) <= 120,
      );
      if (matchesColumn) picked.add(cand);
    }
  } else if (hasPdfAttachment) {
    for (const cand of valid) {
      if (cand.width >= 420 && cand.height >= 300) {
        const aspect = cand.width / cand.height;
        if (aspect >= 0.45 && aspect <= 1.85) picked.add(cand);
      }
    }
  } else {
    // OneNote-Ausdruck ohne <object>-Anhang: mindestens 2 blattgroße Bilder sauber untereinander
    const cands = valid.filter((img) => {
      const aspect = img.width / img.height;
      return img.width >= 400 && img.height >= 300 && aspect >= 0.45 && aspect <= 1.85;
    });
    for (const a of cands) {
      const stack = cands.filter((b) => Math.abs(b.width - a.width) <= 60 && Math.abs(b.left - a.left) <= 80);
      if (stack.length < 2) continue;
      const sorted = [...stack].sort((u, v) => u.top - v.top);
      let nonOverlapping = 1;
      let prevEnd = sorted[0].top + sorted[0].height;
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].top >= prevEnd - 12) {
          nonOverlapping++;
          prevEnd = Math.max(prevEnd, sorted[i].top + sorted[i].height);
        }
      }
      if (nonOverlapping >= 2) {
        for (const s of stack) picked.add(s);
      }
    }
  }

  return [...picked].sort((a, b) => a.top - b.top || a.left - b.left);
}

/** Geometrisches Begrenzungsrechteck eines Strichs (ohne übermäßiges Padding, damit Nachbarnotizen nicht streifen). */
export function rawStrokeBounds(stroke) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || !pts.length) return { left: 0, top: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return { left: 0, top: 0, width: 0, height: 0 };
  const r = (Number.isFinite(stroke.width) && stroke.width > 0 ? stroke.width : 2) / 2;
  return {
    left: minX - r,
    top: minY - r,
    width: Math.max(1, maxX - minX + 2 * r),
    height: Math.max(1, maxY - minY + 2 * r),
  };
}

/** Prüft, ob ein Inhalt (Strich oder Textblock) auf einem PDF-Blatt liegt (Mitte darin oder >= 25 % Überlappung). */
export function overlapWithPdf(itemBox, pdfBox) {
  if (!itemBox || !pdfBox || !(itemBox.width > 0) || !(itemBox.height > 0)) return { overlaps: false, area: 0 };
  const ix0 = Math.max(itemBox.left, pdfBox.left);
  const iy0 = Math.max(itemBox.top, pdfBox.top);
  const ix1 = Math.min(itemBox.left + itemBox.width, pdfBox.left + pdfBox.width);
  const iy1 = Math.min(itemBox.top + itemBox.height, pdfBox.top + pdfBox.height);
  if (ix1 <= ix0 || iy1 <= iy0) return { overlaps: false, area: 0 };
  const area = (ix1 - ix0) * (iy1 - iy0);
  const itemArea = Math.max(1, itemBox.width * itemBox.height);
  const cx = itemBox.left + itemBox.width / 2;
  const cy = itemBox.top + itemBox.height / 2;
  const centerIn = cx >= pdfBox.left && cx <= pdfBox.left + pdfBox.width
    && cy >= pdfBox.top && cy <= pdfBox.top + pdfBox.height;
  return { overlaps: centerIn || (area / itemArea >= 0.25), area };
}

/**
 * Gruppiert nicht auf PDFs liegende Inhalte (z. B. Notizen rechts daneben) in Reihenfolge von oben
 * nach unten sinnvoll auf Blätter der Größe sheetWidth × sheetHeight.
 * Jeder Gruppe entspricht genau eine affine Abbildung, sodass relative Abstände innerhalb eines Blatts
 * exakt erhalten bleiben und neue Tinte sauber in Seitenkoordinaten zurückgerechnet werden kann.
 */
export function groupOverflowItems(items, sheetWidth, sheetHeight, { pad = 32 } = {}) {
  const valid = (items || []).filter((it) => it?.box && it.box.width > 0 && it.box.height > 0);
  if (!valid.length) return [];

  const sorted = [...valid].sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);

  // 1. Vertikal überlappende oder unmittelbar zusammengehörende Elemente (z. B. i-Punkt, Bruch, Zeile)
  //    zu unteilbaren Zeilen/Blöcken zusammenfassen, damit nichts durch einen Seitenumbruch zerschnitten wird.
  const chunks = [];
  for (const it of sorted) {
    const b = it.box;
    const prev = chunks[chunks.length - 1];
    if (prev && b.top <= prev.maxY + 6) {
      prev.minX = Math.min(prev.minX, b.left);
      prev.minY = Math.min(prev.minY, b.top);
      prev.maxX = Math.max(prev.maxX, b.left + b.width);
      prev.maxY = Math.max(prev.maxY, b.top + b.height);
      prev.items.push(it);
    } else {
      chunks.push({
        minX: b.left,
        minY: b.top,
        maxX: b.left + b.width,
        maxY: b.top + b.height,
        items: [it],
      });
    }
  }

  // 2. Aufeinanderfolgende Blöcke auf Blätter verteilen
  const availW = Math.max(1, sheetWidth - 2 * pad);
  const availH = Math.max(1, sheetHeight - 2 * pad);
  const groups = [];
  let cur = null;

  for (const ch of chunks) {
    if (!cur) {
      cur = { minX: ch.minX, minY: ch.minY, maxX: ch.maxX, maxY: ch.maxY, items: [...ch.items] };
      continue;
    }
    const uMinX = Math.min(cur.minX, ch.minX);
    const uMinY = Math.min(cur.minY, ch.minY);
    const uMaxX = Math.max(cur.maxX, ch.maxX);
    const uMaxY = Math.max(cur.maxY, ch.maxY);
    const uBw = Math.max(1, uMaxX - uMinX);
    const uBh = Math.max(1, uMaxY - uMinY);
    const uScale = Math.min(1, availW / uBw);
    const gap = ch.minY - cur.maxY;

    if (uBh * uScale <= availH && (uScale >= 0.65 || uBw <= availW || gap <= 40)) {
      cur.minX = uMinX;
      cur.minY = uMinY;
      cur.maxX = uMaxX;
      cur.maxY = uMaxY;
      cur.items.push(...ch.items);
    } else {
      groups.push(cur);
      cur = { minX: ch.minX, minY: ch.minY, maxX: ch.maxX, maxY: ch.maxY, items: [...ch.items] };
    }
  }
  if (cur) groups.push(cur);

  return groups.map((g) => {
    const bw = Math.max(1, g.maxX - g.minX);
    const bh = Math.max(1, g.maxY - g.minY);
    const scale = Math.min(1, availW / bw, availH / bh);
    return {
      dx: g.minX,
      dy: g.minY,
      scale,
      offsetX: pad,
      offsetY: pad,
      items: g.items,
    };
  });
}

/**
 * Plant alle Blätter für eine Seite im Seitenmodus, wenn PDF-Ausdruck-Bilder vorhanden sind.
 * @param opts {
 *   layout, sheetCount,
 *   blocks: [{ left, top, width, height, kind?, alt?, isPrintout?, isInkReplaced?, isHtmlPreview?, isPdfAttachmentOnly?, pdfRect? }],
 *   strokes: [stroke],
 *   hasPdfAttachment?: boolean,
 * }
 * @returns {{ active: boolean, isPdfMode: boolean, width?: number, height?: number, contentSheetCount?: number, sheets: Array<object> }}
 */
export function planPdfSheets({ layout, blocks = [], strokes = [], hasPdfAttachment = false, sheetCount = null } = {}) {
  const l = normalizeLayout(layout);
  if (!l) return { active: false, isPdfMode: false, sheets: [] };

  const { width, height } = sheetSizePx(l.format, l.orientation);
  const mm = sheetSizeMm(l.format, l.orientation);
  const indexedBlocks = (blocks || []).map((b, idx) => ({ ...b, _idx: idx }));

  let pdfBlocks = indexedBlocks.filter((b) => b.kind === 'pdf' && b.width > 0 && b.height > 0);
  if (!pdfBlocks.length) {
    const imgBlocks = indexedBlocks.filter((b) => b.kind === 'image' || b.isPrintout || b.hasImage);
    const detected = detectPdfPrintouts(imgBlocks, { hasPdfAttachment });
    const detectedSet = new Set(detected);
    pdfBlocks = imgBlocks.filter((b) => detectedSet.has(b));
  }
  if (!pdfBlocks.length) {
    return { active: true, isPdfMode: false, width, height, sheets: [] };
  }

  const pdfSet = new Set(pdfBlocks.map((b) => b._idx));
  const sortedPdfs = [...pdfBlocks].sort((a, b) => {
    const ar = a.pdfRect || a;
    const br = b.pdfRect || b;
    return ar.top - br.top || ar.left - br.left;
  });

  const sheets = sortedPdfs.map((b, idx) => {
    const r = b.pdfRect || { left: b.left, top: b.top, width: b.width, height: b.height };
    const scale = Math.min(width / r.width, height / r.height);
    const offsetX = (width - r.width * scale) / 2;
    const offsetY = (height - r.height * scale) / 2;
    return {
      index: idx,
      kind: 'pdf',
      dx: r.left,
      dy: r.top,
      scale,
      offsetX,
      offsetY,
      width,
      height,
      pageWidthMm: mm.width,
      pageHeightMm: mm.height,
      pageWidthPx: mm.width * PX_PER_MM,
      pageHeightPx: mm.height * PX_PER_MM,
      format: l.format,
      orientation: l.orientation,
      pdfRect: r,
      blockIndices: [b._idx],
      strokeIndices: [],
    };
  });

  const overflowItems = [];
  const assignToPdf = (itemBox, onPdf, onOverflow) => {
    let bestIdx = -1;
    let bestArea = 0;
    for (let i = 0; i < sheets.length; i++) {
      const ov = overlapWithPdf(itemBox, sheets[i].pdfRect);
      if (ov.overlaps && ov.area > bestArea) {
        bestArea = ov.area;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) onPdf(bestIdx);
    else onOverflow();
  };

  for (const b of indexedBlocks) {
    if (pdfSet.has(b._idx)) continue;
    if (b.kind === 'title' || b.isPdfAttachmentOnly) continue;
    if (!(b.width > 0) || !(b.height > 0)) continue;
    assignToPdf(
      b,
      (i) => sheets[i].blockIndices.push(b._idx),
      () => overflowItems.push({ kind: 'block', index: b._idx, box: { left: b.left, top: b.top, width: b.width, height: b.height } }),
    );
  }

  for (let si = 0; si < (strokes || []).length; si++) {
    const s = strokes[si];
    const box = rawStrokeBounds(s);
    if (!(box.width > 0) || !(box.height > 0)) continue;
    assignToPdf(
      box,
      (i) => sheets[i].strokeIndices.push(si),
      () => overflowItems.push({ kind: 'stroke', index: si, box }),
    );
  }

  const overflowGroups = groupOverflowItems(overflowItems, width, height);
  for (const g of overflowGroups) {
    const idx = sheets.length;
    sheets.push({
      index: idx,
      kind: 'overflow',
      dx: g.dx,
      dy: g.dy,
      scale: g.scale,
      offsetX: g.offsetX,
      offsetY: g.offsetY,
      width,
      height,
      pageWidthMm: mm.width,
      pageHeightMm: mm.height,
      pageWidthPx: mm.width * PX_PER_MM,
      pageHeightPx: mm.height * PX_PER_MM,
      format: l.format,
      orientation: l.orientation,
      blockIndices: g.items.filter((it) => it.kind === 'block').map((it) => it.index),
      strokeIndices: g.items.filter((it) => it.kind === 'stroke').map((it) => it.index),
    });
  }

  const contentSheetCount = sheets.length;
  let maxBottom = 0;
  for (const b of indexedBlocks) {
    if (b.width > 0 && b.height > 0) maxBottom = Math.max(maxBottom, b.top + b.height);
  }
  for (const s of strokes || []) {
    const box = rawStrokeBounds(s);
    if (box.width > 0 && box.height > 0) maxBottom = Math.max(maxBottom, box.top + box.height);
  }

  const totalSheets = Math.min(MAX_SHEETS, Math.max(l.sheets, sheetCount || 0, contentSheetCount));
  for (let i = contentSheetCount; i < totalSheets; i++) {
    sheets.push({
      index: i,
      kind: 'extra',
      dx: 0,
      dy: Math.ceil(maxBottom) + 48 + (i - contentSheetCount) * height,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      width,
      height,
      pageWidthMm: mm.width,
      pageHeightMm: mm.height,
      pageWidthPx: mm.width * PX_PER_MM,
      pageHeightPx: mm.height * PX_PER_MM,
      format: l.format,
      orientation: l.orientation,
      blockIndices: [],
      strokeIndices: [],
    });
  }

  return {
    active: true,
    isPdfMode: true,
    format: l.format,
    orientation: l.orientation,
    width,
    height,
    pageWidthMm: mm.width,
    pageHeightMm: mm.height,
    contentSheetCount,
    sheets,
  };
}

/** Seitenkoordinate → Ansichtskoordinate auf dem angegebenen Blatt */
export function pagePointToView(pt, sheet) {
  return {
    x: sheet.offsetX + (pt.x - sheet.dx) * sheet.scale,
    y: sheet.index * sheet.height + sheet.offsetY + (pt.y - sheet.dy) * sheet.scale,
  };
}

/** Passendes Blatt zu einer Ansichtskoordinate y */
export function sheetAtViewY(sheets, y, sheetHeight) {
  if (!sheets?.length) return null;
  const h = sheetHeight || sheets[0].height || 1;
  const idx = Math.min(sheets.length - 1, Math.max(0, Math.floor(y / h)));
  return sheets[idx];
}

/** Ansichtskoordinate → Seitenkoordinate */
export function viewPointToPage(pt, sheets, sheetHeight) {
  const s = Array.isArray(sheets) ? sheetAtViewY(sheets, pt.y, sheetHeight) : sheets;
  if (!s) return { x: pt.x, y: pt.y };
  const h = sheetHeight || s.height;
  return {
    x: s.dx + (pt.x - s.offsetX) / s.scale,
    y: s.dy + (pt.y - s.index * h - s.offsetY) / s.scale,
  };
}

function transformShapeMeta(shape, mapPt, scaleFactor) {
  if (!shape || typeof shape !== 'object') return undefined;
  const out = { ...shape };
  if (out.start) out.start = { ...out.start, ...mapPt(out.start) };
  if (out.end) out.end = { ...out.end, ...mapPt(out.end) };
  if (out.center) out.center = { ...out.center, ...mapPt(out.center) };
  if (Array.isArray(out.vertices)) out.vertices = out.vertices.map((v) => ({ ...v, ...mapPt(v) }));
  if (Number.isFinite(out.cx) && Number.isFinite(out.cy)) {
    const mapped = mapPt({ x: out.cx, y: out.cy });
    out.cx = mapped.x;
    out.cy = mapped.y;
  }
  if (Number.isFinite(out.width)) out.width *= scaleFactor;
  if (Number.isFinite(out.height)) out.height *= scaleFactor;
  if (Number.isFinite(out.r)) out.r *= scaleFactor;
  if (Number.isFinite(out.rx)) out.rx *= scaleFactor;
  if (Number.isFinite(out.ry)) out.ry *= scaleFactor;
  return out;
}

/** Strich von Seitenkoordinaten in Ansichtskoordinaten (auf dem zugeordneten Blatt) abbilden */
export function strokeToView(stroke, sheet) {
  if (!sheet || !stroke) return stroke;
  const mapPt = (p) => pagePointToView(p, sheet);
  const out = {
    ...stroke,
    width: (Number.isFinite(stroke.width) ? stroke.width : 2) * sheet.scale,
    points: (stroke.points || []).map((p) => ({ ...p, ...mapPt(p) })),
  };
  if (stroke.shape !== undefined) out.shape = transformShapeMeta(stroke.shape, mapPt, sheet.scale);
  return out;
}

/** Strich von Ansichtskoordinaten zurück in Seitenkoordinaten rechnen */
export function strokeToPage(stroke, sheets, sheetHeight) {
  if (!sheets?.length || !stroke) return stroke;
  const pts = stroke.points || [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (Number.isFinite(p?.y)) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const midY = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;
  const sheet = sheetAtViewY(sheets, midY, sheetHeight);
  if (!sheet) return stroke;
  const mapPt = (p) => viewPointToPage(p, sheet, sheetHeight || sheet.height);
  const out = {
    ...stroke,
    width: (Number.isFinite(stroke.width) ? stroke.width : 2) / sheet.scale,
    points: pts.map((p) => ({ ...p, ...mapPt(p) })),
  };
  if (stroke.shape !== undefined) out.shape = transformShapeMeta(stroke.shape, mapPt, 1 / sheet.scale);
  return out;
}
