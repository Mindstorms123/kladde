import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_BG,
  codeToOneNoteHtml,
  formatCodeDataId,
  handlePairKey,
  hljsHtmlToInlineLines,
  indentCode,
  newlineWithIndent,
  oneNoteHtmlToCode,
  parseCodeDataId,
} from '../../src/renderer/code/logic.js';
import { CODE_LANGUAGES, highlightCode, normalizeLanguage } from '../../src/renderer/code/highlight.js';
import { diffContainer } from '../../src/renderer/patch.js';

test('Sprachauswahl deckt alle geforderten Sprachen ab und normalisiert Aliase', () => {
  const labels = CODE_LANGUAGES.map((l) => l.label);
  for (const required of ['Auto', 'Python', 'Java', 'C', 'C++', 'C#', 'HTML', 'CSS', 'SQL', 'Bash', 'JSON', 'Markdown', 'VHDL', 'Verilog', 'Assembler', 'LaTeX', 'Text']) {
    assert.ok(labels.includes(required), `Fehlende Sprache: ${required}`);
  }
  assert.ok(labels.some((l) => l.includes('JavaScript') && l.includes('TypeScript')));
  assert.equal(normalizeLanguage('js'), 'typescript');
  assert.equal(normalizeLanguage('xml'), 'html');
  assert.equal(normalizeLanguage('text'), 'plaintext');
  assert.equal(normalizeLanguage('unbekannt'), 'auto');
});

test('data-id Kodierung und Dekodierung', () => {
  const id = formatCodeDataId('abc123def', 'python');
  assert.equal(id, 'kl-code-abc123def-python');
  assert.deepEqual(parseCodeDataId(id), { id: 'abc123def', lang: 'python' });
  assert.deepEqual(parseCodeDataId('kl-code-xyz789'), { id: 'xyz789', lang: 'auto' });
  assert.equal(parseCodeDataId('kl-text-123'), null);
  assert.equal(parseCodeDataId(''), null);
});

test('Code -> OneNote-HTML -> Code: Einrückung, Tabs, Sonderzeichen und Leerzeilen bleiben exakt erhalten', () => {
  const samples = [
    {
      lang: 'python',
      raw: 'def check(a, b):\n\tif a < b and b >= 0:\n\t\treturn "x & y > \\"z\\""\n\n\treturn \'ok\'\n',
      expected: 'def check(a, b):\n    if a < b and b >= 0:\n        return "x & y > \\"z\\""\n\n    return \'ok\'\n',
    },
    {
      lang: 'html',
      raw: '<div class="box" data-x="1 & 2">\n  <span>a < b && c > d</span>\n</div>',
      expected: '<div class="box" data-x="1 & 2">\n  <span>a < b && c > d</span>\n</div>',
    },
    {
      lang: 'c',
      raw: '/* mehrzeiliger\n   Kommentar */\nint main() {\n    int x = 1;   // 3 Leerzeichen\n    return x;\n}',
      expected: '/* mehrzeiliger\n   Kommentar */\nint main() {\n    int x = 1;   // 3 Leerzeichen\n    return x;\n}',
    },
    {
      lang: 'plaintext',
      raw: '\n  vorne\n\nmitte  mit   vielen    Leerzeichen  \nhinten \n   \n',
      expected: '\n  vorne\n\nmitte  mit   vielen    Leerzeichen  \nhinten \n   \n',
    },
    {
      lang: 'python',
      raw: '',
      expected: '',
    },
  ];

  for (const s of samples) {
    const html = codeToOneNoteHtml({ id: 'deadbeef1234', lang: s.lang, code: s.raw });
    assert.ok(html.includes(`background-color:${CODE_BG}`), 'Heller Hintergrund muss gesetzt sein');
    assert.ok(html.includes(`data-id="kl-code-deadbeef1234-${s.lang}"`), 'data-id muss gesetzt sein');
    const parsed = oneNoteHtmlToCode(html);
    assert.deepEqual(parsed, { id: 'deadbeef1234', lang: s.lang, code: s.expected });
  }
});

test('Inline-Farben werden für Syntax-Tokens erzeugt und über Zeilenumbrüche sauber geschlossen', () => {
  const { html: cHtml } = highlightCode('/* a\nb */\nint f() { return 42; }', 'c');
  const cLines = hljsHtmlToInlineLines(cHtml);
  assert.equal(cLines.length, 3);
  assert.match(cLines[0], /^<span style="color:#6a737d">\/\* a<\/span>$/);
  assert.match(cLines[1], /^<span style="color:#6a737d">b \*\/<\/span>$/);

  const { html: pyHtml } = highlightCode('"""a\nb"""\ndef f():\n    return 42', 'python');
  const pyLines = hljsHtmlToInlineLines(pyHtml);
  assert.equal(pyLines.length, 4);
  assert.match(pyLines[0], /^<span style="color:#032f62">&quot;&quot;&quot;a<\/span>$/);
  assert.match(pyLines[1], /^<span style="color:#032f62">b&quot;&quot;&quot;<\/span>$/);
  assert.match(pyLines[2], /<span style="color:#d73a49">def<\/span>/);
  assert.match(pyLines[3], /^&nbsp;&nbsp;&nbsp;&nbsp;<span style="color:#d73a49">return<\/span> <span style="color:#005cc5">42<\/span>$/);
});

