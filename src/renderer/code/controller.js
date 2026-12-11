// Steuerung für Codeblöcke auf der Seite: Overlay-Editor, Live-Hervorhebung, Einrückung, Tastenkürzel
import { CODE_LANGUAGES, highlightCode, languageLabel, normalizeCodeText, normalizeLanguage } from './highlight.js';
import {
  CODE_TABLE_STYLE,
  CODE_TD_STYLE,
  codeToLineParagraphsHtml,
  formatCodeDataId,
  handlePairKey,
  hljsHtmlToInlineLines,
  indentCode,
  newlineWithIndent,
  parseCodeDataId,
  CODE_P_STYLE,
} from './logic.js';
import {
  CODE_FILE_FILTERS,
  CODE_IMPORT_HARD_MAX_BYTES,
  CODE_IMPORT_MAX_CHARS,
  CODE_IMPORT_MAX_LINES,
  appendCode,
  exportFilename,
  isCodeFilename,
  limitCode,
  prepareCodeImport,
} from './datei.js';
import { classifyFile } from '../media/logic.js';
import { detectCode, preparePastedCode } from './erkennen.js';

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const AUTO_PAIRS_KEY = 'klCodeAutoPairs';

function loadAutoPairsPref() {
  try { return localStorage.getItem(AUTO_PAIRS_KEY) !== '0'; } catch { return true; }
}

function saveAutoPairsPref(val) {
  try { localStorage.setItem(AUTO_PAIRS_KEY, val ? '1' : '0'); } catch { /* ignore */ }
}

// Strg+V: Code im eingefügten Text erkennen (Standard: an)
const PASTE_DETECT_KEY = 'klCodeEinfuegenErkennen';

function loadPasteDetectPref() {
  try { return localStorage.getItem(PASTE_DETECT_KEY) !== '0'; } catch { return true; }
}

// Dateiname über dem Codeblock: normaler Absatz (übersteht OneNote sicher), per data-id dem Block zugeordnet
const CAPTION_PREFIX = 'kl-codedatei-';
const CAPTION_STYLE = "font-family:Consolas,'Courier New',monospace;font-size:9pt;color:#57606a;margin:8px 0 0 0";

function captionFor(tableEl, id) {
  const prev = tableEl?.previousElementSibling;
  return prev && prev.tagName === 'P' && prev.getAttribute('data-id') === `${CAPTION_PREFIX}${id}` ? prev : null;
}

function formatKb(n) {
  return `${Math.max(1, Math.round(n / 1024)).toLocaleString('de-DE')} KB`;
}

function extractTextFromInlineNode(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += child.textContent.replace(/[\r\n]+/g, '').replace(/\u00a0/g, ' ');
    } else if (child.nodeType === 1) {
      if (child.hasAttribute('data-kladde-ui')) continue;
      if (child.tagName === 'BR') out += '\n';
      else out += extractTextFromInlineNode(child);
    }
  }
  return out;
}

/** Liest Code und Sprache aus einem DOM-<table>-Element; null falls kein erkannter 1×1-Codeblock. */
export function extractCodeFromTable(tableEl) {
  if (!tableEl || tableEl.tagName !== 'TABLE') return null;
  const meta = parseCodeDataId(tableEl.getAttribute('data-id'));
  if (!meta) return null;
  if (tableEl.rows?.length !== 1 || tableEl.rows[0].cells?.length !== 1) return null;
  const cell = tableEl.rows[0].cells[0];
  if (cell.querySelector('img, object, table, ul, ol')) return null;

  const blockEls = [...cell.children].filter((el) => !el.hasAttribute('data-kladde-ui') && (el.tagName === 'P' || el.tagName === 'DIV'));
  const lines = [];
  if (blockEls.length > 0) {
    for (const blk of blockEls) {
      const hasOnlyBr = !blk.textContent.replace(/[\r\n\u00a0]/g, '').trim() && blk.querySelectorAll('br').length <= 1;
      if (hasOnlyBr && blk.querySelector('br')) {
        lines.push('');
      } else if (!blk.textContent.replace(/[\r\n]/g, '') && !blk.querySelector('br')) {
        lines.push('');
      } else {
        let text = extractTextFromInlineNode(blk);
        // Trailing <br> am Absatzende eines nicht-leeren Absatzes in contenteditable ignorieren
        if (text.endsWith('\n') && blk.lastElementChild?.tagName === 'BR') text = text.slice(0, -1);
        lines.push(...text.split('\n'));
      }
    }
  } else {
    const text = extractTextFromInlineNode(cell);
    lines.push(...text.split('\n'));
  }

  return {
    id: meta.id,
    lang: meta.lang,
    code: normalizeCodeText(lines.join('\n')),
  };
}

