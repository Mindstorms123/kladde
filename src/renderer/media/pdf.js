// PDF-Seiten als Bilder rendern mit pdf.js (lokale Kopie unter ../vendor/pdfjs/)
import { canvasToBytes } from './image.js';
import {
  MAX_IMAGE_WIDTH,
  PDF_DPI,
  PDF_MAX_PAGES,
  checkPdfPageCount,
  initialDisplayDimensions,
  normalizeRotation,
  pdfRenderScale,
} from './logic.js';

let pdfjsPromise = null;

async function openPdf(pdfBytes) {
  const { lib, base } = await getPdfJs();
  return lib.getDocument({
    data: new Uint8Array(pdfBytes),
    standardFontDataUrl: `${base}standard_fonts/`,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    useWasm: false,
    disableWorkerRendering: true,
  });
}

/** Eine Seite als Bild rendern; rotation (0/90/180/270) kommt zur Seitendrehung des PDFs hinzu. */
async function renderPage(pdf, pageNumber, { dpi = PDF_DPI, maxWidth = MAX_IMAGE_WIDTH, rotation = 0 } = {}) {
  const page = await pdf.getPage(pageNumber);
  try {
    const rot = (page.rotate + normalizeRotation(rotation)) % 360;
    const vp1 = page.getViewport({ scale: 1, rotation: rot });
    const scale = pdfRenderScale(vp1.width, dpi, maxWidth);
    const viewport = page.getViewport({ scale, rotation: rot });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    // Textseiten bleiben als PNG gestochen scharf; sehr große Scan-Seiten auf JPEG komprimieren
    let type = 'image/png';
    let data = await canvasToBytes(canvas, type);
    if (data.byteLength > 450 * 1024) {
      type = 'image/jpeg';
      data = await canvasToBytes(canvas, type, 0.86);
    }

    const display = initialDisplayDimensions(canvas.width, canvas.height);
    return {
      pageNumber,
      data,
      type,
      width: canvas.width,
      height: canvas.height,
      displayWidth: display.width,
      displayHeight: display.height,
    };
  } finally {
    page.cleanup();
  }
}

/** Eine einzelne Seite (z. B. nach dem Drehen eines frisch eingefügten PDFs) neu rendern. */
export async function renderPdfPage(pdfBytes, pageNumber, opts = {}) {
  const loadingTask = await openPdf(pdfBytes);
  try {
    const pdf = await loadingTask.promise;
    return await renderPage(pdf, pageNumber, opts);
  } finally {
    await loadingTask.destroy();
  }
}

async function getPdfJs() {
  if (!pdfjsPromise) {
    const base = new URL('../vendor/pdfjs/', import.meta.url).href;
    pdfjsPromise = import(`${base}pdf.min.mjs`).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;
      return { lib, base };
    });
  }
  return pdfjsPromise;
}

/**
 * Rendert Seiten eines PDFs (Uint8Array) bei ~150 dpi als Bilder.
 * onPageCount(info) kann false zurückgeben, um nach Warnung (ab 30 Seiten) abzubrechen.
 */
export async function renderPdfPages(pdfBytes, {
  dpi = PDF_DPI,
  maxWidth = MAX_IMAGE_WIDTH,
  maxPages = PDF_MAX_PAGES,
  onPageCount = async () => true,
  onProgress = () => {},
} = {}) {
  const loadingTask = await openPdf(pdfBytes);
  const pdf = await loadingTask.promise;
  try {
    const countInfo = checkPdfPageCount(pdf.numPages, undefined, maxPages);
    const proceed = await onPageCount(countInfo);
    if (proceed === false) return null;

    const pages = [];
    const totalToRender = countInfo.renderPages;

    for (let i = 1; i <= totalToRender; i++) {
      onProgress(i, totalToRender);
      pages.push(await renderPage(pdf, i, { dpi, maxWidth }));
    }

    return { totalPages: pdf.numPages, renderedCount: pages.length, pages };
  } finally {
    await loadingTask.destroy();
  }
}
