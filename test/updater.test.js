import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createUpdateManager } from '../src/main/updater.js';
import { UPDATE_REMIND_DELAY_MS } from '../src/main/updater-logic.js';

class MockCancellationToken {
  constructor() {
    this.cancelled = false;
    this.listeners = [];
  }
  cancel() {
    this.cancelled = true;
    for (const fn of this.listeners) fn();
  }
  onCancel(fn) {
    this.listeners.push(fn);
  }
}

function makeMockUpdater() {
  const emitter = new EventEmitter();
  emitter.autoDownload = true;
  emitter.autoInstallOnAppQuit = true;
  emitter.autoRunAppAfterInstall = false;
  emitter.quitAndInstallCalled = false;
  emitter.checkResult = { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } };
  emitter.checkError = null;
  emitter.downloadError = null;
  emitter.installError = null;
  emitter.checks = 0;
  emitter.downloads = 0;
  emitter.quitAndInstallCalls = [];

  emitter.checkForUpdates = async () => {
    emitter.checks += 1;
    if (emitter.checkError) {
      emitter.emit('error', emitter.checkError);
      throw emitter.checkError;
    }
    return emitter.checkResult;
  };

  emitter.downloadUpdate = async (token) => {
    emitter.downloads += 1;
    emitter.emit('download-progress', { percent: 50, transferred: 500, total: 1000, bytesPerSecond: 250 });
    if (token?.cancelled) {
      const err = new Error('Cancelled');
      err.name = 'CancellationError';
      throw err;
    }
    if (emitter.downloadError) {
      emitter.emit('error', emitter.downloadError);
      throw emitter.downloadError;
    }
    return ['/tmp/kladde-0.3.0.AppImage'];
  };

  emitter.quitAndInstall = (isSilent, isForceRunAfter) => {
    emitter.quitAndInstallCalls.push({ isSilent, isForceRunAfter });
    if (emitter.installError) {
      emitter.quitAndInstallCalled = false;
      emitter.emit('error', emitter.installError);
      return;
    }
    emitter.quitAndInstallCalled = true;
  };

  return emitter;
}

test('Flatpak und ungepackte Builds starten keine automatischen Prüfungen', async () => {
  const mock = makeMockUpdater();
  const states = [];
  const mgr = createUpdateManager({
    appVersion: '0.2.0',
    isPackaged: true,
    platform: 'linux',
    env: { FLATPAK_ID: 'io.github.mindstorms123.Kladde' },
    autoUpdater: mock,
    onState: (s) => states.push(s),
  });

  mgr.start();
  assert.equal(mock.checks, 0);
  const res = await mgr.check({ manual: true });
  assert.equal(mock.checks, 0);
  assert.equal(res.status, 'unsupported');
  assert.equal(res.capability.kind, 'flatpak');
  assert.ok(states.at(-1).promptNonce > 0);
});

test('Automatische Prüfung lädt nicht ungefragt herunter und beachtet Später / Überspringen', async () => {
  const mock = makeMockUpdater();
  let clock = 1_700_000_000_000;
  let cfg = { skippedUpdateVersion: '', updateRemindAt: 0 };
  mock.checkResult = {
    isUpdateAvailable: true,
    updateInfo: { version: '0.3.0', releaseNotes: '<p>Neuheiten</p>' },
  };

  const mgr = createUpdateManager({
    appVersion: '0.2.0',
    isPackaged: true,
    platform: 'linux',
    env: { APPIMAGE: '/opt/Kladde.AppImage' },
    getConfig: () => cfg,
    setConfig: (patch) => { cfg = { ...cfg, ...patch }; },
    autoUpdater: mock,
    CancellationToken: MockCancellationToken,
    now: () => clock,
  });

  // Verfügbar, aber kein automatischer Download
  const first = await mgr.check({ manual: false });
  assert.equal(mock.autoDownload, false);
  assert.equal(mock.autoInstallOnAppQuit, false);
  assert.equal(mock.downloads, 0);
  assert.equal(first.status, 'available');
  assert.equal(first.releaseNotes, 'Neuheiten');

  // „Später erinnern“ unterdrückt innerhalb von 24 h
  mgr.remindLater();
  assert.equal(cfg.updateRemindAt, clock + UPDATE_REMIND_DELAY_MS);
  clock += 6 * 60 * 60 * 1000;
  const snoozed = await mgr.check({ manual: false });
  assert.equal(snoozed.status, 'idle');

  // Nach 24 h wird wieder erinnert
  clock += 19 * 60 * 60 * 1000;
  const woken = await mgr.check({ manual: false });
  assert.equal(woken.status, 'available');

  // „Diese Version überspringen“ merkt sich 0.3.0
  mgr.skipVersion('0.3.0');
  assert.equal(cfg.skippedUpdateVersion, '0.3.0');
  const skipped = await mgr.check({ manual: false });
  assert.equal(skipped.status, 'idle');

  // Manuelle Prüfung zeigt 0.3.0 trotzdem an
  const manual = await mgr.check({ manual: true });
  assert.equal(manual.status, 'available');

  // Neuere Version 0.4.0 wird auch automatisch wieder gemeldet
  mock.checkResult = { isUpdateAvailable: true, updateInfo: { version: '0.4.0' } };
  const newer = await mgr.check({ manual: false });
  assert.equal(newer.status, 'available');
  assert.equal(newer.availableVersion, '0.4.0');
});

