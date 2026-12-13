// Reine Logik für den Baum-/Stapel-Export (Pfadaufbau, Sortierung, Unterseiten, Kollisionen, Pfadlängen).
// Ohne Electron – vollständig in Node testbar.
import path from 'node:path';
import { sanitizeFilename } from '../filename.js';

const EXTENSION_BY_FORMAT = {
  pdf: '.pdf',
  png: '.png',
  html: '.html',
  xopp: '.xopp',
};

/**
 * Kürzt einen Dateinamen/Ordnernamen sicher auf Zeichen- und UTF-8-Byte-Grenzen (ohne Surrogate-Paare zu zerreißen).
 */
export function truncateSegmentUtf8(name, { maxChars = 140, maxBytes = 180, keepExt = false, fallback = 'Eintrag' } = {}) {
  const str = String(name ?? '').trim();
  if (!str) return fallback;
  let ext = '';
  let stem = str;
  if (keepExt) {
    const dot = str.lastIndexOf('.');
    if (dot > 0 && str.length - dot <= 20) {
      ext = str.slice(dot);
      stem = str.slice(0, dot);
    }
  }
  const extBytes = Buffer.byteLength(ext, 'utf8');
  const stemMaxChars = Math.max(1, maxChars - ext.length);
  const stemMaxBytes = Math.max(4, maxBytes - extBytes);

  let out = '';
  let chars = 0;
  let bytes = 0;
  for (const cp of stem) {
    const cpLen = cp.length;
    const cpBytes = Buffer.byteLength(cp, 'utf8');
    if (chars + cpLen > stemMaxChars || bytes + cpBytes > stemMaxBytes) break;
    out += cp;
    chars += cpLen;
    bytes += cpBytes;
  }
  out = out.replace(/[\s.]+$/g, '').trim();
  return `${out || fallback}${ext}`;
}

/**
 * Erzeugt ein im Ordner eindeutiges (Groß-/Kleinschreibung-unabhängiges), sicheres Pfadsegment.
 * Trägt den endgültigen Namen (inkl. optionaler Erweiterung) in `usedLower` ein.
 */
export function uniqueSegment(desired, usedLower, { ext = '', maxChars = 140, maxBytes = 180, fallback = 'Eintrag' } = {}) {
  // Schrägstriche in OneNote-Titeln (z. B. "C++/Rust", "1/2") durch "_" ersetzen, bevor sanitizeFilename
  // auf Pfadsegmente prüft (sonst würde alles vor "/" verworfen).
  const safeInput = String(desired ?? '').replace(/[/\\]+/g, '_');
  const clean = sanitizeFilename(safeInput, fallback);
  const stemBudget = {
    maxChars: Math.max(8, maxChars - ext.length),
    maxBytes: Math.max(16, maxBytes - Buffer.byteLength(ext, 'utf8')),
    keepExt: false,
    fallback,
  };
  const baseStem = truncateSegmentUtf8(clean, stemBudget);
  const take = (stem) => {
    const full = `${stem}${ext}`;
    const key = full.toLowerCase();
    if (usedLower.has(key)) return null;
    usedLower.add(key);
    return { stem, name: full };
  };

  const first = take(baseStem);
  if (first) return first;

  for (let i = 2; i < 10000; i++) {
    const suffix = ` (${i})`;
    const trimmed = truncateSegmentUtf8(baseStem, {
      maxChars: Math.max(4, stemBudget.maxChars - suffix.length),
      maxBytes: Math.max(8, stemBudget.maxBytes - Buffer.byteLength(suffix, 'utf8')),
      keepExt: false,
      fallback,
    });
    const hit = take(`${trimmed}${suffix}`);
    if (hit) return hit;
  }
  const ts = ` (${Date.now()})`;
  const stem = `${truncateSegmentUtf8(baseStem, { maxChars: Math.max(4, stemBudget.maxChars - ts.length), maxBytes: Math.max(8, stemBudget.maxBytes - Buffer.byteLength(ts, 'utf8')), fallback })}${ts}`;
  usedLower.add(`${stem}${ext}`.toLowerCase());
  return { stem, name: `${stem}${ext}` };
}

