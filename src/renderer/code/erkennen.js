// Reine Logik (ohne DOM): Erkennt beim Einfügen (Strg+V), ob ein Text Quelltext ist und in welcher Sprache.
// Kombiniert Struktur-Merkmale je Zeile (Semikolon/Klammern am Zeilenende, Operatoren, Aufrufe, Einrückung,
// Kommentare), typische Schlüsselwörter je Sprache und die Relevanz von highlight.js. Prosa-Merkmale
// (ganze Sätze, Aufzählungen, Umlaute, Tabellen) ziehen ab. Starke Hinweise aus der Zwischenablage
// (VS Code „vscode-editor-data“, <pre>/<code class="language-…">, Festbreitenschrift) haben Vorrang.
import { autoDetectLanguage, normalizeLanguage, normalizeCodeText } from './highlight.js';
import { limitCode } from './datei.js';

/** So viel Text wird höchstens untersucht (Rest ist für die Entscheidung unerheblich). */
export const DETECT_MAX_CHARS = 8000;
export const DETECT_MAX_LINES = 200;
/** highlight.js-Autoerkennung ist teurer (alle Grammatiken) → kleinere Probe. */
export const DETECT_HLJS_MAX_CHARS = 2500;
/** Ab dieser Punktzahl gilt mehrzeiliger Text als Code. */
export const CODE_SCORE_THRESHOLD = 2;

// Sprachen, die highlight.js bei der Erkennung vergleichen darf (Markdown/Text sind hier kein „Code“)
const HLJS_CANDIDATES = ['python', 'java', 'c', 'cpp', 'csharp', 'javascript', 'typescript', 'xml', 'css', 'sql', 'bash', 'json', 'vhdl', 'verilog', 'x86asm', 'latex'];

// Kennungen aus VS Code („mode“ in vscode-editor-data) und aus class="language-…" → unsere Sprach-IDs
const MODE_MAP = {
  python: 'python', py: 'python', python3: 'python', ipython: 'python', jupyter: 'python',
  java: 'java',
  c: 'c', h: 'c',
  cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', arduino: 'cpp', ino: 'cpp', cuda: 'cpp', 'cuda-cpp': 'cpp',
  csharp: 'csharp', cs: 'csharp', 'c#': 'csharp',
  javascript: 'typescript', js: 'typescript', jsx: 'typescript', javascriptreact: 'typescript', mjs: 'typescript', node: 'typescript',
  typescript: 'typescript', ts: 'typescript', tsx: 'typescript', typescriptreact: 'typescript',
  html: 'html', htm: 'html', xml: 'html', xhtml: 'html', svg: 'html', vue: 'html',
  css: 'css', scss: 'css', less: 'css', sass: 'css',
  sql: 'sql', mysql: 'sql', pgsql: 'sql', postgres: 'sql', postgresql: 'sql', plsql: 'sql', sqlite: 'sql', tsql: 'sql',
  bash: 'bash', sh: 'bash', shell: 'bash', shellscript: 'bash', zsh: 'bash', console: 'bash', shellsession: 'bash', terminal: 'bash',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  vhdl: 'vhdl', vhd: 'vhdl',
  verilog: 'verilog', systemverilog: 'verilog', sv: 'verilog', v: 'verilog',
  asm: 'x86asm', nasm: 'x86asm', x86asm: 'x86asm', assembly: 'x86asm', armasm: 'x86asm', 'asm-intel-x86-generic': 'x86asm', gas: 'x86asm', s: 'x86asm',
  latex: 'latex', tex: 'latex', bibtex: 'latex',
};
// Diese Kennungen sind kein Hinweis auf Code (dann entscheidet der Text selbst)
const NOT_CODE_MODES = new Set(['plaintext', 'plain', 'text', 'txt', 'none', 'nohighlight', 'markdown', 'md', 'mdx', 'output', 'log', 'csv', 'tsv']);

/** Kennung aus VS Code bzw. einer CSS-Klasse auf unsere Sprach-ID abbilden ('auto' = Code, Sprache unbekannt). */
export function mapModeToLanguage(mode) {
  const raw = String(mode || '').trim().toLowerCase();
  if (!raw || NOT_CODE_MODES.has(raw)) return null;
  return MODE_MAP[raw] || (normalizeLanguage(raw) !== 'auto' ? normalizeLanguage(raw) : 'auto');
}

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function htmlToText(html) {
  return decodeEntities(String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''));
}

