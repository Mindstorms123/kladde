// Syntaxhervorhebung über lokal gebündeltes highlight.js (BSD-3-Clause, ohne externe Aufrufe)
import hljs from '../vendor/highlightjs/core.min.js';
import armasm from '../vendor/highlightjs/languages/armasm.min.js';
import bash from '../vendor/highlightjs/languages/bash.min.js';
import c from '../vendor/highlightjs/languages/c.min.js';
import cpp from '../vendor/highlightjs/languages/cpp.min.js';
import csharp from '../vendor/highlightjs/languages/csharp.min.js';
import css from '../vendor/highlightjs/languages/css.min.js';
import java from '../vendor/highlightjs/languages/java.min.js';
import javascript from '../vendor/highlightjs/languages/javascript.min.js';
import json from '../vendor/highlightjs/languages/json.min.js';
import latex from '../vendor/highlightjs/languages/latex.min.js';
import markdown from '../vendor/highlightjs/languages/markdown.min.js';
import plaintext from '../vendor/highlightjs/languages/plaintext.min.js';
import python from '../vendor/highlightjs/languages/python.min.js';
import sql from '../vendor/highlightjs/languages/sql.min.js';
import typescript from '../vendor/highlightjs/languages/typescript.min.js';
import verilog from '../vendor/highlightjs/languages/verilog.min.js';
import vhdl from '../vendor/highlightjs/languages/vhdl.min.js';
import x86asm from '../vendor/highlightjs/languages/x86asm.min.js';
import xml from '../vendor/highlightjs/languages/xml.min.js';

const GRAMMARS = {
  python,
  java,
  c,
  cpp,
  csharp,
  javascript,
  typescript,
  xml,
  css,
  sql,
  bash,
  json,
  markdown,
  vhdl,
  verilog,
  x86asm,
  armasm,
  latex,
  plaintext,
};

for (const [name, mod] of Object.entries(GRAMMARS)) {
  hljs.registerLanguage(name, mod);
}

/** Sprachauswahl in der Block-Kopfzeile (Reihenfolge wie in der Oberfläche). */
export const CODE_LANGUAGES = [
  { id: 'auto', label: 'Auto' },
  { id: 'python', label: 'Python' },
  { id: 'java', label: 'Java' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'csharp', label: 'C#' },
  { id: 'typescript', label: 'JavaScript / TypeScript' },
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'sql', label: 'SQL' },
  { id: 'bash', label: 'Bash' },
  { id: 'json', label: 'JSON' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'vhdl', label: 'VHDL' },
  { id: 'verilog', label: 'Verilog' },
  { id: 'x86asm', label: 'Assembler' },
  { id: 'latex', label: 'LaTeX' },
  { id: 'plaintext', label: 'Text' },
];

const VALID_IDS = new Set(CODE_LANGUAGES.map((l) => l.id));
const AUTO_LANGUAGES = Object.keys(GRAMMARS).filter((l) => l !== 'plaintext');

const ALIASES = {
  py: 'python',
  js: 'typescript',
  javascript: 'typescript',
  ts: 'typescript',
  'c++': 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  xml: 'html',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  md: 'markdown',
  asm: 'x86asm',
  assembler: 'x86asm',
  armasm: 'x86asm',
  tex: 'latex',
  text: 'plaintext',
  plain: 'plaintext',
};

const DETECTED_LABELS = {
  python: 'Python',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  xml: 'HTML',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  bash: 'Bash',
  json: 'JSON',
  markdown: 'Markdown',
  vhdl: 'VHDL',
  verilog: 'Verilog',
  x86asm: 'Assembler',
  armasm: 'Assembler',
  latex: 'LaTeX',
  plaintext: 'Text',
};

/** Normalisiert eine Sprachkennung auf eine gültige ID unserer Auswahl (Fallback: 'auto'). */
export function normalizeLanguage(lang) {
  const raw = String(lang || '').trim().toLowerCase();
  if (!raw) return 'auto';
  if (VALID_IDS.has(raw)) return raw;
  return ALIASES[raw] || 'auto';
}

/** Menschenlesbarer Name einer erkannten oder gewählten Sprache. */
export function languageLabel(lang) {
  const raw = String(lang || '').trim().toLowerCase();
  return DETECTED_LABELS[raw] || CODE_LANGUAGES.find((l) => l.id === normalizeLanguage(raw))?.label || 'Auto';
}

/** Normalisiert Zeilenumbrüche und wandelt Tabs in 4 Leerzeichen um. */
export function normalizeCodeText(text) {
  return String(text ?? '').replace(/\r\n|\r/g, '\n').replace(/\t/g, '    ');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Hebt Quelltext mit highlight.js hervor.
 * @returns {{ html: string, detected: string }}
 */
export function highlightCode(code, lang = 'auto') {
  const normalized = normalizeCodeText(code);
  const chosen = normalizeLanguage(lang);
  if (!normalized) return { html: '', detected: chosen === 'auto' ? '' : chosen };
  if (chosen === 'plaintext') return { html: escapeHtml(normalized), detected: 'plaintext' };
  if (chosen === 'auto') {
    const res = hljs.highlightAuto(normalized, AUTO_LANGUAGES);
    return { html: res.value, detected: res.language || '' };
  }
  const hljsLang = chosen === 'html' ? 'xml' : chosen;
  const res = hljs.highlight(normalized, { language: hljsLang, ignoreIllegals: true });
  return { html: res.value, detected: res.language || chosen };
}

/**
 * Sprache automatisch erkennen (nur Kennung und Relevanz, ohne HTML zu verwenden).
 * @param {string} code
 * @param {string[]} [languages] highlight.js-Namen; Standard: alle außer plaintext
 * @returns {{ language: string, relevance: number, second: string, secondRelevance: number }}
 */
export function autoDetectLanguage(code, languages = AUTO_LANGUAGES) {
  const list = languages.filter((l) => hljs.getLanguage(l));
  const res = hljs.highlightAuto(String(code ?? ''), list);
  return {
    language: res.language || '',
    relevance: res.relevance || 0,
    second: res.secondBest?.language || '',
    secondRelevance: res.secondBest?.relevance || 0,
  };
}
