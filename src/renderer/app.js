// Kladde – Oberfläche
import { loadRemoteInk } from './ink-sync/load.js';
import { mergeInkSources, findInkAttachment, isCacheStaleForLocal } from './ink-sync/commands.js';
import { createPaperMenu } from './paper/menu.js';
import { resolvePaper } from './paper/model.js';
import { samePaper } from './paper/patterns.js';
import { createSheetMenu } from './seiten/menu.js';
import { resolveLayout } from './seiten/model.js';
import { sameLayout } from './seiten/formats.js';
import { createOutput } from './export/run.js';
import { runBatchExport } from './export/batch.js';
import { PageView, buildConflictCopyPayload } from './page-view.js';
import { diffHtmlDocuments } from './patch.js';
import { resolveFreshnessAfterLoad, decideBackgroundRefresh, planSaveBeforePatch } from './save-logic.js';
import { formatZoomPercent, stepZoom, wheelZoomFactor } from './zoom-logic.js';

// Fehler-Codes (code/status) gehen über Electron contextBridge verloren → in der Hauptwelt auspacken
function unwrapBridge(raw) {
  const out = {};
  for (const [ns, fns] of Object.entries(raw)) {
    out[ns] = {};
    for (const [name, fn] of Object.entries(fns)) {
      if (name.startsWith('on')) { out[ns][name] = fn; continue; }
      out[ns][name] = async (...args) => {
        const r = await fn(...args);
        if (r && r.ok) return r.value;
        const err = new Error(r?.error?.message || 'Unbekannter Fehler');
        err.code = r?.error?.code;
        err.status = r?.error?.status;
        throw err;
      };
    }
  }
  return out;
}

const k = window.kladdeRaw ? unwrapBridge(window.kladdeRaw) : window.kladde;
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (key === 'class') e.className = v;
    else if (key === 'text') e.textContent = v;
    else if (key.startsWith('on')) e.addEventListener(key.slice(2), v);
    else if (key === 'style') e.style.cssText = v;
    else if (v !== undefined && v !== null) e.setAttribute(key, v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};

const state = {
  tree: [],
  closedNotebooks: new Set(),
  section: null,     // { id, name, notebookId }
  pages: [],
  page: null,        // Metadaten der offenen Seite
  freshPageId: null, // ID der Seite, deren geladener Stand bestätigt frisch ist
  saving: false,
  offline: false,
  queuedIds: new Set(),
  syncingQueue: false,
  lastDirtyReported: null,
};

let draggedPage = null;
let sheetMenu = null; // Menü „Seite ▾“ (Seitenmodus, Drucken, Exportieren), unten angelegt

const view = new PageView($('#blatt'), {
  onDirty: () => { updateSaveState(); sheetMenu?.refresh(); },
  onModeChange: (m) => showMode(m),
  onAttachmentOpen: (resId, name) => openAttachment(resId, name),
  onAttachmentSaveAs: (resId, name) => saveAttachmentAs(resId, name),
  onAttachmentMenu: (resId, name, x, y) => openContextMenu(x, y, [
    { label: 'Öffnen', click: () => openAttachment(resId, name) },
    { label: 'Speichern unter …', click: () => saveAttachmentAs(resId, name) },
  ]),
  onMenu: (x, y, items) => openContextMenu(x, y, items),
  onStatus: (text, opts) => status(text, opts),
  onConfirm: (text, ja) => frage(text, ja),
  onChoose: (text, optionen) => wahl(text, optionen),
  onZoomChange: () => updateZoomUi(),
});

function updateZoomUi() {
  const btn = $('#zoom-anzeige');
  if (!btn) return;
  const hasPage = !!state.page && !!view.page;
  btn.classList.toggle('versteckt', !hasPage);
  if (!hasPage) return;
  const z = view.getZoom();
  const pct = formatZoomPercent(z);
  btn.textContent = pct;
  btn.classList.toggle('geaendert', Math.abs(z - 1) >= 0.005);
  btn.title = `Zoom: ${pct} · Klicken für 100 % (Strg+0, Strg+Mausrad, Strg++/−)`;
}

// ---------- Status ----------
let statusTimer = null;
function status(text, { error = false, sticky = false } = {}) {
  const s = $('#status');
  s.textContent = text;
  s.title = text;
  s.classList.toggle('fehler', error);
  clearTimeout(statusTimer);
  if (!sticky && text) statusTimer = setTimeout(() => { s.textContent = ''; s.classList.remove('fehler'); }, 5000);
}

function fehler(e, was) {
  console.error(was, e);
  if (e.code === 'LOGIN_REQUIRED') { status('Bitte anmelden', { error: true, sticky: true }); openAccount(); return; }
  if (e.code === 'OFFLINE') {
    state.offline = true;
    renderPages();
    status('Offline – zeige gespeicherte Daten', { error: true, sticky: true });
    return;
  }
  status(`${was}: ${e.message}`, { error: true, sticky: true });
}

function updateSaveState() {
  const dirty = view.isDirty();
  $('#speichern').disabled = !dirty || state.saving || view.readOnly;
  const canEdit = !!state.page && !view.readOnly && !state.saving;
  document.querySelectorAll('#medien-werkzeuge button, #text-werkzeuge [data-fmt="code"], #code-menue-knopf').forEach((b) => { b.disabled = !canEdit; });
  const dirtyId = dirty && state.page ? state.page.id : null;
  if (dirtyId !== state.lastDirtyReported) {
    state.lastDirtyReported = dirtyId;
    k.sync.setDirtyPage(dirtyId).catch(() => {});
  }
  if (dirty && !state.saving) {
    status('Ungespeicherte Änderungen', { sticky: true });
    scheduleAutosave();
  } else if (!dirty) {
    clearTimeout(autosaveTimer);
    if ($('#status').textContent === 'Ungespeicherte Änderungen') status('');
  }
}

function renderSyncStatus(p) {
  const elStatus = $('#sync-status');
  const btn = $('#sync');
  const running = !!p?.running;
  btn.classList.toggle('laeuft', running);
  if (!running) {
    elStatus.textContent = '';
    elStatus.title = '';
    elStatus.classList.add('versteckt');
    return;
  }
  let text = 'Synchronisiere …';
  if (p.phase === 'content' && p.total > 0) text = `Synchronisiere ${p.done}/${p.total}`;
  else if (p.phase === 'pages' && p.total > 0) text = `Synchronisiere Abschnitte ${p.done}/${p.total}`;
  elStatus.textContent = text;
  elStatus.title = text;
  elStatus.classList.remove('versteckt');
}

function updateQueueBadge(count) {
  const btn = $('#warteschlange');
  $('#warteschlange-anzahl').textContent = String(count);
  btn.classList.toggle('versteckt', count <= 0);
  btn.title = count === 1
    ? '1 Seite wartet auf Übertragung – klicken zum Senden'
    : `${count} Seiten warten auf Übertragung – klicken zum Senden`;
}

// ---------- Kontextmenü ----------
function closeContextMenu() {
  const m = $('#kontext-menue');
  m.classList.add('versteckt');
  m.replaceChildren();
}

function openContextMenu(x, y, items) {
  const m = $('#kontext-menue');
  m.replaceChildren();
  for (const item of items) {
    if (item.separator) { m.append(el('hr')); continue; }
    const btn = el('button', {
      type: 'button',
      class: item.class || '',
      text: item.label,
      onclick: () => { closeContextMenu(); item.click(); },
    });
    if (item.disabled) btn.disabled = true;
    m.append(btn);
  }
  m.classList.remove('versteckt');
  const rect = m.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  m.style.left = `${Math.max(4, left)}px`;
  m.style.top = `${Math.max(4, top)}px`;
}

document.addEventListener('click', (e) => {
  if (!e.target.closest?.('#kontext-menue')) closeContextMenu();
  if (!e.target.closest?.('.suche-box')) hideSearchResults();
  if (!e.target.closest?.('.formen-box')) setShapesMenuOpen(false);
  if (!e.target.closest?.('.radierer-box')) setEraserMenuOpen(false);
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest?.('.formen-box')) setShapesMenuOpen(false);
  if (!e.target.closest?.('.radierer-box')) setEraserMenuOpen(false);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeContextMenu();
    hideSearchResults();
    if (isShapesMenuOpen()) {
      setShapesMenuOpen(false);
      e.stopImmediatePropagation?.();
    }
    if (isEraserMenuOpen()) {
      setEraserMenuOpen(false);
      e.stopImmediatePropagation?.();
    }
  }
});

// ---------- Fragen & Zielauswahl ----------
function frage(text, ja = 'OK') {
  const d = $('#frage');
  $('#frage-text').textContent = text;
  $('#frage-ja').textContent = ja;
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ja'), { once: true }));
}

/** Frage mit mehreren Antworten (z. B. Ersetzen/Anhängen); liefert den gewählten Wert oder null bei Abbruch. */
function wahl(text, optionen) {
  const d = $('#frage');
  const ja = $('#frage-ja');
  $('#frage-text').textContent = text;
  ja.hidden = true;
  const extra = optionen.map((o) => el('button', { value: `wahl:${o.value}`, class: o.primaer ? 'primaer' : '', text: o.label }));
  ja.parentElement.append(...extra);
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => {
    for (const b of extra) b.remove();
    ja.hidden = false;
    res(d.returnValue.startsWith('wahl:') ? d.returnValue.slice(5) : null);
  }, { once: true }));
}

