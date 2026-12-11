// Demo-Modus (KLADDE_DEMO=1): Beispieldaten statt Microsoft Graph, PATCH-Befehle werden nur protokolliert.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export const enabled = process.env.KLADDE_DEMO === '1';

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
  s2: [{ id: 'p3', title: 'Flipflops', created: '2026-11-30T08:15:00Z', modified: '2026-12-01T10:00:00Z', level: 0, order: 0 }],
};

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAI0lEQVQYV2NkYGD4z8DAwMjIyMgABkwMDAwMMBpZDKqGEQAAKJUCCSZ4V6gAAAAASUVORK5CYII=';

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
</div>
<div id="div:{d2}{2}" style="position:absolute;left:720px;top:140px;width:260px">
<p id="p:{b1}{20}" style="color:#c8322d">Merke: Spur = Summe der Eigenwerte</p>
<img id="img:{b2}{21}" src="${PNG}" width="64" height="64" alt="Beispielbild" />
</div>
</body></html>`,
  p2: `<html><head><title>Übungsblatt 7</title><meta name="created" content="2026-12-10T08:15:00.0000000" /></head>
<body data-absolute-enabled="true"><div id="div:{e1}{1}" data-id="_default" style="position:absolute;left:48px;top:120px;width:624px"><p id="p:{e2}{2}">Aufgabe 1: Bestimme die Eigenwerte von A.</p></div></body></html>`,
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
function applyPatch(doc, commands, binaries) {
  const data = new Map(binaries.map((b) => [b.name, `data:${b.type};base64,${Buffer.from(b.data).toString('base64')}`]));
  for (const c of commands) {
    let content = withIds(String(c.content || '').replace(/\b(src|data)="name:([A-Za-z0-9_-]+)"/g, (m, attr, n) => (data.has(n) ? `${attr}="${data.get(n)}"` : m)));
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

const logFile = () => path.join(app.getPath('userData'), 'demo-patch.log');

export const api = {
  tree: async () => tree,
  pages: async (sectionId) => pages[sectionId] || [],
  pageContent: async (pageId) => ({ html: html[pageId] || leer, inkml: inkml[pageId] || '' }),
  patchPage: async (pageId, commands, binaries = []) => {
    const line = JSON.stringify({ at: new Date().toISOString(), pageId, commands, binaries: binaries.map((b) => ({ name: b.name, type: b.type, bytes: b.data.length })) }, null, 1);
    fs.appendFileSync(logFile(), `${line}\n`);
    console.log('[demo] PATCH', line);
    html[pageId] = applyPatch(html[pageId] || leer, commands, binaries);
  },
  createPage: async (sectionId, title) => {
    const id = `p${Date.now()}`;
    const p = { id, title, created: new Date().toISOString(), modified: new Date().toISOString(), level: 0, order: 99 };
    (pages[sectionId] ||= []).push(p);
    return p;
  },
  deletePage: async () => {},
  createSection: async (_nb, name) => ({ id: `s${Date.now()}`, name }),
  resource: async () => ({ type: 'image/png', data: Buffer.from(PNG.split(',')[1], 'base64') }),
};

export const status = async () => ({ configured: true, signedIn: true, account: { name: 'Demo', username: 'demo@beispiel.de' }, storageBackend: 'demo' });