/**
 * Sortiert Seiten nach OneNote-Reihenfolge (`order`) und berechnet Präfixe für Reihenfolge & Unterseiten (`level`).
 * - `numbered: true`: hierarchische Nummerierung (`01 `, `01.01 `, `01.01.01 `, `02 `) – erhält exakte Reihenfolge
 *   und Unterseiten-Beziehung in jedem Dateimanager ohne zusätzliche Unterordner.
 * - `numbered: false`: kein Nummernpräfix; Unterseiten erhalten `-- ` je Ebene.
 */
export function buildPagePrefixes(pages, { numbered = true } = {}) {
  const sorted = [...(pages || [])]
    .map((page, idx) => ({ page, idx }))
    .sort((a, b) => ((a.page.order ?? 0) - (b.page.order ?? 0)) || (a.idx - b.idx))
    .map((x) => x.page);

  if (!numbered) {
    return sorted.map((page) => {
      const level = Math.max(0, Math.min(3, Math.floor(page.level || 0)));
      return { page, level, prefix: level > 0 ? '-- '.repeat(level) : '' };
    });
  }

  // Pass 1: Zähler pro Elternknoten ermitteln, um führende Nullen (mind. 2 Stellen) je Gruppe sauber zu bestimmen.
  const entries = [];
  const stack = []; // [{ count, childrenMax }]
  const rootGroup = { count: 0 };
  const groupsAt = []; // Für jeden Eintrag: Referenz auf das Gruppen-Objekt, in dem er zählt

  for (const page of sorted) {
    const level = Math.max(0, Math.min(5, Math.floor(page.level || 0)));
    while (stack.length > level + 1) stack.pop();
    while (stack.length < level) {
      // Verwaister Unterpunkt ohne vorherige Elternebene → synthetische Ebene 00
      stack.push({ num: 0, childGroup: { count: 0 } });
    }
    const parentGroup = level === 0 ? rootGroup : stack[level - 1].childGroup;
    parentGroup.count += 1;
    const num = parentGroup.count;
    const node = { num, childGroup: { count: 0 } };
    stack[level] = node;
    const nums = stack.slice(0, level + 1).map((n) => n.num);
    const parentGroups = [rootGroup, ...stack.slice(0, level).map((n) => n.childGroup)];
    groupsAt.push({ page, level, nums, parentGroups });
  }

  for (const item of groupsAt) {
    const parts = item.nums.map((n, depth) => {
      const totalInGroup = item.parentGroups[depth]?.count || n;
      const width = Math.max(2, String(Math.max(1, totalInGroup)).length);
      return String(n).padStart(width, '0');
    });
    entries.push({ page: item.page, level: item.level, prefix: `${parts.join('.')} ` });
  }
  return entries;
}

/**
 * Sucht Notizbuch, Abschnittsgruppe oder Abschnitt im OneNote-Baum.
 */
export function findExportScope(tree, { kind, id } = {}) {
  if (!kind || !id) return null;
  for (const nb of tree || []) {
    if (kind === 'notebook' && nb.id === id) {
      return { kind: 'notebook', id: nb.id, name: nb.name || 'Notizbuch', notebookId: nb.id, node: nb };
    }
    const walk = (node) => {
      for (const s of node.sections || []) {
        if (kind === 'section' && s.id === id) {
          return { kind: 'section', id: s.id, name: s.name || 'Abschnitt', notebookId: nb.id, node: s };
        }
      }
      for (const g of node.groups || []) {
        if (kind === 'group' && g.id === id) {
          return { kind: 'group', id: g.id, name: g.name || 'Abschnittsgruppe', notebookId: nb.id, node: g };
        }
        const hit = walk(g);
        if (hit) return hit;
      }
      return null;
    };
    const hit = walk(nb);
    if (hit) return hit;
  }
  return null;
}

/**
 * Plant die Ordnerstruktur (Notizbuch/Abschnittsgruppen/Abschnitte) unterhalb von `rootDir`.
 * `rootDir` ist bereits der benannte Zielordner des gewählten Bereichs (z. B. `/Export/Studium`).
 */
