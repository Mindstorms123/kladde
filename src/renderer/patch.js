// Aus alten und neuen Blöcken eines Containers die PATCH-Befehle für Graph berechnen.
// Rein funktional, ohne DOM – damit in Node testbar.
//
// Block = { id: string|null, html: string }
//  - id: die von Graph generierte ID (includeIDs=true), z. B. "p:{…}{40}"; null für neue Blöcke
//  - html: outerHTML ohne id-Attribut (Graph verwirft eingehende ids ohnehin)
//
// Graph-Regeln (learn.microsoft.com/graph/onenote-update-page):
//  - replace für p/li/h1-6/table/ol/ul/div-in-div nur über die generierte id (ohne '#')
//  - insert (Geschwister) für p/img/object/ol/ul/table/div-in-div; position before|after
//  - append nur für body/div/ol/ul
//  - kein delete → replace mit leerem Inhalt
//  Reihenfolge: erst insert (Anker existieren noch), dann replace, zuletzt Löschungen.

const norm = (h) => String(h).replace(/[ \t\r\n]+/g, ' ').trim();

/**
 * Graph liefert Anhänge als selbstschließendes <object … />. Im HTML-Parser bleibt <object> dann offen
 * (und begrenzt den Gültigkeitsbereich von </div>), sodass alle folgenden Elemente darin verschwinden.
 * Vor dem Parsen in <object …></object> umschreiben.
 */
