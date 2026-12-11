// Reine Hilfsfunktionen für Export im Hauptprozess (ohne Electron, Node-testbar).
import path from 'node:path';

/**
 * Zielnamen für Begleitdateien aus einem Muster bilden.
 * {path} = gewählte Datei, {base} = ohne Endung, {ext} = Endung (mit Punkt). Nur Dateien im selben Ordner.
 */
export function expandTarget(chosen, pattern) {
  const dir = path.dirname(chosen);
  const ext = path.extname(chosen);
  const base = chosen.slice(0, chosen.length - ext.length);
  const p = String(pattern || '{path}').replaceAll('{path}', chosen).replaceAll('{base}', base).replaceAll('{ext}', ext);
  const resolved = path.resolve(p);
  if (path.dirname(resolved) !== path.resolve(dir)) throw new Error('Ungültiger Zielname');
  return resolved;
}

/** Seitengrößen aus einem PDF lesen (MediaBox je Seite in Reihenfolge, Chromium/Skia-PDFs sind unkomprimiert genug) */
export function pdfMediaBoxes(buf) {
  const text = Buffer.from(buf).toString('latin1');
  const out = [];
  const re = /\/Type\s*\/Page\b(?!s)[\s\S]*?\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g;
  for (const m of text.matchAll(re)) {
    const [x0, y0, x1, y1] = m.slice(1, 5).map(Number);
    out.push({ width: x1 - x0, height: y1 - y0 });
  }
  if (out.length) return out;
  // Reihenfolge /MediaBox vor /Type
  for (const m of text.matchAll(/\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g)) {
    const [x0, y0, x1, y1] = m.slice(1, 5).map(Number);
    out.push({ width: x1 - x0, height: y1 - y0 });
  }
  return out;
}
