import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASES_URL,
  UPDATE_REMIND_DELAY_MS,
  buildReleaseUrl,
  compareVersions,
  computeRemindAt,
  detectUpdateCapability,
  formatReleaseNotes,
  formatUpdateError,
  isNewerVersion,
  parseVersion,
  shouldNotifyUpdate,
} from '../src/main/updater-logic.js';

test('Versionsvergleich erkennt neuere Versionen, Präfixe und Vorabversionen', () => {
  assert.equal(parseVersion('v0.2.0')?.raw, '0.2.0');
  assert.equal(parseVersion('ungueltig'), null);

  assert.equal(compareVersions('0.3.0', '0.2.0'), 1);
  assert.equal(compareVersions('v0.2.0', '0.2.0'), 0);
  assert.equal(compareVersions('0.2.0', '0.10.0'), -1);
  assert.equal(compareVersions('0.3.0', '0.3.0-beta.1'), 1);
  assert.equal(compareVersions('0.3.0-beta.10', '0.3.0-beta.2'), 1);

  assert.equal(isNewerVersion('0.3.0', '0.2.0'), true);
  assert.equal(isNewerVersion('0.2.0', '0.2.0'), false);
  assert.equal(isNewerVersion('0.1.9', '0.2.0'), false);

  assert.equal(buildReleaseUrl('0.3.0'), `${RELEASES_URL}/tag/v0.3.0`);
  assert.equal(buildReleaseUrl(''), RELEASES_URL);
});

test('Pakettyp-Erkennung blockiert Flatpak und ungepackte Builds, erlaubt AppImage/DEB/RPM', () => {
  const flatpak = detectUpdateCapability({
    platform: 'linux',
    isPackaged: true,
    env: { FLATPAK_ID: 'io.github.mindstorms123.Kladde', APPIMAGE: '/tmp/x.AppImage' },
    packageType: '',
  });
  assert.equal(flatpak.supported, false);
  assert.equal(flatpak.kind, 'flatpak');
  assert.match(flatpak.message, /Flatpak/i);

  const dev = detectUpdateCapability({ platform: 'linux', isPackaged: false, env: {}, packageType: '' });
  assert.equal(dev.supported, false);
  assert.equal(dev.kind, 'unpacked');

  const appimage = detectUpdateCapability({
    platform: 'linux',
    isPackaged: true,
    env: { APPIMAGE: '/home/user/Kladde-0.2.0.AppImage' },
    packageType: '',
  });
  assert.equal(appimage.supported, true);
  assert.equal(appimage.kind, 'appimage');
  assert.equal(appimage.usesRootPrompt, false);

  const deb = detectUpdateCapability({ platform: 'linux', isPackaged: true, env: {}, packageType: 'deb\n' });
  assert.equal(deb.supported, true);
  assert.equal(deb.kind, 'deb');
  assert.equal(deb.usesRootPrompt, true);

  const rpm = detectUpdateCapability({ platform: 'linux', isPackaged: true, env: {}, packageType: 'rpm' });
  assert.equal(rpm.supported, true);
  assert.equal(rpm.kind, 'rpm');
  assert.equal(rpm.usesRootPrompt, true);

  const archive = detectUpdateCapability({ platform: 'linux', isPackaged: true, env: {}, packageType: '' });
  assert.equal(archive.supported, false);
  assert.equal(archive.kind, 'archive');
});

test('shouldNotifyUpdate beachtet Überspringen, 24h-Erinnerung und manuelle Prüfungen', () => {
  const now = 1_700_000_000_000;
  const remindAt = computeRemindAt(now);
  assert.equal(remindAt, now + UPDATE_REMIND_DELAY_MS);

  // Gleiche oder ältere Version meldet nie
  assert.deepEqual(shouldNotifyUpdate({ availableVersion: '0.2.0', currentVersion: '0.2.0', manual: true, now }), {
    notify: false,
    reason: 'up-to-date',
  });

  // Übersprungene Version unterdrückt automatische Meldung, aber nicht manuelle Suche oder neuere Version
  assert.deepEqual(shouldNotifyUpdate({
    availableVersion: '0.3.0',
    currentVersion: '0.2.0',
    manual: false,
    skippedVersion: '0.3.0',
    now,
  }), { notify: false, reason: 'skipped' });

  assert.deepEqual(shouldNotifyUpdate({
    availableVersion: '0.3.0',
    currentVersion: '0.2.0',
    manual: true,
    skippedVersion: '0.3.0',
    now,
  }), { notify: true, reason: 'manual' });

  assert.deepEqual(shouldNotifyUpdate({
    availableVersion: '0.4.0',
    currentVersion: '0.2.0',
    manual: false,
    skippedVersion: '0.3.0',
    now,
  }), { notify: true, reason: 'available' });

  // „Später erinnern“ sperrt vor Ablauf von 24 h und meldet danach wieder
  assert.deepEqual(shouldNotifyUpdate({
    availableVersion: '0.3.0',
    currentVersion: '0.2.0',
    manual: false,
    remindAt,
    now: now + UPDATE_REMIND_DELAY_MS - 1000,
  }), { notify: false, reason: 'snoozed' });

  assert.deepEqual(shouldNotifyUpdate({
    availableVersion: '0.3.0',
    currentVersion: '0.2.0',
    manual: false,
    remindAt,
    now: now + UPDATE_REMIND_DELAY_MS,
  }), { notify: true, reason: 'available' });
});

test('formatReleaseNotes bereinigt GitHub-HTML, Listen und kürzt lange Texte', () => {
  const html = '<p>Neues in 0.3.0:</p><ul><li>Stiftdruck &amp; Neigung</li><li>Export als <code>PDF</code></li></ul>';
  const formatted = formatReleaseNotes(html);
  assert.equal(formatted, 'Neues in 0.3.0:\n• Stiftdruck & Neigung\n• Export als PDF');

  const multi = formatReleaseNotes([
    { version: '0.3.0', note: '<p>Update-Funktion</p>' },
    { version: '0.2.0', note: '<p>Basis</p>' },
  ]);
  assert.match(multi, /Version 0\.3\.0\nUpdate-Funktion/);
  assert.match(multi, /Version 0\.2\.0\nBasis/);

  const long = formatReleaseNotes('a'.repeat(100), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
});

test('formatUpdateError liefert verständliche Meldungen und Release-Link bei pkexec- und Netzfehlern', () => {
  const cancelled = formatUpdateError(new Error('Command pkexec exited with code 126'), { kind: 'deb' }, '0.3.0');
  assert.match(cancelled.message, /pkexec/i);
  assert.equal(cancelled.releaseUrl, `${RELEASES_URL}/tag/v0.3.0`);

  const noAgent = formatUpdateError(new Error('Command pkexec exited with code 127'), { kind: 'rpm' });
  assert.match(noAgent.message, /Polkit|pkexec/i);
  assert.equal(noAgent.releaseUrl, RELEASES_URL);

  const pkgErr = formatUpdateError(new Error('Command dpkg exited with code 1'), { kind: 'deb' }, '0.3.0');
  assert.match(pkgErr.message, /Release-Seite/);

  const netErr = formatUpdateError(new Error('getaddrinfo ENOTFOUND github.com'), { kind: 'appimage' });
  assert.match(netErr.message, /Internetverbindung|GitHub/);
});
