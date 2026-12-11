// Zugriff auf die OneNote-Schnittstelle von Microsoft Graph
import { net } from 'electron';
import { getToken } from './auth.js';

export const GRAPH = 'https://graph.microsoft.com/v1.0';
export const ON = `${GRAPH}/me/onenote`;

export class GraphError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
    this.code = 'GRAPH';
  }
}

export class OfflineError extends Error {
  constructor(cause) { super('Keine Verbindung zu Microsoft Graph'); this.code = 'OFFLINE'; this.cause = cause; }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Eine Graph-Anfrage mit Token, Wiederholung bei Drosselung (429/503/504) und einmaligem Token-Refresh bei 401.
 * Gibt die rohe Response zurück.
 */
export async function request(url, { method = 'GET', headers = {}, body } = {}) {
  const full = url.startsWith('http') ? url : `${ON}${url}`;
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const token = await getToken({ forceRefresh: refreshed });
    let res;
    try {
      res = await net.fetch(full, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...headers },
        body,
      });
    } catch (e) {
      if (attempt < 2) { await pause(800 * (attempt + 1)); continue; }
      throw new OfflineError(e);
    }
    if (res.status === 401 && !refreshed) { refreshed = true; continue; }
    if ([429, 503, 504].includes(res.status) && attempt < 5) {
      const ra = Number(res.headers.get('retry-after'));
      await pause(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 1500 * 2 ** attempt);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = `Graph ${res.status}`;
      try {
        const j = JSON.parse(text);
        if (j?.error?.message) msg += `: ${j.error.message}`;
      } catch { if (text) msg += `: ${text.slice(0, 300)}`; }
      throw new GraphError(res.status, msg, text);
    }
    return res;
  }
}

export async function json(url, opts) {
  const res = await request(url, opts);
  if (res.status === 204) return null;
  return res.json();
}

/** Alle Seiten einer Liste einsammeln (@odata.nextLink folgen). */
export async function all(url) {
  const out = [];
  let next = url;
  while (next) {
    const j = await json(next);
    out.push(...(j.value || []));
    next = j['@odata.nextLink'] || null;
  }
  return out;
}

const SEL = '$select=id,displayName,lastModifiedDateTime';

/** Notizbücher, Abschnittsgruppen und Abschnitte als Baum. */
export async function tree() {
  const [notebooks, groups, sections] = await Promise.all([
    all(`/notebooks?$select=id,displayName,color,isShared,lastModifiedDateTime,links&$top=100`),
    all(`/sectionGroups?${SEL}&$expand=parentNotebook($select=id),parentSectionGroup($select=id)&$top=100`),
    all(`/sections?${SEL}&$expand=parentNotebook($select=id),parentSectionGroup($select=id)&$top=100`),
  ]);
  const byNb = new Map(notebooks.map((n) => [n.id, { id: n.id, name: n.displayName, color: n.color, shared: !!n.isShared, webUrl: n.links?.oneNoteWebUrl?.href || '', groups: [], sections: [] }]));
  const byGroup = new Map(groups.map((g) => [g.id, { id: g.id, name: g.displayName, groups: [], sections: [] }]));
  for (const g of groups) {
    const node = byGroup.get(g.id);
    const parent = g.parentSectionGroup?.id ? byGroup.get(g.parentSectionGroup.id) : byNb.get(g.parentNotebook?.id);
    parent?.groups.push(node);
  }
  for (const s of sections) {
    const node = { id: s.id, name: s.displayName, modified: s.lastModifiedDateTime };
    const parent = s.parentSectionGroup?.id ? byGroup.get(s.parentSectionGroup.id) : byNb.get(s.parentNotebook?.id);
    parent?.sections.push(node);
  }
  const sortRec = (n) => {
    n.sections?.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    n.groups?.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    n.groups?.forEach(sortRec);
  };
  const list = [...byNb.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  list.forEach(sortRec);
  return list;
}

export async function pages(sectionId) {
  const list = await all(`/sections/${encodeURIComponent(sectionId)}/pages?$select=id,title,createdDateTime,lastModifiedDateTime,level,order&pagelevel=true&$top=100`);
  return list
    .map((p) => ({ id: p.id, title: p.title || '', created: p.createdDateTime, modified: p.lastModifiedDateTime, level: p.level || 0, order: p.order ?? 0 }))
    .sort((a, b) => a.order - b.order);
}

/** Zerlegt eine multipart-Antwort (HTML + InkML). */
function splitMultipart(buf, contentType) {
  const m = /boundary="?([^";]+)"?/i.exec(contentType);
  if (!m) return [];
  const text = buf.toString('utf8');
  const parts = [];
  for (const chunk of text.split(`--${m[1]}`)) {
    const c = chunk.replace(/^\r?\n/, '');
    if (!c.trim() || c.startsWith('--')) continue;
    const sep = c.search(/\r?\n\r?\n/);
    if (sep < 0) continue;
    const head = c.slice(0, sep);
    const body = c.slice(sep).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
    const ct = /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1]?.trim().toLowerCase() || '';
    parts.push({ type: ct, body });
  }
  return parts;
}

