// Stapel-Export ganzer Abschnitte, Abschnittsgruppen und Notizbücher mit Ordnerstruktur.
// Lädt jede Seite nacheinander in einer unsichtbaren PageView (ohne die offene Seite anzutasten)
// und nutzt dieselbe Snapshot-/Render-Pipeline wie der Einzelexport.
import { PageView } from '../page-view.js';
import { loadRemoteInk } from '../ink-sync/load.js';
import { mergeInkSources, findInkAttachment, isCacheStaleForLocal } from '../ink-sync/commands.js';
import { resolvePaper } from '../paper/model.js';
import { samePaper } from '../paper/patterns.js';
import { resolveLayout } from '../seiten/model.js';
import { sameLayout } from '../seiten/formats.js';
import { captureSnapshot } from './snapshot.js';
import { planFor, renderExportFiles } from './run.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function waitForImages(root, timeoutMs = 15_000) {
  const imgs = [...(root?.querySelectorAll('img') || [])].filter((img) => {
    if (img.closest('[data-kl-hidden], .kl-inkdata')) return false;
    return !!img.getAttribute('src') && !img.complete;
  });
  if (!imgs.length) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = imgs.length;
    let settled = false;
    const done = () => {
      if (settled) return;
      remaining -= 1;
      if (remaining <= 0) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };
    const timer = setTimeout(() => {
      settled = true;
      resolve();
    }, timeoutMs);
    for (const img of imgs) {
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    }
  });
}

async function resolvePageInk(pageResponse, pageId, api) {
  const localInk = await api.ink.load(pageId).catch(() => ({ groups: {} }));
  if (pageResponse.queued) return { ink: localInk, cacheStale: false };
  const cacheStale = isCacheStaleForLocal({ localInk, stale: pageResponse.stale, cachedAt: pageResponse.cachedAt });
  const htmlForInk = pageResponse.baseHtml || pageResponse.data?.html || '';
  const remote = cacheStale ? null : await loadRemoteInk(htmlForInk);
  let ink = remote ? mergeInkSources({ remoteInk: remote, localInk, pageHtml: pageResponse.data?.html || '', cacheStale }) : localInk;
  const attachmentFound = findInkAttachment(htmlForInk).found;
  const paper = resolvePaper({ remoteInk: remote, attachmentFound, localInk, cacheStale });
  if (!samePaper(paper, ink?.paper)) ink = { ...ink, paper };
  const layout = resolveLayout({ remoteInk: remote, attachmentFound, localInk, cacheStale });
  if (!sameLayout(layout, ink?.layout)) ink = { ...ink, layout };
  return { ink, cacheStale };
}

