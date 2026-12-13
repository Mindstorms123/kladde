// Brücke zwischen Oberfläche und Hauptprozess (nur diese Funktionen sind sichtbar)
const { contextBridge, ipcRenderer } = require('electron');

const rawCall = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

const throwCall = async (channel, ...args) => {
  const r = await rawCall(channel, ...args);
  if (r && r.ok) return r.value;
  const err = new Error(r?.error?.message || 'Unbekannter Fehler');
  err.code = r?.error?.code;
  err.status = r?.error?.status;
  throw err;
};

const makeApi = (call) => ({
  config: { get: () => call('config:get'), set: (p) => call('config:set', p) },
  auth: { status: () => call('auth:status'), login: () => call('auth:login'), logout: () => call('auth:logout') },
  onenote: {
    tree: (o) => call('onenote:tree', o),
    pages: (sectionId, o) => call('onenote:pages', sectionId, o),
    page: (pageId, o) => call('onenote:page', pageId, o),
    patch: (pageId, commands, binaries) => call('onenote:patch', pageId, commands, binaries),
    createPage: (sectionId, title) => call('onenote:createPage', sectionId, title),
    deletePage: (pageId) => call('onenote:deletePage', pageId),
    copyPage: (pageId, targetSectionId) => call('onenote:copyPage', pageId, targetSectionId),
    movePage: (pageId, targetSectionId) => call('onenote:movePage', pageId, targetSectionId),
    createSection: (notebookId, name) => call('onenote:createSection', notebookId, name),
    search: (query) => call('onenote:search', query),
  },
  queue: {
    list: () => call('queue:list'),
    save: (entry, binaries) => call('queue:save', entry, binaries),
    commitPatch: (pageId, textCommands) => call('queue:commitPatch', pageId, textCommands),
    commitConflictCopy: (pageId, sectionId, copyTitle, copyHtml, binaries, inkAfter) =>
      call('queue:commitConflictCopy', pageId, sectionId, copyTitle, copyHtml, binaries, inkAfter),
  },
  attachment: {
    open: (resId, filename) => call('attachment:open', resId, filename),
    saveAs: (resId, filename) => call('attachment:saveAs', resId, filename),
  },
  ink: { load: (pageId) => call('ink:load', pageId), save: (pageId, data) => call('ink:save', pageId, data) },
  media: {
    pickFiles: (opts) => call('media:pickFiles', opts),
    showImageMenu: () => call('media:showImageMenu'),
    saveFile: (opts) => call('media:saveFile', opts),
  },
  html: {
    register: (bytes, opts) => call('html:register', bytes, opts),
    release: (tokens) => call('html:release', tokens),
    preview: (token, width, height) => call('html:preview', token, width, height),
    openWindow: (token, opts) => call('html:openWindow', token, opts),
  },
  export: {
    limits: () => call('export:limits'),
    print: (html, opts) => call('export:print', html, opts),
    renderPdf: (html) => call('export:renderPdf', html),
    capture: (html, sections, opts) => call('export:capture', html, sections, opts),
    save: (req) => call('export:save', req),
    chooseTarget: (req) => call('export:chooseTarget', req),
    writeTarget: (target, files) => call('export:writeTarget', { target, files }),
    planBatch: (req) => call('export:planBatch', req),
    planSectionPages: (req) => call('export:planSectionPages', req),
    openFolder: (dirPath) => call('export:openFolder', dirPath),
    setBusy: (busy) => call('export:setBusy', busy),
    resource: (resId) => call('export:resource', resId),
  },
  sync: {
    run: (o) => call('sync:run', o),
    status: () => call('sync:status'),
    setDirtyPage: (pageId) => call('sync:setDirtyPage', pageId),
    setFocus: (focus) => call('sync:setFocus', focus),
    onProgress: (cb) => {
      const fn = (_e, data) => { if (typeof cb === 'function') cb(data); };
      ipcRenderer.on('sync:progress', fn);
      return () => ipcRenderer.removeListener('sync:progress', fn);
    },
    onUpdated: (cb) => {
      const fn = (_e, data) => { if (typeof cb === 'function') cb(data); };
      ipcRenderer.on('sync:updated', fn);
      return () => ipcRenderer.removeListener('sync:updated', fn);
    },
  },
  app: { openExternal: (url) => call('app:openExternal', url), info: () => call('app:info') },
  updater: {
    getState: () => call('updater:getState'),
    check: (opts) => call('updater:check', opts),
    download: () => call('updater:download'),
    cancelDownload: () => call('updater:cancelDownload'),
    skipVersion: (version) => call('updater:skipVersion', version),
    remindLater: () => call('updater:remindLater'),
    installOnQuit: () => call('updater:installOnQuit'),
    installNow: () => call('updater:installNow'),
    onState: (cb) => {
      const fn = (_e, data) => { if (typeof cb === 'function') cb(data); };
      ipcRenderer.on('updater:state', fn);
      return () => ipcRenderer.removeListener('updater:state', fn);
    },
  },
  demo: {
    setOffline: (v) => call('demo:setOffline', v),
    getOffline: () => call('demo:getOffline'),
    touchPage: (pageId, modified) => call('demo:touchPage', pageId, modified),
  },
});

contextBridge.exposeInMainWorld('kladde', makeApi(throwCall));
contextBridge.exposeInMainWorld('kladdeRaw', makeApi(rawCall));
