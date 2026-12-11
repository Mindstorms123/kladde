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

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const AUTO_PAIRS_KEY = 'klCodeAutoPairs';

function loadAutoPairsPref() {
  try { return localStorage.getItem(AUTO_PAIRS_KEY) !== '0'; } catch { return true; }
}

function saveAutoPairsPref(val) {
  try { localStorage.setItem(AUTO_PAIRS_KEY, val ? '1' : '0'); } catch { /* ignore */ }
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
  constructor(view, { onStatus = () => {} } = {}) {
    this.view = view;
    this.onStatus = onStatus;
    this.blocks = new Map(); // tableEl -> blockState
    this._autoPairs = loadAutoPairsPref();
    this._onContentInput = (e) => this._handleContentInput(e);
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
  insertCodeBlock({ lang = 'auto', code = '', target = null } = {}) {
    if (!this.view.page || this.view.readOnly || this.view.saving) return null;
    if (this.view.mode === 'pen') this.view.setMode('text');

    let pos = target || this._findInsertionTarget();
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

    const { outline, afterBlock, replaceBlock } = pos;
    // Leeren einzigen Platzhalter-Absatz (ohne Graph-ID) oder ```-Zeile direkt ersetzen, sonst nach Absatz einfügen
    const replaceEmptySolo = afterBlock
      && afterBlock.tagName === 'P'
      && !afterBlock.getAttribute('id')
      && !afterBlock.textContent.trim()
      && !afterBlock.querySelector('img, object, table')
      && outline.children.length === 1;

    if (replaceBlock && replaceBlock.parentElement === outline) {
      replaceBlock.replaceWith(table);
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
    this.view._markDirty();
    this.view._fitPage();
    if (state) {
      state.textarea.focus();
      state.textarea.setSelectionRange(normCode.length, normCode.length);
      table.scrollIntoView({ block: 'nearest' });
    }
    return state;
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

    bar.append(langSelect, detectedBadge, spacer, pairsBtn, copyBtn);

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

    state.undo = () => {
      if (state.historyIdx <= 0) return;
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

  _deleteBlock(tableEl) {
    const state = this.blocks.get(tableEl);
    if (state) {
      clearTimeout(state.copyTimer);
      this.blocks.delete(tableEl);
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
