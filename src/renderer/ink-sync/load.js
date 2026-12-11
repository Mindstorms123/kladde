// Lädt den Vektor-Anhang kladde-ink.json einer Seite (falls vorhanden) und dekodiert ihn.
import { decodeInkAuto } from './codec.js';
import { findInkAttachment } from './commands.js';

function dataUrlBytes(url) {
  const m = /^data:[^,]*?(;base64)?,(.*)$/is.exec(url);
  if (!m) return null;
  if (!m[1]) return new TextEncoder().encode(decodeURIComponent(m[2]));
  const bin = atob(m[2]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @returns {Promise<{groups:object}|null>} null, wenn die Seite keinen (lesbaren) Anhang hat */
export async function loadRemoteInk(pageHtml) {
  const att = findInkAttachment(pageHtml);
  if (!att.found) return null;
  try {
    let bytes = null;
    if (/^data:/i.test(att.dataUrl || '')) {
      bytes = dataUrlBytes(att.dataUrl);
    } else if (att.resourceId) {
      const res = await fetch(`kladde-res://r/${encodeURIComponent(att.resourceId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    return bytes ? await decodeInkAuto(bytes) : null;
  } catch (e) {
    console.warn('kladde-ink.json nicht lesbar – nutze lokale Striche', e);
    return null;
  }
}
