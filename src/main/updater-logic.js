// Reine Update-Logik (ohne Electron – in Node testbar)

export const RELEASES_URL = 'https://github.com/Mindstorms123/kladde/releases';
export const UPDATE_INITIAL_DELAY_MS = 10_000;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const UPDATE_REMIND_DELAY_MS = 24 * 60 * 60 * 1000;

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Zerlegt eine Semver-Versionsangabe (optional mit führendem „v“) oder liefert null. */
export function parseVersion(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  return {
    raw: trimmed.replace(/^v/, ''),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function comparePreParts(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const pa = a[i];
    const pb = b[i];
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa);
    const nb = /^\d+$/.test(pb);
    if (na && nb) return Number(pa) < Number(pb) ? -1 : 1;
    if (na !== nb) return na ? -1 : 1;
    return pa < pb ? -1 : 1;
  }
  return 0;
}

/** Vergleicht zwei Semver-Versionen (-1, 0, 1; null bei ungültiger Angabe). */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  const hasA = pa.prerelease.length > 0;
  const hasB = pb.prerelease.length > 0;
  if (!hasA && !hasB) return 0;
  if (hasA && !hasB) return -1;
  if (!hasA && hasB) return 1;
  return comparePreParts(pa.prerelease, pb.prerelease);
}

/** Prüft, ob candidate strikt neuer als current ist. */
export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) === 1;
}

/** Erzeugt die passende GitHub-Release-URL (falls Version gültig, direkt zum Tag). */
export function buildReleaseUrl(version) {
  const parsed = parseVersion(version);
  if (!parsed) return RELEASES_URL;
  return `${RELEASES_URL}/tag/v${parsed.raw}`;
}

/**
 * Bestimmt, ob und wie Selbst-Updates in dieser Laufzeitumgebung erlaubt sind.
 * Im Flatpak (FLATPAK_ID) sowie in ungepackten Entwicklungsbuilds ist kein Selbst-Update aktiv.
 */
export function detectUpdateCapability({
  platform = 'linux',
  isPackaged = false,
  env = {},
  packageType = '',
} = {}) {
  const pkgType = String(packageType || '').trim().toLowerCase();
  const hasFlatpak = Boolean(String(env?.FLATPAK_ID || '').trim());
  if (hasFlatpak) {
    return {
      supported: false,
      kind: 'flatpak',
      reason: 'flatpak',
      usesRootPrompt: false,
      message: 'Diese Kladde-Installation läuft als Flatpak. Updates werden über Flatpak (z. B. „flatpak update io.github.mindstorms123.Kladde“ oder das Software-Center) bereitgestellt.',
    };
  }
  if (!isPackaged) {
    return {
      supported: false,
      kind: 'unpacked',
      reason: 'not-packaged',
      usesRootPrompt: false,
      message: 'Automatische Updates sind nur in installierten Kladde-Paketen (AppImage, DEB oder RPM) aktiv.',
    };
  }
  if (String(env?.SNAP || '').trim()) {
    return {
      supported: false,
      kind: 'snap',
      reason: 'snap',
      usesRootPrompt: false,
      message: 'Diese Kladde-Installation läuft als Snap. Updates erfolgen über Snap.',
    };
  }
  if (platform !== 'linux') {
    return {
      supported: false,
      kind: platform || 'unknown',
      reason: 'unsupported-platform',
      usesRootPrompt: false,
      message: 'Automatische Updates werden derzeit nur unter Linux unterstützt.',
    };
  }
  if (pkgType === 'deb' || pkgType === 'rpm') {
    return {
      supported: true,
      kind: pkgType,
      reason: 'ok',
      usesRootPrompt: true,
      message: '',
    };
  }
  if (String(env?.APPIMAGE || '').trim()) {
    return {
      supported: true,
      kind: 'appimage',
      reason: 'ok',
      usesRootPrompt: false,
      message: '',
    };
  }
  return {
    supported: false,
    kind: 'archive',
    reason: 'unsupported-package',
    usesRootPrompt: false,
    message: 'Für dieses unpaketierte Archiv ist kein automatisches Update verfügbar. Neue Versionen findest du auf der Release-Seite.',
  };
}

/**
 * Entscheidet, ob ein Update-Popup angezeigt werden soll.
 * Manuelle Prüfungen zeigen immer eine Rückmeldung; automatische Prüfungen beachten
 * übersprungene Versionen sowie die 24-Stunden-Erinnerungssperre.
 */