const MONO_RE = /font-family\s*:[^;"]*(monospace|consolas|courier|menlo|monaco|mono\b|jetbrains|fira\s*code|source\s*code|droid\s*sans\s*mono|cascadia|hack\b|inconsolata)/i;

/**
 * Hinweise aus dem HTML der Zwischenablage bzw. aus VS Code.
 * @returns {{ code: boolean, lang: string|null, source: string, notCode: boolean }}
 */
export function clipboardHint({ html = '', vscode = '' } = {}) {
  const hint = { code: false, lang: null, source: '', notCode: false };
  if (vscode) {
    try {
      const data = typeof vscode === 'string' ? JSON.parse(vscode) : vscode;
      const mode = data?.mode;
      if (mode) {
        const lang = mapModeToLanguage(mode);
        if (lang) return { code: true, lang, source: `vscode:${mode}`, notCode: false };
        // VS Code, aber Markdown/Text: nur der Text entscheidet
        return { ...hint, source: `vscode:${mode}`, notCode: true };
      }
    } catch { /* kein gültiges JSON → ignorieren */ }
  }
  const h = String(html || '');
  if (!h.trim()) return hint;
  const body = h.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<meta[^>]*>/gi, '');
  const total = htmlToText(body).replace(/\s+/g, '').length;
  if (!total) return hint;

  // Sprache aus Klassen: language-xxx / lang-xxx / highlight-source-xxx (GitHub) / brush: xxx
  const classLang = /class\s*=\s*["'][^"']*\b(?:language|lang|highlight-source|sourceCode)-([\w+#-]+)/i.exec(body)
    || /class\s*=\s*["'][^"']*\bbrush:\s*([\w+#-]+)/i.exec(body);

  // Anteil des Textes, der in <pre>/<code>/<textarea> oder in Festbreitenschrift mit white-space:pre steht
  let monoLen = 0;
  const pre = /<(pre|code|textarea|xmp|samp|kbd)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  const seen = [];
  while ((m = pre.exec(body))) {
    seen.push(m[0]);
    monoLen += htmlToText(m[2]).replace(/\s+/g, '').length;
    if (m[1].toLowerCase() === 'pre' || m[1].toLowerCase() === 'code') pre.lastIndex = m.index + m[0].length;
  }
  const outerStyle = /^\s*(?:<html[^>]*>\s*)?(?:<body[^>]*>\s*)?<(?:div|span|pre|p)\b[^>]*style\s*=\s*"([^"]*)"/i.exec(body);
  const outerMono = outerStyle && MONO_RE.test(outerStyle[1]) && (/white-space\s*:\s*pre/i.test(outerStyle[1]) || /white-space\s*:\s*pre/i.test(body));
  if (outerMono) monoLen = total;
  else if (!monoLen && MONO_RE.test(body) && /white-space\s*:\s*pre/i.test(body)) {
    // Editor-Kopien (VS Code, JetBrains) ohne <pre>: alles in Festbreitenschrift
    const nonMonoText = body.replace(/<(\w+)\b[^>]*style\s*=\s*"[^"]*"[^>]*>/gi, '');
    if (nonMonoText) monoLen = total;
  }
  const ratio = monoLen / total;

  if (classLang) {
    const lang = mapModeToLanguage(classLang[1]);
    if (lang && ratio >= 0.6) return { code: true, lang, source: `html-class:${classLang[1]}`, notCode: false };
    if (!lang) return { ...hint, source: `html-class:${classLang[1]}`, notCode: true };
  }
  if (ratio >= 0.8) return { code: true, lang: null, source: 'html-mono', notCode: false };
  // Formatierter Text aus Browser/Office (überwiegend ohne Festbreite) → eher Prosa
  if (/<(p|li|h[1-6]|td|div|span)\b/i.test(body) && ratio < 0.2) hint.notCode = true;
  return { ...hint, source: hint.notCode ? 'html-text' : '' };
}

// ---------- Zeilenmerkmale ----------

