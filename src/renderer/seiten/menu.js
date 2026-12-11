// Menü „Blatt ▾“: Seitenmodus ein/aus, DIN-Format A0–A6, Hoch/Quer, Anzahl Blätter, Standard für neue Seiten.
import { FORMATS, DEFAULT_LAYOUT, normalizeLayout, layoutLabel } from './formats.js';
import { loadDefaultLayout, saveDefaultLayout } from './model.js';

const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};

/**
 * @param opts { button, menu, view (PageView), canEdit(), storage }
 */
export function createSheetMenu({ button, menu, view, canEdit, storage }) {
  const box = button.parentElement;
  let lastChoice = loadDefaultLayout(storage) || { ...DEFAULT_LAYOUT };

  const onBox = h('input', { type: 'checkbox', id: 'blatt-ein' });
  onBox.addEventListener('change', () => {
    if (onBox.checked) view.setLayout({ ...lastChoice, sheets: 1 });
    else view.setLayout(null);
    refresh();
  });
  const formatBtns = FORMATS.map((f) => h('button', { type: 'button', 'data-format': f, title: `DIN ${f}`, onclick: () => change({ format: f }) }, f));
  const orientBtns = [
    h('button', { type: 'button', 'data-orientation': 'portrait', title: 'Hochformat', onclick: () => change({ orientation: 'portrait' }) }, '▯ Hoch'),
    h('button', { type: 'button', 'data-orientation': 'landscape', title: 'Querformat', onclick: () => change({ orientation: 'landscape' }) }, '▭ Quer'),
  ];
  const count = h('span', { class: 'anzahl', id: 'blatt-anzahl' });
  const minus = h('button', { type: 'button', class: 'klein', id: 'blatt-minus', title: 'Letztes Blatt entfernen (nur wenn leer)', onclick: () => { view.seiten.removeLastSheet(); refresh(); } }, '−');
  const plus = h('button', { type: 'button', class: 'klein', id: 'blatt-plus', title: 'Blatt darunter anfügen', onclick: () => { view.seiten.addSheet(); refresh(); } }, '+');
  const defaultBtn = h('button', { type: 'button', class: 'breit', id: 'blatt-standard' }, 'Als Standard für neue Seiten');
  const defaultInfo = h('div', { class: 'papier-hinweis', id: 'blatt-standard-info' });
  defaultBtn.addEventListener('click', () => { saveDefaultLayout(storage, view.getLayout()); refresh(); });

  menu.replaceChildren(
    h('div', { class: 'papier-kopf', text: 'Seitenmodus (Blätter wie Xournal++)' }),
    h('label', { class: 'haken' }, onBox, h('span', { text: 'Seite in Blätter teilen' })),
    h('div', { class: 'zeile formate' }, h('span', { text: 'Format' }), ...formatBtns),
    h('div', { class: 'zeile richtung' }, h('span', { text: 'Ausrichtung' }), ...orientBtns),
    h('div', { class: 'zeile' }, h('span', { text: 'Blätter' }), minus, count, plus),
    h('div', { class: 'papier-trenner' }),
    defaultBtn,
    defaultInfo,
    h('div', { class: 'papier-hinweis', text: 'Nur in Kladde sichtbar. Die Blätter liegen lückenlos auf der OneNote-Seite – Inhalt wird nicht verschoben. Drucken und Exportieren nutzen die Blätter.' }),
  );

  function change(part) {
    const cur = normalizeLayout(view.getLayout());
    lastChoice = { ...(cur || lastChoice), ...part };
    if (cur) view.setLayout({ ...cur, ...part });
    else view.setLayout({ ...lastChoice, sheets: 1 });
    refresh();
  }

  function refresh() {
    const editable = canEdit();
    const cur = normalizeLayout(view.getLayout());
    if (cur) lastChoice = { ...cur };
    button.disabled = !editable;
    button.classList.toggle('ein', !!cur);
    button.textContent = cur ? `${cur.orientation === 'landscape' ? '▭' : '▯'} ${cur.format} ▾` : 'Blatt ▾';
    button.title = cur ? `Seitenmodus: ${view.seiten.label()}` : 'Seitenmodus: Seite in DIN-Blätter teilen (A0–A6)';
    onBox.checked = !!cur;
    const shown = cur || lastChoice;
    for (const b of formatBtns) b.classList.toggle('aktiv', b.dataset.format === shown.format);
    for (const b of orientBtns) b.classList.toggle('aktiv', b.dataset.orientation === shown.orientation);
    const n = cur ? view.seiten.sheetCount() : 0;
    count.textContent = cur ? String(n) : '–';
    plus.disabled = !cur;
    minus.disabled = !cur || !view.seiten.canRemoveLast();
    const def = loadDefaultLayout(storage);
    defaultInfo.textContent = `Neue Seiten: ${def ? layoutLabel(def).replace(/ · .*/, '') : 'endlos (ohne Blätter)'}`;
  }

  const isOpen = () => !menu.classList.contains('versteckt');
  function setOpen(open) {
    if (open && !canEdit()) open = false;
    menu.classList.toggle('versteckt', !open);
    button.setAttribute('aria-expanded', String(open));
    if (open) refresh();
  }
  button.addEventListener('click', (e) => { e.stopPropagation(); setOpen(!isOpen()); });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !box.contains(e.target)) setOpen(false); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); e.preventDefault(); setOpen(false); button.focus(); }
  }, true);

  refresh();
  return { refresh, setOpen, isOpen, defaultLayout: () => loadDefaultLayout(storage) };
}