export class CodeController {
  constructor(view, { onStatus = () => {}, onConfirm = async () => true, onChoose = null } = {}) {
    this.view = view;
    this.onStatus = onStatus;
    this.onConfirm = onConfirm;
    this.onChoose = onChoose;
    this.blocks = new Map(); // tableEl -> blockState
    this._autoPairs = loadAutoPairsPref();
    this._onContentInput = (e) => this._handleContentInput(e);
    this.pasteDetection = loadPasteDetectPref();
    // Strg+Umschalt+V fügt immer als reinen Text ein (ohne Code-Erkennung)
    this._plainPasteAt = 0;
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') this._plainPasteAt = performance.now();
    }, true);
  }

  setPasteDetection(val) {
    this.pasteDetection = !!val;
    try { localStorage.setItem(PASTE_DETECT_KEY, val ? '1' : '0'); } catch { /* ignore */ }
    this.onStatus(val ? 'Code wird beim Einfügen erkannt' : 'Code-Erkennung beim Einfügen aus');
  }

  attach(_page, contentEl) {
    this.clear();
    if (!contentEl) return;
    for (const table of [...contentEl.querySelectorAll('table[data-id^="kl-code-"]')]) {
      this.mountTable(table);
    }
    contentEl.addEventListener('input', this._onContentInput);
  }

  clear() {
    if (this.view.contentEl) {
      this.view.contentEl.removeEventListener('input', this._onContentInput);
    }
    for (const b of this.blocks.values()) {
      clearTimeout(b.copyTimer);
    }
    this.blocks.clear();
  }

  /** Findet den aktuell fokussierten Codeblock, falls der Cursor im Code-Textarea steht. */
  focusedBlock() {
    const active = document.activeElement;
    if (!active) return null;
    for (const b of this.blocks.values()) {
      if (b.textarea === active) return b;
    }
    return null;
  }

  undo() {
    const b = this.focusedBlock();
    if (!b || this.view.readOnly) return false;
    b.undo();
    return true;
  }

  redo() {
    const b = this.focusedBlock();
    if (!b || this.view.readOnly) return false;
    b.redo();
    return true;
  }

  captureCaretState() {
    const b = this.focusedBlock();
    if (!b || !this.view.contentEl?.contains(b.tableEl)) return null;
    const outlines = [...this.view.contentEl.querySelectorAll(':scope > .kl-outline')];
    const outline = b.tableEl.closest('.kl-outline');
    const ci = outlines.indexOf(outline);
    if (ci < 0) return null;
    const bi = [...outline.children].indexOf(b.tableEl);
    return {
      type: 'code',
      ci,
      bi,
      codeId: b.id,
      start: b.textarea.selectionStart,
      end: b.textarea.selectionEnd,
      dir: b.textarea.selectionDirection || 'none',
    };
  }

  restoreCaretState(state) {
    if (!state || state.type !== 'code' || this.view.readOnly || !this.view.contentEl) return false;
    const outlines = [...this.view.contentEl.querySelectorAll(':scope > .kl-outline')];
    const outline = outlines[state.ci];
    let tableEl = null;
    if (state.codeId) {
      tableEl = (outline || this.view.contentEl).querySelector(`table[data-id^="kl-code-${CSS.escape(state.codeId)}"]`);
    }
    if (!tableEl && outline) tableEl = outline.children[state.bi] || null;
    const b = tableEl && this.blocks.get(tableEl);
    if (!b) return false;
    b.textarea.focus({ preventScroll: true });
    const len = b.textarea.value.length;
    const start = Math.max(0, Math.min(state.start ?? 0, len));
    const end = Math.max(start, Math.min(state.end ?? start, len));
    b.textarea.setSelectionRange(start, end, state.dir || 'none');
    return true;
  }

  /** Erkennt ``` am Zeilenanfang eines Absatzes und wandelt die Zeile in einen Codeblock um. */
  _handleContentInput(e) {
    if (this.view.readOnly || this.view.saving || this.view.mode !== 'text') return;
    if (e.target?.closest?.('.kl-code-widget') || e.target?.closest?.('table')) return;
    if (e.inputType && !e.inputType.startsWith('insert')) return;
    const sel = getSelection();
    if (!sel?.isCollapsed || !sel.rangeCount) return;
    const anchor = sel.anchorNode;
    if (!anchor || !this.view.contentEl?.contains(anchor)) return;

    const anchorEl = anchor.nodeType === 1 ? anchor : anchor.parentElement;
    const outline = anchorEl?.closest?.('.kl-outline');
    if (!outline || outline.classList.contains('kl-mediabox')) return;

    let block = anchorEl;
    while (block && block.parentElement !== outline) block = block.parentElement;
    if (!block || (block.tagName !== 'P' && block.tagName !== 'DIV')) return;
    if (block.querySelector('img, object, table')) return;

    const r = document.createRange();
    r.selectNodeContents(block);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    const before = r.toString().replace(/\u00a0/g, ' ');
    if (before !== '```') return;

    // Nur die ``` am Zeilenanfang entfernen; falls Absatz danach leer ist, ersetzen
    const full = block.textContent.replace(/\u00a0/g, ' ');
    const afterText = full.slice(before.length);
    if (!afterText.trim()) {
      this.insertCodeBlock({ target: { outline, replaceBlock: block } });
    } else {
      const del = document.createRange();
      del.selectNodeContents(block);
      del.setEnd(sel.anchorNode, sel.anchorOffset);
      del.deleteContents();
      this.insertCodeBlock({ target: { outline, afterBlock: block } });
    }
  }

  _findInsertionTarget() {
    const focused = this.focusedBlock();
    if (focused && focused.tableEl.isConnected) {
      const outline = focused.tableEl.closest('.kl-outline');
      if (outline) return { outline, afterBlock: focused.tableEl };
    }
    const sel = getSelection();
    if (sel?.rangeCount && this.view.contentEl?.contains(sel.anchorNode)) {
      const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const outline = anchorEl?.closest?.('.kl-outline');
      if (outline && !outline.classList.contains('kl-mediabox')) {
        let block = anchorEl;
        while (block && block !== outline && block.parentElement !== outline) block = block.parentElement;
        if (block === outline) block = outline.lastElementChild;
        return { outline, afterBlock: block || null };
      }
    }
    const fallbackOutline = [...(this.view.contentEl?.children || [])].find(
      (el) => el.classList?.contains('kl-outline') && !el.classList.contains('kl-mediabox') && !el.classList.contains('kl-inkdata'),
    );
    if (fallbackOutline) {
      return { outline: fallbackOutline, afterBlock: fallbackOutline.lastElementChild || null };
    }
    return null;
  }

  /** Fügt nach dem aktuellen Absatz (oder in einem neuen Textblock) einen Codeblock ein. */
  insertCodeBlock({ lang = 'auto', code = '', target = null, fileName = '', focusEnd = true } = {}) {
    if (!this.view.page || this.view.readOnly || this.view.saving) return null;
    if (this.view.mode === 'pen') this.view.setMode('text');

    let pos = target?.outline ? target : (target && Number.isFinite(target.left) ? null : this._findInsertionTarget());
    if (!pos && target && Number.isFinite(target.left)) {
      // Frei auf der Seite abgelegt (Drag & Drop): neuer Textblock an dieser Stelle
      this.view.addOutline(target.left, target.top);
      const created = this.view.newOutlines[this.view.newOutlines.length - 1];
      if (!created) return null;
      pos = { outline: created.el, afterBlock: created.el.firstElementChild };
    }
    if (!pos) {
      let top = 120;
      for (const el of this.view.contentEl?.children || []) {
        if (el.offsetHeight) top = Math.max(top, el.offsetTop + el.offsetHeight + 24);
      }
      this.view.addOutline(48, top);
      const created = this.view.newOutlines[this.view.newOutlines.length - 1];
      if (!created) return null;
      pos = { outline: created.el, afterBlock: created.el.firstElementChild };
    }

    const id = uid();
    const normLang = normalizeLanguage(lang);
    const normCode = normalizeCodeText(code);
    const { paragraphsHtml } = codeToLineParagraphsHtml(normCode, normLang);

    const table = document.createElement('table');
    table.setAttribute('data-id', formatCodeDataId(id, normLang));
    table.setAttribute('style', CODE_TABLE_STYLE);
    const tbody = document.createElement('tbody');
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.setAttribute('style', CODE_TD_STYLE);
    td.innerHTML = paragraphsHtml;
    tr.append(td);
    tbody.append(tr);
    table.append(tbody);

    const { outline, afterBlock, replaceBlock, beforeBlock } = pos;
    // Leeren einzigen Platzhalter-Absatz (ohne Graph-ID) oder ```-Zeile direkt ersetzen, sonst nach Absatz einfügen
    const replaceEmptySolo = afterBlock
      && afterBlock.tagName === 'P'
      && !afterBlock.getAttribute('id')
      && !afterBlock.textContent.trim()
      && !afterBlock.querySelector('img, object, table')
      && outline.children.length === 1;

    if (replaceBlock && replaceBlock.parentElement === outline) {
      replaceBlock.replaceWith(table);
    } else if (beforeBlock && beforeBlock.parentElement === outline) {
      beforeBlock.before(table);
    } else if (replaceEmptySolo) {
      afterBlock.replaceWith(table);
    } else if (afterBlock && afterBlock.parentElement === outline) {
      afterBlock.after(table);
    } else {
      outline.append(table);
    }

    if (!table.nextElementSibling) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      table.after(p);
    }

    const state = this.mountTable(table);
    if (state && fileName) this._setCaption(state, fileName);
    this.view._markDirty();
    this.view._fitPage();
    if (state && focusEnd) {
      state.textarea.focus();
      state.textarea.setSelectionRange(normCode.length, normCode.length);
      table.scrollIntoView({ block: 'nearest' });
    }
    return state;
  }

  // ---------- Einfügen (Strg+V): Code erkennen ----------

  /**
   * Vom MediaController bei einem Text-Einfügen (ohne Dateien) aufgerufen.
   * Sieht der Text nach Quelltext aus, wird er als Codeblock eingefügt. true = Ereignis übernommen.
   */
  handleTextPaste(e) {
    if (!this.pasteDetection || this.view.readOnly || this.view.saving || this.view.mode !== 'text' || !this.view.page) return false;
    if (performance.now() - this._plainPasteAt < 1500) {
      this._plainPasteAt = 0;
      return false;
    }
    if (e.defaultPrevented || e.target?.closest?.('.kl-code-widget, textarea, input')) return false;
    const dt = e.clipboardData;
    const text = dt?.getData('text/plain');
    if (!text || !text.trim()) return false;
    const pos = this._pastePosition();
    if (!pos) return false;
    let html = '';
    let vscode = '';
    try { html = dt.getData('text/html') || ''; } catch { /* ignore */ }
    try { vscode = dt.getData('vscode-editor-data') || ''; } catch { /* ignore */ }
    const res = detectCode(text, { html, vscode });
    if (!res.isCode) return false;
    const code = preparePastedCode(text);
    // Zu große Texte bleiben normaler Text (ein Codeblock fasst nur begrenzt viel)
    if (!code || code.length > CODE_IMPORT_MAX_CHARS || code.split('\n').length > CODE_IMPORT_MAX_LINES) return false;
    e.preventDefault();
    e.stopPropagation();
    this.pasteAsCode(text, code, res.lang || 'auto');
    return true;
  }

  /** Absatz (direktes Kind eines Textblocks) an der Einfügemarke – nur in normalen Textblöcken. */
  _pastePosition() {
    const sel = getSelection();
    if (!sel?.rangeCount || !this.view.contentEl?.contains(sel.anchorNode)) return null;
    const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    const outline = anchorEl?.closest?.('.kl-outline');
    if (!outline || outline.classList.contains('kl-mediabox') || outline.classList.contains('kl-inkdata')) return null;
    // In Tabellen (auch Codeblöcken) und Listen bleibt das normale Einfügen
    if (anchorEl.closest('table, li') && outline.contains(anchorEl.closest('table, li'))) return null;
    return { outline };
  }

  /** Text als Codeblock an der Einfügemarke einfügen; Absatz wird an der Marke geteilt. */
  pasteAsCode(text, code, lang = 'auto') {
    const sel = getSelection();
    if (!sel.isCollapsed) document.execCommand('delete');
    const pos = this._pastePosition();
    if (!pos) return null;
    const { outline } = pos;
    const r = sel.getRangeAt(0);
    let block = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
    while (block && block.parentElement !== outline) block = block.parentElement;
    if (block === outline || !block) block = null;

    const rv = { text, code, block, mode: 'after', splitBlock: null, mergeIdx: 0, trailing: null };
    let target = { outline, afterBlock: block || outline.lastElementChild };
    if (block && /^(P|DIV|H[1-6])$/.test(block.tagName) && !block.querySelector('img, object, table, iframe')) {
      const beforeR = document.createRange();
      beforeR.setStart(block, 0);
      beforeR.setEnd(r.startContainer, r.startOffset);
      const afterR = document.createRange();
      afterR.setStart(r.startContainer, r.startOffset);
      afterR.setEnd(block, block.childNodes.length);
      const beforeEmpty = !beforeR.toString().replace(/\u00a0/g, ' ').trim();
      const afterEmpty = !afterR.toString().replace(/\u00a0/g, ' ').trim();
      if (beforeEmpty && afterEmpty) {
        rv.mode = 'replace';
        target = { outline, replaceBlock: block };
      } else if (beforeEmpty) {
        rv.mode = 'before';
        target = { outline, beforeBlock: block };
      } else if (!afterEmpty) {
        rv.mode = 'split';
        const frag = afterR.extractContents();
        rv.mergeIdx = block.childNodes.length;
        const nb = document.createElement(block.tagName);
        if (block.getAttribute('style')) nb.setAttribute('style', block.getAttribute('style'));
        nb.append(frag);
        block.after(nb);
        rv.splitBlock = nb;
      }
    }
    const nextBefore = rv.mode === 'before' ? block : rv.mode === 'split' ? rv.splitBlock : (block?.nextElementSibling ?? null);
    const state = this.insertCodeBlock({ lang, code, target });
    if (!state) return null;
    if (state.tableEl.nextElementSibling && state.tableEl.nextElementSibling !== nextBefore) rv.trailing = state.tableEl.nextElementSibling;
    state.pasteRevert = rv;
    // „Als Text“ direkt in der Kopfzeile des neuen Blocks (bis zum nächsten Laden der Seite)
    const asText = document.createElement('button');
    asText.type = 'button';
    asText.className = 'kl-code-alstext';
    asText.textContent = 'Als Text';
    asText.title = 'Doch als normalen Text einfügen (Strg+Z)';
    asText.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.revertPasteAsText(state.tableEl);
    });
    state.detectedBadge.after(asText);
    this.onStatus(`Als Code eingefügt (${languageLabel(lang)}) – Strg+Z: als Text`);
    return state;
  }

  /** Eingefügten Codeblock wieder durch den eingefügten Text (als normale Absätze) ersetzen. */
  revertPasteAsText(tableEl) {
    const state = this.blocks.get(tableEl);
    const rv = state?.pasteRevert;
    if (!rv || !tableEl.isConnected || this.view.readOnly || this.view.saving) return false;
    const text = (state.code === rv.code ? rv.text : state.code).replace(/\r\n?/g, '\n');
    const outline = tableEl.closest('.kl-outline');
    clearTimeout(state.copyTimer);
    this.blocks.delete(tableEl);
    captionFor(tableEl, state.id)?.remove();
    if (rv.trailing?.isConnected && !rv.trailing.textContent.trim() && !rv.trailing.querySelector('img, object, table')) rv.trailing.remove();

    const range = document.createRange();
    if (rv.mode === 'replace' && rv.block) {
      tableEl.replaceWith(rv.block);
      range.selectNodeContents(rv.block);
      range.collapse(true);
    } else {
      tableEl.remove();
      if (rv.mode === 'split' && rv.block?.isConnected && rv.splitBlock?.isConnected) {
        const idx = Math.min(rv.mergeIdx, rv.block.childNodes.length);
        rv.block.append(...rv.splitBlock.childNodes);
        rv.splitBlock.remove();
        range.setStart(rv.block, idx);
      } else if (rv.mode === 'before' && rv.block?.isConnected) {
        range.setStart(rv.block, 0);
      } else if (rv.block?.isConnected) {
        range.selectNodeContents(rv.block);
        range.collapse(false);
      } else if (outline) {
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        outline.append(p);
        range.setStart(p, 0);
      }
      range.collapse(true);
    }
    outline?.focus({ preventScroll: true });
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, text);
    this.view._markDirty();
    this.view._fitPage();
    this.onStatus('Als Text eingefügt');
    return true;
  }

  mountTable(tableEl) {
    if (!tableEl || this.blocks.has(tableEl)) return this.blocks.get(tableEl) || null;
    const extracted = extractCodeFromTable(tableEl);
    if (!extracted) return null;

    const cell = tableEl.rows[0].cells[0];
    tableEl.classList.add('kl-code-active');
    tableEl.setAttribute('contenteditable', 'false');

    const widget = document.createElement('div');
    widget.className = 'kl-code-widget';
    widget.setAttribute('data-kladde-ui', '');

    const bar = document.createElement('div');
    bar.className = 'kl-code-bar';

    const langSelect = document.createElement('select');
    langSelect.className = 'kl-code-lang';
    langSelect.setAttribute('aria-label', 'Programmiersprache');
    for (const opt of CODE_LANGUAGES) {
      const o = document.createElement('option');
      o.value = opt.id;
      o.textContent = opt.label;
      langSelect.append(o);
    }
    langSelect.value = extracted.lang;
    langSelect.disabled = !!this.view.readOnly;

    const detectedBadge = document.createElement('span');
    detectedBadge.className = 'kl-code-detected';

    const spacer = document.createElement('span');
    spacer.className = 'kl-code-spacer';

    const pairsBtn = document.createElement('button');
    pairsBtn.type = 'button';
    pairsBtn.className = 'kl-code-pairs';
    pairsBtn.textContent = '( )';
    pairsBtn.title = 'Klammer- und Anführungszeichen-Paare automatisch schließen';
    pairsBtn.setAttribute('aria-pressed', String(this._autoPairs));
    pairsBtn.classList.toggle('aktiv', this._autoPairs);
    pairsBtn.disabled = !!this.view.readOnly;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'kl-code-copy';
    copyBtn.textContent = 'Kopieren';
    copyBtn.title = 'Code in die Zwischenablage kopieren';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'kl-code-save';
    saveBtn.textContent = 'Als Datei …';
    saveBtn.title = 'Code als Datei speichern';

    bar.append(langSelect, detectedBadge, spacer, pairsBtn, copyBtn);

    if (!this.view.readOnly) {
      const fileBtn = document.createElement('button');
      fileBtn.type = 'button';
      fileBtn.className = 'kl-code-file';
      fileBtn.textContent = 'Datei …';
      fileBtn.title = 'Code aus einer Datei übernehmen (ersetzen oder anhängen) – oder Datei auf den Block ziehen';
      bar.append(fileBtn);
      fileBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.importFromPickerIntoBlock(tableEl);
      });
    }
    bar.append(saveBtn);
    saveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.exportBlock(tableEl);
    });

    if (!this.view.readOnly) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'kl-code-delete';
      delBtn.textContent = '✕';
      delBtn.title = 'Codeblock löschen';
      delBtn.setAttribute('aria-label', 'Codeblock löschen');
      bar.append(delBtn);
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._deleteBlock(tableEl);
      });
    }

    const body = document.createElement('div');
    body.className = 'kl-code-body';

    const linesEl = document.createElement('div');
    linesEl.className = 'kl-code-lines';
    linesEl.setAttribute('aria-hidden', 'true');

    const scroll = document.createElement('div');
    scroll.className = 'kl-code-scroll';

    const editor = document.createElement('div');
    editor.className = 'kl-code-editor';

    const pre = document.createElement('pre');
    pre.className = 'kl-code-pre';
    pre.setAttribute('aria-hidden', 'true');
    const codeEl = document.createElement('code');
    pre.append(codeEl);

    const textarea = document.createElement('textarea');
    textarea.className = 'kl-code-input';
    textarea.setAttribute('spellcheck', 'false');
    textarea.setAttribute('autocomplete', 'off');
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.setAttribute('wrap', 'off');
    textarea.setAttribute('aria-label', 'Code-Editor');
    textarea.readOnly = !!this.view.readOnly;
    textarea.value = extracted.code;

    editor.append(pre, textarea);
    scroll.append(editor);
    body.append(linesEl, scroll);
    widget.append(bar, body);
    cell.append(widget);

    const state = {
      id: extracted.id,
      lang: extracted.lang,
      code: extracted.code,
      tableEl,
      cell,
      widget,
      langSelect,
      detectedBadge,
      pairsBtn,
      textarea,
      codeEl,
      linesEl,
      copyTimer: null,
      history: [{ code: extracted.code, start: 0, end: 0 }],
      historyIdx: 0,
      undo: () => {},
      redo: () => {},
    };

    const renderView = () => {
      const { html, detected } = highlightCode(state.code, state.lang);
      // Zusätzliches Leerzeichen am Ende bei leerem Text oder abschließendem \n, damit <pre> exakt so hoch wie <textarea> bleibt
      codeEl.innerHTML = html + (state.code.endsWith('\n') || !state.code ? ' ' : '');
      const lineCount = state.code ? state.code.split('\n').length : 1;
      let nums = '';
      for (let i = 1; i <= lineCount; i++) nums += (i > 1 ? '\n' : '') + i;
      linesEl.textContent = nums;
      detectedBadge.textContent = state.lang === 'auto' && detected ? `(${languageLabel(detected)})` : '';
      return html;
    };

    const syncOneNoteDom = (precomputedHtml = null) => {
      tableEl.setAttribute('data-id', formatCodeDataId(state.id, state.lang));
      const hljsHtml = precomputedHtml ?? highlightCode(state.code, state.lang).html;
      const lineHtmls = hljsHtmlToInlineLines(hljsHtml);
      const tmp = document.createElement('div');
      tmp.innerHTML = lineHtmls.map((inner) => `<p style="${CODE_P_STYLE}">${inner}</p>`).join('');
      while (cell.firstChild && cell.firstChild !== widget) cell.firstChild.remove();
      widget.before(...tmp.childNodes);
    };

    const pushHistory = (nextCode, start, end) => {
      const cur = state.history[state.historyIdx];
      if (cur && cur.code === nextCode) {
        cur.start = start;
        cur.end = end;
        return;
      }
      state.history = state.history.slice(0, state.historyIdx + 1);
      state.history.push({ code: nextCode, start, end });
      if (state.history.length > 200) state.history.shift();
      state.historyIdx = state.history.length - 1;
    };

    const applyEdit = (nextCode, selStart, selEnd, { record = true } = {}) => {
      const normalized = normalizeCodeText(nextCode);
      state.code = normalized;
      textarea.value = normalized;
      const clampedStart = Math.max(0, Math.min(selStart, normalized.length));
      const clampedEnd = Math.max(clampedStart, Math.min(selEnd, normalized.length));
      textarea.setSelectionRange(clampedStart, clampedEnd);
      if (record) pushHistory(normalized, clampedStart, clampedEnd);
      const html = renderView();
      syncOneNoteDom(html);
      this.view._markDirty();
      this.view._fitPage();
    };

    // Ganzen Inhalt (z. B. aus einer Datei) setzen – rückgängig machbar wie eine Eingabe
    state.setContent = (nextCode, nextLang = null) => {
      if (nextLang) {
        state.lang = normalizeLanguage(nextLang);
        langSelect.value = state.lang;
      }
      const normalized = normalizeCodeText(nextCode);
      applyEdit(normalized, normalized.length, normalized.length);
      textarea.scrollTop = textarea.scrollHeight;
    };

    // Datei auf den Block ziehen: Ziel hervorheben (das Ablegen selbst läuft über MediaController → takeDroppedFiles)
    if (!this.view.readOnly) {
      let depth = 0;
      widget.addEventListener('dragenter', (e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        depth++;
        widget.classList.add('kl-code-drop');
      });
      widget.addEventListener('dragleave', () => {
        depth = Math.max(0, depth - 1);
        if (!depth) widget.classList.remove('kl-code-drop');
      });
      widget.addEventListener('drop', () => {
        depth = 0;
        widget.classList.remove('kl-code-drop');
      });
    }

    state.undo = () => {
      if (state.historyIdx <= 0) {
        // Direkt nach Strg+V als Code: Strg+Z macht daraus wieder normalen Text
        if (state.pasteRevert) this.revertPasteAsText(tableEl);
        return;
      }
      state.historyIdx--;
      const snap = state.history[state.historyIdx];
      applyEdit(snap.code, snap.start, snap.end, { record: false });
    };
    state.redo = () => {
      if (state.historyIdx >= state.history.length - 1) return;
      state.historyIdx++;
      const snap = state.history[state.historyIdx];
      applyEdit(snap.code, snap.start, snap.end, { record: false });
    };

    // Initial nur Anzeige rendern; OneNote-DOM bleibt beim Laden unangetastet (kein falscher Diff)
    renderView();

    textarea.addEventListener('input', () => {
      const raw = textarea.value;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (raw.includes('\t') || raw.includes('\r')) {
        const before = normalizeCodeText(raw.slice(0, start));
        const normalized = normalizeCodeText(raw);
        applyEdit(normalized, before.length, before.length);
      } else {
        state.code = raw;
        pushHistory(raw, start, end);
        const html = renderView();
        syncOneNoteDom(html);
        this.view._fitPage();
      }
    });

    textarea.addEventListener('paste', (e) => {
      if (this.view.readOnly || this.view.saving) return;
      const text = e.clipboardData?.getData('text/plain');
      if (typeof text !== 'string') return;
      e.preventDefault();
      e.stopPropagation();
      const clean = normalizeCodeText(text);
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const next = state.code.slice(0, start) + clean + state.code.slice(end);
      applyEdit(next, start + clean.length, start + clean.length);
    });

    textarea.addEventListener('keydown', (e) => {
      if (this.view.saving) { e.preventDefault(); return; }
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        textarea.select();
        return;
      }
      if (this.view.readOnly) return;

      if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        e.stopPropagation();
        state.redo();
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const res = indentCode(state.code, textarea.selectionStart, textarea.selectionEnd, e.shiftKey);
        applyEdit(res.code, res.selStart, res.selEnd);
        return;
      }

      if (e.key === 'Enter' && !mod && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        const res = newlineWithIndent(state.code, textarea.selectionStart, textarea.selectionEnd);
        applyEdit(res.code, res.selStart, res.selEnd);
        return;
      }

      if (this._autoPairs && !mod && !e.altKey) {
        const res = handlePairKey(state.code, textarea.selectionStart, textarea.selectionEnd, e.key);
        if (res) {
          e.preventDefault();
          e.stopPropagation();
          applyEdit(res.code, res.selStart, res.selEnd);
        }
      }
    });

    langSelect.addEventListener('change', () => {
      state.lang = normalizeLanguage(langSelect.value);
      const html = renderView();
      syncOneNoteDom(html);
      this.view._markDirty();
      this.view._fitPage();
    });

    pairsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this._autoPairs = !this._autoPairs;
      saveAutoPairsPref(this._autoPairs);
      for (const b of this.blocks.values()) {
        b.pairsBtn.classList.toggle('aktiv', this._autoPairs);
        b.pairsBtn.setAttribute('aria-pressed', String(this._autoPairs));
      }
      textarea.focus();
    });

    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        await navigator.clipboard.writeText(state.code);
      } catch {
        textarea.focus();
        textarea.select();
        document.execCommand('copy');
      }
      copyBtn.textContent = 'Kopiert ✓';
      clearTimeout(state.copyTimer);
      state.copyTimer = setTimeout(() => { copyBtn.textContent = 'Kopieren'; }, 1500);
    });

    this.blocks.set(tableEl, state);
    return state;
  }

  // ---------- Dateien: Import, Drag & Drop, Export ----------

  /** Einfügeposition merken, bevor ein Dateidialog oder Menü den Fokus nimmt. */
  captureInsertionTarget() {
    return this._findInsertionTarget();
  }

  async _pickCodeFile() {
    const files = await window.kladde?.media?.pickFiles?.({
      title: 'Code aus Datei', filters: CODE_FILE_FILTERS, multiple: false, maxBytes: CODE_IMPORT_HARD_MAX_BYTES,
    });
    return files?.[0] || null;
  }

  /** Werkzeugleiste „Code aus Datei …“: Datei wählen und als neuen Codeblock an der Cursorposition einfügen. */
  async insertFromPicker(target = null) {
    if (!this.view.page || this.view.readOnly || this.view.saving) return null;
    const pos = target || this.captureInsertionTarget();
    let file;
    try {
      file = await this._pickCodeFile();
    } catch (e) {
      this.onStatus(`Datei konnte nicht geöffnet werden: ${e.message}`, { error: true, sticky: true });
      return null;
    }
    if (!file) return null;
    return this.insertBlockFromFile(file, pos);
  }

  /** Kopfzeile „Datei …“: Datei wählen und in diesen Block übernehmen. */
  async importFromPickerIntoBlock(tableEl) {
    const state = this.blocks.get(tableEl);
    if (!state || this.view.readOnly || this.view.saving) return false;
    let file;
    try {
      file = await this._pickCodeFile();
    } catch (e) {
      this.onStatus(`Datei konnte nicht geöffnet werden: ${e.message}`, { error: true, sticky: true });
      return false;
    }
    if (!file) return false;
    return this.importFileIntoBlock(tableEl, file);
  }

  /** Liest eine Datei ({name,data} aus dem Dialog oder File aus Drag & Drop) und prüft Kodierung/Größe. */
  async _readFileForImport(file) {
    const name = file?.name || 'datei';
    const size = file instanceof Blob ? file.size : (file?.size ?? file?.data?.byteLength ?? 0);
    if (file?.tooLarge || size > CODE_IMPORT_HARD_MAX_BYTES) {
      this.onStatus(`„${name}“ ist zu groß für einen Codeblock (${formatKb(size)}) – nicht übernommen`, { error: true, sticky: true });
      return null;
    }
    let bytes;
    try {
      bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file.data);
    } catch (e) {
      this.onStatus(`„${name}“ konnte nicht gelesen werden: ${e.message}`, { error: true, sticky: true });
      return null;
    }
    const res = prepareCodeImport(bytes, name);
    if (!res.ok) {
      const why = res.reason === 'binary' ? 'ist keine Textdatei (Binärdaten)' : 'ist zu groß für einen Codeblock';
      this.onStatus(`„${name}“ ${why} – nicht übernommen`, { error: true, sticky: true });
      return null;
    }
    let { code, lines } = res;
    if (res.tooLarge) {
      const n = res.limited.lines;
      const ok = await this.onConfirm(
        `„${name}“ ist sehr groß (${res.lines.toLocaleString('de-DE')} Zeilen, ${formatKb(res.chars)}). `
        + `Ein Codeblock fasst höchstens ${CODE_IMPORT_MAX_LINES.toLocaleString('de-DE')} Zeilen bzw. ${formatKb(CODE_IMPORT_MAX_CHARS)}. `
        + `Nur die ersten ${n.toLocaleString('de-DE')} Zeilen übernehmen?`,
        `Erste ${n.toLocaleString('de-DE')} Zeilen übernehmen`,
      );
      if (!ok) {
        this.onStatus('Import abgebrochen');
        return null;
      }
      code = res.limited.code;
      lines = n;
    }
    return { name, code, lang: res.lang, lines, encoding: res.encoding, truncated: res.tooLarge };
  }

  _importStatus(info) {
    const parts = [languageLabel(info.lang), `${info.lines.toLocaleString('de-DE')} Zeilen`];
    if (info.encoding !== 'UTF-8') parts.push(info.encoding);
    if (info.truncated) parts.push('gekürzt');
    this.onStatus(`„${info.name}“ übernommen (${parts.join(', ')})`);
  }

  /** Neuen Codeblock aus einer Datei anlegen (Position: {outline, afterBlock} oder frei {left, top}). */
  async insertBlockFromFile(file, target = null) {
    const info = await this._readFileForImport(file);
    if (!info || !this.view.page || this.view.readOnly || this.view.saving) return null;
    const state = this.insertCodeBlock({ lang: info.lang, code: info.code, target, fileName: info.name });
    if (state) {
      state.textarea.setSelectionRange(0, 0);
      state.textarea.scrollTop = 0;
      this._importStatus(info);
    }
    return state;
  }

  /** Datei in einen bestehenden Block übernehmen; bei vorhandenem Code: Ersetzen oder Anhängen. */
  async importFileIntoBlock(tableEl, file) {
    const state = this.blocks.get(tableEl);
    if (!state || this.view.readOnly || this.view.saving) return false;
    const info = await this._readFileForImport(file);
    if (!info || !this.blocks.has(tableEl) || this.view.saving) return false;

    let mode = 'ersetzen';
    if (state.code.trim()) {
      const text = `Der Codeblock enthält bereits Code. Inhalt aus „${info.name}“ ersetzen oder unten anhängen?`;
      if (this.onChoose) {
        mode = await this.onChoose(text, [
          { value: 'anhaengen', label: 'Anhängen' },
          { value: 'ersetzen', label: 'Ersetzen', primaer: true },
        ]);
      } else {
        mode = (await this.onConfirm(text, 'Ersetzen')) ? 'ersetzen' : null;
      }
      if (!mode) {
        this.onStatus('Import abgebrochen');
        return false;
      }
    }

    if (mode === 'anhaengen') {
      let next = appendCode(state.code, info.code);
      let truncated = info.truncated;
      // Auch zusammen nicht über die Grenze: angehängten Teil kürzen
      const limited = limitCode(next);
      if (limited.truncated) {
        next = limited.code;
        truncated = true;
      }
      const lang = state.lang === 'auto' ? info.lang : null;
      state.setContent(next, lang);
      info.truncated = truncated;
    } else {
      state.setContent(info.code, info.lang);
      state.textarea.setSelectionRange(0, 0);
      state.textarea.scrollTop = 0;
      this._setCaption(state, info.name);
    }
    state.textarea.focus({ preventScroll: true });
    this.view._markDirty();
    this.view._fitPage();
    this._importStatus({ ...info, lang: state.lang });
    return true;
  }

  /**
   * Vom MediaController beim Ablegen aufgerufen: Quelltext-Dateien werden zu Codeblöcken
   * (auf einem Codeblock abgelegt: Import in diesen Block). Gibt die übrigen Dateien zurück.
   */
  takeDroppedFiles(files, e, dropTarget = null) {
    if (this.view.readOnly || this.view.saving || !files?.length) return files || [];
    const tableEl = e?.target?.closest?.('table.kl-code-active');
    const onBlock = tableEl && this.blocks.has(tableEl) ? tableEl : null;
    const codeFiles = [];
    const rest = [];
    for (const f of files) {
      const name = f?.name || '';
      // Auf einem Codeblock: alles außer Bildern/PDFs als Text versuchen; sonst nur bekannte Quelltext-Endungen
      const asCode = onBlock ? classifyFile(name, f?.type) === 'file' : isCodeFilename(name);
      (asCode ? codeFiles : rest).push(f);
    }
    if (!codeFiles.length) return files;

    (async () => {
      let afterTable = null;
      let first = codeFiles;
      if (onBlock) {
        await this.importFileIntoBlock(onBlock, codeFiles[0]);
        afterTable = onBlock;
        first = codeFiles.slice(1);
      }
      for (const f of first) {
        let target = dropTarget;
        if (afterTable?.isConnected) {
          const outline = afterTable.closest('.kl-outline');
          if (outline) target = { outline, afterBlock: afterTable };
        }
        const state = await this.insertBlockFromFile(f, target);
        if (state) afterTable = state.tableEl;
      }
    })().catch((err) => this.onStatus(`Import fehlgeschlagen: ${err.message}`, { error: true, sticky: true }));
    return rest;
  }

  /** Dateiname als Bildunterschrift über dem Block setzen bzw. aktualisieren. */
  _setCaption(state, fileName) {
    const name = String(fileName || '').trim();
    if (!name || !state?.tableEl?.isConnected) return;
    let cap = captionFor(state.tableEl, state.id);
    if (!cap) {
      cap = document.createElement('p');
      cap.setAttribute('data-id', `${CAPTION_PREFIX}${state.id}`);
      state.tableEl.before(cap);
    }
    cap.setAttribute('style', CAPTION_STYLE);
    cap.textContent = name;
  }

  /** Kopfzeile „Als Datei …“: Code mit passender Endung speichern. */
  async exportBlock(tableEl) {
    const state = this.blocks.get(tableEl);
    if (!state) return false;
    const cap = captionFor(tableEl, state.id);
    const lang = state.lang === 'auto' ? (highlightCode(state.code, 'auto').detected || 'plaintext') : state.lang;
    const defaultName = exportFilename(cap?.textContent, lang);
    const text = state.code && !state.code.endsWith('\n') ? `${state.code}\n` : state.code;
    try {
      const r = await window.kladde?.media?.saveFile?.({ defaultName, data: new TextEncoder().encode(text) });
      if (r?.saved) this.onStatus(`Gespeichert als „${r.name}“`);
      return !!r?.saved;
    } catch (e) {
      this.onStatus(`Speichern fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
      return false;
    }
  }

  _deleteBlock(tableEl) {
    const state = this.blocks.get(tableEl);
    if (state) {
      clearTimeout(state.copyTimer);
      this.blocks.delete(tableEl);
      captionFor(tableEl, state.id)?.remove();
    }
    const outline = tableEl.closest('.kl-outline');
    tableEl.remove();
    if (outline && outline.classList.contains('kl-new') && !outline.textContent.trim() && !outline.querySelector('img, object, table')) {
      outline.remove();
      this.view.newOutlines = this.view.newOutlines.filter((o) => o.el !== outline);
    } else if (outline && !outline.children.length) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      outline.append(p);
    }
    this.view._markDirty();
    this.view._fitPage();
  }
}
