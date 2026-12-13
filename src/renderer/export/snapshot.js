// Schnappschuss der offenen Seite für Drucken/Exportieren: jeder sichtbare Container mit seiner
// tatsächlichen Lage (Seitenkoordinaten, gemessen im DOM), gesäubertes HTML ohne Kladde-Bedienelemente,
// Tintenstriche (OneNote-InkML + Kladde-Vektoren), Papier und Seitenmodus.
import { escapeHtml, strokeBox } from './document.js';
import { contentExtent } from '../seiten/formats.js';
import { detectPdfPrintouts } from '../seiten/pdf-sheets.js';
import { effectivePageZoom } from '../zoom-logic.js';

const KEEP_CLASSES = new Set(['kl-mediabox', 'kl-bg']);
const HTML_PREVIEW_PREFIX = 'kl-htmlimg-';

/** Element klonen und für die Ausgabe säubern (Bilder behalten ihre angezeigte Adresse) */
function cleanClone(el) {
  const c = el.cloneNode(true);
  const walk = (n) => {
    for (const child of [...n.children]) {
      if (child.classList.contains('kl-attachment')) {
        // Anhang-Chip → schlichte Beschriftung
        const span = document.createElement('span');
        span.className = 'kx-anhang';
        span.textContent = `📎 ${child.getAttribute('data-kl-name') || 'Anhang'}`;
        child.replaceWith(span);
        continue;
      }
      // Eingebettete HTML-Datei: live läuft sie im iframe (Bedienelement); ausgegeben wird ihr
      // Vorschaubild – dasselbe, das OneNote zeigt
      if (child.tagName === 'IMG' && (child.getAttribute('data-id') || '').startsWith(HTML_PREVIEW_PREFIX)) {
        child.removeAttribute('data-kl-hidden');
        if (!child.getAttribute('src')) child.remove();
        continue;
      }
      if (child.hasAttribute('data-kladde-ui') || child.hasAttribute('data-kl-hidden')
        || child.classList.contains('kl-ink-replaced') || child.tagName === 'OBJECT') {
        child.remove();
        continue;
      }
      walk(child);
    }
    n.removeAttribute('contenteditable');
    n.removeAttribute('draggable');
    if (n.classList?.length) {
      for (const cls of [...n.classList]) if (cls.startsWith('kl-') && !KEEP_CLASSES.has(cls)) n.classList.remove(cls);
      if (!n.classList.length) n.removeAttribute('class');
    }
    if (n.tagName === 'A') { n.removeAttribute('target'); n.removeAttribute('rel'); }
  };
  walk(c);
  return c;
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

const RES_PREFIX = 'kladde-res://r/';

/**
 * Bilder als data:-Adressen einbetten. blob:-Adressen (neue, ungespeicherte Bilder und Vorschaubilder)
 * immer – das Ausgabefenster kann sie nicht laden; kladde-res:// nur für die eigenständige HTML-Datei.
 */
async function inlineImages(root, cache, api, { resources = false } = {}) {
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    img.removeAttribute('data-fullres-src');
    img.removeAttribute('data-kl-orig-fullres-src');
    img.removeAttribute('data-kl-orig-src');
    if (!src || src.startsWith('data:')) continue;
    if (!resources && !src.startsWith('blob:')) continue;
    try {
      if (!cache.has(src)) {
        const load = src.startsWith(RES_PREFIX)
          ? api.export.resource(decodeURIComponent(src.slice(RES_PREFIX.length))).then((r) => new Blob([r.data], { type: r.type }))
          : fetch(src).then((r) => r.blob());
        cache.set(src, load.then(blobToDataUrl));
      }
      img.setAttribute('src', await cache.get(src));
    } catch {
      img.removeAttribute('src');
    }
  }
}

function isPdfAttachmentOnlyEl(el) {
  const clone = cleanClone(el);
  if (clone.querySelector('img, table, svg')) return false;
  const pdfChips = [...clone.querySelectorAll('.kx-anhang')].filter((s) => /\.pdf$/i.test(s.textContent || ''));
  if (!pdfChips.length) return false;
  for (const s of pdfChips) s.remove();
  return !clone.textContent.trim();
}

function hasOtherVisibleContent(container, pdfImg) {
  const clone = cleanClone(container);
  for (const img of clone.querySelectorAll('img')) {
    if (img.getAttribute('src') === pdfImg.getAttribute('src') && img.getAttribute('alt') === pdfImg.getAttribute('alt')) {
      img.remove();
      break;
    }
  }
  for (const s of [...clone.querySelectorAll('.kx-anhang')]) {
    if (/\.pdf$/i.test(s.textContent || '')) s.remove();
  }
  return !!clone.textContent.trim() || !!clone.querySelector('img, table, svg');
}

/**
 * @param view PageView
 * @param opts { inline: Bilder als data:-URLs einbetten (braucht api = window.kladde-Brücke) }
 */