test('Manuelle Prüfung meldet „Kladde ist aktuell“ und fängt Fehler sauber ab', async () => {
  const mock = makeMockUpdater();
  const mgr = createUpdateManager({
    appVersion: '0.2.0',
    isPackaged: true,
    platform: 'linux',
    env: {},
    packageType: 'deb',
    autoUpdater: mock,
  });

  const upToDate = await mgr.check({ manual: true });
  assert.equal(upToDate.status, 'up-to-date');

  // Hintergrundfehler bleiben still
  mock.checkError = new Error('getaddrinfo ENOTFOUND github.com');
  const bgErr = await mgr.check({ manual: false });
  assert.notEqual(bgErr.status, 'error');

  // Manueller Fehler wird verständlich gemeldet
  const manErr = await mgr.check({ manual: true });
  assert.equal(manErr.status, 'error');
  assert.match(manErr.error.message, /Internetverbindung|GitHub/);
});

test('Download, Schließ-Ablauf-Schutz, Install-on-Quit und pkexec-Fehlerbehandlung', async () => {
  const mock = makeMockUpdater();
  mock.checkResult = { isUpdateAvailable: true, updateInfo: { version: '0.3.0' } };
  let closeRequested = 0;

  const mgr = createUpdateManager({
    appVersion: '0.2.0',
    isPackaged: true,
    platform: 'linux',
    env: {},
    packageType: 'rpm',
    autoUpdater: mock,
    CancellationToken: MockCancellationToken,
    onRequestCloseForRestart: () => { closeRequested += 1; },
  });

  await mgr.check({ manual: true });
  const downloaded = await mgr.download();
  assert.equal(downloaded.status, 'downloaded');
  assert.equal(downloaded.progress.percent, 100);

  // Neustart anfordern → fragt Schließen an; Abbrechen bei ungespeicherten Änderungen setzt Flag zurück
  mgr.installNow();
  assert.equal(closeRequested, 1);
  assert.equal(mgr.hasPendingInstallOnClose(), true);
  mgr.cancelPendingRestart();
  assert.equal(mgr.hasPendingInstallOnClose(), false);

  // Beim Beenden installieren
  mgr.installOnQuit();
  assert.equal(mgr.hasPendingInstallOnClose(), true);
  const quitRes = mgr.runInstallOnClose();
  assert.deepEqual(quitRes, { ran: true, ok: true });
  assert.deepEqual(mock.quitAndInstallCalls[0], { isSilent: true, isForceRunAfter: false });

  // pkexec-Fehler beim Neustart abfangen
  mock.installError = new Error('Command pkexec exited with code 126');
  mgr.installNow();
  const failRes = mgr.runInstallOnClose();
  assert.equal(failRes.ran, true);
  assert.equal(failRes.ok, false);
  assert.match(failRes.error.message, /pkexec/i);
  assert.match(failRes.error.releaseUrl, /v0\.3\.0/);
});