const WORD_RE = /^[\p{L}][\p{L}'’\-]*[.,;:!?"”“'’)\]]*$/u;
const LIST_RE = /^([-*•–·▪►✓✔]|\d{1,3}[.)]|[a-zA-Z][.)]|\[[ xX]\])\s+\S/;
const SENTENCE_END_RE = /[.!?…]["”“'’)]?$/;
const UMLAUT_RE = /[äöüÄÖÜß]/;

const PY_BLOCK_RE = /^(async\s+)?def\s+\w+\s*\(.*\)\s*(->\s*[^:]+)?:\s*(#.*)?$|^class\s+\w+(\s*\(.*\))?\s*:\s*$|^(if|elif|while)\s+.*[\w)\]'"]\s*:\s*(#.*)?$|^for\s+[\w, ()]+\s+in\s+.+:\s*(#.*)?$|^(else|try|finally)\s*:\s*$|^except(\s+[\w.(), ]+(\s+as\s+\w+)?)?\s*:\s*$|^with\s+.+\s+as\s+\w+\s*:\s*$/;
const OPS_RE = /(==|!=|<=|>=|&&|\|\||->|=>|::|\+=|-=|\*=|\/=|%=|\+\+|:=|<<|>>|\$\{|\$\(|\[\]|\(\)|!==|===)/;
const ASSIGN_RE = /^(let\s+|const\s+|var\s+|my\s+|auto\s+)?[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*(\[[^\]]*\])?\s*([+\-*/%|&^]|\/\/|\*\*)?=\s*[^=\s]/;
const CALL_RE = /(^|[\s.(=,!])[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\((.*)\)/;
const TAG_LINE_RE = /^<\/?[a-zA-Z][\w:-]*(\s+[\w:-]+(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/;
const LATEX_LINE_RE = /^\\[a-zA-Z]+\*?(\[[^\]]*\])?\{/;
const ASM_LINE_RE = /^(mov[a-z]?|add[a-z]?|sub[a-z]?|mul|imul|div|idiv|inc|dec|cmp|test|jmp|je|jne|jz|jnz|jg|jl|jge|jle|ja|jb|call|ret|push[a-z]?|pop[a-z]?|lea[a-z]?|xor|and|or|not|shl|shr|sar|int|syscall|nop|ldr|str|bl|bx|cbz|ldi|sts|lds|rjmp|brne|breq|out|in)\s+[\w%$#\[\]\-+*,:. ]+(;.*)?$/i;
const ASM_REG_RE = /\b(e?[abcd]x|[re]?(sp|bp|si|di)|r\d{1,2}[dwb]?|[abcd][lh]|[re][abcd]x|x\d{1,2}|w\d{1,2})\b/i;
const SHELL_CMD_RE = /^(\$\s+)?(sudo|pip3?|npm|npx|yarn|pnpm|git|apt(-get)?|dnf|yum|pacman|brew|docker|podman|kubectl|chmod|chown|mkdir|rm|cp|mv|curl|wget|ssh|scp|cd|ls|cat|grep|python3?|node|gcc|g\+\+|clang|make|cmake|javac|java|cargo|go|conda|flatpak|systemctl|source|export)\s+\S/;
const SHELL_SUB_RE = /^(\$\s+)?\S+\s+(install|uninstall|clone|commit|push|pull|status|add|run|build|init|checkout|switch|merge|rebase|log|diff|start|stop|restart|enable|update|upgrade|remove|exec|compose|create|activate|-[\w-]+)\b/;
const SHELL_TOKEN_RE = /(\s--?[a-zA-Z][\w-]*|\s[~.]?\/[\w.\-/]+|\S\.(py|js|sh|c|cpp|java|txt|json|git|tar\.gz|zip|deb|rpm)\b|\s\|\s|\s&&\s|\s>{1,2}\s?\S|=\S)/;

// Schlüsselwort am Zeilenanfang (klein geschrieben, wie in Code) – zählt nur mit Code-Satzzeichen oder als kurze Zeile
const KW_START_RE = /^(return|import|from|def|class|public|private|protected|static|void|int|char|float|double|bool|boolean|long|unsigned|const|let|var|function|async|await|export|package|using|namespace|template|typedef|struct|enum|interface|type|new|throw|try|catch|finally|switch|case|break|continue|default|else|elif|while|for|if|do|then|fi|done|esac|echo|print|printf|println|entity|architecture|signal|library|use|begin|end|process|port|generic|component|module|endmodule|always|assign|wire|reg|input|output|initial|section|global|extern|lambda|yield|raise|except|with|pass|None|nil|func|fn|val|override|virtual|self|this|super)\b/;
const SQL_KW_RE = /^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|FROM|WHERE|JOIN|INNER JOIN|LEFT JOIN|RIGHT JOIN|GROUP BY|ORDER BY|HAVING|VALUES|SET|AND|OR|LIMIT|UNION|BEGIN|COMMIT|GRANT|PRIMARY KEY|FOREIGN KEY)\b/;

function isCommentLine(t) {
  return /^(\/\/|\/\*|\*\/|<!--|--\s|--$|%\s|%$|;|')/.test(t) || /^#(?![!]|include|define|if|endif|pragma|undef)/.test(t);
}

function lineFeatures(raw, ctx) {
  const t = raw.trim();
  const f = { code: 0, prose: 0, comment: false, list: false, indented: /^(\t| {2,})\S/.test(raw) };
  if (ctx.inBlockComment) {
    f.comment = true;
    if (t.includes('*/')) ctx.inBlockComment = false;
    return f;
  }
  if (/^\/\*/.test(t) && !t.includes('*/')) {
    ctx.inBlockComment = true;
    f.comment = true;
    return f;
  }
  if (ctx.inDocstring) {
    f.comment = true;
    if (/("""|''')/.test(t)) ctx.inDocstring = false;
    return f;
  }
  if (/^[rRuUbBfF]?("""|''')/.test(t)) {
    f.comment = true;
    const q = t.match(/("""|''')/)[1];
    if (t.indexOf(q) === t.lastIndexOf(q)) ctx.inDocstring = true;
    f.code += 0.5;
    return f;
  }
  if (/^(#!\/|#include\b|#define\b|#ifn?def\b|#endif\b|#pragma\b|#import\b)/.test(t)) {
    f.code += 3;
    return f;
  }
  if (isCommentLine(t)) {
    f.comment = true;
    return f;
  }

  const words = t.split(/\s+/);
  f.list = LIST_RE.test(t);

  // Code-Merkmale
  if (/;\s*(\/\/.*|#.*|--.*)?$/.test(t)) {
    // „Mo: Mathe;“ ist keine Anweisung: ohne Code-Zeichen zählt das Semikolon nur nach einem Schlüsselwort
    if (/[=()[\]{}<>"'+*/.$&|!]|\w\.\w|\w_\w|\d/.test(t.replace(/;\s*(\/\/.*|#.*|--.*)?$/, ''))) f.code += 2;
    else if (KW_START_RE.test(t) || /^[a-z_]\w*;$/.test(t)) f.code += 1;
  }
  if (/\{\s*(\/\/.*)?$/.test(t) || /^[}\])]+\s*[;,)]*\s*$/.test(t) || /^}\s*(else|catch|finally|while)\b/.test(t)) f.code += 2;
  if (PY_BLOCK_RE.test(t)) f.code += 2;
  if (TAG_LINE_RE.test(t)) f.code += 2;
  if (LATEX_LINE_RE.test(t)) f.code += 2;
  if (ASM_LINE_RE.test(t) && ASM_REG_RE.test(t)) f.code += 2;
  if (OPS_RE.test(t)) f.code += 1;
  if (ASSIGN_RE.test(t)) f.code += 1;
  if (CALL_RE.test(t)) f.code += 1;
  if (/^[A-Za-z_][\w.]*\s*:\s*(\S.*)?[;{]$/.test(t)) f.code += 0.5; // z. B. „signal x : std_logic;“ / CSS
  if (/^"[^"]+"\s*:\s*/.test(t)) f.code += 1.5; // JSON-Schlüssel
  if (/^[a-z-]+\s*:\s*[^;]+;$/.test(t)) f.code += 0.5; // CSS-Eigenschaft
  if (/^(select|SELECT)\s+(DISTINCT\s+|distinct\s+)?(\*|[\w.]+(\s*,\s*[\w.]+)*)\s+(from|FROM)\s+\w+/.test(t)) f.code += 2;
  else if (/^(where|WHERE|and|AND|or|OR)\s+[\w.]+\s*(=|<>|!=|<|>|like\b|LIKE\b|in\b|IN\b|is\b|IS\b)/.test(t)) f.code += 1.5;
  if (SQL_KW_RE.test(t)) f.code += /^[A-Z ]+\b/.test(t) && /\b(FROM|WHERE|INTO|SET|TABLE|BY|VALUES|JOIN|AND|OR)\b|\*|;$/.test(t) ? 2 : 0.5;
  const kw = KW_START_RE.exec(t);
  if (kw && (/[;{}()=[\]<>:]/.test(t) || words.length <= 3)) f.code += 1;
  if (SHELL_CMD_RE.test(t) && (SHELL_SUB_RE.test(t) || SHELL_TOKEN_RE.test(t))) f.code += 2;
  if (/^\w+:\s*(;.*)?$/.test(t) && ctx.asmHint) f.code += 1; // Assembler-Marke
  if (/^@\w+/.test(t)) f.code += 1; // Annotation / Dekorator

  // Mathe-Notizen („A·v = λ·v“, „x² − 1“) und Pfeil-Stichpunkte („Eingabe -> Ausgabe“) sind kein Code
  if (/[·×÷²³√∑∫λπ−→⇒∘≤≥≠≈∈°Ω€]/.test(t.replace(/"[^"]*"|'[^']*'|\/\/.*$|#.*$/g, ''))) f.code = Math.max(0, f.code - 1.5);
  if (/^[\p{L}\s]+(\s(->|=>)\s[\p{L}\s]+)+$/u.test(t)) { f.code = 0; f.prose += 1; }

  // Prosa-Merkmale
  const plainWords = words.filter((w) => WORD_RE.test(w)).length;
  const wordRatio = plainWords / words.length;
  if (words.length >= 4 && wordRatio >= 0.75) f.prose += 1;
  if (words.length >= 3 && wordRatio >= 0.6 && SENTENCE_END_RE.test(t)) f.prose += 1.5;
  if (f.list && wordRatio >= 0.5) f.prose += 1;
  if (UMLAUT_RE.test(t.replace(/"[^"]*"|'[^']*'/g, '')) && words.length >= 2) f.prose += 0.5;
  if (/^[A-ZÄÖÜ][\p{Ll}]+(\s+[\p{L}]+)*\s*:\s*\S/u.test(t) && !/[;{}()=]/.test(t)) f.prose += 0.5; // „Betreff: …“
  if (/[,.;:!?]\s+[A-ZÄÖÜa-zäöü]/.test(t) && wordRatio >= 0.6) f.prose += 0.5;
  return f;
}

// ---------- Sprachspezifische Merkmale ----------

const LANG_PATTERNS = {
  python: [
    [/^\s*(async\s+)?def\s+\w+\s*\(.*\)\s*(->[^:]+)?:\s*$/m, 4], [/^\s*from\s+[\w.]+\s+import\s+/m, 4], [/^\s*import\s+[\w.]+(\s+as\s+\w+)?\s*$/m, 3],
    [/\bself\.\w+/, 3], [/^\s*(elif\s.*|else|try|finally|except.*):\s*$/m, 2], [/\bprint\(/, 1.5], [/\b(None|True|False)\b/, 1],
    [/^\s*class\s+\w+(\(.*\))?:\s*$/m, 4], [/\bif\s+__name__\s*==/, 4], [/\b(range|len|enumerate|zip)\(/, 1.5], [/\bf["']/, 1],
    [/^\s*for\s+\w+(,\s*\w+)*\s+in\s+.+:\s*$/m, 3], [/\b(np|plt|pd)\.\w+/, 2], [/^\s*#\s/m, 0.5], [/\blambda\s+\w*:/, 2], [/\bnot\s+in\b|\bis\s+not\b/, 1],
  ],
  java: [
    [/\bpublic\s+(static\s+)?(final\s+)?(class|void|int|String|boolean|double)\b/, 3], [/\bSystem\.(out|err)\.print/, 5], [/\bString\[\]\s+args/, 3],
    [/^\s*import\s+java(x)?\.[\w.*]+;/m, 5], [/^\s*package\s+[\w.]+;/m, 4], [/@Override\b/, 3], [/\bnew\s+[A-Z]\w*(<[^>]*>)?\(/, 1],
    [/\b(private|protected)\s+(static\s+)?(final\s+)?[A-Z]?\w+(<[^>]*>)?\s+\w+\s*[;=(]/, 2], [/\bextends\s+[A-Z]|\bimplements\s+[A-Z]/, 2],
    [/\b(ArrayList|HashMap|Scanner|String)\b/, 1], [/\bint\s+\w+\s*=/, 0.5], [/\bSystem\.in\b|\bScanner\s+\w+\s*=/, 3],
  ],
  c: [
    [/#include\s*<(stdio|stdlib|string|math|stdint|stdbool|unistd|time|ctype|avr\/io|util\/delay)\.h>/, 5], [/\bprintf\s*\(/, 2], [/\bscanf\s*\(/, 3],
    [/\bint\s+main\s*\(/, 2], [/\b(malloc|calloc|free|sizeof)\s*\(/, 2], [/\w->\w/, 1], [/\b(uint8_t|uint16_t|uint32_t|size_t|char\s*\*)/, 1.5],
    [/#define\s+\w+/, 2], [/\bstruct\s+\w+/, 1], [/#include\s*"[\w./]+\.h"/, 2], [/\breturn\s+0\s*;/, 1],
  ],
  cpp: [
    [/#include\s*<(iostream|vector|string|map|set|algorithm|memory|fstream|sstream|cmath|array|queue|thread|Arduino\.h)>/, 5], [/\bstd::/, 4],
    [/\bcout\s*<</, 4], [/\bcin\s*>>/, 4], [/\bnamespace\s+\w+\s*\{/, 2], [/\btemplate\s*</, 3], [/\bclass\s+\w+\s*(:\s*(public|private)\s+\w+)?\s*\{/, 1.5],
    [/\bauto\s+\w+\s*=/, 1], [/\bnullptr\b/, 2], [/using\s+namespace\s+std/, 5], [/\bvoid\s+(setup|loop)\s*\(\s*\)/, 4],
    [/\b(pinMode|digitalWrite|digitalRead|analogRead|delay|Serial\.\w+)\s*\(/, 2], [/\bvirtual\b|\boverride\b|::\w+\(/, 2],
  ],
  csharp: [
    [/^\s*using\s+System(\.\w+)*\s*;/m, 5], [/\bConsole\.(Write|WriteLine|ReadLine)\(/, 5], [/^\s*namespace\s+[\w.]+/m, 1.5],
    [/\{\s*get;\s*(private\s+)?(set;)?\s*\}/, 4], [/\bstring\[\]\s+args/, 2], [/\bvar\s+\w+\s*=\s*new\b/, 1.5], [/\bpublic\s+(async\s+)?(Task|static\s+void|override)/, 1.5],
    [/\b(List|Dictionary)<\w+/, 1], [/\$"/, 1.5],
  ],
  typescript: [
    [/\b(const|let)\s+[\w${}[\], ]+\s*=/, 2], [/\bvar\s+\w+\s*=/, 0.5], [/=>/, 1.5], [/\bfunction\s*\*?\s*\w*\s*\(/, 2], [/\bconsole\.(log|error|warn|info)\(/, 4],
    [/\b(document|window)\.\w+/, 3], [/\brequire\(['"]/, 3], [/^\s*import\s.+\sfrom\s+['"]/m, 4], [/^\s*export\s+(default|const|function|class|interface|type|async)\b/m, 3],
    [/\binterface\s+\w+\s*\{/, 2], [/:\s*(string|number|boolean|any|void|unknown)\b/, 2], [/===|!==/, 2], [/\bawait\s+\w+|\basync\s+(function|\()/, 1.5],
    [/\.then\(|\.addEventListener\(|\.querySelector(All)?\(|\bJSON\.(parse|stringify)\(/, 2], [/`[^`]*\$\{/, 2],
  ],
  html: [
    [/<!DOCTYPE\s+html/i, 5], [/<(html|head|body|div|span|ul|ol|li|table|tr|td|script|style|form|input|button|h[1-6]|img|meta|link|nav|section|header|footer|main|label|select|option|a|p)\b[^>]*>/i, 2],
    [/<\/(html|head|body|div|span|ul|ol|li|table|tr|td|script|style|form|button|h[1-6]|nav|section|header|footer|main|a|p)>/i, 2], [/<\?xml\b/, 5],
    [/<\/?[a-z][\w:-]*\s+[\w:-]+="[^"]*"/i, 1.5],
  ],
  css: [
    [/^\s*[.#@:]?[\w-]+([\s,>+~]+[.#:]?[\w-]+|::?[\w-]+|\[[^\]]+\])*\s*\{\s*$/m, 2], [/^\s*[a-z-]+\s*:\s*[^;{}]+;\s*$/m, 2], [/@(media|import|keyframes|font-face|supports)\b/, 3],
    [/\b\d+(\.\d+)?(px|em|rem|vh|vw|pt)\b/, 1], [/#[0-9a-f]{3,8}\b/i, 1], [/\b(color|margin|padding|display|font-size|background|border|width|height)\s*:/, 2],
  ],
  sql: [
    [/\bSELECT\b[\s\S]*?\bFROM\b/, 5], [/\bINSERT\s+INTO\b/i, 5], [/\bUPDATE\s+\w+\s+SET\b/i, 5], [/\bCREATE\s+(TABLE|VIEW|INDEX|DATABASE|PROCEDURE)\b/i, 5],
    [/\bWHERE\b/, 1.5], [/\b((INNER|LEFT|RIGHT|OUTER)\s+)?JOIN\b[\s\S]*\bON\b/, 2], [/\b(GROUP|ORDER)\s+BY\b/, 2], [/\b(PRIMARY|FOREIGN)\s+KEY\b|\bVARCHAR\s*\(|\bINTEGER\b|\bNOT\s+NULL\b/, 3],
    [/^\s*select\s+[\w*,. ()]+\s+from\s+\w+/im, 3], [/\bwhere\s+[\w.]+\s*(=|<>|<|>|like\b|in\b)/i, 2], [/\bDELETE\s+FROM\b/i, 5], [/\b(COUNT|SUM|AVG|MAX|MIN)\s*\(/, 1],
  ],
  bash: [
    [/^#!\/(usr\/)?bin\/(env\s+)?(ba|z|da)?sh\b/m, 6], [/^\s*(fi|done|esac)\s*$/m, 3], [/;\s*then\s*$|^\s*then\s*$/m, 2], [/^\s*echo\s/m, 2], [/\$\{?[A-Za-z_]\w*\}?/, 1],
    [/\[\[?\s[^\]]*\s\]\]?/, 1], [/\|\s*(grep|awk|sed|sort|uniq|head|tail|wc|xargs|tee)\b/, 2], [/;\s*do\s*$|^\s*do\s*$/m, 2], [/^\s*(sudo|apt(-get)?|dnf|pip3?|npm|git|cd|mkdir|chmod|export|source)\s/m, 2],
    [/^\$\s+\w/m, 2], [/\$\(\s*\w/, 2],
  ],
  vhdl: [
    [/\blibrary\s+ieee\s*;/i, 5], [/\buse\s+ieee\.[\w.]+\s*;/i, 5], [/\bentity\s+\w+\s+is\b/i, 5], [/\barchitecture\s+\w+\s+of\s+\w+\s+is\b/i, 5],
    [/\bstd_(u?logic)(_vector)?\b/i, 3], [/\bsignal\s+\w+(\s*,\s*\w+)*\s*:/i, 2], [/\bprocess\s*\(/i, 2], [/\brising_edge\s*\(|\bfalling_edge\s*\(/i, 3],
    [/\bend\s+(architecture|entity|process|if|case|component)\b/i, 2], [/\bport\s*\(/i, 1], [/\bport\s+map\b/i, 3], [/\w\s*<=\s*['"(\w]/, 0.5], [/\bwhen\s+others\s*=>/i, 3],
  ],
  verilog: [
    [/^\s*module\s+\w+\s*(#\s*\()?\(?/m, 3], [/\bendmodule\b/, 5], [/\balways(_ff|_comb)?\s*@/, 5], [/^\s*assign\s+\w+/m, 2], [/\b(input|output|inout)\s+(wire|reg|logic)?\s*(\[[^\]]+\])?\s*\w/, 2],
    [/\b(wire|reg)\s*(\[\d+:\d+\])?\s*\w+/, 1], [/\b(posedge|negedge)\b/, 3], [/\d+'[bdhBDH][0-9a-fA-FxzXZ_]+/, 3], [/\bbegin\b[\s\S]*\bend\b/, 0.5], [/\$(display|monitor|finish)\b/, 3],
  ],
  x86asm: [
    [/^\s*section\s+\.(text|data|bss)\b/m, 4], [/^\s*global\s+_?\w+/m, 2], [/^\s*(mov|add|sub|cmp|jmp|je|jne|call|ret|push|pop|lea|xor|int|syscall)\s+\S/im, 2],
    [/\b(e[abcd]x|r[abcd]x|[re]?sp|[re]?bp|al|ah)\b/i, 2], [/^\s*[A-Za-z_.]\w*:\s*(;.*)?$/m, 1], [/^\s*;/m, 0.5], [/\b(db|dw|dd|dq|resb|equ)\b/i, 2],
  ],
  latex: [
    [/\\documentclass\b/, 6], [/\\usepackage\b/, 5], [/\\begin\{[\w*]+\}/, 2], [/\\end\{[\w*]+\}/, 2],
    [/\\(section|subsection|chapter|item|label|ref|cite|textbf|textit|emph|maketitle|includegraphics|caption)\b/, 1.5], [/\\\\\s*$/m, 1],
  ],
};

function languageScores(text) {
  const scores = {};
  for (const [lang, patterns] of Object.entries(LANG_PATTERNS)) {
    let s = 0;
    for (const [re, w] of patterns) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      const hits = (text.match(g) || []).length;
      if (hits) s += w * Math.min(hits, 3) ** 0.5;
    }
    scores[lang] = Math.round(s * 10) / 10;
  }
  // C++ enthält C: eindeutige C++-Merkmale entscheiden
  if (scores.cpp >= 4 && scores.c > 0) scores.c *= 0.6;
  // TypeScript-Muster (const/=>) tauchen auch in Java/C# auf – dort schwächer gewichten
  if (scores.java >= 5 || scores.csharp >= 5) scores.typescript *= 0.5;
  return scores;
}

const HLJS_TO_ID = { javascript: 'typescript', typescript: 'typescript', xml: 'html', armasm: 'x86asm' };

function isTable(lines) {
  // Tabelle aus der Tabellenkalkulation (TSV) oder CSV: gleiche Spaltenanzahl, Trenner mitten in der Zeile
  if (lines.length < 2) return false;
  for (const sep of ['\t', ';', ',', '|']) {
    const counts = lines.map((l) => {
      const inner = l.replace(/^\s+/, '');
      return inner.split(sep).length - 1;
    });
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length < lines.length * 0.8) continue;
    const freq = new Map();
    for (const c of nonZero) freq.set(c, (freq.get(c) || 0) + 1);
    const top = Math.max(...freq.values());
    if (top < lines.length * 0.7) continue;
    if (sep === '\t') return true;
    // Bei ; , | nur, wenn die Zeilen nicht nach Code aussehen (keine Klammern/Zuweisungen)
    const codeish = lines.filter((l) => /[{}()=]|^\s*(\/\/|#)/.test(l) || /;\s*$/.test(l)).length;
    if (codeish <= lines.length * 0.2) return true;
  }
  return false;
}

function tryJson(text) {
  const t = text.trim();
  if (!/^[[{]/.test(t) || !/[\]}]$/.test(t)) return false;
  try {
    const v = JSON.parse(t);
    return v !== null && typeof v === 'object' && (Array.isArray(v) ? v.length > 0 && t.includes('\n') || /^\[\s*[{[]/.test(t) : Object.keys(v).length > 0);
  } catch {
    return false;
  }
}

// Eindeutige Einzeiler: nur diese werden ohne Mehrzeiligkeit als Code erkannt
const SINGLE_LINE = [
  [/^from\s+[\w.]+\s+import\s+(\*|[\w, ()]+)$/, 'python'],
  [/^import\s+[\w.]+\s+as\s+\w+$/, 'python'],
  [/^import\s+[a-z_][\w]*(\.[\w]+)+$/, 'python'],
  [/^import\s+[\w.]+(\.\*)?;$/, 'java'],
  [/^import\s+(\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s+['"][^'"]+['"];?$/, 'typescript'],
  [/^#include\s*[<"][\w./+-]+[>"]$/, 'c'],
  [/^#!\/(usr\/)?bin\/\S+/, 'bash'],
  [/^(SELECT\s+.+\s+FROM\s+\S+.*|INSERT\s+INTO\s+\S+.*|UPDATE\s+\S+\s+SET\s+.+|DELETE\s+FROM\s+\S+.*|CREATE\s+TABLE\s+\S+.*|DROP\s+TABLE\s+\S+.*)$/, 'sql'],
  [/^(select\s+.+\s+from\s+\w+.*;|insert\s+into\s+\w+.*;|update\s+\w+\s+set\s+.+;|delete\s+from\s+\w+.*;)$/, 'sql'],
  [/^(System\.out\.print(ln)?|System\.err\.print(ln)?)\(.*\);$/, 'java'],
  [/^Console\.Write(Line)?\(.*\);$/, 'csharp'],
  [/^(std::)?cout\s*<<.+;$/, 'cpp'],
  [/^printf\s*\(\s*".*\)\s*;$/, 'c'],
  [/^console\.(log|error|warn|info)\(.*\);?$/, 'typescript'],
  [/^(const|let|var)\s+[\w$]+\s*=\s*.+;$/, 'typescript'],
  [/^const\s+(\{[^}]*\}|[\w$]+)\s*=\s*(require\(|await\s|async\s|\(|function|document\.|new\s|\[|\{|`|['"])/, 'typescript'],
  [/^(async\s+)?def\s+\w+\s*\(.*\)\s*(->\s*[^:]+)?:$/, 'python'],
  [/^class\s+\w+(\(.*\))?:$/, 'python'],
  [/^print\((f?["'].*["']|[\w.]+(\(.*\))?(\s*[,+]\s*.+)?)\)$/, 'python'],
  [/^(public|private|protected)\s+(static\s+)?(final\s+)?[\w<>[\]]+\s+\w+\s*\(.*\)\s*\{?$/, 'java'],
  [/^[a-zA-Z_][\w.]*(\[[^\]]*\])?\s*=\s*[\w.]+\([^()]*(\([^()]*\))?[^()]*\);$/, ''],
  [/^[a-zA-Z_][\w.]*\.[a-zA-Z_]\w*\(.*\);$/, ''],
  [/^\\(documentclass|usepackage)(\[[^\]]*\])?\{[\w,\s-]+\}$/, 'latex'],
  [/^<(!DOCTYPE\s+html|\?xml\b)[^>]*>$/i, 'html'],
  [/^<([a-z][\w-]*)(\s[^>]*)?>.*<\/\1>$/, 'html'],
  [/^(library\s+ieee;|use\s+ieee\.[\w.]+;)$/i, 'vhdl'],
  [/^(assign\s+\w+(\[[^\]]*\])?\s*=\s*.+;|always\s*@\s*\(.+\)(\s*begin)?)$/, 'verilog'],
  [/^(mov|lea|add|sub|xor|cmp)\s+(e?[abcd]x|r[abcd]x|[re]?[sb]p|[re]?[sd]i|r\d+)\s*,\s*\S+$/i, 'x86asm'],
];

function singleLineDetect(line) {
  const t = line.trim();
  if (t.length < 6 || t.length > 400) return null;
  for (const [re, lang] of SINGLE_LINE) {
    if (re.test(t)) return { lang: lang || null };
  }
  if (SHELL_CMD_RE.test(t) && (SHELL_SUB_RE.test(t) || SHELL_TOKEN_RE.test(t)) && !SENTENCE_END_RE.test(t)) {
    // „git ist ein Versionskontrollsystem“ ausschließen: höchstens zwei reine Wörter am Stück
    if (!/(\s[\p{L}]{2,}){4}/u.test(t.replace(/\s--?\S+/g, ''))) return { lang: 'bash' };
  }
  return null;
}

/** Erste Zeilen/Zeichen für die Analyse abschneiden (an einer Zeilengrenze). */
function sampleText(text) {
  if (text.length <= DETECT_MAX_CHARS && text.split('\n').length <= DETECT_MAX_LINES) return text;
  return limitCode(text, { maxChars: DETECT_MAX_CHARS, maxLines: DETECT_MAX_LINES }).code;
}

function pickLanguage(sample, scores, preferHljs = true) {
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [bestLang, best] = ranked[0] || [null, 0];
  const second = ranked[1]?.[1] || 0;
  let hl = null;
  if (preferHljs || best < 4) {
    try {
      hl = autoDetectLanguage(sample.slice(0, DETECT_HLJS_MAX_CHARS), HLJS_CANDIDATES);
    } catch { hl = null; }
  }
  const hlLang = hl?.language ? (HLJS_TO_ID[hl.language] || hl.language) : null;
  // Eigene Merkmale gewinnen, wenn sie deutlich sind; sonst highlight.js (falls sicher genug)
  if (best >= 4 && best >= second * 1.4) return { lang: bestLang, hl };
  if (best >= 2 && hlLang === bestLang) return { lang: bestLang, hl };
  if (hlLang && hl.relevance >= 5) {
    // highlight.js-Ergebnis nur nehmen, wenn eigene Merkmale nicht klar dagegen sprechen
    if ((scores[hlLang] || 0) + 2 >= best) return { lang: hlLang, hl };
  }
  if (best >= 3) return { lang: bestLang, hl };
  return { lang: hlLang && hl.relevance >= 8 ? hlLang : null, hl };
}

/**
 * Prüft, ob eingefügter Text Quelltext ist.
 * @param {string} text  text/plain aus der Zwischenablage
 * @param {{ html?: string, vscode?: string }} [opts]  text/html bzw. vscode-editor-data
 * @returns {{ isCode: boolean, lang: string|null, score: number, reasons: string[] }}
 *   lang ist eine ID aus CODE_LANGUAGES (z. B. 'python') oder null (Code, Sprache unklar → 'auto').
 */
export function detectCode(text, { html = '', vscode = '' } = {}) {
  const reasons = [];
  const all = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
  if (!all.trim()) return { isCode: false, lang: null, score: 0, reasons: ['leer'] };
  const sample = sampleText(all);
  const lines = sample.split('\n');
  const nonEmpty = lines.filter((l) => l.trim());
  const n = nonEmpty.length;
  const hint = clipboardHint({ html, vscode });
  if (hint.source) reasons.push(hint.source);

  // Einzeiler: nur eindeutige Muster (bei Editor-Hinweis etwas großzügiger)
  if (n === 1) {
    const single = singleLineDetect(nonEmpty[0]);
    if (single) {
      reasons.push('einzeiler');
      const lang = hint.code && hint.lang && hint.lang !== 'auto' ? hint.lang : (single.lang || pickLanguage(sample, languageScores(sample)).lang);
      return { isCode: true, lang, score: 5, reasons };
    }
    if (hint.code) {
      const f = lineFeatures(nonEmpty[0], {});
      const t = nonEmpty[0].trim();
      // Aus dem Editor kopiert, aber nur ein Wort/Bezeichner → kein Block
      if (f.code >= 2 && f.prose < 1 && t.length >= 8 && /[;{}()=<>[\]]/.test(t)) {
        reasons.push('einzeiler-editor');
        return { isCode: true, lang: hint.lang && hint.lang !== 'auto' ? hint.lang : null, score: 3, reasons };
      }
    }
    return { isCode: false, lang: null, score: 0, reasons: [...reasons, 'einzeilig'] };
  }

  // JSON als Ganzes
  if (tryJson(all.length <= 200000 ? all : sample)) {
    reasons.push('json');
    return { isCode: true, lang: 'json', score: 6, reasons };
  }

  // Starker Hinweis aus dem Editor / <pre><code>
  if (hint.code) {
    const lang = hint.lang && hint.lang !== 'auto' ? hint.lang : pickLanguage(sample, languageScores(sample)).lang;
    return { isCode: true, lang, score: 6, reasons };
  }

  if (isTable(nonEmpty)) {
    return { isCode: false, lang: null, score: -3, reasons: [...reasons, 'tabelle'] };
  }

  // Zeilenmerkmale sammeln
  const ctx = { inBlockComment: false, inDocstring: false, asmHint: false };
  ctx.asmHint = nonEmpty.filter((l) => ASM_LINE_RE.test(l.trim())).length >= 2;
  let codeLines = 0;
  let weakCodeLines = 0;
  let proseLines = 0;
  let commentLines = 0;
  let indented = 0;
  let listLines = 0;
  let sentenceLines = 0;
  for (const l of nonEmpty) {
    const f = lineFeatures(l, ctx);
    if (f.comment) { commentLines++; continue; }
    if (f.indented && !f.list) indented++;
    if (f.list) listLines++;
    const t = l.trim();
    if (SENTENCE_END_RE.test(t) && f.prose >= 1.5) sentenceLines++;
    const net = f.code - f.prose;
    if (f.code >= 2 && net >= 1) codeLines++;
    else if (f.code >= 1 && net > 0) weakCodeLines++;
    if (f.prose >= 1.5 && net <= 0) proseLines++;
  }
  const m = Math.max(1, n - commentLines);
  const codeRatio = (codeLines + 0.5 * weakCodeLines) / m;
  const proseRatio = proseLines / m;

  let score = 4 * codeRatio - 4 * proseRatio;
  reasons.push(`zeilen:${codeLines}+${weakCodeLines}/${m}`, `prosa:${proseLines}`);

  // Einrückung (Code ist oft verschachtelt eingerückt, Prosa selten)
  const indentRatio = indented / m;
  if (n >= 3 && indentRatio >= 0.15 && listLines < n * 0.3) { score += 0.75; reasons.push('einrueckung'); }

  // Klammern: viele und ausgewogen
  const count = (re) => (sample.match(re) || []).length;
  const paren = [count(/\(/g), count(/\)/g)];
  const brace = [count(/\{/g), count(/\}/g)];
  const brack = [count(/\[/g), count(/\]/g)];
  const totalBr = paren[0] + paren[1] + brace[0] + brace[1] + brack[0] + brack[1];
  if (brace[0] >= 1 && brace[0] === brace[1]) { score += 0.75; reasons.push('geschweift'); }
  if (totalBr >= 6 && paren[0] === paren[1] && brack[0] === brack[1]) score += 0.25;

  // Zeichendichte: Code hat viele Sonderzeichen
  const nonWs = sample.replace(/\s+/g, '');
  const sym = (nonWs.match(/[{}[\]();=<>&|*/\\$#@%^~+_:]/g) || []).length;
  const density = nonWs.length ? sym / nonWs.length : 0;
  if (density >= 0.1) score += 0.75;
  else if (density >= 0.06) score += 0.25;
  else if (density < 0.025) score -= 1;

  // Ganze Sätze und Aufzählungen sprechen für Prosa
  if (sentenceLines / m >= 0.3) { score -= 1.5; reasons.push('saetze'); }
  if (listLines / m >= 0.5 && codeLines < listLines) { score -= 1; reasons.push('liste'); }

  // Schlüsselwörter je Sprache
  const scores = languageScores(sample);
  const topLang = Math.max(0, ...Object.values(scores));
  const langBonus = Math.min(2, topLang / 5);
  if (langBonus >= 0.6) { score += langBonus; reasons.push(`sprache:${Math.round(topLang)}`); }

  // Mindestens zwei „echte“ Codezeilen (bzw. eine bei sehr kurzen Schnipseln mit klarer Sprache)
  const enoughLines = codeLines >= 2 || (codeLines >= 1 && (codeLines + weakCodeLines) >= Math.min(2, m) && topLang >= 3);
  let isCode = score >= CODE_SCORE_THRESHOLD && enoughLines && proseRatio < 0.5;

  // highlight.js für Grenzfälle und Sprachwahl
  let lang = null;
  if (isCode || score >= CODE_SCORE_THRESHOLD - 1) {
    const picked = pickLanguage(sample, scores);
    lang = picked.lang;
    if (picked.hl) {
      const relPerLine = picked.hl.relevance / m;
      reasons.push(`hljs:${picked.hl.language || '-'}:${picked.hl.relevance}`);
      if (!isCode && enoughLines && proseRatio < 0.35 && relPerLine >= 1.5 && score + 0.75 >= CODE_SCORE_THRESHOLD) {
        score += 0.75;
        isCode = true;
      }
    }
  }
  if (hint.notCode && isCode && score < CODE_SCORE_THRESHOLD + 1.5) {
    // Formatierter Text aus Browser/Office/Markdown-Editor: nur bei sehr deutlichem Code umwandeln
    isCode = false;
    reasons.push('html-text-veto');
  }
  return { isCode, lang: isCode ? lang : null, score: Math.round(score * 100) / 100, reasons };
}

/**
 * Eingefügten Code wie beim Datei-Import aufbereiten: CRLF→LF, Tabs→4 Leerzeichen, Steuerzeichen raus,
 * gemeinsame Einrückung entfernen, leere Zeilen am Anfang/Ende weglassen, Zeilenende-Leerraum kürzen.
 */
export function preparePastedCode(text) {
  let code = normalizeCodeText(String(text ?? '').replace(/^﻿/, ''))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/ /g, ' ');
  const lines = code.split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let common = Infinity;
  for (const l of lines) {
    if (!l.trim()) continue;
    common = Math.min(common, l.length - l.trimStart().length);
  }
  if (common > 0 && common !== Infinity) {
    code = lines.map((l) => l.slice(Math.min(common, l.length - l.trimStart().length))).join('\n');
  } else {
    code = lines.join('\n');
  }
  return code;
}
