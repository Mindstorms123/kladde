// Seitenmodus (wie Xournal++): die endlose OneNote-Seite als Blätter im DIN-Format anzeigen.
// - Seiten ohne PDF-Ausdrucke: Blätter liegen lückenlos in Seitenkoordinaten (wie bisher).
// - Seiten mit PDF-Ausdrucken: Jedes PDF-Blatt wird ein eigenes, auf Blattgröße skaliertes Blatt;
//   überlappende Tinte/Texte werden mitabgebildet, Inhalte rechts daneben folgen auf eigenen Blättern
//   darunter – rein als Darstellung in Kladde ohne die OneNote-Seite per PATCH umzubauen.
import {
  normalizeLayout, sameLayout, sheetSizePx, sheetsForContent, contentIssues, sheetIsEmpty, layoutLabel, MAX_SHEETS, SHEET_PAPER_TOP,
} from './formats.js';
import {
  detectPdfPrintouts, planPdfSheets, rawStrokeBounds, overlapWithPdf, strokeToView, strokeToPage, viewPointToPage,
} from './pdf-sheets.js';
import { normalizePaper, paperSvgMarkup, PAPER_TOP, MARGIN_X } from '../paper/patterns.js';
import { strokesBounds } from '../ink/render.js';
import { effectivePageZoom } from '../zoom-logic.js';

/** Platz unter dem letzten Blatt für „+ Blatt darunter“ */
const BELOW = 110;
/** Grauer Rand rechts neben den Blättern (Blattnummern, Warnungen) */
const RIGHT = 150;
const PDF_PAGE_ALT = /\.pdf\s*[–-]\s*seite\s+\d+/i;

const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};

function isInkReplacedOnly(el) {
  return !!el.querySelector('img.kl-ink-replaced')
    && !el.textContent.trim()
    && !el.querySelector('img:not(.kl-ink-replaced), object, table');
}

function isEmptyNewOutline(el) {
  return el.classList.contains('kl-new') && !el.textContent.trim() && !el.querySelector('img, object, table');
}

function isPdfAttachmentOnlyDom(el) {
  if (!el) return false;
  if (el.querySelector('img, table, iframe')) return false;
  const chips = [...el.querySelectorAll('.kl-attachment')];
  const objs = [...el.querySelectorAll('object')];
  const hasPdf = chips.some((c) => /\.pdf$/i.test(c.getAttribute('data-kl-name') || ''))
    || objs.some((o) => o.getAttribute('type') === 'application/pdf' || /\.pdf$/i.test(o.getAttribute('data-attachment') || ''));
  if (!hasPdf) return false;
  const clone = el.cloneNode(true);
  for (const k of [...clone.querySelectorAll('.kl-attachment, object')]) k.remove();
  return !clone.textContent.trim();
}

function hasOtherContentDom(container, pdfImg) {
  const clone = container.cloneNode(true);
  for (const img of [...clone.querySelectorAll('img')]) {
    if (img.getAttribute('src') === pdfImg.getAttribute('src') && img.getAttribute('alt') === pdfImg.getAttribute('alt')) {
      img.remove();
      break;
    }
  }
  for (const k of [...clone.querySelectorAll('.kl-attachment, object, [data-kladde-ui], [data-kl-hidden]')]) {
    if (k.classList?.contains('kl-attachment') && !/\.pdf$/i.test(k.getAttribute('data-kl-name') || '')) continue;
    k.remove();
  }
  return !!clone.textContent.trim() || !!clone.querySelector('img:not(.kl-ink-replaced), table, iframe');
}

function findSheetForPageStroke(pageStroke, plan, knownSheet) {
  if (knownSheet) return knownSheet;
  const box = rawStrokeBounds(pageStroke);
  let best = null;
  let bestArea = 0;
  for (const s of plan.sheets) {
    if (s.kind !== 'pdf' || !s.pdfRect) continue;
    const ov = overlapWithPdf(box, s.pdfRect);
    if (ov.overlaps && ov.area > bestArea) {
      bestArea = ov.area;
      best = s;
    }
  }
  if (best) return best;
  const overflow = plan.sheets.filter((s) => s.kind === 'overflow');
  if (overflow.length) {
    let closest = overflow[0];
    let minDist = Infinity;
    for (const s of overflow) {
      const sh = s.height / s.scale;
      const dist = box.top < s.dy ? s.dy - box.top : box.top > s.dy + sh ? box.top - (s.dy + sh) : 0;
      if (dist < minDist) { minDist = dist; closest = s; }
    }
    return closest;
  }
  return plan.sheets[0];
}