function chooseTargetSection(titleText, confirmLabel, { excludeSectionId = null } = {}) {
  const d = $('#ziel-dialog');
  $('#ziel-titel').textContent = titleText;
  const okBtn = $('#ziel-ok');
  okBtn.textContent = confirmLabel;
  okBtn.disabled = true;
  const treeEl = $('#ziel-baum');
  treeEl.replaceChildren();

  let selected = null;
  const secBtn = (s, notebookId) => {
    const isSelf = s.id === excludeSectionId;
    const btn = el('button', {
      type: 'button',
      class: 'ziel-abschnitt',
      text: isSelf ? `${s.name} (aktuell)` : s.name,
      onclick: () => {
        selected = { id: s.id, name: s.name, notebookId };
        treeEl.querySelectorAll('.ziel-abschnitt').forEach((b) => b.classList.toggle('aktiv', b === btn));
        okBtn.disabled = false;
      },
      ondblclick: () => {
        if (isSelf) return;
        selected = { id: s.id, name: s.name, notebookId };
        d.close('ok');
      },
    });
    if (isSelf) btn.disabled = true;
    return btn;
  };
  const renderGroup = (g, notebookId) => el('div', { class: 'ziel-gruppe' },
    el('div', { class: 'ziel-untergruppe', text: g.name }),
    ...g.sections.map((s) => secBtn(s, notebookId)),
    ...g.groups.map((x) => renderGroup(x, notebookId)));

  for (const nb of visibleNotebooks()) {
    treeEl.append(
      el('div', { class: 'ziel-buch', text: nb.name }),
      el('div', { class: 'ziel-gruppe' },
        ...nb.sections.map((s) => secBtn(s, nb.id)),
        ...nb.groups.map((g) => renderGroup(g, nb.id))),
    );
  }

  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok' ? selected : null), { once: true }));
}

// ---------- Baum ----------
const visibleNotebooks = () => state.tree.filter((nb) => !state.closedNotebooks.has(nb.id));
const closedNotebooks = () => state.tree.filter((nb) => state.closedNotebooks.has(nb.id));

async function closeNotebook(nb) {
  if (state.section?.notebookId === nb.id) {
    if (!(await leavePage())) return;
    state.section = null;
    state.pages = [];
    state.page = null;
    state.freshPageId = null;
    view.clear();
    updateSaveState();
    updateZoomUi();
    renderPages();
    paperMenu.refresh();
    sheetMenu.refresh();
  }
  state.closedNotebooks.add(nb.id);
  await k.config.set({ closedNotebooks: [...state.closedNotebooks] });
  renderTree();
  status(`Notizbuch „${nb.name}“ geschlossen`);
}

async function reopenNotebook(nbId) {
  state.closedNotebooks.delete(nbId);
  await k.config.set({ closedNotebooks: [...state.closedNotebooks] });
  renderTree();
}

async function reopenAllNotebooks() {
  state.closedNotebooks.clear();
  await k.config.set({ closedNotebooks: [] });
  renderTree();
}

function findSectionInTree(sectionId) {
  const walk = (node, nb) => {
    for (const s of node.sections || []) {
      if (s.id === sectionId) return { id: s.id, name: s.name, notebookId: nb.id, notebookName: nb.name };
    }
    for (const g of node.groups || []) {
      const hit = walk(g, nb);
      if (hit) return hit;
    }
    return null;
  };
  for (const nb of visibleNotebooks()) {
    const hit = walk(nb, nb);
    if (hit) return hit;
  }
  return null;
}

function renderTree() {
  const nav = $('#baum');
  const prevOpen = new Set(
    [...nav.querySelectorAll('details.buch[open]')].map((d) => d.dataset.notebookId).filter(Boolean),
  );
  nav.replaceChildren();
  if (!state.tree.length) {
    nav.append(el('div', { class: 'hinweis', text: 'Keine Notizbücher gefunden.' }));
    return;
  }
  const visible = visibleNotebooks();
  const closed = closedNotebooks();
  const sectionBtn = (s, notebookId) => el('button', {
    class: `abschnitt${state.section?.id === s.id ? ' aktiv' : ''}`,
    text: s.name,
    title: s.name,
    'data-id': s.id,
    onclick: () => openSection({ id: s.id, name: s.name, notebookId }),
    oncontextmenu: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, [
        { label: 'Exportieren …', click: () => openScopeExport({ kind: 'section', id: s.id, name: s.name }) },
      ]);
    },
    ondragover: (e) => {
      if (!draggedPage || state.offline || s.id === state.section?.id) return;
      e.preventDefault();
      e.currentTarget.classList.add('drop-ziel');
    },
    ondragleave: (e) => e.currentTarget.classList.remove('drop-ziel'),
    ondrop: (e) => {
      e.currentTarget.classList.remove('drop-ziel');
      if (!draggedPage || state.offline || s.id === state.section?.id) return;
      e.preventDefault();
      const page = draggedPage;
      draggedPage = null;
      performMoveOrCopy(page, { id: s.id, name: s.name, notebookId }, 'move');
    },
  });
  const group = (g, notebookId) => el('details', { open: '' },
    el('summary', {
      text: g.name,
      oncontextmenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        openContextMenu(e.clientX, e.clientY, [
          { label: 'Exportieren …', click: () => openScopeExport({ kind: 'group', id: g.id, name: g.name }) },
        ]);
      },
    }),
    el('div', { class: 'inner' },
      ...g.sections.map((s) => sectionBtn(s, notebookId)),
      ...g.groups.map((x) => group(x, notebookId))));

  if (!visible.length) {
    nav.append(el('div', { class: 'hinweis', text: 'Alle Notizbücher geschlossen.' }));
  } else {
    for (const nb of visible) {
      const open = prevOpen.has(nb.id) || state.section?.notebookId === nb.id || visible.length === 1;
      const closeBtn = el('button', {
        type: 'button',
        class: 'buch-schliessen',
        title: 'Notizbuch schließen',
        'aria-label': `${nb.name} schließen`,
        text: '×',
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          closeNotebook(nb);
        },
      });
      const summary = el('summary', {
        title: nb.shared ? `${nb.name} (geteilt)` : nb.name,
        oncontextmenu: (e) => {
          e.preventDefault();
          e.stopPropagation();
          openContextMenu(e.clientX, e.clientY, [
            { label: 'Exportieren …', click: () => openScopeExport({ kind: 'notebook', id: nb.id, name: nb.name }) },
            { separator: true },
            { label: 'Notizbuch schließen', click: () => closeNotebook(nb) },
          ]);
        },
      },
      el('span', { class: 'punkt', style: nb.color ? `--c:${nb.color}` : '' }),
      el('span', { class: 'buch-name', text: nb.name }),
      closeBtn);
      const d = el('details', { class: 'buch', 'data-notebook-id': nb.id },
        summary,
        el('div', { class: 'inner' },
          ...nb.sections.map((s) => sectionBtn(s, nb.id)),
          ...nb.groups.map((g) => group(g, nb.id))));
      if (open) d.open = true;
      nav.append(d);
    }
  }

  if (closed.length) {
    const openBtn = el('button', {
      type: 'button',
      class: 'notizbuch-oeffnen',
      text: 'Notizbuch öffnen …',
      onclick: (e) => {
        e.stopPropagation();
        const r = openBtn.getBoundingClientRect();
        const items = closed.map((nb) => ({ label: nb.name, click: () => reopenNotebook(nb.id) }));
        if (closed.length > 1) {
          items.push({ separator: true }, { label: 'Alle öffnen', click: () => reopenAllNotebooks() });
        }
        openContextMenu(r.left, r.bottom + 4, items);
      },
    });
    nav.append(openBtn);
  }
}

async function loadTree(refresh = false) {
  try {
    const prevJson = JSON.stringify(state.tree);
    const r = await k.onenote.tree({ refresh });
    state.tree = r.data;
    state.offline = !!r.offline;
    if (!refresh || JSON.stringify(r.data) !== prevJson) renderTree();
    renderPages();
    if (r.fromCache && !refresh && !r.offline) loadTree(true); // im Hintergrund auffrischen
    else if (r.offline) status('Offline – zeige gespeicherte Daten', { error: true, sticky: true });
  } catch (e) { fehler(e, 'Notizbücher laden'); }
}

