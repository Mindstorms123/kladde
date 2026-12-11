// Brücke zwischen Oberfläche und Hauptprozess (nur diese Funktionen sind sichtbar)
const { contextBridge, ipcRenderer } = require('electron');

const call = async (channel, ...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (r && r.ok) return r.value;
  const err = new Error(r?.error?.message || 'Unbekannter Fehler');
  err.code = r?.error?.code;
  err.status = r?.error?.status;
  throw err;
};

contextBridge.exposeInMainWorld('kladde', {
  config: { get: () => call('config:get'), set: (p) => call('config:set', p) },
  auth: { status: () => call('auth:status'), login: () => call('auth:login'), logout: () => call('auth:logout') },
  onenote: {
    tree: (o) => call('onenote:tree', o),
    pages: (sectionId, o) => call('onenote:pages', sectionId, o),
    page: (pageId) => call('onenote:page', pageId),
    patch: (pageId, commands, binaries) => call('onenote:patch', pageId, commands, binaries),
    createPage: (sectionId, title) => call('onenote:createPage', sectionId, title),
    deletePage: (pageId) => call('onenote:deletePage', pageId),
    createSection: (notebookId, name) => call('onenote:createSection', notebookId, name),
  },
  ink: { load: (pageId) => call('ink:load', pageId), save: (pageId, data) => call('ink:save', pageId, data) },
  media: {
    pickFiles: (opts) => call('media:pickFiles', opts),
    showImageMenu: () => call('media:showImageMenu'),
    saveFile: (opts) => call('media:saveFile', opts),
  },
  app: { openExternal: (url) => call('app:openExternal', url), info: () => call('app:info') },
});
