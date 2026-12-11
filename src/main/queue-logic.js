// Reine Logik für Offline-Warteschlange und Konflikterkennung (ohne Electron – in Node testbar)

/**
 * Prüft, ob die Seite seit dem Ausgangszustand online geändert (oder gelöscht) wurde.
 * @param {string|null|undefined} baseModified  Zeitstempel beim Laden
 * @param {string|null|undefined} remoteModified Aktueller Zeitstempel vom Server (null = Seite fehlt/gelöscht)
 */
export function isModifiedConflict(baseModified, remoteModified) {
  if (remoteModified === null) return true;
  if (!baseModified || !remoteModified) return false;
  const baseMs = Date.parse(baseModified);
  const remoteMs = Date.parse(remoteModified);
  if (Number.isFinite(baseMs) && Number.isFinite(remoteMs)) {
    return baseMs !== remoteMs;
  }
  return String(baseModified).trim() !== String(remoteModified).trim();
}

/** Formatiert den Titel einer Offline-Kopie bei Änderungskonflikt. */
export function formatConflictTitle(title, now = new Date()) {
  const clean = String(title || '').trim() || 'Ohne Titel';
  const pad = (n) => String(n).padStart(2, '0');
  const d = now instanceof Date ? now : new Date(now);
  const datum = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${clean} (Offline-Kopie ${datum})`;
}

/** Prüft, ob ein Eintrag sinnvolle Änderungen oder Basisdaten für die Warteschlange hat. */
export function normalizeQueueEntry(entry) {
  if (!entry?.pageId) throw new Error('pageId fehlt im Warteschlangen-Eintrag');
  return {
    pageId: String(entry.pageId),
    sectionId: String(entry.sectionId || ''),
    title: String(entry.title || ''),
    baseModified: entry.baseModified || '',
    baseHtml: String(entry.baseHtml || ''),
    currentHtml: String(entry.currentHtml || ''),
    baseInk: entry.baseInk || { groups: {} },
    inkAfter: entry.inkAfter || { groups: {} },
    inkCommands: Array.isArray(entry.inkCommands) ? entry.inkCommands : [],
    binaryMeta: Array.isArray(entry.binaryMeta) ? entry.binaryMeta : [],
    updatedAt: entry.updatedAt || Date.now(),
  };
}

/** Sortiert Warteschlangen-Einträge stabil nach Aktualisierungszeit (älteste zuerst). */
export function sortQueueEntries(entries) {
  return [...(entries || [])].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
}
