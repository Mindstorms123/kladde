// Anzeige und Bearbeitung einer OneNote-Seite (Text + Stift)
import { InkLayer } from './ink/ink-layer.js';
import { parseInkML } from './ink/inkml.js';
import { clusterStrokes, strokesBounds, renderStrokesToPNG } from './ink/render.js';
import {
  diffContainer, titleCommand, newOutlineCommand, newMediaBoxCommand, newInkCommand, replaceInkCommand, deleteInkCommand,
} from './patch.js';
import { MediaController } from './media/controller.js';
import { collectReferencedParts } from './media/logic.js';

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
        // Dateianhang: nicht einbetten, sondern als Hinweis anzeigen
        const orig = child.getAttribute('data') || '';
        const r = resUrl(orig) || (/^data:/i.test(orig) ? orig : '');
        const name = child.getAttribute('data-attachment') || 'Anhang';
        child.removeAttribute('data');
        child.setAttribute('data-kl-hidden', '');
        if (r) child.setAttribute('data-kl-res', r);
        const chip = document.createElement('span');
        chip.className = 'kl-attachment';
        chip.setAttribute('data-kladde-ui', '');
        chip.setAttribute('contenteditable', 'false');
        if (r) chip.setAttribute('data-kl-res', r);
        if (isAbs(child)) {
          chip.style.position = 'absolute';
          if (child.style.left) chip.style.left = child.style.left;
          if (child.style.top) chip.style.top = child.style.top;
        }
        chip.textContent = `📎 ${name}`;
        child.after(chip);
      }
      walk(child);
    }
  };
  walk(root);
}

let inertDoc = null;
/** Block für den Vergleich/Versand serialisieren (ohne unsere Hilfsattribute, ohne id). */
function serialize(el) {
  // Inertes Dokument verhindert, dass Chromium beim Setzen von src="name:..." oder Graph-URLs lädt (CSP)
  inertDoc ||= document.implementation.createHTMLDocument('');
  const c = inertDoc.importNode(el, true);
  const clean = (n) => {
    if (n.nodeType !== 1) return;
    n.removeAttribute('id');
    n.removeAttribute('contenteditable');
    n.removeAttribute('data-kl-hidden');
    n.removeAttribute('data-kl-res');
    n.removeAttribute('data-kl-printout');
    n.removeAttribute('draggable');
    if (n.tagName === 'A') { n.removeAttribute('target'); n.removeAttribute('rel'); }
    if (n.hasAttribute('data-kl-orig-src')) { n.setAttribute('src', n.getAttribute('data-kl-orig-src')); n.removeAttribute('data-kl-orig-src'); }
    if (n.hasAttribute('data-kl-orig-fullres-src')) { n.setAttribute('data-fullres-src', n.getAttribute('data-kl-orig-fullres-src')); n.removeAttribute('data-kl-orig-fullres-src'); }
    if (n.hasAttribute('data-kl-part')) {
      const part = n.getAttribute('data-kl-part');
      if (n.tagName === 'IMG') n.setAttribute('src', `name:${part}`);
      else if (n.tagName === 'OBJECT') n.setAttribute('data', `name:${part}`);
      n.removeAttribute('data-kl-part');
    }
    for (const k of [...n.querySelectorAll('[data-kladde-ui]')]) k.remove();
    [...n.children].forEach(clean);
  };
  clean(c);
  return c.outerHTML;
}

function blocksOf(container) {
  const out = [];
  for (const node of [...container.childNodes]) {
    if (node.nodeType === 3) {
      if (node.textContent.trim()) out.push({ id: null, html: `<p>${node.textContent.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]))}</p>` });
      continue;
    }
    if (node.nodeType !== 1 || node.hasAttribute('data-kladde-ui')) continue;
    if (node.tagName === 'BR') continue;
    out.push({ id: node.getAttribute('id') || null, html: serialize(node) });
  }
  return out;
}

const isAbs = (el) => /position\s*:\s*absolute/i.test(el.getAttribute('style') || '');

