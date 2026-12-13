// Anzeige und Bearbeitung einer OneNote-Seite (Text + Stift)
import { InkLayer } from './ink/ink-layer.js';
import { parseInkML } from './ink/inkml.js';
import { renderStrokesToPNG } from './ink/render.js';
import { planInkSave } from './ink/groups.js';
import { encodeInkPayload } from './ink-sync/codec.js';
import { findInkAttachment, buildInkAttachmentCommands, INK_BOX_DATA_ID, INK_DATA_ID, INK_ATTACHMENT_NAME } from './ink-sync/commands.js';
import {
  diffContainer, titleCommand, newOutlineCommand, newMediaBoxCommand, newInkCommand, replaceInkCommand, deleteInkCommand,
  blocksOfContainer, escapeText, closeSelfClosingObjects,
} from './patch.js';
import { MediaController } from './media/controller.js';
import { collectReferencedParts, isBackgroundDataId, isMediaBoxDataId } from './media/logic.js';
import { CodeController } from './code/controller.js';
import { HtmlEmbedController } from './html-embed/controller.js';
import { isHtmlBoxDataId } from './html-embed/logic.js';
import { PaperLayer } from './paper/layer.js';
import { normalizePaper, samePaper } from './paper/patterns.js';
import { SeitenController } from './seiten/controller.js';
import { normalizeLayout, pageContentSize } from './seiten/formats.js';
import { needsAttachmentUpdate, attachmentHasAnyContent } from './seiten/model.js';
import { clampZoom, computeZoomAtPoint, effectivePageZoom, screenPointToPage, zoomStageLayout, ZOOM_DEFAULT } from './zoom-logic.js';

const RES_RE = /\/onenote\/resources\/([^/?#]+)\/(?:\$value|content)/i;
const SAFE_HREF = /^(https?:|mailto:|onenote:)/i;
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'EMBED', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'MATH']);

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

function resUrl(src) {
  const m = RES_RE.exec(src || '');
  return m ? `kladde-res://r/${encodeURIComponent(decodeURIComponent(m[1]))}` : null;
}

