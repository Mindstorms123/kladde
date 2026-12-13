// Reine Logik für die Hintergrund-Synchronisierung (ohne Electron – in Node testbar)
import { findInkAttachment } from '../renderer/ink-sync/commands.js';

const RES_URL_RE = /\/onenote\/resources\/([^/?#"']+)\/(?:\$value|content)/i;
const ATTR_SRC_RE = /\b(?:src|data-fullres-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** Vergleicht zwei lastModifiedDateTime-Zeitstempel unabhängig von Sekundenbruchteilen. */
export function sameModified(a, b) {
  if (!a || !b) return false;
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (Number.isFinite(msA) && Number.isFinite(msB)) return msA === msB;
  return String(a).trim() === String(b).trim();
}

/** Filtert geschlossene Notizbücher aus dem Baum heraus. */
export function filterVisibleNotebooks(tree, closedIds) {
  const closed = closedIds instanceof Set ? closedIds : new Set(closedIds || []);
  return (tree || []).filter((nb) => nb && !closed.has(nb.id));
}

/** Sammelt alle Abschnitte (inkl. Abschnittsgruppen) aus den sichtbaren Notizbüchern. */
export function collectSections(notebooks) {
  const out = [];
  const walk = (node, nb) => {
    for (const s of node.sections || []) {
      out.push({
        sectionId: s.id,
        sectionName: s.name || '',
        notebookId: nb.id,
        notebookName: nb.name || '',
        modified: s.modified || '',
      });
    }
    for (const g of node.groups || []) walk(g, nb);
  };
  for (const nb of notebooks || []) walk(nb, nb);
  return out;
}

/** Ordnet Abschnitte so, dass der aktive Abschnitt und sein Notizbuch zuerst kommen. */
export function prioritizeSections(sections, focusSectionId = null, focusNotebookId = null) {
  if (!focusSectionId && !focusNotebookId) return [...(sections || [])];
  const list = [...(sections || [])];
  const score = (s) => {
    if (focusSectionId && s.sectionId === focusSectionId) return 0;
    if (focusNotebookId && s.notebookId === focusNotebookId) return 1;
    return 2;
  };
  return list.sort((a, b) => score(a) - score(b));
}

/** Ordnet Seiten so, dass die aktuell offene (oder im aktiven Abschnitt liegende) Seite zuerst kommt. */
export function prioritizePages(pages, focusPageId = null, focusSectionId = null) {
  if (!focusPageId && !focusSectionId) return [...(pages || [])];
  const list = [...(pages || [])];
  const score = (p) => {
    const pid = p.pageId || p.id;
    if (focusPageId && pid === focusPageId) return 0;
    if (focusSectionId && p.sectionId === focusSectionId) return 1;
    return 2;
  };
  return list.sort((a, b) => score(a) - score(b));
}

/** Wählt den nächsten Index aus einer Warteschlange anhand einer Priorisierungsfunktion (ohne Sortierung der ganzen Liste). */
export function pickNextIndex(items, getPriority) {
  if (!items?.length) return -1;
  let bestIdx = 0;
  let bestScore = getPriority(items[0]);
  if (bestScore === 0) return 0;
  for (let i = 1; i < items.length; i++) {
    const score = getPriority(items[i]);
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
      if (bestScore === 0) break;
    }
  }
  return bestIdx;
}

/** Prüft, ob der Seiteninhalt neu von Graph geladen werden muss. */
export function needsPageContentFetch({ page, cachedPage, isQueued = false, isDirty = false }) {
  if (isQueued || isDirty) return false;
  if (!cachedPage || typeof cachedPage?.data?.html !== 'string') return true;
  if (cachedPage.stale) return true;
  return !sameModified(cachedPage.modified, page?.modified);
}

/** Extrahiert eindeutige Graph-Ressourcen-IDs (Bilder und kladde-ink.json) aus Seiten-HTML. */
export function extractResourceIds(html) {
  const src = String(html || '');
  const seen = new Set();
  const out = [];
  const add = (id) => {
    if (!id) return;
    let decoded = id;
    try { decoded = decodeURIComponent(id); } catch { /* roh behalten */ }
    if (!decoded || seen.has(decoded)) return;
    seen.add(decoded);
    out.push(decoded);
  };

  for (const imgMatch of src.matchAll(/<img\b[^>]*>/gi)) {
    for (const attrMatch of imgMatch[0].matchAll(ATTR_SRC_RE)) {
      const url = attrMatch[1] ?? attrMatch[2] ?? '';
      const resMatch = RES_URL_RE.exec(url);
      if (resMatch) add(resMatch[1]);
    }
  }

  const inkAtt = findInkAttachment(src);
  if (inkAtt.found && inkAtt.resourceId) add(inkAtt.resourceId);

  return out;
}

/** Liest den Seitentitel aus dem <title>-Tag, falls keine Metadaten vorliegen. */
export function extractTitleFromHtml(html) {
  const m = /<title>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? m[1] : '';
}
