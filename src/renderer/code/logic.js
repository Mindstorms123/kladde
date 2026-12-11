// Reine Codeblock-Logik: Umwandlung Code <-> OneNote-HTML, Einrückung, Klammerpaare (ohne DOM)
import { highlightCode, normalizeCodeText, normalizeLanguage } from './highlight.js';

export const CODE_BG = '#f6f8fa';
export const CODE_BORDER = '#d0d7de';
export const CODE_TEXT = '#24292e';
export const CODE_P_STYLE = "font-family:Consolas,'Courier New',monospace;font-size:10pt;margin:0;color:#24292e";
export const CODE_TD_STYLE = `border:1px solid ${CODE_BORDER};background-color:${CODE_BG};padding:10px 12px`;
export const CODE_TABLE_STYLE = `border-collapse:collapse;width:100%;background-color:${CODE_BG}`;

const CODE_ID_RE = /^kl-code-([a-z0-9]+)(?:-([a-z0-9_]+))?$/i;

/** Erzeugt den data-id-Marker für einen Codeblock, z. B. "kl-code-a1b2c3-python". */
export function formatCodeDataId(id, lang = 'auto') {
  const cleanId = String(id || '').replace(/[^a-z0-9]/gi, '') || 'block';
  const normLang = normalizeLanguage(lang);
  return `kl-code-${cleanId}-${normLang}`;
}

/** Liest ID und Sprache aus einem data-id-Attribut aus; null wenn kein Codeblock. */
export function parseCodeDataId(dataId) {
  const m = CODE_ID_RE.exec(String(dataId || '').trim());
  if (!m) return null;
  return { id: m[1], lang: normalizeLanguage(m[2] || 'auto') };
}

// Helles GitHub-Light-Farbschema als Inline-Styles für OneNote (gut lesbar auf hellem Hintergrund)
const TOKEN_STYLE = {
  'hljs-doctag': 'color:#d73a49',
  'hljs-keyword': 'color:#d73a49',
  'hljs-template-tag': 'color:#d73a49',
  'hljs-template-variable': 'color:#d73a49',
  'hljs-type': 'color:#d73a49',
  'hljs-title': 'color:#6f42c1',
  'hljs-attr': 'color:#005cc5',
  'hljs-attribute': 'color:#005cc5',
  'hljs-literal': 'color:#005cc5',
  'hljs-meta': 'color:#005cc5',
  'hljs-number': 'color:#005cc5',
  'hljs-operator': 'color:#005cc5',
  'hljs-selector-attr': 'color:#005cc5',
  'hljs-selector-class': 'color:#005cc5',
  'hljs-selector-id': 'color:#005cc5',
  'hljs-regexp': 'color:#032f62',
  'hljs-string': 'color:#032f62',
  'hljs-built_in': 'color:#e36209',
  'hljs-symbol': 'color:#e36209',
  'hljs-comment': 'color:#6a737d',
  'hljs-code': 'color:#6a737d',
  'hljs-formula': 'color:#6a737d',
  'hljs-name': 'color:#22863a',
  'hljs-quote': 'color:#22863a',
  'hljs-selector-tag': 'color:#22863a',
  'hljs-selector-pseudo': 'color:#22863a',
  'hljs-section': 'color:#005cc5;font-weight:bold',
  'hljs-bullet': 'color:#735c0f',
  'hljs-emphasis': 'font-style:italic',
  'hljs-strong': 'font-weight:bold',
  'hljs-addition': 'color:#22863a;background-color:#f0fff4',
  'hljs-deletion': 'color:#b31d28;background-color:#ffeef0',
};

function styleForClassAttr(classAttr) {
  const parts = String(classAttr || '').trim().split(/\s+/).filter(Boolean);
  if (parts.includes('hljs-variable')) {
    return parts.includes('language_') ? 'color:#d73a49' : 'color:#005cc5';
  }
  for (const cls of parts) {
    if (TOKEN_STYLE[cls]) return TOKEN_STYLE[cls];
  }
  return '';
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Dekodiert HTML-Entitäten (inkl. &nbsp; / \u00a0 als normales Leerzeichen). */
export function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-zA-Z]+);/g, (m, code) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        const n = Number.parseInt(code.slice(2), 16);
        if (!Number.isFinite(n)) return m;
        return n === 160 ? ' ' : String.fromCodePoint(n);
      }
      if (code.startsWith('#')) {
        const n = Number.parseInt(code.slice(1), 10);
        if (!Number.isFinite(n)) return m;
        return n === 160 ? ' ' : String.fromCodePoint(n);
      }
      return NAMED_ENTITIES[code] ?? m;
    });
}

