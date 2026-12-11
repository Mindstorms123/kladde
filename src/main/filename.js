// Dateinamen für temporäre Anhänge säubern (kein Pfad-Traversal, keine Steuerzeichen)

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Entfernt Pfadbestandteile und unsichere Zeichen aus einem Dateinamen.
 * Gibt bei leerem oder ungültigem Ergebnis den Fallback-Namen zurück.
 */
export function sanitizeFilename(name, fallback = 'anhang') {
  const raw = String(name ?? '').replace(/\0/g, '').trim();
  if (!raw) return fallback;

  // Nur das letzte Pfadsegment behalten (Unix- und Windows-Trenner)
  const segments = raw.split(/[/\\]+/).filter((s) => s && s !== '.' && s !== '..');
  let base = segments.length ? segments[segments.length - 1] : '';

  // Versteckte Dateien / führende Punkte und unsichere Zeichen bereinigen
  base = base
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/^\.+/, '')
    .trim();

  if (!base || base === '.' || base === '..') return fallback;
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;

  // Überlange Namen kürzen, Dateiendung möglichst behalten
  if (base.length > 180) {
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 && base.length - dot <= 20 ? base.slice(dot) : '';
    const stem = base.slice(0, 180 - ext.length).replace(/\.+$/, '');
    base = `${stem || fallback}${ext}`;
  }

  return base || fallback;
}
