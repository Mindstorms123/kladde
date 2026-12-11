// Kladde – Oberfläche
import { PageView } from './page-view.js';

const k = window.kladde;
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (key === 'class') e.className = v;
    else if (key === 'text') e.textContent = v;
    else if (key.startsWith('on')) e.addEventListener(key.slice(2), v);
    else if (key === 'style') e.style.cssText = v;
    else e.setAttribute(key, v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};

const state = {
  tree: [],
  section: null,     // { id, name, notebookId }
  pages: [],
  page: null,        // Metadaten der offenen Seite
  saving: false,
  offline: false,
};

const view = new PageView($('#blatt'), {
  onDirty: () => updateSaveState(),
  onModeChange: (m) => showMode(m),
  onStatus: (text, opts) => status(text, opts),
  onConfirm: (text, ja) => frage(text, ja),
});

// ---------- Status ----------
let statusTimer = null;
function status(text, { error = false, sticky = false } = {}) {
  const s = $('#status');
  s.textContent = text;
  s.classList.toggle('fehler', error);
  clearTimeout(statusTimer);
  if (!sticky && text) statusTimer = setTimeout(() => { s.textContent = ''; s.classList.remove('fehler'); }, 5000);
}

function fehler(e, was) {
  console.error(was, e);
  if (e.code === 'LOGIN_REQUIRED') { status('Bitte anmelden', { error: true, sticky: true }); openAccount(); return; }
  if (e.code === 'OFFLINE') { status('Offline – zeige gespeicherte Daten', { error: true, sticky: true }); return; }
  status(`${was}: ${e.message}`, { error: true, sticky: true });
}

function updateSaveState() {
  const dirty = view.isDirty();
  $('#speichern').disabled = !dirty || state.saving || view.readOnly;
  const canEdit = !!state.page && !view.readOnly && !state.saving;
  document.querySelectorAll('#medien-werkzeuge button').forEach((b) => { b.disabled = !canEdit; });
  if (dirty && !state.saving) {
    status('Ungespeicherte Änderungen', { sticky: true });
    scheduleAutosave();
  }
}

// ---------- Fragen ----------
function frage(text, ja = 'OK') {
  const d = $('#frage');
  $('#frage-text').textContent = text;
  $('#frage-ja').textContent = ja;
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ja'), { once: true }));
}

// ---------- Baum ----------
function renderTree() {
  const nav = $('#baum');
  nav.replaceChildren();
  if (!state.tree.length) {
    nav.append(el('div', { class: 'hinweis', text: 'Keine Notizbücher gefunden.' }));
    return;
  }
  const sectionBtn = (s, notebookId) => el('button', {
    class: `abschnitt${state.section?.id === s.id ? ' aktiv' : ''}`,
    text: s.name,
    title: s.name,
    'data-id': s.id,
    onclick: () => openSection({ id: s.id, name: s.name, notebookId }),
  });
  const group = (g, notebookId) => el('details', { open: '' },
    el('summary', { text: g.name }),
    el('div', { class: 'inner' },
      ...g.sections.map((s) => sectionBtn(s, notebookId)),
      ...g.groups.map((x) => group(x, notebookId))));
  for (const nb of state.tree) {
    const open = state.section?.notebookId === nb.id || state.tree.length === 1;
    const d = el('details', { class: 'buch' },
      el('summary', { title: nb.shared ? `${nb.name} (geteilt)` : nb.name },
        el('span', { class: 'punkt', style: nb.color ? `--c:${nb.color}` : '' }), nb.name),
      el('div', { class: 'inner' },
        ...nb.sections.map((s) => sectionBtn(s, nb.id)),
        ...nb.groups.map((g) => group(g, nb.id))));
    if (open) d.open = true;
    nav.append(d);
  }
}

async function loadTree(refresh = false) {
  try {
    const r = await k.onenote.tree({ refresh });
    state.tree = r.data;
    state.offline = !!r.offline;
    renderTree();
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
    ul.append(el('li', { class: `ebene-${Math.min(p.level || 0, 2)}` },
      el('button', {
        class: state.page?.id === p.id ? 'aktiv' : '',
        title: p.title || 'Ohne Titel',
        onclick: () => openPage(p),
        oncontextmenu: (e) => { e.preventDefault(); deletePage(p); },
      }, el('span', { class: 't', text: p.title || 'Ohne Titel' }), el('span', { class: 'd', text: d }))));
  }
  $('#neue-seite').disabled = !state.section || state.offline;
}

async function openSection(section, refresh = false) {
  if (!(await leavePage())) return;
  state.section = section;
  state.page = null;
  view.clear();
  updateSaveState();
  document.querySelectorAll('.abschnitt').forEach((b) => b.classList.toggle('aktiv', b.dataset.id === section.id));
  $('#seiten').replaceChildren(el('li', { class: 'hinweis', text: 'Lade …' }));
  try {
    const r = await k.onenote.pages(section.id, { refresh });
    if (state.section?.id !== section.id) return;
    state.pages = r.data;
    renderPages();
    if (r.fromCache && !refresh && !r.offline) {
      k.onenote.pages(section.id, { refresh: true }).then((r2) => {
        if (state.section?.id !== section.id) return;
        state.pages = r2.data;
        renderPages();
      }).catch(() => {});
    }
  } catch (e) { fehler(e, 'Seiten laden'); }
}

