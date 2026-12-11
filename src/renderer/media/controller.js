// Medien-Steuerung auf der Seite: Einfügen, Drag & Drop, Zwischenablage, Auswahl/Griffe, Verschieben, Löschen, Lightbox
import { processImageFile } from './image.js';
import {
  PDF_MAX_PAGES,
  PDF_WARN_PAGES,
  classifyFile,
  extensionForMime,
  mimeFromFilename,
  scaleDimensionsByCorner,
} from './logic.js';
import { renderPdfPages } from './pdf.js';

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const isAbs = (el) => /position\s*:\s*absolute/i.test(el?.getAttribute?.('style') || '');
const isInkImg = (img) => img.classList.contains('kl-ink-replaced') || !!img.closest('[data-id^="kl-inkbox-"]');

export class MediaController {
  constructor(view, { onStatus = () => {}, onConfirm = async () => true } = {}) {
    this.view = view;
    this.onStatus = onStatus;
    this.onConfirm = onConfirm;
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
    return {
      left: Math.max(24, Math.round(e.clientX - r.left)),
      top: Math.max(80, Math.round(e.clientY - r.top)),
    };
  }

  _defaultFreePosition() {
    let maxBottom = 120;
    for (const el of this.view.contentEl?.children || []) {
      if (el.offsetHeight) maxBottom = Math.max(maxBottom, el.offsetTop + el.offsetHeight);
    }
    return {
      left: 48,
      top: Math.max(120, maxBottom + 24, Math.round(this.view.scroller.scrollTop + 60)),
    };
  }

  _insertNodes(nodes, target, defaultWidth = 600) {
    if (!nodes.length) return;
    if (target?.outline && target.outline.isConnected) {
      if (target.afterBlock && target.afterBlock.parentElement === target.outline) {
        target.afterBlock.after(...nodes);
      } else {
        target.outline.append(...nodes);
      }
    } else {
      const pos = target && Number.isFinite(target.left) ? target : this._defaultFreePosition();
      const dataId = `kl-mediabox-${uid()}`;
      const div = document.createElement('div');
      div.className = 'kl-outline kl-mediabox kl-new';
      div.setAttribute('data-id', dataId);
      div.style.cssText = `position:absolute;left:${pos.left}px;top:${pos.top}px;width:${defaultWidth}px`;
      div.append(...nodes);
      this.view.contentEl.append(div);
      this.view.newMediaBoxes.push({ el: div, dataId, left: pos.left, top: pos.top, width: defaultWidth });
    }
    this.view._markDirty();
    this.view._fitPage();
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

  async insertFiles(files, target = null) {
    if (!this.view.page || this.view.readOnly || this.view.saving || !files?.length) return;
    const insertTarget = target || this.captureCaretTarget();
    let offset = 0;

    for (const file of files) {
      const name = file.name || 'datei';
      const type = mimeFromFilename(name, file.type);
      const kind = classifyFile(name, type);

      const stepTarget = insertTarget?.outline
        ? insertTarget
        : (() => {
            const base = insertTarget && Number.isFinite(insertTarget.left) ? insertTarget : this._defaultFreePosition();
            return { left: base.left + offset * 24, top: base.top + offset * 24 };
          })();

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
          offset++;
        } catch (e) {
          this.onStatus(`Bildfehler (${name}): ${e.message}`, { error: true, sticky: true });
        }
      } else if (kind === 'pdf') {
        await this._insertPdf(file, name, stepTarget);
        offset++;
      } else {
        const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file.data);
        const nodes = this._buildAttachmentNodes({ name, type, data: bytes });
        this._insertNodes(nodes, stepTarget, 320);
        offset++;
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

      const nodes = [...this._buildAttachmentNodes({ name, type: 'application/pdf', data: bytes })];
      let maxW = 600;
      for (const p of result.pages) {
        const img = this._buildImageEl({
          data: p.data,
          type: p.type,
          width: p.displayWidth,
          height: p.displayHeight,
          name: `${name} – Seite ${p.pageNumber}`,
        });
        img.setAttribute('data-kl-printout', '1');
        nodes.push(img);
        maxW = Math.max(maxW, p.displayWidth);
      }
      this._insertNodes(nodes, target, maxW);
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
    if (!files.length) return;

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
    this.insertFiles(files, this._dropInsertionTarget(e));
  }

  // ---------- Auswahl, Skalieren, Verschieben, Löschen ----------
  _isSelectableImg(img) {
    return !!(img && img.tagName === 'IMG' && this.view.contentEl?.contains(img) && !isInkImg(img));
  }

  _isMovableFreeImg(img) {
    const box = img?.parentElement;
    if (!box || box.tagName !== 'DIV' || box.parentElement !== this.view.contentEl || !isAbs(box)) return false;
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
        if (this.selectedImg) this._openImageContextMenu(this.selectedImg);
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
    this.selOverlay.style.left = `${Math.round(ir.left - pr.left)}px`;
    this.selOverlay.style.top = `${Math.round(ir.top - pr.top)}px`;
    this.selOverlay.style.width = `${Math.max(8, Math.round(ir.width))}px`;
    this.selOverlay.style.height = `${Math.max(8, Math.round(ir.height))}px`;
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
      const { width, height } = scaleDimensionsByCorner(startW, startH, ev.clientX - startX, ev.clientY - startY, corner);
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
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      this.selOverlay.classList.add('kl-dragging');
      this.selOverlay.style.left = `${Math.max(0, Math.round(ovLeft + dx))}px`;
      this.selOverlay.style.top = `${Math.max(0, Math.round(ovTop + dy))}px`;
    };
    const onUp = async (ev) => {
      cleanup();
      if (!moved) return;
      const newLeft = Math.max(0, Math.round(origLeft + (ev.clientX - startX)));
      const newTop = Math.max(80, Math.round(origTop + (ev.clientY - startY)));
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
      const bin = await this._readImageBytes(img);
      const w = img.offsetWidth || Number(img.getAttribute('width')) || 300;
      const h = img.offsetHeight || Number(img.getAttribute('height')) || 200;
      const alt = img.getAttribute('alt') || 'Bild';
      const wasPrintout = img.hasAttribute('data-kl-printout');

      img.remove();
      if (!box.querySelector('img, object') && !box.textContent.trim()) {
        if (newBox) {
          box.remove();
          this.view.newMediaBoxes = this.view.newMediaBoxes.filter((b) => b !== newBox);
        } else {
          // Gespeicherter Container bleibt versteckt in this.view.containers, damit diffContainer replace '' sendet
          box.style.display = 'none';
        }
      }

      const fresh = this._buildImageEl({ data: bin.data, type: bin.type, width: w, height: h, name: alt });
      if (wasPrintout) fresh.setAttribute('data-kl-printout', '1');
      this._insertNodes([fresh], { left: newLeft, top: newTop }, w);
      this.select(fresh);
    } catch (e) {
      this.refreshSelection();
      this.onStatus(`Bild konnte nicht verschoben werden: ${e.message}`, { error: true, sticky: true });
    }
  }

  _handleKeyDown(e) {
    if (!this.selectedImg || this.view.mode !== 'text' || this.view.readOnly || this.view.saving) return;
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.deselect();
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
    if (!this._isSelectableImg(img)) return;
    e.preventDefault();
    e.stopPropagation();
    this.select(img);
    this._openImageContextMenu(img);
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

  async _openImageContextMenu(img) {
    const choice = await window.kladde?.media?.showImageMenu?.();
    if (choice === 'lightbox') this.openLightbox(img);
    else if (choice === 'save') await this.saveImage(img);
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