export function planScopeStructure(scopeResult, rootDir, { maxFolderChars = 80 } = {}) {
  if (!scopeResult) throw new Error('Export-Bereich nicht gefunden');
  const dirsToCreate = [rootDir];
  const sections = [];

  if (scopeResult.kind === 'section') {
    sections.push({
      id: scopeResult.node.id,
      name: scopeResult.node.name || 'Abschnitt',
      notebookId: scopeResult.notebookId,
      dir: rootDir,
      relDir: '',
    });
    return { rootDir, dirsToCreate, sections };
  }

  const walk = (node, currentDir, relParts) => {
    const usedLower = new Set();
    for (const s of node.sections || []) {
      const { name: folderName } = uniqueSegment(s.name || 'Abschnitt', usedLower, {
        maxChars: maxFolderChars,
        maxBytes: 150,
        fallback: 'Abschnitt',
      });
      const dir = path.join(currentDir, folderName);
      dirsToCreate.push(dir);
      sections.push({
        id: s.id,
        name: s.name || 'Abschnitt',
        notebookId: scopeResult.notebookId,
        dir,
        relDir: [...relParts, folderName].join('/'),
      });
    }
    for (const g of node.groups || []) {
      const { name: groupName } = uniqueSegment(g.name || 'Abschnittsgruppe', usedLower, {
        maxChars: maxFolderChars,
        maxBytes: 150,
        fallback: 'Abschnittsgruppe',
      });
      const dir = path.join(currentDir, groupName);
      dirsToCreate.push(dir);
      walk(g, dir, [...relParts, groupName]);
    }
  };

  walk(scopeResult.node, rootDir, []);
  return { rootDir, dirsToCreate, sections };
}

/**
 * Plant Zielpfade für alle Seiten eines Abschnitts (inkl. Nummerierung, Unterseiten, Kollisionen und Pfadlänge).
 */
export function planSectionPageTargets(pages, sectionDir, {
  format = 'pdf',
  xoppMode = 'pdf',
  numbered = true,
  maxPathChars = 240,
  existingNames = [],
} = {}) {
  const ext = EXTENSION_BY_FORMAT[format] || '.pdf';
  const isFolder = format === 'xopp' && xoppMode !== 'embed';
  const effectiveMaxPath = Math.max(sectionDir.length + 48, maxPathChars);
  // Bei .xopp-Ordner liegt <stem>/<stem>.xopp unter sectionDir → stem zählt doppelt zur Gesamtlänge
  const rawBudget = isFolder
    ? Math.floor((effectiveMaxPath - sectionDir.length - 7) / 2)
    : effectiveMaxPath - sectionDir.length - 1 - ext.length - 3;
  const stemMaxChars = Math.max(16, Math.min(120, rawBudget));
  const usedLower = new Set((existingNames || []).map((n) => String(n).toLowerCase()));

  return buildPagePrefixes(pages, { numbered }).map(({ page, prefix, level }) => {
    const rawTitle = String(page?.title || '').trim() || 'Ohne Titel';
    const desired = `${prefix}${rawTitle}`;
    const { stem, name } = uniqueSegment(desired, usedLower, {
      ext: isFolder ? '' : ext,
      maxChars: stemMaxChars,
      maxBytes: 160,
      fallback: 'Seite',
    });
    const dir = isFolder ? path.join(sectionDir, stem) : sectionDir;
    const chosen = isFolder ? path.join(dir, `${stem}.xopp`) : path.join(sectionDir, name);
    return {
      page,
      level,
      prefix,
      isFolder,
      ext,
      dir,
      stem,
      chosen,
      pdfFilename: isFolder ? `${stem}.pdf` : null,
    };
  });
}

/** Formatiert den Fortschrittstext während des Stapel-Exports. */
export function formatBatchProgress({ done, total, sectionName = '', pageTitle = '' } = {}) {
  const head = `Seite ${Math.max(0, done)} von ${Math.max(0, total)}`;
  const tail = sectionName ? ` – ${sectionName}` : '';
  return pageTitle ? `${head}${tail}: ${pageTitle}` : `${head}${tail}`;
}

/** Berechnet Wartezeit in ms bei 429/503/504 (Retry-After in Sekunden oder HTTP-Datum, sonst Backoff). */
export function computeRetryDelayMs(retryAfterHeader, attempt, { baseMs = 1500, maxRetryAfterSec = 60, nowMs = Date.now() } = {}) {
  const raw = String(retryAfterHeader ?? '').trim();
  if (raw) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) return Math.min(sec, maxRetryAfterSec) * 1000;
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate)) {
      const diffSec = Math.ceil((parsedDate - nowMs) / 1000);
      if (diffSec > 0) return Math.min(diffSec, maxRetryAfterSec) * 1000;
    }
  }
  return baseMs * 2 ** attempt;
}
