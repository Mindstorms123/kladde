// Drucken & Exportieren: Dialog mit Optionen, Ausgabedokument bauen, Hauptprozess drucken/rendern/speichern lassen.
import { captureSnapshot } from './snapshot.js';
import { buildOutputHtml, strokeBox } from './document.js';
import { buildXoppXml, paperToXoppStyle } from './xopp.js';
import { planOutput, FORMATS, normalizeLayout, layoutLabel, intersects, PT_PER_PX } from '../seiten/formats.js';

const TITLES = { print: 'Drucken', pdf: 'Als PDF exportieren', png: 'Als PNG exportieren', html: 'Als HTML exportieren', xopp: 'Für Xournal++ exportieren' };
const OK_LABEL = { print: 'Drucken …', pdf: 'PDF speichern …', png: 'PNG speichern …', html: 'HTML speichern …', xopp: 'Xournal++ speichern …' };
/** Größtes Bild, das noch in einem Stück zusammengesetzt wird (Chromium-Leinwand) */
const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 16384 * 16384;
const MICRONS_PER_PX = 25400 / 96;

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** Kacheln (PNG-Bytes) zu einer Leinwand zusammensetzen; null, wenn zu groß */
async function stitch(section) {
  const { width, height, tiles } = section;
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_AREA) return null;
  const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
  const ctx = canvas.getContext('2d');
  for (const t of tiles) {
    const bmp = await createImageBitmap(new Blob([t.png], { type: 'image/png' }));
    ctx.drawImage(bmp, 0, t.y);
    bmp.close();
  }
  return canvas;
}

