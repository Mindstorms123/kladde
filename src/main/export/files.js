// Exportdateien schreiben: Speichern-Dialog (oder Testordner KLADDE_EXPORT_DIR), Ordnerexport für Xournal++,
// Zielordnerwahl für Stapel-Export, Begleitdateien im gewählten Zielordner, .xopp gzip-komprimiert.
import { dialog, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { sanitizeFilename } from '../filename.js';
import { expandTarget, nextAvailableName, planXoppFolderTarget } from './logic.js';
import { truncateSegmentUtf8 } from './batch-logic.js';

/**
 * Wählt das Speicherziel für einen Einzelexport (optional als Ordner `<Name>/<Name>.xopp`).
 */
export async function chooseExportTarget(win, { defaultName = 'export', filters = [], folder = false } = {}) {
  const safeName = sanitizeFilename(defaultName, 'export');
  const fromEnv = !!process.env.KLADDE_EXPORT_DIR;
  let chosen;
  if (fromEnv) {
    fs.mkdirSync(process.env.KLADDE_EXPORT_DIR, { recursive: true });
    chosen = path.join(process.env.KLADDE_EXPORT_DIR, safeName);
  } else {
    const res = await dialog.showSaveDialog(win, { defaultPath: safeName, filters });
    if (res.canceled || !res.filePath) return { saved: false };
    chosen = res.filePath;
    const want = path.extname(safeName);
    if (want && !path.extname(chosen)) chosen += want;
  }

  if (!folder) {
    const ext = path.extname(chosen);
    return {
      saved: true,
      folder: false,
      chosen,
      dir: path.dirname(chosen),
      stem: ext ? path.basename(chosen, ext) : path.basename(chosen),
    };
  }

  const plan = planXoppFolderTarget(chosen, (p) => fs.existsSync(p));
  let finalStem = plan.stem;
  let finalDir = plan.dir;
  let finalChosen = plan.chosen;

  if (plan.exists) {
    if (fromEnv) {
      finalStem = plan.uniqueStem;
      finalDir = plan.uniqueDir;
      finalChosen = plan.uniqueChosen;
    } else {
      const isDir = fs.statSync(plan.dir).isDirectory();
      const buttons = isDir
        ? [`Als „${plan.uniqueStem}“ nummerieren`, 'Dateien im Ordner überschreiben', 'Abbrechen']
        : [`Als „${plan.uniqueStem}“ nummerieren`, 'Abbrechen'];
      const cancelId = buttons.length - 1;
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons,
        defaultId: 0,
        cancelId,
        title: 'Ordner existiert bereits',
        message: isDir
          ? `Der Ordner „${plan.stem}“ existiert bereits.`
          : `Am Zielort existiert bereits eine Datei namens „${plan.stem}“.`,
        detail: isDir
          ? 'Möchtest du einen nummerierten Ordner anlegen oder die Exportdateien im vorhandenen Ordner überschreiben?'
          : 'Es kann kein Ordner mit demselben Namen angelegt werden. Soll stattdessen ein nummerierter Ordner verwendet werden?',
      });
      if (response === cancelId) return { saved: false };
      if (response === 0) {
        finalStem = plan.uniqueStem;
        finalDir = plan.uniqueDir;
        finalChosen = plan.uniqueChosen;
      }
    }
  }

  return {
    saved: true,
    folder: true,
    chosen: finalChosen,
    dir: finalDir,
    stem: finalStem,
  };
}

/**
 * Schreibt alle Exportdateien in das gewählte Ziel (`target` aus `chooseExportTarget` oder Stapel-Plan).
 */
export async function writeExportTarget(target, files = []) {
  if (!target?.chosen) throw new Error('Export-Ziel fehlt');
  const dir = target.dir || path.dirname(target.chosen);
  fs.mkdirSync(dir, { recursive: true });
  const paths = [];
  for (const f of files) {
    const outPath = expandTarget(target.chosen, f.pattern);
    let data = Buffer.from(f.data instanceof Uint8Array ? f.data : typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data);
    if (f.gzip) data = zlib.gzipSync(data);
    await fs.promises.writeFile(outPath, data);
    paths.push(outPath);
  }
  return {
    saved: true,
    paths,
    dir,
    name: target.folder ? `${target.stem}/${path.basename(target.chosen)}` : path.basename(target.chosen),
  };
}

