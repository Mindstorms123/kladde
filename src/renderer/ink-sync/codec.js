// Kompaktes, versioniertes JSON-Sync-Format für Kladde-Stiftvektoren (<object data-attachment="kladde-ink.json">).
// Reines ES-Modul ohne DOM-/Node-Spezifika – läuft identisch im Electron-Renderer und unter Node (--test).
//
// Optionales Feld `paper` ({ pattern, color, margin } oder null): Papier-Hintergrund der Seite.
// Abwärtskompatibel ohne Versionssprung: ältere Leser ignorieren unbekannte Felder, neuere Leser
// akzeptieren Payloads ohne `paper` (dann fehlt das Feld auch im Ergebnis).
// Optionales Feld `layout` ({ format: 'A4', orientation: 'portrait'|'landscape', sheets: n } oder null):
// Seitenmodus (Blätter im DIN-Format) – gleiche Kompatibilitätsregeln; fehlt es, ist der Seitenmodus aus.
import { normalizePaper } from '../paper/patterns.js';
import { normalizeLayout } from '../seiten/formats.js';

export const INK_SYNC_FORMAT = 'kladde-ink';
export const INK_SYNC_VERSION = 1;

const round1 = (n) => Math.round(Number(n) * 10) / 10;
const round3 = (n) => Math.round(Number(n) * 1000) / 1000;
const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);

function encodeStroke(s) {
  const isHighlighter = s.kind === 'highlighter';
  const pts = [];
  for (const pt of s.points || []) {
    if (!Number.isFinite(pt?.x) || !Number.isFinite(pt?.y)) continue;
    const p = Number.isFinite(pt.p) ? clamp01(pt.p) : 0.5;
    pts.push(round1(pt.x), round1(pt.y), round3(p));
  }
  const out = {
    id: String(s.id || ''),
    k: isHighlighter ? 'h' : 'p',
    c: String(s.color || '#000000'),
    w: Number.isFinite(s.width) && s.width > 0 ? round1(s.width) : 2,
    pts,
  };
  const defaultOpacity = isHighlighter ? 0.35 : 1;
  if (Number.isFinite(s.opacity) && Math.abs(s.opacity - defaultOpacity) > 0.001) {
    out.o = round3(clamp01(s.opacity));
  }
  return out;
}

function decodeStroke(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.pts) || raw.pts.length % 3 !== 0) {
    throw new Error('Ungültiger Strich im Vektor-Payload');
  }
  const kind = raw.k === 'h' ? 'highlighter' : 'pen';
  const points = [];
  for (let i = 0; i < raw.pts.length; i += 3) {
    const x = Number(raw.pts[i]);
    const y = Number(raw.pts[i + 1]);
    const p = Number(raw.pts[i + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(p)) {
      throw new Error('Ungültige Punktkoordinaten im Vektor-Payload');
    }
    points.push({ x, y, p: clamp01(p), t: 0 });
  }
  const defaultOpacity = kind === 'highlighter' ? 0.35 : 1;
  return {
    id: String(raw.id || ''),
    kind,
    color: String(raw.c || '#000000'),
    width: Number.isFinite(raw.w) && raw.w > 0 ? raw.w : 2,
    opacity: Number.isFinite(raw.o) ? clamp01(raw.o) : defaultOpacity,
    points,
  };
}

/**
 * Kodiert `localInk` ({ groups: { [gid]: { left, top, width, height, strokes } } })
 * in das kompakte Transportformat (UTF-8-Bytes + JSON-String).
 */
export function encodeInkPayload(localInk, { updatedAt } = {}) {
  const groups = {};
  let strokeCount = 0;
  let pointCount = 0;
  for (const [gid, g] of Object.entries(localInk?.groups || {})) {
    const strokes = (g?.strokes || []).map(encodeStroke).filter((s) => s.pts.length > 0);
    if (!strokes.length) continue;
    strokeCount += strokes.length;
    for (const s of strokes) pointCount += s.pts.length / 3;
    groups[gid] = {
      b: [
        Math.round(g.left || 0),
        Math.round(g.top || 0),
        Math.max(1, Math.round(g.width || 1)),
        Math.max(1, Math.round(g.height || 1)),
      ],
      s: strokes,
    };
  }
  const payload = {
    format: INK_SYNC_FORMAT,
    v: INK_SYNC_VERSION,
    ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
    ...(localInk && Object.prototype.hasOwnProperty.call(localInk, 'paper') ? { paper: normalizePaper(localInk.paper) } : {}),
    ...(localInk && Object.prototype.hasOwnProperty.call(localInk, 'layout') ? { layout: normalizeLayout(localInk.layout) } : {}),
    groups,
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return {
    json,
    bytes,
    stats: {
      groups: Object.keys(groups).length,
      strokes: strokeCount,
      points: pointCount,
      byteLength: bytes.byteLength,
    },
  };
}

/**
 * Dekodiert JSON-String oder UTF-8-Uint8Array zurück in die PageView-Struktur (`{ groups }`).
 */
export function decodeInkPayload(input) {
  const text = typeof input === 'string'
    ? input
    : new TextDecoder('utf-8', { fatal: true }).decode(input);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`Vektor-Payload ist kein gültiges JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || parsed.format !== INK_SYNC_FORMAT) {
    throw new Error('Unbekanntes Format des Vektor-Payloads');
  }
  if (parsed.v !== INK_SYNC_VERSION) {
    throw new Error(`Nicht unterstützte Vektor-Version: ${parsed.v}`);
  }
  if (!parsed.groups || typeof parsed.groups !== 'object' || Array.isArray(parsed.groups)) {
    throw new Error('Fehlende groups-Struktur im Vektor-Payload');
  }

  const groups = {};
  for (const [gid, g] of Object.entries(parsed.groups)) {
    if (!g || !Array.isArray(g.b) || g.b.length !== 4 || !Array.isArray(g.s)) {
      throw new Error(`Ungültige Gruppe "${gid}" im Vektor-Payload`);
    }
    const [left, top, width, height] = g.b.map(Number);
    if (![left, top, width, height].every(Number.isFinite)) {
      throw new Error(`Ungültige Bounds in Gruppe "${gid}"`);
    }
    groups[gid] = {
      left,
      top,
      width,
      height,
      strokes: g.s.map(decodeStroke),
    };
  }
  return {
    groups,
    ...(Number.isFinite(parsed.updatedAt) ? { updatedAt: parsed.updatedAt } : {}),
    ...(Object.prototype.hasOwnProperty.call(parsed, 'paper') ? { paper: normalizePaper(parsed.paper) } : {}),
    ...(Object.prototype.hasOwnProperty.call(parsed, 'layout') ? { layout: normalizeLayout(parsed.layout) } : {}),
  };
}

async function streamTransform(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/** Optional: Gzip-Komprimierung über Web-Standard CompressionStream (Chromium & Node >= 18). */
export async function compressInkPayload(localInk, opts) {
  const { bytes, stats } = encodeInkPayload(localInk, opts);
  const compressed = await streamTransform(bytes, new CompressionStream('gzip'));
  return { bytes: compressed, rawByteLength: stats.byteLength, byteLength: compressed.byteLength, stats };
}

/** Dekodiert wahlweise unkomprimiertes JSON oder Gzip-komprimiertes JSON automatisch anhand der Magic-Bytes. */
export async function decodeInkAuto(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const isGzip = u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
  const plain = isGzip ? await streamTransform(u8, new DecompressionStream('gzip')) : u8;
  return decodeInkPayload(plain);
}