test('Rückweg aus typischem Microsoft-Graph-Output (IDs, rgb(), UTF-8 NBSP, <br />, Formatierung)', () => {
  const graphHtml = `<table id="table:{a1}{10}" data-id="kl-code-99887766-cpp" border="1" cellspacing="0" style="border-collapse:collapse;background-color:rgb(246, 248, 250)">
    <tbody id="tbody:{a1}{11}">
      <tr id="tr:{a1}{12}">
        <td id="td:{a1}{13}" style="border:1px solid rgb(208, 215, 222);padding:10px 12px">
          <p id="p:{a1}{14}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt"><span style="color:rgb(0, 92, 197)">#include</span> <span style="color:rgb(3, 47, 98)">&lt;iostream&gt;</span></p>
          <p id="p:{a1}{15}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt"><br /></p>
          <p id="p:{a1}{16}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt"><span style="color:#d73a49">int</span> main() {</p>
          <p id="p:{a1}{17}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt">\u00a0\u00a0\u00a0\u00a0std::cout &lt;&lt; &quot;A &amp; B&quot;;</p>
          <p id="p:{a1}{18}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt"></p>
          <p id="p:{a1}{19}" style="font-family:'Courier New';font-size:10pt;margin-top:0pt;margin-bottom:0pt">}</p>
        </td>
      </tr>
    </tbody>
  </table>`;

  const parsed = oneNoteHtmlToCode(graphHtml);
  assert.deepEqual(parsed, {
    id: '99887766',
    lang: 'cpp',
    code: '#include <iostream>\n\nint main() {\n    std::cout << "A & B";\n\n}',
  });
});

test('Nicht erkannte oder in OneNote umgebaute Tabellen fallen sauber zurück (null)', () => {
  // Ohne kl-code data-id
  assert.equal(oneNoteHtmlToCode('<table><tr><td><p>Normal</p></td></tr></table>'), null);
  // Mehrere Zellen (in OneNote erweitert)
  assert.equal(oneNoteHtmlToCode('<table data-id="kl-code-123-python"><tr><td>a</td><td>b</td></tr></table>'), null);
  // Bild in der Zelle
  assert.equal(oneNoteHtmlToCode('<table data-id="kl-code-123-python"><tr><td><img src="x"></td></tr></table>'), null);
});

test('diffContainer erkennt selbst einzelne Leerzeichen-Änderungen (inkl. U+00A0)', () => {
  const html2 = codeToOneNoteHtml({ id: 'abc', lang: 'python', code: '  x = 1' });
  const html3 = codeToOneNoteHtml({ id: 'abc', lang: 'python', code: '   x = 1' });
  const rawNbsp2 = html2.replace(/&nbsp;/g, '\u00a0');
  const rawNbsp3 = html3.replace(/&nbsp;/g, '\u00a0');

  assert.deepEqual(diffContainer('div:{1}', [{ id: 'table:{1}', html: html2 }], [{ id: 'table:{1}', html: html2 }]), []);
  const cmds = diffContainer('div:{1}', [{ id: 'table:{1}', html: rawNbsp2 }], [{ id: 'table:{1}', html: rawNbsp3 }]);
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].action, 'replace');
  assert.equal(cmds[0].target, 'table:{1}');
});

test('Editor-Logik: Tab/Umschalt+Tab, Enter-Einrückung und automatische Klammerpaare', () => {
  // Einzelzeilen-Tab
  assert.deepEqual(indentCode('x = 1', 0, 0, false), { code: '    x = 1', selStart: 4, selEnd: 4 });
  // Mehrzeilen-Tab + Shift+Tab
  const multi = indentCode('a\nb\n', 0, 4, false);
  assert.equal(multi.code, '    a\n    b\n');
  const out = indentCode('    a\n  b', 4, 9, true);
  assert.equal(out.code, 'a\nb');
  assert.equal(out.selStart, 0);
  assert.equal(out.selEnd, 3);

  // Enter übernimmt Einrückung
  const nl = newlineWithIndent('    if ok:\n        pass', 23, 23);
  assert.equal(nl.code, '    if ok:\n        pass\n        ');
  assert.equal(nl.selStart, 32);

  // Klammerpaare
  assert.deepEqual(handlePairKey('foo', 3, 3, '('), { code: 'foo()', selStart: 4, selEnd: 4 });
  assert.deepEqual(handlePairKey('foo()', 4, 4, ')'), { code: 'foo()', selStart: 5, selEnd: 5 });
  assert.deepEqual(handlePairKey('foo()', 4, 4, 'Backspace'), { code: 'foo', selStart: 3, selEnd: 3 });
  assert.deepEqual(handlePairKey('x', 0, 1, '"'), { code: '"x"', selStart: 1, selEnd: 2 });
  assert.equal(handlePairKey('don', 3, 3, "'"), null);
});

test('Weitere Sprachen (VHDL, Verilog, Assembler, LaTeX, SQL, Bash, JSON, Markdown) werden hervorgehoben', () => {
  for (const [lang, sample] of [
    ['vhdl', 'entity ff is port(clk : in std_logic); end entity;'],
    ['verilog', 'module m(input logic clk); always_ff @(posedge clk) q <= d; endmodule'],
    ['x86asm', 'mov eax, 1\nret'],
    ['latex', '\\section{Titel}\n\\frac{1}{2}'],
    ['sql', 'SELECT id FROM users WHERE active = 1;'],
    ['bash', 'if [ -f "$1" ]; then echo "ok"; fi'],
    ['json', '{"ok": true, "n": 42}'],
    ['markdown', '# Überschrift\n**fett**'],
  ]) {
    const html = codeToOneNoteHtml({ id: 't1', lang, code: sample });
    const back = oneNoteHtmlToCode(html);
    assert.equal(back.code, sample);
    assert.equal(back.lang, lang);
  }
});
