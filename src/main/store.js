// Lokaler Zwischenspeicher (offline lesen) und Stift-Daten je Seite
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = () => path.join(app.getPath('userData'), 'speicher');
const key = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 40);

function file(kind, id, ext = 'json') {
  return path.join(root(), kind, `${key(id)}.${ext}`);
}

function writeAtomic(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, f);
}

export function readJSON(kind, id) {
  try { return JSON.parse(fs.readFileSync(file(kind, id), 'utf8')); } catch { return null; }
}

export function writeJSON(kind, id, value) {
  writeAtomic(file(kind, id), JSON.stringify(value));
}

export function removeJSON(kind, id) {
  try { fs.unlinkSync(file(kind, id)); } catch { /* egal */ }
}

export function readBlob(kind, id) {
  try {
    const meta = JSON.parse(fs.readFileSync(file(kind, id, 'meta'), 'utf8'));
    return { type: meta.type, data: fs.readFileSync(file(kind, id, 'bin')) };
  } catch { return null; }
}

export function writeBlob(kind, id, { type, data }) {
  writeAtomic(file(kind, id, 'bin'), data);
  writeAtomic(file(kind, id, 'meta'), JSON.stringify({ type }));
}

export function clearAll() {
  fs.rmSync(root(), { recursive: true, force: true });
}
