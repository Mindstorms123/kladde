import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipboardHint, detectCode, mapModeToLanguage, preparePastedCode } from '../../src/renderer/code/erkennen.js';
import { CODE_LANGUAGES } from '../../src/renderer/code/highlight.js';

// ---------- Korpus: Code (erwartete Sprache; Array = mehrere zulässig) ----------
const CODE = [
  ['python', `def fakultaet(n):
    """Berechnet n! rekursiv."""
    if n <= 1:
        return 1
    return n * fakultaet(n - 1)


for i in range(6):
    print(i, fakultaet(i))`],
  ['python', `import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 200)
y = np.sin(x)
plt.plot(x, y, label="sin(x)")
plt.legend()
plt.show()`],
  ['python', `class Konto:
    def __init__(self, inhaber, stand=0):
        self.inhaber = inhaber
        self.stand = stand

    def einzahlen(self, betrag):
        self.stand += betrag
        return self.stand`],
  ['python', `for i in range(10):
    print(i)`],
  ['python', `# Daten einlesen und Mittelwert berechnen
werte = [3, 5, 7, 9]
summe = 0
for w in werte:
    summe += w
mittel = summe / len(werte)
print(f"Mittelwert: {mittel}")`],
  ['python', 'def quadrat(x):\n\treturn x * x\n\nergebnis = quadrat(4)\nprint(ergebnis)'],
  ['java', `public class Main {
    public static void main(String[] args) {
        System.out.println("Hallo Welt");
    }
}`],
  ['java', `import java.util.ArrayList;
import java.util.List;

public class Klasse {
    private final List<String> schueler = new ArrayList<>();

    public void hinzufuegen(String name) {
        schueler.add(name);
    }

    @Override
    public String toString() {
        return "Klasse mit " + schueler.size() + " Schülern";
    }
}`],
  ['java', `for (int i = 0; i < 10; i++) {
    System.out.println("Zeile " + i);
}`],
  ['c', `#include <stdio.h>

int main(void) {
    int a = 5, b = 7;
    printf("Summe: %d\\n", a + b);
    return 0;
}`],
  ['c', `#include <stdlib.h>

struct knoten {
    int wert;
    struct knoten *next;
};

struct knoten *neu(int w) {
    struct knoten *k = malloc(sizeof(struct knoten));
    k->wert = w;
    k->next = NULL;
    return k;
}`],
  ['cpp', `#include <iostream>
#include <vector>

int main() {
    std::vector<int> zahlen = {1, 2, 3};
    for (auto z : zahlen) {
        std::cout << z << std::endl;
    }
    return 0;
}`],
  [['cpp', 'c'], `const int LED = 13;

void setup() {
  pinMode(LED, OUTPUT);
}

void loop() {
  digitalWrite(LED, HIGH);
  delay(500);
  digitalWrite(LED, LOW);
  delay(500);
}`],
  ['csharp', `using System;

namespace Rechner
{
    class Program
    {
        static void Main(string[] args)
        {
            Console.WriteLine("Hallo!");
        }
    }
}`],
  ['typescript', `const knopf = document.querySelector('#start');
knopf.addEventListener('click', async () => {
  const antwort = await fetch('/api/daten');
  const daten = await antwort.json();
  console.log(daten);
});`],
  ['typescript', `interface Schueler {
  name: string;
  alter: number;
}

export function begruessen(s: Schueler): string {
  return \`Hallo \${s.name}\`;
}`],
  ['typescript', `const x = document.getElementById("a");
x.addEventListener("click", () => alert(1));`],
  ['html', `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <title>Test</title>
</head>
<body>
  <h1>Überschrift</h1>
  <p class="intro">Ein Absatz.</p>
</body>
</html>`],
  ['html', `<ul class="menu">
  <li><a href="/">Start</a></li>
  <li><a href="/kontakt">Kontakt</a></li>
</ul>`],
  ['css', `.karte {
  display: flex;
  padding: 12px 16px;
  border: 1px solid #d0d7de;
  border-radius: 6px;
}

.karte:hover {
  background-color: #f6f8fa;
}`],
  ['sql', `SELECT s.name, k.bezeichnung
FROM schueler s
JOIN klassen k ON s.klasse_id = k.id
WHERE k.stufe = 10
ORDER BY s.name;`],
  ['sql', `CREATE TABLE schueler (
  id INTEGER PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  klasse VARCHAR(5)
);
INSERT INTO schueler (name, klasse) VALUES ('Anna', '10b');`],
  ['bash', `#!/bin/bash
for datei in *.txt; do
  echo "Verarbeite $datei"
  wc -l "$datei"
done`],
  ['bash', `sudo dnf install git
git clone https://github.com/beispiel/projekt.git
cd projekt && npm install`],
  ['json', `{
  "name": "kladde",
  "version": "0.1.0",
  "dependencies": {
    "electron": "^45.7.0"
  }
}`],
  ['vhdl', `library ieee;
use ieee.std_logic_1164.all;

entity zaehler is
  port (
    clk : in std_logic;
    q   : out std_logic_vector(3 downto 0)
  );
end entity;

architecture rtl of zaehler is
  signal cnt : unsigned(3 downto 0) := (others => '0');
begin
  process(clk)
  begin
    if rising_edge(clk) then
      cnt <= cnt + 1;
    end if;
  end process;
  q <= std_logic_vector(cnt);
end architecture;`],
  ['verilog', `module counter (
    input wire clk,
    input wire rst,
    output reg [3:0] q
);
    always @(posedge clk) begin
        if (rst)
            q <= 4'b0000;
        else
            q <= q + 1;
    end
endmodule`],
  ['x86asm', `section .text
global _start

_start:
    mov eax, 4
    mov ebx, 1
    mov ecx, msg
    mov edx, len
    int 0x80
    mov eax, 1
    int 0x80`],
  ['latex', `\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\begin{document}
\\section{Einleitung}
Das ist ein Test.
\\end{document}`],
  ['html', `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <eintrag schluessel="farbe" wert="blau"/>
  <eintrag schluessel="groesse" wert="12"/>
</config>`],
  ['python', 'x = int(input("Zahl: "))\nif x % 2 == 0:\n    print("gerade")\nelse:\n    print("ungerade")'],
  ['java', 'Scanner sc = new Scanner(System.in);\nint n = sc.nextInt();'],
  ['sql', "select * from kunden\nwhere ort = 'Osnabrück';"],
  ['json', '[\n  {"id": 1, "name": "A"},\n  {"id": 2, "name": "B"}\n]'],
  [['typescript'], `function summe(a, b) {
  return a + b;
}

console.log(summe(2, 3));`],
];

