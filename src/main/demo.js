// Demo-Modus (KLADDE_DEMO=1): Beispieldaten statt Microsoft Graph, PATCH-Befehle werden nur protokolliert.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { OfflineError, GraphError } from './graph.js';
import { htmlToPlainText, makeSnippet } from './search-logic.js';

export const enabled = process.env.KLADDE_DEMO === '1';

let offline = process.env.KLADDE_DEMO_OFFLINE === '1';
export const isOffline = () => offline;
export const setOffline = (v) => { offline = !!v; return offline; };

function checkOnline() {
  if (offline) throw new OfflineError('Demo-Modus ist offline');
}

const tree = [{
  id: 'nb1', name: 'Studium', color: '#2f5fd0', shared: false, webUrl: '',
  groups: [{ id: 'sg1', name: 'Semester 3', groups: [], sections: [{ id: 's2', name: 'GTI', modified: '2026-12-01T10:00:00Z' }] }],
  sections: [{ id: 's1', name: 'Mathe', modified: '2026-12-10T10:00:00Z' }],
}];

const pages = {
  s1: [
    { id: 'p1', title: 'Lineare Algebra – Eigenwerte', created: '2026-12-09T08:15:00Z', modified: '2026-12-10T09:00:00Z', level: 0, order: 0 },
    { id: 'p2', title: 'Übungsblatt 7', created: '2026-12-10T08:15:00Z', modified: '2026-12-10T09:30:00Z', level: 1, order: 1 },
  ],
  s2: [
    { id: 'p3', title: 'Flipflops', created: '2026-11-30T08:15:00Z', modified: '2026-12-01T10:00:00Z', level: 0, order: 0 },
    { id: 'p4', title: 'Lange Seite (Druck-Demo)', created: '2026-12-11T08:15:00Z', modified: '2026-12-11T09:00:00Z', level: 0, order: 1 },
  ],
};

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAI0lEQVQYV2NkYGD4z8DAwMjIyMgABkwMDAwMMBpZDKqGEQAAKJUCCSZ4V6gAAAAASUVORK5CYII=';

// Beispielbild (Zustandsdiagramm) für die lange Demo-Seite
const DEMO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180" viewBox="0 0 300 180">'
  + '<rect width="300" height="180" fill="#fffdf4" stroke="#c9bfa5"/>'
  + '<g fill="#e8eefb" stroke="#2f4f8f" stroke-width="2"><circle cx="60" cy="90" r="32"/><circle cx="150" cy="50" r="32"/><circle cx="240" cy="90" r="32"/><circle cx="150" cy="140" r="28"/></g>'
  + '<g fill="none" stroke="#2f4f8f" stroke-width="2"><path d="M88 75 L120 58"/><path d="M180 58 L212 75"/><path d="M215 108 L176 132"/><path d="M124 132 L85 108"/></g>'
  + '<g font-family="sans-serif" font-size="16" text-anchor="middle" fill="#1d2a44"><text x="60" y="96">Z0</text><text x="150" y="56">Z1</text><text x="240" y="96">Z2</text><text x="150" y="146">Z3</text></g></svg>';

const DEMO_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
  + '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n'
  + '3 0 obj<</Type/Page/MediaBox[0 0 300 144]/Parent 2 0 R/Resources<<>>>>endobj\n'
  + 'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \n'
  + 'trailer<</Size 4/Root 1 0 R>>\nstartxref\n190\n%%EOF\n',
  'utf8',
);