export class PageView {
  constructor(scroller, { onDirty = () => {}, onModeChange = () => {}, onStatus = () => {}, onConfirm = async () => true } = {}) {
    this.scroller = scroller;
    this.onDirty = onDirty;
    this.onModeChange = onModeChange;
    this.mode = 'text';
    this.autoPen = true;
    this.tool = { kind: 'pen', color: '#1d2a44', width: 2.2 };
    this.page = null;
    this._dirtyText = false;
    this.media = new MediaController(this, { onStatus, onConfirm });
    document.execCommand('defaultParagraphSeparator', false, 'p');
  }

  clear() {
    this.media?.clear();
    this.baseInk?.destroy();
    this.editInk?.destroy();
    this.baseInk = this.editInk = null;
    this.scroller.replaceChildren();
    this.page = null;
    this._dirtyText = false;
  }

  /**
   * @param meta {id,title}
   * @param content {html, inkml}
   * @param localInk {groups:{[gid]:{strokes,left,top,width,height}}}
   * @param readOnly offline/zwischengespeichert
   */
  show(meta, content, localInk, { readOnly = false } = {}) {
    this.clear();
    this.meta = meta;
    this.readOnly = readOnly;
    const doc = new DOMParser().parseFromString(content.html || '', 'text/html');
    const title = doc.querySelector('title')?.textContent ?? meta.title ?? '';
    this.originalTitle = title;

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
    const date = doc.querySelector('meta[name="created"]')?.getAttribute('content');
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
    this.scroller.append(page);
    this.page = page;
    this.contentEl = contentEl;

    // Container (Outlines) bestimmen und Ausgangszustand merken
    this.containers = [];
    for (const el of [...contentEl.children]) {
      if (el.tagName === 'DIV') {
        const target = el.getAttribute('id') || (el.getAttribute('data-id') ? `#${el.getAttribute('data-id')}` : null);
        if (!target) continue;
        const dataId = el.getAttribute('data-id') || '';
        if (dataId.startsWith('kl-inkbox-')) continue; // Zeichnungen
        el.classList.add('kl-outline');
        if (dataId.startsWith('kl-mediabox-')) {
          el.classList.add('kl-mediabox');
        } else {
          if (!isAbs(el)) el.classList.add('kl-flow');
          if (!readOnly) el.setAttribute('contenteditable', 'true');
        }
        this.containers.push({ el, target, original: blocksOf(el) });
      } else if (el.tagName === 'IMG') {
        el.classList.add('kl-free-img');
      }
    }
    this.newOutlines = [];
    this.newMediaBoxes = [];
    this.media.attach(page, contentEl);

    contentEl.addEventListener('beforeinput', (e) => { if (this.saving) e.preventDefault(); });
    contentEl.addEventListener('input', () => this._markDirty());
    contentEl.addEventListener('click', (e) => this._onContentClick(e));
    contentEl.addEventListener('change', () => this._markDirty());
    page.addEventListener('pointerdown', (e) => this._onPagePointerDown(e), true);
    page.addEventListener('pointermove', (e) => this._onPenHover(e), true);

    // Seitengröße: genug Platz zum Weiterschreiben
    requestAnimationFrame(() => this._fitPage());

    // Stift: Grundebene (OneNote-Handschrift, nur Anzeige) + Bearbeitungsebene (Kladde-Zeichnungen)
    this.baseInk = new InkLayer(page, { scroller: this.scroller });
    this.baseInk.setEnabled(false);
    try {
      this.baseInk.setStrokes(content.inkml ? parseInkML(content.inkml) : []);
    } catch (e) {
      console.warn('InkML nicht lesbar', e);
    }

    this.localInk = { groups: { ...(localInk?.groups || {}) } };
    const strokes = [];
    for (const [gid, g] of Object.entries(this.localInk.groups)) {
      const img = contentEl.querySelector(`img[data-id="kl-ink-${CSS.escape(gid)}"]`);
      if (!img) { delete this.localInk.groups[gid]; continue; }
      img.classList.add('kl-ink-replaced');
      for (const s of g.strokes) strokes.push({ ...s, groupId: gid });
    }
    this.editInk = new InkLayer(page, { scroller: this.scroller, onChange: () => this._markDirty() });
    this.editInk.setStrokes(strokes);
    this.editInk.markSaved();
    this._inkPending = false;
    this.editInk.setTool(this.tool);
    this.setMode(this.mode);
  }

