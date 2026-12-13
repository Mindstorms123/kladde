// Seitenmodus-Einstellung je Seite: Speichern über den Vektor-Anhang kladde-ink.json (Feld `layout`),
// gleiche Regeln wie beim Papier (Feld `paper`). Rein funktional (Node-testbar).
import { normalizeLayout, sameLayout } from './formats.js';
import { needsInkAttachmentUpdate, attachmentHasContent } from '../paper/model.js';
import { isCacheStaleForLocal } from '../ink-sync/commands.js';

/**
 * Muss kladde-ink.json neu geschrieben (oder gelöscht) werden?
 * Striche geändert, Papier geändert – oder nur der Seitenmodus.
 */
export function needsAttachmentUpdate({ strokeCommandCount = 0, paper = null, paperBase = null, layout = null, layoutBase = null } = {}) {
  return needsInkAttachmentUpdate({ strokeCommandCount, paper, paperBase }) || !sameLayout(layout, layoutBase);
}

/** Hat der Anhang Inhalt (Striche, Papier oder Seitenmodus)? */
export function attachmentHasAnyContent(groups, paper, layout) {
  return attachmentHasContent(groups, paper) || !!normalizeLayout(layout);
}

/**
 * Seitenmodus beim Öffnen einer Seite bestimmen (wie resolvePaper):
 * - offline vorgemerkt oder Cache älter als lokaler Save (`cacheStale`/`stale`/`savedAt > cachedAt`) → lokaler Stand
 * - Anhang gelesen und mit Feld `layout` (auch null) → maßgeblich (anderes Gerät)
 * - Anhang fehlt (bei aktuellem Cache) → aus (anderswo entfernt)
 * - Anhang ohne Feld (ältere Kladde) oder nicht lesbar → lokaler Zwischenspeicher
 */
export function resolveLayout({
  remoteInk = null,
  attachmentFound = false,
  localInk = null,
  queued = false,
  cacheStale = false,
  stale = false,
  cachedAt = null,
} = {}) {
  if (queued || isCacheStaleForLocal({ localInk, cacheStale, stale, cachedAt })) {
    return normalizeLayout(localInk?.layout);
  }
  if (remoteInk && Object.prototype.hasOwnProperty.call(remoteInk, 'layout')) return normalizeLayout(remoteInk.layout);
  if (!attachmentFound) return null;
  return normalizeLayout(localInk?.layout);
}

const DEFAULT_KEY = 'seitenmodusStandard';

/** Standard für neue Seiten (null = endlose Seite) */
export function loadDefaultLayout(storage) {
  try {
    const l = normalizeLayout(JSON.parse(storage?.getItem(DEFAULT_KEY) || 'null'));
    return l ? { ...l, sheets: 1 } : null;
  } catch {
    return null;
  }
}

export function saveDefaultLayout(storage, layout) {
  const l = normalizeLayout(layout);
  if (l) storage?.setItem(DEFAULT_KEY, JSON.stringify({ format: l.format, orientation: l.orientation, sheets: 1 }));
  else storage?.removeItem?.(DEFAULT_KEY);
  return l ? { ...l, sheets: 1 } : null;
}