const html = {
  p1: `<html><head><title>Lineare Algebra – Eigenwerte</title><meta name="created" content="2026-12-09T08:15:00.0000000" /></head>
<body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div id="div:{d1}{1}" data-id="_default" style="position:absolute;left:48px;top:120px;width:624px">
<h1 id="h1:{a1}{10}" style="font-size:16pt;color:#1e4e79">Eigenwerte und Eigenvektoren</h1>
<p id="p:{a2}{11}">Ein Vektor <b>v ≠ 0</b> heißt Eigenvektor von A zum Eigenwert λ, wenn gilt: A·v = λ·v.</p>
<p id="p:{a3}{12}" data-tag="to-do">Übungsblatt 7 rechnen</p>
<p id="p:{a4}{13}" data-tag="to-do:completed">Skript Kapitel 4 lesen</p>
<ul id="ul:{a5}{14}"><li id="li:{a6}{15}">charakteristisches Polynom det(A − λE) = 0</li><li id="li:{a7}{16}">Nullstellen = Eigenwerte</li></ul>
<table id="table:{a8}{17}" border="1"><tr id="tr:{1}"><td id="td:{1}">λ</td><td id="td:{2}">Vielfachheit</td></tr><tr id="tr:{2}"><td id="td:{3}">2</td><td id="td:{4}">1</td></tr></table>
<p id="p:{a9}{18}"><object data-attachment="Eigenwerte-Skript.pdf" data="https://graph.microsoft.com/v1.0/me/onenote/resources/demo-pdf-1/$value" type="application/pdf"></object></p>
</div>
<div id="div:{d2}{2}" style="position:absolute;left:720px;top:140px;width:260px">
<p id="p:{b1}{20}" style="color:#c8322d">Merke: Spur = Summe der Eigenwerte</p>
<img id="img:{b2}{21}" src="${PNG}" width="64" height="64" alt="Beispielbild" />
</div>
</body></html>`,
  p2: `<html><head><title>Übungsblatt 7</title><meta name="created" content="2026-12-10T08:15:00.0000000" /></head>
<body data-absolute-enabled="true"><div id="div:{e1}{1}" data-id="_default" style="position:absolute;left:48px;top:120px;width:624px"><p id="p:{e2}{2}">Aufgabe 1: Bestimme die Eigenwerte von A.</p></div></body></html>`,
  // Lange Seite für Drucken/Export: Text, Codeblock, Bild, weit unten weiterer Text
  p4: `<html><head><title>Lange Seite (Druck-Demo)</title><meta name="created" content="2026-12-11T08:15:00.0000000" /></head>
<body data-absolute-enabled="true">
<div id="div:{g1}{1}" data-id="_default" style="position:absolute;left:48px;top:120px;width:624px">
<h1 id="h1:{g2}{2}" style="font-size:16pt;color:#1e4e79">Zustandsautomaten</h1>
<p id="p:{g3}{3}">Ein Moore-Automat hängt die Ausgabe nur vom Zustand ab, ein Mealy-Automat auch von der Eingabe.</p>
</div>
<div id="div:{g4}{4}" style="position:absolute;left:48px;top:700px;width:560px">
<p id="p:{g5}{5}">Beispiel in Python:</p>
<table id="table:{g6}{6}" data-id="kl-code-demo1-python" style="border-collapse:collapse;width:100%;background-color:#f6f8fa"><tbody><tr id="tr:{g7}{7}"><td id="td:{g8}{8}" style="border:1px solid #d0d7de;background-color:#f6f8fa;padding:10px 12px"><p id="p:{g9}{9}" style="font-family:Consolas,'Courier New',monospace;font-size:10pt;margin:0;color:#24292e"><span style="color:#d73a49">def</span> <span style="color:#6f42c1">schritt</span>(z, e):</p><p id="p:{g10}{10}" style="font-family:Consolas,'Courier New',monospace;font-size:10pt;margin:0;color:#24292e">&nbsp;&nbsp;&nbsp;&nbsp;<span style="color:#d73a49">return</span> (z + e) % <span style="color:#005cc5">4</span>&nbsp; <span style="color:#6a737d"># Folgezustand</span></p></td></tr></tbody></table>
</div>
<div id="div:{g11}{11}" style="position:absolute;left:300px;top:1500px;width:320px">
<p id="p:{g12}{12}">Zustandsdiagramm (Bild):</p>
<img id="img:{g13}{13}" src="https://graph.microsoft.com/v1.0/me/onenote/resources/demo-img-1/$value" width="300" height="180" alt="Diagramm" />
</div>
<div id="div:{g14}{14}" style="position:absolute;left:48px;top:2900px;width:600px">
<p id="p:{g15}{15}">Ganz unten: Zusammenfassung – dieser Absatz liegt fast drei Meter… nein, knapp 77 cm tiefer.</p>
</div>
</body></html>`,
  p3: `<html><head><title>Flipflops</title></head><body data-absolute-enabled="true"><div id="div:{f1}{1}"><p id="p:{f2}{2}">RS-, D- und JK-Flipflop</p></div></body></html>`,
};