// ---------- Seitenliste ----------
function renderPages() {
  const ul = $('#seiten');
  const f = $('#seiten-filter').value.trim().toLowerCase();
  ul.replaceChildren();
  for (const p of state.pages) {
    if (f && !(p.title || '').toLowerCase().includes(f)) continue;
    const d = p.modified ? new Date(p.modified).toLocaleDateString('de-DE') : '';
    const queued = state.queuedIds.has(p.id);
    const titleText = queued ? `⏳ ${p.title || 'Ohne Titel'}` : (p.title || 'Ohne Titel');
    ul.append(el('li', { class: `ebene-${Math.min(p.level || 0, 2)}` },
      el('button', {
        class: state.page?.id === p.id ? 'aktiv' : '',
        title: p.title || 'Ohne Titel',
        draggable: state.offline ? 'false' : 'true',
        onclick: () => openPage(p),
        ondragstart: (e) => {
          if (state.offline) { e.preventDefault(); return; }
          draggedPage = p;
          e.dataTransfer?.setData('text/plain', p.id);
        },
        ondragend: () => { draggedPage = null; },
        oncontextmenu: (e) => {
          e.preventDefault();
          openContextMenu(e.clientX, e.clientY, [
            { label: 'Verschieben nach …', disabled: state.offline, click: () => moveOrCopyPage(p, 'move') },
            { label: 'Kopieren nach …', disabled: state.offline, click: () => moveOrCopyPage(p, 'copy') },
            { separator: true },
            { label: 'Löschen', class: 'gefahr-punkt', disabled: state.offline, click: () => deletePage(p) },
          ]);
        },
      }, el('span', { class: 't', text: titleText }), el('span', { class: 'd', text: d }))));
  }
  $('#neue-seite').disabled = !state.section || state.offline;
}

async function openSection(section, refresh = false) {
  if (!(await leavePage())) return;
  state.section = section;
  state.page = null;
  state.freshPageId = null;
  view.clear();
  updateSaveState();
  updateZoomUi();
  k.sync.setFocus({ notebookId: section.notebookId || null, sectionId: section.id, pageId: null }).catch(() => {});
  document.querySelectorAll('.abschnitt').forEach((b) => b.classList.toggle('aktiv', b.dataset.id === section.id));
  $('#seiten').replaceChildren(el('li', { class: 'hinweis', text: 'Lade …' }));
  try {
    const r = await k.onenote.pages(section.id, { refresh });
    if (state.section?.id !== section.id) return;
    state.pages = r.data;
    state.offline = !!r.offline;
    renderPages();
    if (r.fromCache && !refresh && !r.offline) {
      k.onenote.pages(section.id, { refresh: true }).then((r2) => {
        if (state.section?.id !== section.id) return;
        const wasOffline = state.offline;
        state.offline = !!r2.offline;
        if (JSON.stringify(r2.data) !== JSON.stringify(state.pages) || wasOffline !== state.offline) {
          state.pages = r2.data;
          renderPages();
        }
      }).catch(() => {});
    }
  } catch (e) { fehler(e, 'Seiten laden'); }
}

// ---------- Seite ----------
let openToken = 0;
async function openPage(p, { keepScroll = false, quiet = false, refresh = false, fromSyncUpdate = false, confirmedFresh = false } = {}) {
  if (state.page?.id !== p.id && !(await leavePage())) return;
  const token = ++openToken;
  const scroll = keepScroll ? { x: $('#blatt').scrollLeft, y: $('#blatt').scrollTop } : null;
  if (state.page?.id !== p.id || refresh) state.freshPageId = null;
  state.page = p;
  renderPages();
  if (!quiet) status('Lade Seite …', { sticky: true });
  try {
    const [r, localInk] = await Promise.all([k.onenote.page(p.id, { refresh }), k.ink.load(p.id).catch(() => ({ groups: {} }))]);
    if (token !== openToken) return;
    // Strichdaten aus dem Seitenanhang kladde-ink.json (z. B. von einem anderen Gerät) haben Vorrang vor dem
    // lokalen Zwischenspeicher – außer bei offline vorgemerkten Änderungen oder wenn der Seiten-Cache älter als
    // der zuletzt lokal gespeicherte/übertragene Stand ist (z. B. Offline-Fallback nach reinem Papier-/Layout-PATCH)
    let ink = localInk;
    let cacheStale = false;
    if (!r.queued) {
      cacheStale = isCacheStaleForLocal({ localInk, stale: r.stale, cachedAt: r.cachedAt });
      const htmlForInk = r.baseHtml || r.data?.html || '';
      const remote = cacheStale ? null : await loadRemoteInk(htmlForInk);
      if (token !== openToken) return;
      if (remote) ink = mergeInkSources({ remoteInk: remote, localInk, pageHtml: r.data?.html || '', cacheStale });
      // Papier: Anhang kladde-ink.json ist maßgeblich; fehlt er, wurde das Papier anderswo entfernt
      const attachmentFound = findInkAttachment(htmlForInk).found;
      const paper = resolvePaper({ remoteInk: remote, attachmentFound, localInk, cacheStale });
      if (!samePaper(paper, ink?.paper)) ink = { ...ink, paper };
      // Seitenmodus: gleiche Regeln wie das Papier
      const layout = resolveLayout({ remoteInk: remote, attachmentFound, localInk, cacheStale });
      if (!sameLayout(layout, ink?.layout)) ink = { ...ink, layout };
      if (!cacheStale && (remote || !samePaper(paper, localInk?.paper) || !sameLayout(layout, localInk?.layout))) {
        const { savedAt: _ignoredSavedAt, ...inkToCache } = ink || {};
        k.ink.save(p.id, inkToCache).catch(() => {});
      }
    }
    if (r.offline) state.offline = true;
    view.show(p, r.data, ink, {
      readOnly: false,
      baseHtml: r.baseHtml || null,
      baseInk: r.baseInk || null,
      modified: r.modified || p.modified || '',
      queued: !!r.queued,
      cacheStale,
    });
    if (scroll) { $('#blatt').scrollLeft = scroll.x; $('#blatt').scrollTop = scroll.y; }
    if (r.queued) status('Offline gespeichert – wird übertragen, sobald online', { sticky: true });
    else if (r.offline) status('Offline – Änderungen werden lokal vorgemerkt', { sticky: true });
    else if (!quiet) status('');
    renderPages();
    updateSaveState();
    updateZoomUi();
    paperMenu.refresh();
    sheetMenu.refresh();

    const loadState = resolveFreshnessAfterLoad({
      pageId: p.id,
      response: r,
      confirmedFresh: refresh || confirmedFresh,
    });
    state.freshPageId = loadState.freshPageId;

    if (loadState.checkInBackground && !fromSyncUpdate) {
      k.onenote.page(p.id, { refresh: true, ifModified: true }).then((r2) => {
        if (token !== openToken || state.page?.id !== p.id) return;
        const decision = decideBackgroundRefresh({
          response: r2,
          baseModified: view.baseModified,
          isDirty: view.isDirty(),
          isSaving: state.saving,
        });
        if (decision.action === 'offline') {
          state.offline = true;
          renderPages();
          return;
        }
        if (decision.action === 'confirm') {
          state.freshPageId = p.id;
          return;
        }
        if (decision.action === 'reload') {
          const caret = view.caretState();
          openPage(p, { keepScroll: true, quiet: true, fromSyncUpdate: true, confirmedFresh: true }).then(() => {
            if (token === openToken && state.page?.id === p.id) view.restoreCaret(caret);
          }).catch(() => {});
        }
      }).catch(() => {});
    }
  } catch (e) { fehler(e, 'Seite laden'); }
}

async function leavePage() {
  if (!view.isDirty()) return true;
  const ok = await save();
  if (ok) return true;
  return frage('Die Änderungen konnten nicht gespeichert werden. Seite trotzdem verlassen und Änderungen verwerfen?', 'Verwerfen');
}

let autosaveTimer = null;
let autosaveSeconds = 4;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (!autosaveSeconds) return;
  const sekunden = view.mode === 'pen' ? Math.max(autosaveSeconds, 8) : autosaveSeconds;
  autosaveTimer = setTimeout(() => { if (view.isDirty() && !state.saving) save(); }, sekunden * 1000);
}

async function enqueueOfflineSave(page, res) {
  const newTitle = view.titleInput.value.trim();
  const qRes = await k.queue.save({
    pageId: page.id,
    sectionId: state.section?.id || page.sectionId || '',
    title: newTitle,
    baseModified: res.baseModified,
    baseHtml: res.baseHtml,
    currentHtml: res.currentHtml,
    baseInk: res.baseInk,
    inkAfter: res.inkAfter,
    inkCommands: res.inkCommands,
  }, res.binaries);
  state.queuedIds.add(page.id);
  updateQueueBadge(qRes.count);
  view.applyOfflineSaved(res.inkCommands.length > 0);
  if (newTitle !== page.title) page.title = newTitle;
  renderPages();
  status('Offline gespeichert – wird übertragen, sobald online', { sticky: true });
}

