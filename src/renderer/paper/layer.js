// Papier-Hintergrund einer Seite: ein SVG hinter Text und Stift (scrollt mit der Seite, vektoriell scharf
// bei jedem Zoom/HiDPI, keine Zeigerereignisse). Wird nie nach OneNote exportiert (data-kladde-ui).
import { normalizePaper, paperSvgMarkup } from './patterns.js';

export class PaperLayer {
  /** @param page `.kl-page` (position: relative; style.css setzt isolation: isolate) */
  constructor(page) {
    this.page = page;
    this.paper = null;
    this.el = document.createElement('div');
    this.el.className = 'kl-paper';
    this.el.setAttribute('data-kladde-ui', '');
    this.el.setAttribute('aria-hidden', 'true');
    page.prepend(this.el);
  }

  /** Papier setzen (null = weiß). */
  set(paper) {
    this.paper = normalizePaper(paper);
    this.el.dataset.pattern = this.paper?.pattern || 'none';
    // Markup stammt vollständig aus eigenen Konstanten (keine Nutzereingaben)
    this.el.innerHTML = this.paper ? paperSvgMarkup(this.paper) : '';
  }

  destroy() {
    this.el.remove();
  }
}