// ---------- Seite ----------
let openToken = 0;
async function openPage(p, { keepScroll = false, quiet = false } = {}) {
  if (state.page?.id !== p.id && !(await leavePage())) return;
  const token = ++openToken;
  const scroll = keepScroll ? { x: $('#blatt').scrollLeft, y: $('#blatt').scrollTop } : null;
  state.page = p;
  renderPages();
  if (!quiet) status('Lade Seite …', { sticky: true });
  try {
    const [r, ink] = await Promise.all([k.onenote.page(p.id), k.ink.load(p.id).catch(() => ({ groups: {} }))]);
    if (token !== openToken) return;
    view.show(p, r.data, ink, { readOnly: !!r.offline });
    if (scroll) { $('#blatt').scrollLeft = scroll.x; $('#blatt').scrollTop = scroll.y; }
    if (!quiet || r.offline) status(r.offline ? 'Offline – nur lesen' : '', { error: !!r.offline, sticky: !!r.offline });
    updateSaveState();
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

async function save() {
  if (!state.page || !view.isDirty() || view.readOnly) return true;
  if (state.saving) return false;
  state.saving = true;
  view.saving = true; // Tippen während des Speicherns sperren (IDs ändern sich danach)
  clearTimeout(autosaveTimer);
  $('#speichern').disabled = true;
  status('Speichert …', { sticky: true });
  const page = state.page;
  try {
    const { commands, binaries, inkAfter, textChanged, savedIds } = await view.buildSave();
    if (commands.length) await k.onenote.patch(page.id, commands, binaries);
    await k.ink.save(page.id, inkAfter);
    const newTitle = view.titleInput.value.trim();
    if (newTitle !== page.title) {
      page.title = newTitle;
      renderPages();
    }
    status('Gespeichert');
    if (state.page?.id === page.id) {
      if (textChanged) {
        // Text geändert → neu laden (neue IDs von OneNote), Cursor und Scrollposition behalten
        const caret = view.caretState();
        state.saving = false;
        view.saving = false;
        await openPage(page, { keepScroll: true, quiet: true });
        view.restoreCaret(caret);
      } else {
        view.applyInkSaved(inkAfter, savedIds);
      }
    }
    return true;
  } catch (e) {
    fehler(e, 'Speichern');
    return false;
  } finally {
    state.saving = false;
    view.saving = false;
    updateSaveState();
  }
}

async function newPage() {
  if (!state.section || !(await leavePage())) return;
  try {
    status('Lege Seite an …', { sticky: true });
    const p = await k.onenote.createPage(state.section.id, 'Neue Seite');
    state.pages.push(p);
    renderPages();
    await openPage(p);
    view.titleInput.select();
  } catch (e) { fehler(e, 'Neue Seite'); }
}

async function deletePage(p) {
  if (!(await frage(`Seite „${p.title || 'Ohne Titel'}“ endgültig löschen? Sie landet nicht im Papierkorb von Kladde.`, 'Löschen'))) return;
  try {
    await k.onenote.deletePage(p.id);
    state.pages = state.pages.filter((x) => x.id !== p.id);
    if (state.page?.id === p.id) { state.page = null; view.clear(); updateSaveState(); }
    renderPages();
    status('Seite gelöscht');
  } catch (e) { fehler(e, 'Löschen'); }
}

// ---------- Modus & Werkzeuge ----------
function showMode(m) {
  document.querySelectorAll('#modus button').forEach((b) => b.classList.toggle('aktiv', b.dataset.mode === m));
  $('#text-werkzeuge').classList.toggle('versteckt', m !== 'text');
  $('#medien-werkzeuge').classList.toggle('versteckt', m !== 'text');
  $('#stift-werkzeuge').classList.toggle('versteckt', m !== 'pen');
}

document.querySelectorAll('#modus button').forEach((b) => b.addEventListener('click', () => view.setMode(b.dataset.mode)));
document.querySelectorAll('#text-werkzeuge button').forEach((b) => {
  b.addEventListener('mousedown', (e) => e.preventDefault()); // Auswahl im Text behalten
  b.addEventListener('click', () => view.format(b.dataset.fmt, b.dataset.value));
});

async function pickAndInsert(opts) {
  if (!state.page || view.readOnly || state.saving) return;
  const target = view.media.captureCaretTarget();
  const files = await k.media.pickFiles(opts);
  if (files?.length) await view.media.insertFiles(files, target);
}
for (const [id, opts] of [
  ['#einfuegen-bild', { title: 'Bild einfügen', filters: [{ name: 'Bilder', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }], multiple: true }],
  ['#einfuegen-pdf', { title: 'PDF einfügen', filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }], multiple: true }],
  ['#einfuegen-datei', { title: 'Datei als Anhang einfügen', filters: [{ name: 'Alle Dateien', extensions: ['*'] }], multiple: true }],
]) {
  const btn = $(id);
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => pickAndInsert(opts));
}