const CODE_SINGLE = [
  ['python', 'import numpy as np'],
  ['python', 'from math import sqrt, pi'],
  ['c', '#include <stdio.h>'],
  ['sql', "SELECT name, alter FROM schueler WHERE klasse = '10b';"],
  ['java', 'System.out.println("Hallo Welt");'],
  ['bash', 'pip install numpy matplotlib'],
  ['bash', 'git clone https://github.com/beispiel/projekt.git'],
  ['typescript', "const fs = require('fs');"],
];

// ---------- Korpus: kein Code ----------
const PROSE = [
  `Die Photosynthese ist ein Prozess, bei dem Pflanzen Lichtenergie in chemische Energie umwandeln.
Dabei entstehen aus Kohlenstoffdioxid und Wasser Glucose und Sauerstoff.
Der Vorgang findet in den Chloroplasten statt.`,
  `The French Revolution began in 1789 and fundamentally changed the political landscape of Europe.
Historians still debate its causes, but economic hardship played a major role.`,
  `- Hausaufgaben bis Montag erledigen
- Referat über Goethe vorbereiten
- Bücher in die Bibliothek zurückbringen`,
  `1. Einleitung
2. Theoretische Grundlagen
3. Versuchsaufbau
4. Auswertung und Fazit`,
  `Hallo Herr Müller,

vielen Dank für Ihre Nachricht. Ich kann am Donnerstag um 14 Uhr zum Gespräch kommen.
Bitte geben Sie mir kurz Bescheid, ob der Raum 204 frei ist.

Viele Grüße
Leon`,
  `Max Mustermann
Musterstraße 12
49074 Osnabrück
Tel.: 0541 123456`,
  'https://www.uni-osnabrueck.de/studium/vorlesungsverzeichnis?semester=ws2026&fach=informatik',
  `A·v = λ·v
det(A − λI) = 0
λ1 = 2, λ2 = 3`,
  `x = 3
y = 2x + 1
f(x) = x^2 - 4`,
  'Name\tKlasse\tNote\nAnna\t10b\t1,7\nBen\t10a\t2,3\nClara\t10b\t1,3',
  `Datum,Fach,Thema
2026-12-01,Mathe,Eigenwerte
2026-12-02,Physik,Induktion
2026-12-03,Deutsch,Faust`,
  `# Einleitung

In diesem Kapitel geht es um lineare Abbildungen und ihre Darstellung durch Matrizen.

## Definitionen
- Eine Abbildung heißt linear, wenn sie additiv und homogen ist.
- Der Kern ist die Menge aller Vektoren, die auf null abgebildet werden.`,
  `Please return the book to the library by Friday.
The class starts at 8 am, and we will import the data after the break.`,
  `Die Klasse 10b hat morgen Sport in der Halle.
Import und Export von Waren sind Themen im Erdkundeunterricht.`,
  'Morgen schreiben wir die Mathearbeit über quadratische Funktionen.',
  'x = 3',
  `[ ] Hausaufgaben Mathe S. 45
[x] Einkaufen
[ ] Fahrrad reparieren`,
  `08:00 – 09:30 Mathematik (Raum 101)
09:45 – 11:15 Physik (Raum 204)
11:30 – 13:00 Deutsch`,
  `Ohmsches Gesetz: U = R · I
Leistung: P = U · I
Beispiel: R = 100 Ω, I = 0,2 A → U = 20 V`,
  `Haha, das war echt lustig gestern :)
Wollen wir am Samstag wieder ins Kino gehen?`,
  `„Wo warst du?“, fragte sie leise.
„Draußen“, antwortete er und schloss die Tür.`,
  `200 g Mehl
3 Eier
250 ml Milch
1 Prise Salz`,
  'Müller, K. (2020): Einführung in die lineare Algebra. Springer, Berlin, S. 12–15.',
  `Von: Anna Schmidt <anna.schmidt@example.org>
An: Kurs Informatik
Betreff: Abgabe Projekt
Datum: 10. Dezember 2026`,
  `* import the CSV file into the spreadsheet
* return results to the team
* class schedule for next week`,
  `Meeting 14:00
- Agenda: Projektstand, Termine
- Nächste Schritte: Prototyp testen, Feedback einholen`,
  `Der Mond ist aufgegangen,
die goldnen Sternlein prangen
am Himmel hell und klar.`,
  `a) 3 + 4 = 7
b) 12 : 4 = 3
c) 5 · 6 = 30`,
  'Hausaufgaben: S. 12 Nr. 3; S. 13 Nr. 5',
  '\\frac{a}{b} + \\sqrt{2}',
  `Zusammenfassung der Vorlesung vom 3. Dezember:
Die Determinante einer Matrix ist genau dann ungleich null, wenn die Matrix invertierbar ist.
Für 2x2-Matrizen gilt det(A) = ad − bc.`,
  `Wichtig für die Klausur (Kapitel 1–4):
Eigenwerte, Eigenvektoren, Diagonalisierung (siehe Skript S. 30–42)
Übungsblätter 5 bis 8 wiederholen!`,
  'Die Funktion print() gibt etwas auf dem Bildschirm aus.\nMit return wird ein Wert an den Aufrufer zurückgegeben.',
  'Eingabe -> Verarbeitung -> Ausgabe\nDaten => Information => Wissen',
  'E = m·c²\nF = m·a\np = m·v',
  'Viele Grüße\n--\nLeon\nTel.: +49 541 1234',
  'In Python nutzt man def, um Funktionen zu definieren.\nSchleifen schreibt man mit for oder while.',
  '## Aufgaben\n- `git status` ausführen\n- Ergebnis notieren',
  'Mo: Mathe;\nDi: Deutsch;\nMi: Sport;',
  'a = 5 cm, b = 3 cm\nA = a · b = 15 cm²',
  'x1 = 2\nx2 = -3\nL = {2; -3}',
  'f(x) = 2x + 3\ng(x) = x² − 1\n(f∘g)(x) = 2x² + 1',
  'Kosten (netto): 100 €\nMwSt (19%): 19 €\nGesamt: 119 €',
  'if you have questions, ask me.\nelse we meet tomorrow.',
];

