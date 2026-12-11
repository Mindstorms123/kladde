// Reine Logik für den Datei-Import/-Export von Codeblöcken (ohne DOM): Sprache aus Endung,
// Zeichenkodierung, Binär-Erkennung, Größenbegrenzung, Normalisierung
import { normalizeCodeText } from './highlight.js';

/** Obergrenzen für einen Codeblock (mehr wird nur gekürzt übernommen). */
export const CODE_IMPORT_MAX_CHARS = 300 * 1024;
export const CODE_IMPORT_MAX_LINES = 10000;
/** Ab dieser Dateigröße wird gar nicht erst gelesen (sicher keine sinnvolle Code-Datei). */
export const CODE_IMPORT_HARD_MAX_BYTES = 20 * 1024 * 1024;

// Dateiendung → Sprach-ID der Codeblock-Auswahl (siehe CODE_LANGUAGES in highlight.js)
const EXT_LANG = {
  py: 'python', pyw: 'python', pyi: 'python',
  java: 'java',
  c: 'c', h: 'c',
  cpp: 'cpp', hpp: 'cpp', cc: 'cpp', cxx: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp',
  cs: 'csharp',
  js: 'typescript', mjs: 'typescript', cjs: 'typescript', jsx: 'typescript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  html: 'html', htm: 'html', xhtml: 'html', xml: 'html',
  css: 'css', scss: 'css',
  sql: 'sql',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  json: 'json',
  md: 'markdown', markdown: 'markdown',
  vhd: 'vhdl', vhdl: 'vhdl',
  v: 'verilog', vh: 'verilog', sv: 'verilog', svh: 'verilog',
  s: 'x86asm', asm: 'x86asm', nasm: 'x86asm',
  tex: 'latex', sty: 'latex', cls: 'latex',
  txt: 'plaintext', log: 'plaintext', csv: 'plaintext', ini: 'plaintext', cfg: 'plaintext', conf: 'plaintext',
  yml: 'plaintext', yaml: 'plaintext', toml: 'plaintext',
};
// Diese Endungen werden beim Ziehen auf die Seite NICHT automatisch zum Codeblock (bleiben Anhang)
// .html/.htm auf der Seite → interaktive Einbettung (html-embed); nur auf einem Codeblock als Text
const NOT_AUTO_CODE = new Set(['txt', 'log', 'csv', 'ini', 'cfg', 'conf', 'yml', 'yaml', 'toml', 'html', 'htm', 'xhtml']);

// Sprach-ID → Standard-Endung für „Als Datei speichern“
const LANG_EXT = {
  python: 'py', java: 'java', c: 'c', cpp: 'cpp', csharp: 'cs', typescript: 'js', javascript: 'js',
  html: 'html', xml: 'html', css: 'css', sql: 'sql', bash: 'sh', json: 'json', markdown: 'md',
  vhdl: 'vhd', verilog: 'v', x86asm: 'asm', armasm: 'asm', latex: 'tex', plaintext: 'txt',
};

/** Alle bekannten Quelltext-Endungen (für den Dateidialog-Filter). */
export const CODE_FILE_EXTENSIONS = Object.keys(EXT_LANG);

/** Filter für den Öffnen-Dialog: Quelltext zuerst, dann alle Dateien. */
export const CODE_FILE_FILTERS = [
  { name: 'Quelltext', extensions: [...CODE_FILE_EXTENSIONS, 'S'] },
  { name: 'Alle Dateien', extensions: ['*'] },
];

function extensionOf(name) {
  const base = String(name || '').trim().split(/[\\/]/).pop();
  const m = /\.([A-Za-z0-9]+)$/.exec(base);
  return m ? m[1].toLowerCase() : '';
}

/** Sprache für einen Dateinamen (unbekannte Endung → 'plaintext'). */
export function languageForFilename(name) {
  return EXT_LANG[extensionOf(name)] || 'plaintext';
}

/** Ist das eine Quelltext-Datei, die beim Ziehen auf die Seite als Codeblock statt als Anhang landen soll? */
export function isCodeFilename(name) {
  const ext = extensionOf(name);
  return !!EXT_LANG[ext] && !NOT_AUTO_CODE.has(ext);
}

/** Endung für den Export einer Sprache (Auto/Unbekannt → txt). */
export function extensionForLanguage(lang) {
  return LANG_EXT[String(lang || '').toLowerCase()] || 'txt';
}

