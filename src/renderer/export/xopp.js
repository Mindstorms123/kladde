// Xournal++-Export (.xopp = gzip-komprimiertes XML) – reines ES-Modul (Node-testbar), gzip macht der Hauptprozess.
//
// Format geprüft an xournalpp/src/core/control/xojfile (SaveHandler/XmlParser/LoadHandler) und Xournal++ 1.3.8:
// - <xournal creator fileversion="4">, <page width height> in pt (1 CSS-px = 0,75 pt)
// - <background type="solid" color="#RRGGBBAA" style="plain|ruled|lined|graph|dotted|staves|isograph"/>
// - <background type="pdf" domain="absolute" filename="<Name>.pdf" pageno="N"/>: Xournal++ 1.3.x löst einen
//   relativen Dateinamen bei domain="absolute" relativ zum Ordner der .xopp-Datei auf (Ordnerexport: <Name>/<Name>.xopp
//   + <Name>/<Name>.pdf, bleibt beim Verschieben des Ordners intakt). domain="attach" sucht "<Pfad der .xopp>.<filename>".
//   Nur die erste PDF-Seite trägt domain/filename, wie Xournal++ selbst schreibt; pageno ist 1-basiert.
// - <stroke tool="pen|highlighter" color width="w p1 … p(n-1)">x0 y0 x1 y1 …</stroke>: erste Zahl = Nennbreite,
//   danach je Punkt außer dem letzten die tatsächliche Breite (Xournal++ speichert Breiten, nicht Druck).
// - <image left top right bottom>Base64-PNG</image>
// Text wird NICHT als <text> exportiert: OneNote-HTML (Formatierung, Listen, Tabellen, Code) lässt sich nicht
// verlustfrei abbilden. Text/Bilder/Code kommen stattdessen als PDF-Hintergrund oder als gerenderte Bilder.
import { strokeHalfWidth } from '../ink/render.js';
import { normalizePaper, patternInfo } from '../paper/patterns.js';
import { PT_PER_PX } from '../seiten/formats.js';

const f2 = (n) => {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? '0' : String(v);
};
const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** Papiermuster → Xournal++-Hintergrundstil */
export function paperToXoppStyle(paper) {
  const p = normalizePaper(paper);
  if (!p) return 'plain';
  const kind = patternInfo(p.pattern).kind;
  switch (kind) {
    case 'lines': return p.margin ? 'lined' : 'ruled';
    case 'grid': return 'graph';
    case 'dots': return 'dotted';
    case 'staff': return 'staves';
    case 'iso': return 'isograph';
    default: return 'plain';
  }
}

/** '#rgb'/'#rrggbb' + Deckkraft → '#rrggbbaa' (Kleinbuchstaben wie Xournal++) */
export function xoppColor(color, opacity = 1) {
  let hex = String(color || '#000000').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(hex)) hex = hex.split('').map((c) => c + c).join('');
  if (/^[0-9a-f]{8}$/.test(hex)) hex = hex.slice(0, 6);
  if (!/^[0-9a-f]{6}$/.test(hex)) hex = '000000';
  const a = Math.round(Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1)) * 255);
  return `#${hex}${a.toString(16).padStart(2, '0')}`;
}

/**
 * Strich → <stroke>. Koordinaten: Seiten-px → Ausgabeseite: ((x − dx)·scale + offsetX)·ptPerPx.
 * @param t { dx, dy, scale (Seiten-px → Ausgabe-px), offsetX, offsetY, ptPerPx }
 */
export function strokeToXopp(stroke, { dx = 0, dy = 0, scale = 1, offsetX = 0, offsetY = 0, ptPerPx = PT_PER_PX } = {}) {
  let pts = (stroke?.points || []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
  if (!pts.length) return '';
  if (pts.length === 1) pts = [pts[0], { ...pts[0], x: pts[0].x + 0.01 }];
  const k = scale * ptPerPx;
  const ox = offsetX * ptPerPx;
  const oy = offsetY * ptPerPx;
  const hl = stroke.kind === 'highlighter';
  const nominal = (Number.isFinite(stroke.width) && stroke.width > 0 ? stroke.width : 2) * k;
  const coords = pts.map((p) => `${f2((p.x - dx) * k + ox)} ${f2((p.y - dy) * k + oy)}`).join(' ');
  const opacity = Number.isFinite(stroke.opacity) ? stroke.opacity : (hl ? 0.35 : 1);
  let width;
  if (hl) {
    width = f2(nominal);
  } else {
    // Breite je Segment aus dem Druck (wie Kladde zeichnet: Durchmesser = 2·strokeHalfWidth)
    const ws = pts.slice(0, -1).map((p) => f2(Math.max(0.05, 2 * strokeHalfWidth(stroke, p.p) * k)));
    width = [f2(nominal), ...ws].join(' ');
  }
  return `<stroke tool="${hl ? 'highlighter' : 'pen'}" color="${xoppColor(stroke.color, opacity)}" width="${width}" capStyle="round">${coords}</stroke>`;
}

/**
 * Komplettes XML.
 * @param doc { title, pages: [{ width, height (pt), background: {type:'solid', style, color} | {type:'pdf', pageno, filename, domain},
 *   images: [{left, top, right, bottom (pt), base64}], strokes: [stroke], transform: {dx, dy, scale, ptPerPx} }] }
 */
export function buildXoppXml({ title = 'Kladde', creator = 'Kladde', pages = [] } = {}) {
  const out = [
    '<?xml version="1.0" standalone="no"?>',
    `<xournal creator="${xmlEsc(creator)}" fileversion="4">`,
    `<title>${xmlEsc(title)}</title>`,
  ];
  let pdfAnnounced = false;
  for (const p of pages) {
    out.push(`<page width="${f2(p.width)}" height="${f2(p.height)}">`);
    const bg = p.background || { type: 'solid' };
    if (bg.type === 'pdf') {
      const head = pdfAnnounced ? '' : ` domain="${xmlEsc(bg.domain || 'attach')}" filename="${xmlEsc(bg.filename || 'bg.pdf')}"`;
      pdfAnnounced = true;
      out.push(`<background type="pdf"${head} pageno="${Math.max(1, Math.floor(bg.pageno || 1))}"/>`);
    } else {
      out.push(`<background type="solid" color="${xmlEsc(bg.color || '#ffffffff')}" style="${xmlEsc(bg.style || 'plain')}"/>`);
    }
    out.push('<layer>');
    for (const img of p.images || []) {
      out.push(`<image left="${f2(img.left)}" top="${f2(img.top)}" right="${f2(img.right)}" bottom="${f2(img.bottom)}">${img.base64}</image>`);
    }
    const ordered = [...(p.strokes || []).filter((s) => s.kind === 'highlighter'), ...(p.strokes || []).filter((s) => s.kind !== 'highlighter')];
    for (const s of ordered) {
      const x = strokeToXopp(s, p.transform);
      if (x) out.push(x);
    }
    out.push('</layer>');
    out.push('</page>');
  }
  out.push('</xournal>');
  return out.join('\n');
}
