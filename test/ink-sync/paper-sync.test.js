import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeInkPayload, decodeInkPayload, compressInkPayload, decodeInkAuto, INK_SYNC_VERSION } from '../../src/renderer/ink-sync/codec.js';
import { mergeInkSources, buildInkAttachmentCommands, isCacheStaleForLocal } from '../../src/renderer/ink-sync/commands.js';

const groups = {
  g1: { left: 10, top: 20, width: 30, height: 40, strokes: [{ id: 's1', kind: 'pen', color: '#000', width: 2, points: [{ x: 1, y: 2, p: 0.5 }] }] },
};

test('Codec ohne Papier: kein paper-Feld (Format unverändert)', () => {
  const { json } = encodeInkPayload({ groups });
  assert.ok(!json.includes('paper'));
  const back = decodeInkPayload(json);
  assert.ok(!('paper' in back));
  assert.equal(Object.keys(back.groups).length, 1);
});

test('Codec mit Papier: Rundreise, Version bleibt 1', () => {
  const { json } = encodeInkPayload({ groups, paper: { pattern: 'grid-5', color: 'grey', margin: true } });
  const raw = JSON.parse(json);
  assert.equal(raw.v, INK_SYNC_VERSION);
  assert.equal(INK_SYNC_VERSION, 1);
  assert.deepEqual(raw.paper, { pattern: 'grid-5', color: 'grey', margin: true });
  const back = decodeInkPayload(json);
  assert.deepEqual(back.paper, { pattern: 'grid-5', color: 'grey', margin: true });
  assert.equal(back.groups.g1.strokes.length, 1);
});

test('Codec: Papier ohne Striche und „ohne“ als explizites null', () => {
  const only = decodeInkPayload(encodeInkPayload({ groups: {}, paper: { pattern: 'dots' } }).json);
  assert.deepEqual(only, { groups: {}, paper: { pattern: 'dots', color: 'blue', margin: false } });
  const off = encodeInkPayload({ groups, paper: null }).json;
  assert.equal(JSON.parse(off).paper, null);
  assert.equal(decodeInkPayload(off).paper, null);
});

test('Codec: unbekanntes Muster einer neueren Kladde → ohne Papier, Striche bleiben lesbar', () => {
  const json = JSON.stringify({ format: 'kladde-ink', v: 1, paper: { pattern: 'hex-zukunft', extra: 1 }, groups: { g: { b: [0, 0, 5, 5], s: [{ id: 'a', k: 'p', c: '#000', w: 2, pts: [1, 1, 0.5] }] } } });
  const back = decodeInkPayload(json);
  assert.equal(back.paper, null);
  assert.equal(back.groups.g.strokes.length, 1);
});

test('Ältere Leser: ein Payload mit paper ist strukturell wie bisher (groups unverändert)', () => {
  const a = JSON.parse(encodeInkPayload({ groups }).json);
  const b = JSON.parse(encodeInkPayload({ groups, paper: { pattern: 'grid-5' } }).json);
  delete b.paper;
  assert.deepEqual(a, b);
});

test('Gzip-Rundreise mit Papier', async () => {
  const { bytes } = await compressInkPayload({ groups, paper: { pattern: 'staff' } });
  const back = await decodeInkAuto(bytes);
  assert.equal(back.paper.pattern, 'staff');
});

test('mergeInkSources: Papier vom Anhang, sonst lokal', () => {
  const pageHtml = '<img data-id="kl-ink-g1" />';
  const remote = { groups, paper: { pattern: 'dots', color: 'blue', margin: false } };
  const local = { groups: {}, paper: { pattern: 'grid-5', color: 'blue', margin: false } };
  assert.deepEqual(mergeInkSources({ remoteInk: remote, localInk: local, pageHtml }).paper, remote.paper);
  assert.deepEqual(mergeInkSources({ remoteInk: { groups }, localInk: local, pageHtml }).paper, local.paper);
  assert.equal(mergeInkSources({ remoteInk: { groups, paper: null }, localInk: local, pageHtml }).paper, null);
  assert.ok(!('paper' in mergeInkSources({ remoteInk: { groups }, localInk: { groups: {} }, pageHtml })));
});

test('Anhang-Befehle: reine Papier-Seite legt Anhang an bzw. ersetzt ihn (hasGroups = Inhalt vorhanden)', () => {
  const add = buildInkAttachmentCommands({ existing: { found: false, hasBox: false }, hasGroups: true, partName: 'kladdeinkab' });
  assert.equal(add[0].target, 'body');
  assert.equal(add[0].action, 'append');
  const rep = buildInkAttachmentCommands({ existing: { found: true, hasBox: true, dataId: 'kl-ink-data' }, hasGroups: true, partName: 'kladdeinkab' });
  assert.deepEqual(rep.map((c) => [c.target, c.action]), [['#kl-ink-data', 'replace']]);
  const del = buildInkAttachmentCommands({ existing: { found: true, hasBox: true, dataId: 'kl-ink-data' }, hasGroups: false, partName: 'kladdeinkempty' });
  assert.deepEqual(del, [{
    target: '#kl-ink-data',
    action: 'replace',
    content: '<object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="name:kladdeinkempty" type="application/json"></object>',
  }]);
  assert.deepEqual(buildInkAttachmentCommands({ existing: { found: false, hasBox: false }, hasGroups: false }), []);
});

test('isCacheStaleForLocal und mergeInkSources: veralteter Cache überschreibt lokalen Stand nicht', () => {
  const local = {
    groups,
    paper: { pattern: 'grid-5', color: 'blue', margin: false },
    layout: { format: 'A4', orientation: 'portrait', sheets: 1 },
    savedAt: 2000,
  };
  assert.equal(isCacheStaleForLocal({ localInk: local, cachedAt: 1000 }), true);
  assert.equal(isCacheStaleForLocal({ localInk: local, stale: true, cachedAt: 3000 }), true);
  assert.equal(isCacheStaleForLocal({ localInk: local, cachedAt: 3000 }), false);
  assert.equal(isCacheStaleForLocal({ localInk: { groups: {} }, cachedAt: null }), false);

  const staleMerged = mergeInkSources({
    remoteInk: { groups: {}, paper: null, layout: null },
    localInk: local,
    pageHtml: '<p>alt ohne ink-img</p>',
    cachedAt: 1000,
  });
  assert.deepEqual(staleMerged.paper, local.paper);
  assert.deepEqual(staleMerged.layout, local.layout);
  assert.equal(staleMerged.groups.g1.strokes.length, 1);
});
