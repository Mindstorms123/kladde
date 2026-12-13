// Update-Verwaltung im Hauptprozess (electron-updater)
import fs from 'node:fs';
import path from 'node:path';
import electronUpdater from 'electron-updater';
import {
  RELEASES_URL,
  UPDATE_INITIAL_DELAY_MS,
  UPDATE_CHECK_INTERVAL_MS,
  buildReleaseUrl,
  computeRemindAt,
  detectUpdateCapability,
  formatReleaseNotes,
  formatUpdateError,
  isNewerVersion,
  shouldNotifyUpdate,
} from './updater-logic.js';

const { CancellationToken: DefaultCancellationToken } = electronUpdater;

/** Liest die von electron-builder erzeugte Paketkennung (deb/rpm/pacman) aus resources/package-type. */
export function readPackageType(resourcesPath = process.resourcesPath) {
  if (!resourcesPath) return '';
  try {
    return fs.readFileSync(path.join(resourcesPath, 'package-type'), 'utf8').trim();
  } catch {
    return '';
  }
}

export function createUpdateManager({
  appVersion,
  isPackaged = false,
  platform = process.platform,
  env = process.env,
  packageType = '',
  demoEnabled = false,
  getConfig = () => ({}),
  setConfig = () => {},
  onState = () => {},
  onRequestCloseForRestart = () => {},
  autoUpdater = null,
  CancellationToken = DefaultCancellationToken,
  now = () => Date.now(),
  initialDelayMs = UPDATE_INITIAL_DELAY_MS,
  checkIntervalMs = UPDATE_CHECK_INTERVAL_MS,
} = {}) {
  const capability = detectUpdateCapability({ platform, isPackaged, env, packageType });

  let state = {
    status: capability.supported ? 'idle' : 'unsupported',
    currentVersion: String(appVersion || ''),
    availableVersion: '',
    releaseNotes: '',
    releaseUrl: RELEASES_URL,
    capability,
    progress: null,
    installOnQuit: false,
    error: null,
    manual: false,
    promptNonce: 0,
  };

  let updaterAttached = false;
  let initialTimer = null;
  let intervalTimer = null;
  let activeCheck = null;
  let activeDownload = null;
  let cancelToken = null;
  let manualDuringCheck = false;
  let restartRequested = false;
  let installingNow = false;
  let lastInstallError = null;

  function getState() {
    return {
      ...state,
      capability: { ...state.capability },
      progress: state.progress ? { ...state.progress } : null,
      error: state.error ? { ...state.error } : null,
    };
  }

  function emit(patch = {}, { bumpPrompt = false } = {}) {
    state = {
      ...state,
      ...patch,
      ...(bumpPrompt ? { promptNonce: state.promptNonce + 1 } : {}),
    };
    onState(getState());
  }

  function getUpdater() {
    const u = autoUpdater || electronUpdater.autoUpdater;
    if (!updaterAttached) {
      updaterAttached = true;
      u.autoDownload = false;
      u.autoInstallOnAppQuit = false;
      u.autoRunAppAfterInstall = true;
      u.on('download-progress', (p) => {
        if (state.status !== 'downloading') return;
        emit({
          progress: {
            percent: Math.max(0, Math.min(100, Number(p?.percent) || 0)),
            transferred: Number(p?.transferred) || 0,
            total: Number(p?.total) || 0,
            bytesPerSecond: Number(p?.bytesPerSecond) || 0,
          },
        });
      });
      u.on('error', (err) => {
        if (installingNow) lastInstallError = err;
      });
    }
    return u;
  }

  async function check({ manual = false } = {}) {
    if (!capability.supported) {
      if (manual) emit({ status: 'unsupported', error: null, manual: true }, { bumpPrompt: true });
      return getState();
    }
    if (demoEnabled && !manual) return getState();

    if (state.status === 'downloading' || state.status === 'downloaded') {
      if (manual) emit({ manual: true }, { bumpPrompt: true });
      return getState();
    }

    if (activeCheck) {
      if (manual) {
        manualDuringCheck = true;
        emit({ status: 'checking', error: null, manual: true }, { bumpPrompt: true });
      }
      return activeCheck;
    }

    manualDuringCheck = Boolean(manual);
    if (manualDuringCheck) {
      emit({ status: 'checking', error: null, progress: null, manual: true }, { bumpPrompt: true });
    }

    activeCheck = (async () => {
      try {
        const res = await getUpdater().checkForUpdates();
        const isManual = manualDuringCheck;
        if (!res) {
          if (isManual) emit({ status: 'unsupported', error: null, manual: true }, { bumpPrompt: true });
          return getState();
        }
        const info = res.updateInfo || res.versionInfo || {};
        const availableVersion = String(info.version || '').trim();
        const cfg = getConfig() || {};
        const decision = shouldNotifyUpdate({
          availableVersion,
          currentVersion: state.currentVersion,
          manual: isManual,
          skippedVersion: cfg.skippedUpdateVersion,
          remindAt: cfg.updateRemindAt,
          now: now(),
        });

        if (!isNewerVersion(availableVersion, state.currentVersion)) {
          if (isManual) {
            emit({
              status: 'up-to-date',
              availableVersion: '',
              releaseNotes: '',
              releaseUrl: RELEASES_URL,
              error: null,
              manual: true,
            }, { bumpPrompt: true });
          } else {
            emit({
              status: 'idle',
              availableVersion: '',
              releaseNotes: '',
              releaseUrl: RELEASES_URL,
              error: null,
              manual: false,
            });
          }
          return getState();
        }

        const releaseNotes = formatReleaseNotes(info.releaseNotes);
        const releaseUrl = buildReleaseUrl(availableVersion);
        if (decision.notify) {
          emit({
            status: 'available',
            availableVersion,
            releaseNotes,
            releaseUrl,
            error: null,
            progress: null,
            installOnQuit: false,
            manual: isManual,
          }, { bumpPrompt: true });
        } else {
          emit({
            status: 'idle',
            availableVersion,
            releaseNotes,
            releaseUrl,
            error: null,
            manual: false,
          });
        }
        return getState();
      } catch (err) {
        const isManual = manualDuringCheck;
        if (isManual) {
          emit({
            status: 'error',
            error: formatUpdateError(err, capability, state.availableVersion),
            manual: true,
          }, { bumpPrompt: true });
        } else {
          console.warn('[updater] Hintergrundprüfung fehlgeschlagen:', err?.message || err);
        }
        return getState();
      } finally {
        activeCheck = null;
        manualDuringCheck = false;
      }
    })();

    return activeCheck;
  }

  async function download() {
    if (!capability.supported) return getState();
    if (state.status === 'downloaded') return getState();
    if (activeDownload) return activeDownload;

    setConfig({ updateRemindAt: 0, skippedUpdateVersion: '' });
    cancelToken = new CancellationToken();
    emit({
      status: 'downloading',
      error: null,
      progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
    });

    activeDownload = (async () => {
      try {
        await getUpdater().downloadUpdate(cancelToken);
        emit({
          status: 'downloaded',
          error: null,
          progress: {
            percent: 100,
            transferred: state.progress?.total || 0,
            total: state.progress?.total || 0,
            bytesPerSecond: 0,
          },
        }, { bumpPrompt: true });
      } catch (err) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.name === 'CancellationError' || msg.includes('cancelled') || msg.includes('canceled')) {
          emit({ status: 'available', progress: null, error: null });
        } else {
          emit({
            status: 'error',
            progress: null,
            error: formatUpdateError(err, capability, state.availableVersion),
          }, { bumpPrompt: true });
        }
      } finally {
        activeDownload = null;
        cancelToken = null;
      }
      return getState();
    })();

    return activeDownload;
  }

  function cancelDownload() {
    if (cancelToken) cancelToken.cancel();
    return getState();
  }

  function skipVersion(version) {
    const v = String(version || state.availableVersion || '').trim();
    if (v) setConfig({ skippedUpdateVersion: v, updateRemindAt: 0 });
    emit({ status: 'idle', error: null, progress: null, manual: false });
    return getState();
  }

  function remindLater() {
    setConfig({ updateRemindAt: computeRemindAt(now()) });
    emit({ status: 'idle', error: null, progress: null, manual: false });
    return getState();
  }

  function installOnQuit() {
    if (state.status !== 'downloaded') return getState();
    emit({ installOnQuit: true });
    return getState();
  }

  function installNow() {
    if (state.status !== 'downloaded') return { started: false };
    restartRequested = true;
    onRequestCloseForRestart();
    return { started: true };
  }

  function cancelPendingRestart() {
    restartRequested = false;
  }

  function hasPendingInstallOnClose() {
    return state.status === 'downloaded' && (restartRequested || state.installOnQuit);
  }

  function runInstallOnClose() {
    if (!hasPendingInstallOnClose()) return { ran: false, ok: true };
    const restart = restartRequested;
    restartRequested = false;
    const updater = getUpdater();
    installingNow = true;
    lastInstallError = null;
    try {
      updater.quitAndInstall(!restart, restart);
    } catch (err) {
      lastInstallError = err;
    } finally {
      installingNow = false;
    }

    const succeeded = !lastInstallError && updater.quitAndInstallCalled !== false;
    if (!succeeded) {
      const formatted = formatUpdateError(
        lastInstallError || new Error('Die Update-Installation konnte nicht abgeschlossen werden.'),
        capability,
        state.availableVersion,
      );
      emit({ status: 'downloaded', installOnQuit: false, error: formatted });
      return { ran: true, ok: false, error: formatted };
    }
    return { ran: true, ok: true };
  }

  function start() {
    if (!capability.supported || demoEnabled) return;
    if (initialTimer || intervalTimer) return;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      check({ manual: false }).catch(() => {});
    }, initialDelayMs);
    initialTimer.unref?.();
    intervalTimer = setInterval(() => {
      check({ manual: false }).catch(() => {});
    }, checkIntervalMs);
    intervalTimer.unref?.();
  }

  function stop() {
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  return {
    getState,
    check,
    download,
    cancelDownload,
    skipVersion,
    remindLater,
    installOnQuit,
    installNow,
    cancelPendingRestart,
    hasPendingInstallOnClose,
    runInstallOnClose,
    start,
    stop,
  };
}
