import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_HTML_BYTES, IFRAME_SANDBOX, checkHtmlSize, clampEmbedSize, decodeDataUrl, describeHtmlBox, htmlBoxDataId,
  htmlBoxInnerHtml, isHtmlBoxDataId, isHtmlFile, parseHtmlBoxDataId, parsePreviewDataId, previewDataId, resizeBy,
  resolveEmbedSize,
} from '../../src/renderer/html-embed/logic.js';
import { collectReferencedParts, isMediaBoxDataId } from '../../src/renderer/media/logic.js';
import { diffContainer, newMediaBoxCommand } from '../../src/renderer/patch.js';
import {
  SANDBOX_FLAGS, buildEmbedCsp, clampPreviewSize, createThrottle, embedResponseHeaders, embedUrl, guessCharset, parseEmbedUrl,
} from '../../src/main/html-embed/logic.js';

const ID = '0123456789abcdef';

test('Kennung am div: kodieren und lesen (mit Größe, ohne Größe, fremd)', () => {
  const d = htmlBoxDataId(ID, 640, 420);
  assert.equal(d, `kl-html-${ID}-640x420`);
  assert.deepEqual(parseHtmlBoxDataId(d), { id: ID, width: 640, height: 420 });
  assert.deepEqual(parseHtmlBoxDataId(`kl-html-${ID}`), { id: ID, width: null, height: null });
  assert.equal(parseHtmlBoxDataId('kl-htmlimg-0123456789abcdef'), null);
  assert.equal(parseHtmlBoxDataId('kl-mediabox-0123456789abcdef'), null);
  assert.equal(parseHtmlBoxDataId('kl-html-<script>'), null);
  assert.equal(isHtmlBoxDataId(d), true);
  assert.equal(isMediaBoxDataId(d), false); // eigene Kennung, keine normale Medienbox
  assert.throws(() => htmlBoxDataId('x y', 10, 10));
  // Größe wird beim Kodieren begrenzt
  assert.equal(htmlBoxDataId(ID, 99999, 5), `kl-html-${ID}-1600x100`);
});

test('Kennung am Vorschaubild: Netzwerk-Freigabe', () => {
  assert.equal(previewDataId(ID), `kl-htmlimg-${ID}`);
  assert.equal(previewDataId(ID, { network: true }), `kl-htmlimg-${ID}-net`);
  assert.deepEqual(parsePreviewDataId(`kl-htmlimg-${ID}-net`), { id: ID, network: true });
  assert.deepEqual(parsePreviewDataId(`kl-htmlimg-${ID}`), { id: ID, network: false });
  assert.equal(parsePreviewDataId('kl-ink-abc'), null);
});

test('Größe: Vorschaubild vor Kennung vor Standard, begrenzt', () => {
  const marker = parseHtmlBoxDataId(`kl-html-${ID}-640x420`);
  assert.deepEqual(resolveEmbedSize({ marker, imgWidth: '500', imgHeight: '300' }), { width: 500, height: 300 });
  assert.deepEqual(resolveEmbedSize({ marker }), { width: 640, height: 420 });
  assert.deepEqual(resolveEmbedSize({}), { width: 640, height: 420 });
  assert.deepEqual(clampEmbedSize(10, 99999), { width: 160, height: 1600 });
  assert.deepEqual(resizeBy(640, 420, -1000, 80), { width: 160, height: 500 });
});

test('Dateityp und Größenlimit', () => {
  assert.equal(isHtmlFile('a.html'), true);
  assert.equal(isHtmlFile('A.HTM'), true);
  assert.equal(isHtmlFile('x', 'text/html; charset=utf-8'), true);
  assert.equal(isHtmlFile('bild.png', 'image/png'), false);
  assert.equal(checkHtmlSize(1000).ok, true);
  assert.equal(checkHtmlSize(0).ok, false);
  const big = checkHtmlSize(MAX_HTML_BYTES + 1);
  assert.equal(big.ok, false);
  assert.match(big.message, /zu groß/);
  assert.equal(checkHtmlSize(MAX_HTML_BYTES).ok, true);
});

test('Einfügen: Befehl mit Vorschaubild + Anhang, beide Teile referenziert', () => {
  const html = htmlBoxInnerHtml({ id: ID, previewPart: 'hpA', htmlPart: 'hB', width: 640, height: 420, name: 'zähler "x".html' });
  const cmd = newMediaBoxCommand({ dataId: htmlBoxDataId(ID, 640, 420), left: 100, top: 300, width: 640, html });
  assert.equal(cmd.target, 'body');
  assert.equal(cmd.action, 'append');
  assert.match(cmd.content, /^<div data-id="kl-html-0123456789abcdef-640x420" style="position:absolute;left:100px;top:300px;width:640px">/);
  assert.match(cmd.content, /<img [^>]*data-id="kl-htmlimg-0123456789abcdef"[^>]*height="420"[^>]*src="name:hpA"[^>]*width="640"/);
  assert.match(cmd.content, /<object data="name:hB" data-attachment="zähler &quot;x&quot;.html" type="text\/html"><\/object>/);
  assert.deepEqual([...collectReferencedParts([cmd])].sort(), ['hB', 'hpA']);
});

