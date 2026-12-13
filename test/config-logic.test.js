import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_DEFAULTS, normalizeConfig, applyConfigPatch } from '../src/main/config-logic.js';

test('normalizeConfig ergänzt closedNotebooks als leeres String-Array', () => {
  const cfg = normalizeConfig({});
  assert.deepEqual(cfg.closedNotebooks, []);
  assert.equal(cfg.tenant, CONFIG_DEFAULTS.tenant);
});

test('normalizeConfig bereinigt defektes closedNotebooks-Feld', () => {
  const cfg = normalizeConfig({ closedNotebooks: 'ungueltig' });
  assert.deepEqual(cfg.closedNotebooks, []);

  const cfg2 = normalizeConfig({ closedNotebooks: [' nb1 ', 42, '', 'nb1', 'nb2'] });
  assert.deepEqual(cfg2.closedNotebooks, ['nb1', 'nb2']);
});

test('applyConfigPatch akzeptiert String-Arrays für closedNotebooks und lehnt andere Typen ab', () => {
  const base = normalizeConfig({});
  const next = applyConfigPatch(base, { closedNotebooks: ['nb1', ' nb2 ', 'nb1', 123, ''], unbekannt: 'x' });
  assert.deepEqual(next.closedNotebooks, ['nb1', 'nb2']);
  assert.equal('unbekannt' in next, false);

  const rejected = applyConfigPatch(next, { closedNotebooks: { a: 1 } });
  assert.deepEqual(rejected.closedNotebooks, ['nb1', 'nb2']);

  const cleared = applyConfigPatch(next, { closedNotebooks: [] });
  assert.deepEqual(cleared.closedNotebooks, []);
});

test('ohne eigene Client-ID gilt die mitgelieferte Registrierung (nur private Konten)', async () => {
  const { BUILTIN_CLIENT_ID, BUILTIN_TENANT } = await import('../src/main/config-logic.js');
  assert.equal(BUILTIN_TENANT, 'consumers');
  assert.match(BUILTIN_CLIENT_ID, /^[0-9a-f-]{36}$/);

  const fresh = normalizeConfig({});
  assert.equal(fresh.clientId, BUILTIN_CLIENT_ID);
  assert.equal(fresh.tenant, 'consumers');

  // Alte config.json mit leerer ID und „common“ → mitgelieferte ID samt ihrem Kontotyp
  const old = normalizeConfig({ clientId: '', tenant: 'common' });
  assert.equal(old.clientId, BUILTIN_CLIENT_ID);
  assert.equal(old.tenant, 'consumers');

  // Eigene ID bleibt mit eigenem Kontotyp erhalten
  const own = normalizeConfig({ clientId: '11111111-2222-3333-4444-555555555555', tenant: 'organizations' });
  assert.equal(own.clientId, '11111111-2222-3333-4444-555555555555');
  assert.equal(own.tenant, 'organizations');

  // Feld im Dialog geleert → zurück zur mitgelieferten Registrierung
  const back = applyConfigPatch(own, { clientId: '  ', tenant: 'common' });
  assert.equal(back.clientId, BUILTIN_CLIENT_ID);
  assert.equal(back.tenant, 'consumers');
});

test('Update-Einstellungen (skippedUpdateVersion, updateRemindAt) werden normalisiert und geprüft', () => {
  const def = normalizeConfig({});
  assert.equal(def.skippedUpdateVersion, '');
  assert.equal(def.updateRemindAt, 0);

  const bad = normalizeConfig({ skippedUpdateVersion: 123, updateRemindAt: -5 });
  assert.equal(bad.skippedUpdateVersion, '');
  assert.equal(bad.updateRemindAt, 0);

  const patched = applyConfigPatch(def, { skippedUpdateVersion: ' 0.3.0 ', updateRemindAt: 1_700_000_000_000 });
  assert.equal(patched.skippedUpdateVersion, '0.3.0');
  assert.equal(patched.updateRemindAt, 1_700_000_000_000);

  const rejected = applyConfigPatch(patched, { skippedUpdateVersion: null, updateRemindAt: Number.NaN });
  assert.equal(rejected.skippedUpdateVersion, '0.3.0');
  assert.equal(rejected.updateRemindAt, 1_700_000_000_000);
});