  _fitPage() {
    if (!this.page) return;
    let w = 900, h = 1200;
    for (const el of this.contentEl.children) {
      w = Math.max(w, el.offsetLeft + el.offsetWidth + 200);
      h = Math.max(h, el.offsetTop + el.offsetHeight + 600);
    }
    this.page.style.minWidth = `${w}px`;
    this.page.style.minHeight = `${h}px`;
    this.baseInk?.redraw();
    this.editInk?.redraw();
  }

  _markDirty() {
    this._dirtyText = true;
    this.onDirty(true);
  }

  isDirty() {
    return !!this.page && (this._dirtyText || this._inkDirty());
  }

  setMode(mode) {
    this.mode = mode;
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

  undo() { if (this.mode === 'pen') this.editInk?.undo(); else document.execCommand('undo'); }
  redo() { if (this.mode === 'pen') this.editInk?.redo(); else document.execCommand('redo'); }

  // Stift nähert sich im Textmodus → automatisch in den Stiftmodus
  _onPenHover(e) {
    if (this.autoPen && e.pointerType === 'pen' && this.mode === 'text' && !this.readOnly) this.setMode('pen');
  }

  // Maus/Finger tippt im Stiftmodus → zurück zum Text (nur bei automatischer Erkennung)
  _onPagePointerDown(e) {
    if (this.autoPen && this.mode === 'pen' && e.pointerType === 'touch') return; // Finger scrollt
    if (this.autoPen && this.mode === 'pen' && e.pointerType === 'mouse' && e.button === 0 && !e.altKey) {
      this.setMode('text');
    }
  }

  _onContentClick(e) {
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
      const left = Math.max(0, e.clientX - r.left);
      const top = Math.max(0, e.clientY - r.top);
      this.addOutline(left, top);
    }
  }

