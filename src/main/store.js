// Lokaler Zwischenspeicher (offline lesen), Warteschlange, Suchindex und Stift-Daten je Seite
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeQueueEntry, sortQueueEntries } from './queue-logic.js';
import { htmlToPlainText } from './search-logic.js';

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

export function removeBlob(kind, id) {
  try { fs.unlinkSync(file(kind, id, 'bin')); } catch { /* egal */ }
  try { fs.unlinkSync(file(kind, id, 'meta')); } catch { /* egal */ }
}

export function clearAll() {
  fs.rmSync(root(), { recursive: true, force: true });
}

// ---------- Offline-Warteschlange ----------

export function readQueueItem(pageId) {
  return readJSON('warteschlange', pageId);
}

export function writeQueueItem(pageId, entry, binaries = []) {
  const prev = readQueueItem(pageId);
  if (prev?.binaryMeta) {
    for (const b of prev.binaryMeta) removeBlob('ws-bin', `${pageId}:${b.name}`);
  }
  const binaryMeta = [];
  for (const b of binaries) {
    writeBlob('ws-bin', `${pageId}:${b.name}`, { type: b.type, data: Buffer.from(b.data) });
    binaryMeta.push({ name: b.name, type: b.type });
  }
  const normalized = normalizeQueueEntry({ ...entry, pageId, binaryMeta, updatedAt: Date.now() });
  writeJSON('warteschlange', pageId, normalized);
  return normalized;
}

export function readQueueBinaries(pageId, binaryMeta = []) {
  const out = [];
  for (const b of binaryMeta) {
    const blob = readBlob('ws-bin', `${pageId}:${b.name}`);
    if (blob) out.push({ name: b.name, type: blob.type || b.type, data: blob.data });
  }
  return out;
}

export function removeQueueItem(pageId) {
  const prev = readQueueItem(pageId);
  if (prev?.binaryMeta) {
    for (const b of prev.binaryMeta) removeBlob('ws-bin', `${pageId}:${b.name}`);
  }
  removeJSON('warteschlange', pageId);
}

export function listQueue() {
  const dir = path.join(root(), 'warteschlange');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const items = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (parsed?.pageId) items.push(parsed);
    } catch { /* defekten Eintrag ignorieren */ }
  }
  return sortQueueEntries(items);
}

// ---------- Lokaler Suchindex ----------

function applySearchIndexEntry(pages, { pageId, title, html, sectionId, sectionName, notebookId, notebookName, modified }) {
  if (!pageId) return false;
  const prev = pages[pageId] || {};
  pages[pageId] = {
    pageId,
    title: title !== undefined ? title : (prev.title || ''),
    sectionId: sectionId || prev.sectionId || '',
    sectionName: sectionName || prev.sectionName || '',
    notebookId: notebookId || prev.notebookId || '',
    notebookName: notebookName || prev.notebookName || '',
    modified: modified || prev.modified || '',
    text: html !== undefined ? htmlToPlainText(html) : (prev.text || ''),
  };
  return true;
}

export function updateSearchIndex(entry) {
  if (!entry?.pageId) return;
  updateSearchIndexBatch([entry]);
}

export function updateSearchIndexBatch(entries) {
  if (!entries?.length) return;
  const idx = readJSON('index', 'suche') || { pages: {} };
  if (!idx.pages || typeof idx.pages !== 'object') idx.pages = {};
  let changed = false;
  for (const entry of entries) {
    if (applySearchIndexEntry(idx.pages, entry)) changed = true;
  }
  if (changed) writeJSON('index', 'suche', idx);
}

export function removeSearchIndex(pageId) {
  if (!pageId) return;
  removeSearchIndexBatch([pageId]);
}

export function removeSearchIndexBatch(pageIds) {
  if (!pageIds?.length) return;
  const idx = readJSON('index', 'suche');
  if (!idx?.pages) return;
  let changed = false;
  for (const pageId of pageIds) {
    if (idx.pages[pageId]) {
      delete idx.pages[pageId];
      changed = true;
    }
  }
  if (changed) writeJSON('index', 'suche', idx);
}

export function readSearchIndexMap() {
  const idx = readJSON('index', 'suche');
  return idx?.pages && typeof idx.pages === 'object' ? idx.pages : {};
}

export function readSearchIndex() {
  return Object.values(readSearchIndexMap());
}
