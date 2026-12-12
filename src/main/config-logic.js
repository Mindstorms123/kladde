// Reine Konfigurations-Logik (ohne Electron – in Node testbar)

export const CONFIG_DEFAULTS = {
  clientId: '',          // Anwendungs-ID (Client-ID) aus der eigenen Entra-App-Registrierung
  tenant: 'common',      // common | consumers | organizations | <Tenant-ID>
  forceX11: false,       // Fallback, falls der Stiftdruck unter Wayland fehlt
  autosaveSeconds: 4,
  closedNotebooks: [],   // IDs geschlossener Notizbücher (ausgeblendet und nicht synchronisiert)
};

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

/** Baut eine vollständige, gültige Konfiguration aus Rohdaten (z. B. config.json). */
export function normalizeConfig(raw, defaults = CONFIG_DEFAULTS) {
  const merged = { ...defaults, ...(raw && typeof raw === 'object' ? raw : {}) };
  const out = {};
  for (const [k, def] of Object.entries(defaults)) {
    const v = merged[k];
    if (Array.isArray(def)) out[k] = normalizeStringArray(v);
    else if (typeof v === typeof def) out[k] = typeof v === 'string' ? v.trim() : v;
    else out[k] = def;
  }
  if (out.tenant === '') out.tenant = 'common';
  return out;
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
      if (typeof v !== typeof def) continue;
      next[k] = typeof v === 'string' ? v.trim() : v;
    }
  }
  if (next.tenant === '') next.tenant = 'common';
  return next;
}
