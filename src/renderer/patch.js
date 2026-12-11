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

const norm = (h) => String(h).replace(/\s+/g, ' ').trim();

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
