import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INK_SYNC_FORMAT,
  INK_SYNC_VERSION,
  encodeInkPayload,
  decodeInkPayload,
  compressInkPayload,
  decodeInkAuto,
} from '../../src/renderer/ink-sync/codec.js';
import {
  INK_BOX_DATA_ID,
  INK_DATA_ID,
  INK_ATTACHMENT_NAME,
  findInkAttachment,
  buildInkAttachmentCommands,
  mergeInkSources,
} from '../../src/renderer/ink-sync/commands.js';

const sampleInk = {
  groups: {
    g1: {
      left: 100,
      top: 220,
      width: 310,
      height: 85,
      strokes: [
        {
          id: 's1',
          kind: 'pen',
          color: '#1d2a44',
          width: 2.2,
          opacity: 1,
          points: [
            { x: 105.14, y: 230.86, p: 0.4567, t: 1001 },
            { x: 120.02, y: 245.51, p: 0.7812, t: 1016 },
          ],
        },
        {
          id: 's2',
          kind: 'highlighter',
          color: '#ffe066',
          width: 14,
          opacity: 0.35,
          points: [
            { x: 110, y: 250, p: 0.5, t: 1100 },
            { x: 300, y: 250, p: 0.5, t: 1140 },
          ],
        },
      ],
    },
  },
};

test('encodeInkPayload und decodeInkPayload erhalten Gruppen, Werkzeuge und quantisierte Punkte', () => {
  const { json, bytes, stats } = encodeInkPayload(sampleInk, { updatedAt: 1733940000000 });
  assert.equal(stats.groups, 1);
  assert.equal(stats.strokes, 2);
  assert.equal(stats.points, 4);
  assert.equal(bytes.byteLength, Buffer.byteLength(json, 'utf8'));

  const parsed = JSON.parse(json);
  assert.equal(parsed.format, INK_SYNC_FORMAT);
  assert.equal(parsed.v, INK_SYNC_VERSION);

  const decoded = decodeInkPayload(bytes);
  assert.equal(decoded.updatedAt, 1733940000000);
  assert.deepEqual(decoded.groups.g1.left, 100);
  assert.deepEqual(decoded.groups.g1.strokes[0], {
    id: 's1',
    kind: 'pen',
    color: '#1d2a44',
    width: 2.2,
    opacity: 1,
    points: [
      { x: 105.1, y: 230.9, p: 0.457, t: 0 },
      { x: 120, y: 245.5, p: 0.781, t: 0 },
    ],
  });
  assert.equal(decoded.groups.g1.strokes[1].kind, 'highlighter');
  assert.equal(decoded.groups.g1.strokes[1].opacity, 0.35);
});

test('kompaktes Format spart gegenüber rohem Kladde-JSON deutlich Platz', () => {
  const densePoints = Array.from({ length: 200 }, (_, i) => ({
    x: 50 + i * 1.23456,
    y: 100 + Math.sin(i / 5) * 20,
    p: 0.5 + (i % 10) * 0.04,
    t: 1700000000000 + i * 8,
  }));
  const largeInk = {
    groups: {
      dense: {
        left: 40,
        top: 80,
        width: 300,
        height: 60,
        strokes: [{ id: 'st-dense', kind: 'pen', color: '#000000', width: 2, opacity: 1, points: densePoints }],
      },
    },
  };
  const rawSize = Buffer.byteLength(JSON.stringify(largeInk), 'utf8');
  const { stats } = encodeInkPayload(largeInk);
  assert.ok(stats.byteLength < rawSize * 0.5, `Erwartet <50% von ${rawSize}, war ${stats.byteLength}`);
});

test('compressInkPayload und decodeInkAuto funktionieren für Gzip und Klartext-JSON', async () => {
  const { bytes: gzBytes } = await compressInkPayload(sampleInk);
  assert.equal(gzBytes[0], 0x1f);
  assert.equal(gzBytes[1], 0x8b);

  const fromGz = await decodeInkAuto(gzBytes);
  const { bytes: plainBytes } = encodeInkPayload(sampleInk);
  const fromPlain = await decodeInkAuto(plainBytes);
  assert.deepEqual(fromGz, fromPlain);
});

test('decodeInkPayload lehnt ungültige Eingaben und unbekannte Versionen sauber ab', () => {
  assert.throws(() => decodeInkPayload('kein json'), /kein gültiges JSON/);
  assert.throws(() => decodeInkPayload('{"format":"anders","v":1,"groups":{}}'), /Unbekanntes Format/);
  assert.throws(() => decodeInkPayload(`{"format":"${INK_SYNC_FORMAT}","v":99,"groups":{}}`), /Nicht unterstützte Vektor-Version/);
  assert.throws(() => decodeInkPayload(`{"format":"${INK_SYNC_FORMAT}","v":1,"groups":{"g":{"b":[0,0,1],"s":[]}}}`), /Ungültige Gruppe/);
});