function selectTool(btn, tool) {
  document.querySelectorAll('#stift-werkzeuge button').forEach((x) => x.classList.toggle('aktiv', x === btn));
  view.setTool(tool);
}
const width = () => Number($('#breite').value);
document.querySelectorAll('[data-pen]').forEach((b) => b.addEventListener('click', () => selectTool(b, { kind: 'pen', color: b.dataset.pen, width: width() })));
document.querySelectorAll('[data-marker]').forEach((b) => b.addEventListener('click', () => selectTool(b, { kind: 'highlighter', color: b.dataset.marker, width: width() * 5 })));
$('[data-eraser]').addEventListener('click', (e) => selectTool(e.currentTarget, { kind: 'eraser' }));
$('#breite').addEventListener('change', () => {
  const t = view.tool;
  if (t.kind === 'pen') view.setTool({ width: width() });
  if (t.kind === 'highlighter') view.setTool({ width: width() * 5 });
});

$('#undo').addEventListener('click', () => view.undo());
$('#redo').addEventListener('click', () => view.redo());
$('#speichern').addEventListener('click', () => save());
$('#sync').addEventListener('click', async () => {
  if (!(await leavePage())) return;
  await loadTree(true);
  if (state.section) await openSection(state.section, true);
  if (state.page) await openPage(state.page);
});
$('#neue-seite').addEventListener('click', () => newPage());
$('#seiten-filter').addEventListener('input', () => renderPages());
$('#konto').addEventListener('click', () => openAccount());

// Seitenleiste ein-/ausklappen
function setSidebar(collapsed) {
  document.body.classList.toggle('leiste-zu', collapsed);
  $('#seitenleiste').setAttribute('aria-pressed', String(collapsed));
  $('#seitenleiste').title = collapsed ? 'Seitenleiste einblenden (Strg+\\)' : 'Seitenleiste ausblenden (Strg+\\)';
  localStorage.setItem('leisteZu', collapsed ? '1' : '0');
  requestAnimationFrame(() => view.editInk?.redraw());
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
  const inText = e.target.closest?.('input, select, [contenteditable="true"]');
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newPage(); }
  else if (e.key === 'F5') { e.preventDefault(); $('#sync').click(); }
  else if (mod && e.key === '\\') { e.preventDefault(); $('#seitenleiste').click(); }
  else if (mod && e.key === '1' && view.mode === 'text') { e.preventDefault(); view.format('todo'); }
  else if (view.mode === 'pen' && mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) view.redo(); else view.undo(); }
  else if (!inText && !mod && e.key.toLowerCase() === 'p') view.setMode('pen');
  else if (!inText && !mod && e.key.toLowerCase() === 't') view.setMode('text');
  else if (e.key === 'Escape' && view.mode === 'pen') view.setMode('text');
});

window.addEventListener('beforeunload', (e) => {
  if (view.isDirty()) { save(); e.preventDefault(); e.returnValue = ''; }
});

// ---------- Konto & Einrichtung ----------
async function openSetup() {
  const cfg = await k.config.get();
  $('#client-id').value = cfg.clientId;
  $('#tenant').value = ['common', 'consumers', 'organizations'].includes(cfg.tenant) ? cfg.tenant : 'common';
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
  const [st, cfg, info] = await Promise.all([k.auth.status(), k.config.get(), k.app.info()]);
  $('#konto-info').textContent = st.signedIn ? `Angemeldet als ${st.account.name} (${st.account.username})` : (st.configured ? 'Nicht angemeldet.' : 'Noch keine Client-ID eingetragen.');
  $('#speicher-info').textContent = st.storageBackend === 'basic_text'
    ? 'Achtung: Kein Schlüsselbund gefunden – die Anmeldung wird nur schwach verschlüsselt gespeichert.'
    : `Anmeldung gespeichert über: ${st.storageBackend}`;
  $('#app-info').textContent = `Kladde ${info.version} · Electron ${info.electron} · Sitzung ${info.platform || '?'} · Darstellung ${info.ozone}`;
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
    if (d.returnValue === 'einrichten') openSetup();
    if (d.returnValue === 'anmelden') login();
    if (d.returnValue === 'abmelden') {
      if (!(await leavePage())) return;
      await k.auth.logout();
      Object.assign(state, { tree: [], section: null, pages: [], page: null });
      view.clear();
      renderTree();
      renderPages();
      status('Abgemeldet');
    }
  }, { once: true });
}

// ---------- Start ----------
(async function start() {
  view.autoPen = localStorage.getItem('autoPen') !== '0';
  showMode('text');
  const cfg = await k.config.get();
  autosaveSeconds = cfg.autosaveSeconds;
  const st = await k.auth.status();
  if (!st.configured) { renderTree(); openSetup(); return; }
  if (!st.signedIn) { renderTree(); openAccount(); return; }
  status(`Angemeldet als ${st.account.username}`);
  await loadTree(false);
})();
