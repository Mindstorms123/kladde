// Menü „Papier ▾“: Muster mit Vorschau, Linienfarbe, Randlinie, Standard für neue Seiten.
import { PAPER_PATTERNS, PAPER_COLORS, normalizePaper, paperSvgMarkup, paperLabel, colorInfo } from './patterns.js';
import { loadDefaultPaper, saveDefaultPaper } from './model.js';

const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  e.append(...kids.filter((x) => x != null));
  return e;
};

/** Kleine Vorschau (eigenes Markup, keine Nutzereingaben). Maßstab verkleinert, damit mehrere Linien sichtbar sind. */
function preview(paper, size, scale) {
  const span = h('span', { class: 'papier-vorschau' });
  span.innerHTML = paperSvgMarkup(paper, { width: size, height: size, top: 0, marginX: 6 / scale, scale, id: `pv-${Math.random().toString(36).slice(2, 9)}` });
  return span;
}

/**
 * @param opts {
 *   button, menu: DOM-Elemente,
 *   getPaper(): aktuelles Papier der Seite (oder null), setPaper(p): übernehmen (false = nicht möglich),
 *   canEdit(): Seite offen und bearbeitbar, storage: localStorage
 * }
 */
export function createPaperMenu({ button, menu, getPaper, setPaper, canEdit, storage }) {
  // Zuletzt gewählte Farbe/Rand, damit ein Musterwechsel sie beibehält (auch von „Ohne“ aus)
  let lastColor = loadDefaultPaper(storage)?.color || PAPER_COLORS[0].id;
  let lastMargin = false;

  const box = button.parentElement;
  const symbol = h('span', { class: 'papier-symbol' });
  button.replaceChildren(symbol, document.createTextNode(' ▾'));

  const patternBtns = PAPER_PATTERNS.map((pat) => {
    // Linien kleiner skalieren, damit eng/normal/weit in der Vorschau unterscheidbar sind
    const scale = pat.kind === 'lines' ? 0.3 : pat.kind === 'staff' ? 0.4 : 0.45;
    const b = h('button', { type: 'button', role: 'menuitemradio', 'data-paper': pat.id, title: pat.title || pat.label },
      preview(pat.id === 'none' ? null : { pattern: pat.id, color: 'blue' }, 30, scale),
      h('span', { text: pat.label }));
    b.addEventListener('click', () => apply({ pattern: pat.id }));
    return b;
  });
  const colorBtns = PAPER_COLORS.map((c) => {
    const b = h('button', { type: 'button', class: 'papier-farbe', 'data-paper-color': c.id, title: `Linienfarbe ${c.label}` },
      h('span', { class: 'papier-farbpunkt', style: `--c:${c.line}` }), h('span', { text: c.label }));
    b.addEventListener('click', () => { lastColor = c.id; apply({ color: c.id }); });
    return b;
  });
  const marginBox = h('input', { type: 'checkbox', id: 'papier-rand' });
  marginBox.addEventListener('change', () => { lastMargin = marginBox.checked; apply({ margin: marginBox.checked }); });
  const defaultBtn = h('button', { type: 'button', class: 'papier-standard-knopf', id: 'papier-standard' }, 'Als Standard für neue Seiten');
  const defaultInfo = h('div', { class: 'papier-hinweis', id: 'papier-standard-info' });
  defaultBtn.addEventListener('click', () => {
    saveDefaultPaper(storage, getPaper());
    refresh();
  });

  menu.replaceChildren(
    h('div', { class: 'papier-kopf', text: 'Papier' }),
    h('div', { class: 'papier-muster' }, ...patternBtns),
    h('div', { class: 'papier-trenner' }),
    h('div', { class: 'papier-farben' }, ...colorBtns),
    h('label', { class: 'papier-rand' }, marginBox, h('span', { text: 'Randlinie (rot)' })),
    h('div', { class: 'papier-trenner' }),
    defaultBtn,
    defaultInfo,
    h('div', { class: 'papier-hinweis', text: 'Nur in Kladde sichtbar – OneNote erlaubt über die Schnittstelle keine Linien.' }),
  );

  function apply(change) {
    const cur = normalizePaper(getPaper());
    const pattern = change.pattern ?? cur?.pattern ?? 'grid-5';
    const next = normalizePaper({
      pattern,
      color: change.color ?? cur?.color ?? lastColor,
      margin: change.margin ?? cur?.margin ?? lastMargin,
    });
    setPaper(next);
    refresh();
  }

  function refresh() {
    const editable = canEdit();
    const cur = normalizePaper(getPaper());
    button.disabled = !editable;
    button.title = `Papier: ${paperLabel(cur)} (Linien, Kästchen, Punkte …)`;
    symbol.replaceChildren(preview(cur || null, 18, 0.32));
    for (const b of patternBtns) {
      const on = (cur?.pattern || 'none') === b.dataset.paper;
      b.classList.toggle('aktiv', on);
      b.setAttribute('aria-checked', String(on));
    }
    const color = cur?.color || lastColor;
    for (const b of colorBtns) {
      b.classList.toggle('aktiv', b.dataset.paperColor === color);
      b.disabled = !cur;
    }
    marginBox.checked = cur ? cur.margin : lastMargin;
    marginBox.disabled = !cur;
    const def = loadDefaultPaper(storage);
    defaultInfo.textContent = `Neue Seiten: ${def ? `${paperLabel(def)} · ${colorInfo(def.color).label}` : 'ohne Papier'}`;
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
  return { refresh, setOpen, isOpen, defaultPaper: () => loadDefaultPaper(storage) };
}