async function save() {
  if (!state.page || !view.isDirty() || view.readOnly) return true;
  if (state.saving) return false;
  state.saving = true;
  view.saving = true; // Tippen während des Speicherns sperren (IDs ändern sich danach)
  clearTimeout(autosaveTimer);
  $('#speichern').disabled = true;
  status('Speichert …', { sticky: true });
  const page = state.page;
  let res;
  try {
    res = await view.buildSave();
    const plan = await planSaveBeforePatch({
      pageId: page.id,
      freshPageId: state.freshPageId,
      baseModified: res.baseModified,
      isOffline: state.offline,
      isNavigatorOnline: navigator.onLine,
      verifyFresh: (id) => k.onenote.page(id, { refresh: true, ifModified: true }),
    });
    if (plan.action === 'offline') {
      state.offline = true;
      await enqueueOfflineSave(page, res);
      return true;
    }
    if (plan.action === 'conflict') {
      await enqueueOfflineSave(page, res);
      state.saving = false;
      view.saving = false;
      await syncQueue();
      return true;
    }
    state.freshPageId = plan.freshPageId;
    if (res.commands.length) await k.onenote.patch(page.id, res.commands, res.binaries);
    const inkToSave = res.commands.length ? { ...res.inkAfter, savedAt: Date.now() } : res.inkAfter;
    await k.ink.save(page.id, inkToSave);
    const newTitle = view.titleInput.value.trim();
    if (newTitle !== page.title) {
      page.title = newTitle;
      renderPages();
    }
    status('Gespeichert');
    if (state.page?.id === page.id) {
      if (res.textChanged) {
        // Text geändert → neu laden (neue IDs von OneNote), Cursor und Scrollposition behalten
        const caret = view.caretState();
        state.saving = false;
        view.saving = false;
        await openPage(page, { keepScroll: true, quiet: true, refresh: true });
        view.restoreCaret(caret);
      } else {
        view.applyInkSaved(res.inkAfter, res.savedIds);
      }
    }
    return true;
  } catch (e) {
    if (e.code === 'OFFLINE' && res) {
      state.offline = true;
      await enqueueOfflineSave(page, res);
      return true;
    }
    fehler(e, 'Speichern');
    return false;
  } finally {
    state.saving = false;
    view.saving = false;
    updateSaveState();
  }
}

// ---------- Offline-Warteschlange übertragen ----------
function formatConflictTitleLocal(title) {
  const clean = String(title || '').trim() || 'Ohne Titel';
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const datum = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${clean} (Offline-Kopie ${datum})`;
}

async function syncQueue() {
  if (state.syncingQueue) return;
  state.syncingQueue = true;
  try {
    const items = await k.queue.list();
    state.queuedIds = new Set(items.map((i) => i.pageId));
    updateQueueBadge(items.length);
    renderPages();
    if (!items.length || !navigator.onLine) return;

    let syncedCount = 0;
    const conflicts = [];
    for (const item of items) {
      if (state.page?.id === item.pageId && view.isDirty()) continue;
      const textCommands = diffHtmlDocuments(item.baseHtml, item.currentHtml);
      let res;
      try {
        res = await k.queue.commitPatch(item.pageId, textCommands);
      } catch (e) {
        if (e.code === 'OFFLINE') {
          state.offline = true;
          renderPages();
          break;
        }
        console.error('Übertragen fehlgeschlagen', e);
        status(`Übertragung fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
        continue;
      }

      if (res?.conflict) {
        const copyTitle = formatConflictTitleLocal(item.title);
        const { copyHtml, binaries } = await buildConflictCopyPayload(item.currentHtml, item.inkAfter, copyTitle);
        await k.queue.commitConflictCopy(item.pageId, item.sectionId, copyTitle, copyHtml, binaries, item.inkAfter);
        conflicts.push(copyTitle);
        if (state.section?.id === item.sectionId) {
          const rPages = await k.onenote.pages(item.sectionId, { refresh: true }).catch(() => null);
          if (rPages && state.section?.id === item.sectionId) {
            state.pages = rPages.data;
            renderPages();
          }
        }
        if (state.page?.id === item.pageId) {
          const freshMeta = state.pages.find((p) => p.id === item.pageId) || state.page;
          await openPage(freshMeta, { quiet: true, refresh: true });
        }
      } else if (res?.synced) {
        syncedCount++;
        state.offline = false;
        if (state.section?.id === item.sectionId) {
          const rPages = await k.onenote.pages(item.sectionId, { refresh: true }).catch(() => null);
          if (rPages && state.section?.id === item.sectionId) state.pages = rPages.data;
        }
        if (state.page?.id === item.pageId) {
          const caret = view.caretState();
          await openPage(state.page, { keepScroll: true, quiet: true, refresh: true });
          view.restoreCaret(caret);
        }
      }
    }

    const after = await k.queue.list();
    state.queuedIds = new Set(after.map((i) => i.pageId));
    updateQueueBadge(after.length);
    renderPages();
    if (conflicts.length) {
      status(`Konflikt – Offline-Kopie angelegt: „${conflicts[0]}“`, { error: true, sticky: true });
    } else if (syncedCount > 0) {
      status(`${syncedCount} Offline-${syncedCount === 1 ? 'Änderung' : 'Änderungen'} übertragen`);
    }
  } finally {
    state.syncingQueue = false;
  }
}

// ---------- Seiten anlegen, löschen, verschieben, kopieren ----------
async function newPage() {
  if (!state.section || state.offline || !(await leavePage())) return;
  try {
    status('Lege Seite an …', { sticky: true });
    const p = await k.onenote.createPage(state.section.id, 'Neue Seite');
    state.pages.push(p);
    renderPages();
    await openPage(p);
    // Standard-Papier für neue Seiten (wird mit dem nächsten Speichern als Anhang übertragen)
    const defPaper = paperMenu.defaultPaper();
    if (defPaper && state.page?.id === p.id) { view.setPaper(defPaper); paperMenu.refresh(); }
    const defLayout = sheetMenu.defaultLayout();
    if (defLayout && state.page?.id === p.id) { view.setLayout(defLayout); sheetMenu.refresh(); }
    view.titleInput.select();
  } catch (e) { fehler(e, 'Neue Seite'); }
}

async function deletePage(p) {
  if (state.offline) return;
  if (!(await frage(`Seite „${p.title || 'Ohne Titel'}“ endgültig löschen? Sie landet nicht im Papierkorb von Kladde.`, 'Löschen'))) return;
  try {
    await k.onenote.deletePage(p.id);
    state.pages = state.pages.filter((x) => x.id !== p.id);
    state.queuedIds.delete(p.id);
    if (state.page?.id === p.id) { state.page = null; state.freshPageId = null; view.clear(); updateSaveState(); updateZoomUi(); paperMenu.refresh(); sheetMenu.refresh(); }
    renderPages();
    status('Seite gelöscht');
  } catch (e) { fehler(e, 'Löschen'); }
}

async function moveOrCopyPage(p, mode) {
  if (state.offline) return;
  if (state.page?.id === p.id && !(await leavePage())) return;
  const target = await chooseTargetSection(
    mode === 'move' ? `„${p.title || 'Ohne Titel'}“ verschieben nach …` : `„${p.title || 'Ohne Titel'}“ kopieren nach …`,
    mode === 'move' ? 'Verschieben' : 'Kopieren',
    { excludeSectionId: mode === 'move' ? state.section?.id : null },
  );
  if (!target) return;
  await performMoveOrCopy(p, target, mode);
}

async function performMoveOrCopy(p, target, mode) {
  if (state.offline) return;
  if (state.page?.id === p.id && !(await leavePage())) return;
  try {
    status(mode === 'move' ? 'Verschiebe Seite …' : 'Kopiere Seite …', { sticky: true });
    if (mode === 'move') {
      await k.onenote.movePage(p.id, target.id);
      state.pages = state.pages.filter((x) => x.id !== p.id);
      state.queuedIds.delete(p.id);
      if (state.page?.id === p.id) { state.page = null; state.freshPageId = null; view.clear(); updateZoomUi(); }
      renderPages();
      status(`Seite nach „${target.name}“ verschoben`);
    } else {
      await k.onenote.copyPage(p.id, target.id);
      if (state.section?.id === target.id) {
        const r = await k.onenote.pages(target.id, { refresh: true });
        state.pages = r.data;
        renderPages();
      }
      status(`Seite nach „${target.name}“ kopiert`);
    }
  } catch (e) { fehler(e, mode === 'move' ? 'Verschieben' : 'Kopieren'); }
}

// ---------- Anhänge ----------
async function openAttachment(resId, name) {
  try {
    status(`Lade Anhang „${name}“ …`, { sticky: true });
    const res = await k.attachment.open(resId, name);
    if (res.openError) status(`Gespeichert unter ${res.path} (${res.openError})`);
    else status(`Anhang geöffnet: ${res.name}`);
  } catch (e) { fehler(e, 'Anhang öffnen'); }
}

async function saveAttachmentAs(resId, name) {
  try {
    const res = await k.attachment.saveAs(resId, name);
    if (res.saved) status(`Anhang gespeichert: ${res.name}`);
  } catch (e) { fehler(e, 'Anhang speichern'); }
}

// ---------- Volltextsuche ----------
let searchTimer = null;
let searchSeq = 0;

function hideSearchResults() {
  $('#suche-ergebnisse').classList.add('versteckt');
}

function renderSnippetNodes(snippet) {
  const frag = document.createDocumentFragment();
  if (!snippet) return frag;
  if (snippet.before) frag.append(document.createTextNode(snippet.before));
  if (snippet.match) frag.append(el('mark', { text: snippet.match }));
  if (snippet.after) frag.append(document.createTextNode(snippet.after));
  return frag;
}