/** Seiteninhalt mit generierten IDs (für PATCH) und – falls vorhanden – InkML. */
export async function pageContent(pageId) {
  const res = await request(`/pages/${encodeURIComponent(pageId)}/content?includeIDs=true&includeInkML=true`);
  const ct = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (/multipart/i.test(ct)) {
    const parts = splitMultipart(buf, ct);
    const html = parts.find((p) => p.type.includes('html'))?.body || '';
    const inkml = parts.find((p) => p.type.includes('inkml') || p.body.includes('InkML'))?.body || '';
    return { html, inkml };
  }
  return { html: buf.toString('utf8'), inkml: '' };
}

/**
 * Änderungsbefehle an eine Seite schicken.
 * binaries: [{ name, type, data: Uint8Array }] – im HTML als src="name:<name>" referenziert.
 */
export async function patchPage(pageId, commands, binaries = []) {
  const url = `/pages/${encodeURIComponent(pageId)}/content`;
  if (!binaries.length) {
    await request(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(commands) });
    return;
  }
  const boundary = `KladdeTeil${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const chunks = [];
  const push = (s) => chunks.push(Buffer.from(s, 'utf8'));
  push(`--${boundary}\r\nContent-Disposition: form-data; name="Commands"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(commands)}\r\n`);
  for (const b of binaries) {
    if (!/^[A-Za-z0-9_-]+$/.test(b.name)) throw new Error('Ungültiger Teilname');
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${b.name}"\r\nContent-Type: ${b.type}\r\n\r\n`);
    chunks.push(Buffer.from(b.data));
    push('\r\n');
  }
  push(`--${boundary}--\r\n`);
  await request(url, { method: 'PATCH', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: Buffer.concat(chunks) });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function createPage(sectionId, title) {
  const html = `<!DOCTYPE html><html><head><title>${esc(title)}</title><meta name="created" content="${new Date().toISOString()}" /></head>`
    + `<body data-absolute-enabled="true"><div style="position:absolute;left:48px;top:120px;width:624px"><p></p></div></body></html>`;
  return createPageWithContent(sectionId, title, html);
}