test('findInkAttachment erkennt <object> unabhängig von Attributreihenfolge und IDs', () => {
  const html = `
    <body data-absolute-enabled="true">
      <div data-id="${INK_BOX_DATA_ID}" style="position:absolute;left:48px;top:48px;width:240px">
        <object id="obj:{abc}{1}" type="application/json" data="https://graph.microsoft.com/v1.0/me/onenote/resources/0-res123!1-abc/$value" data-attachment="${INK_ATTACHMENT_NAME}" data-id="${INK_DATA_ID}" />
      </div>
    </body>`;
  const info = findInkAttachment(html);
  assert.equal(info.found, true);
  assert.equal(info.hasBox, true);
  assert.equal(info.id, 'obj:{abc}{1}');
  assert.equal(info.dataId, INK_DATA_ID);
  assert.equal(info.resourceId, '0-res123!1-abc');

  const missing = findInkAttachment('<body><div><p>Leer</p></div></body>');
  assert.equal(missing.found, false);
  assert.equal(missing.hasBox, false);
  assert.equal(missing.resourceId, null);
});

test('buildInkAttachmentCommands deckt Anlegen, Ersetzen, Nachfüllen und Löschen ab', () => {
  const createCmds = buildInkAttachmentCommands({
    existing: { found: false, hasBox: false },
    hasGroups: true,
    partName: 'inkvec1',
    left: 48,
    top: 32,
  });
  assert.equal(createCmds.length, 1);
  assert.equal(createCmds[0].target, 'body');
  assert.equal(createCmds[0].action, 'append');
  assert.match(createCmds[0].content, /data-id="kl-inkdata-box"/);
  assert.match(createCmds[0].content, /data-attachment="kladde-ink\.json"/);
  assert.match(createCmds[0].content, /data="name:inkvec1"/);

  const replaceCmds = buildInkAttachmentCommands({
    existing: { found: true, hasBox: true, dataId: INK_DATA_ID, id: 'obj:{1}' },
    hasGroups: true,
    partName: 'inkvec2',
  });
  assert.deepEqual(replaceCmds, [{
    target: `#${INK_DATA_ID}`,
    action: 'replace',
    content: `<object data-id="${INK_DATA_ID}" data-attachment="${INK_ATTACHMENT_NAME}" data="name:inkvec2" type="application/json"></object>`,
  }]);

  const refillCmds = buildInkAttachmentCommands({
    existing: { found: false, hasBox: true },
    hasGroups: true,
    partName: 'inkvec3',
  });
  assert.equal(refillCmds[0].target, `#${INK_BOX_DATA_ID}`);
  assert.equal(refillCmds[0].action, 'append');

  const clearCmds = buildInkAttachmentCommands({
    existing: { found: true, hasBox: true, dataId: INK_DATA_ID },
    hasGroups: false,
    partName: 'inkempty',
  });
  assert.deepEqual(clearCmds, [{
    target: `#${INK_DATA_ID}`,
    action: 'replace',
    content: `<object data-id="${INK_DATA_ID}" data-attachment="${INK_ATTACHMENT_NAME}" data="name:inkempty" type="application/json"></object>`,
  }]);

  const noopCmds = buildInkAttachmentCommands({
    existing: { found: false, hasBox: false },
    hasGroups: false,
  });
  assert.deepEqual(noopCmds, []);
});

test('mergeInkSources bevorzugt Remote-Vektoren und verwirft in OneNote gelöschte Gruppen', () => {
  const pageHtml = `<div data-id="kl-inkbox-g1"><img data-id="kl-ink-g1" src="..." /></div>`;
  const remoteInk = {
    groups: {
      g1: { left: 10, top: 20, width: 50, height: 30, strokes: [{ id: 'r1', points: [{ x: 1, y: 2, p: 0.5 }] }] },
      deletedInOneNote: { left: 0, top: 0, width: 10, height: 10, strokes: [{ id: 'r2', points: [{ x: 1, y: 1, p: 0.5 }] }] },
    },
  };
  const localInk = {
    groups: {
      g1: { left: 10, top: 20, width: 50, height: 30, strokes: [{ id: 'old-local', points: [{ x: 9, y: 9, p: 0.5 }] }] },
    },
  };
  const merged = mergeInkSources({ remoteInk, localInk, pageHtml });
  assert.deepEqual(Object.keys(merged.groups), ['g1']);
  assert.equal(merged.groups.g1.strokes[0].id, 'r1');

  const fallback = mergeInkSources({ remoteInk: null, localInk, pageHtml });
  assert.equal(fallback.groups.g1.strokes[0].id, 'old-local');
});