export async function runBatchExport({
  scope,
  format,
  options,
  tree,
  view,
  activePageId,
  api,
  status,
  onError,
}) {
  const dlg = document.querySelector('#batch-export-dialog');
  const titleEl = document.querySelector('#batch-export-titel');
  const statusEl = document.querySelector('#batch-export-status');
  const subEl = document.querySelector('#batch-export-unter');
  const barEl = document.querySelector('#batch-export-balken');
  const pathEl = document.querySelector('#batch-export-pfad');
  const errBox = document.querySelector('#batch-export-fehler-box');
  const errCountEl = document.querySelector('#batch-export-fehler-anzahl');
  const errListEl = document.querySelector('#batch-export-fehler-liste');
  const cancelBtn = document.querySelector('#batch-export-abbrechen');
  const openBtn = document.querySelector('#batch-export-ordner');
  const closeBtn = document.querySelector('#batch-export-schliessen');

  let plan;
  try {
    plan = await api.export.planBatch({ tree, scope: { kind: scope.kind, id: scope.id } });
  } catch (e) {
    onError?.(e, 'Export vorbereiten');
    return { error: e.message };
  }
  if (!plan || plan.canceled) {
    status?.('Abgebrochen');
    return { canceled: true };
  }

  let cancelled = false;
  titleEl.textContent = `Exportiere „${plan.scopeName}“`;
  statusEl.textContent = 'Lade Seitenlisten …';
  subEl.textContent = '';
  barEl.removeAttribute('value');
  barEl.max = Math.max(1, plan.sections.length);
  pathEl.hidden = true;
  pathEl.textContent = '';
  errBox.hidden = true;
  errListEl.replaceChildren();
  cancelBtn.hidden = false;
  cancelBtn.disabled = false;
  cancelBtn.textContent = 'Abbrechen';
  openBtn.hidden = true;
  closeBtn.hidden = true;

  cancelBtn.onclick = () => {
    cancelled = true;
    cancelBtn.disabled = true;
    cancelBtn.textContent = 'Breche ab …';
  };
  openBtn.onclick = () => {
    api.export.openFolder(plan.rootDir).catch((e) => onError?.(e, 'Ordner öffnen'));
  };
  closeBtn.onclick = () => dlg.close();

  const preventEscCancel = (e) => {
    if (!closeBtn.hidden) return;
    e.preventDefault();
    cancelBtn.click();
  };
  dlg.addEventListener('cancel', preventEscCancel);
  dlg.showModal();

  const errors = [];
  let totalPages = 0;
  let donePages = 0;
  let exportedCount = 0;

  const offscreenHost = document.createElement('div');
  offscreenHost.className = 'blatt kl-export-offscreen';
  offscreenHost.setAttribute('aria-hidden', 'true');
  offscreenHost.style.cssText = 'position:fixed;left:-20000px;top:0;width:1100px;height:1400px;overflow:auto;visibility:hidden;pointer-events:none;z-index:-1;';
  document.body.append(offscreenHost);
  const offscreenView = new PageView(offscreenHost, {});

  try {
    await api.export.setBusy(true);
    const { maxPdfPx } = await api.export.limits();
    const sectionWork = [];

    for (let i = 0; i < plan.sections.length; i++) {
      if (cancelled) break;
      const sec = plan.sections[i];
      statusEl.textContent = `Lade Seitenliste (${i + 1} von ${plan.sections.length}) – ${sec.name}`;
      barEl.value = i + 1;
      try {
        const res = await api.onenote.pages(sec.id, { refresh: false });
        if (!res.fromCache && !cancelled) await pause(120);
        const targets = await api.export.planSectionPages({
          pages: res.data || [],
          sectionDir: sec.dir,
          format,
          xoppMode: options.xopp,
          numbered: options.numbered,
        });
        totalPages += targets.length;
        sectionWork.push({ section: sec, targets });
      } catch (e) {
        errors.push({ sectionName: sec.name, pageTitle: '(Seitenliste)', message: e?.message || String(e) });
      }
    }

    barEl.max = Math.max(1, totalPages);
    barEl.value = 0;

    for (const { section, targets } of sectionWork) {
      if (cancelled) break;
      for (const target of targets) {
        if (cancelled) break;
        donePages += 1;
        const pageTitle = target.page?.title || 'Ohne Titel';
        statusEl.textContent = `Seite ${donePages} von ${totalPages} – ${section.name}`;
        subEl.textContent = pageTitle;
        barEl.value = donePages;

        try {
          let snap;
          if (activePageId && target.page.id === activePageId && view?.page && view.isDirty()) {
            // Offene Seite mit ungespeicherten Änderungen direkt fotografieren, ohne view anzutasten
            await view.html?.ready?.();
            snap = await captureSnapshot(view, { inline: format === 'html', api });
          } else {
            const r = await api.onenote.page(target.page.id, { refresh: false });
            if (!r.fromCache && !cancelled) await pause(160);
            const { ink, cacheStale } = await resolvePageInk(r, target.page.id, api);
            offscreenView.show(target.page, r.data, ink, {
              readOnly: true,
              baseHtml: r.baseHtml || null,
              baseInk: r.baseInk || null,
              modified: r.modified || target.page.modified || '',
              queued: !!r.queued,
              cacheStale,
            });
            await offscreenView.html?.ready?.();
            await waitForImages(offscreenView.contentEl);
            offscreenView._fitPage?.();
            await nextPaint();
            snap = await captureSnapshot(offscreenView, { inline: format === 'html', api });
          }

          const pagePlan = planFor(snap, options, { maxPx: format === 'png' ? Infinity : maxPdfPx });
          const files = await renderExportFiles(snap, pagePlan, format, options, { api, xoppStem: target.stem });
          await api.export.writeTarget(target, files);
          exportedCount += 1;
        } catch (e) {
          errors.push({ sectionName: section.name, pageTitle, message: e?.message || String(e) });
        }
      }
    }
  } finally {
    offscreenView.clear();
    offscreenView._scrollerResizeObserver?.disconnect?.();
    offscreenView.html?._parking?.remove?.();
    offscreenHost.remove();
    dlg.removeEventListener('cancel', preventEscCancel);
    await api.export.setBusy(false).catch(() => {});
  }

  // Zusammenfassung anzeigen
  titleEl.textContent = cancelled ? 'Export abgebrochen' : 'Export abgeschlossen';
  statusEl.textContent = `${exportedCount} von ${totalPages} ${totalPages === 1 ? 'Seite' : 'Seiten'} exportiert`;
  subEl.textContent = errors.length
    ? `${errors.length} ${errors.length === 1 ? 'Fehler' : 'Fehler'} aufgetreten`
    : 'Alle Seiten erfolgreich exportiert.';
  barEl.value = barEl.max;
  pathEl.textContent = `Zielordner: ${plan.rootDir}`;
  pathEl.hidden = false;

  if (errors.length) {
    errCountEl.textContent = String(errors.length);
    for (const err of errors) {
      const li = document.createElement('li');
      li.textContent = `${err.sectionName} › ${err.pageTitle}: ${err.message}`;
      errListEl.append(li);
    }
    errBox.hidden = false;
  }

  cancelBtn.hidden = true;
  openBtn.hidden = false;
  closeBtn.hidden = false;
  closeBtn.focus();

  status?.(
    cancelled
      ? `Export abgebrochen (${exportedCount} von ${totalPages} Seiten)`
      : `Exportiert: ${exportedCount} von ${totalPages} Seiten${errors.length ? ` (${errors.length} Fehler)` : ''}`,
    { error: errors.length > 0 && exportedCount === 0 },
  );

  return { rootDir: plan.rootDir, totalPages, exportedCount, errors, cancelled };
}