// Beispiel-Handschrift (OneNote-ähnliches InkML, himetric)
const inkml = {
  p1: `<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"><inkml:definitions>
<inkml:context xml:id="ctx0"><inkml:inkSource xml:id="src0"><inkml:traceFormat>
<inkml:channel name="X" type="integer" max="32767" units="himetric"/><inkml:channel name="Y" type="integer" max="32767" units="himetric"/><inkml:channel name="F" type="integer" max="32767" units="dev"/>
</inkml:traceFormat></inkml:inkSource></inkml:context>
<inkml:brush xml:id="br0"><inkml:brushProperty name="width" value="0.06" units="cm"/><inkml:brushProperty name="color" value="#2F5FD0"/></inkml:brush>
</inkml:definitions><inkml:traceGroup>
<inkml:trace contextRef="#ctx0" brushRef="#br0">19050 15875 16000, '200 '40 '500, '200 '40 '300, '200 '0 '0, '200 '-40 '0, '200 '-40 '-300, '200 '-80 '-500</inkml:trace>
</inkml:traceGroup></inkml:ink>`,
};

const leer = '<html><head><title>Neu</title></head><body data-absolute-enabled="true"><div id="div:{neu}{1}" style="position:absolute;left:48px;top:120px;width:624px"><p id="p:{neu}{2}"></p></div></body></html>';

// --- PATCH wie OneNote anwenden (vereinfacht, reicht für die Beispielseiten) ---
let nextId = 1000;
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function withIds(content) {
  // OneNote vergibt neuen Elementen generierte IDs
  return content.replace(/<(p|h[1-6]|li|ul|ol|table|div|img|object)\b(?![^>]*\sid=)/g, (m, tag) => `<${tag} id="${tag}:{demo}{${nextId++}}"`);
}
function findElement(doc, target) {
  let re;
  if (target.startsWith('#')) {
    const dataId = reEsc(target.slice(1));
    re = new RegExp(`<(?:img[^>]*data-id="${dataId}"[^>]*>|object[^>]*data-id="${dataId}"[^>]*/>)|<(\\w+)[^>]*data-id="${dataId}"[^>]*>[\\s\\S]*?</\\1>`);
  } else {
    const id = reEsc(target);
    re = new RegExp(`<(?:img[^>]*\\sid="${id}"[^>]*>|object[^>]*\\sid="${id}"[^>]*/>)|<(\\w+)[^>]*\\sid="${id}"[^>]*>[\\s\\S]*?</\\1>`);
  }
  const m = re.exec(doc);
  return m ? { start: m.index, end: m.index + m[0].length, text: m[0] } : null;
}
function replaceBinaries(str, binaries) {
  const data = new Map((binaries || []).map((b) => [b.name, `data:${b.type};base64,${Buffer.from(b.data).toString('base64')}`]));
  return String(str || '').replace(/\b(src|data)="name:([A-Za-z0-9_-]+)"/g, (m, attr, n) => (data.has(n) ? `${attr}="${data.get(n)}"` : m));
}
function applyPatch(doc, commands, binaries) {
  for (const c of commands) {
    let content = withIds(replaceBinaries(c.content || '', binaries));
    if (c.target === 'title') { doc = doc.replace(/<title>[\s\S]*?<\/title>/, `<title>${content}</title>`); continue; }
    if (c.target === 'body' && c.action === 'append') { doc = doc.replace('</body>', `${content}</body>`); continue; }
    const el = findElement(doc, c.target);
    if (!el) { console.log('[demo] Ziel nicht gefunden:', c.target); continue; }
    if (c.action === 'replace') doc = doc.slice(0, el.start) + content + doc.slice(el.end);
    else if (c.action === 'insert') doc = c.position === 'before' ? doc.slice(0, el.start) + content + doc.slice(el.start) : doc.slice(0, el.end) + content + doc.slice(el.end);
    else if (c.action === 'append') {
      const close = el.text.lastIndexOf('</');
      const at = el.start + close;
      doc = doc.slice(0, at) + content + doc.slice(at);
    }
  }
  return doc;
}