const LANG_IDS = new Set(CODE_LANGUAGES.map((l) => l.id));

function check(text, opts) {
  const r = detectCode(text, opts);
  assert.equal(typeof r.score, 'number');
  assert.ok(Array.isArray(r.reasons));
  if (r.lang) assert.ok(LANG_IDS.has(r.lang), `Ungültige Sprach-ID ${r.lang}`);
  return r;
}

test('Korpus: Code wird als Code mit passender Sprache erkannt', () => {
  for (const [lang, text] of [...CODE, ...CODE_SINGLE]) {
    const r = check(text);
    assert.equal(r.isCode, true, `Nicht als Code erkannt (${lang}): ${text.slice(0, 60)}\n${JSON.stringify(r)}`);
    const ok = Array.isArray(lang) ? lang : [lang];
    assert.ok(ok.includes(r.lang), `Sprache ${r.lang} statt ${ok.join('/')}: ${text.slice(0, 60)}\n${JSON.stringify(r)}`);
  }
});

test('Korpus: Prosa, Listen, Formeln, Tabellen bleiben Text', () => {
  for (const text of PROSE) {
    const r = check(text);
    assert.equal(r.isCode, false, `Fälschlich als Code erkannt: ${text.slice(0, 60)}\n${JSON.stringify(r)}`);
  }
});

