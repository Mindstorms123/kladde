// Reine Konfigurations-Logik (ohne Electron – in Node testbar)

/**
 * Mitgelieferte App-Registrierung von Kladde (öffentlicher Client mit PKCE – die ID ist kein Geheimnis).
 * Sie ist nur für private Microsoft-Konten freigegeben; für Schul-/Arbeitskonten eine eigene Registrierung eintragen.
 */
export const BUILTIN_CLIENT_ID = '15fcd259-aa94-4310-a1f4-25c1f115dcee';
export const BUILTIN_TENANT = 'consumers';

export const CONFIG_DEFAULTS = {
  clientId: BUILTIN_CLIENT_ID, // Anwendungs-ID (Client-ID); leer = mitgelieferte Registrierung
  tenant: BUILTIN_TENANT,      // common | consumers | organizations | <Tenant-ID>
  forceX11: false,       // Fallback, falls der Stiftdruck unter Wayland fehlt
  autosaveSeconds: 4,
  closedNotebooks: [],   // IDs geschlossener Notizbücher (ausgeblendet und nicht synchronisiert)
  skippedUpdateVersion: '', // Vom Benutzer übersprungene Update-Version (z. B. "0.3.0")
  updateRemindAt: 0,        // Zeitstempel (ms), ab dem wieder erinnert wird
};

function isValidFieldValue(def, val) {
  if (typeof def === 'number') return typeof val === 'number' && Number.isFinite(val) && val >= 0;
  return typeof val === typeof def;
}

/** Normalisiert ein String-Array (trimmt Einträge, entfernt Duplikate und leere Werte). */
export function normalizeStringArray(val) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Leere Client-ID → mitgelieferte Registrierung (samt ihrem Kontotyp); leerer Kontotyp → Standard. */
function withFallbacks(cfg, defaults) {
  if (!cfg.clientId) {
    cfg.clientId = defaults.clientId;
    cfg.tenant = defaults.tenant;
  }
  if (!cfg.tenant) cfg.tenant = defaults.tenant;
  return cfg;
}

/** Baut eine vollständige, gültige Konfiguration aus Rohdaten (z. B. config.json). */
export function normalizeConfig(raw, defaults = CONFIG_DEFAULTS) {
  const merged = { ...defaults, ...(raw && typeof raw === 'object' ? raw : {}) };
  const out = {};
  for (const [k, def] of Object.entries(defaults)) {
    const v = merged[k];
    if (Array.isArray(def)) out[k] = normalizeStringArray(v);
    else if (isValidFieldValue(def, v)) out[k] = typeof v === 'string' ? v.trim() : v;
    else out[k] = def;
  }
  return withFallbacks(out, defaults);
}

/** Wendet ein Patch-Objekt typgeprüft auf eine Konfiguration an (nur Schlüssel aus defaults). */
export function applyConfigPatch(current, patch, defaults = CONFIG_DEFAULTS) {
  const next = normalizeConfig(current, defaults);
  for (const [k, v] of Object.entries(patch || {})) {
    if (!Object.prototype.hasOwnProperty.call(defaults, k)) continue;
    const def = defaults[k];
    if (Array.isArray(def)) {
      if (!Array.isArray(v)) continue;
      next[k] = normalizeStringArray(v);
    } else {
      if (!isValidFieldValue(def, v)) continue;
      next[k] = typeof v === 'string' ? v.trim() : v;
    }
  }
  return withFallbacks(next, defaults);
}
