import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_FILE_FILTERS,
  appendCode,
  countLines,
  decodeCodeBytes,
  exportFilename,
  extensionForLanguage,
  isCodeFilename,
  languageForFilename,
  limitCode,
  looksBinary,
  normalizeImportedText,
  prepareCodeImport,
} from '../../src/renderer/code/datei.js';
import { CODE_LANGUAGES } from '../../src/renderer/code/highlight.js';
import { codeToOneNoteHtml, oneNoteHtmlToCode } from '../../src/renderer/code/logic.js';

const utf8 = (s) => new TextEncoder().encode(s);

test('Dateiendung → Sprache (nur IDs aus der Sprachauswahl)', () => {
  const cases = {
    'a.py': 'python', 'Main.java': 'java', 'x.c': 'c', 'x.h': 'c',
    'x.cpp': 'cpp', 'x.hpp': 'cpp', 'x.cc': 'cpp', 'Prog.cs': 'csharp',
    'a.js': 'typescript', 'a.mjs': 'typescript', 'a.cjs': 'typescript', 'a.ts': 'typescript', 'a.tsx': 'typescript',
    'index.html': 'html', 'alt.HTM': 'html', 's.css': 'css', 'q.sql': 'sql', 'run.sh': 'bash', 'x.bash': 'bash',
    'd.json': 'json', 'README.md': 'markdown', 'ff.vhd': 'vhdl', 'ff.vhdl': 'vhdl', 'm.v': 'verilog', 'm.sv': 'verilog',
    'start.s': 'x86asm', 'boot.S': 'x86asm', 'k.asm': 'x86asm', 'doc.tex': 'latex',
    'notiz.txt': 'plaintext', 'Makefile': 'plaintext', 'x.unbekannt': 'plaintext', '': 'plaintext',
    '/pfad/zu/ordner.v1/datei.py': 'python',
  };
  const ids = new Set(CODE_LANGUAGES.map((l) => l.id));
  for (const [name, lang] of Object.entries(cases)) {
    assert.equal(languageForFilename(name), lang, name);
    assert.ok(ids.has(lang), `${lang} muss in CODE_LANGUAGES stehen`);
  }
  assert.equal(isCodeFilename('a.py'), true);
  assert.equal(isCodeFilename('seite.html'), false); // HTML auf der Seite → interaktive Einbettung
  assert.equal(isCodeFilename('notiz.txt'), false);
  assert.equal(isCodeFilename('bild.png'), false);
  assert.equal(isCodeFilename('brief.pdf'), false);
  assert.ok(CODE_FILE_FILTERS[0].extensions.includes('py'));
  assert.deepEqual(CODE_FILE_FILTERS.at(-1), { name: 'Alle Dateien', extensions: ['*'] });
});

test('Export: Endung je Sprache und Dateiname', () => {
  assert.equal(extensionForLanguage('python'), 'py');
  assert.equal(extensionForLanguage('typescript'), 'js');
  assert.equal(extensionForLanguage('csharp'), 'cs');
  assert.equal(extensionForLanguage('x86asm'), 'asm');
  assert.equal(extensionForLanguage('auto'), 'txt');
  assert.equal(exportFilename('', 'vhdl'), 'code.vhd');
  assert.equal(exportFilename('  Main.java ', 'python'), 'Main.java');
  assert.equal(exportFilename('../../etc/x.py', 'python'), 'x.py');
});

test('Dekodierung: UTF-8 mit BOM, Windows-1252/Latin-1-Rückfall, UTF-16', () => {
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('print("Grüße")')]);
  assert.deepEqual(decodeCodeBytes(withBom), { ok: true, text: 'print("Grüße")', encoding: 'UTF-8' });

  // „Größe = 5 €“ in Windows-1252 (ö=F6, ß=DF, €=80) – ungültiges UTF-8
  const cp1252 = new Uint8Array([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x20, 0x3d, 0x20, 0x35, 0x20, 0x80]);
  assert.deepEqual(decodeCodeBytes(cp1252), { ok: true, text: 'Größe = 5 €', encoding: 'Windows-1252' });

  const le = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0xe4, 0x00]);
  assert.deepEqual(decodeCodeBytes(le), { ok: true, text: 'aä', encoding: 'UTF-16' });
});