function renderSearchResults(results, query) {
  const box = $('#suche-ergebnisse');
  box.replaceChildren();
  if (!results.length) {
    box.append(el('div', { class: 'suche-leer', text: 'Keine Treffer gefunden.' }));
    box.classList.remove('versteckt');
    return;
  }
  for (const r of results) {
    const pfad = [r.notebookName, r.sectionName].filter(Boolean).join(' › ');
    const snippetEl = el('span', { class: 'st-text' });
    snippetEl.append(renderSnippetNodes(r.snippet));
    box.append(el('button', {
      type: 'button',
      class: 'suche-treffer',
      role: 'option',
      onclick: () => openSearchResult(r, query),
    },
    el('span', { class: 'st-titel', text: r.title || 'Ohne Titel' }),
    pfad ? el('span', { class: 'st-pfad', text: pfad }) : null,
    (r.snippet?.before || r.snippet?.match || r.snippet?.after) ? snippetEl : null));
  }
  box.classList.remove('versteckt');
}

async function runSearch(query) {
  const q = String(query || '').trim();
  if (!q) { hideSearchResults(); return; }
  const seq = ++searchSeq;
  try {
    const { results } = await k.onenote.search(q);
    if (seq !== searchSeq) return;
    renderSearchResults(results, q);
  } catch (e) {
    if (seq !== searchSeq) return;
    fehler(e, 'Suche');
  }
}

async function openSearchResult(item, query) {
  hideSearchResults();
  if (item.sectionId && state.section?.id !== item.sectionId) {
    const sec = findSectionInTree(item.sectionId) || {
      id: item.sectionId,
      name: item.sectionName || 'Abschnitt',
      notebookId: item.notebookId || '',
    };
    await openSection(sec);
    if (state.section?.id !== item.sectionId) return;
  }
  const pageObj = state.pages.find((p) => p.id === item.pageId) || {
    id: item.pageId,
    title: item.title,
    modified: item.modified || '',
    sectionId: item.sectionId || '',
    level: item.level || 0,
    order: item.order ?? 0,
  };
  await openPage(pageObj);
  view.scrollToMatch(query);
}

$('#suche').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value;
  if (!q.trim()) { hideSearchResults(); return; }
  searchTimer = setTimeout(() => runSearch(q), 200);
});
$('#suche').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(searchTimer);
    runSearch(e.target.value);
  } else if (e.key === 'Escape') {
    hideSearchResults();
    e.target.blur();
  }
});
$('#suche').addEventListener('focus', (e) => {
  if (e.target.value.trim() && $('#suche-ergebnisse').children.length) {
    $('#suche-ergebnisse').classList.remove('versteckt');
  }
});

// ---------- Modus & Werkzeuge ----------
let recognizeShapes = localStorage.getItem('formenErkennen') === '1';
let snapEnabled = localStorage.getItem('einrasten') !== '0';
let currentPenColor = '#1d2a44';

const ERASER_PRESETS = new Map([[6, 'S'], [14, 'M'], [28, 'L']]);
let eraserMode = localStorage.getItem('radiererArt') === 'area' ? 'area' : 'stroke';
const savedEraserSize = Number(localStorage.getItem('radiererGroesse'));
let eraserSize = Number.isFinite(savedEraserSize) && savedEraserSize >= 4 && savedEraserSize <= 48 ? savedEraserSize : 14;

function isShapesMenuOpen() {
  return !$('#formen-menue').classList.contains('versteckt');
}

function setShapesMenuOpen(open) {
  $('#formen-menue').classList.toggle('versteckt', !open);
  $('#formen-knopf').setAttribute('aria-expanded', String(Boolean(open)));
}

function isEraserMenuOpen() {
  return !$('#radierer-menue').classList.contains('versteckt');
}

function setEraserMenuOpen(open) {
  $('#radierer-menue').classList.toggle('versteckt', !open);
  $('#radierer-knopf').setAttribute('aria-expanded', String(Boolean(open)));
}

function updateEraserUi() {
  const btn = $('#radierer-knopf');
  if (eraserMode === 'stroke') {
    btn.textContent = 'Radierer ▾';
  } else {
    const tag = ERASER_PRESETS.get(eraserSize) || `${eraserSize}px`;
    btn.textContent = `Radierer · ${tag} ▾`;
  }
  document.querySelectorAll('#radierer-menue [data-eraser-mode]').forEach((item) => {
    const isStrokeItem = item.dataset.eraserMode === 'stroke';
    const active = isStrokeItem
      ? eraserMode === 'stroke'
      : eraserMode === 'area' && Number(item.dataset.eraserSize) === eraserSize;
    item.classList.toggle('aktiv', active);
    item.setAttribute('aria-checked', String(active));
  });
  $('#radierer-groesse').value = String(eraserSize);
  $('#radierer-groesse-wert').textContent = `${eraserSize} px`;
  view.setTool({ eraserMode, eraserSize });
}
updateEraserUi();

function updateShapeRecognitionBtn() {
  const btn = $('#formen-erkennen');
  btn.classList.toggle('aktiv', recognizeShapes);
  btn.setAttribute('aria-pressed', String(recognizeShapes));
}
updateShapeRecognitionBtn();

function updateSnapBtn() {
  const btn = $('#einrasten');
  if (!btn) return;
  btn.classList.toggle('aktiv', snapEnabled);
  btn.setAttribute('aria-pressed', String(snapEnabled));
}
updateSnapBtn();

function showMode(m) {
  document.querySelectorAll('#modus button').forEach((b) => b.classList.toggle('aktiv', b.dataset.mode === m));
  $('#text-werkzeuge').classList.toggle('versteckt', m !== 'text');
  $('#medien-werkzeuge').classList.toggle('versteckt', m !== 'text');
  $('#stift-werkzeuge').classList.toggle('versteckt', m !== 'pen');
  if (m !== 'pen') {
    setShapesMenuOpen(false);
    setEraserMenuOpen(false);
  }
  view.editInk?.setShapeRecognition(recognizeShapes);
  view.editInk?.setSnapEnabled?.(snapEnabled);
}

document.querySelectorAll('#modus button').forEach((b) => b.addEventListener('click', () => view.setMode(b.dataset.mode)));
document.querySelectorAll('#text-werkzeuge button').forEach((b) => {
  b.addEventListener('mousedown', (e) => e.preventDefault()); // Auswahl im Text behalten
  if (b.dataset.fmt) b.addEventListener('click', () => view.format(b.dataset.fmt, b.dataset.value));
});
// „▾“ neben „Code“: leerer Codeblock oder Code aus Datei (Einfügeposition vor dem Menü merken)
$('#code-menue-knopf').addEventListener('click', (e) => {
  if (!state.page || view.readOnly || state.saving) return;
  e.stopPropagation();
  const target = view.code.captureInsertionTarget();
  const r = e.currentTarget.getBoundingClientRect();
  openContextMenu(r.left, r.bottom + 4, [
    { label: 'Leerer Codeblock (Strg+Umschalt+K)', click: () => view.code.insertCodeBlock({ target }) },
    { label: 'Code aus Datei …', click: () => view.code.insertFromPicker(target) },
    { separator: true },
    { label: `${view.code.pasteDetection ? '✓' : '  '} Code beim Einfügen erkennen`, click: () => view.code.setPasteDetection(!view.code.pasteDetection) },
  ]);
});

async function pickAndInsert(opts) {
  if (!state.page || view.readOnly || state.saving) return;
  const target = view.media.captureCaretTarget();
  const { plainAttachment = false, ...pickOpts } = opts;
  const files = await k.media.pickFiles(pickOpts);
  if (files?.length) await view.media.insertFiles(files, target, { plainAttachment });
}
for (const [id, opts] of [
  ['#einfuegen-bild', { title: 'Bild einfügen', filters: [{ name: 'Bilder', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }], multiple: true }],
  ['#einfuegen-pdf', { title: 'PDF einfügen', filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }], multiple: true }],
  ['#einfuegen-datei', { title: 'Datei als Anhang einfügen', filters: [{ name: 'Alle Dateien', extensions: ['*'] }], multiple: true, plainAttachment: true }],
  ['#einfuegen-html', { title: 'HTML-Datei einbetten', filters: [{ name: 'HTML-Dateien', extensions: ['html', 'htm', 'xhtml'] }], multiple: true }],
]) {
  const btn = $(id);
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => pickAndInsert(opts));
}