/** OneNote-HTML säubern: nur Inhalt, keine Skripte/Handler, Ressourcen über kladde-res:// */
function sanitize(root) {
  const walk = (el) => {
    for (const child of [...el.children]) {
      if (DROP_TAGS.has(child.tagName)) { child.remove(); continue; }
      for (const attr of [...child.attributes]) {
        const n = attr.name.toLowerCase();
        if (n.startsWith('on') || n === 'srcdoc' || n === 'contenteditable' || n === 'formaction') child.removeAttribute(attr.name);
      }
      if (child.tagName === 'A') {
        const href = child.getAttribute('href') || '';
        if (!SAFE_HREF.test(href)) child.removeAttribute('href');
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener');
      }
      if (child.tagName === 'IMG') {
        const orig = child.getAttribute('src') || '';
        const r = resUrl(orig);
        if (r) { child.setAttribute('data-kl-orig-src', orig); child.setAttribute('src', r); }
        else if (!/^data:image\//i.test(orig)) child.removeAttribute('src');
        const fullOrig = child.getAttribute('data-fullres-src') || '';
        const rf = resUrl(fullOrig);
        if (rf) { child.setAttribute('data-kl-orig-fullres-src', fullOrig); child.setAttribute('data-fullres-src', rf); }
        else if (fullOrig && !/^data:image\//i.test(fullOrig)) child.removeAttribute('data-fullres-src');
        child.removeAttribute('srcset');
        child.setAttribute('draggable', 'false');
      }
      if (child.tagName === 'OBJECT') {
        // Dateianhang: nicht einbetten, sondern als interaktiven Chip anzeigen
        const name = child.getAttribute('data-attachment') || 'Anhang';
        const origData = child.getAttribute('data') || '';
        const m = RES_RE.exec(origData);
        const resId = m ? decodeURIComponent(m[1]) : '';
        if (resId) child.setAttribute('data-kl-res', resId);
        if (origData) child.setAttribute('data-kl-orig-data', origData);
        child.removeAttribute('data');
        child.setAttribute('data-kl-hidden', '');
        // Kladde-Strichdaten (kladde-ink.json) bleiben unsichtbar
        if (child.getAttribute('data-id') === INK_DATA_ID || name === INK_ATTACHMENT_NAME) { walk(child); continue; }

        const chip = document.createElement('span');
        chip.className = 'kl-attachment';
        chip.setAttribute('data-kladde-ui', '');
        chip.setAttribute('contenteditable', 'false');
        if (resId) chip.setAttribute('data-kl-res', resId);
        chip.setAttribute('data-kl-name', name);

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'kl-attachment-open';
        openBtn.title = resId ? `Anhang öffnen: ${name}` : name;
        openBtn.textContent = `📎 ${name}`;
        if (!resId) openBtn.disabled = true;

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'kl-attachment-save';
        saveBtn.title = 'Speichern unter …';
        saveBtn.setAttribute('aria-label', `${name} speichern unter`);
        saveBtn.textContent = '↓';
        if (!resId) saveBtn.disabled = true;

        chip.append(openBtn, saveBtn);
        if (isAbs(child)) {
          chip.style.position = 'absolute';
          if (child.style.left) chip.style.left = child.style.left;
          if (child.style.top) chip.style.top = child.style.top;
        }
        child.after(chip);
      }
      walk(child);
    }
  };
  walk(root);
}

const isAbs = (el) => /position\s*:\s*absolute/i.test(el.getAttribute('style') || '');
const parseStylePx = (style, prop, fallback) => {
  const m = new RegExp(`${prop}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)px`, 'i').exec(style || '');
  return m ? Number(m[1]) : fallback;
};

/** Klon eines Elements für exportCurrentHtml bereinigen (IDs bleiben erhalten). */
let exportDoc = null;
function cleanExportNode(el) {
  // Inertes Dokument: src="name:..." wird dort nicht geladen (sonst CSP-Meldungen)
  exportDoc ||= document.implementation.createHTMLDocument('');
  const c = exportDoc.importNode(el, true);
  const walk = (n) => {
    if (n.nodeType !== 1) return;
    for (const cls of ['kl-outline', 'kl-flow', 'kl-new', 'kl-free-img', 'kl-ink-replaced', 'kl-mediabox', 'kl-bg', 'kl-inkdata', 'kl-code-active', 'kl-htmlbox', 'kl-blatt-split']) n.classList.remove(cls);
    if (!n.getAttribute('class')) n.removeAttribute('class');
    n.removeAttribute('contenteditable');
    n.removeAttribute('data-kl-hidden');
    n.removeAttribute('data-kl-res');
    n.removeAttribute('data-kl-printout');
    n.removeAttribute('draggable');
    n.removeAttribute('data-kl-res');
    if (n.hasAttribute('data-kl-sheet-styled')) {
      const origStyle = n.getAttribute('data-kl-orig-style');
      if (origStyle) n.setAttribute('style', origStyle);
      else n.removeAttribute('style');
      n.removeAttribute('data-kl-orig-style');
      n.removeAttribute('data-kl-sheet-styled');
    }
    if (n.tagName === 'A') { n.removeAttribute('target'); n.removeAttribute('rel'); }
    if (n.hasAttribute('data-kl-orig-src')) { n.setAttribute('src', n.getAttribute('data-kl-orig-src')); n.removeAttribute('data-kl-orig-src'); }
    if (n.hasAttribute('data-kl-orig-data')) { n.setAttribute('data', n.getAttribute('data-kl-orig-data')); n.removeAttribute('data-kl-orig-data'); }
    if (n.hasAttribute('data-kl-orig-fullres-src')) { n.setAttribute('data-fullres-src', n.getAttribute('data-kl-orig-fullres-src')); n.removeAttribute('data-kl-orig-fullres-src'); }
    if (n.hasAttribute('data-kl-part')) {
      const part = n.getAttribute('data-kl-part');
      if (n.tagName === 'IMG') n.setAttribute('src', `name:${part}`);
      else if (n.tagName === 'OBJECT') n.setAttribute('data', `name:${part}`);
      n.removeAttribute('data-kl-part');
    }
    for (const k of [...n.querySelectorAll('[data-kladde-ui]')]) k.remove();
    [...n.children].forEach(walk);
  };
  walk(c);
  return c;
}

export class PageView {
  constructor(scroller, {
    onDirty = () => {},
    onModeChange = () => {},
    onSelectionChange = () => {},
    onAttachmentOpen = () => {},
    onAttachmentSaveAs = () => {},
    onAttachmentMenu = () => {},
    onMenu = null,
    onStatus = () => {},
    onConfirm = async () => true,
    onChoose = null,
    onZoomChange = () => {},
  } = {}) {
    this.scroller = scroller;
    this.onDirty = onDirty;
    this.onModeChange = onModeChange;
    this.onSelectionChange = onSelectionChange;
    this.onAttachmentOpen = onAttachmentOpen;
    this.onAttachmentSaveAs = onAttachmentSaveAs;
    this.onAttachmentMenu = onAttachmentMenu;
    this.onZoomChange = onZoomChange;
    this.mode = 'text';
    this.autoPen = true;
    this.tool = { kind: 'pen', color: '#1d2a44', width: 2.2 };
    this.zoom = ZOOM_DEFAULT;
    this.zoomStage = null;
    this.page = null;
    this._fitW = 900;
    this._fitH = 1200;
    this._dirtyText = false;
    this._hasOfflineInk = false;
    this.media = new MediaController(this, { onStatus, onConfirm, onMenu });
    this.code = new CodeController(this, { onStatus, onConfirm, onChoose });
    this.html = new HtmlEmbedController(this, { onStatus, onConfirm });
    // Seitenmodus (Blätter im DIN-Format) – Logik in seiten/
    this.seiten = new SeitenController(this, { onChange: () => this.onDirty(this.isDirty()) });
    document.execCommand('defaultParagraphSeparator', false, 'p');
    if (typeof ResizeObserver === 'function' && scroller) {
      this._scrollerResizeObserver = new ResizeObserver(() => {
        if (this.page && this._syncZoomLayout()) {
          this.baseInk?.redraw();
          this.editInk?.redraw();
        }
      });
      this._scrollerResizeObserver.observe(scroller);
    }
  }

  clear() {
    this.html?.clear(); // vor dem Leeren: Live-Rahmen werden für ein Neuladen derselben Seite geparkt
    this.code?.clear();
    this.media?.clear();
    this.baseInk?.destroy();
    this.editInk?.destroy();
    this.baseInk = this.editInk = null;
    this.paperLayer?.destroy();
    this.paperLayer = null;
    this.seiten?.clear();
    this.paper = this._paperBase = null;
    this._paperDirty = false;
    this.scroller.replaceChildren();
    this.zoomStage = null;
    this.page = null;
    this._baseInkRaw = [];
    this._dirtyText = false;
    this._hasOfflineInk = false;
  }

  /**
   * @param meta {id,title,modified}
   * @param content {html, inkml}
   * @param localInk {groups:{[gid]:{strokes,left,top,width,height}}}
   * @param opts { readOnly, baseHtml, baseInk, modified, queued }
   */
  show(meta, content, localInk, { readOnly = false, baseHtml = null, baseInk = null, modified = '', queued = false, cacheStale = false } = {}) {
    this.clear();
    this.meta = meta;
    this.readOnly = readOnly;
    this.baseHtml = baseHtml ?? (content.html || '');
    this.baseModified = modified || meta?.modified || '';
    this._inkAttachment = findInkAttachment(this.baseHtml);
    this._inkAttachmentNext = null;

    const doc = new DOMParser().parseFromString(closeSelfClosingObjects(content.html), 'text/html');
    const baseDoc = baseHtml ? new DOMParser().parseFromString(closeSelfClosingObjects(baseHtml), 'text/html') : doc;
    const title = doc.querySelector('title')?.textContent ?? meta.title ?? '';
    this.originalTitle = baseDoc.querySelector('title')?.textContent ?? meta.title ?? '';
    this.createdMeta = baseDoc.querySelector('meta[name="created"]')?.getAttribute('content') || '';

    const page = document.createElement('div');
    page.className = 'kl-page';
    const titleBox = document.createElement('div');
    titleBox.className = 'kl-title';
    titleBox.setAttribute('data-kladde-ui', '');
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.value = title;
    titleInput.placeholder = 'Ohne Titel';
    titleInput.readOnly = readOnly;
    titleInput.addEventListener('beforeinput', (e) => { if (this.saving) e.preventDefault(); });
    titleInput.addEventListener('input', () => this._markDirty());
    const date = doc.querySelector('meta[name="created"]')?.getAttribute('content') || this.createdMeta;
    const dateEl = document.createElement('div');
    dateEl.className = 'kl-date';
    if (date) dateEl.textContent = new Date(date).toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' });
    titleBox.append(titleInput, dateEl);
    this.titleInput = titleInput;

    const body = doc.body;
    sanitize(body);
    const contentEl = document.createElement('div');
    contentEl.className = 'kl-content';
    contentEl.append(...[...body.childNodes]);
    page.append(titleBox, contentEl);
    const zoomStage = document.createElement('div');
    zoomStage.className = 'kl-zoom-buehne';
    zoomStage.append(page);
    this.scroller.append(zoomStage);
    this.zoomStage = zoomStage;
    this.page = page;
    this.contentEl = contentEl;

    // Papier-Hintergrund (Linien/Kästchen): aktueller Stand und zuletzt übertragener Stand (Basis)
    this.paper = normalizePaper(localInk?.paper);
    this._paperBase = queued ? normalizePaper(baseInk?.paper) : this.paper;
    this._paperDirty = false;
    this.paperLayer = new PaperLayer(page);
    this.paperLayer.set(this.paper);
    // Seitenmodus: aktueller und zuletzt übertragener Stand (wie Papier)
    const layoutNow = normalizeLayout(localInk?.layout);
    this._layoutBaseOnOpen = queued ? normalizeLayout(baseInk?.layout) : layoutNow;

    // Basis-Container aus baseDoc sammeln, falls ein Offline-Stand neu geladen wird
    const baseContainers = new Map();
    for (const bEl of [...(baseDoc.body?.children || [])]) {
      if (bEl.tagName !== 'DIV') continue;
      const dId = bEl.getAttribute('data-id') || '';
      if (dId.startsWith('kl-inkbox-') || dId.startsWith('kl-text-')) continue;
      const t = bEl.getAttribute('id') || (dId ? `#${dId}` : null);
      if (t) baseContainers.set(t, blocksOfContainer(bEl));
    }

    // Container (Outlines) bestimmen und Ausgangszustand merken
    this.containers = [];
    this.newOutlines = [];
    for (const el of [...contentEl.children]) {
      if (el.tagName === 'DIV') {
        const dataId = el.getAttribute('data-id') || '';
        if (dataId.startsWith('kl-inkbox-')) continue; // Zeichnungen
        if (dataId === INK_BOX_DATA_ID) { el.classList.add('kl-inkdata'); continue; } // Strichdaten-Anhang
        if (dataId.startsWith('kl-text-')) {
          el.classList.add('kl-outline', 'kl-new');
          if (!readOnly) el.setAttribute('contenteditable', 'true');
          const style = el.getAttribute('style') || '';
          this.newOutlines.push({
            el,
            dataId,
            left: parseStylePx(style, 'left', 48),
            top: parseStylePx(style, 'top', 120),
          });
          continue;
        }
        const target = el.getAttribute('id') || (dataId ? `#${dataId}` : null);
        if (!target) continue;
        el.classList.add('kl-outline');
        if (isMediaBoxDataId(dataId) || isHtmlBoxDataId(dataId)) {
          // Kladde-Medienbox; kl-bg-… = Hintergrund (hinter Text und Tinte, nicht auswählbar)
          el.classList.add('kl-mediabox');
          if (isBackgroundDataId(dataId)) el.classList.add('kl-bg');
        } else {
          if (!isAbs(el)) el.classList.add('kl-flow');
          if (!readOnly) el.setAttribute('contenteditable', 'true');
        }
        const original = baseHtml ? (baseContainers.get(target) || []) : blocksOfContainer(el);
        this.containers.push({ el, target, original });
      } else if (el.tagName === 'IMG') {
        el.classList.add('kl-free-img');
      }
    }
    this.newMediaBoxes = [];
    this.media.attach(page, contentEl);
    this.code.attach(page, contentEl);
    this.html.attach(page, contentEl);

    contentEl.addEventListener('beforeinput', (e) => { if (this.saving) e.preventDefault(); });
    contentEl.addEventListener('input', () => this._markDirty());
    contentEl.addEventListener('click', (e) => this._onContentClick(e));
    // Freie Seitenfläche (auch über Hintergrundbildern, die zeigerdurchlässig sind) → neuer Textblock
    page.addEventListener('click', (e) => { if (e.target === page) this._onContentClick(e); });
    contentEl.addEventListener('contextmenu', (e) => this._onContentContextMenu(e));
    contentEl.addEventListener('change', () => this._markDirty());
    page.addEventListener('pointerdown', (e) => this._onPagePointerDown(e), true);
    page.addEventListener('pointermove', (e) => this._onPenHover(e), true);

    // Seitengröße: genug Platz zum Weiterschreiben
    requestAnimationFrame(() => this._fitPage());

    // Stift: Grundebene (OneNote-Handschrift, nur Anzeige) + Bearbeitungsebene (Kladde-Zeichnungen)
    this.baseInk = new InkLayer(page, {
      scroller: this.scroller,
      zoom: this.zoom,
      onSizeChange: () => this._fitPage({ forceRedraw: false }),
    });
    this.baseInk.setEnabled(false);
    try {
      this._baseInkRaw = content.inkml ? parseInkML(content.inkml) : [];
      this.baseInk.setStrokes(this._baseInkRaw);
    } catch (e) {
      this._baseInkRaw = [];
      console.warn('InkML nicht lesbar', e);
    }

    const baseGroups = {};
    const rawBaseInk = baseInk?.groups || (!queued ? localInk?.groups : {}) || {};
    for (const [gid, g] of Object.entries(rawBaseInk)) {
      // Ohne eigenen Ausgangsstand ist baseDoc === doc, dessen Inhalt schon nach contentEl verschoben wurde
      const scope = baseHtml ? baseDoc.body : contentEl;
      const img = scope?.querySelector(`img[data-id="kl-ink-${CSS.escape(gid)}"]`);
      if (img) baseGroups[gid] = g;
    }
    this.localInk = { groups: baseGroups, paper: this._paperBase, layout: this._layoutBaseOnOpen };

    const strokes = [];
    for (const [gid, g] of Object.entries(localInk?.groups || {})) {
      const img = contentEl.querySelector(`img[data-id="kl-ink-${CSS.escape(gid)}"]`);
      if (!img && !queued && !cacheStale) continue;
      if (img) img.classList.add('kl-ink-replaced');
      const hasBase = !!this.localInk.groups[gid];
      for (const s of g.strokes) strokes.push(hasBase ? { ...s, groupId: gid } : { ...s, groupId: undefined });
      if (!hasBase && g.strokes.length) this._hasOfflineInk = true;
    }
    if (queued && Object.keys(this.localInk.groups).length !== Object.keys(localInk?.groups || {}).length) {
      this._hasOfflineInk = true;
    }
    this.editInk = new InkLayer(page, {
      scroller: this.scroller,
      zoom: this.zoom,
      // Striche sind über editInk.isDirty() erfasst – nicht als Textänderung markieren
      onChange: () => { this.seiten.refresh(); this.onDirty(this.isDirty()); },
      onSelectionChange: (ids) => this.onSelectionChange(ids),
      onSizeChange: () => this._fitPage({ forceRedraw: false }),
    });
    this.editInk.setStrokes(strokes);
    this.editInk.markSaved();
    this._inkPending = false;
    this.editInk.setTool(this.tool);
    this.seiten.attach(page, { layout: layoutNow, layoutBase: this._layoutBaseOnOpen });
    this.setMode(this.mode);
    this._fitPage();
  }

  getZoom() { return this.zoom; }

  getPageOffset() {
    const seitenActive = !!this.seiten?.active?.();
    const seitenPdf = !!this.seiten?.isMapped?.();
    return {
      left: seitenActive ? 32 : 0,
      top: seitenPdf ? 108 : (seitenActive ? 24 : 0),
    };
  }

  setZoom(targetZoom, { clientX = null, clientY = null, deferInk = false } = {}) {
    const nextZoom = clampZoom(targetZoom);
    if (!this.page || !this.scroller) {
      const changed = Math.abs(nextZoom - this.zoom) >= 1e-6;
      this.zoom = nextZoom;
      if (changed) this.onZoomChange(this.zoom);
      return changed;
    }
    const sr = this.scroller.getBoundingClientRect();
    const hasAnchor = Number.isFinite(clientX) && Number.isFinite(clientY) && sr.width > 0 && sr.height > 0;
    const anchorX = hasAnchor
      ? clientX - sr.left - (this.scroller.clientLeft || 0)
      : (this.scroller.clientWidth || sr.width || 0) / 2;
    const anchorY = hasAnchor
      ? clientY - sr.top - (this.scroller.clientTop || 0)
      : (this.scroller.clientHeight || sr.height || 0) / 2;

    const res = computeZoomAtPoint({
      currentZoom: this.zoom,
      targetZoom: nextZoom,
      anchorX,
      anchorY,
      scrollLeft: this.scroller.scrollLeft || 0,
      scrollTop: this.scroller.scrollTop || 0,
    });
    if (!res.changed) return false;

    this.zoom = res.zoom;
    this._syncZoomLayout();
    this.scroller.scrollLeft = res.scrollLeft;
    this.scroller.scrollTop = res.scrollTop;
    this.baseInk?.setZoom?.(this.zoom, { immediate: !deferInk });
    this.editInk?.setZoom?.(this.zoom, { immediate: !deferInk });
    this.onZoomChange(this.zoom);
    return true;
  }

  zoomBy(factor, opts = {}) {
    if (!Number.isFinite(factor) || factor <= 0) return false;
    return this.setZoom(this.zoom * factor, opts);
  }

  resetZoom(opts = {}) {
    return this.setZoom(ZOOM_DEFAULT, opts);
  }

  _syncZoomLayout() {
    if (!this.page || !this.zoomStage) return false;
    const seitenActive = !!this.seiten?.active?.();
    const offset = this.getPageOffset();
    let cw = this._fitW || 900;
    let ch = this._fitH || 1200;
    if (!seitenActive) {
      const inkContentW = Math.max(
        2000,
        Math.ceil((this.editInk?.getContentBounds?.().width || 0) + 300),
        Math.ceil((this.baseInk?.getContentBounds?.().width || 0) + 300),
      );
      const inkContentH = Math.max(
        3000,
        Math.ceil((this.editInk?.getContentBounds?.().height || 0) + 300),
        Math.ceil((this.baseInk?.getContentBounds?.().height || 0) + 300),
      );
      cw = Math.max(cw, inkContentW);
      ch = Math.max(ch, inkContentH);
    }
    const layout = zoomStageLayout({
      contentWidth: cw,
      contentHeight: ch,
      viewportWidth: this.scroller?.clientWidth || 0,
      viewportHeight: this.scroller?.clientHeight || 0,
      offsetLeft: offset.left,
      offsetTop: offset.top,
      zoom: this.zoom,
      endless: !seitenActive,
    });
    const nextStageW = `max(100%, ${layout.stageMinWidth}px)`;
    const nextStageH = `max(100%, ${layout.stageMinHeight}px)`;
    const nextLeft = `${layout.pageLeft}px`;
    const nextTop = `${layout.pageTop}px`;
    const nextW = `${layout.pageWidth}px`;
    const nextH = `${layout.pageHeight}px`;
    const nextTransform = layout.zoom === 1 ? 'none' : `scale(${layout.zoom})`;
    const changed =
      this.zoomStage.style.width !== nextStageW ||
      this.zoomStage.style.height !== nextStageH ||
      this.page.style.left !== nextLeft ||
      this.page.style.top !== nextTop ||
      this.page.style.width !== nextW ||
      this.page.style.minHeight !== nextH ||
      this.page.style.transform !== nextTransform;

    this.zoomStage.style.width = nextStageW;
    this.zoomStage.style.height = nextStageH;
    this.page.style.left = nextLeft;
    this.page.style.top = nextTop;
    this.page.style.width = nextW;
    this.page.style.minWidth = nextW;
    this.page.style.minHeight = nextH;
    this.page.style.transformOrigin = '0 0';
    this.page.style.transform = nextTransform;
    const inv = Math.min(4, Math.max(0.5, 1 / layout.zoom));
    this.page.style.setProperty('--kl-inv-zoom', String(inv));
    return changed;
  }

  _fitPage({ forceRedraw = true } = {}) {
    if (!this.page) return;
    const boxes = [];
    for (const el of this.contentEl.children) {
      boxes.push({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
    }
    for (const ink of [this.baseInk, this.editInk]) {
      const b = ink?.getContentBounds?.();
      if (b) boxes.push(b);
    }
    let { w, h } = pageContentSize(boxes);
    if (this.seiten?.active()) {
      ({ w, h } = this.seiten.fitSize(w, h));
      const titleEl = this.titleInput?.parentElement;
      if (titleEl) w = Math.max(w, titleEl.offsetLeft + titleEl.offsetWidth + 24);
    }
    const changed = this._fitW !== w || this._fitH !== h;
    this._fitW = w;
    this._fitH = h;
    const layoutChanged = this._syncZoomLayout();
    if (changed || layoutChanged || forceRedraw) {
      this.baseInk?.redraw();
      this.editInk?.redraw();
    }
  }

  _markDirty() {
    this._dirtyText = true;
    this.onDirty(true);
  }

  isDirty() {
    return !!this.page && (this._dirtyText || this._paperDirty || this._inkDirty() || this.seiten.isDirty());
  }

  getPaper() { return this.paper; }

  /** Papier-Hintergrund der Seite ändern (null = ohne). Wird mit dem Vektor-Anhang gespeichert. */
  setPaper(paper) {
    if (!this.page || this.readOnly || this.saving) return false;
    this.paper = normalizePaper(paper);
    this.paperLayer?.set(this.paper);
    this._paperDirty = !samePaper(this.paper, this._paperBase);
    this.seiten.refresh();
    this.onDirty(this.isDirty());
    return true;
  }

  getLayout() { return this.seiten.getLayout(); }

  /** Seitenmodus ändern (null = endlose Seite). Wird wie das Papier im Vektor-Anhang gespeichert. */
  setLayout(layout) {
    if (!this.page || this.readOnly || this.saving) return false;
    this.seiten.setLayout(layout);
    return true;
  }

  setMode(mode, { auto = false } = {}) {
    this.mode = mode;
    this._penByHover = mode === 'pen' && auto;
    if (!this.page) return;
    const pen = mode === 'pen' && !this.readOnly;
    if (pen) this.media?.deselect();
    this.editInk.setEnabled(pen);
    this.page.classList.toggle('kl-pen-mode', pen);
    this.onModeChange(mode);
  }

  setTool(tool) {
    this.tool = { ...this.tool, ...tool };
    this.editInk?.setTool(this.tool);
  }

  hasSelection() { return !!this.editInk?.hasSelection(); }
  getSelection() { return this.editInk?.getSelection() ?? []; }
  clearSelection() { return this.editInk?.clearSelection() ?? false; }
  deleteSelection() { return this.editInk?.deleteSelection() ?? false; }
  recolorSelection(color) { return this.editInk?.recolorSelection(color) ?? false; }

  undo() {
    if (this.mode === 'pen') { this.editInk?.undo(); return; }
    if (this.code?.undo()) return;
    document.execCommand('undo');
  }
  redo() {
    if (this.mode === 'pen') { this.editInk?.redo(); return; }
    if (this.code?.redo()) return;
    document.execCommand('redo');
  }

  // Stift nähert sich im Textmodus → automatisch in den Stiftmodus
  _onPenHover(e) {
    if (this.autoPen && e.pointerType === 'pen' && this.mode === 'text' && !this.readOnly) this.setMode('pen', { auto: true });
  }

  // Maus/Finger tippt im Stiftmodus → zurück zum Text (nur bei automatischer Erkennung)
  _onPagePointerDown(e) {
    if (this.autoPen && this.mode === 'pen' && e.pointerType === 'touch') return; // Finger scrollt
    if (this.autoPen && this.mode === 'pen' && e.pointerType === 'mouse' && e.button === 0 && !e.altKey) {
      // Nur zurück zu Text, wenn der Stiftmodus automatisch (Stift genähert) kam und frei gezeichnet wird –
      // wer „Stift“ selbst wählt oder Formen/Radierer/Lasso nutzt, zeichnet mit der Maus
      if (!this._penByHover || this.tool.kind !== 'pen' && this.tool.kind !== 'highlighter') return;
      if (this.editInk?.hasSelection()) return;
      this.setMode('text');
    }
  }

  _onContentClick(e) {
    // Anhänge öffnen oder speichern (auch wenn schreibgeschützt, im Textmodus)
    const saveBtn = e.target.closest?.('.kl-attachment-save');
    if (saveBtn) {
      e.preventDefault();
      e.stopPropagation();
      const chip = saveBtn.closest('.kl-attachment');
      const resId = chip?.getAttribute('data-kl-res');
      const name = chip?.getAttribute('data-kl-name') || 'Anhang';
      if (resId) this.onAttachmentSaveAs(resId, name);
      return;
    }
    const chip = e.target.closest?.('.kl-attachment');
    if (chip && this.mode === 'text') {
      e.preventDefault();
      e.stopPropagation();
      const resId = chip.getAttribute('data-kl-res');
      const name = chip.getAttribute('data-kl-name') || 'Anhang';
      if (resId) this.onAttachmentOpen(resId, name);
      return;
    }

    if (this.readOnly || this.mode !== 'text') return;
    // Aufgaben-Kästchen umschalten
    const tagged = e.target.closest?.('[data-tag]');
    if (tagged && e.offsetX < 22 && /to-do/.test(tagged.getAttribute('data-tag'))) {
      const done = /to-do:completed/.test(tagged.getAttribute('data-tag'));
      tagged.setAttribute('data-tag', done ? 'to-do' : 'to-do:completed');
      this._markDirty();
      e.preventDefault();
      return;
    }
    // Klick auf freie Fläche → neuer Textblock an dieser Stelle
    if ((e.target === this.contentEl || e.target === this.page) && !this.media?.consumeJustDeselected?.()) {
      const r = this.page.getBoundingClientRect();
      const z = effectivePageZoom(this.page, this.zoom);
      let { x: left, y: top } = screenPointToPage(e.clientX, e.clientY, r, z);
      left = Math.max(0, left);
      top = Math.max(0, top);
      if (this.seiten?.isMapped?.()) {
        ({ x: left, y: top } = this.seiten.viewToPage(left, top));
        left = Math.max(0, left);
        top = Math.max(0, top);
      }
      this.addOutline(left, top);
    }
  }

  _onContentContextMenu(e) {
    const chip = e.target.closest?.('.kl-attachment');
    if (!chip) return;
    e.preventDefault();
    e.stopPropagation();
    const resId = chip.getAttribute('data-kl-res');
    const name = chip.getAttribute('data-kl-name') || 'Anhang';
    if (resId) this.onAttachmentMenu(resId, name, e.clientX, e.clientY);
  }

  addOutline(left, top) {
    const div = document.createElement('div');
    const dataId = `kl-text-${uid()}`;
    div.className = 'kl-outline kl-new';
    div.setAttribute('data-id', dataId);
    div.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:600px`;
    div.setAttribute('contenteditable', 'true');
    div.innerHTML = '<p><br></p>';
    this.contentEl.append(div);
    this.newOutlines.push({ el: div, dataId, left, top });
    const range = document.createRange();
    range.setStart(div.firstChild, 0);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    div.focus();
    div.addEventListener('blur', () => {
      if (!div.textContent.trim() && !div.querySelector('img, object, table')) {
        div.remove();
        this.newOutlines = this.newOutlines.filter((o) => o.el !== div);
      }
    });
  }

  /** Formatierung über die Werkzeugleiste */
  format(cmd, value) {
    if (this.readOnly || !this.page || this.saving) return;
    if (cmd === 'code') {
      this.code?.insertCodeBlock();
      return;
    }
    if (cmd === 'todo') {
      const sel = getSelection();
      const block = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('p, li, h1, h2, h3, h4, h5, h6');
      if (!block || !this.contentEl.contains(block)) return;
      if (block.hasAttribute('data-tag')) block.removeAttribute('data-tag');
      else block.setAttribute('data-tag', 'to-do');
      this._markDirty();
      return;
    }
    if (cmd === 'heading') {
      document.execCommand('formatBlock', false, value || 'p');
    } else {
      document.execCommand(cmd, false, value);
    }
    this._markDirty();
  }

  /** Aktuellen Bearbeitungsstand als OneNote-HTML exportieren (IDs bleiben für den Offline-Diff erhalten). */
  exportCurrentHtml() {
    const title = escapeText(this.titleInput?.value.trim() || '');
    const meta = this.createdMeta ? `<meta name="created" content="${escapeText(this.createdMeta)}" />` : '';
    const parts = [];
    for (const el of [...this.contentEl.children]) {
      if (el.nodeType !== 1 || el.hasAttribute('data-kladde-ui')) continue;
      if (el.classList.contains('kl-new')) {
        if (!el.textContent.trim() && !el.querySelector('img, object, table')) continue;
        const o = this.newOutlines.find((x) => x.el === el);
        const clone = cleanExportNode(el);
        if (o) {
          clone.setAttribute('data-id', o.dataId);
          clone.setAttribute('style', `position:absolute;left:${Math.round(o.left)}px;top:${Math.round(o.top)}px;width:${Math.round(el.offsetWidth || 600)}px`);
        }
        parts.push(clone.outerHTML);
        continue;
      }
      parts.push(cleanExportNode(el).outerHTML);
    }
    return `<!DOCTYPE html><html><head><title>${title}</title>${meta}</head><body data-absolute-enabled="true">${parts.join('\n')}</body></html>`;
  }

  /** Befehle und Bilddaten zum Speichern zusammenstellen. */
  async buildSave() {
    await this.html?.ready(); // Vorschaubilder eingebetteter HTML-Dateien
    const textCommands = [];
    const inkCommands = [];
    const binaries = [];
    textCommands.push(...titleCommand(this.originalTitle, this.titleInput.value.trim()));

    for (const c of this.containers) {
      textCommands.push(...diffContainer(c.target, c.original, blocksOfContainer(c.el)));
    }
    for (const o of this.newOutlines) {
      if (!o.el.isConnected) continue;
      const html = blocksOfContainer(o.el).map((b) => b.html).join('');
      if (!o.el.textContent.trim() && !o.el.querySelector('img, object, table')) continue;
      textCommands.push(newOutlineCommand({ dataId: o.dataId, left: o.left, top: o.top, width: o.el.offsetWidth || 600, html }));
    }
    for (const box of this.newMediaBoxes) {
      if (!box.el.isConnected) continue;
      const html = blocksOfContainer(box.el).map((b) => b.html).join('');
      if (!html) continue;
      let maxW = box.width || 600;
      for (const img of box.el.querySelectorAll('img')) {
        maxW = Math.max(maxW, Number(img.getAttribute('width')) || img.offsetWidth || 0);
      }
      textCommands.push(newMediaBoxCommand({ dataId: box.dataId, left: box.left, top: box.top, width: maxW, html }));
    }

    binaries.push(...this.media.collectBinaries(collectReferencedParts(textCommands)));
    const textChanged = textCommands.length > 0;

    // Zeichnungen: bestehende Gruppen aktualisieren (oder bei Herauswandern links/oben neu anlegen),
    // neue Striche möglichst an eine passende Gruppe anhängen
    const groupsAfter = {};
    let savedIds = new Set();
    if (this._inkDirty() || this._hasOfflineInk) {
      const strokes = this.getPageEditStrokes();
      const plan = planInkSave(this.localInk.groups, strokes, uid);
      savedIds = plan.savedIds;
      for (const act of plan.actions) {
        if (act.action === 'delete') {
          inkCommands.push(deleteInkCommand(act.groupId));
        } else {
          binaries.push({ name: act.partName, type: 'image/png', data: await pngBytes(act.strokes, act.bounds) });
          inkCommands.push(act.action === 'replace'
            ? replaceInkCommand({ groupId: act.groupId, partName: act.partName, width: act.bounds.width, height: act.bounds.height })
            : newInkCommand({ groupId: act.groupId, partName: act.partName, ...act.bounds }));
        }
      }
      Object.assign(groupsAfter, plan.groupsAfter);
    } else {
      Object.assign(groupsAfter, this.localInk.groups);
    }
    // Anhang kladde-ink.json bei geänderten Strichen oder geändertem Papier (auch ganz ohne Striche)
    const paper = this.paper;
    const layout = this.seiten.getLayout();
    if (needsAttachmentUpdate({ strokeCommandCount: inkCommands.length, paper, paperBase: this._paperBase, layout, layoutBase: this.seiten.layoutBase })) {
      await this._inkAttachmentCommands(groupsAfter, inkCommands, binaries, paper, layout);
    }
    const commands = [...textCommands, ...inkCommands];
    return {
      commands,
      textCommands,
      inkCommands,
      binaries,
      inkAfter: { groups: groupsAfter, paper, layout },
      textChanged,
      savedIds,
      currentHtml: this.exportCurrentHtml(),
      baseHtml: this.baseHtml,
      baseModified: this.baseModified,
      baseInk: this.localInk,
    };
  }

  /** Strichdaten zusätzlich als Seitenanhang kladde-ink.json mitschicken (andere Kladde-Geräte lesen ihn). */
  async _inkAttachmentCommands(groupsAfter, inkCommands, binaries, paper = this.paper, layout = this.seiten.getLayout()) {
    const hasGroups = attachmentHasAnyContent(groupsAfter, paper, layout);
    const partName = `kladdeink${uid().slice(0, 8)}`;
    let top = 120;
    for (const el of this.contentEl?.children || []) top = Math.max(top, el.offsetTop + el.offsetHeight);
    for (const g of Object.values(groupsAfter)) top = Math.max(top, (g.top || 0) + (g.height || 0));
    const cmds = buildInkAttachmentCommands({ existing: this._inkAttachment, hasGroups, partName, left: 48, top: top + 40 });
    if (!cmds.length) return;
    inkCommands.push(...cmds);
    const { bytes } = encodeInkPayload({ groups: groupsAfter, paper, layout }, { updatedAt: Date.now() });
    binaries.push({ name: partName, type: 'application/json', data: bytes });
    this._inkAttachmentNext = { found: true, hasBox: true, id: null, dataId: INK_DATA_ID };
  }

  _inkDirty() {
    return !!this.editInk && (this.editInk.isDirty() || this._inkPending);
  }

  getPageBaseStrokes() {
    return this._baseInkRaw || this.baseInk?.getStrokes?.() || [];
  }

  getPageEditStrokes() {
    const strokes = this.editInk?.getStrokes?.() || [];
    return this.seiten?.strokesToPage ? this.seiten.strokesToPage(strokes) : strokes;
  }

  /** Nach reinem Stift-Speichern: kein Neuladen, nur Gruppen übernehmen (währenddessen Gezeichnetes bleibt erhalten). */
  applyInkSaved(inkAfter, savedIds) {
    this.localInk = inkAfter;
    // Nur ohne Textänderung aufgerufen (buildSave fand keinen Text-Diff, Tippen war gesperrt)
    this._dirtyText = false;
    if (this._inkAttachmentNext) { this._inkAttachment = this._inkAttachmentNext; this._inkAttachmentNext = null; }
    this._paperBase = normalizePaper(inkAfter.paper);
    this._paperDirty = !samePaper(this.paper, this._paperBase);
    this.seiten.markSaved(inkAfter.layout);
    this._hasOfflineInk = false;
    const groupOf = new Map();
    for (const [gid, g] of Object.entries(inkAfter.groups)) for (const s of g.strokes) groupOf.set(s.id, gid);
    const extras = [];
    const all = this.editInk.getStrokes().map((s) => {
      if (groupOf.has(s.id)) return { ...s, groupId: groupOf.get(s.id) };
      if (!savedIds.has(s.id)) extras.push(s);
      return s;
    });
    this.editInk.setStrokes(all);
    this._inkPending = extras.length > 0;
    this.onDirty(this.isDirty());
  }

  /** Nach Offline-Speichern: UI als gespeichert markieren, Ausgangszustand (baseHtml/localInk) aber unangetastet lassen. */
  applyOfflineSaved(hasInkDiff) {
    this._dirtyText = false;
    this._paperDirty = false;
    this.seiten.markSaved(this.seiten.getLayout());
    this._inkPending = false;
    this._hasOfflineInk = !!hasInkDiff;
    this.editInk?.markSaved();
    this.onDirty(false);
  }

  /** Zum ersten Vorkommen eines Suchbegriffs auf der Seite scrollen und kurz markieren. */
  scrollToMatch(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q || !this.contentEl) return false;
    const walker = document.createTreeWalker(this.contentEl, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const idx = node.textContent.toLowerCase().indexOf(q);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + q.length);
        const host = node.parentElement;
        host?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      node = walker.nextNode();
    }
    return false;
  }

  /** Cursorposition merken (Container, Block, Zeichen), um sie nach dem Neuladen wiederherzustellen. */
  caretState() {
    const codeCaret = this.code?.captureCaretState();
    if (codeCaret) return codeCaret;
    const sel = getSelection();
    if (!sel.rangeCount || !this.contentEl?.contains(sel.anchorNode)) return null;
    const outlines = [...this.contentEl.querySelectorAll(':scope > .kl-outline')];
    const ci = outlines.findIndex((o) => o.contains(sel.anchorNode));
    if (ci < 0) return null;
    const outline = outlines[ci];
    const blocks = [...outline.children];
    const bi = blocks.findIndex((b) => b.contains(sel.anchorNode));
    const block = blocks[bi] || outline;
    const r = document.createRange();
    r.selectNodeContents(block);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    return { ci, bi, offset: r.toString().length };
  }

  restoreCaret(state) {
    if (!state || this.readOnly) return;
    if (state.type === 'code') {
      this.code?.restoreCaretState(state);
      return;
    }
    const outline = [...this.contentEl.querySelectorAll(':scope > .kl-outline')][state.ci];
    if (!outline) return;
    const block = outline.children[state.bi] || outline;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let left = state.offset;
    let node = walker.nextNode();
    let last = null;
    while (node) {
      if (left <= node.textContent.length) break;
      left -= node.textContent.length;
      last = node;
      node = walker.nextNode();
    }
    const target = node || last;
    const range = document.createRange();
    if (target) range.setStart(target, Math.min(left, target.textContent.length));
    else range.setStart(block, 0);
    range.collapse(true);
    outline.focus({ preventScroll: true });
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

/** Erzeugt HTML und PNG-Binärdaten für eine Offline-Kopie bei Änderungskonflikt. */
export async function buildConflictCopyPayload(currentHtml, inkAfter, copyTitle) {
  const doc = new DOMParser().parseFromString(closeSelfClosingObjects(currentHtml), 'text/html');
  let titleEl = doc.querySelector('title');
  if (!titleEl) {
    titleEl = doc.createElement('title');
    doc.head.append(titleEl);
  }
  titleEl.textContent = copyTitle;

  for (const el of [...doc.body.querySelectorAll('[id]')]) el.removeAttribute('id');
  for (const box of [...doc.body.querySelectorAll(`div[data-id^="kl-inkbox-"], div[data-id="${INK_BOX_DATA_ID}"]`)]) box.remove();

  const binaries = [];
  for (const [gid, g] of Object.entries(inkAfter?.groups || {})) {
    if (!g.strokes?.length) continue;
    const part = `ink${gid}`;
    binaries.push({ name: part, type: 'image/png', data: await pngBytes(g.strokes, g) });
    const div = doc.createElement('div');
    div.setAttribute('data-id', `kl-inkbox-${gid}`);
    div.setAttribute('style', `position:absolute;left:${Math.round(g.left)}px;top:${Math.round(g.top)}px;width:${Math.round(g.width)}px`);
    const img = doc.createElement('img');
    img.setAttribute('data-id', `kl-ink-${gid}`);
    img.setAttribute('src', `name:${part}`);
    img.setAttribute('width', String(Math.round(g.width)));
    img.setAttribute('height', String(Math.round(g.height)));
    img.setAttribute('alt', 'Handschrift (Kladde)');
    div.append(img);
    doc.body.append(div);
  }
  const groups = Object.fromEntries(Object.entries(inkAfter?.groups || {}).filter(([, g]) => g.strokes?.length));
  const paper = normalizePaper(inkAfter?.paper);
  const layout = normalizeLayout(inkAfter?.layout);
  if (attachmentHasAnyContent(groups, paper, layout)) {
    const { bytes } = encodeInkPayload({ groups, paper, layout }, { updatedAt: Date.now() });
    binaries.push({ name: 'kladdeink', type: 'application/json', data: bytes });
    const box = doc.createElement('div');
    box.setAttribute('data-id', INK_BOX_DATA_ID);
    let top = 120;
    for (const g of Object.values(groups)) top = Math.max(top, (g.top || 0) + (g.height || 0));
    box.setAttribute('style', `position:absolute;left:48px;top:${Math.round(top + 40)}px;width:240px`);
    const obj = doc.createElement('object');
    obj.setAttribute('data-id', INK_DATA_ID);
    obj.setAttribute('data-attachment', INK_ATTACHMENT_NAME);
    obj.setAttribute('data', 'name:kladdeink');
    obj.setAttribute('type', 'application/json');
    box.append(obj);
    doc.body.append(box);
  }
  return { copyHtml: `<!DOCTYPE html>${doc.documentElement.outerHTML}`, binaries };
}

async function pngBytes(strokes, bounds) {
  const blob = await renderStrokesToPNG(strokes, bounds, 2);
  return new Uint8Array(await blob.arrayBuffer());
}