/**
 * @param win Elternfenster für den Dialog
 * @param req { defaultName, filters, folder, files: [{ pattern, data, gzip }] }
 */
export async function saveExportFiles(win, { defaultName = 'export', filters = [], folder = false, files = [] } = {}) {
  const target = await chooseExportTarget(win, { defaultName, filters, folder });
  if (!target.saved) return { saved: false };
  return writeExportTarget(target, files);
}

/**
 * Wählt einen Zielordner für den Stapel-Export (oder gibt `KLADDE_EXPORT_DIR` zurück).
 */
export async function pickExportDirectory(win, { title = 'Zielordner für Export wählen' } = {}) {
  if (process.env.KLADDE_EXPORT_DIR) {
    fs.mkdirSync(process.env.KLADDE_EXPORT_DIR, { recursive: true });
    return { canceled: false, dir: process.env.KLADDE_EXPORT_DIR };
  }
  const res = await dialog.showOpenDialog(win, {
    title,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths?.length) return { canceled: true };
  return { canceled: false, dir: res.filePaths[0] };
}

/**
 * Bereitet den Wurzelordner für einen Stapel-Export vor (fragt bei Kollision nach bzw. nummeriert).
 */
export async function prepareRootDirectory(win, { parentDir, name = 'Export' } = {}) {
  if (!parentDir) throw new Error('Zielordner fehlt');
  const safeName = String(name ?? '').replace(/[/\\]+/g, '_');
  const cleanName = truncateSegmentUtf8(sanitizeFilename(safeName, 'Export'), { maxChars: 80, maxBytes: 150, fallback: 'Export' });
  const fromEnv = !!process.env.KLADDE_EXPORT_DIR;
  let finalName = cleanName;
  const candidate = path.join(parentDir, cleanName);

  if (fs.existsSync(candidate)) {
    const unique = nextAvailableName(cleanName, (n) => fs.existsSync(path.join(parentDir, n)));
    if (fromEnv) {
      finalName = unique;
    } else {
      const isDir = fs.statSync(candidate).isDirectory();
      const buttons = isDir
        ? [`Als „${unique}“ nummerieren`, 'In vorhandenen Ordner exportieren', 'Abbrechen']
        : [`Als „${unique}“ nummerieren`, 'Abbrechen'];
      const cancelId = buttons.length - 1;
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons,
        defaultId: 0,
        cancelId,
        title: 'Zielordner existiert bereits',
        message: isDir
          ? `Im gewählten Zielordner existiert bereits der Ordner „${cleanName}“.`
          : `Im gewählten Zielordner existiert bereits eine Datei namens „${cleanName}“.`,
        detail: isDir
          ? 'Möchtest du einen nummerierten Ordner anlegen oder in den vorhandenen Ordner exportieren?'
          : 'Soll ein nummerierter Ordner angelegt werden?',
      });
      if (response === cancelId) return { canceled: true };
      if (response === 0) finalName = unique;
    }
  }

  const finalDir = path.join(parentDir, finalName);
  fs.mkdirSync(finalDir, { recursive: true });
  return { canceled: false, dir: finalDir, name: finalName };
}

/** Legt mehrere geplante Ordner an. */
export async function ensureExportDirectories(dirs = []) {
  for (const d of dirs) {
    if (d) fs.mkdirSync(d, { recursive: true });
  }
  return { ok: true };
}

/** Liest vorhandene Einträge eines Ordners (für Kollisionsvermeidung beim Schreiben in bestehende Ordner). */
export function listExistingNames(dirPath) {
  try {
    return fs.readdirSync(dirPath);
  } catch {
    return [];
  }
}

/** Öffnet einen exportierten Ordner im Dateimanager des Systems. */
export async function openExportFolder(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error('Export-Ordner nicht gefunden');
  }
  const openError = await shell.openPath(dirPath);
  return { opened: !openError, openError: openError || '' };
}