/** Legt eine Seite mit fertigem HTML und optionalen Binärteilen (z. B. Offline-Kopie) an. */
export async function createPageWithContent(sectionId, title, html, binaries = []) {
  const url = `/sections/${encodeURIComponent(sectionId)}/pages`;
  let p;
  if (!binaries.length) {
    p = await json(url, { method: 'POST', headers: { 'Content-Type': 'text/html' }, body: html });
  } else {
    const boundary = `KladdeSeite${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    const chunks = [];
    const push = (s) => chunks.push(Buffer.from(s, 'utf8'));
    push(`--${boundary}\r\nContent-Disposition: form-data; name="Presentation"\r\nContent-Type: text/html\r\n\r\n${html}\r\n`);
    for (const b of binaries) {
      if (!/^[A-Za-z0-9_-]+$/.test(b.name)) throw new Error('Ungültiger Teilname');
      push(`--${boundary}\r\nContent-Disposition: form-data; name="${b.name}"\r\nContent-Type: ${b.type}\r\n\r\n`);
      chunks.push(Buffer.from(b.data));
      push('\r\n');
    }
    push(`--${boundary}--\r\n`);
    p = await json(url, { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: Buffer.concat(chunks) });
  }
  return { id: p.id, title: p.title || title, created: p.createdDateTime, modified: p.lastModifiedDateTime, level: 0, order: 0 };
}

/** Metadaten einer Seite abrufen (insbesondere lastModifiedDateTime und parentSection). */
export async function pageMeta(pageId) {
  const p = await json(`/pages/${encodeURIComponent(pageId)}?$select=id,title,createdDateTime,lastModifiedDateTime&$expand=parentSection($select=id,displayName)`);
  return {
    id: p.id,
    title: p.title || '',
    created: p.createdDateTime,
    modified: p.lastModifiedDateTime || '',
    sectionId: p.parentSection?.id || '',
    sectionName: p.parentSection?.displayName || '',
  };
}

/** Seite asynchron in einen Zielabschnitt kopieren und auf Abschluss der Operation warten. */
export async function copyPageToSection(pageId, targetSectionId) {
  const res = await request(`/pages/${encodeURIComponent(pageId)}/copyToSection`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: targetSectionId }),
  });
  let opUrl = res.headers.get('operation-location') || '';
  if (!opUrl) {
    const body = await res.json().catch(() => null);
    if (body?.id) opUrl = `/operations/${encodeURIComponent(body.id)}`;
  }
  if (!opUrl) throw new GraphError(res.status, 'Kopier-Operation hat keine Status-URL zurückgegeben');

  for (let i = 0; i < 120; i++) {
    const op = await json(opUrl);
    const st = String(op?.status || '').toLowerCase();
    if (st === 'completed') {
      const m = /\/pages\/([^/?#]+)/i.exec(op.resourceLocation || '');
      return { operation: op, newPageId: m ? decodeURIComponent(m[1]) : '' };
    }
    if (st === 'failed') {
      throw new GraphError(500, op?.error?.message || 'Kopieren der Seite fehlgeschlagen', JSON.stringify(op));
    }
    await pause(500);
  }
  throw new Error('Zeitüberschreitung beim Kopieren der Seite');
}

/** Seite verschieben: erst vollständig kopieren, danach Original löschen. */
export async function movePage(pageId, targetSectionId) {
  const copied = await copyPageToSection(pageId, targetSectionId);
  await deletePage(pageId);
  return copied;
}

/** Seiten online suchen (erst ?search=, bei 4xx-Fehler Fallback auf Titel-Filter). */
export async function searchPages(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const fields = '$select=id,title,createdDateTime,lastModifiedDateTime,level,order&$expand=parentSection($select=id,displayName),parentNotebook($select=id,displayName)&$top=50';
  let data;
  try {
    data = await json(`/pages?search=${encodeURIComponent(q)}&${fields}`);
  } catch (e) {
    if (!(e instanceof GraphError) || e.status < 400 || e.status >= 500) throw e;
    const escaped = q.toLowerCase().replace(/'/g, "''");
    const filter = encodeURIComponent(`contains(tolower(title),'${escaped}')`);
    data = await json(`/pages?$filter=${filter}&${fields}`);
  }
  return (data?.value || []).map((p) => ({
    pageId: p.id,
    title: p.title || 'Ohne Titel',
    sectionId: p.parentSection?.id || '',
    sectionName: p.parentSection?.displayName || '',
    notebookId: p.parentNotebook?.id || '',
    notebookName: p.parentNotebook?.displayName || '',
    modified: p.lastModifiedDateTime || '',
    level: p.level || 0,
    order: p.order ?? 0,
    snippet: { before: '', match: '', after: '' },
    source: 'online',
  }));
}

export async function deletePage(pageId) {
  await request(`/pages/${encodeURIComponent(pageId)}`, { method: 'DELETE' });
}

export async function createSection(notebookId, name) {
  const s = await json(`/notebooks/${encodeURIComponent(notebookId)}/sections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: name }) });
  return { id: s.id, name: s.displayName };
}

/** Bild/Datei einer Seite laden. */
export async function resource(resourceId) {
  const res = await request(`/resources/${encodeURIComponent(resourceId)}/$value`);
  return { type: res.headers.get('content-type') || 'application/octet-stream', data: Buffer.from(await res.arrayBuffer()) };
}

export async function me() {
  return json(`${GRAPH}/me?$select=displayName,userPrincipalName,mail`);
}