  addOutline(left, top) {
    const div = document.createElement('div');
    div.className = 'kl-outline kl-new';
    div.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:600px`;
    div.setAttribute('contenteditable', 'true');
    div.innerHTML = '<p><br></p>';
    this.contentEl.append(div);
    this.newOutlines.push({ el: div, dataId: `kl-text-${uid()}`, left, top });
    const range = document.createRange();
    range.setStart(div.firstChild, 0);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    div.focus();
    div.addEventListener('blur', () => {
      if (!div.textContent.trim() && !div.querySelector('img, object')) {
        div.remove();
        this.newOutlines = this.newOutlines.filter((o) => o.el !== div);
      }
    });
  }

  /** Formatierung über die Werkzeugleiste */
  format(cmd, value) {
    if (this.readOnly) return;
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

  /** Befehle und Bilddaten zum Speichern zusammenstellen. */
  async buildSave() {
    const commands = [];
    const binaries = [];
    commands.push(...titleCommand(this.originalTitle, this.titleInput.value.trim()));

    for (const c of this.containers) {
      commands.push(...diffContainer(c.target, c.original, blocksOf(c.el)));
    }
    for (const o of this.newOutlines) {
      if (!o.el.isConnected) continue;
      const html = blocksOf(o.el).map((b) => b.html).join('');
      if (!o.el.textContent.trim() && !o.el.querySelector('img, object')) continue;
      commands.push(newOutlineCommand({ dataId: o.dataId, left: o.left, top: o.top, width: o.el.offsetWidth || 600, html }));
    }
    for (const box of this.newMediaBoxes) {
      if (!box.el.isConnected) continue;
      const html = blocksOf(box.el).map((b) => b.html).join('');
      if (!html) continue;
      let maxW = box.width || 600;
      for (const img of box.el.querySelectorAll('img')) {
        maxW = Math.max(maxW, Number(img.getAttribute('width')) || img.offsetWidth || 0);
      }
      commands.push(newMediaBoxCommand({ dataId: box.dataId, left: box.left, top: box.top, width: maxW, html }));
    }

    binaries.push(...this.media.collectBinaries(collectReferencedParts(commands)));
    const textChanged = commands.length > 0;

    // Zeichnungen: bestehende Gruppen aktualisieren, neue Striche möglichst an eine passende Gruppe anhängen
    // (das Bild kann nur nach rechts/unten wachsen, weil das positionierte div nicht verschoben werden kann)
    const groupsAfter = {};
    const savedIds = new Set();
    if (this._inkDirty()) {
      const strokes = this.editInk.getStrokes();
      const byGroup = new Map();
      const fresh = [];
      for (const s of strokes) {
        savedIds.add(s.id);
        if (s.groupId && this.localInk.groups[s.groupId]) {
          if (!byGroup.has(s.groupId)) byGroup.set(s.groupId, []);
          byGroup.get(s.groupId).push(s);
        } else fresh.push(s);
      }
      const final = new Map();
      for (const [gid, g] of Object.entries(this.localInk.groups)) {
        const now = byGroup.get(gid) || [];
        final.set(gid, {
          bounds: { left: g.left, top: g.top, width: g.width, height: g.height },
          strokes: now,
          existed: true,
          changed: g.strokes.map((s) => s.id).join(',') !== now.map((s) => s.id).join(','),
        });
      }
      const NAH = 48;
      for (const cluster of clusterStrokes(fresh, 32)) {
        const b0 = strokesBounds(cluster, 6);
        const b = { left: Math.floor(b0.left), top: Math.floor(b0.top), width: Math.ceil(b0.width), height: Math.ceil(b0.height) };
        let target = null;
        for (const f of final.values()) {
          if (!f.strokes.length) continue;
          const g = f.bounds;
          const near = b.left < g.left + g.width + NAH && b.left + b.width > g.left - NAH
            && b.top < g.top + g.height + NAH && b.top + b.height > g.top - NAH;
          if (near && b.left >= g.left - 2 && b.top >= g.top - 2) { target = f; break; }
        }
        if (target) {
          const g = target.bounds;
          g.width = Math.max(g.left + g.width, b.left + b.width) - g.left;
          g.height = Math.max(g.top + g.height, b.top + b.height) - g.top;
          target.strokes.push(...cluster);
          target.changed = true;
        } else {
          final.set(uid(), { bounds: b, strokes: [...cluster], existed: false, changed: true });
        }
      }
      for (const [gid, f] of final) {
        if (f.existed && !f.strokes.length) { commands.push(deleteInkCommand(gid)); continue; }
        if (f.changed) {
          const part = f.existed ? `ink${gid}${uid().slice(0, 6)}` : `ink${gid}`;
          binaries.push({ name: part, type: 'image/png', data: await pngBytes(f.strokes, f.bounds) });
          commands.push(f.existed
            ? replaceInkCommand({ groupId: gid, partName: part, width: f.bounds.width, height: f.bounds.height })
            : newInkCommand({ groupId: gid, partName: part, ...f.bounds }));
        }
        groupsAfter[gid] = { ...f.bounds, strokes: f.strokes.map(stripStroke) };
      }
    } else {
      Object.assign(groupsAfter, this.localInk.groups);
    }
    return { commands, binaries, inkAfter: { groups: groupsAfter }, textChanged, savedIds };
  }

  _inkDirty() {
    return !!this.editInk && (this.editInk.isDirty() || this._inkPending);
  }

  /** Nach reinem Stift-Speichern: kein Neuladen, nur Gruppen übernehmen (währenddessen Gezeichnetes bleibt erhalten). */
  applyInkSaved(inkAfter, savedIds) {
    this.localInk = inkAfter;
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

  /** Cursorposition merken (Container, Block, Zeichen), um sie nach dem Neuladen wiederherzustellen. */
  caretState() {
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

function stripStroke(s) {
  const { groupId, source, ...rest } = s;
  return rest;
}

async function pngBytes(strokes, bounds) {
  const blob = await renderStrokesToPNG(strokes, bounds, 2);
  return new Uint8Array(await blob.arrayBuffer());
}
