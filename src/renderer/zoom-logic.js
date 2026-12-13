// Reine Zoom-Berechnungen (ohne DOM-Zugriffe, direkt in Node testbar)

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
export const ZOOM_DEFAULT = 1;
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

/** Begrenzt einen Zoomfaktor auf [ZOOM_MIN, ZOOM_MAX]; ungültige Werte fallen auf 1 zurück. */
export function clampZoom(zoom) {
  if (!Number.isFinite(zoom) || zoom <= 0) return ZOOM_DEFAULT;
  if (zoom < ZOOM_MIN) return ZOOM_MIN;
  if (zoom > ZOOM_MAX) return ZOOM_MAX;
  return zoom;
}

/** Formatiert einen Zoomfaktor für die Anzeige (z. B. "125 %"). */
export function formatZoomPercent(zoom) {
  return `${Math.round(clampZoom(zoom) * 100)} %`;
}

/** Nächste sinnvolle Zoomstufe für Strg+Plus (direction > 0) bzw. Strg+Minus (direction < 0). */
export function stepZoom(currentZoom, direction) {
  const z = clampZoom(currentZoom);
  const eps = 0.005;
  if (direction > 0) {
    for (const s of ZOOM_STEPS) {
      if (s > z + eps) return s;
    }
    return ZOOM_MAX;
  }
  if (direction < 0) {
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
      if (ZOOM_STEPS[i] < z - eps) return ZOOM_STEPS[i];
    }
    return ZOOM_MIN;
  }
  return z;
}

/**
 * Multiplikativer Zoomfaktor aus einem wheel-Event (unterstützt sowohl diskretes Mausrad
 * als auch feine Touchpad-Pinch-Events mit kleinen deltaY-Werten).
 */
export function wheelZoomFactor(deltaY, deltaMode = 0) {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  let dy = deltaY;
  if (deltaMode === 1) dy *= 24;
  else if (deltaMode === 2) dy *= 320;
  const a = Math.abs(dy);
  const mag = Math.min(0.45, 0.0016 * a + 0.045 * (1 - Math.exp(-a / 12)));
  return Math.exp(dy < 0 ? mag : -mag);
}

/**
 * Berechnet neue Zoomstufe und Scroll-Position, sodass der Punkt (anchorX, anchorY)
 * im Viewport unter dem Cursor stehen bleibt.
 */
export function computeZoomAtPoint({
  currentZoom,
  targetZoom,
  anchorX = 0,
  anchorY = 0,
  scrollLeft = 0,
  scrollTop = 0,
}) {
  const oldZoom = clampZoom(currentZoom);
  const newZoom = clampZoom(targetZoom);
  if (Math.abs(newZoom - oldZoom) < 1e-6) {
    return {
      zoom: oldZoom,
      scrollLeft: Number.isFinite(scrollLeft) ? scrollLeft : 0,
      scrollTop: Number.isFinite(scrollTop) ? scrollTop : 0,
      changed: false,
    };
  }
  const ax = Number.isFinite(anchorX) ? anchorX : 0;
  const ay = Number.isFinite(anchorY) ? anchorY : 0;
  const sl = Number.isFinite(scrollLeft) ? scrollLeft : 0;
  const st = Number.isFinite(scrollTop) ? scrollTop : 0;
  const ratio = newZoom / oldZoom;
  return {
    zoom: newZoom,
    scrollLeft: Math.max(0, (ax + sl) * ratio - ax),
    scrollTop: Math.max(0, (ay + st) * ratio - ay),
    changed: true,
  };
}

/** Rechnet eine Bildschirm-Client-Position in logische Seitenkoordinaten um. */
export function screenPointToPage(clientX, clientY, pageRect, zoom = 1) {
  const z = clampZoom(zoom);
  const left = pageRect?.left || 0;
  const top = pageRect?.top || 0;
  return {
    x: (clientX - left) / z,
    y: (clientY - top) / z,
  };
}

/** Rechnet eine Bildschirm-Bewegungsdifferenz in logische Seiteneinheiten um. */
export function screenDeltaToPage(dx, dy, zoom = 1) {
  const z = clampZoom(zoom);
  return { x: dx / z, y: dy / z };
}

/** Liest den tatsächlich am Seitenelement wirksamen CSS-Zoomfaktor (mit Fallback). */
export function effectivePageZoom(page, fallbackZoom = 1) {
  if (page && page.offsetWidth > 0) {
    const r = page.getBoundingClientRect?.();
    if (r && r.width > 0) return r.width / page.offsetWidth;
  }
  return clampZoom(fallbackZoom);
}

/**
 * Berechnet die Größen für Zoom-Bühne (.kl-zoom-buehne) und logische Seite (.kl-page).
 * Im endlosen Modus füllt die weiße/linierte Seite mindestens den sichtbaren Viewport aus,
 * während die Scroll-Größe nur vom tatsächlichen Inhalt abhängt.
 */
export function zoomStageLayout({
  contentWidth = 900,
  contentHeight = 1200,
  viewportWidth = 0,
  viewportHeight = 0,
  offsetLeft = 0,
  offsetTop = 0,
  zoom = 1,
  endless = true,
} = {}) {
  const z = clampZoom(zoom);
  const cw = Math.max(1, Number.isFinite(contentWidth) ? contentWidth : 900);
  const ch = Math.max(1, Number.isFinite(contentHeight) ? contentHeight : 1200);
  const vw = Math.max(0, Number.isFinite(viewportWidth) ? viewportWidth : 0);
  const vh = Math.max(0, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const ox = Math.max(0, Number.isFinite(offsetLeft) ? offsetLeft : 0);
  const oy = Math.max(0, Number.isFinite(offsetTop) ? offsetTop : 0);

  const stageMinWidth = Math.ceil((ox + cw) * z);
  const stageMinHeight = Math.ceil((oy + ch) * z);
  const pageWidth = endless && vw > 0 ? Math.max(cw, Math.ceil(vw / z)) : cw;
  const pageHeight = endless && vh > 0 ? Math.max(ch, Math.ceil(vh / z)) : ch;

  return {
    zoom: z,
    stageMinWidth,
    stageMinHeight,
    pageWidth,
    pageHeight,
    pageLeft: Math.round(ox * z),
    pageTop: Math.round(oy * z),
  };
}