function escapeAttrText(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function encodeLineRuns(runs) {
  const fullLine = runs.map((r) => r.text).join('');
  if (!fullLine) return '<br>';

  let firstNonSpace = fullLine.search(/[^ ]/);
  if (firstNonSpace < 0) firstNonSpace = fullLine.length;
  const len = fullLine.length;

  let pos = 0;
  let out = '';
  for (const run of runs) {
    let chunk = '';
    for (let i = 0; i < run.text.length; i++, pos++) {
      const ch = run.text[i];
      if (ch === '&') chunk += '&amp;';
      else if (ch === '<') chunk += '&lt;';
      else if (ch === '>') chunk += '&gt;';
      else if (ch === '"') chunk += '&quot;';
      else if (ch === ' ') {
        const isLeading = pos < firstNonSpace;
        const isTrailing = pos === len - 1;
        const nextIsSpace = fullLine[pos + 1] === ' ';
        chunk += (isLeading || isTrailing || nextIsSpace) ? '&nbsp;' : ' ';
      } else {
        chunk += ch;
      }
    }
    if (chunk) out += run.style ? `<span style="${run.style}">${chunk}</span>` : chunk;
  }
  return out;
}

/**
 * Wandelt highlight.js-Ausgabe in je-Zeile-HTML-Fragmente mit Inline-Styles und geschützten Leerzeichen um.
 * @returns {string[]}
 */
export function hljsHtmlToInlineLines(hljsHtml) {
  const lines = [[]];
  const stack = [];
  const tokenRe = /<span\s+class="([^"]*)">|<\/span>|([^<]+)/g;

  const pushSegment = (style, text) => {
    const line = lines[lines.length - 1];
    const prev = line[line.length - 1];
    if (prev && prev.style === style) prev.text += text;
    else line.push({ style, text });
  };

  let m;
  while ((m = tokenRe.exec(String(hljsHtml || ''))) !== null) {
    if (m[1] !== undefined) {
      const own = styleForClassAttr(m[1]);
      const inherited = stack.length ? stack[stack.length - 1] : '';
      stack.push(own || inherited);
    } else if (m[0] === '</span>') {
      if (stack.length) stack.pop();
    } else if (m[2] !== undefined) {
      const style = stack.length ? stack[stack.length - 1] : '';
      const plain = decodeHtmlEntities(m[2]);
      const parts = plain.split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) lines.push([]);
        if (parts[i]) pushSegment(style, parts[i]);
      }
    }
  }

  return lines.map(encodeLineRuns);
}

/** Erzeugt die inneren <p>-Zeilen für die OneNote-Codezelle. */
export function codeToLineParagraphsHtml(code, lang = 'auto') {
  const { html, detected } = highlightCode(code, lang);
  const lineHtmls = hljsHtmlToInlineLines(html);
  return {
    paragraphsHtml: lineHtmls.map((inner) => `<p style="${CODE_P_STYLE}">${inner}</p>`).join(''),
    lineHtmls,
    detected,
  };
}

/** Erzeugt vollständiges OneNote-HTML (einzellige Tabelle mit Inline-Farben). */
export function codeToOneNoteHtml({ id, lang = 'auto', code = '' }) {
  const dataId = formatCodeDataId(id, lang);
  const { paragraphsHtml } = codeToLineParagraphsHtml(code, lang);
  return `<table data-id="${escapeAttrText(dataId)}" style="${CODE_TABLE_STYLE}"><tbody><tr><td style="${CODE_TD_STYLE}">${paragraphsHtml}</td></tr></tbody></table>`;
}

function readAttr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs || '');
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? '') : '';
}

function extractLinesFromInlineHtml(fragment) {
  const clean = String(fragment || '').replace(/[\r\n]+/g, '');
  const withoutTagsExceptBr = clean.replace(/<(?!br\b)[^>]+>/gi, '');
  if (!withoutTagsExceptBr || /^(?:\s*<br\s*\/?>\s*)$/i.test(withoutTagsExceptBr)) {
    return [''];
  }
  const withNl = withoutTagsExceptBr.replace(/<br\s*\/?>/gi, '\n');
  return decodeHtmlEntities(withNl).split('\n');
}

/**
 * Parst OneNote-HTML (inkl. typischem Graph-Output) zurück in { id, lang, code }.
 * Gibt null zurück, falls es kein erkannter 1×1-Codeblock ist (Fallback auf normale Tabelle).
 */
