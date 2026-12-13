// Medien-Steuerung auf der Seite: Einfügen, Drag & Drop, Zwischenablage, Auswahl/Griffe, Verschieben, Löschen, Lightbox
import { processImageFile, rotateImageBytes } from './image.js';
import {
  PAGE_MARGIN_LEFT,
  PDF_MAX_PAGES,
  PDF_WARN_PAGES,
  backgroundTogglePlan,
  classifyFile,
  extensionForMime,
  isBackgroundDataId,
  isMediaBoxDataId,
  mediaBoxDataId,
  mimeFromFilename,
  normalizeRotation,
  rotatedDimensions,
  scaleDimensionsByCorner,
  stackBlocks,
  strokeRects,
} from './logic.js';
import { renderPdfPage, renderPdfPages } from './pdf.js';
import { effectivePageZoom } from '../zoom-logic.js';

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const isAbs = (el) => /position\s*:\s*absolute/i.test(el?.getAttribute?.('style') || '');
const isInkImg = (img) => img.classList.contains('kl-ink-replaced') || !!img.closest('[data-id^="kl-inkbox-"]');
const PDF_BG_KEY = 'kladde.pdfAlsHintergrund';
const PDF_PAGE_ALT = /\.pdf – Seite \d+$/i;

export class MediaController {
  constructor(view, { onStatus = () => {}, onConfirm = async () => true, onMenu = null } = {}) {
    this.view = view;
    this.onStatus = onStatus;
    this.onConfirm = onConfirm;
    this.onMenu = onMenu;
    // Frisch eingefügte PDF-Seiten: Original-PDF im Speicher, damit Drehen neu rendert statt Pixel zu drehen
    this._pdfSources = new WeakMap();
    this._busy = false;
    this.pendingBinaries = new Map();
    this.blobUrls = [];
    this.selectedImg = null;
    this.selOverlay = null;
    this._justDeselected = false;
    this._drag = null;
    this._lightbox = null;
    this._onDocKeyDown = (e) => this._handleKeyDown(e);
    this._onWindowResize = () => this.refreshSelection();
  }

  attach(page, contentEl) {
    this.clear();
    this.markPrintoutImages(contentEl);

    page.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    page.addEventListener('dblclick', (e) => this._onDblClick(e));
    page.addEventListener('contextmenu', (e) => this._onContextMenu(e));
    page.addEventListener('paste', (e) => this._onPaste(e));

    const scroller = this.view.scroller;
    this._onDragOver = (e) => {
      if (this.view.readOnly || !e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      page.classList.add('kl-drop-ziel');
    };
    this._onDragLeave = (e) => {
      if (!scroller.contains(e.relatedTarget)) page.classList.remove('kl-drop-ziel');
    };
    this._onDrop = (e) => this._handleDrop(e);

    scroller.addEventListener('dragover', this._onDragOver);
    scroller.addEventListener('dragleave', this._onDragLeave);
    scroller.addEventListener('drop', this._onDrop);
    document.addEventListener('keydown', this._onDocKeyDown);
    window.addEventListener('resize', this._onWindowResize);
  }

  clear() {
    this._cancelDrag?.();
    this.deselect();
    this._closeLightbox();
    if (this.view.scroller && this._onDragOver) {
      this.view.scroller.removeEventListener('dragover', this._onDragOver);
      this.view.scroller.removeEventListener('dragleave', this._onDragLeave);
      this.view.scroller.removeEventListener('drop', this._onDrop);
    }
    this._onDragOver = this._onDragLeave = this._onDrop = null;
    document.removeEventListener('keydown', this._onDocKeyDown);
    window.removeEventListener('resize', this._onWindowResize);
    for (const u of this.blobUrls) URL.revokeObjectURL(u);
    this.blobUrls = [];
    this.pendingBinaries.clear();
  }

  _registerBinary(partName, type, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.pendingBinaries.set(partName, { name: partName, type, data: bytes });
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    this.blobUrls.push(url);
    return url;
  }

  /** Sammelt alle noch in den PATCH-Befehlen referenzierten Binärteile ein. */
  collectBinaries(referencedParts) {
    const out = [];
    for (const part of referencedParts) {
      const bin = this.pendingBinaries.get(part);
      if (bin) out.push(bin);
    }
    return out;
  }

  /** Markiert Bilder direkt nach einem PDF-Anhang als Ausdruck-Seiten. */
  markPrintoutImages(contentEl) {
    if (!contentEl) return;
    // PDF-Seiten in eigenen Medienboxen (Alt-Text „<name>.pdf – Seite n“)
    for (const img of contentEl.querySelectorAll('.kl-mediabox img[alt]')) {
      if (PDF_PAGE_ALT.test(img.getAttribute('alt'))) img.setAttribute('data-kl-printout', '1');
    }
    for (const obj of contentEl.querySelectorAll('object')) {
      const name = obj.getAttribute('data-attachment') || '';
      const type = obj.getAttribute('type') || '';
      if (!/\.pdf$/i.test(name) && type !== 'application/pdf') continue;
      let cur = obj.nextElementSibling;
      while (cur) {
        if (cur.tagName === 'IMG') {
          cur.setAttribute('data-kl-printout', '1');
        } else if (cur.tagName === 'P' && cur.children.length === 1 && cur.firstElementChild.tagName === 'IMG' && !cur.textContent.trim()) {
          cur.firstElementChild.setAttribute('data-kl-printout', '1');
        } else if (cur.classList?.contains('kl-attachment') || cur.tagName === 'BR' || (cur.tagName === 'P' && !cur.textContent.trim() && !cur.children.length)) {
          // Trenner/Chip zwischen Anhang und Seitenbildern überspringen
        } else {
          break;
        }
        cur = cur.nextElementSibling;
      }
    }
  }

  /** Aktuelle Text-Einfügeposition merken (bevor ein nativer Dateidialog den Fokus nimmt). */
  captureCaretTarget() {
    const sel = getSelection();
    if (!sel.rangeCount || !this.view.contentEl?.contains(sel.anchorNode)) return null;
    const outline = (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('.kl-outline');
    if (!outline || outline.classList.contains('kl-mediabox')) return null;
    let block = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    while (block && block.parentElement !== outline) block = block.parentElement;
    return { outline, afterBlock: block || null };
  }

  _dropInsertionTarget(e) {
    const outline = e.target?.closest?.('.kl-outline');
    if (outline && this.view.contentEl?.contains(outline) && !outline.classList.contains('kl-mediabox')) {
      let block = e.target;
      while (block && block !== outline && block.parentElement !== outline) block = block.parentElement;
      if (block === outline) block = outline.lastElementChild;
      return { outline, afterBlock: block || null };
    }
    const r = this.view.page.getBoundingClientRect();
    const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
    return {
      left: Math.max(24, Math.round((e.clientX - r.left) / z)),
      top: Math.max(80, Math.round((e.clientY - r.top) / z)),
    };
  }

  /** Standardposition (nicht frei abgelegt): linker Seitenrand, oben im sichtbaren Bereich. */
  _defaultFreePosition() {
    const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
    const padTop = this.view.getPageOffset?.().top || 0;
    const scrollLogicalTop = Math.max(0, (this.view.scroller?.scrollTop || 0) / z - padTop);
    return {
      left: PAGE_MARGIN_LEFT,
      top: Math.max(120, Math.round(scrollLogicalTop + 60)),
    };
  }

  /**
   * Belegte Flächen der Seite (Seitenkoordinaten): Titel, Outlines/Container, Bilder, Medienboxen,
   * Codeblöcke, Anhang-Chips, Stiftgruppen (kl-inkbox-Bilder) und Striche aus beiden Stift-Ebenen.
   */
  occupiedRects(exclude = []) {
    const page = this.view.page;
    const contentEl = this.view.contentEl;
    if (!page || !contentEl) return [];
    const pr = page.getBoundingClientRect();
    const z = effectivePageZoom(page, this.view.zoom || 1);
    const out = [];
    const add = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push({
          left: (r.left - pr.left) / z,
          top: (r.top - pr.top) / z,
          width: r.width / z,
          height: r.height / z,
        });
      }
    };
    const title = page.querySelector(':scope > .kl-title');
    if (title) add(title);
    for (const el of contentEl.children) {
      if (exclude.includes(el) || el.classList.contains('kl-inkdata')) continue;
      if (el.style.display === 'none') continue;
      add(el);
      // Überstehende Inhalte (breite Bilder, Tabellen, Code-Leisten) zusätzlich erfassen
      for (const inner of el.querySelectorAll('img, table, .kl-code-widget, .kl-attachment')) add(inner);
    }
    const strokes = [
      ...(this.view.editInk?.getStrokes?.() || []),
      ...(this.view.baseInk?.getStrokes?.() || []),
    ];
    out.push(...strokeRects(strokes));
    return out;
  }