function findPageLoc(pageId) {
  for (const [sectionId, list] of Object.entries(pages)) {
    const idx = list.findIndex((p) => p.id === pageId);
    if (idx >= 0) return { sectionId, list, idx, page: list[idx] };
  }
  return null;
}

function findSectionInfo(sectionId) {
  const walk = (node, nb) => {
    for (const s of node.sections || []) {
      if (s.id === sectionId) return { section: s, notebook: nb };
    }
    for (const g of node.groups || []) {
      const hit = walk(g, nb);
      if (hit) return hit;
    }
    return null;
  };
  for (const nb of tree) {
    const hit = walk(nb, nb);
    if (hit) return hit;
  }
  return null;
}

/** Testhilfe im Demo-Modus: simuliert eine zwischenzeitliche Online-Änderung durch ein anderes Gerät. */
export function touchPage(pageId, modified = new Date().toISOString()) {
  const loc = findPageLoc(pageId);
  if (!loc) return null;
  loc.page.modified = modified;
  return { ...loc.page };
}

const logFile = () => path.join(app.getPath('userData'), 'demo-patch.log');

export const api = {
  tree: async () => { checkOnline(); return tree; },
  pages: async (sectionId) => { checkOnline(); return [...(pages[sectionId] || [])]; },
  pageMeta: async (pageId) => {
    checkOnline();
    const loc = findPageLoc(pageId);
    if (!loc) throw new GraphError(404, 'Seite nicht gefunden');
    const sec = findSectionInfo(loc.sectionId);
    return {
      id: loc.page.id,
      title: loc.page.title,
      created: loc.page.created,
      modified: loc.page.modified,
      sectionId: loc.sectionId,
      sectionName: sec?.section?.name || '',
    };
  },
  pageContent: async (pageId) => { checkOnline(); return { html: html[pageId] || leer, inkml: inkml[pageId] || '' }; },
  patchPage: async (pageId, commands, binaries = []) => {
    checkOnline();
    const line = JSON.stringify({ at: new Date().toISOString(), pageId, commands, binaries: binaries.map((b) => ({ name: b.name, type: b.type, bytes: b.data.length })) }, null, 1);
    fs.appendFileSync(logFile(), `${line}\n`);
    console.log('[demo] PATCH', line);
    html[pageId] = applyPatch(html[pageId] || leer, commands, binaries);
    const loc = findPageLoc(pageId);
    if (loc) {
      loc.page.modified = new Date().toISOString();
      const titleCmd = commands.find((c) => c.target === 'title' && c.action === 'replace');
      if (titleCmd) loc.page.title = titleCmd.content.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
    }
  },
  createPage: async (sectionId, title) => {
    checkOnline();
    const id = `p${++nextId}`;
    const now = new Date().toISOString();
    const p = { id, title, created: now, modified: now, level: 0, order: (pages[sectionId]?.length || 0) };
    (pages[sectionId] ||= []).push(p);
    html[id] = `<html><head><title>${title}</title><meta name="created" content="${now}" /></head><body data-absolute-enabled="true"><div id="div:{neu}{${nextId++}}" style="position:absolute;left:48px;top:120px;width:624px"><p id="p:{neu}{${nextId++}}"></p></div></body></html>`;
    return p;
  },
  createPageWithContent: async (sectionId, title, contentHtml, binaries = []) => {
    checkOnline();
    const id = `p${++nextId}`;
    const now = new Date().toISOString();
    const p = { id, title, created: now, modified: now, level: 0, order: (pages[sectionId]?.length || 0) };
    (pages[sectionId] ||= []).push(p);
    html[id] = withIds(replaceBinaries(contentHtml, binaries));
    return p;
  },
  deletePage: async (pageId) => {
    checkOnline();
    const loc = findPageLoc(pageId);
    if (loc) loc.list.splice(loc.idx, 1);
    delete html[pageId];
    delete inkml[pageId];
  },
  copyPageToSection: async (pageId, targetSectionId) => {
    checkOnline();
    const loc = findPageLoc(pageId);
    if (!loc) throw new GraphError(404, 'Quellseite nicht gefunden');
    if (!findSectionInfo(targetSectionId)) throw new GraphError(404, 'Zielabschnitt nicht gefunden');
    const newId = `p${++nextId}`;
    const now = new Date().toISOString();
    const copy = { ...loc.page, id: newId, created: now, modified: now, order: (pages[targetSectionId]?.length || 0) };
    (pages[targetSectionId] ||= []).push(copy);
    html[newId] = html[pageId] || leer;
    if (inkml[pageId]) inkml[newId] = inkml[pageId];
    return { operation: { id: `op${nextId}`, status: 'completed', resourceLocation: `https://graph.microsoft.com/v1.0/me/onenote/pages/${newId}` }, newPageId: newId };
  },
  movePage: async (pageId, targetSectionId) => {
    checkOnline();
    const copied = await api.copyPageToSection(pageId, targetSectionId);
    await api.deletePage(pageId);
    return copied;
  },
  createSection: async (nbId, name) => {
    checkOnline();
    const s = { id: `s${++nextId}`, name, modified: new Date().toISOString() };
    const nb = tree.find((n) => n.id === nbId);
    nb?.sections.push(s);
    pages[s.id] = [];
    return { id: s.id, name };
  },
  resource: async (resourceId) => {
    checkOnline();
    if (resourceId === 'demo-pdf-1') return { type: 'application/pdf', data: DEMO_PDF };
    if (resourceId === 'demo-img-1') return { type: 'image/svg+xml', data: Buffer.from(DEMO_SVG, 'utf8') };
    return { type: 'image/png', data: Buffer.from(PNG.split(',')[1], 'base64') };
  },
  searchPages: async (query) => {
    checkOnline();
    const q = String(query || '').trim();
    if (!q) return [];
    const needle = q.toLowerCase();
    const hits = [];
    for (const [sectionId, list] of Object.entries(pages)) {
      const sec = findSectionInfo(sectionId);
      for (const p of list) {
        const text = htmlToPlainText(html[p.id] || '');
        const inTitle = (p.title || '').toLowerCase().includes(needle);
        const inText = text.toLowerCase().includes(needle);
        if (!inTitle && !inText) continue;
        hits.push({
          pageId: p.id,
          title: p.title || 'Ohne Titel',
          sectionId,
          sectionName: sec?.section?.name || '',
          notebookId: sec?.notebook?.id || '',
          notebookName: sec?.notebook?.name || '',
          modified: p.modified || '',
          level: p.level || 0,
          order: p.order ?? 0,
          snippet: makeSnippet(text, q),
          matchInTitle: inTitle,
          source: 'online',
        });
      }
    }
    return hits;
  },
};

export const status = async () => ({ configured: true, signedIn: true, account: { name: 'Demo', username: 'demo@beispiel.de' }, storageBackend: 'demo' });
