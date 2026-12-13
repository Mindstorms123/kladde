// Hilfsfunktionen für den Abgleich und Graph-PATCH-Befehle des Vektor-Anhangs (<object data-attachment="kladde-ink.json">).
// Rein funktional, ohne DOM – damit in Node testbar.

export const INK_BOX_DATA_ID = 'kl-inkdata-box';
export const INK_DATA_ID = 'kl-ink-data';
export const INK_ATTACHMENT_NAME = 'kladde-ink.json';
export const INK_MIME_TYPE = 'application/json';

const RES_ID_RE = /\/onenote\/resources\/([^/?#]+)\/(?:\$value|content)/i;

function attrsOf(tagStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagStr)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

/**
 * Sucht im OneNote-Output-HTML nach dem Kladde-Vektoranhang und dessen Container-div.
 * Funktioniert unabhängig von der Attribut-Reihenfolge, die Microsoft Graph zurückgibt.
 */
export function findInkAttachment(html) {
  const src = String(html || '');
  let hasBox = false;
  for (const m of src.matchAll(/<div\b[^>]*>/gi)) {
    const attrs = attrsOf(m[0]);
    if (attrs['data-id'] === INK_BOX_DATA_ID) { hasBox = true; break; }
  }

  for (const m of src.matchAll(/<object\b[^>]*>/gi)) {
    const attrs = attrsOf(m[0]);
    if (attrs['data-id'] === INK_DATA_ID || attrs['data-attachment'] === INK_ATTACHMENT_NAME) {
      const dataUrl = attrs.data || '';
      const resMatch = RES_ID_RE.exec(dataUrl);
      return {
        found: true,
        hasBox,
        id: attrs.id || null,
        dataId: attrs['data-id'] || null,
        attachmentName: attrs['data-attachment'] || INK_ATTACHMENT_NAME,
        dataUrl,
        resourceId: resMatch ? decodeURIComponent(resMatch[1]) : null,
      };
    }
  }
  return { found: false, hasBox, id: null, dataId: null, attachmentName: null, dataUrl: null, resourceId: null };
}

/**
 * Erzeugt die Graph-PATCH-Befehle für das <object> gemäß onenote-update-page-Regeln:
 * - Neues <div data-id="kl-inkdata-box"><object ...></object></div> per body/append, falls noch nicht vorhanden
 * - append in #kl-inkdata-box, falls Box existiert aber <object> fehlt
 * - replace auf #kl-ink-data (oder generierte id), falls <object> bereits existiert
 * - falls kein Inhalt mehr vorhanden ist (`!hasGroups`), wird ein bestehendes <object> mit einem
 *   leeren Vektoranhang ersetzt statt `replace` mit `content: ""` (Graph lehnt leeres `$content:` auf <object> ab)
 * `hasGroups` heißt hier „Anhang hat Inhalt“ – auch eine reine Papier-/Seitenmodus-Einstellung ohne Striche zählt.
 */
export function buildInkAttachmentCommands({
  existing,
  hasGroups,
  partName,
  left = 48,
  top = 48,
  attachmentName = INK_ATTACHMENT_NAME,
  mimeType = INK_MIME_TYPE,
}) {
  const found = !!existing?.found;
  const hasBox = !!existing?.hasBox;
  if (!hasGroups && !found) return [];
  if (!partName || !/^[A-Za-z0-9_-]+$/.test(partName)) {
    throw new Error('Ungültiger Multipart-Teilname für Vektoranhang');
  }
  const objectHtml = `<object data-id="${INK_DATA_ID}" data-attachment="${attachmentName}" data="name:${partName}" type="${mimeType}"></object>`;
  if (found) {
    const target = existing.dataId ? `#${existing.dataId}` : existing.id;
    return target ? [{ target, action: 'replace', content: objectHtml }] : [];
  }
  if (hasBox) {
    return [{ target: `#${INK_BOX_DATA_ID}`, action: 'append', content: objectHtml }];
  }
  return [{
    target: 'body',
    action: 'append',
    content: `<div data-id="${INK_BOX_DATA_ID}" style="position:absolute;left:${Math.round(left)}px;top:${Math.round(top)}px;width:240px">${objectHtml}</div>`,
  }];
}

const validTs = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Prüft, ob der geladene Seiten-Cache veraltet ist (als `stale` markiert oder
 * älter als der zuletzt lokal gespeicherte/übertragene Stand `localInk.savedAt`).
 */
export function isCacheStaleForLocal({ localInk = null, cacheStale = false, stale = false, cachedAt = null } = {}) {
  if (cacheStale || stale) return true;
  return validTs(localInk?.savedAt) && validTs(cachedAt) && localInk.savedAt > cachedAt;
}

/**
 * Führt Remote-Vektoren (aus <object>) und lokalen Cache (`localInk`) zusammen und entfernt Gruppen,
 * deren zugehöriges <img data-id="kl-ink-<gid>"> auf der Seite nicht mehr existiert (z. B. in OneNote gelöscht).
 */
export function mergeInkSources({
  remoteInk,
  localInk,
  pageHtml,
  cacheStale = false,
  stale = false,
  cachedAt = null,
} = {}) {
  if (isCacheStaleForLocal({ localInk, cacheStale, stale, cachedAt })) {
    const out = { groups: { ...(localInk?.groups || {}) } };
    if (localInk && Object.prototype.hasOwnProperty.call(localInk, 'paper')) out.paper = localInk.paper ?? null;
    if (localInk && Object.prototype.hasOwnProperty.call(localInk, 'layout')) out.layout = localInk.layout ?? null;
    if (validTs(localInk?.savedAt)) out.savedAt = localInk.savedAt;
    return out;
  }

  const presentGroupIds = new Set();
  for (const m of String(pageHtml || '').matchAll(/data-id\s*=\s*["']kl-ink-([^"']+)["']/gi)) {
    presentGroupIds.add(m[1]);
  }
  // Remote-Stand hat Vorrang vor lokalem Cache, falls auf der Seite vorhanden (z. B. zweites Gerät).
  // Lokaler Cache bleibt Fallback für ältere Seiten, die noch ohne <object> gespeichert wurden.
  const base = remoteInk?.groups && Object.keys(remoteInk.groups).length
    ? remoteInk.groups
    : (localInk?.groups || {});
  const groups = {};
  for (const [gid, g] of Object.entries(base)) {
    if (presentGroupIds.has(gid) && g?.strokes?.length) {
      groups[gid] = g;
    }
  }
  // Papier: Anhang maßgeblich, wenn er das Feld trägt; sonst (ältere Kladde schrieb ihn) lokaler Stand
  const has = (o, k = 'paper') => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const out = { groups };
  if (has(remoteInk)) out.paper = remoteInk.paper ?? null;
  else if (has(localInk)) out.paper = localInk.paper ?? null;
  // Seitenmodus: gleiche Regel wie beim Papier
  if (has(remoteInk, 'layout')) out.layout = remoteInk.layout ?? null;
  else if (has(localInk, 'layout')) out.layout = localInk.layout ?? null;
  return out;
}