test('Binärdateien werden abgelehnt (NUL-Bytes / viele Steuerzeichen)', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.equal(looksBinary(png), true);
  assert.deepEqual(decodeCodeBytes(png), { ok: false, reason: 'binary' });
  assert.deepEqual(prepareCodeImport(png, 'bild.py'), { ok: false, reason: 'binary' });
  const ctrl = new Uint8Array(100).fill(0x01);
  assert.equal(looksBinary(ctrl), true);
  assert.equal(looksBinary(utf8('int main() {\n\treturn 0;\n}\n')), false);
  assert.equal(looksBinary(new Uint8Array(0)), false);
});

test('Normalisierung: CRLF/CR → LF, Tab → 4 Leerzeichen, Steuerzeichen raus, ein Schluss-Umbruch weg', () => {
  assert.equal(normalizeImportedText('a\r\n\tb\rc\r\n'), 'a\n    b\nc');
  assert.equal(normalizeImportedText('﻿x\f\u0007y\n\n'), 'xy\n');
  const r = prepareCodeImport(utf8('def f():\r\n\treturn 1\r\n'), 'f.py');
  assert.equal(r.ok, true);
  assert.equal(r.code, 'def f():\n    return 1');
  assert.equal(r.lang, 'python');
  assert.equal(r.lines, 2);
  assert.equal(r.tooLarge, false);
  assert.equal(r.limited, null);
  // Leere Datei ist erlaubt
  const leer = prepareCodeImport(new Uint8Array(0), 'leer.c');
  assert.equal(leer.ok, true);
  assert.equal(leer.code, '');
  assert.equal(leer.lines, 0);
});

test('Größenbegrenzung: Zeilen- und Zeichengrenze, Kürzung an Zeilengrenzen', () => {
  const many = Array.from({ length: 25 }, (_, i) => `zeile ${i + 1}`).join('\n');
  const r = prepareCodeImport(utf8(many), 'x.txt', { maxLines: 10 });
  assert.equal(r.tooLarge, true);
  assert.equal(r.lines, 25);
  assert.equal(r.limited.lines, 10);
  assert.equal(r.limited.code.split('\n').at(-1), 'zeile 10');

  const byChars = limitCode('aaaa\nbbbb\ncccc', { maxChars: 11, maxLines: 100 });
  assert.deepEqual(byChars, { code: 'aaaa\nbbbb', lines: 2, truncated: true });
  // Erste Zeile allein zu lang (minifiziert) → hart gekürzt
  const mini = limitCode('x'.repeat(50), { maxChars: 20, maxLines: 100 });
  assert.equal(mini.code.length, 20);
  assert.equal(mini.truncated, true);
  // Unter der Grenze: unverändert
  assert.deepEqual(limitCode('a\nb', { maxChars: 100, maxLines: 100 }), { code: 'a\nb', lines: 2, truncated: false });

  assert.deepEqual(prepareCodeImport(new Uint8Array(30), 'a.py', { hardMaxBytes: 10 }), { ok: false, reason: 'huge' });
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a\n'), 2);
});

test('Anhängen fügt in neuer Zeile an', () => {
  assert.equal(appendCode('', 'b'), 'b');
  assert.equal(appendCode('a', ''), 'a');
  assert.equal(appendCode('a', 'b'), 'a\nb');
  assert.equal(appendCode('a\n', 'b'), 'a\nb');
});

test('Importierter Code übersteht den OneNote-Rundweg (inkl. Latin-1 und großer Datei)', () => {
  const cp = new Uint8Array([...utf8('-- K'), 0xfc, ...utf8('hlschrank\r\nSELECT * FROM t WHERE a < 3;\r\n')]);
  const r = prepareCodeImport(cp, 'abfrage.sql');
  assert.equal(r.encoding, 'Windows-1252');
  const back = oneNoteHtmlToCode(codeToOneNoteHtml({ id: 'imp1', lang: r.lang, code: r.code }));
  assert.deepEqual(back, { id: 'imp1', lang: 'sql', code: '-- Kühlschrank\nSELECT * FROM t WHERE a < 3;' });

  const unit = 'class Foo:\n\tdef bar(self, x):\n\t\treturn f"<{x}> & ok"\n\n';
  const big = prepareCodeImport(utf8(unit.repeat(500)), 'gross.py');
  assert.equal(big.lines, 2000);
  const t0 = performance.now();
  const html = codeToOneNoteHtml({ id: 'big', lang: big.lang, code: big.code });
  const dt = performance.now() - t0;
  assert.equal(oneNoteHtmlToCode(html).code, big.code);
  assert.ok(dt < 2000, `2000 Zeilen hervorheben dauerte ${dt.toFixed(0)} ms`);
});
