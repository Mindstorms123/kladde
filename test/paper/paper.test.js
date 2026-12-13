import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAPER_PATTERNS, PAPER_TOP, PX_PER_MM, normalizePaper, samePaper, paperLabel, patternTile, paperSvgMarkup, paperVectorSvgMarkup, patternRows,
} from '../../src/renderer/paper/patterns.js';
import {
  needsInkAttachmentUpdate, attachmentHasContent, resolvePaper, loadDefaultPaper, saveDefaultPaper,
} from '../../src/renderer/paper/model.js';

const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('normalizePaper: gültige, ungültige und „ohne“-Einstellungen', () => {
  assert.deepEqual(normalizePaper({ pattern: 'grid-5' }), { pattern: 'grid-5', color: 'blue', margin: false });
  assert.deepEqual(normalizePaper({ pattern: 'lines-college', color: 'grey', margin: true }), { pattern: 'lines-college', color: 'grey', margin: true });
  assert.deepEqual(normalizePaper({ pattern: 'dots', color: 'pink', margin: 'ja' }), { pattern: 'dots', color: 'blue', margin: false });
  assert.equal(normalizePaper({ pattern: 'none', color: 'grey' }), null);
  assert.equal(normalizePaper({ pattern: 'hexagon-zukunft' }), null);
  assert.equal(normalizePaper(null), null);
  assert.equal(normalizePaper('grid-5'), null);
});

test('samePaper vergleicht normalisiert', () => {
  assert.ok(samePaper(null, undefined));
  assert.ok(samePaper(null, { pattern: 'none' }));
  assert.ok(samePaper({ pattern: 'grid-5' }, { pattern: 'grid-5', color: 'blue', margin: false }));
  assert.ok(!samePaper({ pattern: 'grid-5' }, { pattern: 'grid-5', margin: true }));
  assert.ok(!samePaper({ pattern: 'grid-5' }, null));
  assert.ok(!samePaper({ pattern: 'grid-5', color: 'grey' }, { pattern: 'grid-5' }));
});

test('paperLabel', () => {
  assert.equal(paperLabel(null), 'Ohne');
  assert.equal(paperLabel({ pattern: 'grid-5', margin: true }), 'Kariert · Rand');
});

test('Kariert 5 mm: Kachel = 5 mm, Linien in der Kachelmitte, oberste Linie auf PAPER_TOP', () => {
  const t = patternTile('grid-5');
  near(t.width, 5 * PX_PER_MM);
  near(t.height, 5 * PX_PER_MM);
  assert.equal(t.lines.length, 2);
  const [hz, vt] = t.lines;
  near(hz.y1, t.height / 2); near(hz.y2, t.height / 2);
  near(vt.x1, t.width / 2); near(vt.x2, t.width / 2);
  // Seitenkoordinate der Linie = offsetY + y in der Kachel
  near(t.offsetY + hz.y1, PAPER_TOP);
  assert.ok(t.clipTop < 0, 'oberste Linie liegt vollständig in der Musterfläche');
  assert.ok(t.crisp);
});

test('Liniert: erste Linie eine Zeile unter PAPER_TOP, Abstände eng < normal < weit', () => {
  const steps = ['lines-narrow', 'lines-college', 'lines-wide'].map((id) => {
    const t = patternTile(id);
    assert.equal(t.lines.length, 1);
    near(t.offsetY + t.lines[0].y1, PAPER_TOP + t.height);
    assert.ok(PAPER_TOP + t.clipTop < PAPER_TOP + t.height, 'erste Linie liegt innerhalb der Fläche');
    assert.ok(t.offsetY + t.lines[0].y1 - t.height < PAPER_TOP + t.clipTop, 'Linie auf PAPER_TOP selbst wird abgeschnitten');
    return t.height;
  });
  assert.ok(steps[0] < steps[1] && steps[1] < steps[2]);
  near(steps[1], 7.1 * PX_PER_MM);
});

test('patternRows liefert regelmäßige Zeilen passend zur Kachel', () => {
  const rows = patternRows('lines-college', 0, PAPER_TOP + 5 * 26.84);
  assert.equal(rows.length, 5);
  near(rows[0], PAPER_TOP + 7.1 * PX_PER_MM);
  for (let i = 1; i < rows.length; i++) near(rows[i] - rows[i - 1], 7.1 * PX_PER_MM);
  assert.deepEqual(patternRows('none', 0, 1000), []);
  const grid = patternRows('grid-5', 0, PAPER_TOP + 1);
  assert.deepEqual(grid, [PAPER_TOP]);
});

