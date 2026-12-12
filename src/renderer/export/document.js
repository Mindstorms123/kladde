// Ausgabedokument für Drucken, PDF, PNG und HTML-Export – reines ES-Modul (Node-testbar).
//
// Eingabe ist ein „Schnappschuss“ der Seite (export/snapshot.js): Blöcke mit festen Seitenkoordinaten,
// Tintenstriche (Vektoren), Papier und Seitenmodus. Jede Ausgabeseite (Blatt bzw. Kachel aus planOutput)
// wird ein <section> in genau Papiergröße; darin liegt ein Ausschnitt der Seite („Welt“), verschoben und ggf.
// verkleinert. Nur Blöcke/Striche, die den Ausschnitt schneiden, werden je Seite eingefügt.
import { strokeOutline } from '../ink/render.js';
import { normalizePaper, paperSvgMarkup, PAPER_TOP, MARGIN_X } from '../paper/patterns.js';
import { intersects, SHEET_PAPER_TOP } from '../seiten/formats.js';

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;
const r3 = (n) => Math.round(n * 1000) / 1000;

/** SVG-Pfad (Umriss mit Druckbreite) eines Strichs, gerundet auf 0,1 px */
export function strokePathData(stroke) {
  const pts = strokeOutline(stroke);
  if (pts.length < 3) return '';
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += `L${r1(pts[i][0])} ${r1(pts[i][1])}`;
  return `${d}Z`;
}

/** Begrenzungsrechteck eines Strichs (für Schnitt mit Ausgabeseiten) */
export function strokeBox(stroke) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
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

/** Striche als ein SVG (Seitenkoordinaten); Textmarker unter Stift wie in Kladde */
export function inkSvg(strokes, { width, height } = {}) {
  const list = (strokes || []).filter((s) => s?.points?.length);
  if (!list.length) return '';
  const ordered = [...list.filter((s) => s.kind === 'highlighter'), ...list.filter((s) => s.kind !== 'highlighter')];
  const paths = ordered.map((s) => {
    const d = strokePathData(s);
    if (!d) return '';
    const def = s.kind === 'highlighter' ? 0.35 : 1;
    const o = Number.isFinite(s.opacity) ? Math.min(1, Math.max(0, s.opacity)) : def;
    return `<path d="${d}" fill="${escapeHtml(s.color || '#000000')}"${o < 1 ? ` fill-opacity="${r3(o)}"` : ''}/>`;
  }).join('');
  return `<svg class="kx-ink" xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width || 1)}" height="${Math.ceil(height || 1)}" aria-hidden="true">${paths}</svg>`;
}