export function shouldNotifyUpdate({
  availableVersion,
  currentVersion,
  manual = false,
  skippedVersion = '',
  remindAt = 0,
  now = Date.now(),
} = {}) {
  if (!isNewerVersion(availableVersion, currentVersion)) {
    return { notify: false, reason: 'up-to-date' };
  }
  if (manual) {
    return { notify: true, reason: 'manual' };
  }
  if (skippedVersion && compareVersions(availableVersion, skippedVersion) === 0) {
    return { notify: false, reason: 'skipped' };
  }
  if (Number.isFinite(remindAt) && remindAt > 0 && now < remindAt) {
    return { notify: false, reason: 'snoozed' };
  }
  return { notify: true, reason: 'available' };
}

/** Berechnet den Zeitpunkt (ms), ab dem „Später erinnern“ wieder melden darf. */
export function computeRemindAt(now = Date.now(), delayMs = UPDATE_REMIND_DELAY_MS) {
  const base = Number.isFinite(now) ? now : Date.now();
  const delay = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : UPDATE_REMIND_DELAY_MS;
  return base + delay;
}

const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return HTML_ENTITIES[code.toLowerCase()] ?? m;
  });
}

function stripHtmlNotes(text) {
  const withBreaks = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(withBreaks)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Formatiert Release-Notes (String/HTML oder Array aus electron-updater) lesbar für die Anzeige. */
export function formatReleaseNotes(rawNotes, maxChars = 1500) {
  if (!rawNotes) return '';
  let text = '';
  if (Array.isArray(rawNotes)) {
    text = rawNotes
      .map((entry) => {
        const note = stripHtmlNotes(entry?.note || '');
        if (!note) return '';
        return entry?.version ? `Version ${entry.version}\n${note}` : note;
      })
      .filter(Boolean)
      .join('\n\n');
  } else {
    text = stripHtmlNotes(rawNotes);
  }
  if (!text) return '';
  if (maxChars > 0 && text.length > maxChars) {
    return `${text.slice(0, maxChars - 1).trimEnd()}…`;
  }
  return text;
}

/** Übersetzt Update- und pkexec-Fehler in verständliche deutsche Meldungen mit Link zur Release-Seite. */
export function formatUpdateError(err, capability = null, availableVersion = '') {
  const raw = String(err?.message || err || '').split('\n')[0].trim();
  const lower = raw.toLowerCase();
  const code = String(err?.code || '');
  const releaseUrl = buildReleaseUrl(availableVersion);

  let message = 'Beim Aktualisieren ist ein Fehler aufgetreten.';
  if (
    code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'
    || code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND'
    || /\b404\b/.test(lower)
    || lower.includes('no published versions')
    || lower.includes('unable to find latest version')
  ) {
    message = 'Auf GitHub konnten noch keine passenden Update-Metadaten (latest-linux.yml) gefunden werden.';
  } else if (
    lower.includes('enotfound')
    || lower.includes('eai_again')
    || lower.includes('econnrefused')
    || lower.includes('etimedout')
    || lower.includes('econnreset')
    || lower.includes('err_internet_disconnected')
    || lower.includes('err_name_not_resolved')
    || lower.includes('net::err_')
    || lower.includes('network')
  ) {
    message = 'Keine Verbindung zu GitHub. Bitte prüfe deine Internetverbindung und versuche es später erneut.';
  } else if (
    lower.includes('exited with code 126')
    || lower.includes('dismissed')
    || lower.includes('request dismissed')
    || lower.includes('not authorized')
  ) {
    message = 'Die Installation wurde abgebrochen (Administrator-Abfrage über pkexec nicht bestätigt).';
  } else if (
    lower.includes('exited with code 127')
    || (lower.includes('pkexec') && lower.includes('not found'))
    || lower.includes('no authentication agent')
  ) {
    message = 'Die Administrator-Anmeldung über pkexec ist fehlgeschlagen (kein Polkit-Agent aktiv oder pkexec fehlt).';
  } else if (
    lower.includes('dpkg')
    || lower.includes('apt-get')
    || lower.includes('apt ')
    || lower.includes('dnf')
    || lower.includes('rpm')
    || lower.includes('zypper')
    || capability?.kind === 'deb'
    || capability?.kind === 'rpm'
  ) {
    if (lower.includes('exited with code') || lower.includes('command ') || lower.includes('pkexec') || lower.includes('sudo')) {
      message = 'Das Paket konnte nicht automatisch installiert werden (pkexec/Paketmanager). Du kannst die neue Version direkt von der Release-Seite laden.';
    }
  } else if (code === 'ERR_UPDATER_OLD_FILE_NOT_FOUND' || lower.includes('appimage') || lower.includes('eacces') || lower.includes('eperm')) {
    message = 'Die AppImage-Datei konnte nicht aktualisiert werden (fehlende Schreibrechte oder verschobene Datei).';
  } else if (lower.includes('sha512') || lower.includes('checksum')) {
    message = 'Die Prüfsumme der heruntergeladenen Update-Datei stimmt nicht überein.';
  }

  return {
    message,
    detail: raw.slice(0, 240),
    releaseUrl,
  };
}