function plansEqualGeometry(a, b) {
  if (!a && !b) return true;
  if (!a || !b || a.isPdfMode !== b.isPdfMode || a.sheets.length !== b.sheets.length) return false;
  for (let i = 0; i < a.sheets.length; i++) {
    const u = a.sheets[i];
    const v = b.sheets[i];
    if (u.kind !== v.kind || Math.abs(u.dx - v.dx) > 1e-4 || Math.abs(u.dy - v.dy) > 1e-4
      || Math.abs(u.scale - v.scale) > 1e-6 || Math.abs(u.offsetX - v.offsetX) > 1e-4 || Math.abs(u.offsetY - v.offsetY) > 1e-4) {
      return false;
    }
  }
  return true;
}

/** Boxen (Seitenkoordinaten) aller sichtbaren Inhalte einer Seite: Titel, Container, Tinte */
export function measureContentBoxes(view) {
  const page = view.page;
  if (!page) return [];
  const pr = page.getBoundingClientRect();
  const z = effectivePageZoom(page, view.zoom || 1);
  const boxes = [];
  const add = (el, kind) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    boxes.push({ left: (r.left - pr.left) / z, top: (r.top - pr.top) / z, width: r.width / z, height: r.height / z, kind, el });
  };
  if (view.titleInput?.parentElement) add(view.titleInput.parentElement, 'title');
  for (const el of view.contentEl?.children || []) {
    if (el.nodeType !== 1 || el.hasAttribute('data-kl-hidden') || el.classList.contains('kl-inkdata')) continue;
    if (isInkReplacedOnly(el) || isEmptyNewOutline(el)) continue;
    add(el, 'block');
  }
  const baseStrokes = view.getPageBaseStrokes?.() ?? view.baseInk?.getStrokes?.() ?? [];
  const editStrokes = view.getPageEditStrokes?.() ?? view.editInk?.getStrokes?.() ?? [];
  for (const s of [...baseStrokes, ...editStrokes]) {
    const b = strokesBounds([s]);
    if (b.width > 0 || b.height > 0) boxes.push({ left: b.left, top: b.top, width: Math.max(1, b.width), height: Math.max(1, b.height), kind: 'ink' });
  }
  return boxes;
}

export class SeitenController {
  constructor(view, { onChange = () => {} } = {}) {
    this.view = view;
    this.onChange = onChange;
    this.layout = null;
    this.layoutBase = null;
    this.effective = 0;
    this.issues = [];
    this.sheetPlan = null;
    this._appliedPlan = null;
    this._lastLayoutState = null;
    this._styledEls = [];
    this._splitContainers = [];
    this._scrollLeftBefore = null;
    this._suspended = 0;
    this._applying = false;
    this._raf = 0;
    this._onImgLoad = () => this.refresh();
  }

