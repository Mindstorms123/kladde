// Entscheidungslogik für das Speichern der Papier-Einstellung über den Vektor-Anhang kladde-ink.json.
// Rein funktional (Node-testbar).
import { normalizePaper, samePaper } from './patterns.js';
import { isCacheStaleForLocal } from '../ink-sync/commands.js';

/**
 * Muss der Anhang kladde-ink.json beim Speichern neu geschrieben (oder gelöscht) werden?
 * - immer, wenn sich Striche geändert haben (bisheriges Verhalten)
 * - zusätzlich, wenn sich nur das Papier gegenüber dem zuletzt übertragenen Stand geändert hat
 */
export function needsInkAttachmentUpdate({ strokeCommandCount = 0, paper = null, paperBase = null } = {}) {
  return strokeCommandCount > 0 || !samePaper(paper, paperBase);
}

/** Hat der Anhang Inhalt (Strichgruppen oder Papier)? Sonst wird er gelöscht bzw. nicht angelegt. */
export function attachmentHasContent(groups, paper) {
  const hasGroups = Object.values(groups || {}).some((g) => g?.strokes?.length);
  return hasGroups || !!normalizePaper(paper);
}

/**
 * Papier beim Öffnen einer Seite bestimmen.
 * - offline vorgemerkt oder Cache älter als lokaler Save (`cacheStale`/`stale`/`savedAt > cachedAt`) → lokaler Stand
 * - Anhang gelesen und enthält `paper` (auch null) → maßgeblich (anderes Gerät)
 * - Anhang gelesen, aber ohne `paper` (ältere Kladde hat ihn geschrieben) → lokaler Zwischenspeicher
 * - Anhang nicht auf der Seite (und keine Offline-Änderung / kein veralteter Cache) → kein Papier (wurde anderswo entfernt)
 * - Anhang vorhanden, aber nicht lesbar (offline) → lokaler Zwischenspeicher
 */
export function resolvePaper({
  remoteInk = null,
  attachmentFound = false,
  localInk = null,
  queued = false,
  cacheStale = false,
  stale = false,
  cachedAt = null,
} = {}) {
  if (queued || isCacheStaleForLocal({ localInk, cacheStale, stale, cachedAt })) {
    return normalizePaper(localInk?.paper);
  }
  if (remoteInk && Object.prototype.hasOwnProperty.call(remoteInk, 'paper')) return normalizePaper(remoteInk.paper);
  if (!attachmentFound) return null;
  return normalizePaper(localInk?.paper);
}

const DEFAULT_KEY = 'papierStandard';

/** Standard-Papier für neue Seiten (localStorage-artiger Speicher mit getItem/setItem) */
export function loadDefaultPaper(storage) {
  try {
    return normalizePaper(JSON.parse(storage?.getItem(DEFAULT_KEY) || 'null'));
  } catch {
    return null;
  }
}

export function saveDefaultPaper(storage, paper) {
  const p = normalizePaper(paper);
  if (p) storage?.setItem(DEFAULT_KEY, JSON.stringify(p));
  else storage?.removeItem?.(DEFAULT_KEY);
  return p;
}