export function closeSelfClosingObjects(html) {
  return String(html || '').replace(/<object\b((?:[^>"']|"[^"]*"|'[^']*')*?)\s*\/>/gi, '<object$1></object>');
}

/**
 * @param {string} containerTarget  Ziel für append, falls keine Anker vorhanden ("body", generierte id oder "#data-id")
 * @param {Array<{id:string,html:string}>} original
 * @param {Array<{id:string|null,html:string}>} current
 */
export function diffContainer(containerTarget, original, current) {
  const orig = new Map(original.filter((b) => b.id).map((b) => [b.id, b.html]));
  const seen = new Set();
  // Doppelte IDs (Chromium kopiert beim Enter-Teilen Attribute) → nur das erste Vorkommen behält die ID
  const blocks = current.map((b) => {
    if (b.id && orig.has(b.id) && !seen.has(b.id)) { seen.add(b.id); return b; }
    return { id: null, html: b.html };
  });

  const inserts = [];
  const replaces = [];
  const deletes = [];

  // Neue Blöcke zu Läufen zusammenfassen, damit die Reihenfolge erhalten bleibt
  let lastAnchor = null;
  let run = [];
  const flush = (nextAnchor) => {
    if (!run.length) return;
    const content = run.join('');
    if (lastAnchor) inserts.push({ target: lastAnchor, action: 'insert', position: 'after', content });
    else if (nextAnchor) inserts.push({ target: nextAnchor, action: 'insert', position: 'before', content });
    else inserts.push({ target: containerTarget, action: 'append', content });
    run = [];
  };

  for (const b of blocks) {
    if (b.id) {
      flush(b.id);
      if (norm(b.html) !== norm(orig.get(b.id))) replaces.push({ target: b.id, action: 'replace', content: b.html });
      lastAnchor = b.id;
    } else if (norm(b.html)) {
      run.push(b.html);
    }
  }
  flush(null);

  for (const id of orig.keys()) {
    if (!seen.has(id)) deletes.push({ target: id, action: 'replace', content: '' });
  }
  return [...inserts, ...replaces, ...deletes];
}

export function titleCommand(oldTitle, newTitle) {
  if ((oldTitle || '') === (newTitle || '')) return [];
  return [{ target: 'title', action: 'replace', content: escapeText(newTitle || '') }];
}

export function escapeText(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const px = (n) => `${Math.round(n)}px`;

/** Neuer Textblock (Outline) frei auf der Seite. */
export function newOutlineCommand({ dataId, left, top, width, html }) {
  return {
    target: 'body',
    action: 'append',
    content: `<div data-id="${dataId}" style="position:absolute;left:${px(left)};top:${px(top)};width:${px(width)}">${html}</div>`,
  };
}

/** Freies Medien-div (Bild/PDF/Anhang in einem absolut positionierten div, damit Inhalt per replace änderbar bleibt). */
export function newMediaBoxCommand({ dataId, left, top, width, html }) {
  return newOutlineCommand({ dataId, left, top, width, html });
}

/** Neue Zeichnung als Bild in einem absolut positionierten div (das Bild darin bleibt per replace änderbar). */
export function newInkCommand({ groupId, partName, left, top, width, height }) {
  return {
    target: 'body',
    action: 'append',
    content: `<div data-id="kl-inkbox-${groupId}" style="position:absolute;left:${px(left)};top:${px(top)};width:${px(width)}">`
      + `<img data-id="kl-ink-${groupId}" src="name:${partName}" width="${Math.round(width)}" height="${Math.round(height)}" alt="Handschrift (Kladde)" />`
      + '</div>',
  };
}

export function replaceInkCommand({ groupId, partName, width, height }) {
  return {
    target: `#kl-ink-${groupId}`,
    action: 'replace',
    content: `<img data-id="kl-ink-${groupId}" src="name:${partName}" width="${Math.round(width)}" height="${Math.round(height)}" alt="Handschrift (Kladde)" />`,
  };
}

export function deleteInkCommand(groupId) {
  return { target: `#kl-ink-${groupId}`, action: 'replace', content: '' };
}

/** Block für den Vergleich/Versand serialisieren (ohne unsere Hilfsattribute, ohne id). */
let inertDoc = null;
export function serializeBlock(el) {
  // Inertes Dokument verhindert, dass Chromium beim Setzen von src="name:..." oder Graph-URLs lädt (CSP)
  if (!inertDoc && globalThis.document?.implementation) inertDoc = document.implementation.createHTMLDocument('');
  const c = inertDoc ? inertDoc.importNode(el, true) : el.cloneNode(true);
  const clean = (n) => {
    if (n.nodeType !== 1) return;
    n.removeAttribute('id');
    n.removeAttribute('contenteditable');
    n.removeAttribute('data-kl-hidden');
    n.removeAttribute('draggable');
    if (n.tagName === 'A') { n.removeAttribute('target'); n.removeAttribute('rel'); }
    if (n.hasAttribute('data-kl-orig-src')) { n.setAttribute('src', n.getAttribute('data-kl-orig-src')); n.removeAttribute('data-kl-orig-src'); }
    if (n.hasAttribute('data-kl-orig-data')) { n.setAttribute('data', n.getAttribute('data-kl-orig-data')); n.removeAttribute('data-kl-orig-data'); }
    n.removeAttribute('data-kl-res');
    n.removeAttribute('data-kl-printout');
    if (n.hasAttribute('data-kl-sheet-styled')) {
      const origStyle = n.getAttribute('data-kl-orig-style');
      if (origStyle) n.setAttribute('style', origStyle);
      else n.removeAttribute('style');
      n.removeAttribute('data-kl-orig-style');
      n.removeAttribute('data-kl-sheet-styled');
    }
    if (n.hasAttribute('data-kl-orig-fullres-src')) { n.setAttribute('data-fullres-src', n.getAttribute('data-kl-orig-fullres-src')); n.removeAttribute('data-kl-orig-fullres-src'); }
    if (n.hasAttribute('data-kl-part')) {
      const part = n.getAttribute('data-kl-part');
      if (n.tagName === 'IMG') n.setAttribute('src', `name:${part}`);
      else if (n.tagName === 'OBJECT') n.setAttribute('data', `name:${part}`);
      n.removeAttribute('data-kl-part');
    }
    for (const k of [...n.querySelectorAll('[data-kladde-ui]')]) k.remove();
    n.classList?.remove('kl-code-active');
    if (n.getAttribute && !n.getAttribute('class')) n.removeAttribute('class');
    const attrs = [...n.attributes].map((a) => [a.name, a.value]).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [name] of attrs) n.removeAttribute(name);
    for (const [name, value] of attrs) n.setAttribute(name, value);
    [...n.children].forEach(clean);
  };
  clean(c);
  return c.outerHTML;
}

/** Liest die unmittelbaren Inhaltsblöcke eines Outline-Containers aus. */
export function blocksOfContainer(container) {
  const out = [];
  for (const node of [...container.childNodes]) {
    if (node.nodeType === 3) {
      if (node.textContent.trim()) out.push({ id: null, html: `<p>${node.textContent.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]))}</p>` });
      continue;
    }
    if (node.nodeType !== 1 || node.hasAttribute('data-kladde-ui')) continue;
    if (node.tagName === 'BR') continue;
    out.push({ id: node.getAttribute('id') || null, html: serializeBlock(node) });
  }
  return out;
}

function parseStylePx(style, prop, fallback) {
  const m = new RegExp(`${prop}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)px`, 'i').exec(style || '');
  return m ? Number(m[1]) : fallback;
}

/**
 * Berechnet alle Text-PATCH-Befehle aus gespeichertem Ausgangs-HTML und aktuellem HTML
 * (ohne sichtbares DOM – z. B. beim späteren Synchronisieren aus der Offline-Warteschlange).
 */
export function diffHtmlDocuments(baseHtml, currentHtml, parseHtml = (h) => new DOMParser().parseFromString(closeSelfClosingObjects(h), 'text/html')) {
  const baseDoc = parseHtml(baseHtml || '');
  const currDoc = parseHtml(currentHtml || '');
  const baseTitle = baseDoc.querySelector('title')?.textContent ?? '';
  const currTitle = currDoc.querySelector('title')?.textContent ?? '';
  const commands = [...titleCommand(baseTitle, currTitle)];

  const currContainers = new Map();
  const newOutlines = [];
  for (const el of [...(currDoc.body?.children || [])]) {
    if (el.tagName !== 'DIV') continue;
    const dataId = el.getAttribute('data-id') || '';
    if (dataId.startsWith('kl-inkbox-')) continue;
    // Neue Textblöcke und neue (noch ohne generierte id) Medien-/HTML-Boxen → anhängen
    if (dataId.startsWith('kl-text-') || (!el.getAttribute('id') && /^kl-(?:mediabox|bg|html)-/.test(dataId))) {
      newOutlines.push(el);
      continue;
    }
    const target = el.getAttribute('id') || (dataId ? `#${dataId}` : null);
    if (target) currContainers.set(target, el);
  }

  for (const el of [...(baseDoc.body?.children || [])]) {
    if (el.tagName !== 'DIV') continue;
    const dataId = el.getAttribute('data-id') || '';
    if (dataId.startsWith('kl-inkbox-') || dataId.startsWith('kl-text-')) continue;
    const target = el.getAttribute('id') || (dataId ? `#${dataId}` : null);
    if (!target) continue;
    const currEl = currContainers.get(target);
    const original = blocksOfContainer(el);
    const current = currEl ? blocksOfContainer(currEl) : [];
    commands.push(...diffContainer(target, original, current));
  }

  for (const el of newOutlines) {
    if (!el.textContent.trim() && !el.querySelector('img, object, table')) continue;
    const style = el.getAttribute('style') || '';
    const dataId = el.getAttribute('data-id');
    const html = blocksOfContainer(el).map((b) => b.html).join('');
    if (!html) continue;
    commands.push(newOutlineCommand({
      dataId,
      left: parseStylePx(style, 'left', 48),
      top: parseStylePx(style, 'top', 120),
      width: parseStylePx(style, 'width', 600),
      html,
    }));
  }

  return commands;
}
