// Reine Such- und Textausschnitt-Logik (ohne Electron/DOM – in Node testbar)

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
};

/** Dekodiert gängige HTML-Entitäten. */
export function decodeEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-zA-Z]+);/g, (m, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const n = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    if (code.startsWith('#')) {
      const n = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code] ?? m;
  });
}

/** Extrahiert durchsuchbaren Klartext aus OneNote-HTML (ohne Skripte/Styles). */
export function htmlToPlainText(html) {
  let s = String(html || '');
  // Nur Body durchsuchen, falls vorhanden (Titel wird separat geführt)
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(s);
  if (bodyMatch) s = bodyMatch[1];

  // Skripte/Styles entfernen
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  // Dateianhang-Namen sichtbar machen
  s = s.replace(/<object\b[^>]*\bdata-attachment="([^"]*)"[^>]*>/gi, (_m, name) => ` ${name} `);
  // Blockgrenzen durch Leerzeichen trennen, damit Wörter nicht verschmelzen
  s = s.replace(/<\/?(?:p|div|li|ul|ol|table|tr|td|th|h[1-6]|br|blockquote|hr)\b[^>]*>/gi, ' ');
  // Übrige Tags entfernen
  s = s.replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}

/**
 * Erzeugt einen Textausschnitt rund um den ersten Treffer.
 * Rückgabe als { before, match, after }, damit die Oberfläche sicher ohne innerHTML hervorheben kann.
 */
export function makeSnippet(text, query, maxLen = 120) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const q = String(query || '').trim();
  if (!clean) return { before: '', match: '', after: '' };
  if (!q) {
    return {
      before: clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}…` : clean,
      match: '',
      after: '',
    };
  }

  const lower = clean.toLowerCase();
  const idx = lower.indexOf(q.toLowerCase());
  if (idx < 0) {
    return {
      before: clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}…` : clean,
      match: '',
      after: '',
    };
  }

  const matchLen = q.length;
  const context = Math.max(20, Math.floor((maxLen - matchLen) / 2));
  let start = Math.max(0, idx - context);
  let end = Math.min(clean.length, idx + matchLen + context);

  // Möglichst an Wortgrenzen ausrichten
  if (start > 0) {
    const space = clean.indexOf(' ', start);
    if (space >= 0 && space < idx) start = space + 1;
  }
  if (end < clean.length) {
    const space = clean.lastIndexOf(' ', end);
    if (space > idx + matchLen) end = space;
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return {
    before: `${prefix}${clean.slice(start, idx)}`,
    match: clean.slice(idx, idx + matchLen),
    after: `${clean.slice(idx + matchLen, end)}${suffix}`,
  };
}

/** Durchsucht lokale Index-Einträge nach dem Suchbegriff. */
export function searchIndexEntries(entries, query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const needle = q.toLowerCase();
  const hits = [];

  for (const e of entries || []) {
    const title = String(e.title || '');
    const text = String(e.text || '');
    const inTitle = title.toLowerCase().includes(needle);
    const inText = text.toLowerCase().includes(needle);
    if (!inTitle && !inText) continue;

    hits.push({
      pageId: e.pageId,
      title: title || 'Ohne Titel',
      sectionId: e.sectionId || '',
      sectionName: e.sectionName || '',
      notebookId: e.notebookId || '',
      notebookName: e.notebookName || '',
      modified: e.modified || '',
      level: e.level || 0,
      order: e.order ?? 0,
      snippet: makeSnippet(text, q),
      matchInTitle: inTitle,
      source: 'local',
      _score: (inTitle ? 2 : 0) + (inText ? 1 : 0),
    });
  }

  hits.sort((a, b) => b._score - a._score || String(b.modified).localeCompare(String(a.modified)));
  return hits.map(({ _score, ...rest }) => rest);
}

/** Führt Online- und lokale Suchtreffer ohne Duplikate zusammen (lokale Textausschnitte bleiben erhalten). */
export function mergeSearchResults(onlineResults, localResults) {
  const byId = new Map();
  for (const item of localResults || []) {
    byId.set(item.pageId, item);
  }
  for (const item of onlineResults || []) {
    const existing = byId.get(item.pageId);
    if (existing) {
      byId.set(item.pageId, {
        ...item,
        ...existing,
        sectionId: existing.sectionId || item.sectionId || '',
        sectionName: existing.sectionName || item.sectionName || '',
        notebookId: existing.notebookId || item.notebookId || '',
        notebookName: existing.notebookName || item.notebookName || '',
        modified: item.modified || existing.modified || '',
        snippet: existing.snippet?.match ? existing.snippet : (item.snippet || existing.snippet),
        source: 'both',
      });
    } else {
      byId.set(item.pageId, item);
    }
  }
  return [...byId.values()];
}