  /** Beim Anzeigen einer Seite */
  attach(page, { layout = null, layoutBase = null } = {}) {
    this.clear();
    this.page = page;
    this.layout = normalizeLayout(layout);
    this.layoutBase = normalizeLayout(layoutBase);
    this._scrollLeftBefore = null;
    this.bg = h('div', { class: 'kl-blaetter', 'data-kladde-ui': '', 'aria-hidden': 'true' });
    this.ui = h('div', { class: 'kl-blatt-ui', 'data-kladde-ui': '' });
    page.prepend(this.bg);
    page.append(this.ui);
    this._mo = new MutationObserver(() => {
      if (this._applying || this._suspended > 0) return;
      this.refresh();
    });
    if (this.view.contentEl) {
      this._mo.observe(this.view.contentEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'width', 'height', 'src'] });
      this.view.contentEl.addEventListener('load', this._onImgLoad, true);
    }
    this._render(true);
  }

  clear() {
    cancelAnimationFrame(this._raf);
    this._mo?.disconnect();
    this._mo = null;
    if (this.view.contentEl) this.view.contentEl.removeEventListener('load', this._onImgLoad, true);
    this._clearVisualTransforms();
    this.bg?.remove();
    this.ui?.remove();
    this.bg = this.ui = this.page = null;
    this.layout = this.layoutBase = null;
    this.sheetPlan = this._appliedPlan = this._lastLayoutState = null;
    this._scrollLeftBefore = null;
    this._suspended = 0;
    this.effective = 0;
    this.issues = [];
    this._rendered = '';
  }

  active() { return !!this.layout && !!this.page; }
  isMapped() { return !!this.sheetPlan?.isPdfMode && this._suspended === 0; }
  getLayout() { return this.layout; }
  isDirty() { return !sameLayout(this.layout, this.layoutBase); }
  sheetCount() { return this.layout ? this.effective || this.layout.sheets : 0; }
  label() { return layoutLabel(this.layout, this.sheetCount()); }

  /** Ansichtskoordinate → Seitenkoordinate (im PDF-Seitenmodus) */
  viewToPage(x, y) {
    if (!this._appliedPlan?.isPdfMode) return { x, y };
    return viewPointToPage({ x, y }, this._appliedPlan.sheets, this._appliedPlan.height);
  }

  /** Striche aus Ansichtskoordinaten der Bearbeitungsebene zurück in Seitenkoordinaten rechnen */
  strokesToPage(strokes) {
    if (!this._appliedPlan?.isPdfMode) return strokes;
    const { sheets, height } = this._appliedPlan;
    return (strokes || []).map((s) => strokeToPage(s, sheets, height));
  }

  /** Einstellung ändern (null = endlose Seite) */
  setLayout(layout) {
    const wasActive = !!this.layout;
    const next = normalizeLayout(layout);
    const sc = this.view.scroller;
    if (!wasActive && next && sc) {
      this._scrollLeftBefore = sc.scrollLeft;
      sc.scrollLeft = 0;
    }
    this.layout = next;
    this._render(true);
    this.view._fitPage();
    if (wasActive && !next && sc) {
      sc.scrollLeft = this._scrollLeftBefore ?? 0;
      this._scrollLeftBefore = null;
    }
    this.onChange();
  }

  /** Nach dem Speichern: übertragener Stand */
  markSaved(layoutAfter) {
    this.layoutBase = normalizeLayout(layoutAfter);
  }

  addSheet() {
    if (!this.layout) return false;
    const n = Math.min(MAX_SHEETS, this.sheetCount() + 1);
    this.setLayout({ ...this.layout, sheets: n });
    // Neues Blatt sichtbar machen (horizontale Scrollposition unverändert lassen)
    const { height } = sheetSizePx(this.layout.format, this.layout.orientation);
    const sc = this.view.scroller;
    const pageTop = this.page.offsetTop;
    const z = effectivePageZoom(this.page, this.view.zoom || 1);
    if (sc) sc.scrollTo({ left: sc.scrollLeft, top: pageTop + ((n - 1) * height - 40) * z, behavior: 'smooth' });
    return true;
  }

  canRemoveLast() {
    const n = this.sheetCount();
    if (!this.layout || n <= 1) return false;
    if (this.sheetPlan?.isPdfMode) return this.canRemoveLastQuick(n);
    return sheetIsEmpty(this.layout, n - 1, measureContentBoxes(this.view));
  }

  removeLastSheet() {
    if (!this.canRemoveLast()) return false;
    this.setLayout({ ...this.layout, sheets: this.sheetCount() - 1 });
    return true;
  }

  /** Mindestgröße der Seite im Seitenmodus (von PageView._fitPage) */
  fitSize(w, h) {
    if (!this.active()) return { w, h };
    const { width, height } = sheetSizePx(this.layout.format, this.layout.orientation);
    if (this.sheetPlan?.isPdfMode) {
      return { w: width + RIGHT, h: this.sheetCount() * height + BELOW };
    }
    const boxes = this._boxes || [];
    let right = 0;
    for (const b of boxes) right = Math.max(right, b.left + b.width);
    return { w: Math.max(width + RIGHT, Math.ceil(right) + 60), h: this.sheetCount() * height + BELOW };
  }

  /** Visuelle Transformationen kurzzeitig aussetzen (z. B. für Export-Schnappschuss in Seitenkoordinaten) */
  suspendMapping(suspend) {
    if (suspend) {
      this._suspended++;
      if (this._suspended === 1 && this._appliedPlan?.isPdfMode) {
        this._clearVisualTransforms();
        this.page?.classList.remove('kl-seitenmodus-pdf');
      }
    } else {
      this._suspended = Math.max(0, this._suspended - 1);
      if (this._suspended === 0 && this._lastLayoutState?.plan?.isPdfMode) {
        this._applyDomMapping(this._lastLayoutState.plan, this._lastLayoutState.blocks, this._lastLayoutState.splitContainers);
        this.page?.classList.add('kl-seitenmodus-pdf');
      }
    }
  }

  /** Neu zeichnen (gebündelt pro Bild) – nach Inhalts-/Tintenänderungen */
  refresh() {
    if (!this.page || this._suspended > 0) return;
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(() => {
      if (this.view.editInk?.hasActiveInteraction?.()) {
        this.refresh();
        return;
      }
      this._render(false);
    });
  }

  _clearVisualTransforms() {
    this._applying = true;
    try {
      for (const el of this._styledEls) {
        if (!el?.isConnected) continue;
        if (el.hasAttribute('data-kl-sheet-styled')) {
          const orig = el.getAttribute('data-kl-orig-style');
          if (orig) el.setAttribute('style', orig);
          else el.removeAttribute('style');
          el.removeAttribute('data-kl-orig-style');
          el.removeAttribute('data-kl-sheet-styled');
        }
      }
      for (const div of this._splitContainers) div?.classList?.remove('kl-blatt-split');
      this._styledEls = [];
      this._splitContainers = [];
    } finally {
      this._applying = false;
    }
  }

  _setElementTransform(el, tx, ty, scale, { hidden = false } = {}) {
    if (!el) return;
    if (!el.hasAttribute('data-kl-sheet-styled')) {
      el.setAttribute('data-kl-orig-style', el.getAttribute('style') || '');
      el.setAttribute('data-kl-sheet-styled', '1');
    }
    el.style.transformOrigin = '0 0';
    el.style.transform = scale === 1
      ? `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)`
      : `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${scale.toFixed(6)})`;
    if (hidden) el.style.display = 'none';
    this._styledEls.push(el);
  }

  _applyDomMapping(plan, blocks, splitContainers) {
    this._applying = true;
    try {
      for (const div of splitContainers) {
        div.classList.add('kl-blatt-split');
        this._splitContainers.push(div);
      }
      const placed = new Set();
      for (const sheet of plan.sheets) {
        for (const bIdx of sheet.blockIndices) {
          const b = blocks[bIdx];
          if (!b?.el) continue;
          placed.add(bIdx);
          const targetX = sheet.offsetX + (b.left - sheet.dx) * sheet.scale;
          const targetY = sheet.index * sheet.height + sheet.offsetY + (b.top - sheet.dy) * sheet.scale;
          this._setElementTransform(b.el, targetX - b.left, targetY - b.top, sheet.scale);
        }
      }
      // PDF-Anhangs-Chip (falls alleinstehend) über dem ersten Blatt neben dem Titel erreichbar halten
      let chipOffset = 0;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (placed.has(i) || !b?.el || !b.isPdfAttachmentOnly) continue;
        const targetX = Math.max(0, plan.width - Math.max(160, b.width) - chipOffset);
        const targetY = -56;
        chipOffset += Math.max(140, b.width) + 8;
        this._setElementTransform(b.el, targetX - b.left, targetY - b.top, 1);
      }
    } finally {
      this._applying = false;
    }
  }

  _measureRawItems() {
    const page = this.page;
    const contentEl = this.view.contentEl;
    const pr = page.getBoundingClientRect();
    const z = effectivePageZoom(page, this.view.zoom || 1);
    const rel = (el) => {
      const r = el.getBoundingClientRect();
      return { left: (r.left - pr.left) / z, top: (r.top - pr.top) / z, width: r.width / z, height: r.height / z };
    };

    const hasPdfAttachment = !!contentEl?.querySelector('object[type="application/pdf"], object[data-attachment$=".pdf" i]');
    const imgDescs = [];
    for (const img of contentEl?.querySelectorAll('img') || []) {
      if (img.closest('[data-kladde-ui], [data-kl-hidden], .kl-inkdata')) continue;
      const r = rel(img);
      if (!r.width || !r.height) continue;
      const alt = img.getAttribute('alt') || '';
      imgDescs.push({
        imgEl: img,
        ...r,
        alt,
        isPrintout: img.hasAttribute('data-kl-printout') || PDF_PAGE_ALT.test(alt),
        isInkReplaced: img.classList.contains('kl-ink-replaced'),
        isHtmlPreview: (img.getAttribute('data-id') || '').startsWith('kl-htmlimg-'),
      });
    }
    const pdfImgSet = new Set(detectPdfPrintouts(imgDescs, { hasPdfAttachment }).map((d) => d.imgEl));

    const blocks = [];
    const splitContainers = [];
    for (const el of contentEl?.children || []) {
      if (el.nodeType !== 1 || el.hasAttribute('data-kl-hidden') || el.hasAttribute('data-kladde-ui') || el.classList.contains('kl-inkdata')) continue;
      if (isInkReplacedOnly(el) || isEmptyNewOutline(el)) continue;

      if (el.tagName === 'IMG') {
        const r = rel(el);
        if (!r.width || !r.height) continue;
        const isPdf = pdfImgSet.has(el);
        blocks.push({ el, ...r, kind: isPdf ? 'pdf' : 'image', pdfRect: isPdf ? r : null });
        continue;
      }

      const innerPdfs = el.tagName === 'DIV' ? [...el.querySelectorAll('img')].filter((i) => pdfImgSet.has(i)) : [];
      if (innerPdfs.length === 1 && !hasOtherContentDom(el, innerPdfs[0])) {
        const r = rel(el);
        if (r.width && r.height) blocks.push({ el, ...r, kind: 'pdf', pdfRect: rel(innerPdfs[0]) });
      } else if (innerPdfs.length >= 1) {
        splitContainers.push(el);
        for (const child of [...el.children]) {
          if (child.nodeType !== 1 || child.hasAttribute('data-kladde-ui') || child.hasAttribute('data-kl-hidden')) continue;
          if (isInkReplacedOnly(child)) continue;
          const r = rel(child);
          if (!r.width || !r.height) continue;
          const childPdfs = child.tagName === 'IMG'
            ? (pdfImgSet.has(child) ? [child] : [])
            : [...child.querySelectorAll('img')].filter((i) => pdfImgSet.has(i));
          if (childPdfs.length === 1) {
            blocks.push({ el: child, ...r, kind: 'pdf', pdfRect: rel(childPdfs[0]) });
          } else {
            blocks.push({ el: child, ...r, kind: 'block', isPdfAttachmentOnly: isPdfAttachmentOnlyDom(child) });
          }
        }
      } else {
        const r = rel(el);
        if (r.width && r.height) {
          blocks.push({ el, ...r, kind: 'block', isPdfAttachmentOnly: isPdfAttachmentOnlyDom(el) });
        }
      }
    }

    const titleBox = this.view.titleInput?.parentElement ? { ...rel(this.view.titleInput.parentElement), kind: 'title', el: this.view.titleInput.parentElement } : null;
    return { blocks, splitContainers, hasPdfAttachment, titleBox };
  }

  _restorePageCoordsOnInk(baseStrokes) {
    const prevPlan = this._appliedPlan;
    if (!prevPlan?.isPdfMode) return;
    this.view.baseInk?.setStrokes(baseStrokes);
    this.view.editInk?.remapStrokes((s) => strokeToPage(s, prevPlan.sheets, prevPlan.height));
  }

  _render(force) {
    const page = this.page;
    if (!page) return;
    this._clearVisualTransforms();
    page.classList.toggle('kl-seitenmodus', !!this.layout);
    const baseStrokes = this.view.getPageBaseStrokes?.() ?? [];

    const wasPdf = page.classList.contains('kl-seitenmodus-pdf');
    if (!this.layout) {
      page.classList.remove('kl-seitenmodus-pdf');
      this._restorePageCoordsOnInk(baseStrokes);
      this._appliedPlan = null;
      this.sheetPlan = null;
      this._lastLayoutState = null;
      this.bg.replaceChildren();
      this.ui.replaceChildren();
      this._rendered = '';
      this.effective = 0;
      this.issues = [];
      if (wasPdf) this.view._syncZoomLayout?.();
      return;
    }

    const prevPlan = this._appliedPlan;
    const editStrokesPage = prevPlan?.isPdfMode
      ? this.strokesToPage(this.view.editInk?.getStrokes?.() || [])
      : (this.view.editInk?.getStrokes?.() || []);

    const { blocks, splitContainers, hasPdfAttachment, titleBox } = this._measureRawItems();
    const allStrokes = [...baseStrokes, ...editStrokesPage];
    const plan = planPdfSheets({ layout: this.layout, blocks, strokes: allStrokes, hasPdfAttachment });

    const paper = normalizePaper(this.view.paper);
    const before = this.effective;

    if (plan.isPdfMode) {
      page.classList.add('kl-seitenmodus-pdf');
      this.sheetPlan = plan;
      this.effective = plan.sheets.length;
      this.issues = [];

      const sheetKinds = plan.sheets.map((s) => s.kind);
      const key = JSON.stringify([this.layout, this.effective, paper, sheetKinds]);
      if (force || key !== this._rendered) {
        this._renderSheets(paper, plan.sheets);
        this._rendered = key;
      }

      this._applyDomMapping(plan, blocks, splitContainers);
      this._lastLayoutState = { plan, blocks, splitContainers };

      // Base-Tinte (OneNote InkML) in Blattkoordinaten abbilden
      const baseCount = baseStrokes.length;
      const baseSheetOf = new Map();
      const editSheetOf = new Map();
      for (const s of plan.sheets) {
        for (const idx of s.strokeIndices) {
          if (idx < baseCount) baseSheetOf.set(idx, s);
          else editSheetOf.set(editStrokesPage[idx - baseCount]?.id, s);
        }
      }
      const mappedBase = baseStrokes.map((s, idx) => strokeToView(s, baseSheetOf.get(idx) || plan.sheets[0]));
      if (force || !plansEqualGeometry(prevPlan, plan)) {
        this.view.baseInk?.setStrokes(mappedBase);
      }

      // Edit-Tinte in Blattkoordinaten abbilden (nur wenn sich Abbildungen geändert haben)
      if (!plansEqualGeometry(prevPlan, plan)) {
        this.view.editInk?.remapStrokes((s) => {
          const pageS = prevPlan?.isPdfMode ? strokeToPage(s, prevPlan.sheets, prevPlan.height) : s;
          const target = findSheetForPageStroke(pageS, plan, editSheetOf.get(pageS.id));
          return strokeToView(pageS, target);
        });
      }
      this._appliedPlan = plan;
    } else {
      page.classList.remove('kl-seitenmodus-pdf');
      if (prevPlan?.isPdfMode) this._restorePageCoordsOnInk(baseStrokes);
      this._appliedPlan = null;
      this.sheetPlan = null;
      this._lastLayoutState = null;

      const rawBoxes = [];
      if (titleBox) rawBoxes.push(titleBox);
      for (const b of blocks) rawBoxes.push({ left: b.left, top: b.top, width: b.width, height: b.height, kind: b.kind, el: b.el });
      for (const s of allStrokes) {
        const b = strokesBounds([s]);
        if (b.width > 0 || b.height > 0) rawBoxes.push({ left: b.left, top: b.top, width: Math.max(1, b.width), height: Math.max(1, b.height), kind: 'ink' });
      }
      this._boxes = rawBoxes;
      let bottom = 0;
      for (const b of rawBoxes) bottom = Math.max(bottom, b.top + b.height);
      this.effective = sheetsForContent(this.layout, bottom);
      this.issues = contentIssues(this.layout, rawBoxes.filter((b) => b.kind !== 'title'));
      const key = JSON.stringify([this.layout, this.effective, paper]);
      if (force || key !== this._rendered) {
        this._renderSheets(paper);
        this._rendered = key;
      }
    }

    this._renderUi();
    const isPdf = page.classList.contains('kl-seitenmodus-pdf');
    if (before !== this.effective && !force) this.view._fitPage();
    else if (wasPdf !== isPdf) this.view._syncZoomLayout?.();
  }

  _renderSheets(paper, pdfSheets = null) {
    const { width, height } = sheetSizePx(this.layout.format, this.layout.orientation);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.effective; i++) {
      const sheet = h('div', { class: 'kl-blatt', style: `top:${i * height}px;width:${width}px;height:${height}px` });
      const kind = pdfSheets?.[i]?.kind;
      if (paper && kind !== 'pdf') {
        const top = !pdfSheets && i === 0 ? PAPER_TOP : SHEET_PAPER_TOP;
        // Eigenes Markup (Konstanten), keine Nutzereingaben
        sheet.innerHTML = paperSvgMarkup(paper, { top, marginX: MARGIN_X, id: `kl-blatt-muster-${i}` });
      }
      frag.append(sheet);
    }
    this.bg.replaceChildren(frag);
  }

  _renderUi() {
    const { width, height } = sheetSizePx(this.layout.format, this.layout.orientation);
    const n = this.effective;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      frag.append(h('div', { class: 'kl-blatt-nr', style: `left:${width + 12}px;top:${i * height + 8}px`, text: `${i + 1} / ${n}` }));
      if (i > 0) frag.append(h('div', { class: 'kl-blatt-schnitt', style: `top:${i * height}px;width:${width}px` }));
    }
    frag.append(h('div', { class: 'kl-blatt-format', style: `left:${width + 12}px;top:${28}px`, text: `${this.layout.format} ${this.layout.orientation === 'landscape' ? 'quer' : 'hoch'}` }));
    // Warnungen: über eine Blattgrenze oder rechts über das Blatt hinaus
    for (const is of this.issues) {
      const b = is.box;
      if (is.kind === 'cross') {
        frag.append(h('div', {
          class: 'kl-blatt-warnung kreuzt',
          style: `left:${width + 4}px;top:${Math.round(b.top)}px;height:${Math.round(b.height)}px`,
          title: 'Inhalt liegt über einer Blattgrenze – wird beim Drucken geteilt',
        }));
      } else {
        frag.append(h('div', {
          class: 'kl-blatt-warnung aussen',
          style: `left:${width}px;top:${Math.round(b.top)}px;width:${Math.max(4, Math.round(b.left + b.width - width))}px;height:${Math.round(b.height)}px`,
          title: 'Inhalt ragt rechts über das Blatt hinaus – wird beim Drucken abgeschnitten',
        }));
      }
    }
    const crossing = this.issues.filter((x) => x.kind === 'cross').length;
    const outside = this.issues.filter((x) => x.kind === 'outside').length;
    if (crossing || outside) {
      const parts = [];
      if (crossing) parts.push(`${crossing}× über Blattgrenze`);
      if (outside) parts.push(`${outside}× außerhalb`);
      frag.append(h('div', {
        class: 'kl-blatt-hinweis',
        style: `left:${width + 12}px;top:${48}px`,
        text: `⚠ ${parts.join(', ')}`,
        title: 'Orange markiert: Inhalt über einer Blattgrenze wird beim Drucken geteilt, Inhalt rechts außerhalb des Blatts abgeschnitten.',
      }));
    }
    const actions = h('div', { class: 'kl-blatt-aktionen', style: `top:${n * height + 16}px;width:${width}px` },
      h('button', { type: 'button', class: 'kl-blatt-neu', title: 'Neues Blatt unter dem letzten anfügen', onclick: (e) => { e.stopPropagation(); this.addSheet(); } }, '+ Blatt darunter'),
      h('button', {
        type: 'button',
        class: 'kl-blatt-weg',
        title: 'Letztes Blatt entfernen (nur wenn es leer ist)',
        ...(this.canRemoveLastQuick(n) ? {} : { disabled: '' }),
        onclick: (e) => { e.stopPropagation(); this.removeLastSheet(); },
      }, '− Letztes Blatt'));
    if (this.view.readOnly) actions.hidden = true;
    frag.append(actions);
    this.ui.replaceChildren(frag);
  }

  canRemoveLastQuick(n) {
    if (n <= 1) return false;
    if (this.sheetPlan?.isPdfMode) {
      const last = this.sheetPlan.sheets[n - 1];
      if (!last || last.blockIndices.length > 0) return false;
      const { height } = sheetSizePx(this.layout.format, this.layout.orientation);
      const y0 = (n - 1) * height;
      const hasEditStrokes = (this.view.editInk?.getStrokes?.() || []).some((s) => {
        const b = strokesBounds([s]);
        return b.height > 0 && b.top < y0 + height && b.top + b.height > y0;
      });
      return !hasEditStrokes && last.strokeIndices.length === 0;
    }
    return sheetIsEmpty(this.layout, n - 1, this._boxes || []);
  }
}
