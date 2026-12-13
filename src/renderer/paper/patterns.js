// Papier-Hintergründe (Linien, Kästchen, Punkte …) – reines ES-Modul ohne DOM, in Node testbar.
//
// Microsoft Graph kennt keine Seiten-Linien/-Gitternetz (OneNote „Ansicht › Linien“): weder die
// Seiten-Ressource noch das Eingabe-/Ausgabe-HTML haben dafür ein Feld. Kladde zeichnet das Muster
// deshalb selbst und merkt sich die Einstellung im Vektor-Anhang kladde-ink.json (Feld `paper`).

/** CSS-Pixel je Millimeter (96 dpi, wie OneNote-HTML) */
export const PX_PER_MM = 96 / 25.4;
const mm = (n) => n * PX_PER_MM;

/** Abstand der Musterfläche vom oberen Seitenrand (Titel und Datum bleiben frei) */
export const PAPER_TOP = 100;
/** x-Position der Randlinie („liniert mit Rand“) – knapp links vom Text (Text beginnt bei 48 px) */
export const MARGIN_X = 40;

/**
 * Muster: kind = lines | grid | dots | staff | iso; step in CSS-Pixeln.
 * Reihenfolge = Reihenfolge im Menü.
 */
export const PAPER_PATTERNS = [
  { id: 'none', label: 'Ohne', kind: 'none' },
  { id: 'lines-narrow', label: 'Liniert eng', kind: 'lines', step: mm(6) },
  { id: 'lines-college', label: 'Liniert', kind: 'lines', step: mm(7.1) },
  { id: 'lines-wide', label: 'Liniert weit', kind: 'lines', step: mm(8.7) },
  { id: 'grid-small', label: 'Kariert klein', title: 'Kariert klein, Kästchen 4 mm', kind: 'grid', step: mm(4) },
  { id: 'grid-5', label: 'Kariert', title: 'Kariert, Kästchen 5 mm', kind: 'grid', step: mm(5) },
  { id: 'grid-large', label: 'Kariert 1 cm', title: 'Kariert groß, Kästchen 1 cm', kind: 'grid', step: mm(10) },
  { id: 'dots', label: 'Punkte', kind: 'dots', step: mm(5) },
  { id: 'staff', label: 'Notenlinien', kind: 'staff', step: mm(2), lines: 5, period: mm(20) },
  { id: 'iso', label: 'Isometrisch', kind: 'iso', step: mm(6) },
];

export const PAPER_COLORS = [
  { id: 'blue', label: 'Blaugrau', line: '#a7bad3', dot: '#8ea4c2' },
  { id: 'grey', label: 'Grau', line: '#c4c0b6', dot: '#aaa598' },
  { id: 'light', label: 'Hell', line: '#dde4ee', dot: '#c6d1e0' },
];
export const MARGIN_COLOR = '#e3a3a0';

const PATTERN_BY_ID = new Map(PAPER_PATTERNS.map((p) => [p.id, p]));
const COLOR_BY_ID = new Map(PAPER_COLORS.map((c) => [c.id, c]));

export const patternInfo = (id) => PATTERN_BY_ID.get(id) || PATTERN_BY_ID.get('none');
export const colorInfo = (id) => COLOR_BY_ID.get(id) || PAPER_COLORS[0];

/**
 * Papier-Einstellung prüfen und vereinheitlichen.
 * @returns {{pattern:string,color:string,margin:boolean}|null} null = kein Papier (weiß)
 * Unbekannte Muster (z. B. von einer neueren Kladde) gelten als „ohne“.
 */
export function normalizePaper(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pattern = typeof raw.pattern === 'string' ? raw.pattern : '';
  if (!PATTERN_BY_ID.has(pattern) || pattern === 'none') return null;
  const color = COLOR_BY_ID.has(raw.color) ? raw.color : PAPER_COLORS[0].id;
  return { pattern, color, margin: raw.margin === true };
}

/** Gleiche Papier-Einstellung? (null/none/ungültig gelten als gleich) */
export function samePaper(a, b) {
  const x = normalizePaper(a);
  const y = normalizePaper(b);
  if (!x || !y) return !x && !y;
  return x.pattern === y.pattern && x.color === y.color && x.margin === y.margin;
}