const TOOL_BTN_SELECTOR = '#stift-werkzeuge [data-pen], #stift-werkzeuge [data-marker], #stift-werkzeuge [data-eraser], #stift-werkzeuge [data-lasso], #formen-knopf';
function selectTool(btn, tool) {
  document.querySelectorAll(TOOL_BTN_SELECTOR).forEach((x) => x.classList.toggle('aktiv', x === btn));
  if (tool.kind !== 'shape') {
    document.querySelectorAll('#formen-menue [data-shape]').forEach((x) => x.classList.remove('aktiv'));
    $('#formen-knopf').textContent = 'Formen ▾';
  }
  view.setTool(tool);
}
const width = () => Number($('#breite').value);
document.querySelectorAll('[data-pen]').forEach((b) => b.addEventListener('click', () => {
  currentPenColor = b.dataset.pen;
  if (view.hasSelection()) view.recolorSelection(b.dataset.pen);
  selectTool(b, { kind: 'pen', color: b.dataset.pen, width: width() });
}));
document.querySelectorAll('[data-marker]').forEach((b) => b.addEventListener('click', () => selectTool(b, { kind: 'highlighter', color: b.dataset.marker, width: width() * 5 })));
$('[data-eraser]').addEventListener('click', (e) => {
  e.stopPropagation();
  const willOpen = !isEraserMenuOpen();
  setShapesMenuOpen(false);
  selectTool(e.currentTarget, { kind: 'eraser', eraserMode, eraserSize });
  setEraserMenuOpen(willOpen);
});
document.querySelectorAll('#radierer-menue [data-eraser-mode]').forEach((b) => b.addEventListener('click', () => {
  eraserMode = b.dataset.eraserMode === 'area' ? 'area' : 'stroke';
  if (eraserMode === 'area' && b.dataset.eraserSize) {
    eraserSize = Number(b.dataset.eraserSize);
    localStorage.setItem('radiererGroesse', String(eraserSize));
  }
  localStorage.setItem('radiererArt', eraserMode);
  updateEraserUi();
  selectTool($('[data-eraser]'), { kind: 'eraser', eraserMode, eraserSize });
  setEraserMenuOpen(false);
}));
$('#radierer-groesse').addEventListener('input', (e) => {
  eraserMode = 'area';
  eraserSize = Number(e.target.value);
  localStorage.setItem('radiererArt', eraserMode);
  localStorage.setItem('radiererGroesse', String(eraserSize));
  updateEraserUi();
  selectTool($('[data-eraser]'), { kind: 'eraser', eraserMode, eraserSize });
});
$('[data-lasso]').addEventListener('click', (e) => selectTool(e.currentTarget, { kind: 'lasso' }));
$('#formen-knopf').addEventListener('click', (e) => {
  e.stopPropagation();
  setEraserMenuOpen(false);
  setShapesMenuOpen(!isShapesMenuOpen());
});
/** Formwerkzeug verlassen → normaler Stift in der zuletzt gewählten Farbe */
function backToPen() {
  const btn = document.querySelector(`#stift-werkzeuge [data-pen="${currentPenColor}"]`) || document.querySelector('#stift-werkzeuge [data-pen]');
  selectTool(btn, { kind: 'pen', color: currentPenColor, width: width() });
  $('#formen-knopf').textContent = 'Formen ▾';
}
$('#formen-aus').addEventListener('click', () => { backToPen(); setShapesMenuOpen(false); });
document.querySelectorAll('#formen-menue [data-shape]').forEach((b) => b.addEventListener('click', () => {
  if (view.tool?.kind === 'shape' && view.tool.shape === b.dataset.shape) { backToPen(); setShapesMenuOpen(false); return; }
  $('#formen-knopf').textContent = `${b.querySelector('span')?.textContent || 'Form'} ▾`;
  document.querySelectorAll('#formen-menue [data-shape]').forEach((x) => x.classList.toggle('aktiv', x === b));
  selectTool($('#formen-knopf'), { kind: 'shape', shape: b.dataset.shape, color: currentPenColor, width: width() });
  setShapesMenuOpen(false);
}));
$('#formen-erkennen').addEventListener('click', () => {
  recognizeShapes = !recognizeShapes;
  localStorage.setItem('formenErkennen', recognizeShapes ? '1' : '0');
  updateShapeRecognitionBtn();
  view.editInk?.setShapeRecognition(recognizeShapes);
});
$('#einrasten')?.addEventListener('click', () => {
  snapEnabled = !snapEnabled;
  localStorage.setItem('einrasten', snapEnabled ? '1' : '0');
  updateSnapBtn();
  view.editInk?.setSnapEnabled?.(snapEnabled);
});
$('#breite').addEventListener('change', () => {
  const t = view.tool;
  if (t.kind === 'pen' || t.kind === 'shape') view.setTool({ width: width() });
  if (t.kind === 'highlighter') view.setTool({ width: width() * 5 });
});


for (const b of [$('#undo'), $('#redo')]) b.addEventListener('mousedown', (e) => e.preventDefault());

// Papier (Linien/Kästchen) – Einstellung je Seite, gespeichert im Vektor-Anhang kladde-ink.json
const paperMenu = createPaperMenu({
  button: $('#papier-knopf'),
  menu: $('#papier-menue'),
  getPaper: () => view.getPaper(),
  setPaper: (p) => view.setPaper(p),
  canEdit: () => !!state.page && !!view.page && !view.readOnly,
  storage: localStorage,
});
// Drucken & Exportieren
const output = createOutput({ view, api: k, status, onError: (e, was) => fehler(e, was) });
function openScopeExport(scope) {
  output.openScope(scope, async (chosenScope, format, options) => {
    if (output.isBusy()) return;
    output.setBusy(true);
    try {
      await runBatchExport({
        scope: chosenScope,
        format,
        options,
        tree: state.tree,
        view,
        activePageId: state.page?.id || null,
        api: k,
        status,
        onError: (e, was) => fehler(e, was),
      });
    } finally {
      output.setBusy(false);
    }
  });
}
// Menü „Seite ▾“: Seitenmodus (Blätter im DIN-Format, je Seite im Vektor-Anhang) + Drucken/Exportieren
sheetMenu = createSheetMenu({
  button: $('#blatt-knopf'),
  menu: $('#blatt-menue'),
  view,
  canEdit: () => !!state.page && !!view.page && !view.readOnly,
  hasPage: () => !!state.page && !!view.page,
  onOutput: (kind) => output.open(kind),
  storage: localStorage,
});

$('#undo').addEventListener('click', () => view.undo());
$('#redo').addEventListener('click', () => view.redo());
$('#speichern').addEventListener('click', () => save());
$('#warteschlange').addEventListener('click', () => syncQueue());
$('#sync').addEventListener('click', async () => {
  if (!(await leavePage())) return;
  await syncQueue();
  await loadTree(true);
  if (state.section) await openSection(state.section, true);
  if (state.page) await openPage(state.page, { refresh: true });
  k.sync.run({ manual: true }).catch(() => {});
});
$('#neue-seite').addEventListener('click', () => newPage());
$('#seiten-filter').addEventListener('input', () => renderPages());
$('#konto').addEventListener('click', () => openAccount());
$('#update-anzeige').addEventListener('click', () => openUpdateDialog());
$('#update-release-link').addEventListener('click', (e) => {
  e.preventDefault();
  k.app.openExternal(e.currentTarget.href).catch(() => {});
});
$('#zoom-anzeige').addEventListener('click', () => {
  if (state.page && view.page) view.resetZoom();
});

// Zoom der Seitenansicht per Strg+Mausrad oder Touchpad-Pinch (wheel mit ctrlKey);
// preventDefault mit { passive: false } unterbindet den Chromium-Seitenzoom der gesamten UI.
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (!state.page || !view.page) return;
  if (!$('#blatt').contains(e.target)) return;
  if (!e.deltaY) return;
  view.zoomBy(wheelZoomFactor(e.deltaY, e.deltaMode), {
    clientX: e.clientX,
    clientY: e.clientY,
    deferInk: true,
  });
}, { passive: false });

// Seitenleiste ein-/ausklappen
function setSidebar(collapsed) {
  document.body.classList.toggle('leiste-zu', collapsed);
  $('#seitenleiste').setAttribute('aria-pressed', String(collapsed));
  $('#seitenleiste').title = collapsed ? 'Seitenleiste einblenden (Strg+\\)' : 'Seitenleiste ausblenden (Strg+\\)';
  localStorage.setItem('leisteZu', collapsed ? '1' : '0');
  requestAnimationFrame(() => {
    view._syncZoomLayout?.();
    view.baseInk?.redraw();
    view.editInk?.redraw();
  });
}
$('#seitenleiste').addEventListener('click', () => setSidebar(!document.body.classList.contains('leiste-zu')));
setSidebar(localStorage.getItem('leisteZu') === '1');

