// Interaktiv eingebettete HTML-Dateien auf der Seite: Einfügen, Live-Anzeige (sandboxed iframe über kladde-html://),
// Kopfleiste (Bedienen/Zeichnen, Neu laden, Fenster, Netzwerk, Speichern unter, Entfernen), Größe ändern, Verschieben.
// Darüber liegt die normale Kladde-Tinte (Stift-Ebene mit höherem z-index) – Striche werden wie üblich gespeichert.
import {
  IFRAME_ALLOW, IFRAME_SANDBOX, checkHtmlSize, clampEmbedSize, decodeDataUrl, describeHtmlBox, htmlBoxDataId,
  htmlObjectAttrs, isHtmlBoxDataId, isHtmlFile, previewDataId, previewImgAttrs, resizeBy,
} from './logic.js';
import { findFreeSpot, PAGE_MARGIN_LEFT } from '../media/logic.js';
import { effectivePageZoom } from '../zoom-logic.js';

const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const api = () => window.kladde?.html;
const canMoveLive = typeof Element !== 'undefined' && typeof Element.prototype.moveBefore === 'function';

export class HtmlEmbedController {
  constructor(view, { onStatus = () => {}, onConfirm = async () => true } = {}) {
    this.view = view;
    this.onStatus = onStatus;
    this.onConfirm = onConfirm;
    this.embeds = [];
    this._pending = new Set();
    // Live-Rahmen über ein Neuladen der Seite (nach dem Speichern) hinweg erhalten
    this._parked = new Map(); // id → { frame, token, bytes, network, pageId }
    this._parking = null;
    this._onMove = (e) => this._updatePassThrough(e);
  }

  accepts(name, type) { return isHtmlFile(name, type); }

  attach(page, contentEl) {
    this.page = page;
    this.contentEl = contentEl;
    page.addEventListener('pointermove', this._onMove, true);
    for (const el of [...contentEl.children]) {
      if (el.tagName === 'DIV' && isHtmlBoxDataId(el.getAttribute('data-id'))) this._setupSaved(el);
    }
    // Nicht wieder aufgenommene Rahmen verwerfen
    setTimeout(() => this._dropParked(), 0);
  }

  clear() {
    this.page?.removeEventListener('pointermove', this._onMove, true);
    const pageId = this.view.meta?.id || '';
    for (const em of this.embeds) {
      em.cleanup?.();
      if (em.frame && canMoveLive && em.token && em.el.isConnected && !em.removed) {
        try {
          this._parkingEl().moveBefore(em.frame, null);
          this._parked.set(em.id, { frame: em.frame, token: em.token, bytes: em.bytes, network: em.network, pageId });
          continue;
        } catch { /* dann eben neu laden */ }
      }
      if (em.token) api()?.release([em.token]).catch(() => {});
    }
    this.embeds = [];
    this._pending.clear();
    this.page = this.contentEl = null;
    // show() ruft clear() und attach() im selben Durchlauf auf; ohne folgendes attach() werden geparkte Rahmen verworfen
    if (this._parked.size) setTimeout(() => this._dropParked(), 0);
  }

  _parkingEl() {
    if (!this._parking || !this._parking.isConnected) {
      this._parking = document.createElement('div');
      this._parking.className = 'kl-html-parkplatz';
      this._parking.setAttribute('aria-hidden', 'true');
      document.body.append(this._parking);
    }
    return this._parking;
  }

  _dropParked() {
    for (const [id, p] of this._parked) {
      p.frame.remove();
      api()?.release([p.token]).catch(() => {});
      this._parked.delete(id);
    }
  }

  /** Bis alle Vorschaubilder erzeugt sind (vor dem Speichern). */
  async ready() {
    while (this._pending.size) await Promise.allSettled([...this._pending]);
  }

  _track(promise) {
    this._pending.add(promise);
    promise.finally(() => this._pending.delete(promise));
    return promise;
  }