/** Kurzbeschreibung für Menü/Tooltip, z. B. „Kariert 5 mm · Rand“ */
export function paperLabel(paper) {
  const p = normalizePaper(paper);
  if (!p) return 'Ohne';
  return `${patternInfo(p.pattern).label}${p.margin ? ' · Rand' : ''}`;
}

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * Musterkachel für ein SVG-<pattern> (patternUnits="userSpaceOnUse").
 * Linien liegen innerhalb der Kachel (nicht auf dem Rand), damit sie beim Kacheln nicht halbiert werden;
 * schräge Linien dürfen über den Rand hinausragen – die Kachel schneidet sie ab und die Nachbarkachel setzt sie fort.
 * @returns {{width:number,height:number,offsetX:number,offsetY:number,clipTop:number,crisp:boolean,weight?:number,
 *   lines:Array<{x1,y1,x2,y2}>, dots:Array<{cx,cy,r}>}|null}
 *   offsetX/offsetY: Lage der Kachel im Seitenkoordinatensystem (bei top = PAPER_TOP);
 *   clipTop: Beginn der Musterfläche relativ zu top (liniert: erste Linie erst eine Zeile tiefer, kariert: oberste Linie ganz).
 */
export function patternTile(patternId) {
  const p = patternInfo(patternId);
  const s = p.step;
  switch (p.kind) {
    case 'lines':
      // Waagerechte Linie in Kachelmitte; Kachelbreite beliebig (eine Kachel = ein Linienabstand)
      return { width: r2(s), height: r2(s), offsetX: 0, offsetY: r2(PAPER_TOP + s / 2), clipTop: r2(s / 2), crisp: true,
        lines: [{ x1: 0, y1: r2(s / 2), x2: r2(s), y2: r2(s / 2) }], dots: [] };
    case 'grid':
      return { width: r2(s), height: r2(s), offsetX: r2(-s / 2), offsetY: r2(PAPER_TOP - s / 2), clipTop: -1, crisp: true,
        lines: [
          { x1: 0, y1: r2(s / 2), x2: r2(s), y2: r2(s / 2) },
          { x1: r2(s / 2), y1: 0, x2: r2(s / 2), y2: r2(s) },
        ],
        dots: [] };
    case 'dots':
      return { width: r2(s), height: r2(s), offsetX: r2(-s / 2), offsetY: r2(PAPER_TOP - s / 2), clipTop: -2, crisp: false,
        lines: [], dots: [{ cx: r2(s / 2), cy: r2(s / 2), r: 1.1 }] };
    case 'staff': {
      // Fünf Linien je System, dann Freiraum bis zur nächsten Periode
      const lines = [];
      const top = (p.period - (p.lines - 1) * s) / 2;
      for (let i = 0; i < p.lines; i++) {
        const y = r2(top + i * s);
        lines.push({ x1: 0, y1: y, x2: r2(p.period), y2: y });
      }
      return { width: r2(p.period), height: r2(p.period), offsetX: 0, offsetY: PAPER_TOP, clipTop: 0, crisp: true, lines, dots: [] };
    }
    case 'iso': {
      // Dreiecksraster (Kantenlänge s): senkrechte Linien + zwei Scharen unter ±30°
      const w = s * Math.sqrt(3); // waagerechte Periode
      const h = s; // senkrechte Periode
      const q = w / 4;
      const d = q / Math.sqrt(3); // Höhenversatz der Schrägen am Kachelrand
      const lines = [
        { x1: r2(q), y1: 0, x2: r2(q), y2: r2(h) },
        { x1: r2(3 * q), y1: 0, x2: r2(3 * q), y2: r2(h) },
        // +30° (fallend in Bildschirmkoordinaten): durch (q, 0) und (q, h)
        { x1: 0, y1: r2(-d), x2: r2(w), y2: r2(h - d) },
        { x1: 0, y1: r2(h - d), x2: r2(w), y2: r2(2 * h - d) },
        // −30°: durch (q, 0) und (q, h)
        { x1: 0, y1: r2(d), x2: r2(w), y2: r2(d - h) },
        { x1: 0, y1: r2(h + d), x2: r2(w), y2: r2(d) },
      ];
      return { width: r2(w), height: r2(h), offsetX: 0, offsetY: PAPER_TOP, clipTop: 0, crisp: false, weight: 0.7, lines, dots: [] };
    }
    default:
      return null;
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * SVG-Markup des Papiers (für Seite und Menü-Vorschau). Feste Größe oder 100 %.
 * @param paper Einstellung (normalizePaper)
 * @param opts { width, height (Zahl oder '100%'), top (Musterbeginn), marginX, id (Pattern-ID), scale }
 */
export function paperSvgMarkup(paper, { width = '100%', height = '100%', top = PAPER_TOP, marginX = MARGIN_X, id = 'kl-paper-muster', scale = 1, lineWidth = 1 } = {}) {
  const p = normalizePaper(paper);
  const size = `width="${esc(width)}" height="${esc(height)}"`;
  if (!p) return `<svg xmlns="http://www.w3.org/2000/svg" ${size} aria-hidden="true"></svg>`;
  const tile = patternTile(p.pattern);
  const col = colorInfo(p.color);
  const k = scale;
  const ox = r2(tile.offsetX * k);
  const oy = r2((tile.offsetY - PAPER_TOP + top) * k);
  const lines = tile.lines.map((l) => `<line x1="${r2(l.x1 * k)}" y1="${r2(l.y1 * k)}" x2="${r2(l.x2 * k)}" y2="${r2(l.y2 * k)}"/>`).join('');
  const dots = tile.dots.map((c) => `<circle cx="${r2(c.cx * k)}" cy="${r2(c.cy * k)}" r="${r2(Math.max(0.6, c.r * Math.min(1, k * 1.4)))}"/>`).join('');
  const crisp = tile.crisp ? ' shape-rendering="crispEdges"' : '';
  const margin = p.margin
    ? `<line x1="${r2(marginX * k)}" y1="${r2(top * k)}" x2="${r2(marginX * k)}" y2="100%" stroke="${MARGIN_COLOR}" stroke-width="${lineWidth}"${crisp}/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size} aria-hidden="true">`
    + `<defs><pattern id="${esc(id)}" patternUnits="userSpaceOnUse" x="${ox}" y="${oy}" width="${r2(tile.width * k)}" height="${r2(tile.height * k)}">`
    + `<g fill="none" stroke="${col.line}" stroke-width="${r2(lineWidth * (tile.weight || 1))}"${crisp}>${lines}</g>`
    + (dots ? `<g fill="${col.dot}" stroke="none">${dots}</g>` : '')
    + '</pattern></defs>'
    + `<rect x="0" y="${r2((top + tile.clipTop) * k)}" width="100%" height="100%" fill="url(#${esc(id)})"/>`
    + margin
    + '</svg>';
}

function clipLineToBox(a, b, x0, y0, x1, y1) {
  let tx0 = x0;
  let tx1 = x1;
  if (b > 0) {
    tx0 = Math.max(tx0, (y0 - a) / b);
    tx1 = Math.min(tx1, (y1 - a) / b);
  } else if (b < 0) {
    tx0 = Math.max(tx0, (y1 - a) / b);
    tx1 = Math.min(tx1, (y0 - a) / b);
  } else if (a < y0 || a > y1) {
    return '';
  }
  if (tx1 <= tx0 + 0.01) return '';
  return `M${r2(tx0)} ${r2(a + b * tx0)}L${r2(tx1)} ${r2(a + b * tx1)}`;
}

/**
 * Vektor-SVG des Papiers für Druck-/PDF-/Bild-Export: echte Vektorlinien/-punkte (<path>) statt <pattern>,
 * damit Chromium beim PDF-Export keine Rasterkacheln erzeugt. Feine, dezente Haarlinien ohne crispEdges.
 * @param paper Einstellung (normalizePaper)
 * @param opts {
 *   width, height (SVG-Ausdehnung in px),
 *   top (Musterbeginn in SVG-Koordinaten), marginX,
 *   clipX, clipY, clipWidth, clipHeight (optional: sichtbarer Ausschnitt),
 *   lineWidth (Standard 0.4 CSS-px ≈ 0.30 pt), opacity (Standard nach Farbe aufgehellt)
 * }
 */
export function paperVectorSvgMarkup(paper, {
  width = 1, height = 1, top = PAPER_TOP, marginX = MARGIN_X,
  clipX = 0, clipY = 0, clipWidth = width, clipHeight = height,
  lineWidth = 0.4, opacity = null,
} = {}) {
  const p = normalizePaper(paper);
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const size = `width="${r2(w)}" height="${r2(h)}" viewBox="0 0 ${r2(w)} ${r2(h)}"`;
  if (!p) return `<svg xmlns="http://www.w3.org/2000/svg" ${size} aria-hidden="true"></svg>`;

  const info = patternInfo(p.pattern);
  const tile = patternTile(p.pattern);
  const col = colorInfo(p.color);
  const lineOpacity = opacity ?? (p.color === 'light' ? 0.85 : 0.55);
  const x0 = Math.max(0, clipX);
  const x1 = Math.min(w, clipX + clipWidth);
  const y0 = Math.max(0, clipY);
  const y1 = Math.min(h, clipY + clipHeight);
  const yStart = Math.max(y0, top);
  const s = info.step;

  let linePath = '';
  let dotPath = '';
  if (x1 > x0 && y1 > yStart) {
    if (info.kind === 'lines') {
      const first = top + s;
      const start = Math.max(0, Math.ceil((yStart - first) / s));
      for (let i = start; ; i++) {
        const y = first + i * s;
        if (y > y1) break;
        linePath += `M${r2(x0)} ${r2(y)}H${r2(x1)}`;
      }
    } else if (info.kind === 'grid') {
      const startX = Math.max(0, Math.ceil(x0 / s));
      for (let i = startX; ; i++) {
        const x = i * s;
        if (x > x1) break;
        linePath += `M${r2(x)} ${r2(yStart)}V${r2(y1)}`;
      }
      const startY = Math.max(0, Math.ceil((yStart - top) / s));
      for (let i = startY; ; i++) {
        const y = top + i * s;
        if (y > y1) break;
        linePath += `M${r2(x0)} ${r2(y)}H${r2(x1)}`;
      }
    } else if (info.kind === 'dots') {
      const r = r2(Math.max(0.45, lineWidth * 1.9));
      const startX = Math.max(0, Math.ceil(x0 / s));
      const startY = Math.max(0, Math.ceil((yStart - top) / s));
      for (let iy = startY; ; iy++) {
        const cy = top + iy * s;
        if (cy > y1) break;
        for (let ix = startX; ; ix++) {
          const cx = ix * s;
          if (cx > x1) break;
          dotPath += `M${r2(cx - r)} ${r2(cy)}a${r} ${r} 0 1 0 ${r2(2 * r)} 0a${r} ${r} 0 1 0 ${r2(-2 * r)} 0`;
        }
      }
    } else if (info.kind === 'staff') {
      const period = info.period;
      const lineTop = (period - (info.lines - 1) * s) / 2;
      const startM = Math.max(0, Math.floor((yStart - top) / period));
      for (let m = startM; ; m++) {
        const baseY = top + m * period;
        if (baseY + lineTop > y1) break;
        for (let i = 0; i < info.lines; i++) {
          const y = baseY + lineTop + i * s;
          if (y >= yStart && y <= y1) linePath += `M${r2(x0)} ${r2(y)}H${r2(x1)}`;
        }
      }
    } else if (info.kind === 'iso') {
      const iw = s * Math.sqrt(3);
      const ih = s;
      const q = iw / 4;
      const kSlope = 1 / Math.sqrt(3);
      const startN = Math.max(0, Math.floor((x0 - 3 * q) / iw));
      for (let n = startN; ; n++) {
        const vx1 = n * iw + q;
        const vx2 = n * iw + 3 * q;
        if (vx1 > x1) break;
        if (vx1 >= x0 && vx1 <= x1) linePath += `M${r2(vx1)} ${r2(yStart)}V${r2(y1)}`;
        if (vx2 >= x0 && vx2 <= x1) linePath += `M${r2(vx2)} ${r2(yStart)}V${r2(y1)}`;
      }
      const mPlusMin = Math.floor((yStart - top - kSlope * (x1 - q)) / ih);
      const mPlusMax = Math.ceil((y1 - top - kSlope * (x0 - q)) / ih);
      for (let m = mPlusMin; m <= mPlusMax; m++) {
        linePath += clipLineToBox(top + m * ih - kSlope * q, kSlope, x0, yStart, x1, y1);
      }
      const mMinusMin = Math.floor((yStart - top + kSlope * (x0 - q)) / ih);
      const mMinusMax = Math.ceil((y1 - top + kSlope * (x1 - q)) / ih);
      for (let m = mMinusMin; m <= mMinusMax; m++) {
        linePath += clipLineToBox(top + m * ih + kSlope * q, -kSlope, x0, yStart, x1, y1);
      }
    }
  }

  const sw = r2(lineWidth * (tile.weight || 1));
  const op = r2(lineOpacity);
  const linesEl = linePath
    ? `<path d="${linePath}" fill="none" stroke="${col.line}" stroke-width="${sw}" stroke-opacity="${op}"/>`
    : '';
  const dotsEl = dotPath
    ? `<path d="${dotPath}" fill="${col.dot}" fill-opacity="${op}" stroke="none"/>`
    : '';
  const marginEl = p.margin && marginX >= x0 && marginX <= x1 && y1 > yStart
    ? `<line x1="${r2(marginX)}" y1="${r2(yStart)}" x2="${r2(marginX)}" y2="${r2(y1)}" stroke="${MARGIN_COLOR}" stroke-width="${r2(lineWidth)}" stroke-opacity="${r2(Math.max(op, 0.7))}"/>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" ${size} aria-hidden="true">${linesEl}${dotsEl}${marginEl}</svg>`;
}

/** Zeilen-/Rasterpositionen (y) zwischen y0 und y1 – Hilfe für Tests und ggf. späteres Einrasten. */
export function patternRows(patternId, y0, y1) {
  const p = patternInfo(patternId);
  const out = [];
  if (p.kind === 'lines' || p.kind === 'grid' || p.kind === 'dots') {
    const first = p.kind === 'lines' ? PAPER_TOP + p.step : PAPER_TOP;
    const start = Math.max(0, Math.ceil((y0 - first) / p.step));
    for (let i = start; ; i++) {
      const y = first + i * p.step;
      if (y > y1) break;
      out.push(y);
    }
  }
  return out;
}