// Diagnose: was meldet der Stift? (Start mit KLADDE_STIFT_DIAGNOSE=1)
if (location.hash.includes('stiftdiagnose')) {
  const log = (e) => console.log(`[stift] ${e.type} typ=${e.pointerType} button=${e.button} buttons=${e.buttons} druck=${e.pressure.toFixed(2)} neigung=${e.tiltX}/${e.tiltY}`);
  for (const t of ['pointerdown', 'pointerup']) window.addEventListener(t, log, true);
  let last = 0;
  window.addEventListener('pointermove', (e) => { if (e.buttons !== last) { last = e.buttons; log(e); } }, true);
}

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const inText = e.target.closest?.('input, select, textarea, [contenteditable="true"]');
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); if (state.page && view.page) output.open('print'); }
  else if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newPage(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'k' && view.mode === 'text') {
    e.preventDefault();
    view.format('code');
  }
  else if (mod && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'f')) {
    e.preventDefault();
    $('#suche').focus();
    $('#suche').select();
  }
  else if (e.key === 'F5') { e.preventDefault(); $('#sync').click(); }
  else if (mod && e.key === '\\') { e.preventDefault(); $('#seitenleiste').click(); }
  else if (mod && !e.altKey && (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd')) {
    e.preventDefault();
    if (state.page && view.page) view.setZoom(stepZoom(view.getZoom(), 1));
  }
  else if (mod && !e.altKey && (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract')) {
    e.preventDefault();
    if (state.page && view.page) view.setZoom(stepZoom(view.getZoom(), -1));
  }
  else if (mod && !e.altKey && !e.shiftKey && (e.key === '0' || e.code === 'Numpad0')) {
    e.preventDefault();
    if (state.page && view.page) view.resetZoom();
  }
  else if (mod && e.key === '1' && view.mode === 'text') { e.preventDefault(); view.format('todo'); }
  else if (view.mode === 'pen' && mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) view.redo(); else view.undo(); }
  else if (!inText && !mod && e.key.toLowerCase() === 'p') view.setMode('pen');
  else if (!inText && !mod && e.key.toLowerCase() === 't') view.setMode('text');
  else if (e.key === 'Escape' && view.mode === 'pen' && isShapesMenuOpen()) setShapesMenuOpen(false);
  else if (e.key === 'Escape' && view.mode === 'pen' && isEraserMenuOpen()) setEraserMenuOpen(false);
  else if (e.key === 'Escape' && view.mode === 'pen' && view.tool?.kind === 'shape') backToPen();
  else if (e.key === 'Escape' && view.mode === 'pen') view.setMode('text');
});

window.addEventListener('online', () => {
  state.offline = false;
  syncQueue();
  k.sync.run({ manual: false }).catch(() => {});
});
setInterval(() => {
  if (state.queuedIds.size > 0) syncQueue();
}, 60_000);

window.addEventListener('beforeunload', (e) => {
  if (view.isDirty()) { save(); e.preventDefault(); e.returnValue = ''; }
});

// ---------- Konto & Einrichtung ----------
async function openSetup() {
  const cfg = await k.config.get();
  // Mitgelieferte Registrierung: Feld leer lassen (leer = mitgeliefert, nur private Konten)
  $('#client-id').value = cfg.clientId === cfg.builtinClientId ? '' : cfg.clientId;
  $('#tenant').value = ['common', 'consumers', 'organizations'].includes(cfg.tenant) ? cfg.tenant : 'consumers';
  const d = $('#einrichtung');
  d.returnValue = '';
  d.showModal();
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'ok') return;
    await k.config.set({ clientId: $('#client-id').value, tenant: $('#tenant').value });
    await login();
  }, { once: true });
}

async function login() {
  status('Anmeldung im Browser …', { sticky: true });
  try {
    const acc = await k.auth.login();
    status(`Angemeldet als ${acc.username}`);
    await loadTree(true);
  } catch (e) { fehler(e, 'Anmeldung'); }
}

async function openAccount() {
  const [st, cfg, info, upd] = await Promise.all([
    k.auth.status(),
    k.config.get(),
    k.app.info(),
    k.updater.getState().catch(() => null),
  ]);
  $('#konto-info').textContent = st.signedIn ? `Angemeldet als ${st.account.name} (${st.account.username})` : (st.configured ? 'Nicht angemeldet.' : 'Noch keine Client-ID eingetragen.');
  $('#speicher-info').textContent = st.storageBackend === 'basic_text'
    ? 'Achtung: Kein Schlüsselbund gefunden – die Anmeldung wird nur schwach verschlüsselt gespeichert.'
    : `Anmeldung gespeichert über: ${st.storageBackend}`;
  $('#app-info').textContent = `Kladde ${info.version} · Electron ${info.electron} · Sitzung ${info.platform || '?'} · Darstellung ${info.ozone}`;
  $('#update-info').textContent = formatUpdateSummary(upd);
  $('#x11').checked = cfg.forceX11;
  $('#auto-stift').checked = view.autoPen;
  $('#abmelden-knopf').hidden = !st.signedIn;
  $('#anmelden-knopf').hidden = st.signedIn || !st.configured;
  const d = $('#konto-dialog');
  d.returnValue = '';
  d.showModal();
  d.addEventListener('close', async () => {
    view.autoPen = $('#auto-stift').checked;
    localStorage.setItem('autoPen', view.autoPen ? '1' : '0');
    if ($('#x11').checked !== cfg.forceX11) {
      if (await leavePage()) await k.config.set({ forceX11: $('#x11').checked });
      return;
    }
    if (d.returnValue === 'updates') checkForUpdatesManually();
    if (d.returnValue === 'einrichten') openSetup();
    if (d.returnValue === 'anmelden') login();
    if (d.returnValue === 'abmelden') {
      if (!(await leavePage())) return;
      await k.auth.logout();
      Object.assign(state, { tree: [], section: null, pages: [], page: null, freshPageId: null, queuedIds: new Set(), lastDirtyReported: null });
      updateQueueBadge(0);
      renderSyncStatus({ running: false });
      view.clear();
      updateZoomUi();
      renderTree();
      renderPages();
      status('Abgemeldet');
    }
  }, { once: true });
}

// ---------- Updates ----------
let updateState = null;
let lastUpdatePromptNonce = 0;
let pendingUpdatePopup = false;

