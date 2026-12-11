import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffContainer, titleCommand, newInkCommand } from '../src/renderer/patch.js';

const A = { id: 'p:{a}{1}', html: '<p>Eins</p>' };
const B = { id: 'p:{b}{2}', html: '<p>Zwei</p>' };
const C = { id: 'p:{c}{3}', html: '<p>Drei</p>' };

test('unverändert → keine Befehle', () => {
  assert.deepEqual(diffContainer('div:{x}', [A, B], [A, B]), []);
});

test('Änderung → replace über generierte ID', () => {
  const cmds = diffContainer('div:{x}', [A, B], [A, { ...B, html: '<p>Zwei!</p>' }]);
  assert.deepEqual(cmds, [{ target: B.id, action: 'replace', content: '<p>Zwei!</p>' }]);
});

test('neue Blöcke nach Anker werden als ein insert in Reihenfolge eingefügt', () => {
  const cmds = diffContainer('div:{x}', [A, B], [A, { id: null, html: '<p>n1</p>' }, { id: null, html: '<p>n2</p>' }, B]);
  assert.deepEqual(cmds, [{ target: A.id, action: 'insert', position: 'after', content: '<p>n1</p><p>n2</p>' }]);
});

test('neuer Block ganz vorne → insert before nächstem Anker', () => {
  const cmds = diffContainer('div:{x}', [A], [{ id: null, html: '<p>n</p>' }, A]);
  assert.deepEqual(cmds, [{ target: A.id, action: 'insert', position: 'before', content: '<p>n</p>' }]);
});

test('leerer Container → append', () => {
  const cmds = diffContainer('div:{x}', [], [{ id: null, html: '<p>n</p>' }]);
  assert.deepEqual(cmds, [{ target: 'div:{x}', action: 'append', content: '<p>n</p>' }]);
});

test('gelöschter Block → replace mit leerem Inhalt, zuletzt', () => {
  const cmds = diffContainer('div:{x}', [A, B, C], [A, { id: null, html: '<p>neu</p>' }, C]);
  assert.deepEqual(cmds, [
    { target: A.id, action: 'insert', position: 'after', content: '<p>neu</p>' },
    { target: B.id, action: 'replace', content: '' },
  ]);
});

test('doppelte ID nach Enter-Teilen → zweites Vorkommen ist neu', () => {
  const cmds = diffContainer('div:{x}', [A], [{ ...A, html: '<p>Ei</p>' }, { id: A.id, html: '<p>ns</p>' }]);
  assert.deepEqual(cmds, [
    { target: A.id, action: 'insert', position: 'after', content: '<p>ns</p>' },
    { target: A.id, action: 'replace', content: '<p>Ei</p>' },
  ]);
});

test('Leerraum-Unterschiede zählen nicht', () => {
  assert.deepEqual(diffContainer('d', [A], [{ ...A, html: '<p>Eins</p>\n' }]), []);
});

test('Titel', () => {
  assert.deepEqual(titleCommand('a', 'a'), []);
  assert.deepEqual(titleCommand('a', 'b & c'), [{ target: 'title', action: 'replace', content: 'b &amp; c' }]);
});

test('Zeichnung als Bild in positioniertem div', () => {
  const c = newInkCommand({ groupId: 'g1', partName: 'inkg1', left: 10.4, top: 20.6, width: 100, height: 50 });
  assert.equal(c.target, 'body');
  assert.match(c.content, /position:absolute;left:10px;top:21px;width:100px/);
  assert.match(c.content, /src="name:inkg1"/);
});
