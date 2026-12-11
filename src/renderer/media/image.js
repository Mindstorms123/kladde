// Bildverarbeitung im Renderer (Skalierung auf max. 1200 px Breite, JPEG/PNG-Wahl)
import {
  MAX_IMAGE_WIDTH,
  fitImageDimensions,
  hasTransparentPixels,
  initialDisplayDimensions,
  mimeFromFilename,
  rotationTransform,
} from './logic.js';

export function canvasToBytes(canvas, type = 'image/png', quality = 0.88) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error('Bild konnte nicht kodiert werden')); return; }
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, type, quality);
  });
}

async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      return {
        width: bmp.width,
        height: bmp.height,
        draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
        close: () => bmp.close(),
      };
    } catch {
      // Fallback über <img> (z. B. für SVG)
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Bild konnte nicht geladen werden'));
      el.src = url;
    });
    return {
      width: img.naturalWidth || img.width || 1,
      height: img.naturalHeight || img.height || 1,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => {},
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Bereitet ein Bild für Kladde/OneNote auf:
 * - Bilder > 1200 px Breite proportional auf max. 1200 px verkleinern
 * - Fotos ohne Transparenz als JPEG, Bilder mit Transparenz als PNG speichern
 */
export async function processImageFile(input, { maxWidth = MAX_IMAGE_WIDTH } = {}) {
  const name = input.name || 'bild.png';
  const mime = mimeFromFilename(name, input.type);
  const rawData = input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : new Uint8Array(input.data);
  const blob = input instanceof Blob ? input : new Blob([rawData], { type: mime });

  const decoded = await decodeImage(blob);
  try {
    const { width, height, scaled } = fitImageDimensions(decoded.width, decoded.height, maxWidth);
    const keepOriginal = !scaled && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/gif');

    let outData = rawData;
    let outType = mime;

    if (!keepOriginal) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      decoded.draw(ctx, width, height);
      const imgData = ctx.getImageData(0, 0, width, height).data;
      const transparent = hasTransparentPixels(imgData);
      outType = transparent ? 'image/png' : 'image/jpeg';
      outData = await canvasToBytes(canvas, outType, 0.86);
    }

    const display = initialDisplayDimensions(width, height);
    return {
      name,
      type: outType,
      data: outData,
      width,
      height,
      displayWidth: display.width,
      displayHeight: display.height,
    };
  } finally {
    decoded.close();
  }
}

/**
 * Dreht Bilddaten um 90/180/270° im Uhrzeigersinn (Canvas, Breite/Höhe werden bei 90°/270° vertauscht).
 * JPEG bleibt JPEG, alles andere wird PNG. Breite höchstens maxWidth (wie beim Einfügen).
 */
export async function rotateImageBytes({ data, type }, deg, { maxWidth = MAX_IMAGE_WIDTH } = {}) {
  const decoded = await decodeImage(new Blob([data], { type: type || 'image/png' }));
  try {
    const t = rotationTransform(decoded.width, decoded.height, deg);
    const fit = fitImageDimensions(t.width, t.height, maxWidth);
    const k = fit.width / t.width;
    const canvas = document.createElement('canvas');
    canvas.width = fit.width;
    canvas.height = fit.height;
    const ctx = canvas.getContext('2d');
    ctx.scale(k, k);
    ctx.translate(t.tx, t.ty);
    ctx.rotate(t.angle);
    decoded.draw(ctx, decoded.width, decoded.height);
    const outType = type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return { data: await canvasToBytes(canvas, outType, 0.9), type: outType, width: fit.width, height: fit.height };
  } finally {
    decoded.close();
  }
}