test('Korpus-Umfang und Trefferquote', (t) => {
  assert.ok(CODE.length + CODE_SINGLE.length >= 25);
  assert.ok(PROSE.length >= 25);
  let tp = 0;
  let fp = 0;
  for (const [, s] of [...CODE, ...CODE_SINGLE]) if (detectCode(s).isCode) tp++;
  for (const s of PROSE) if (detectCode(s).isCode) fp++;
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / (CODE.length + CODE_SINGLE.length);
  // Für den Bericht: node --test zeigt Diagnosen an
  t.diagnostic(`Präzision ${(precision * 100).toFixed(1)} %, Trefferquote ${(recall * 100).toFixed(1)} % (${tp} Code, ${fp} Fehlalarme, ${PROSE.length} Prosa)`);
  assert.equal(precision, 1);
  assert.equal(recall, 1);
});

test('Zwischenablage: VS Code liefert die Sprache, einzelnes Wort bleibt Text', () => {
  const vscode = JSON.stringify({ version: 1, isFromEmptySelection: false, multicursorText: null, mode: 'python' });
  const r = detectCode('x = berechne(3)\ny = x + 1', { vscode });
  assert.equal(r.isCode, true);
  assert.equal(r.lang, 'python');
  assert.equal(detectCode('meineVariable', { vscode }).isCode, false);
  assert.equal(detectCode('ergebnis = berechne(werte, 3);', { vscode: JSON.stringify({ mode: 'java' }) }).lang, 'java');
  // Markdown aus VS Code: Text entscheidet
  assert.equal(detectCode(PROSE[11], { vscode: JSON.stringify({ mode: 'markdown' }) }).isCode, false);
  // Unbekannter Modus (z. B. Rust) → Code mit automatischer Sprache
  const rust = detectCode('fn main() {\n    println!("hi");\n}', { vscode: JSON.stringify({ mode: 'rust' }) });
  assert.equal(rust.isCode, true);
});

test('Zwischenablage: <pre><code class="language-…"> und Festbreite', () => {
  const html = '<pre><code class="language-java">int a = 1;\nint b = 2;</code></pre>';
  const r = detectCode('int a = 1;\nint b = 2;', { html });
  assert.deepEqual([r.isCode, r.lang], [true, 'java']);
  const gh = '<div class="highlight highlight-source-python"><pre>x = 1\nprint(x)</pre></div>';
  assert.equal(detectCode('x = 1\nprint(x)', { html: gh }).lang, 'python');
  const so = '<pre class="lang-py s-code-block"><code class="hljs language-python">a = [1, 2]\nb = len(a)</code></pre>';
  assert.equal(detectCode('a = [1, 2]\nb = len(a)', { html: so }).lang, 'python');
  const vs = '<meta charset="utf-8"><div style="color: #cccccc;background-color: #1f1f1f;font-family: \'Droid Sans Mono\', \'monospace\', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;"><div><span style="color: #569cd6;">let</span> a = 1</div><div>a = a + 1</div></div>';
  assert.equal(detectCode('let a = 1\na = a + 1', { html: vs }).isCode, true);
  // Webseite mit Inline-<code> in einem Satz bleibt Text
  const web = '<p>Mit <code>git status</code> sieht man den Stand des Repositorys und mit <code>git log</code> den Verlauf der Änderungen.</p><p>Danach geht es weiter.</p>';
  assert.equal(detectCode('Mit git status sieht man den Stand des Repositorys und mit git log den Verlauf der Änderungen.\nDanach geht es weiter.', { html: web }).isCode, false);
  assert.equal(clipboardHint({ html: web }).code, false);
});

test('Sprachkennungen abbilden', () => {
  assert.equal(mapModeToLanguage('javascriptreact'), 'typescript');
  assert.equal(mapModeToLanguage('shellscript'), 'bash');
  assert.equal(mapModeToLanguage('plaintext'), null);
  assert.equal(mapModeToLanguage('rust'), 'auto');
  assert.equal(mapModeToLanguage('systemverilog'), 'verilog');
});

test('Eingefügten Code aufbereiten: CRLF, Tabs, gemeinsame Einrückung, Leerzeilen', () => {
  assert.equal(preparePastedCode('\r\n    if a:\r\n    \tb()\r\n\r\n'), 'if a:\n    b()');
  assert.equal(preparePastedCode('  x = 1  \n    y = 2\n'), 'x = 1\n  y = 2');
  assert.equal(preparePastedCode('a\u0000b'), 'ab');
});

test('Große Texte werden zügig geprüft', () => {
  const big = Array.from({ length: 5000 }, (_, i) => `    wert_${i} = berechne(${i}, faktor=2)  # Zeile ${i}`).join('\n');
  const t0 = performance.now();
  const r = detectCode(big);
  const ms = performance.now() - t0;
  assert.equal(r.isCode, true);
  assert.ok(ms < 500, `zu langsam: ${ms} ms`);
  const prose = 'Dies ist ein ganz normaler Satz in einem langen Text. '.repeat(4000);
  const t1 = performance.now();
  assert.equal(detectCode(prose).isCode, false);
  assert.ok(performance.now() - t1 < 500);
});