test('Notenlinien: 5 Linien mit gleichem Abstand, zentriert in der Periode', () => {
  const t = patternTile('staff');
  assert.equal(t.lines.length, 5);
  const ys = t.lines.map((l) => l.y1);
  for (let i = 1; i < 5; i++) near(ys[i] - ys[i - 1], 2 * PX_PER_MM);
  near(ys[0], t.height - ys[4]);
});

test('Isometrisch: Schrägen unter ±30°, Kachel passt (Periode √3·s × s)', () => {
  const t = patternTile('iso');
  near(t.width / t.height, Math.sqrt(3), 0.01);
  const diag = t.lines.filter((l) => l.x1 !== l.x2);
  assert.equal(diag.length, 4);
  for (const l of diag) {
    const ang = Math.abs(Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180 / Math.PI);
    near(ang, 30, 0.2);
  }
  // Fortsetzung über den Kachelrand: Ende einer Schräge rechts = Anfang einer Schräge links (mod Höhe)
  const plus = diag.filter((l) => l.y2 > l.y1);
  const mod = (v) => ((v % t.height) + t.height) % t.height;
  near(mod(plus[0].y2), mod(plus[0].y1 + t.width / Math.sqrt(3)));
  for (const l of plus) assert.ok(plus.some((m) => Math.abs(mod(m.y1) - mod(l.y2)) < 0.05));
  const vert = t.lines.filter((l) => l.x1 === l.x2);
  near(vert[1].x1 - vert[0].x1, t.width / 2);
});

test('Alle Muster haben positive Kachelmaße; Punkte haben Kreise', () => {
  for (const p of PAPER_PATTERNS) {
    const t = patternTile(p.id);
    if (p.id === 'none') { assert.equal(t, null); continue; }
    assert.ok(t.width > 0 && t.height > 0, p.id);
    assert.ok(t.lines.length + t.dots.length > 0, p.id);
  }
  assert.equal(patternTile('dots').dots.length, 1);
});

test('paperSvgMarkup: Muster, Farbe, Randlinie; leer bei „ohne“', () => {
  const none = paperSvgMarkup(null);
  assert.ok(!none.includes('<pattern'));
  const svg = paperSvgMarkup({ pattern: 'grid-5', color: 'grey', margin: true }, { id: 'x1' });
  assert.match(svg, /<pattern id="x1" patternUnits="userSpaceOnUse"/);
  assert.match(svg, /fill="url\(#x1\)"/);
  assert.match(svg, /stroke="#c4c0b6"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /<line x1="40" y1="100" x2="40" y2="100%" stroke="#e3a3a0"/);
  const noMargin = paperSvgMarkup({ pattern: 'grid-5' });
  assert.ok(!noMargin.includes('#e3a3a0'));
  // Skaliert (Menü-Vorschau)
  const small = paperSvgMarkup({ pattern: 'grid-5' }, { width: 30, height: 30, top: 0, scale: 0.5, id: 'v' });
  assert.match(small, /width="9\.45" height="9\.45"/);
});

