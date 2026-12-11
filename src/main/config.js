// Einstellungen der App (userData/config.json)
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  clientId: '',          // Anwendungs-ID (Client-ID) aus der eigenen Entra-App-Registrierung
  tenant: 'common',      // common | consumers | organizations | <Tenant-ID>
  forceX11: false,       // Fallback, falls der Stiftdruck unter Wayland fehlt
  autosaveSeconds: 4,
};

let cache = null;

function file() {
  return path.join(app.getPath('userData'), 'config.json');
}

export function getConfig() {
  if (cache) return { ...cache };
  try {
    cache = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) };
  } catch {
    cache = { ...DEFAULTS };
  }
  return { ...cache };
}

export function setConfig(patch) {
  const allowed = Object.keys(DEFAULTS);
  const next = { ...getConfig() };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!allowed.includes(k)) continue;
    if (typeof v !== typeof DEFAULTS[k]) continue;
    next[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (next.tenant === '') next.tenant = 'common';
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  cache = next;
  return { ...cache };
}