export async function captureSnapshot(view, { inline = false, api = null } = {}) {
  const page = view.page;
  if (!page) throw new Error('Keine Seite geöffnet');
  const cache = new Map();
  const blocks = [];
  let title = '';
  let hasPdfAttachment = false;

  view.seiten?.suspendMapping?.(true);
  try {
    const pr = page.getBoundingClientRect();
    const z = effectivePageZoom(page, view.zoom || 1);
    const r3 = (n) => Math.round(n * 1000) / 1000;
    const rel = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r3((r.left - pr.left) / z), top: r3((r.top - pr.top) / z), width: r3(r.width / z), height: r3(r.height / z) };
    };

    // Titel und Datum wie in Kladde
    const titleBox = view.titleInput?.parentElement;
    title = view.titleInput?.value.trim() || '';
    if (titleBox) {
      const r = rel(titleBox);
      const date = titleBox.querySelector('.kl-date')?.textContent || '';
      blocks.push({ ...r, html: `<div class="kx-titel">${escapeHtml(title)}</div>${date ? `<div class="kx-datum">${escapeHtml(date)}</div>` : ''}`, bg: false, kind: 'title' });
    }

    hasPdfAttachment = !!view.contentEl?.querySelector('object[type="application/pdf"], object[data-attachment$=".pdf" i]');
    const imgDescs = [];
    for (const img of view.contentEl?.querySelectorAll('img') || []) {
      if (img.closest('[data-kladde-ui], [data-kl-hidden], .kl-inkdata')) continue;
      const r = rel(img);
      if (!r.width || !r.height) continue;
      imgDescs.push({
        imgEl: img,
        ...r,
        alt: img.getAttribute('alt') || '',
        isPrintout: img.hasAttribute('data-kl-printout'),
        isInkReplaced: img.classList.contains('kl-ink-replaced'),
        isHtmlPreview: (img.getAttribute('data-id') || '').startsWith(HTML_PREVIEW_PREFIX),
      });
    }
    const pdfImgSet = new Set(detectPdfPrintouts(imgDescs, { hasPdfAttachment }).map((d) => d.imgEl));

    const pushBlock = async (el, { bg = false, cls = '', kind = 'block', pdfRect = null, isPdfAttachmentOnly = false } = {}) => {
      const r = rel(el);
      if (!r.width || !r.height) return;
      const clone = cleanClone(el);
      if (!clone.textContent.trim() && !clone.querySelector('img, table, svg')) return;
      await inlineImages(clone, cache, api, { resources: inline });
      clone.style.position = 'static';
      clone.style.left = clone.style.top = '';
      clone.style.margin = '0';
      clone.style.width = `${Math.ceil(r.width)}px`;
      clone.style.maxWidth = 'none';
      blocks.push({ ...r, html: clone.outerHTML, bg, cls, kind, pdfRect, isPdfAttachmentOnly });
    };

    for (const el of view.contentEl?.children || []) {
      if (el.nodeType !== 1 || el.hasAttribute('data-kladde-ui') || el.hasAttribute('data-kl-hidden') || el.classList.contains('kl-inkdata')) continue;
      const isBg = el.classList.contains('kl-bg');
      const cls = [el.classList.contains('kl-mediabox') ? 'kl-mediabox' : '', isBg ? 'kl-bg' : ''].filter(Boolean).join(' ');

      if (el.tagName === 'IMG') {
        const isPdf = pdfImgSet.has(el);
        await pushBlock(el, { bg: isBg, cls, kind: isPdf ? 'pdf' : 'image', pdfRect: isPdf ? rel(el) : null });
        continue;
      }

      const innerPdfs = el.tagName === 'DIV' ? [...el.querySelectorAll('img')].filter((i) => pdfImgSet.has(i)) : [];
      if (innerPdfs.length === 1 && !hasOtherVisibleContent(el, innerPdfs[0])) {
        await pushBlock(el, { bg: isBg, cls, kind: 'pdf', pdfRect: rel(innerPdfs[0]) });
      } else if (innerPdfs.length >= 1) {
        // Container mit mehreren PDF-Seiten oder gemischtem Text/PDF in einzelne Blöcke zerlegen
        for (const child of [...el.children]) {
          if (child.nodeType !== 1 || child.hasAttribute('data-kladde-ui') || child.hasAttribute('data-kl-hidden')) continue;
          const childPdfs = child.tagName === 'IMG'
            ? (pdfImgSet.has(child) ? [child] : [])
            : [...child.querySelectorAll('img')].filter((i) => pdfImgSet.has(i));
          if (childPdfs.length === 1) {
            await pushBlock(child, { bg: isBg, cls, kind: 'pdf', pdfRect: rel(childPdfs[0]) });
          } else {
            await pushBlock(child, { bg: isBg, cls, kind: 'block', isPdfAttachmentOnly: isPdfAttachmentOnlyEl(child) });
          }
        }
      } else {
        await pushBlock(el, { bg: isBg, cls, kind: 'block', isPdfAttachmentOnly: isPdfAttachmentOnlyEl(el) });
      }
    }
  } finally {
    view.seiten?.suspendMapping?.(false);
  }

  const strokes = [
    ...(view.getPageBaseStrokes?.() ?? view.baseInk?.getStrokes?.() ?? []),
    ...(view.getPageEditStrokes?.() ?? view.editInk?.getStrokes?.() ?? []),
  ].filter((s) => s?.points?.length).map((s) => ({
    id: s.id, kind: s.kind, color: s.color, width: s.width, opacity: s.opacity,
    points: s.points.map((p) => ({ x: p.x, y: p.y, p: p.p })),
  }));

  const boxes = [...blocks, ...strokes.map(strokeBox)];
  const extent = contentExtent(boxes, { margin: 48 });
  const layout = view.getLayout?.() || null;
  return {
    title,
    blocks,
    strokes,
    paper: view.paper || null,
    layout,
    sheetCount: layout ? view.seiten.sheetCount() : 0,
    hasPdfAttachment,
    extent,
  };
}