/** Inhaltliche Grundformate (Auszug aus style.css – nur was Seiteninhalt betrifft) */
export const CONTENT_CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0}
.kx-sec{position:relative;overflow:hidden;background:#fff}
.kx-world{position:absolute;left:0;top:0;transform-origin:0 0;font-family:Calibri,Carlito,"Liberation Sans",Arial,sans-serif;font-size:11pt;line-height:1.35;color:#000}
.kx-block{position:absolute}
.kx-block p{margin:0}
.kx-block h1,.kx-block h2,.kx-block h3{margin:.3em 0}
.kx-block img{max-width:100%;height:auto}
.kx-block.kl-mediabox img{max-width:none;display:block;margin-top:8px}
.kx-block img[data-kl-printout]{display:block;margin:10px 0;border:1px solid #d9cfb8;background:#fff}
.kx-block table{border-collapse:collapse}
.kx-block td,.kx-block th{border:1px solid #a3a3a3;padding:2px 6px;vertical-align:top}
.kx-block [data-tag^="to-do"]{position:relative;padding-left:22px}
.kx-block [data-tag^="to-do"]::before{content:"";position:absolute;left:2px;top:.25em;width:12px;height:12px;border:1.5px solid #555;border-radius:2px;background:#fff}
.kx-block [data-tag="to-do:completed"]::before{background:#2f4f8f;border-color:#2f4f8f;box-shadow:inset 0 0 0 2px #fff}
.kx-block [data-tag="to-do:completed"]{color:#666}
.kx-anhang{display:inline-block;padding:1px 6px;border:1px solid #d9cfb8;border-radius:12px;font:12px system-ui,"Noto Sans",sans-serif}
.kx-titel{font-size:20pt;border-bottom:1px solid #d9cfb8;padding:2px 0;min-height:1.4em;white-space:pre-wrap}
.kx-datum{color:#6b6658;font-size:9pt;margin-top:4px;font-family:system-ui,"Cantarell","Noto Sans",sans-serif}
.kx-paper{position:absolute;pointer-events:none}
.kx-paper svg{display:block;width:100%;height:100%}
.kx-ink{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.kx-nr{position:absolute;right:8mm;bottom:5mm;font:9pt system-ui,"Noto Sans",sans-serif;color:#555}
`;

/**
 * @param snap Schnappschuss { title, blocks:[{left,top,width,height,html,bg}], strokes, paper, extent }
 * @param plan Ergebnis von planOutput ({ pages, mode })
 * @param opts {
 *   media: 'print' (Abmessungen in mm, @page je Format) | 'screen' (ganzzahlige px, untereinander),
 *   paper (Papiermuster zeichnen), pageNumbers, ink (Tinte zeichnen), content (Text/Bilder zeichnen),
 *   background: '#fff' | 'transparent', title (Dokumenttitel), csp (Content-Security-Policy oder '')
 * }
 * @returns {{ html: string, sections: Array<{y:number,width:number,height:number}> }} sections nur bei screen
 */
export function buildOutputHtml(snap, plan, opts = {}) {
  const {
    media = 'print', paper: withPaper = true, pageNumbers = false, ink = true, content = true, screenPreview = false,
    background = '#fff', title = snap?.title || 'Kladde', csp = "default-src 'none'; img-src kladde-res: data: blob: file:; style-src 'unsafe-inline'; font-src data: file:",
  } = opts;
  const paper = withPaper ? normalizePaper(snap?.paper) : null;
  const pages = plan?.pages || [];
  const sheetsMode = plan?.mode === 'sheets';
  const extent = snap?.extent || { width: 1, height: 1 };
  const sections = [];
  let y = 0;
  const parts = pages.map((p, i) => {
    const rect = { x: p.x, y: p.y, width: p.width, height: p.height };
    const w = media === 'print' ? `${r3(p.pageWidthMm ?? p.pageWidthPx / (96 / 25.4))}mm` : `${Math.round(p.pageWidthPx)}px`;
    const h = media === 'print' ? `${r3(p.pageHeightMm ?? p.pageHeightPx / (96 / 25.4))}mm` : `${Math.round(p.pageHeightPx)}px`;
    if (media !== 'print') {
      sections.push({ y, width: Math.round(p.pageWidthPx), height: Math.round(p.pageHeightPx) });
      y += Math.round(p.pageHeightPx);
    }
    const world = [];
    const blockSet = Array.isArray(p.blockIndices) ? new Set(p.blockIndices) : null;
    const strokeSet = Array.isArray(p.strokeIndices) ? new Set(p.strokeIndices) : null;
    const isMapped = !!p.sheetKind;
    // Papier: auf PDF-Blättern kein Linienmuster; auf Notizblättern im PDF-Modus blattfüllend unverkleinert;
    // im normalen Seitenmodus je Blatt in Seitenkoordinaten, sonst durchgehend über die ganze Seite
    let sheetPaperHtml = '';
    if (paper) {
      if (isMapped) {
        if (p.sheetKind !== 'pdf') {
          sheetPaperHtml = `<div class="kx-paper" style="left:0;top:0;width:${r1(p.pageWidthPx)}px;height:${r1(p.pageHeightPx)}px">${paperSvgMarkup(paper, { top: SHEET_PAPER_TOP, marginX: MARGIN_X, id: `kx-muster-${i}` })}</div>`;
        }
      } else if (sheetsMode) {
        world.push(`<div class="kx-paper" style="left:${r1(p.x)}px;top:${r1(p.y)}px;width:${r1(p.width)}px;height:${r1(p.height)}px">${paperSvgMarkup(paper, { top: i === 0 ? PAPER_TOP : SHEET_PAPER_TOP, marginX: MARGIN_X, id: `kx-muster-${i}` })}</div>`);
      } else {
        const ph = Math.max(extent.height, p.y + p.height);
        const pw = Math.max(extent.width, p.x + p.width);
        world.push(`<div class="kx-paper" style="left:0;top:0;width:${Math.ceil(pw)}px;height:${Math.ceil(ph)}px">${paperSvgMarkup(paper, { top: PAPER_TOP, marginX: MARGIN_X, id: `kx-muster-${i}` })}</div>`);
      }
    }
    if (content) {
      const blocks = blockSet
        ? (snap?.blocks || []).filter((_b, idx) => blockSet.has(idx))
        : (snap?.blocks || []).filter((b) => intersects(b, rect));
      for (const b of [...blocks.filter((x) => x.bg), ...blocks.filter((x) => !x.bg)]) {
        world.push(`<div class="kx-block${b.cls ? ` ${escapeHtml(b.cls)}` : ''}" style="left:${r1(b.left)}px;top:${r1(b.top)}px;width:${Math.ceil(b.width)}px">${b.html}</div>`);
      }
    }
    if (ink) {
      const strokes = strokeSet
        ? (snap?.strokes || []).filter((_s, idx) => strokeSet.has(idx))
        : (snap?.strokes || []).filter((s) => intersects(strokeBox(s), rect));
      const svg = inkSvg(strokes, { width: Math.max(extent.width, p.x + p.width), height: Math.max(extent.height, p.y + p.height) });
      if (svg) world.push(svg);
    }
    const k = r3(p.scale || 1);
    const ox = r1(p.offsetX || 0);
    const oy = r1(p.offsetY || 0);
    const pre = ox || oy ? `translate(${ox}px,${oy}px) ` : '';
    const transform = `${pre}${k !== 1 ? `scale(${k}) ` : ''}translate(${r1(-p.x)}px,${r1(-p.y)}px)`;
    const nr = pageNumbers ? `<div class="kx-nr">${i + 1} / ${pages.length}</div>` : '';
    return `<section class="kx-sec" style="width:${w};height:${h};background:${escapeHtml(background)}">${sheetPaperHtml}<div class="kx-world" style="width:${Math.ceil(Math.max(extent.width, p.x + p.width))}px;height:${Math.ceil(Math.max(extent.height, p.y + p.height))}px;transform:${transform}">${world.join('')}</div>${nr}</section>`;
  });

  let pageCss = '';
  if (media === 'print') {
    const first = pages[0];
    const size = first ? `${r3(first.pageWidthMm)}mm ${r3(first.pageHeightMm)}mm` : 'A4';
    // Höhe minimal kleiner als die Seite, damit Rundung keine leere Zusatzseite erzeugt
    pageCss = `@page{size:${size};margin:0}`
      + 'html,body{background:#fff}'
      + '.kx-sec{break-after:page;break-inside:avoid}.kx-sec:last-child{break-after:auto}'
      + '@media print{.kx-sec{margin:0}}'
      // Eigenständige HTML-Datei: am Bildschirm Blätter mit Abstand und Schatten
      + (screenPreview ? '@media screen{html,body{background:#e8e5dd}body{padding:16px}.kx-sec{margin:0 auto 16px;box-shadow:0 2px 10px rgba(0,0,0,.2)}}' : '');
  } else {
    pageCss = `html,body{background:${escapeHtml(background)};overflow:hidden}body{padding-bottom:100vh}::-webkit-scrollbar{display:none}`;
  }
  const head = `<meta charset="utf-8">${csp ? `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">` : ''}<meta name="generator" content="Kladde"><title>${escapeHtml(title)}</title><style>${CONTENT_CSS}${pageCss}</style>`;
  return { html: `<!DOCTYPE html><html lang="de"><head>${head}</head><body>${parts.join('\n')}</body></html>`, sections };
}
