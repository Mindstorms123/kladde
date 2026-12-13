// Reine Hilfsfunktionen für Export im Hauptprozess (ohne Electron, Node-testbar).
import path from 'node:path';
import { sanitizeFilename } from '../filename.js';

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

/**
 * Findet einen noch nicht belegten Namen im Zielordner (`name`, `name (2)`, `name (3)`, …).
 */
export function nextAvailableName(stem, existsFn, { ext = '' } = {}) {
  const cleanStem = sanitizeFilename(stem, 'export');
  if (!existsFn(`${cleanStem}${ext}`)) return cleanStem;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${cleanStem} (${i})`;
    if (!existsFn(`${candidate}${ext}`)) return candidate;
  }
  return `${cleanStem} (${Date.now()})`;
}

/**
 * Berechnet Zielordner und Dateipfad für einen Xournal++-Ordnerexport (`<Name>/<Name>.xopp`).
 * Gibt außerdem `uniqueStem` zurück, falls `<parent>/<Name>` bereits existiert.
 */
export function planXoppFolderTarget(chosenPath, existsFn = () => false) {
  const parentDir = path.dirname(chosenPath);
  const ext = path.extname(chosenPath);
  const rawStem = ext ? path.basename(chosenPath, ext) : path.basename(chosenPath);
  const stem = sanitizeFilename(rawStem, 'export');
  const dir = path.join(parentDir, stem);
  const exists = !!existsFn(dir);
  const uniqueStem = exists ? nextAvailableName(stem, (name) => existsFn(path.join(parentDir, name))) : stem;
  const uniqueDir = path.join(parentDir, uniqueStem);
  return {
    parentDir,
    stem,
    dir,
    chosen: path.join(dir, `${stem}.xopp`),
    exists,
    uniqueStem,
    uniqueDir,
    uniqueChosen: path.join(uniqueDir, `${uniqueStem}.xopp`),
  };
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