test('paperVectorSvgMarkup: reine Vektorlinien/-punkte ohne <pattern> und ohne crispEdges', () => {
  const none = paperVectorSvgMarkup(null, { width: 200, height: 200 });
  assert.ok(!none.includes('<path') && !none.includes('<pattern'));

  for (const id of ['lines-college', 'grid-5', 'dots', 'staff', 'iso']) {
    const svg = paperVectorSvgMarkup({ pattern: id, color: 'blue', margin: true }, { width: 300, height: 400 });
    assert.ok(!svg.includes('<pattern'), `${id}: kein <pattern>`);
    assert.ok(!svg.includes('crispEdges'), `${id}: kein crispEdges`);
    assert.match(svg, /<path d="M/, `${id}: enthält Vektor-<path>`);
    assert.match(svg, /<line x1="40" y1="100" x2="40" y2="400" stroke="#e3a3a0"/, `${id}: Randlinie als Vektor`);
  }
  const grid = paperVectorSvgMarkup({ pattern: 'grid-5', color: 'grey' }, { width: 794, height: 1123 });
  assert.match(grid, /stroke="#c4c0b6" stroke-width="0\.4" stroke-opacity="0\.55"/);
});

test('needsInkAttachmentUpdate: Striche oder geändertes Papier', () => {
  assert.equal(needsInkAttachmentUpdate({ strokeCommandCount: 0, paper: null, paperBase: null }), false);
  assert.equal(needsInkAttachmentUpdate({ strokeCommandCount: 2, paper: null, paperBase: null }), true);
  assert.equal(needsInkAttachmentUpdate({ strokeCommandCount: 0, paper: { pattern: 'grid-5' }, paperBase: null }), true);
  assert.equal(needsInkAttachmentUpdate({ strokeCommandCount: 0, paper: null, paperBase: { pattern: 'grid-5' } }), true);
  assert.equal(needsInkAttachmentUpdate({ strokeCommandCount: 0, paper: { pattern: 'grid-5' }, paperBase: { pattern: 'grid-5', color: 'blue' } }), false);
});

test('attachmentHasContent: Papier ohne Striche behält den Anhang', () => {
  assert.equal(attachmentHasContent({}, null), false);
  assert.equal(attachmentHasContent({ g: { strokes: [] } }, null), false);
  assert.equal(attachmentHasContent({}, { pattern: 'dots' }), true);
  assert.equal(attachmentHasContent({ g: { strokes: [{}] } }, null), true);
  assert.equal(attachmentHasContent({}, { pattern: 'none' }), false);
});

test('resolvePaper: Anhang maßgeblich, ältere Anhänge ohne Feld → lokal, kein Anhang → ohne', () => {
  const local = { groups: {}, paper: { pattern: 'grid-5' } };
  assert.deepEqual(resolvePaper({ remoteInk: { groups: {}, paper: { pattern: 'dots' } }, attachmentFound: true, localInk: local }), { pattern: 'dots', color: 'blue', margin: false });
  assert.equal(resolvePaper({ remoteInk: { groups: {}, paper: null }, attachmentFound: true, localInk: local }), null);
  assert.deepEqual(resolvePaper({ remoteInk: { groups: {} }, attachmentFound: true, localInk: local }), normalizePaper(local.paper));
  assert.equal(resolvePaper({ remoteInk: null, attachmentFound: false, localInk: local }), null);
  assert.deepEqual(resolvePaper({ remoteInk: null, attachmentFound: true, localInk: local }), normalizePaper(local.paper));
  assert.deepEqual(resolvePaper({ remoteInk: null, attachmentFound: false, localInk: local, queued: true }), normalizePaper(local.paper));
});

test('resolvePaper: veralteter Cache nach lokalem Speichern behält Papier; auf anderem Gerät entfernt → null', () => {
  const saved = { groups: {}, paper: { pattern: 'grid-5', color: 'blue', margin: false }, savedAt: 2000 };
  // Cache noch älter als savedAt (oder als stale markiert), obwohl HTML noch keinen Anhang kennt → Papier bleibt
  assert.deepEqual(
    resolvePaper({ remoteInk: null, attachmentFound: false, localInk: saved, cachedAt: 1000 }),
    { pattern: 'grid-5', color: 'blue', margin: false },
  );
  assert.deepEqual(
    resolvePaper({ remoteInk: { groups: {}, paper: null }, attachmentFound: true, localInk: saved, stale: true, cachedAt: 1000 }),
    { pattern: 'grid-5', color: 'blue', margin: false },
  );
  // Cache frisch nach savedAt (cachedAt >= savedAt) und Anhang auf anderem Gerät entfernt → verschwindet weiterhin
  assert.equal(resolvePaper({ remoteInk: null, attachmentFound: false, localInk: saved, cachedAt: 3000 }), null);
  assert.equal(resolvePaper({ remoteInk: { groups: {}, paper: null }, attachmentFound: true, localInk: saved, cachedAt: 3000 }), null);
});

test('Standard-Papier für neue Seiten (localStorage)', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  assert.equal(loadDefaultPaper(storage), null);
  saveDefaultPaper(storage, { pattern: 'lines-wide', margin: true });
  assert.deepEqual(loadDefaultPaper(storage), { pattern: 'lines-wide', color: 'blue', margin: true });
  saveDefaultPaper(storage, null);
  assert.equal(loadDefaultPaper(storage), null);
  mem.set('papierStandard', '{kaputt');
  assert.equal(loadDefaultPaper(storage), null);
});