  // ---------- Einfügen ----------
  async insertFile(file, target = null) {
    const view = this.view;
    if (!view.page || view.readOnly || view.saving) return null;
    const name = (file.name || 'datei.html').replace(/[\\/]/g, '_');
    try {
      const bytes = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file.data || []);
      const check = checkHtmlSize(bytes.length);
      if (!check.ok) { this.onStatus(check.message, { error: true, sticky: true }); return null; }
      const pos = this._freePosition(target);
      const em = this._createNew({ name, bytes, network: false, ...clampEmbedSize(), left: pos.left, top: pos.top, place: true });
      this.onStatus(`HTML „${name}“ eingebettet`);
      return em;
    } catch (e) {
      this.onStatus(`HTML-Fehler (${name}): ${e.message}`, { error: true, sticky: true });
      return null;
    }
  }

  _freePosition(target) {
    if (target && Number.isFinite(target.left)) return { left: target.left, top: target.top };
    const z = effectivePageZoom(this.page, this.view.zoom || 1);
    if (target?.outline?.isConnected) {
      const pr = this.page.getBoundingClientRect();
      const r = (target.afterBlock || target.outline).getBoundingClientRect();
      return {
        left: Math.max(24, Math.round((target.outline.getBoundingClientRect().left - pr.left) / z)),
        top: Math.round((r.bottom - pr.top) / z + 16),
      };
    }
    const padTop = this.view.getPageOffset?.().top || 0;
    const scrollLogicalTop = Math.max(0, (this.view.scroller?.scrollTop || 0) / z - padTop);
    return { left: PAGE_MARGIN_LEFT, top: Math.max(120, Math.round(scrollLogicalTop + 60)) };
  }

  /** Neue (ungespeicherte) Box mit Vorschaubild + Anhang anlegen. */
  _createNew({ name, bytes, network, width, height, left, top, place = false, id = uid() }) {
    const view = this.view;
    const htmlPart = `h${uid()}`;
    view.media._registerBinary(htmlPart, 'text/html', bytes);
    const img = document.createElement('img');
    const attrs = previewImgAttrs({ id, part: 'x', width, height, name, network });
    for (const k of ['data-id', 'width', 'height', 'alt']) img.setAttribute(k, attrs[k]);
    img.setAttribute('data-kl-hidden', '');
    img.setAttribute('draggable', 'false');
    const obj = document.createElement('object');
    const oa = htmlObjectAttrs({ part: htmlPart, name });
    obj.setAttribute('data-attachment', oa['data-attachment']);
    obj.setAttribute('type', oa.type);
    obj.setAttribute('data-kl-part', htmlPart);
    obj.setAttribute('data-kl-hidden', '');

    const dataId = htmlBoxDataId(id, width, height);
    const div = document.createElement('div');
    div.className = 'kl-outline kl-mediabox kl-htmlbox kl-new';
    div.setAttribute('data-id', dataId);
    div.style.cssText = `position:absolute;left:${Math.round(left)}px;top:${Math.round(top)}px;width:${width}px`;
    div.append(img, obj);
    this.contentEl.append(div);
    const entry = { el: div, dataId, left: Math.round(left), top: Math.round(top), width };
    view.newMediaBoxes.push(entry);

    const em = { id, el: div, img, obj, name, bytes, network, width, height, isNew: true, entry };
    this.embeds.push(em);
    this._buildUi(em);
    if (place) this._placeFree(em);
    this._startFrame(em);
    this._refreshPreview(em);
    view._markDirty();
    view._fitPage();
    return em;
  }

  _placeFree(em) {
    const occupied = this.view.media.occupiedRects([em.el]);
    // Kopfleiste liegt oberhalb der Box → etwas Luft nach oben lassen
    const pos = findFreeSpot({ left: em.entry.left, top: em.entry.top, width: em.width, height: em.height + 30 }, occupied);
    this._setNewPosition(em, pos.left, pos.top + 30);
  }

  _setNewPosition(em, left, top) {
    em.entry.left = Math.round(left);
    em.entry.top = Math.round(top);
    em.el.style.left = `${em.entry.left}px`;
    em.el.style.top = `${em.entry.top}px`;
  }

  // ---------- Gespeicherte Box (aus OneNote geladen) ----------
  _setupSaved(el) {
    const img = el.querySelector('img[data-id^="kl-htmlimg-"]') || el.querySelector('img');
    const obj = el.querySelector('object');
    const info = describeHtmlBox({
      dataId: el.getAttribute('data-id'),
      img: img ? { dataId: img.getAttribute('data-id'), width: img.getAttribute('width'), height: img.getAttribute('height') } : null,
      object: obj ? {
        name: obj.getAttribute('data-attachment'),
        resId: obj.getAttribute('data-kl-res'),
        dataUrl: obj.getAttribute('data-kl-orig-data'),
      } : null,
    });
    if (!info.live) return; // Rückfall: Bild + Anhang-Chip bleiben sichtbar
    el.classList.add('kl-htmlbox');
    for (const chip of el.querySelectorAll('.kl-attachment')) chip.remove();
    img?.setAttribute('data-kl-hidden', '');
    el.style.width = `${info.width}px`;
    const em = {
      id: info.id, el, img, obj, name: info.name, bytes: null, network: info.network,
      width: info.width, height: info.height, isNew: false, source: info.source,
    };
    this.embeds.push(em);
    this._buildUi(em);
    this._startFrame(em);
  }

  async _loadBytes(em) {
    if (em.bytes) return em.bytes;
    const src = em.source || {};
    if (src.dataUrl) {
      const d = decodeDataUrl(src.dataUrl);
      if (!d) throw new Error('Ungültige Daten');
      em.bytes = d.bytes;
    } else if (src.resId) {
      const res = await fetch(`kladde-res://r/${encodeURIComponent(src.resId)}`);
      if (!res.ok) throw new Error(res.status === 502 || res.status === 0 ? 'offline nicht verfügbar' : `HTTP ${res.status}`);
      em.bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      throw new Error('Quelle fehlt');
    }
    return em.bytes;
  }

  // ---------- Oberfläche ----------
  _buildUi(em) {
    const ro = () => this.view.readOnly;
    const wrap = document.createElement('div');
    wrap.className = 'kl-html-embed';
    wrap.setAttribute('data-kladde-ui', '');
    wrap.setAttribute('contenteditable', 'false');

    const head = document.createElement('div');
    head.className = 'kl-html-kopf';
    const title = document.createElement('span');
    title.className = 'kl-html-name';
    title.textContent = em.name;
    title.title = `${em.name} – Ziehen zum Verschieben`;
    const btn = (cls, text, tip, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = text;
      b.title = tip;
      b.setAttribute('aria-label', tip);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onClick(); });
      return b;
    };
    const modeBtn = btn('kl-html-modus', '', '', () => this._toggleInteractive(em));
    const netBtn = btn('kl-html-netz', 'Netz', '', () => this._toggleNetwork(em));
    head.append(
      title,
      modeBtn,
      btn('kl-html-neu', '⟳', 'Neu laden', () => this._reload(em)),
      btn('kl-html-fenster', '⧉', 'In eigenem Fenster öffnen', () => this._openWindow(em)),
      netBtn,
      btn('kl-html-sichern', '↓', 'HTML-Datei speichern unter …', () => this._saveAs(em)),
    );
    if (!ro()) head.append(btn('kl-html-weg', '✕', 'Von der Seite entfernen', () => this._remove(em)));

    const stage = document.createElement('div');
    stage.className = 'kl-html-buehne';
    const grip = document.createElement('div');
    grip.className = 'kl-html-griff';
    grip.title = 'Größe ändern';
    if (ro()) grip.hidden = true;
    stage.append(grip);
    wrap.append(head, stage);
    em.el.prepend(wrap);
    Object.assign(em, { wrap, head, stage, grip, modeBtn, netBtn, interactive: false });
    this._applySize(em);
    this._updateButtons(em);

    const offs = [];
    const on = (t, type, fn) => { t.addEventListener(type, fn); offs.push(() => t.removeEventListener(type, fn)); };
    on(grip, 'pointerdown', (e) => this._startResize(e, em));
    on(title, 'pointerdown', (e) => this._startMove(e, em));
    on(wrap, 'contextmenu', (e) => e.stopPropagation());
    em.cleanup = () => offs.forEach((f) => f());
  }

  _updateButtons(em) {
    em.modeBtn.textContent = em.interactive ? '☝ Bedienen' : '✎ Zeichnen';
    em.modeBtn.setAttribute('aria-pressed', String(!!em.interactive));
    em.modeBtn.title = em.interactive
      ? 'Stiftmodus: Stift und Maus bedienen die Datei (klicken für Zeichnen)'
      : 'Stiftmodus: Stift zeichnet über der Datei (klicken für Bedienen); im Textmodus ist die Datei immer bedienbar';
    em.modeBtn.setAttribute('aria-label', em.modeBtn.title);
    em.netBtn.classList.toggle('aktiv', !!em.network);
    em.netBtn.setAttribute('aria-pressed', String(!!em.network));
    em.netBtn.title = em.network ? 'Netzwerkzugriff erlaubt – klicken zum Sperren' : 'Netzwerkzugriff gesperrt – klicken zum Erlauben';
    em.netBtn.setAttribute('aria-label', em.netBtn.title);
    em.netBtn.disabled = !!this.view.readOnly;
    em.wrap.classList.toggle('kl-html-bedienen', !!em.interactive);
  }

  _applySize(em) {
    em.stage.style.width = `${em.width}px`;
    em.stage.style.height = `${em.height}px`;
    em.el.style.width = `${em.width}px`;
    if (em.isNew) em.entry.width = em.width;
  }

  async _startFrame(em) {
    try {
      const parked = this._parked.get(em.id);
      if (parked && parked.pageId === (this.view.meta?.id || '') && parked.network === em.network) {
        // Zustand erhalten: Rahmen aus dem Parkplatz zurückholen (moveBefore lädt nicht neu)
        this._parked.delete(em.id);
        em.token = parked.token;
        em.bytes ||= parked.bytes;
        em.frame = parked.frame;
        em.stage.moveBefore(em.frame, em.grip);
        return;
      }
      const bytes = await this._loadBytes(em);
      if (!em.el.isConnected) return;
      em.token = await api().register(bytes, { network: em.network });
      this._mountFrame(em);
    } catch (e) {
      this._showError(em, `HTML nicht verfügbar (${e.message})`);
    }
  }

  _mountFrame(em) {
    em.frame?.remove();
    const f = document.createElement('iframe');
    f.className = 'kl-html-frame';
    f.setAttribute('sandbox', IFRAME_SANDBOX);
    f.setAttribute('allow', IFRAME_ALLOW);
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('loading', 'lazy');
    f.setAttribute('title', em.name);
    f.src = `kladde-html://${em.token}/`;
    em.stage.querySelector('.kl-html-fehler')?.remove();
    em.stage.insertBefore(f, em.grip);
    em.frame = f;
  }

  _showError(em, text) {
    em.frame?.remove();
    em.frame = null;
    em.stage.querySelector('.kl-html-fehler')?.remove();
    const box = document.createElement('div');
    box.className = 'kl-html-fehler';
    const src = em.img?.getAttribute('src');
    if (src) {
      const prev = document.createElement('img');
      prev.src = src;
      prev.alt = '';
      box.append(prev);
    }
    const msg = document.createElement('span');
    msg.textContent = text;
    box.append(msg);
    em.stage.insertBefore(box, em.grip);
  }

  _reload(em) {
    if (!em.token) { this._startFrame(em); return; }
    this._mountFrame(em);
  }

  _toggleInteractive(em) {
    em.interactive = !em.interactive;
    this._updateButtons(em);
  }

  // Stiftmodus: über „Bedienen“-Einbettungen die Stift-Ebene zeigerdurchlässig machen (nur ohne gedrückte Taste,
  // damit laufende Striche nicht abreißen). Im Rahmen selbst kommen keine Ereignisse an – beim Verlassen schon wieder.
  _updatePassThrough(e) {
    if (!this.page) return;
    if (this.view.mode !== 'pen') { this.page.classList.remove('kl-html-durch'); return; }
    if (e.buttons) return;
    const hit = this.embeds.some((em) => {
      if (!em.interactive || !em.frame) return false;
      const r = em.stage.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    this.page.classList.toggle('kl-html-durch', hit);
  }

  async _openWindow(em) {
    try {
      if (!em.token) throw new Error('noch nicht geladen');
      await api().openWindow(em.token, { title: em.name, width: em.width, height: em.height });
    } catch (e) {
      this.onStatus(`Fenster konnte nicht geöffnet werden: ${e.message}`, { error: true, sticky: true });
    }
  }

  async _saveAs(em) {
    try {
      const data = await this._loadBytes(em);
      const r = await window.kladde?.media?.saveFile?.({ defaultName: em.name, type: 'text/html', data });
      if (r?.saved) this.onStatus(`HTML gespeichert als ${r.name}`);
    } catch (e) {
      this.onStatus(`Speichern fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
    }
  }

  async _toggleNetwork(em) {
    if (this.view.readOnly || this.view.saving) return;
    const next = !em.network;
    if (next && !(await this.onConfirm(
      `Netzwerkzugriff für „${em.name}“ erlauben? Die Datei darf dann Inhalte aus dem Internet laden und Daten senden. Nur bei vertrauenswürdigen Dateien.`,
      'Erlauben',
    ))) return;
    em.network = next;
    em.img?.setAttribute('data-id', previewDataId(em.id, { network: next }));
    this._updateButtons(em);
    if (em.token) api()?.release([em.token]).catch(() => {});
    em.token = null;
    this._startFrame(em);
    this._refreshPreview(em);
    this.view._markDirty();
    this.onStatus(next ? 'Netzwerkzugriff erlaubt' : 'Netzwerkzugriff gesperrt');
  }

  async _remove(em) {
    if (this.view.readOnly || this.view.saving) return;
    if (!(await this.onConfirm(`„${em.name}“ von der Seite entfernen?`, 'Entfernen'))) return;
    this._detach(em);
    this.view._markDirty();
    this.view._fitPage();
  }

  /** Einbettung lösen: neue Box ganz weg; gespeicherte Box leeren (replace '' für Bild und Anhang) und verstecken. */
  _detach(em) {
    em.removed = true;
    em.cleanup?.();
    em.frame?.remove();
    if (em.token) api()?.release([em.token]).catch(() => {});
    em.token = null;
    this.embeds = this.embeds.filter((x) => x !== em);
    if (em.isNew) {
      em.el.remove();
      this.view.newMediaBoxes = this.view.newMediaBoxes.filter((b) => b !== em.entry);
    } else {
      em.wrap?.remove();
      em.img?.remove();
      em.obj?.remove();
      for (const n of [...em.el.children]) if (!n.hasAttribute('data-kladde-ui')) n.remove();
      em.el.style.display = 'none';
    }
  }

  // ---------- Vorschaubild (für OneNote) ----------
  _refreshPreview(em) {
    em.previewSeq = (em.previewSeq || 0) + 1;
    const seq = em.previewSeq;
    const p = (async () => {
      let shot = null;
      try {
        // Token kann sich gerade ändern (Netzwerk umgeschaltet) → auf eigenen warten
        for (let i = 0; i < 50 && !em.token && !em.removed; i++) await new Promise((r) => setTimeout(r, 40));
        if (em.token) shot = await api().preview(em.token, em.width, em.height);
      } catch (e) {
        console.warn('HTML-Vorschau', e);
      }
      if (seq !== em.previewSeq || em.removed) return;
      const data = shot?.data ? new Uint8Array(shot.data) : await placeholderPng(em.name, em.width, em.height);
      const part = `hp${uid()}`;
      const url = this.view.media._registerBinary(part, 'image/png', data);
      const img = em.img;
      for (const a of ['data-kl-orig-src', 'data-fullres-src', 'data-kl-orig-fullres-src', 'data-fullres-src-type', 'data-src-type', 'style']) img.removeAttribute(a);
      img.setAttribute('data-kl-part', part);
      img.setAttribute('src', url);
      img.setAttribute('width', String(em.width));
      img.setAttribute('height', String(em.height));
      img.setAttribute('data-id', previewDataId(em.id, { network: em.network }));
    })();
    return this._track(p);
  }

  // ---------- Größe ändern ----------
  _startResize(e, em) {
    if (this.view.readOnly || this.view.saving || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const sw = em.width;
    const sh = em.height;
    const t = em.grip;
    try { t.setPointerCapture(e.pointerId); } catch {}
    em.wrap.classList.add('kl-html-zieht');
    const move = (ev) => {
      const z = effectivePageZoom(this.page, this.view.zoom || 1);
      const s = resizeBy(sw, sh, (ev.clientX - sx) / z, (ev.clientY - sy) / z);
      em.width = s.width;
      em.height = s.height;
      this._applySize(em);
    };
    const up = () => {
      t.removeEventListener('pointermove', move);
      t.removeEventListener('pointerup', up);
      t.removeEventListener('pointercancel', up);
      em.wrap.classList.remove('kl-html-zieht');
      if (em.width === sw && em.height === sh) return;
      this._refreshPreview(em);
      this.view._markDirty();
      this.view._fitPage();
    };
    t.addEventListener('pointermove', move);
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', up);
  }

  // ---------- Verschieben (an der Kopfleiste) ----------
  _startMove(e, em) {
    if (this.view.readOnly || this.view.saving || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const t = e.currentTarget;
    let dx = 0;
    let dy = 0;
    let moved = false;
    try { t.setPointerCapture(e.pointerId); } catch {}
    const move = (ev) => {
      const rawDx = ev.clientX - sx;
      const rawDy = ev.clientY - sy;
      if (!moved && Math.hypot(rawDx, rawDy) < 5) return;
      moved = true;
      const z = effectivePageZoom(this.page, this.view.zoom || 1);
      dx = rawDx / z;
      dy = rawDy / z;
      em.wrap.classList.add('kl-html-zieht');
      em.el.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    const up = () => {
      t.removeEventListener('pointermove', move);
      t.removeEventListener('pointerup', up);
      t.removeEventListener('pointercancel', up);
      em.wrap.classList.remove('kl-html-zieht');
      em.el.style.transform = '';
      if (!moved) return;
      const left = Math.max(0, Math.round((parseFloat(em.el.style.left) || em.el.offsetLeft) + dx));
      const top = Math.max(110, Math.round((parseFloat(em.el.style.top) || em.el.offsetTop) + dy));
      this._moveTo(em, left, top);
    };
    t.addEventListener('pointermove', move);
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', up);
  }

  async _moveTo(em, left, top) {
    if (em.isNew) {
      this._setNewPosition(em, left, top);
    } else {
      // Gespeicherte divs sind in Graph fest → Inhalt entfernen und an neuer Stelle neu anlegen
      try {
        const bytes = await this._loadBytes(em);
        const { name, network, width, height } = em;
        const id = uid(); // neue Kennung: das alte (geleerte) div bleibt in OneNote bestehen
        const frame = em.frame;
        const token = em.token;
        // Live-Rahmen samt Zustand mitnehmen, sofern möglich
        if (frame && token && canMoveLive) {
          this._parkingEl().moveBefore(frame, null);
          this._parked.set(id, { frame, token, bytes, network, pageId: this.view.meta?.id || '' });
          em.frame = null;
          em.token = null;
        }
        this._detach(em);
        this._createNew({ name, bytes, network, width, height, left, top, id });
      } catch (e) {
        this.onStatus(`Verschieben fehlgeschlagen: ${e.message}`, { error: true, sticky: true });
        return;
      }
    }
    this.view._markDirty();
    this.view._fitPage();
  }
}

/** Ersatz-Vorschau, falls das Bildschirmfoto nicht gelingt. */
async function placeholderPng(name, width, height) {
  const c = new OffscreenCanvas(width, height);
  const g = c.getContext('2d');
  g.fillStyle = '#f4f1e8';
  g.fillRect(0, 0, width, height);
  g.strokeStyle = '#9a9384';
  g.strokeRect(0.5, 0.5, width - 1, height - 1);
  g.fillStyle = '#3b3a36';
  g.font = '600 18px sans-serif';
  g.fillText(`HTML: ${name}`, 16, 34, width - 32);
  g.font = '14px sans-serif';
  g.fillText('Interaktiv in Kladde – Datei als Anhang', 16, 60, width - 32);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