function formatBytesMb(bytes) {
  return `${(bytes / (1024 * 1024)).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

function packageKindLabel(cap) {
  const knd = cap?.kind;
  if (knd === 'appimage') return 'AppImage';
  if (knd === 'deb') return 'DEB-Paket';
  if (knd === 'rpm') return 'RPM-Paket';
  if (knd === 'flatpak') return 'Flatpak';
  if (knd === 'unpacked') return 'Entwicklungs-Build';
  return 'Archiv';
}

function formatUpdateSummary(upd) {
  if (!upd) return '';
  const pkg = packageKindLabel(upd.capability);
  if (upd.capability?.kind === 'flatpak') return `Paket: ${pkg} · Updates erfolgen über Flatpak`;
  if (!upd.capability?.supported) return `Paket: ${pkg} · Automatische Updates inaktiv`;
  if (upd.status === 'downloaded') return `Paket: ${pkg} · Update ${upd.availableVersion} bereit zur Installation`;
  if (upd.status === 'downloading') return `Paket: ${pkg} · Lädt Update ${upd.availableVersion} (${Math.round(upd.progress?.percent || 0)} %)`;
  if (upd.status === 'available') return `Paket: ${pkg} · Version ${upd.availableVersion} verfügbar`;
  return `Paket: ${pkg} · Installierte Version: ${upd.currentVersion}`;
}

function renderUpdateBadge(st) {
  const btn = $('#update-anzeige');
  if (!btn || !st) return;
  btn.classList.remove('bereit');
  if (st.status === 'downloading') {
    const pct = Math.round(st.progress?.percent || 0);
    btn.textContent = `⬇ Update ${pct} %`;
    btn.title = `Lade Kladde ${st.availableVersion} herunter (${pct} %)`;
    btn.classList.remove('versteckt');
    return;
  }
  if (st.status === 'downloaded') {
    btn.textContent = st.installOnQuit ? `Update ${st.availableVersion} beim Beenden` : `↻ Neustart für ${st.availableVersion}`;
    btn.title = `Kladde ${st.availableVersion} ist heruntergeladen – klicken für Installationsoptionen`;
    btn.classList.add('bereit');
    btn.classList.remove('versteckt');
    return;
  }
  if (st.status === 'available') {
    btn.textContent = `Update ${st.availableVersion}`;
    btn.title = `Kladde ${st.availableVersion} ist verfügbar`;
    btn.classList.remove('versteckt');
    return;
  }
  btn.classList.add('versteckt');
}

function makeUpdateBtn(label, { primary = false, danger = false, onClick } = {}) {
  const btn = el('button', { type: 'button', text: label, onclick: onClick });
  if (primary) btn.classList.add('primaer');
  if (danger) btn.classList.add('gefahr');
  return btn;
}

function renderUpdateDialog(st) {
  if (!st) return;
  const d = $('#update-dialog');
  const titleEl = $('#update-titel');
  const msgEl = $('#update-nachricht');
  const verEl = $('#update-version-info');
  const notesBox = $('#update-notes-box');
  const notesEl = $('#update-notes');
  const progBox = $('#update-fortschritt-box');
  const progEl = $('#update-fortschritt');
  const progText = $('#update-fortschritt-text');
  const errBox = $('#update-fehler-box');
  const errDetail = $('#update-fehler-detail');
  const linkRow = $('#update-release-link-zeile');
  const linkEl = $('#update-release-link');
  const hintEl = $('#update-hinweis');
  const btnsEl = $('#update-knoepfe');

  notesBox.hidden = true;
  progBox.hidden = true;
  errBox.hidden = true;
  linkRow.hidden = true;
  hintEl.hidden = true;
  btnsEl.replaceChildren();

  const pkgLabel = packageKindLabel(st.capability);
  verEl.textContent = `Installierte Version: ${st.currentVersion} · Paketformat: ${pkgLabel}`;

  const showNotes = Boolean(st.releaseNotes) && ['available', 'downloading', 'downloaded'].includes(st.status);
  if (showNotes) {
    notesEl.textContent = st.releaseNotes;
    notesBox.hidden = false;
  }

  const releaseUrl = st.error?.releaseUrl || st.releaseUrl || 'https://github.com/Mindstorms123/kladde/releases';
  linkEl.href = releaseUrl;

  if (st.status === 'checking') {
    titleEl.textContent = 'Nach Updates suchen';
    msgEl.textContent = 'Suche auf GitHub nach einer neuen Version von Kladde …';
    progEl.removeAttribute('value');
    progBox.hidden = false;
    progText.textContent = 'Verbindung zu GitHub wird hergestellt …';
    btnsEl.append(makeUpdateBtn('Schließen', { onClick: () => d.close() }));
    return;
  }

  if (st.status === 'up-to-date') {
    titleEl.textContent = 'Kladde ist aktuell';
    msgEl.textContent = `Du verwendest bereits die aktuelle Version (Kladde ${st.currentVersion}).`;
    btnsEl.append(makeUpdateBtn('Schließen', { primary: true, onClick: () => d.close() }));
    return;
  }

  if (st.status === 'unsupported') {
    titleEl.textContent = st.capability?.kind === 'flatpak' ? 'Updates über Flatpak' : 'Automatische Updates nicht verfügbar';
    msgEl.textContent = st.capability?.message || 'In dieser Umgebung ist kein Selbst-Update aktiv.';
    linkRow.hidden = false;
    btnsEl.append(makeUpdateBtn('Schließen', { primary: true, onClick: () => d.close() }));
    return;
  }

  if (st.status === 'available') {
    titleEl.textContent = 'Update verfügbar';
    msgEl.textContent = `Kladde ${st.availableVersion} ist verfügbar (installiert: ${st.currentVersion}).`;
    linkRow.hidden = false;
    if (st.capability?.usesRootPrompt) {
      hintEl.textContent = 'Hinweis: Für DEB-/RPM-Pakete wird bei der Installation eine Administrator-Berechtigung (pkexec) abgefragt.';
      hintEl.hidden = false;
    }
    btnsEl.append(
      makeUpdateBtn('Diese Version überspringen', {
        onClick: () => {
          k.updater.skipVersion(st.availableVersion).catch(() => {});
          d.close();
        },
      }),
      makeUpdateBtn('Später erinnern', {
        onClick: () => {
          k.updater.remindLater().catch(() => {});
          d.close();
        },
      }),
      makeUpdateBtn('Jetzt aktualisieren', {
        primary: true,
        onClick: () => { k.updater.download().catch(() => {}); },
      }),
    );
    return;
  }

  if (st.status === 'downloading') {
    const p = st.progress || { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 };
    const pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
    titleEl.textContent = 'Update wird heruntergeladen';
    msgEl.textContent = `Lade Kladde ${st.availableVersion} herunter …`;
    progEl.value = pct;
    progBox.hidden = false;
    const parts = [`${pct} %`];
    if (p.total > 0) parts.push(`${formatBytesMb(p.transferred)} / ${formatBytesMb(p.total)}`);
    if (p.bytesPerSecond > 0) parts.push(`${formatBytesMb(p.bytesPerSecond)}/s`);
    progText.textContent = parts.join(' · ');
    btnsEl.append(
      makeUpdateBtn('Abbrechen', {
        onClick: () => { k.updater.cancelDownload().catch(() => {}); },
      }),
      makeUpdateBtn('Im Hintergrund laden', {
        onClick: () => d.close(),
      }),
    );
    return;
  }

  if (st.status === 'downloaded') {
    titleEl.textContent = 'Update bereit zur Installation';
    msgEl.textContent = `Kladde ${st.availableVersion} wurde heruntergeladen (installiert: ${st.currentVersion}).`;
    hintEl.textContent = st.capability?.usesRootPrompt
      ? 'Bei der Installation wird die System-Berechtigung (pkexec) abgefragt. Ungespeicherte Notizänderungen werden vor dem Schließen geschützt.'
      : 'Ungespeicherte Notizänderungen werden vor dem Neustart automatisch geprüft.';
    hintEl.hidden = false;
    btnsEl.append(
      makeUpdateBtn('Beim Beenden installieren', {
        onClick: () => {
          k.updater.installOnQuit().catch(() => {});
          d.close();
          status(`Update ${st.availableVersion} wird beim Beenden installiert`);
        },
      }),
      makeUpdateBtn('Jetzt neu starten und installieren', {
        primary: true,
        onClick: () => {
          d.close();
          k.updater.installNow().catch(() => {});
        },
      }),
    );
    return;
  }

  if (st.status === 'error') {
    titleEl.textContent = 'Update fehlgeschlagen';
    msgEl.textContent = st.error?.message || 'Beim Aktualisieren ist ein Fehler aufgetreten.';
    if (st.error?.detail) {
      errDetail.textContent = `Details: ${st.error.detail}`;
      errBox.hidden = false;
    }
    linkRow.hidden = false;
    btnsEl.append(
      makeUpdateBtn('Erneut suchen', {
        onClick: () => { k.updater.check({ manual: true }).catch(() => {}); },
      }),
      makeUpdateBtn('Schließen', { primary: true, onClick: () => d.close() }),
    );
    return;
  }

  titleEl.textContent = 'Updates';
  msgEl.textContent = `Installierte Version: ${st.currentVersion}.`;
  btnsEl.append(
    makeUpdateBtn('Nach Updates suchen…', {
      primary: true,
      onClick: () => { k.updater.check({ manual: true }).catch(() => {}); },
    }),
    makeUpdateBtn('Schließen', { onClick: () => d.close() }),
  );
}

function openUpdateDialog() {
  if (!updateState) return;
  pendingUpdatePopup = false;
  renderUpdateDialog(updateState);
  const d = $('#update-dialog');
  if (!d.open) d.showModal();
}

function handleUpdateState(st, { forceOpen = false } = {}) {
  if (!st) return;
  updateState = st;
  renderUpdateBadge(st);
  const d = $('#update-dialog');
  if (d.open) {
    renderUpdateDialog(st);
    return;
  }
  const shouldPrompt = forceOpen || (st.promptNonce > lastUpdatePromptNonce);
  lastUpdatePromptNonce = Math.max(lastUpdatePromptNonce, st.promptNonce || 0);
  if (!shouldPrompt) return;
  const openOther = document.querySelector('dialog[open]');
  if (openOther && !st.manual) {
    pendingUpdatePopup = true;
    return;
  }
  openUpdateDialog();
}

async function checkForUpdatesManually() {
  try {
    const st = await k.updater.check({ manual: true });
    handleUpdateState(st, { forceOpen: true });
  } catch (e) {
    fehler(e, 'Update-Suche');
  }
}

document.querySelectorAll('dialog').forEach((dlg) => {
  if (dlg.id === 'update-dialog') return;
  dlg.addEventListener('close', () => {
    if (pendingUpdatePopup && !document.querySelector('dialog[open]')) {
      pendingUpdatePopup = false;
      openUpdateDialog();
    }
  });
});

// ---------- Start ----------
(async function start() {
  view.autoPen = localStorage.getItem('autoPen') !== '0';
  showMode('text');
  k.updater.onState((st) => handleUpdateState(st));
  k.updater.getState().then((st) => handleUpdateState(st)).catch(() => {});
  k.sync.onProgress((p) => renderSyncStatus(p));
  k.sync.onUpdated((u) => {
    if (!u) return;
    if (u.kind === 'tree') {
      if (JSON.stringify(state.tree) !== JSON.stringify(u.data)) {
        state.tree = u.data;
        renderTree();
      }
      return;
    }
    if (u.kind === 'pages' && state.section?.id === u.sectionId) {
      if (JSON.stringify(state.pages) !== JSON.stringify(u.data)) {
        state.pages = u.data;
        renderPages();
      }
      return;
    }
    if (u.kind === 'page' && state.page?.id === u.pageId) {
      if (!view.isDirty() && !state.saving && !state.queuedIds.has(u.pageId)) {
        const caret = view.caretState();
        openPage(state.page, { keepScroll: true, quiet: true, fromSyncUpdate: true }).then(() => {
          if (state.page?.id === u.pageId) view.restoreCaret(caret);
        }).catch(() => {});
      }
    }
  });
  k.sync.status().then(renderSyncStatus).catch(() => {});
  const cfg = await k.config.get();
  autosaveSeconds = cfg.autosaveSeconds;
  state.closedNotebooks = new Set(cfg.closedNotebooks || []);
  const st = await k.auth.status();
  if (!st.configured) { renderTree(); openSetup(); return; }
  if (!st.signedIn) { renderTree(); openAccount(); return; }
  status(`Angemeldet als ${st.account.username}`);
  await loadTree(false);
  await syncQueue();
})();
