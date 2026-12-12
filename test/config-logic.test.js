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
