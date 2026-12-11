// Drucken & Exportieren im Hauptprozess: ein unsichtbares Fenster lädt das fertige Ausgabedokument
// (vom Renderer gebaut, siehe src/renderer/export/document.js) und druckt es, schreibt ein PDF oder
// fotografiert es kachelweise als PNG. Das Dokument liegt als temporäre Datei im Benutzerordner
// (file://, damit kladde-res://-Bilder geladen werden); keine Skripte, keine Navigation.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pdfMediaBoxes } from './logic.js';

/** Größte Seitenkante, die Chromiums PDF-Erzeugung noch schafft (gemessen: 80 000 px gehen, 90 000 nicht) */
export const MAX_PDF_PX = 75000;
/** Höchste Kachelhöhe beim Fotografieren (Gerätepixel) und größte Fensterbreite */
const TILE_PX = 4096;
const MAX_WINDOW_PX = 8192;

function tempHtml(html) {
  const dir = path.join(app.getPath('userData'), 'ausgabe-tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ausgabe-${crypto.randomUUID()}.html`);
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

function lockDown(w) {
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

async function withWindow(html, opts, fn) {
  const file = tempHtml(html);
  const w = new BrowserWindow({
    show: false,
    width: opts.width || 900,
    height: opts.height || 1200,
    useContentSize: true,
    transparent: !!opts.transparent,
    backgroundColor: opts.transparent ? '#00000000' : '#ffffffff',
    paintWhenInitiallyHidden: true,
    webPreferences: {
      offscreen: !!opts.offscreen,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  lockDown(w);
  try {
    await w.loadFile(file);
    // Schriften fertig laden
    await w.webContents.executeJavaScript('document.fonts.ready.then(() => true)').catch(() => {});
    return await fn(w);
  } finally {
    if (!w.isDestroyed()) w.destroy();
    fs.promises.rm(file, { force: true }).catch(() => {});
  }
}


/** PDF erzeugen (Seitengröße aus CSS @page des Dokuments) */
export async function renderPdf(html) {
  return withWindow(html, {}, async (w) => {
    const data = await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { marginType: 'none' } });
    return { data: new Uint8Array(data), mediaBoxes: pdfMediaBoxes(data) };
  });
}

/**
 * Drucken über den Systemdialog.
 * @param opts { pageSize: 'A4' | {width,height} in Mikrometern, landscape }
 * Testhilfe: KLADDE_PRINT_PDF=<datei.pdf> → statt des Dialogs ein PDF mit denselben Einstellungen schreiben.
 */
export async function printHtml(html, { pageSize = 'A4', landscape = false } = {}) {
  return withWindow(html, {}, async (w) => {
    if (process.env.KLADDE_PRINT_PDF) {
      const data = await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { marginType: 'none' } });
      fs.writeFileSync(process.env.KLADDE_PRINT_PDF, data);
      return { printed: true, test: true, path: process.env.KLADDE_PRINT_PDF, pages: pdfMediaBoxes(data).length };
    }
    return new Promise((resolve) => {
      w.webContents.print({
        silent: false,
        printBackground: true,
        margins: { marginType: 'none' },
        pageSize,
        landscape,
      }, (success, failureReason) => resolve({ printed: success, reason: success ? '' : failureReason }));
    });
  });
}

const nextFrame = (w) => w.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');

/**
 * Abschnitte des Dokuments als PNG fotografieren.
 * @param sections [{y, width, height}] in CSS-px (untereinander, wie buildOutputHtml media:'screen')
 * @param opts { scale, transparent }
 * @returns { scale (tatsächlich), sections: [{ width, height (Gerätepixel), tiles: [{ y, height, png }] }] }
 */
export async function capturePng(html, sections, { scale = 2, transparent = false } = {}) {
  if (!sections?.length) return { scale, sections: [] };
  const maxW = Math.max(...sections.map((s) => s.width));
  const k = Math.max(0.25, Math.min(scale, MAX_WINDOW_PX / maxW));
  const winW = Math.ceil(maxW * k);
  const tileCss = Math.max(64, Math.floor(TILE_PX / k));
  return withWindow(html, { offscreen: true, transparent, width: winW, height: Math.min(TILE_PX, Math.ceil(Math.max(...sections.map((s) => s.height)) * k)) }, async (w) => {
    w.webContents.setFrameRate(30);
    w.webContents.setZoomFactor(k);
    const out = [];
    let curH = -1;
    for (const s of sections) {
      const devW = Math.round(s.width * k);
      const devH = Math.round(s.height * k);
      const tiles = [];
      for (let top = 0; top < s.height; top += tileCss) {
        const hCss = Math.min(tileCss, s.height - top);
        const hDev = Math.min(devH - Math.round(top * k), Math.round(hCss * k));
        if (hDev <= 0) break;
        const winH = Math.max(hDev, 16);
        if (winH !== curH) {
          w.setContentSize(winW, winH);
          curH = winH;
          await new Promise((r) => setTimeout(r, 120));
        }
        await w.webContents.executeJavaScript(`window.scrollTo(0, ${s.y + top}); true`);
        await nextFrame(w);
        await new Promise((r) => setTimeout(r, 60));
        let img = await w.webContents.capturePage();
        const size = img.getSize();
        // Auf den Abschnitt zuschneiden (Fenster kann breiter sein als dieser Abschnitt)
        const cw = Math.min(devW, size.width);
        const ch = Math.min(hDev, size.height);
        if (cw !== size.width || ch !== size.height) img = img.crop({ x: 0, y: 0, width: cw, height: ch });
        tiles.push({ y: Math.round(top * k), height: ch, png: new Uint8Array(img.toPNG()) });
      }
      out.push({ width: devW, height: devH, tiles });
    }
    return { scale: k, sections: out };
  });
}