/** Dateiname für „Als Datei speichern“: bekannter Name, sonst code.<endung>. */
export function exportFilename(knownName, lang) {
  const clean = String(knownName || '').trim().split(/[\\/]/).pop().replace(/[\u0000-\u001f]/g, '');
  if (clean) return clean;
  return `code.${extensionForLanguage(lang)}`;
}

/** Binärdaten erkennen: NUL-Bytes oder viele Steuerzeichen am Dateianfang. */
export function looksBinary(bytes) {
  const n = Math.min(bytes.length, 64 * 1024);
  if (!n) return false;
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x1b) ctrl++;
  }
  return ctrl / n > 0.1;
}

/**
 * Bytes → Text: UTF-16 mit BOM, sonst UTF-8 (BOM wird entfernt), bei ungültigem UTF-8 Windows-1252.
 * @returns {{ ok: true, text: string, encoding: string } | { ok: false, reason: 'binary' }}
 */
export function decodeCodeBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { ok: true, text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { ok: true, text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16' };
  }
  if (looksBinary(bytes)) return { ok: false, reason: 'binary' };
  try {
    // ignoreBOM: false (Standard) → ein führendes UTF-8-BOM wird entfernt
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    // windows-1252 ist eine Obermenge von Latin-1 für die druckbaren Zeichen (€, „“ usw.)
    return { ok: true, text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252' };
  }
}

/**
 * Importierten Text wie im Editor normalisieren: CRLF/CR → LF, Tab → 4 Leerzeichen,
 * BOM und unzulässige Steuerzeichen (in OneNote-XML nicht erlaubt) entfernen, ein abschließendes \n weglassen.
 */
export function normalizeImportedText(text) {
  let out = normalizeCodeText(String(text ?? '').replace(/^﻿/, ''));
  out = out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (out.endsWith('\n')) out = out.slice(0, -1);
  return out;
}

export function countLines(code) {
  if (!code) return 0;
  let n = 1;
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) n++;
  return n;
}

/** Auf höchstens maxLines Zeilen und maxChars Zeichen kürzen (an einer Zeilengrenze, wenn möglich). */
export function limitCode(code, { maxChars = CODE_IMPORT_MAX_CHARS, maxLines = CODE_IMPORT_MAX_LINES } = {}) {
  const text = String(code ?? '');
  let end = 0;
  let lines = 0;
  while (end < text.length && lines < maxLines) {
    const nl = text.indexOf('\n', end);
    const lineEnd = nl === -1 ? text.length : nl;
    if (lineEnd > maxChars) {
      if (lines === 0) end = maxChars; // erste Zeile allein schon zu lang (z. B. minifiziert) → hart abschneiden
      if (lines === 0) lines = 1;
      break;
    }
    end = lineEnd;
    lines++;
    if (nl === -1) break;
    end = nl + 1;
  }
  let out = text.slice(0, end);
  if (out.endsWith('\n')) out = out.slice(0, -1);
  return { code: out, lines: countLines(out), truncated: out.length < text.length };
}

/**
 * Datei-Bytes für einen Codeblock aufbereiten.
 * @returns {{ ok: true, code: string, lang: string, encoding: string, lines: number, chars: number,
 *             tooLarge: boolean, limited: { code: string, lines: number } | null }
 *          | { ok: false, reason: 'binary' | 'huge' }}
 */
export function prepareCodeImport(bytes, name, limits = {}) {
  const maxChars = limits.maxChars ?? CODE_IMPORT_MAX_CHARS;
  const maxLines = limits.maxLines ?? CODE_IMPORT_MAX_LINES;
  const hardMax = limits.hardMaxBytes ?? CODE_IMPORT_HARD_MAX_BYTES;
  const size = bytes?.byteLength ?? bytes?.length ?? 0;
  if (size > hardMax) return { ok: false, reason: 'huge' };
  const dec = decodeCodeBytes(bytes);
  if (!dec.ok) return dec;
  const code = normalizeImportedText(dec.text);
  const lines = countLines(code);
  const tooLarge = lines > maxLines || code.length > maxChars;
  const limited = tooLarge ? limitCode(code, { maxChars, maxLines }) : null;
  return {
    ok: true,
    code,
    lang: languageForFilename(name),
    encoding: dec.encoding,
    lines,
    chars: code.length,
    tooLarge,
    limited: limited && { code: limited.code, lines: limited.lines },
  };
}

/** Bisherigen Code und importierten Code zusammenführen (Anhängen in neuer Zeile). */
export function appendCode(existing, added) {
  const a = String(existing ?? '');
  const b = String(added ?? '');
  if (!a) return b;
  if (!b) return a;
  return a.endsWith('\n') ? a + b : `${a}\n${b}`;
}
