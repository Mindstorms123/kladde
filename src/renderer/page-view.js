// Anzeige und Bearbeitung einer OneNote-Seite (Text + Stift)
import { InkLayer } from './ink/ink-layer.js';
import { parseInkML } from './ink/inkml.js';
import { clusterStrokes, strokesBounds, renderStrokesToPNG } from './ink/render.js';
import {
  diffContainer, titleCommand, newOutlineCommand, newInkCommand, replaceInkCommand, deleteInkCommand,
} from './patch.js';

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
        child.removeAttribute('srcset');
        child.setAttribute('draggable', 'false');
      }
      if (child.tagName === 'OBJECT') {
        // Dateianhang: nicht einbetten, sondern als Hinweis anzeigen
        const name = child.getAttribute('data-attachment') || 'Anhang';
        child.removeAttribute('data');
        child.setAttribute('data-kl-hidden', '');
        const chip = document.createElement('span');
        chip.className = 'kl-attachment';
        chip.setAttribute('data-kladde-ui', '');
        chip.setAttribute('contenteditable', 'false');
        chip.textContent = `📎 ${name}`;
        child.after(chip);
      }
      walk(child);
    }
  };
  walk(root);
}

/** Block für den Vergleich/Versand serialisieren (ohne unsere Hilfsattribute, ohne id). */
function serialize(el) {
  const c = el.cloneNode(true);
  const clean = (n) => {
    if (n.nodeType !== 1) return;
    n.removeAttribute('id');
    n.removeAttribute('contenteditable');
    n.removeAttribute('data-kl-hidden');
    n.removeAttribute('draggable');
    if (n.tagName === 'A') { n.removeAttribute('target'); n.removeAttribute('rel'); }
    if (n.hasAttribute('data-kl-orig-src')) { n.setAttribute('src', n.getAttribute('data-kl-orig-src')); n.removeAttribute('data-kl-orig-src'); }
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
  constructor(scroller, { onDirty = () => {}, onModeChange = () => {} } = {}) {
    this.scroller = scroller;
    this.onDirty = onDirty;
    this.onModeChange = onModeChange;
    this.mode = 'text';
    this.autoPen = true;
    this.tool = { kind: 'pen', color: '#1d2a44', width: 2.2 };
    this.page = null;
    this._dirtyText = false;
    document.execCommand('defaultParagraphSeparator', false, 'p');
  }

  clear() {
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
        if ((el.getAttribute('data-id') || '').startsWith('kl-inkbox-')) continue; // Zeichnungen
        el.classList.add('kl-outline');
        if (!isAbs(el)) el.classList.add('kl-flow');
        if (!readOnly) el.setAttribute('contenteditable', 'true');
        this.containers.push({ el, target, original: blocksOf(el) });
      } else if (el.tagName === 'IMG') {
        el.classList.add('kl-free-img');
      }
    }
    this.newOutlines = [];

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
    return !!this.page && (this._dirtyText || !!this.editInk?.isDirty());
  }

  setMode(mode) {
    this.mode = mode;
    if (!this.page) return;
    const pen = mode === 'pen' && !this.readOnly;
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
    if (e.target === this.contentEl || e.target === this.page) {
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
      if (!div.textContent.trim() && !div.querySelector('img')) {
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
      if (!o.el.textContent.trim() && !o.el.querySelector('img')) continue;
      commands.push(newOutlineCommand({ dataId: o.dataId, left: o.left, top: o.top, width: o.el.offsetWidth || 600, html }));
    }

    // Zeichnungen
    const groupsAfter = {};
    if (this.editInk.isDirty()) {
      const strokes = this.editInk.getStrokes();
      const byGroup = new Map();
      const fresh = [];
      for (const s of strokes) {
        if (s.groupId && this.localInk.groups[s.groupId]) {
          if (!byGroup.has(s.groupId)) byGroup.set(s.groupId, []);
          byGroup.get(s.groupId).push(s);
        } else fresh.push(s);
      }
      for (const [gid, g] of Object.entries(this.localInk.groups)) {
        const now = byGroup.get(gid) || [];
        if (!now.length) { commands.push(deleteInkCommand(gid)); continue; }
        const before = g.strokes.map((s) => s.id).join(',');
        const after = now.map((s) => s.id).join(',');
        const bounds = { left: g.left, top: g.top, width: g.width, height: g.height };
        if (before !== after) {
          const part = `ink${gid}${uid().slice(0, 6)}`;
          binaries.push({ name: part, type: 'image/png', data: await pngBytes(now, bounds) });
          commands.push(replaceInkCommand({ groupId: gid, partName: part, width: bounds.width, height: bounds.height }));
        }
        groupsAfter[gid] = { ...bounds, strokes: now.map(stripStroke) };
      }
      for (const cluster of clusterStrokes(fresh, 32)) {
        const gid = uid();
        const b = strokesBounds(cluster, 6);
        const bounds = { left: Math.floor(b.left), top: Math.floor(b.top), width: Math.ceil(b.width), height: Math.ceil(b.height) };
        const part = `ink${gid}`;
        binaries.push({ name: part, type: 'image/png', data: await pngBytes(cluster, bounds) });
        commands.push(newInkCommand({ groupId: gid, partName: part, ...bounds }));
        groupsAfter[gid] = { ...bounds, strokes: cluster.map(stripStroke) };
      }
    } else {
      Object.assign(groupsAfter, this.localInk.groups);
    }
    return { commands, binaries, inkAfter: { groups: groupsAfter } };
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
