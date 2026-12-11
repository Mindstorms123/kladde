const path = require('node:path');
const { app, BrowserWindow } = require('electron');

if (!app.commandLine.hasSwitch('ozone-platform-hint')) {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    title: 'Kladde — Stift-Demo',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') {
      console.error(`[renderer:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`);
    }
  });

  win.loadFile(path.join(__dirname, 'demo.html'));

  if (process.env.KLADDE_DEMO_SMOKE_MS) {
    const ms = Number(process.env.KLADDE_DEMO_SMOKE_MS) || 1500;
    setTimeout(() => app.quit(), ms);
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
