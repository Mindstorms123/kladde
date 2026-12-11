import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeFilename } from '../src/main/filename.js';

test('gültiger Dateiname bleibt erhalten', () => {
  assert.equal(sanitizeFilename('Übungsblatt 7.pdf'), 'Übungsblatt 7.pdf');
});

test('Pfad-Traversal wird entfernt', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\Windows\\System32\\cmd.exe'), 'cmd.exe');
  assert.equal(sanitizeFilename('..'), 'anhang');
  assert.equal(sanitizeFilename('../..'), 'anhang');
});

test('unsichere Zeichen und Null-Bytes werden ersetzt', () => {
  assert.equal(sanitizeFilename('a<b>c:d"e|f?g*h\0.txt'), 'a_b_c_d_e_f_g_h.txt');
  assert.equal(sanitizeFilename('...versteckt.pdf'), 'versteckt.pdf');
});

test('leerer Name oder Windows-Gerätename fällt auf sicheren Namen zurück', () => {
  assert.equal(sanitizeFilename(''), 'anhang');
  assert.equal(sanitizeFilename('   '), 'anhang');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFilename('nul'), '_nul');
});

test('überlanger Dateiname behält die Erweiterung', () => {
  const long = `${'a'.repeat(250)}.pdf`;
  const res = sanitizeFilename(long);
  assert.ok(res.length <= 180);
  assert.ok(res.endsWith('.pdf'));
});
