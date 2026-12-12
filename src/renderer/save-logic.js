// Reine Entscheidungslogik für Cache-Freshness und Konfliktprüfung beim Speichern (ohne DOM – in Node testbar)

/** Prüft, ob sich der Remote-Zeitstempel gegenüber dem Basisstand der Ansicht geändert hat (null = gelöscht). */
export function isTimestampConflict(baseModified, remoteModified) {
  if (remoteModified === null) return true;
  if (!baseModified || !remoteModified) return false;
  const baseMs = Date.parse(baseModified);
  const remoteMs = Date.parse(remoteModified);
  if (Number.isFinite(baseMs) && Number.isFinite(remoteMs)) {
    return baseMs !== remoteMs;
  }
  return String(baseModified).trim() !== String(remoteModified).trim();
}

/** Prüft, ob die aktuell geöffnete Seite bestätigt frisch geladen wurde. */
export function isOpenPageConfirmedFresh({ pageId, freshPageId, offline = false, queued = false }) {
  return !offline && !queued && !!pageId && freshPageId === pageId;
}

/** Ermittelt nach einem openPage-Ladevorgang, ob der Stand bestätigt frisch ist oder im Hintergrund geprüft werden muss. */
export function resolveFreshnessAfterLoad({ pageId, response, confirmedFresh = false }) {
  if (!pageId || !response || response.queued || response.offline) {
    return { freshPageId: null, checkInBackground: false };
  }
  if (!response.fromCache || confirmedFresh) {
    return { freshPageId: pageId, checkInBackground: false };
  }
  return { freshPageId: null, checkInBackground: true };
}

/** Entscheidet nach der Hintergrund-Prüfung (ifModified), wie die Oberfläche reagieren soll. */
export function decideBackgroundRefresh({ response, baseModified, isDirty = false, isSaving = false }) {
  if (response?.offline) return { action: 'offline' };
  const conflict = isTimestampConflict(baseModified, response?.modified || '');
  if (response?.unchanged && !conflict) {
    return { action: 'confirm' };
  }
  if (!isDirty && !isSaving) {
    return { action: 'reload' };
  }
  return { action: 'keep-dirty' };
}

/**
 * Entscheidet vor dem Online-PATCH in save(), ob direkt gepatcht werden darf,
 * offline vorgemerkt werden muss oder wegen Fremdänderung der Konfliktweg nötig ist.
 */
export async function planSaveBeforePatch({
  pageId,
  freshPageId,
  baseModified,
  isOffline = false,
  isNavigatorOnline = true,
  verifyFresh,
}) {
  if (isOffline || !isNavigatorOnline) {
    return { action: 'offline' };
  }
  if (isOpenPageConfirmedFresh({ pageId, freshPageId })) {
    return { action: 'patch', freshPageId: pageId };
  }

  let res;
  try {
    res = await verifyFresh(pageId);
  } catch (err) {
    if (err?.code === 'OFFLINE') return { action: 'offline' };
    if (err?.status === 404) return { action: 'conflict', remoteModified: null };
    throw err;
  }

  if (res?.offline) return { action: 'offline' };
  const remoteModified = res?.modified ?? '';
  if (isTimestampConflict(baseModified, remoteModified) || (!baseModified && res?.unchanged === false)) {
    return { action: 'conflict', remoteModified: remoteModified || null };
  }
  return { action: 'patch', freshPageId: pageId };
}
