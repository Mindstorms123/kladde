// Exportdateien schreiben: Speichern-Dialog (oder Testordner KLADDE_EXPORT_DIR), Begleitdateien neben der
// gewählten Datei (z. B. name.xopp.bg.pdf, name-2.png), .xopp gzip-komprimiert.
import { dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { sanitizeFilename } from '../filename.js';
import { expandTarget } from './logic.js';


/**
 * @param win Elternfenster für den Dialog
 * @param req { defaultName, filters, files: [{ pattern, data, gzip }] }
 */
export async function saveExportFiles(win, { defaultName = 'export', filters = [], files = [] } = {}) {
  const safeName = sanitizeFilename(defaultName, 'export');
  let chosen;
  if (process.env.KLADDE_EXPORT_DIR) {
    fs.mkdirSync(process.env.KLADDE_EXPORT_DIR, { recursive: true });
    chosen = path.join(process.env.KLADDE_EXPORT_DIR, safeName);
  } else {
    const res = await dialog.showSaveDialog(win, { defaultPath: safeName, filters });
    if (res.canceled || !res.filePath) return { saved: false };
    chosen = res.filePath;
    // Endung ergänzen, falls weggelassen
    const want = path.extname(safeName);
    if (want && !path.extname(chosen)) chosen += want;
  }
  const paths = [];
  for (const f of files) {
    const target = expandTarget(chosen, f.pattern);
    let data = Buffer.from(f.data instanceof Uint8Array ? f.data : typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data);
    if (f.gzip) data = zlib.gzipSync(data);
    await fs.promises.writeFile(target, data);
    paths.push(target);
  }
  return { saved: true, paths, name: path.basename(chosen) };
}
