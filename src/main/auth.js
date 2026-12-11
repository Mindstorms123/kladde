// Anmeldung bei Microsoft (MSAL, Autorisierungscode + PKCE über localhost-Rückleitung)
import { app, shell, safeStorage, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { PublicClientApplication, InteractionRequiredAuthError } from '@azure/msal-node';
import { getConfig } from './config.js';

export const SCOPES = ['Notes.ReadWrite', 'User.Read'];

let pca = null;
let pcaKey = '';

function cacheFile() {
  return path.join(app.getPath('userData'), 'anmeldung.bin');
}

// Token-Speicher: verschlüsselt über den Schlüsselbund (libsecret/KWallet) via safeStorage
const cachePlugin = {
  async beforeCacheAccess(ctx) {
    try {
      const buf = fs.readFileSync(cacheFile());
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
      ctx.tokenCache.deserialize(text);
    } catch {
      /* noch kein Cache oder nicht lesbar (z. B. Schlüsselbund gewechselt) */
    }
  },
  async afterCacheAccess(ctx) {
    if (!ctx.cacheHasChanged) return;
    const text = ctx.tokenCache.serialize();
    const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8');
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    fs.writeFileSync(cacheFile(), data, { mode: 0o600 });
  },
};

function client() {
  const { clientId, tenant } = getConfig();
  if (!clientId) return null;
  const key = `${clientId}|${tenant}`;
  if (!pca || key !== pcaKey) {
    pca = new PublicClientApplication({
      auth: { clientId, authority: `https://login.microsoftonline.com/${tenant || 'common'}` },
      cache: { cachePlugin },
    });
    pcaKey = key;
  }
  return pca;
}

export function storageBackend() {
  try {
    if (typeof safeStorage.getSelectedStorageBackend === 'function') return safeStorage.getSelectedStorageBackend();
  } catch { /* ignorieren */ }
  return safeStorage.isEncryptionAvailable() ? 'unbekannt' : 'keiner';
}

async function account() {
  const c = client();
  if (!c) return null;
  const accounts = await c.getTokenCache().getAllAccounts();
  return accounts[0] || null;
}

export async function status() {
  const configured = !!getConfig().clientId;
  const acc = configured ? await account() : null;
  return {
    configured,
    signedIn: !!acc,
    account: acc ? { name: acc.name || '', username: acc.username || '' } : null,
    storageBackend: storageBackend(),
  };
}

const SEITE = (titel, text) => `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Kladde</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f1e4;color:#1d2a44;display:grid;place-items:center;height:100vh;margin:0}
main{max-width:28rem;text-align:center}h1{font-weight:600}</style></head>
<body><main><h1>${titel}</h1><p>${text}</p></main></body></html>`;

/**
 * Anmeldung in einem eigenen Kladde-Fenster mit frischer, nicht gespeicherter Sitzung –
 * unabhängig von den Cookies des System-Browsers (dort stören z. B. parallel angemeldete Hochschulkonten).
 * Die Rückleitung landet trotzdem beim localhost-Server von MSAL (Autorisierungscode + PKCE).
 */
export async function login(parent, { systemBrowser = false } = {}) {
  const c = client();
  if (!c) throw new Error('Keine Client-ID eingetragen (Einstellungen).');
  let loginWin = null;
  let rejectClosed;
  const closed = new Promise((_, rej) => { rejectClosed = rej; });
  const openBrowser = async (url) => {
    if (systemBrowser) { await shell.openExternal(url); return; }
    loginWin = new BrowserWindow({
      parent: parent || undefined,
      modal: !!parent,
      width: 520,
      height: 720,
      title: 'Bei Microsoft anmelden',
      autoHideMenuBar: true,
      webPreferences: {
        partition: `kladde-anmeldung-${Date.now()}`, // ohne „persist:“ → nur im Speicher, jedes Mal frisch
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    loginWin.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
    loginWin.on('closed', () => {
      loginWin = null;
      rejectClosed(Object.assign(new Error('Anmeldung abgebrochen'), { code: 'LOGIN_CANCELLED' }));
    });
    loginWin.loadURL(url);
  };
  try {
    const res = await Promise.race([
      c.acquireTokenInteractive({
        scopes: SCOPES,
        prompt: 'select_account',
        openBrowser,
        successTemplate: SEITE('Angemeldet', 'Du kannst dieses Fenster schließen und zu Kladde zurückkehren.'),
        errorTemplate: SEITE('Anmeldung fehlgeschlagen', 'Bitte in Kladde erneut versuchen.'),
      }),
      closed,
    ]);
    return { name: res.account?.name || '', username: res.account?.username || '' };
  } finally {
    if (loginWin && !loginWin.isDestroyed()) loginWin.destroy();
  }
}

export async function logout() {
  const c = client();
  if (!c) return;
  const tc = c.getTokenCache();
  for (const acc of await tc.getAllAccounts()) await tc.removeAccount(acc);
}

export class LoginRequired extends Error {
  constructor(msg = 'Anmeldung erforderlich') { super(msg); this.code = 'LOGIN_REQUIRED'; }
}

export async function getToken({ forceRefresh = false } = {}) {
  const c = client();
  if (!c) throw new LoginRequired('Keine Client-ID eingetragen');
  const acc = await account();
  if (!acc) throw new LoginRequired();
  try {
    const res = await c.acquireTokenSilent({ account: acc, scopes: SCOPES, forceRefresh });
    return res.accessToken;
  } catch (e) {
    if (e instanceof InteractionRequiredAuthError) throw new LoginRequired('Anmeldung abgelaufen');
    throw e;
  }
}