  /** Neue, absolut positionierte Medienbox anlegen (noch ohne endgültige Position). */
  _createBox(nodes, { left, top, width, background = false }) {
    const dataId = mediaBoxDataId(uid(), background);
    const div = document.createElement('div');
    div.className = 'kl-outline kl-mediabox kl-new';
    if (background) div.classList.add('kl-bg');
    div.setAttribute('data-id', dataId);
    div.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px`;
    div.append(...nodes);
    this.view.contentEl.append(div);
    const entry = { el: div, dataId, left, top, width };
    this.view.newMediaBoxes.push(entry);
    return entry;
  }

  _setBoxPosition(entry, left, top) {
    entry.left = left;
    entry.top = top;
    entry.el.style.left = `${left}px`;
    entry.el.style.top = `${top}px`;
  }

  /**
   * Mehrere neue Boxen frei ab der Wunschposition platzieren (Reihenfolge bleibt, keine Überlappung
   * mit vorhandenen Inhalten). Erst einfügen, dann messen, dann setzen.
   */
  _placeFreeBoxes(specs, desired) {
    const entries = specs.map((sp) => this._createBox(sp.nodes, { left: desired.left, top: desired.top, width: sp.width, background: sp.background }));
    const els = entries.map((e) => e.el);
    const occupied = this.occupiedRects(els);
    const pr = this.view.page.getBoundingClientRect();
    const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
    const sizes = entries.map((e) => {
      const r = e.el.getBoundingClientRect();
      let bottom = r.bottom;
      let right = r.right;
      for (const inner of e.el.querySelectorAll('img, .kl-attachment')) {
        const ir = inner.getBoundingClientRect();
        bottom = Math.max(bottom, ir.bottom);
        right = Math.max(right, ir.right);
      }
      return { width: Math.max(1, (right - pr.left) / z - desired.left), height: Math.max(1, (bottom - r.top) / z) };
    });
    const positions = stackBlocks(sizes, desired, occupied);
    entries.forEach((e, i) => this._setBoxPosition(e, positions[i].left, positions[i].top));
    this.view._markDirty();
    this.view._fitPage();
    return entries;
  }

  _insertNodes(nodes, target, defaultWidth = 600, { background = false } = {}) {
    if (!nodes.length) return;
    if (target?.outline && target.outline.isConnected) {
      if (target.afterBlock && target.afterBlock.parentElement === target.outline) {
        target.afterBlock.after(...nodes);
      } else {
        target.outline.append(...nodes);
      }
      this.view._markDirty();
      this.view._fitPage();
    } else {
      const pos = target && Number.isFinite(target.left) ? target : this._defaultFreePosition();
      this._placeFreeBoxes([{ nodes, width: defaultWidth, background }], pos);
    }
  }

  /** Einstellung: frei eingefügte PDF-Seiten als Hintergrund (Standard: an). */
  get pdfAsBackground() {
    try { return globalThis.localStorage?.getItem(PDF_BG_KEY) !== '0'; } catch { return true; }
  }

  set pdfAsBackground(on) {
    try { globalThis.localStorage?.setItem(PDF_BG_KEY, on ? '1' : '0'); } catch {}
  }

  _buildImageEl({ data, type, width, height, name }) {
    const part = `m${uid()}`;
    const url = this._registerBinary(part, type, data);
    const img = document.createElement('img');
    img.setAttribute('data-kl-part', part);
    img.setAttribute('src', url);
    img.setAttribute('width', String(width));
    img.setAttribute('height', String(height));
    img.setAttribute('alt', name || 'Bild');
    img.setAttribute('draggable', 'false');
    return img;
  }

  _buildAttachmentNodes({ name, type, data }) {
    const part = `m${uid()}`;
    const url = this._registerBinary(part, type, data);
    const obj = document.createElement('object');
    obj.setAttribute('data-kl-part', part);
    obj.setAttribute('data-attachment', name);
    obj.setAttribute('type', type);
    obj.setAttribute('data-kl-hidden', '');
    // data-kl-res (Ressourcen-ID zum Öffnen/Speichern) gibt es erst nach dem Speichern und Neuladen

    const chip = document.createElement('span');
    chip.className = 'kl-attachment';
    chip.setAttribute('data-kladde-ui', '');
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute('data-kl-name', name);
    chip.title = 'Öffnen ist nach dem Speichern möglich';
    chip.textContent = `📎 ${name}`;
    return [obj, chip];
  }

  async insertFiles(files, target = null, { plainAttachment = false } = {}) {
    if (!this.view.page || this.view.readOnly || this.view.saving || !files?.length) return;
    const insertTarget = target || this.captureCaretTarget();

    for (const file of files) {
      const name = file.name || 'datei';
      const type = mimeFromFilename(name, file.type);
      const kind = classifyFile(name, type);

      // Frei: jede Datei startet an der Wunschposition und weicht dem bereits Eingefügten aus
      const stepTarget = insertTarget?.outline
        ? insertTarget
        : (insertTarget && Number.isFinite(insertTarget.left) ? { left: insertTarget.left, top: insertTarget.top } : this._defaultFreePosition());

      // HTML-Dateien interaktiv einbetten (außer ausdrücklich „Datei als Anhang“)
      if (!plainAttachment && this.view.html?.accepts(name, type)) {
        await this.view.html.insertFile(file, stepTarget);
        continue;
      }

      if (kind === 'image') {
        try {
          this.onStatus('Bild wird aufbereitet …', { sticky: true });
          const processed = await processImageFile(file);
          const img = this._buildImageEl({
            data: processed.data,
            type: processed.type,
            width: processed.displayWidth,
            height: processed.displayHeight,
            name: processed.name,
          });
          this._insertNodes([img], stepTarget, Math.max(120, processed.displayWidth));
          this.select(img);
          this.onStatus('');
        } catch (e) {
          this.onStatus(`Bildfehler (${name}): ${e.message}`, { error: true, sticky: true });
        }
      } else if (kind === 'pdf') {
        await this._insertPdf(file, name, stepTarget);
      } else {
        const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file.data);
        const nodes = this._buildAttachmentNodes({ name, type, data: bytes });
        this._insertNodes(nodes, stepTarget, 320);
      }
    }
  }

  async _insertPdf(file, name, target) {
    try {
      const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file.data);
      this.onStatus(`PDF „${name}“ wird gelesen …`, { sticky: true });
      const result = await renderPdfPages(bytes, {
        onPageCount: async (info) => {
          if (info.exceedsMax) {
            return this.onConfirm(
              `Das PDF „${name}“ hat ${info.numPages} Seiten (Limit: ${PDF_MAX_PAGES}). Sollen die ersten ${info.renderPages} Seiten als Bilder und das gesamte PDF als Anhang eingefügt werden?`,
              'Einfügen',
            );
          }
          if (info.warn) {
            return this.onConfirm(
              `Das PDF „${name}“ hat ${info.numPages} Seiten (Warnung ab ${PDF_WARN_PAGES} Seiten). Das Rendern und Speichern kann etwas dauern. Fortfahren?`,
              'Fortfahren',
            );
          }
          return true;
        },
        onProgress: (i, total) => this.onStatus(`Rendere PDF-Seite ${i} von ${total} …`, { sticky: true }),
      });
      if (!result) {
        this.onStatus('PDF-Einfügen abgebrochen');
        return;
      }

      const attachment = this._buildAttachmentNodes({ name, type: 'application/pdf', data: bytes });
      const pageImgs = result.pages.map((p) => {
        const img = this._buildImageEl({
          data: p.data,
          type: p.type,
          width: p.displayWidth,
          height: p.displayHeight,
          name: `${name} – Seite ${p.pageNumber}`,
        });
        img.setAttribute('data-kl-printout', '1');
        this._pdfSources.set(img, { bytes, pageNumber: p.pageNumber, rotation: 0 });
        return { img, width: p.displayWidth };
      });

      if (target?.outline) {
        // Im Textfluss: wie bisher Anhang + Seiten untereinander im Textblock
        this._insertNodes([...attachment, ...pageImgs.map((p) => p.img)], target);
      } else {
        // Frei: Anhang und jede Seite in eigener Box (einzeln drehbar/als Hintergrund), untereinander ohne Überlappung
        const background = this.pdfAsBackground;
        const desired = target && Number.isFinite(target.left) ? target : this._defaultFreePosition();
        this._placeFreeBoxes([
          { nodes: attachment, width: 320 },
          ...pageImgs.map((p) => ({ nodes: [p.img], width: p.width, background })),
        ], desired);
      }
      this.onStatus(`PDF mit ${result.renderedCount} Seite(n) eingefügt`);
    } catch (e) {
      this.onStatus(`PDF-Fehler (${name}): ${e.message}`, { error: true, sticky: true });
    }
  }

  // ---------- Paste & Drop ----------
  _onPaste(e) {
    if (this.view.readOnly || this.view.saving || this.view.mode !== 'text') return;
    if (e.target === this.view.titleInput) return;
    const dt = e.clipboardData;
    if (!dt) return;

    const files = [];
    for (const item of dt.items || []) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length && dt.files?.length) files.push(...dt.files);
    // Reiner Text: Quelltext wird zum Codeblock (sonst normales Einfügen)
    if (!files.length) { this.view.code?.handleTextPaste?.(e); return; }

    e.preventDefault();
    e.stopPropagation();
    this.insertFiles(files, this.captureCaretTarget());
  }

  _handleDrop(e) {
    this.view.page?.classList.remove('kl-drop-ziel');
    if (this.view.readOnly || this.view.saving) return;
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.view.mode === 'pen') this.view.setMode('text');
    const target = this._dropInsertionTarget(e);
    // Quelltext-Dateien (bzw. alles Textartige auf einem Codeblock) übernimmt der CodeController
    const rest = this.view.code?.takeDroppedFiles?.(files, e, target) ?? files;
    if (rest.length) this.insertFiles(rest, target);
  }

  // ---------- Auswahl, Skalieren, Verschieben, Löschen ----------
  _isSelectableImg(img) {
    return !!(img && img.tagName === 'IMG' && this.view.contentEl?.contains(img) && !isInkImg(img) && !img.closest('.kl-bg'));
  }

  _isMovableFreeImg(img) {
    const box = img?.parentElement;
    if (!box || box.tagName !== 'DIV' || box.parentElement !== this.view.contentEl || !isAbs(box)) return false;
    if (isBackgroundDataId(box.dataset.id)) return false;
    return (box.dataset.id || '').startsWith('kl-mediabox-') || box.children.length === 1;
  }

  select(img) {
    if (!this._isSelectableImg(img)) { this.deselect(); return; }
    this.selectedImg = img;
    if (!this.selOverlay) {
      const ov = document.createElement('div');
      ov.className = 'kl-img-sel';
      ov.setAttribute('data-kladde-ui', '');
      for (const c of ['nw', 'ne', 'sw', 'se']) {
        const h = document.createElement('div');
        h.className = `kl-img-handle kl-img-handle-${c}`;
        h.setAttribute('data-corner', c);
        ov.append(h);
      }
      ov.addEventListener('pointerdown', (e) => this._onOverlayPointerDown(e));
      ov.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (this.selectedImg) this.openLightbox(this.selectedImg);
      });
      ov.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.selectedImg) this._showMenu(this.selectedImg, e.clientX, e.clientY);
      });
      this.view.page.append(ov);
      this.selOverlay = ov;
    }
    this.refreshSelection();
  }

  deselect() {
    this.selectedImg = null;
    if (this.selOverlay) {
      this.selOverlay.remove();
      this.selOverlay = null;
    }
  }

  refreshSelection() {
    if (!this.selectedImg || !this.selOverlay || !this.view.page) return;
    if (!this.selectedImg.isConnected) { this.deselect(); return; }
    const pr = this.view.page.getBoundingClientRect();
    const ir = this.selectedImg.getBoundingClientRect();
    const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
    this.selOverlay.style.left = `${Math.round((ir.left - pr.left) / z)}px`;
    this.selOverlay.style.top = `${Math.round((ir.top - pr.top) / z)}px`;
    this.selOverlay.style.width = `${Math.max(8, Math.round(ir.width / z))}px`;
    this.selOverlay.style.height = `${Math.max(8, Math.round(ir.height / z))}px`;
    this.selOverlay.classList.toggle('kl-readonly', !!this.view.readOnly);
  }

  consumeJustDeselected() {
    const v = this._justDeselected;
    this._justDeselected = false;
    return v;
  }

  _onPointerDown(e) {
    if (this.view.mode !== 'text' || e.button !== 0) return;
    if (e.target.closest?.('.kl-img-sel')) return;
    const img = e.target.closest?.('img');
    if (this._isSelectableImg(img)) {
      e.preventDefault();
      getSelection()?.removeAllRanges();
      this.select(img);
      if (!this.view.readOnly && this._isMovableFreeImg(img)) this._startMoveDrag(e, img);
      return;
    }
    if (this.selectedImg) {
      this._justDeselected = true;
      setTimeout(() => { this._justDeselected = false; }, 0);
      this.deselect();
    }
  }

  _onOverlayPointerDown(e) {
    if (this.view.readOnly || this.view.mode !== 'text' || e.button !== 0 || !this.selectedImg) return;
    const handle = e.target.closest?.('.kl-img-handle');
    if (handle) {
      e.preventDefault();
      e.stopPropagation();
      this._startResizeDrag(e, this.selectedImg, handle.dataset.corner);
      return;
    }
    if (this._isMovableFreeImg(this.selectedImg)) {
      e.preventDefault();
      e.stopPropagation();
      this._startMoveDrag(e, this.selectedImg);
    }
  }

  _startResizeDrag(e, img, corner) {
    this._cancelDrag?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = img.offsetWidth || Number(img.getAttribute('width')) || 100;
    const startH = img.offsetHeight || Number(img.getAttribute('height')) || 100;
    const target = this.selOverlay || img;
    if (e.pointerId) try { target.setPointerCapture?.(e.pointerId); } catch {}

    const cleanup = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (this._cancelDrag === cleanup) this._cancelDrag = null;
    };
    this._cancelDrag = cleanup;

    const onMove = (ev) => {
      const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
      const { width, height } = scaleDimensionsByCorner(startW, startH, (ev.clientX - startX) / z, (ev.clientY - startY) / z, corner);
      img.setAttribute('width', String(width));
      img.setAttribute('height', String(height));
      img.style.width = '';
      img.style.height = '';
      this.refreshSelection();
    };
    const onUp = () => {
      cleanup();
      if ((img.offsetWidth || Number(img.getAttribute('width'))) !== startW) {
        this.view._markDirty();
        this.view._fitPage();
      }
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  _startMoveDrag(e, img) {
    this._cancelDrag?.();
    const box = img.parentElement;
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = parseFloat(box.style.left) || box.offsetLeft || 0;
    const origTop = parseFloat(box.style.top) || box.offsetTop || 0;
    const ovLeft = parseFloat(this.selOverlay.style.left) || 0;
    const ovTop = parseFloat(this.selOverlay.style.top) || 0;
    let moved = false;
    const target = this.selOverlay || img;
    if (e.pointerId) try { target.setPointerCapture?.(e.pointerId); } catch {}

    const cleanup = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      this.selOverlay?.classList.remove('kl-dragging');
      if (this._cancelDrag === cleanup) this._cancelDrag = null;
    };
    this._cancelDrag = cleanup;

    const onMove = (ev) => {
      const rawDx = ev.clientX - startX;
      const rawDy = ev.clientY - startY;
      if (!moved && Math.hypot(rawDx, rawDy) < 5) return;
      moved = true;
      const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
      this.selOverlay.classList.add('kl-dragging');
      this.selOverlay.style.left = `${Math.max(0, Math.round(ovLeft + rawDx / z))}px`;
      this.selOverlay.style.top = `${Math.max(0, Math.round(ovTop + rawDy / z))}px`;
    };
    const onUp = async (ev) => {
      cleanup();
      if (!moved) return;
      const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
      const newLeft = Math.max(0, Math.round(origLeft + (ev.clientX - startX) / z));
      const newTop = Math.max(80, Math.round(origTop + (ev.clientY - startY) / z));
      await this._moveFreeImage(img, box, newLeft, newTop);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  async _moveFreeImage(img, box, newLeft, newTop) {
    const newBox = this.view.newMediaBoxes.find((b) => b.el === box);
    if (newBox && box.children.length === 1) {
      newBox.left = newLeft;
      newBox.top = newTop;
      box.style.left = `${newLeft}px`;
      box.style.top = `${newTop}px`;
      this.refreshSelection();
      this.view._markDirty();
      this.view._fitPage();
      return;
    }

    // Freie Bilder in bereits gespeicherten Kladde-divs lassen sich in Graph per PATCH nicht
    // direkt verschieben (positionierte divs im body sind fest) → beim Verschieben altes img
    // löschen (replace '') und ein neues div + img an der Zielposition anlegen (append).
    try {
      const fresh = await this._recreateImage(img, { left: newLeft, top: newTop, background: isBackgroundDataId(box.dataset.id) });
      this.select(fresh);
    } catch (e) {
      this.refreshSelection();
      this.onStatus(`Bild konnte nicht verschoben werden: ${e.message}`, { error: true, sticky: true });
    }
  }

  /** Bild aus seinem Container lösen; leere Hüllen aufräumen (gespeicherte Boxen bleiben versteckt für replace ''). */
  _detachImage(img) {
    let parent = img.parentElement;
    img.remove();
    const contentEl = this.view.contentEl;
    // Leer gewordene Absätze innerhalb eines Textblocks entfernen
    while (parent && parent !== contentEl && parent.parentElement !== contentEl
      && !parent.querySelector('img, object, table') && !parent.textContent.trim()) {
      const up = parent.parentElement;
      parent.remove();
      parent = up;
    }
    if (!parent || parent === contentEl) return;
    const empty = !parent.querySelector('img, object, table') && !parent.textContent.trim();
    if (!empty) return;
    const newBox = this.view.newMediaBoxes.find((b) => b.el === parent);
    const newOutline = this.view.newOutlines.find((o) => o.el === parent);
    if (newBox) {
      parent.remove();
      this.view.newMediaBoxes = this.view.newMediaBoxes.filter((b) => b !== newBox);
    } else if (newOutline) {
      parent.remove();
      this.view.newOutlines = this.view.newOutlines.filter((o) => o !== newOutline);
    } else if (parent.classList.contains('kl-mediabox')) {
      // Gespeicherter Container bleibt versteckt in this.view.containers, damit diffContainer replace '' sendet
      parent.style.display = 'none';
    }
  }

  /**
   * Bild in einer neuen Box an fester Position neu anlegen (altes Bild wird entfernt):
   * für Verschieben gespeicherter Boxen und für Hintergrund festlegen/lösen.
   */
  async _recreateImage(img, { left, top, background = false }) {
    const bin = await this._readImageBytes(img);
    const w = img.offsetWidth || Number(img.getAttribute('width')) || 300;
    const h = img.offsetHeight || Number(img.getAttribute('height')) || 200;
    const alt = img.getAttribute('alt') || 'Bild';
    const wasPrintout = img.hasAttribute('data-kl-printout');
    const pdfSource = this._pdfSources.get(img);

    this._detachImage(img);
    const fresh = this._buildImageEl({ data: bin.data, type: bin.type, width: w, height: h, name: alt });
    if (wasPrintout) fresh.setAttribute('data-kl-printout', '1');
    if (pdfSource) this._pdfSources.set(fresh, pdfSource);
    this._createBox([fresh], { left: Math.round(left), top: Math.round(top), width: w, background });
    this.view._markDirty();
    this.view._fitPage();
    return fresh;
  }

  // ---------- Hintergrund ----------
  _imageInfo(img) {
    const box = img?.parentElement;
    const contentEl = this.view.contentEl;
    const isBox = !!box && box.parentElement === contentEl && box.classList.contains('kl-mediabox');
    const newBox = isBox ? this.view.newMediaBoxes.find((b) => b.el === box) : null;
    return {
      box,
      isBox,
      newBox,
      dataId: isBox ? box.getAttribute('data-id') || '' : '',
      background: isBox && box.classList.contains('kl-bg'),
      inBody: box === contentEl,
    };
  }

  /** Bild als Hintergrund festlegen (true) oder lösen (false). */
  async setBackground(img, background) {
    if (!img?.isConnected || this.view.readOnly || this.view.saving || this._busy) return false;
    const info = this._imageInfo(img);
    const plan = backgroundTogglePlan({
      dataId: info.dataId,
      isNewBox: !!info.newBox,
      onlyChild: info.isBox && info.box.children.length === 1,
      inBody: info.inBody,
    }, background);
    if (plan === 'none') return true;
    if (plan === 'blocked') {
      this.onStatus('Direkt auf der Seite platzierte OneNote-Bilder können über Graph nicht als Hintergrund festgelegt werden', { error: true });
      return false;
    }
    this.deselect();
    if (plan === 'retag') {
      const dataId = mediaBoxDataId(info.newBox.dataId, background);
      info.newBox.dataId = dataId;
      info.box.setAttribute('data-id', dataId);
      info.box.classList.toggle('kl-bg', !!background);
    } else {
      // Gespeicherte Box/Textblock: Position und data-id sind per Graph fest → Bild entfernen und an gleicher Stelle neu anlegen
      this._busy = true;
      try {
        const pr = this.view.page.getBoundingClientRect();
        const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
        const boxRect = (info.isBox ? info.box : img).getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        const left = (boxRect.left - pr.left) / z;
        let top = ((info.isBox ? boxRect.top : ir.top) - pr.top) / z;
        const fresh = await this._recreateImage(img, { left, top, background });
        // Bild genau an alter Stelle halten (Abstände innerhalb der Box ausgleichen)
        const dy = Math.round((ir.top - fresh.getBoundingClientRect().top) / z);
        if (dy) {
          const entry = this.view.newMediaBoxes.find((b) => b.el === fresh.parentElement);
          top += dy;
          if (entry) this._setBoxPosition(entry, entry.left, Math.max(0, Math.round(top)));
        }
        if (!background) this.select(fresh);
      } catch (e) {
        this.onStatus(`Hintergrund konnte nicht geändert werden: ${e.message}`, { error: true, sticky: true });
        return false;
      } finally {
        this._busy = false;
      }
    }
    this.view._markDirty();
    this.view._fitPage();
    this.onStatus(background ? 'Als Hintergrund festgelegt' : 'Hintergrund gelöst');
    return true;
  }

  /** Hintergrundbild unter einem Seitenpunkt (Hintergründe sind für Zeiger durchlässig, daher eigener Treffertest). */
  backgroundImageAt(clientX, clientY) {
    const imgs = [...(this.view.contentEl?.querySelectorAll('.kl-bg img') || [])];
    for (let i = imgs.length - 1; i >= 0; i--) {
      const r = imgs[i].getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return imgs[i];
    }
    return null;
  }

  // ---------- Drehen ----------
  canRotate(img) {
    return !!img?.isConnected && !this.view.readOnly && img.parentElement !== this.view.contentEl && !isInkImg(img);
  }

  /** Bild/PDF-Seite um deg (90 = rechts, -90 = links, 180) drehen; Bitmap wird neu erzeugt, Speichern per replace. */
  async rotate(img, deg) {
    if (!this.canRotate(img) || this.view.saving || this._busy) {
      if (img?.parentElement === this.view.contentEl) {
        this.onStatus('Direkt auf der Seite platzierte OneNote-Bilder können über Graph nicht gedreht werden', { error: true });
      }
      return false;
    }
    const delta = normalizeRotation(deg);
    if (!delta) return true;
    this._busy = true;
    try {
      const shownW = img.offsetWidth || Number(img.getAttribute('width')) || 300;
      const shownH = img.offsetHeight || Number(img.getAttribute('height')) || 200;
      const src = this._pdfSources.get(img);
      let out;
      if (src) {
        // Frisch eingefügte PDF-Seite: mit pdf.js in neuer Drehung rendern (scharf)
        const rotation = normalizeRotation(src.rotation + delta);
        out = await renderPdfPage(src.bytes, src.pageNumber, { rotation });
        this._pdfSources.set(img, { ...src, rotation });
      } else {
        // Sonst Bitmap drehen – aus Originaldaten (data-fullres-src bzw. ungespeicherte Bytes), nicht aus der Vorschau
        out = await rotateImageBytes(await this._readImageBytes(img), delta);
      }
      const shown = rotatedDimensions(shownW, shownH, delta);
      const part = `m${uid()}`;
      const url = this._registerBinary(part, out.type, out.data);
      // Verweise auf die alte Ressource entfernen, sonst stellt serializeBlock sie wieder her
      for (const a of ['data-kl-orig-src', 'data-fullres-src', 'data-kl-orig-fullres-src', 'data-fullres-src-type', 'data-src-type', 'style']) img.removeAttribute(a);
      img.setAttribute('data-kl-part', part);
      img.setAttribute('src', url);
      img.setAttribute('width', String(Math.round(shown.width)));
      img.setAttribute('height', String(Math.round(shown.height)));
      // Erst nach dem Dekodieren stimmt das Layout (sonst misst man noch das alte Seitenverhältnis)
      await img.decode?.().catch(() => {});

      const info = this._imageInfo(img);
      if (info.newBox && info.box.children.length === 1) {
        info.newBox.width = Math.round(shown.width);
        info.box.style.width = `${Math.round(shown.width)}px`;
        this._resolveNewBoxOverlaps(info.box);
      }
      this.refreshSelection();
      this.view._markDirty();
      this.view._fitPage();
      return true;
    } catch (e) {
      this.onStatus(`Drehen fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
      return false;
    } finally {
      this._busy = false;
    }
  }

  /** Nach dem Vergrößern einer neuen Box: andere neue (noch verschiebbare) Boxen darunter wieder frei setzen. */
  _resolveNewBoxOverlaps(changedEl) {
    const others = this.view.newMediaBoxes
      .filter((b) => b.el !== changedEl && b.el.isConnected && b.top >= (this.view.newMediaBoxes.find((x) => x.el === changedEl)?.top ?? 0))
      .sort((a, b) => a.top - b.top);
    if (!others.length) return;
    const pr = this.view.page.getBoundingClientRect();
    const z = effectivePageZoom(this.view.page, this.view.zoom || 1);
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { left: (r.left - pr.left) / z, top: (r.top - pr.top) / z, width: r.width / z, height: r.height / z };
    };
    const changed = rectOf(changedEl);
    const overlapsChanged = (b) => {
      const r = rectOf(b.el);
      return r.left < changed.left + changed.width && r.left + r.width > changed.left
        && r.top < changed.top + changed.height && r.top + r.height > changed.top;
    };
    if (!others.some(overlapsChanged)) return;
    // Alle nachfolgenden neuen Boxen in ihrer Reihenfolge neu stapeln
    const els = others.map((b) => b.el);
    const occupied = this.occupiedRects(els);
    const sizes = others.map((b) => { const r = rectOf(b.el); return { width: r.width, height: r.height }; });
    others.forEach((b, i) => {
      const pos = stackBlocks([sizes[i]], { left: b.left, top: b.top }, occupied)[0];
      this._setBoxPosition(b, pos.left, pos.top);
      occupied.push({ left: pos.left, top: pos.top, ...sizes[i] });
    });
  }

  // ---------- Kontextmenü ----------
  _menuItems(img, { background = false } = {}) {
    const ro = this.view.readOnly;
    const canRot = this.canRotate(img);
    const inBody = img.parentElement === this.view.contentEl;
    const items = [
      { label: 'In Originalgröße anzeigen', click: () => this.openLightbox(img) },
      { label: 'Bild speichern unter …', click: () => this.saveImage(img) },
    ];
    if (!ro) {
      items.push(
        { separator: true },
        { label: 'Um 90° nach rechts drehen (Strg+R)', action: 'rot-right', disabled: !canRot, click: () => this.rotate(img, 90) },
        { label: 'Um 90° nach links drehen (Strg+Umschalt+R)', action: 'rot-left', disabled: !canRot, click: () => this.rotate(img, -90) },
        { label: 'Um 180° drehen', action: 'rot-180', disabled: !canRot, click: () => this.rotate(img, 180) },
        { separator: true },
        background
          ? { label: 'Hintergrund lösen', action: 'bg-unset', click: () => this.setBackground(img, false) }
          : { label: 'Als Hintergrund festlegen', action: 'bg-set', disabled: inBody, click: () => this.setBackground(img, true) },
        {
          label: `${this.pdfAsBackground ? '✓ ' : ''}PDFs als Hintergrund einfügen`,
          action: 'pdf-bg-toggle',
          click: () => {
            this.pdfAsBackground = !this.pdfAsBackground;
            this.onStatus(this.pdfAsBackground ? 'Neue PDF-Seiten werden als Hintergrund eingefügt' : 'Neue PDF-Seiten werden als normale Bilder eingefügt');
          },
        },
      );
    }
    return items;
  }

  async _showMenu(img, x, y, opts = {}) {
    const items = this._menuItems(img, opts);
    if (this.onMenu) {
      this.onMenu(x, y, items);
      return;
    }
    // Ohne Oberflächenmenü: natives Menü aus dem Hauptprozess (nur Anzeigen/Speichern)
    const choice = await window.kladde?.media?.showImageMenu?.();
    if (choice === 'lightbox') this.openLightbox(img);
    else if (choice === 'save') await this.saveImage(img);
  }

  _handleKeyDown(e) {
    if (!this.selectedImg || this.view.mode !== 'text' || this.view.readOnly || this.view.saving) return;
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.deselect();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      this.rotate(this.selectedImg, e.shiftKey ? -90 : 90);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this._deleteSelectedImage();
    }
  }

  _deleteSelectedImage() {
    const img = this.selectedImg;
    if (!img) return;
    if (img.parentElement === this.view.contentEl) {
      this.onStatus('Direkt auf der Seite platzierte OneNote-Bilder können über Graph nicht gelöscht werden', { error: true });
      return;
    }
    const parent = img.parentElement;
    img.remove();
    this.deselect();

    if (parent && parent !== this.view.contentEl) {
      const empty = !parent.querySelector('img, object') && !parent.textContent.trim();
      if (empty) {
        const newBox = this.view.newMediaBoxes.find((b) => b.el === parent);
        const newOutline = this.view.newOutlines.find((o) => o.el === parent);
        if (newBox) {
          parent.remove();
          this.view.newMediaBoxes = this.view.newMediaBoxes.filter((b) => b !== newBox);
        } else if (newOutline) {
          parent.remove();
          this.view.newOutlines = this.view.newOutlines.filter((o) => o !== newOutline);
        } else if (parent.classList.contains('kl-mediabox')) {
          parent.style.display = 'none';
        }
      }
    }
    this.view._markDirty();
    this.view._fitPage();
  }

  // ---------- Lightbox & Speichern unter ----------
  _onDblClick(e) {
    const img = e.target.closest?.('img');
    if (!this._isSelectableImg(img)) return;
    e.preventDefault();
    e.stopPropagation();
    this.openLightbox(img);
  }

  _onContextMenu(e) {
    const img = e.target.closest?.('img');
    if (this._isSelectableImg(img)) {
      e.preventDefault();
      e.stopPropagation();
      this.select(img);
      this._showMenu(img, e.clientX, e.clientY);
      return;
    }
    // Hintergrund (zeigerdurchlässig): nur auf freier Fläche bzw. Stift-Ebene, nicht über Text (dort Textmenü)
    const t = e.target;
    const free = t === this.view.page || t === this.view.contentEl || t?.tagName === 'CANVAS' || t?.closest?.('.kl-bg');
    if (!free) return;
    const bg = this.backgroundImageAt(e.clientX, e.clientY);
    if (!bg) return;
    e.preventDefault();
    e.stopPropagation();
    this._showMenu(bg, e.clientX, e.clientY, { background: true });
  }

  async _readImageBytes(img) {
    const part = img.getAttribute('data-kl-part');
    if (part && this.pendingBinaries.has(part)) {
      const bin = this.pendingBinaries.get(part);
      return { data: bin.data, type: bin.type };
    }
    const url = img.getAttribute('data-fullres-src') || img.getAttribute('src');
    if (!url) throw new Error('Keine Bildquelle vorhanden');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || 'image/png').split(';')[0].trim();
    return { data: new Uint8Array(await res.arrayBuffer()), type };
  }

  async saveImage(img) {
    try {
      const { data, type } = await this._readImageBytes(img);
      const ext = extensionForMime(type);
      const rawAlt = (img.getAttribute('alt') || 'bild').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'bild';
      const defaultName = /\.[A-Za-z0-9]{2,5}$/.test(rawAlt) ? rawAlt : `${rawAlt}.${ext}`;
      const r = await window.kladde?.media?.saveFile?.({ defaultName, type, data });
      if (r?.saved) this.onStatus(`Bild gespeichert als ${r.name}`);
    } catch (e) {
      this.onStatus(`Bild speichern fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
    }
  }

  openLightbox(img) {
    this._closeLightbox();
    const src = img.getAttribute('data-fullres-src') || img.getAttribute('src');
    if (!src) return;
    const alt = img.getAttribute('alt') || 'Bild';

    const dlg = document.createElement('dialog');
    dlg.className = 'kl-lightbox';
    dlg.setAttribute('data-kladde-ui', '');

    const bar = document.createElement('div');
    bar.className = 'kl-lightbox-bar';
    const title = document.createElement('span');
    title.className = 'kl-lightbox-title';
    title.textContent = alt;
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = 'Bild speichern unter …';
    saveBtn.addEventListener('click', () => this.saveImage(img));
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.title = 'Schließen (Esc)';
    closeBtn.addEventListener('click', () => dlg.close());
    bar.append(title, saveBtn, closeBtn);

    const stage = document.createElement('div');
    stage.className = 'kl-lightbox-stage';
    const fullImg = document.createElement('img');
    fullImg.src = src;
    fullImg.alt = alt;
    fullImg.addEventListener('click', () => stage.classList.toggle('kl-zoom-1zu1'));
    stage.append(fullImg);

    dlg.append(bar, stage);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (this._lightbox === dlg) this._lightbox = null;
    });
    document.body.append(dlg);
    this._lightbox = dlg;
    dlg.showModal();
  }

  _closeLightbox() {
    if (this._lightbox) {
      this._lightbox.close();
      this._lightbox.remove();
      this._lightbox = null;
    }
  }
}