async function canvasPng(canvas) {
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** Dateinamen aus dem Seitentitel */
const baseName = (title) => (String(title || '').trim() || 'Kladde-Seite').replace(/[/\\:*?"<>|\x00-\x1f]+/g, '_').slice(0, 120);

/**
 * Ausgabeseiten zu den Optionen.
 * @param o { split: 'sheets'|'tiles'|'single', format, orientation, fitWidth }
 */
export function planFor(snap, o, { maxPx = Infinity } = {}) {
  if (o.split === 'sheets' && normalizeLayout(snap.layout)) {
    return planOutput('sheets', {
      layout: snap.layout,
      sheetCount: snap.sheetCount || undefined,
      blocks: snap.blocks,
      strokes: snap.strokes,
      hasPdfAttachment: snap.hasPdfAttachment,
    });
  }
  if (o.split === 'single') {
    return planOutput('single', {
      extent: snap.extent,
      maxPx,
      format: o.format,
      orientation: o.orientation,
      blocks: snap.blocks,
      strokes: snap.strokes,
    });
  }
  return planOutput('tiles', {
    extent: snap.extent,
    format: o.format,
    orientation: o.orientation,
    fitWidth: o.fitWidth,
    blocks: snap.blocks,
    strokes: snap.strokes,
  });
}

export function createOutput({ view, api, status, onError }) {
  const $ = (s) => document.querySelector(s);
  const dlg = $('#ausgabe-dialog');
  const fmtSel = $('#ausgabe-format');
  fmtSel.replaceChildren(...FORMATS.map((f) => {
    const o = document.createElement('option');
    o.value = f;
    o.textContent = `DIN ${f}`;
    if (f === 'A4') o.selected = true;
    return o;
  }));
  // Letzte Wahl merken
  const saved = (() => { try { return JSON.parse(localStorage.getItem('ausgabeOptionen') || '{}'); } catch { return {}; } })();
  if (saved.format && FORMATS.includes(saved.format)) fmtSel.value = saved.format;
  if (saved.orientation) $('#ausgabe-richtung').value = saved.orientation;
  if (typeof saved.fitWidth === 'boolean') $('#ausgabe-breite').checked = saved.fitWidth;
  if (typeof saved.paper === 'boolean') $('#ausgabe-papier').checked = saved.paper;
  if (typeof saved.pageNumbers === 'boolean') $('#ausgabe-nummern').checked = saved.pageNumbers;
  if (saved.scale) $('#ausgabe-skala').value = String(saved.scale);

  let busy = false;

  function readOptions() {
    const split = dlg.querySelector('input[name="aufteilung"]:checked')?.value || 'tiles';
    const o = {
      split,
      format: fmtSel.value,
      orientation: $('#ausgabe-richtung').value,
      fitWidth: $('#ausgabe-breite').checked,
      paper: $('#ausgabe-papier').checked,
      pageNumbers: $('#ausgabe-nummern').checked,
      scale: Number($('#ausgabe-skala').value) || 2,
      xopp: dlg.querySelector('input[name="xopp-art"]:checked')?.value || 'pdf',
    };
    localStorage.setItem('ausgabeOptionen', JSON.stringify({ format: o.format, orientation: o.orientation, fitWidth: o.fitWidth, paper: o.paper, pageNumbers: o.pageNumbers, scale: o.scale }));
    return o;
  }

  function updateInfo(kind) {
    const split = dlg.querySelector('input[name="aufteilung"]:checked')?.value;
    $('#ausgabe-kachel-optionen').toggleAttribute('hidden', split !== 'tiles');
    const info = $('#ausgabe-info');
    if (split === 'single') {
      info.textContent = kind === 'png'
        ? 'Ein Bild der ganzen Seite. Sehr große Seiten werden in mehrere Bilder geteilt.'
        : 'Eine einzige PDF-Seite in Größe des ganzen Inhalts (keine Teilung). Viele PDF-Programme zeigen Seiten über 5 m Länge nicht an; über 19 m wird automatisch auf DIN-Seiten aufgeteilt.';
    } else if (split === 'sheets') {
      info.textContent = 'Jedes Blatt wird eine Seite im eingestellten Format – ohne Verkleinerung, nichts wird abgeschnitten, was auf dem Blatt liegt.';
    } else {
      info.textContent = $('#ausgabe-breite').checked
        ? 'Die endlose Seite wird auf Seitenbreite verkleinert (nie vergrößert) und senkrecht in Seiten geteilt.'
        : 'Die Seite wird in Originalgröße in Seiten geteilt (breite Seiten auch nebeneinander).';
    }
  }

  /** Dialog öffnen; kind: print | pdf | png | html | xopp */
  function open(kind) {
    if (!view.page || busy) return;
    const layout = normalizeLayout(view.getLayout());
    $('#ausgabe-titel').textContent = TITLES[kind] || 'Ausgabe';
    $('#ausgabe-ok').textContent = OK_LABEL[kind] || 'OK';
    $('#ausgabe-blaetter-zeile').hidden = !layout;
    $('#ausgabe-blaetter-text').textContent = layout ? `Blätter des Seitenmodus (${layoutLabel(layout, view.seiten.sheetCount())})` : '';
    $('#ausgabe-skala-zeile').hidden = kind !== 'png';
    $('#ausgabe-xopp').hidden = kind !== 'xopp';
    $('#ausgabe-gross-zeile').querySelector('input').disabled = false;
    // Vorauswahl: Seitenmodus → Blätter, sonst DIN-Aufteilung
    const pre = layout ? 'sheets' : (saved.split === 'single' ? 'single' : 'tiles');
    const radio = dlg.querySelector(`input[name="aufteilung"][value="${pre}"]`);
    if (radio) radio.checked = true;
    for (const r of dlg.querySelectorAll('input[name="aufteilung"], #ausgabe-breite')) r.onchange = () => updateInfo(kind);
    updateInfo(kind);
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok') return;
      const o = readOptions();
      saved.split = o.split === 'sheets' ? saved.split : o.split;
      run(kind, o);
    }, { once: true });
  }

  async function run(kind, o) {
    if (busy) return null;
    busy = true;
    try {
      status(kind === 'print' ? 'Bereite Druck vor …' : 'Exportiere …', { sticky: true });
      await view.html?.ready?.(); // Vorschaubilder eingebetteter HTML-Dateien fertig erzeugen
      const snap = await captureSnapshot(view, { inline: kind === 'html', api });
      const { maxPdfPx } = await api.export.limits();
      const plan = planFor(snap, o, { maxPx: kind === 'png' ? Infinity : maxPdfPx });
      const note = plan.fallback === 'too-large' ? ' (zu groß für eine PDF-Seite – auf DIN A4 aufgeteilt)' : '';
      const title = baseName(snap.title);
      let res;
      if (kind === 'print') res = await doPrint(snap, plan, o);
      else if (kind === 'pdf') res = await doPdf(snap, plan, o, title);
      else if (kind === 'png') res = await doPng(snap, plan, o, title);
      else if (kind === 'html') res = await doHtml(snap, plan, o, title);
      else if (kind === 'xopp') res = await doXopp(snap, plan, o, title);
      if (res?.saved === false || res?.printed === false) status(res?.reason ? `Drucken: ${res.reason}` : 'Abgebrochen');
      else if (kind === 'print') status(`Druckauftrag mit ${plan.pages.length} ${plan.pages.length === 1 ? 'Seite' : 'Seiten'}${note}`);
      else status(`Exportiert: ${res?.paths?.map((p) => p.split('/').pop()).join(', ') || ''}${note}`);
      return { ...res, pages: plan.pages.length, mode: plan.mode, fallback: plan.fallback || null };
    } catch (e) {
      onError(e, kind === 'print' ? 'Drucken' : 'Exportieren');
      return { error: e.message };
    } finally {
      busy = false;
    }
  }

  async function doPrint(snap, plan, o) {
    const { html } = buildOutputHtml(snap, plan, { media: 'print', paper: o.paper, pageNumbers: o.pageNumbers });
    const p = plan.pages[0];
    const pageSize = p.format && plan.mode !== 'single'
      ? p.format
      : { width: Math.round(p.pageWidthPx * MICRONS_PER_PX), height: Math.round(p.pageHeightPx * MICRONS_PER_PX) };
    return api.export.print(html, { pageSize, landscape: p.orientation === 'landscape' });
  }

  async function doPdf(snap, plan, o, title) {
    const { html } = buildOutputHtml(snap, plan, { media: 'print', paper: o.paper, pageNumbers: o.pageNumbers });
    const { data } = await api.export.renderPdf(html);
    return api.export.save({ defaultName: `${title}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }], files: [{ pattern: '{path}', data }] });
  }

  async function doHtml(snap, plan, o, title) {
    const { html } = buildOutputHtml(snap, plan, {
      media: 'print', paper: o.paper, pageNumbers: o.pageNumbers, screenPreview: true,
      csp: "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    });
    return api.export.save({ defaultName: `${title}.html`, filters: [{ name: 'HTML', extensions: ['html'] }], files: [{ pattern: '{path}', data: html }] });
  }

  async function doPng(snap, plan, o, title) {
    const { html, sections } = buildOutputHtml(snap, plan, { media: 'screen', paper: o.paper, pageNumbers: o.pageNumbers });
    const cap = await api.export.capture(html, sections, { scale: o.scale });
    const images = [];
    for (const s of cap.sections) {
      const canvas = s.tiles.length === 1 ? null : await stitch(s);
      if (s.tiles.length === 1) images.push(s.tiles[0].png);
      else if (canvas) images.push(await canvasPng(canvas));
      else images.push(...s.tiles.map((t) => t.png)); // zu groß für ein Bild → Teile als einzelne Dateien
    }
    const pad = String(images.length).length;
    const files = images.length === 1
      ? [{ pattern: '{path}', data: images[0] }]
      : images.map((data, i) => ({ pattern: `{base}-${String(i + 1).padStart(Math.max(2, pad), '0')}{ext}`, data }));
    return api.export.save({ defaultName: `${title}.png`, filters: [{ name: 'PNG', extensions: ['png'] }], files });
  }

  async function doXopp(snap, plan, o, title) {
    const strokesFor = (p) => (Array.isArray(p.strokeIndices)
      ? p.strokeIndices.map((idx) => snap.strokes[idx]).filter(Boolean)
      : snap.strokes.filter((s) => intersects(strokeBox(s), p)));
    let pages;
    const files = [];
    if (o.xopp !== 'embed') {
      // PDF-Hintergrund (Text, Bilder, Code, Papier) + nur die Tinte als Xournal++-Striche
      const { html } = buildOutputHtml(snap, plan, { media: 'print', paper: o.paper, ink: false });
      const { data, mediaBoxes } = await api.export.renderPdf(html);
      pages = plan.pages.map((p, i) => {
        const mb = mediaBoxes[i] || { width: p.pageWidthPx * PT_PER_PX, height: p.pageHeightPx * PT_PER_PX };
        return {
          width: mb.width,
          height: mb.height,
          background: { type: 'pdf', domain: 'attach', filename: 'bg.pdf', pageno: i + 1 },
          strokes: strokesFor(p),
          transform: { dx: p.x, dy: p.y, scale: p.scale, offsetX: p.offsetX || 0, offsetY: p.offsetY || 0, ptPerPx: mb.width / p.pageWidthPx },
        };
      });
      files.push({ pattern: '{path}.bg.pdf', data });
    } else {
      // Eine Datei: Inhalt als Bilder (je Block ausgeschnitten), Papier als Xournal++-Hintergrund
      const { html, sections } = buildOutputHtml(snap, plan, { media: 'screen', paper: false, ink: false, background: 'transparent' });
      const big = sections.some((s) => s.width * s.height > 6e7);
      const cap = await api.export.capture(html, sections, { scale: big ? 1 : 2, transparent: true });
      const k = cap.scale;
      pages = [];
      for (let i = 0; i < plan.pages.length; i++) {
        const p = plan.pages[i];
        const sec = sections[i];
        const shot = cap.sections[i];
        const images = [];
        const canvas = await stitch(shot);
        if (canvas) {
          const rect = { x: p.x, y: p.y, width: p.width, height: p.height };
          const pageBlocks = Array.isArray(p.blockIndices)
            ? p.blockIndices.map((idx) => snap.blocks[idx]).filter(Boolean)
            : snap.blocks.filter((x) => intersects(x, rect));
          for (const b of pageBlocks) {
            // Block in Abschnittskoordinaten (CSS-px), auf den Abschnitt beschnitten
            const ox = p.offsetX || 0;
            const oy = p.offsetY || 0;
            const x0 = Math.max(0, (b.left - p.x) * p.scale + ox);
            const y0 = Math.max(0, (b.top - p.y) * p.scale + oy);
            const x1 = Math.min(sec.width, (b.left + b.width - p.x) * p.scale + ox);
            const y1 = Math.min(sec.height, (b.top + b.height - p.y) * p.scale + oy);
            if (x1 - x0 < 1 || y1 - y0 < 1) continue;
            const sx = Math.floor(x0 * k);
            const sy = Math.floor(y0 * k);
            const sw = Math.max(1, Math.ceil(x1 * k) - sx);
            const sh = Math.max(1, Math.ceil(y1 * k) - sy);
            const c = new OffscreenCanvas(sw, sh);
            c.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
            images.push({
              left: (sx / k) * PT_PER_PX, top: (sy / k) * PT_PER_PX,
              right: ((sx + sw) / k) * PT_PER_PX, bottom: ((sy + sh) / k) * PT_PER_PX,
              base64: await blobToBase64(await c.convertToBlob({ type: 'image/png' })),
            });
          }
        } else {
          for (const t of shot.tiles) {
            images.push({ left: 0, top: (t.y / k) * PT_PER_PX, right: (shot.width / k) * PT_PER_PX, bottom: ((t.y + t.height) / k) * PT_PER_PX,
              base64: await blobToBase64(new Blob([t.png], { type: 'image/png' })) });
          }
        }
        pages.push({
          width: sec.width * PT_PER_PX,
          height: sec.height * PT_PER_PX,
          background: { type: 'solid', color: '#ffffffff', style: o.paper && p.sheetKind !== 'pdf' ? paperToXoppStyle(snap.paper) : 'plain' },
          images,
          strokes: strokesFor(p),
          transform: { dx: p.x, dy: p.y, scale: p.scale, offsetX: p.offsetX || 0, offsetY: p.offsetY || 0, ptPerPx: PT_PER_PX },
        });
      }
    }
    const xml = buildXoppXml({ title: snap.title || 'Kladde', creator: 'Kladde', pages });
    files.unshift({ pattern: '{path}', data: xml, gzip: true });
    return api.export.save({ defaultName: `${title}.xopp`, filters: [{ name: 'Xournal++', extensions: ['xopp'] }], files });
  }

  return { open, run, isBusy: () => busy };
}