export function oneNoteHtmlToCode(html) {
  const s = String(html || '').trim();
  const tableMatch = /^<table\b([^>]*)>([\s\S]*)<\/table>$/i.exec(s);
  if (!tableMatch) return null;
  const [, tableAttrs, tableBody] = tableMatch;
  if (/<table\b/i.test(tableBody)) return null;

  const meta = parseCodeDataId(readAttr(tableAttrs, 'data-id'));
  if (!meta) return null;

  const rows = [...tableBody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (rows.length !== 1) return null;

  const cells = [...rows[0][1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
  if (cells.length !== 1) return null;

  const cellHtml = cells[0][1];
  if (/<(?:img|object|table|ul|ol)\b/i.test(cellHtml)) return null;

  const blocks = [...cellHtml.matchAll(/<(p|div)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  const lines = [];
  if (blocks.length > 0) {
    for (const b of blocks) {
      lines.push(...extractLinesFromInlineHtml(b[2]));
    }
  } else {
    lines.push(...extractLinesFromInlineHtml(cellHtml));
  }

  return {
    id: meta.id,
    lang: meta.lang,
    code: normalizeCodeText(lines.join('\n')),
  };
}

/** Rückt ausgewählte Zeile(n) mit 4 Leerzeichen ein oder aus (Tab / Umschalt+Tab). */
export function indentCode(code, selStart, selEnd, outdent = false, unit = '    ') {
  const text = String(code ?? '');
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));

  if (!outdent && start === end) {
    return {
      code: text.slice(0, start) + unit + text.slice(end),
      selStart: start + unit.length,
      selEnd: start + unit.length,
    };
  }

  const blockStart = text.lastIndexOf('\n', start - 1) + 1;
  // Wenn die Auswahl direkt nach einem Zeilenumbruch endet, diese leere Folgezeile nicht mit einrücken
  const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const afterEnd = text.indexOf('\n', effectiveEnd);
  const blockEnd = afterEnd === -1 ? text.length : afterEnd;

  const region = text.slice(blockStart, blockEnd);
  const lines = region.split('\n');
  let newStart = start;
  let newEnd = end;
  let cursor = blockStart;

  const transformed = lines.map((line) => {
    const lineEnd = cursor + line.length;
    let updated = line;
    if (!outdent) {
      updated = unit + line;
      if (start >= cursor && start <= lineEnd && start !== blockStart) newStart += unit.length;
      else if (start === blockStart && lines.length === 1 && start > blockStart) newStart += unit.length;
      newEnd += unit.length;
    } else {
      let remove = 0;
      if (line.startsWith('\t')) remove = 1;
      else {
        while (remove < unit.length && line[remove] === ' ') remove++;
      }
      updated = line.slice(remove);
      if (remove > 0) {
        if (start > cursor) newStart -= Math.min(remove, start - cursor);
        if (end > cursor) newEnd -= Math.min(remove, end - cursor);
      }
    }
    cursor += line.length + 1;
    return updated;
  });

  return {
    code: text.slice(0, blockStart) + transformed.join('\n') + text.slice(blockEnd),
    selStart: Math.max(blockStart, newStart),
    selEnd: Math.max(Math.max(blockStart, newStart), newEnd),
  };
}

/** Fügt einen Zeilenumbruch ein und übernimmt die Einrückung der aktuellen Zeile. */
export function newlineWithIndent(code, selStart, selEnd) {
  const text = String(code ?? '');
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const beforeCaret = text.slice(lineStart, start);
  const indentMatch = /^[ \t]*/.exec(beforeCaret);
  const indent = (indentMatch ? indentMatch[0] : '').replace(/\t/g, '    ');
  const insertion = `\n${indent}`;
  return {
    code: text.slice(0, start) + insertion + text.slice(end),
    selStart: start + insertion.length,
    selEnd: start + insertion.length,
  };
}

const PAIRS = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
};
const CLOSERS = new Set([')', ']', '}']);

/**
 * Optionale automatische Klammer-/Anführungszeichen-Paare.
 * Gibt null zurück, falls das normale Standardverhalten greifen soll.
 */
export function handlePairKey(code, selStart, selEnd, key) {
  const text = String(code ?? '');
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));

  if (key === 'Backspace' && start === end && start > 0) {
    const prev = text[start - 1];
    const next = text[start];
    if (PAIRS[prev] && PAIRS[prev] === next) {
      return {
        code: text.slice(0, start - 1) + text.slice(start + 1),
        selStart: start - 1,
        selEnd: start - 1,
      };
    }
    return null;
  }

  if (PAIRS[key]) {
    const close = PAIRS[key];
    // Bei Auswahl: Auswahl umschließen
    if (start !== end) {
      const selected = text.slice(start, end);
      return {
        code: text.slice(0, start) + key + selected + close + text.slice(end),
        selStart: start + 1,
        selEnd: end + 1,
      };
    }
    // Gleiches Anführungszeichen direkt überspringen
    if (key === close && text[start] === close) {
      return { code: text, selStart: start + 1, selEnd: start + 1 };
    }
    // Kein Auto-Paar bei Anführungszeichen direkt nach Buchstabe/Ziffer (z. B. don't)
    if (key === close && start > 0 && /[A-Za-z0-9_äöüÄÖÜß]/.test(text[start - 1])) {
      return null;
    }
    const next = text[start];
    if (!next || /[\s)\]}\,;:]/.test(next)) {
      return {
        code: text.slice(0, start) + key + close + text.slice(start),
        selStart: start + 1,
        selEnd: start + 1,
      };
    }
    return null;
  }

  if (CLOSERS.has(key) && start === end && text[start] === key) {
    return { code: text, selStart: start + 1, selEnd: start + 1 };
  }

  return null;
}