test('Größe ändern (gespeichert): nur das Vorschaubild wird ersetzt, der Anhang bleibt', () => {
  const img = { id: 'img:{a}{1}', html: htmlBoxInnerHtml({ id: ID, previewPart: 'p1', htmlPart: 'h1', width: 640, height: 420, name: 'a.html' }).split('<object')[0] };
  const obj = { id: 'object:{a}{2}', html: '<object data="https://graph/x/$value" data-attachment="a.html" type="text/html"></object>' };
  const newImg = { id: img.id, html: img.html.replace('height="420"', 'height="300"').replace('name:p1', 'name:p2') };
  const cmds = diffContainer('div:{box}', [img, obj], [newImg, obj]);
  assert.deepEqual(cmds, [{ target: 'img:{a}{1}', action: 'replace', content: newImg.html }]);
});

test('Entfernen (gespeichert): Bild und Anhang per replace ""', () => {
  const cmds = diffContainer('div:{box}', [{ id: 'img:{1}', html: '<img>' }, { id: 'object:{2}', html: '<object></object>' }], []);
  assert.deepEqual(cmds, [
    { target: 'img:{1}', action: 'replace', content: '' },
    { target: 'object:{2}', action: 'replace', content: '' },
  ]);
});

test('Geladene Box: live oder Rückfall (Kennung fehlt, Anhang fehlt)', () => {
  const dataId = `kl-html-${ID}-640x420`;
  const live = describeHtmlBox({
    dataId,
    img: { dataId: `kl-htmlimg-${ID}-net`, width: '480', height: '320' },
    object: { name: 'a.html', resId: '0-abc!1' },
  });
  assert.deepEqual(live, { live: true, id: ID, width: 480, height: 320, network: true, name: 'a.html', source: { resId: '0-abc!1' } });
  const demo = describeHtmlBox({ dataId, img: null, object: { name: 'b.html', dataUrl: 'data:text/html;base64,PHA+' } });
  assert.equal(demo.live, true);
  assert.deepEqual(demo.source, { dataUrl: 'data:text/html;base64,PHA+' });
  assert.equal(demo.width, 640);
  // OneNote hat die Kennung verloren → normales Bild + Anhang-Chip
  assert.deepEqual(describeHtmlBox({ dataId: '', object: { name: 'a.html', resId: 'x' } }), { live: false, reason: 'keine Kennung' });
  assert.equal(describeHtmlBox({ dataId, img: { dataId: 'x' }, object: null }).live, false);
  assert.equal(describeHtmlBox({ dataId, object: { name: 'a.html' } }).live, false);
});

test('data:-URI dekodieren (base64 und Prozent-kodiert)', () => {
  const a = decodeDataUrl('data:text/html;base64,PGI+w6Q8L2I+');
  assert.equal(a.type, 'text/html');
  assert.equal(new TextDecoder().decode(a.bytes), '<b>ä</b>');
  const b = decodeDataUrl('data:text/html;charset=utf-8,%3Cp%3Ehi%3C%2Fp%3E');
  assert.equal(new TextDecoder().decode(b.bytes), '<p>hi</p>');
  assert.equal(decodeDataUrl('https://x'), null);
});

test('Sandbox: iframe und CSP gleich, ohne allow-same-origin', () => {
  assert.equal(IFRAME_SANDBOX, SANDBOX_FLAGS.join(' '));
  assert.ok(!IFRAME_SANDBOX.includes('allow-same-origin'));
  assert.ok(!IFRAME_SANDBOX.includes('allow-top-navigation'));
});

test('CSP: ohne Netz kein Nachladen/Verbinden, mit Netz nur http(s)/ws(s)', () => {
  const off = buildEmbedCsp();
  assert.match(off, /default-src 'none'/);
  assert.match(off, /connect-src 'none'/);
  assert.match(off, /script-src 'unsafe-inline' 'unsafe-eval' data: blob:;/);
  assert.match(off, /form-action 'none'/);
  assert.match(off, /frame-src 'none'/);
  assert.match(off, /sandbox allow-scripts allow-forms/);
  assert.ok(!/https:|\*/.test(off));
  const on = buildEmbedCsp({ network: true });
  assert.match(on, /connect-src https: http: wss: ws:/);
  assert.ok(!on.includes('*'), 'kein *, sonst wäre kladde-html: (eigenes Schema) erreichbar');
  assert.ok(!on.includes('kladde-res'));
  const h = embedResponseHeaders({ charset: 'utf-8' });
  assert.equal(h['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(embedResponseHeaders({ charset: '' })['Content-Type'], 'text/html');
});

test('Zeichensatz, URL und Vorschau-Maße', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(guessCharset(enc('<!doctype html><meta charset="utf-8">')), 'utf-8');
  assert.equal(guessCharset(enc('<p>ohne Angabe</p>')), 'utf-8');
  assert.equal(guessCharset(enc('<meta charset="iso-8859-1">')), '');
  assert.equal(guessCharset(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c])), 'utf-8');
  const tok = 'a'.repeat(32);
  assert.deepEqual(parseEmbedUrl(embedUrl(tok)), { token: tok, path: '/' });
  assert.equal(parseEmbedUrl('kladde-html://kurz/'), null);
  assert.equal(parseEmbedUrl(`kladde-res://${tok}/`), null);
  assert.deepEqual(clampPreviewSize(5, 99999), { width: 80, height: 2400 });
});

test('Externe Links aus Einbettungen werden gedrosselt', () => {
  let t = 0;
  const allow = createThrottle(1000, () => t);
  assert.equal(allow(), true);
  t = 500;
  assert.equal(allow(), false);
  t = 1600;
  assert.equal(allow(), true);
  // höchstens 5 je Minute
  for (const x of [3000, 5000, 7000]) { t = x; assert.equal(allow(), true); }
  t = 9000;
  assert.equal(allow(), false);
  t = 61000;
  assert.equal(allow(), true);
});
