// Seitenmodus (wie Xournal++): die endlose OneNote-Seite als Blätter im DIN-Format anzeigen.
// Blätter liegen lückenlos in Seitenkoordinaten (siehe formats.js) – nichts am Inhalt wird verschoben.
// Hintergrund (weiße Blätter, Papiermuster je Blatt, Schnittlinien) liegt hinter Text und Tinte,
// Bedienelemente (Blattnummern, Warnmarken, „+ Blatt darunter“) in einer eigenen Ebene darüber.
import {
  normalizeLayout, sameLayout, sheetSizePx, sheetsForContent, contentIssues, sheetIsEmpty, layoutLabel, MAX_SHEETS, SHEET_PAPER_TOP,
} from './formats.js';
import { normalizePaper, paperSvgMarkup, PAPER_TOP, MARGIN_X } from '../paper/patterns.js';
import { strokesBounds } from '../ink/render.js';

/** Platz unter dem letzten Blatt für „+ Blatt darunter“ */
const BELOW = 110;
/** Grauer Rand rechts neben den Blättern (Blattnummern, Warnungen) */
const RIGHT = 150;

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

/** Boxen (Seitenkoordinaten) aller sichtbaren Inhalte einer Seite: Titel, Container, Tinte */
export function measureContentBoxes(view) {
  const page = view.page;
  if (!page) return [];
  const pr = page.getBoundingClientRect();
  const boxes = [];
  const add = (el, kind) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    boxes.push({ left: r.left - pr.left, top: r.top - pr.top, width: r.width, height: r.height, kind, el });
  };
  if (view.titleInput?.parentElement) add(view.titleInput.parentElement, 'title');
  for (const el of view.contentEl?.children || []) {
    if (el.nodeType !== 1 || el.hasAttribute('data-kl-hidden') || el.classList.contains('kl-inkdata')) continue;
    // Zeichnungsbild, das in Kladde als Vektor angezeigt wird (zählt über die Tinte)
    if (el.querySelector('img.kl-ink-replaced') && !el.textContent.trim() && !el.querySelector('img:not(.kl-ink-replaced), object, table')) continue;
    // Leere neue Textblöcke (nur Cursor) zählen nicht
    if (el.classList.contains('kl-new') && !el.textContent.trim() && !el.querySelector('img, object, table')) continue;
    add(el, 'block');
  }
  for (const layer of [view.baseInk, view.editInk]) {
    for (const s of layer?.getStrokes?.() || []) {
      const b = strokesBounds([s]);
      if (b.width > 0 || b.height > 0) boxes.push({ left: b.left, top: b.top, width: Math.max(1, b.width), height: Math.max(1, b.height), kind: 'ink' });
    }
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
    this._raf = 0;
  }

  /** Beim Anzeigen einer Seite */
  attach(page, { layout = null, layoutBase = null } = {}) {
    this.clear();
    this.page = page;
    this.layout = normalizeLayout(layout);
    this.layoutBase = normalizeLayout(layoutBase);
    this.bg = h('div', { class: 'kl-blaetter', 'data-kladde-ui': '', 'aria-hidden': 'true' });
    this.ui = h('div', { class: 'kl-blatt-ui', 'data-kladde-ui': '' });
    page.prepend(this.bg);
    page.append(this.ui);
    this._mo = new MutationObserver(() => this.refresh());
    if (this.view.contentEl) {
      this._mo.observe(this.view.contentEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'width', 'height', 'src'] });
    }
    this._render(true);
  }

  clear() {
    cancelAnimationFrame(this._raf);
    this._mo?.disconnect();
    this._mo = null;
    this.bg?.remove();
    this.ui?.remove();
    this.bg = this.ui = this.page = null;
    this.layout = this.layoutBase = null;
    this.effective = 0;
    this.issues = [];
    this._rendered = '';
  }

  active() { return !!this.layout && !!this.page; }
  getLayout() { return this.layout; }
  isDirty() { return !sameLayout(this.layout, this.layoutBase); }
  sheetCount() { return this.layout ? this.effective || this.layout.sheets : 0; }
  label() { return layoutLabel(this.layout, this.sheetCount()); }

  /** Einstellung ändern (null = endlose Seite) */
  setLayout(layout) {
    this.layout = normalizeLayout(layout);
    this._render(true);
    this.view._fitPage();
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
    // Neues Blatt sichtbar machen
    const { height } = sheetSizePx(this.layout.format, this.layout.orientation);
    const sc = this.view.scroller;
    const pageTop = this.page.offsetTop;
    if (sc) sc.scrollTo({ top: pageTop + (n - 1) * height - 40, behavior: 'smooth' });
    return true;
  }

  canRemoveLast() {
    const n = this.sheetCount();
    return !!this.layout && n > 1 && sheetIsEmpty(this.layout, n - 1, measureContentBoxes(this.view));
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
    const boxes = this._boxes || [];
    let right = 0;
    for (const b of boxes) right = Math.max(right, b.left + b.width);
    return { w: Math.max(width + RIGHT, Math.ceil(right) + 60), h: this.sheetCount() * height + BELOW };
  }

  /** Neu zeichnen (gebündelt pro Bild) – nach Inhalts-/Tintenänderungen */
  refresh() {
    if (!this.page) return;
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(() => this._render(false));
  }

  _render(force) {
    const page = this.page;
    if (!page) return;
    page.classList.toggle('kl-seitenmodus', !!this.layout);
    if (!this.layout) {
      this.bg.replaceChildren();
      this.ui.replaceChildren();
      this._rendered = '';
      this.effective = 0;
      this.issues = [];
      return;
    }
    const boxes = measureContentBoxes(this.view);
    this._boxes = boxes;
    let bottom = 0;
    for (const b of boxes) bottom = Math.max(bottom, b.top + b.height);
    const before = this.effective;
    this.effective = sheetsForContent(this.layout, bottom);
    this.issues = contentIssues(this.layout, boxes.filter((b) => b.kind !== 'title'));
    const paper = normalizePaper(this.view.paper);
    const key = JSON.stringify([this.layout, this.effective, paper]);
    if (force || key !== this._rendered) {
      this._renderSheets(paper);
      this._rendered = key;
    }
    this._renderUi();
    if (before !== this.effective && !force) this.view._fitPage();
  }

  _renderSheets(paper) {
    const { width, height } = sheetSizePx(this.layout.format, this.layout.orientation);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.effective; i++) {
      const sheet = h('div', { class: 'kl-blatt', style: `top:${i * height}px;width:${width}px;height:${height}px` });
      if (paper) {
        // Eigenes Markup (Konstanten), keine Nutzereingaben
        sheet.innerHTML = paperSvgMarkup(paper, { top: i === 0 ? PAPER_TOP : SHEET_PAPER_TOP, marginX: MARGIN_X, id: `kl-blatt-muster-${i}` });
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
    return n > 1 && sheetIsEmpty(this.layout, n - 1, this._boxes || []);
  }
}
