// Every file of the PR in one list, by folder, with a filter: to find a file, or a changed
// definition by name, without knowing which chapter it landed in. The filter is a plain GET
// form; htmx updates the list as you type.
import type { Chapter, FileChange, Tour, TourSymbol } from '../core/types.ts';
import type { UiKey } from '../core/ui-strings.ts';
import { empty, html } from './html.ts';
import type { TourLinks } from './layout.ts';
import type { ReviewState } from './sidebar.ts';
import { changeMark, changeText, kindText, symbolsOf } from './symbols.ts';
import type { Texts } from './texts.ts';

const STATUS: Partial<Record<FileChange['status'], UiKey>> = { added: 'file.added', removed: 'file.removed' };
/** Matching definitions listed under one file. */
const SYMBOLS_SHOWN = 8;

export function filesView(texts: Texts, links: TourLinks, tour: Tour, state: ReviewState, query: string) {
  const { t, fmt } = texts;
  const q = query.trim().toLowerCase();
  // A changed definition whose name holds the query brings its file, and is listed under it.
  const named = new Map<string, TourSymbol[]>();
  if (q) for (const symbol of tour.symbols ?? []) if (symbol.qname.toLowerCase().includes(q)) named.set(symbol.fileId, [...(named.get(symbol.fileId) ?? []), symbol]);
  const symbols = symbolsOf(tour);
  const files = [...tour.files].sort((a, b) => a.path.localeCompare(b.path)).filter((f) => !q || f.path.toLowerCase().includes(q) || named.has(f.id));
  const chaptersOf = new Map<string, Chapter[]>();
  for (const chapter of tour.chapters) {
    for (const hunkId of chapter.hunkIds) {
      const fileId = tour.hunks.find((h) => h.id === hunkId)?.fileId;
      if (!fileId) continue;
      const list = chaptersOf.get(fileId) ?? [];
      if (!list.includes(chapter)) list.push(chapter);
      chaptersOf.set(fileId, list);
    }
  }
  const folders = new Map<string, FileChange[]>();
  for (const file of files) {
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    folders.set(dir, [...(folders.get(dir) ?? []), file]);
  }

  const row = (file: FileChange) => {
    const chapters = chaptersOf.get(file.id) ?? [];
    const seen = file.hunkIds.length > 0 && file.hunkIds.every((id) => state.marks.hunks.has(id));
    const changed = !seen && state.marks.changed.has(file.path);
    const status = STATUS[file.status];
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    return html`<li>
      ${chapters[0] ? html`<a class="name" href="${links.chapter(chapters[0].id)}#file-${file.id}">${name}</a>` : html`<span class="name">${name}</span>`}
      ${status ? html`<span class="muted">${t(status)}</span>` : empty}
      ${file.category === 'generated' || file.category === 'lockfile' || file.category === 'vendored' || file.category === 'binary'
        ? html`<span class="muted">${t(`file.category.${file.category}`)}</span>`
        : empty}
      ${changed ? html`<span class="tag tag-changed">${t('file.changed')}</span>` : empty}
      ${seen ? html`<span class="seen">✓ ${t('files.seen')}</span>` : empty}
      <span class="counts"><span class="add">+${fmt(file.additions)}</span> <span class="del">−${fmt(file.deletions)}</span></span>
      <span class="in">${chapters.map((c) => html`<a class="chip" href="${links.chapter(c.id)}#file-${file.id}">${c.id}</a>`)}</span>
      ${named.has(file.id)
        ? html`<ul class="symbol-hits">
            ${named.get(file.id)!.slice(0, SYMBOLS_SHOWN).map(
              (symbol) => html`<li>
                ${changeMark(symbol.change)}
                <span class="kind">${kindText(texts, symbol.kind)}</span>
                <a href="${links.hunk(symbol.hunkIds[0]!)}"><code>${symbol.qname}</code></a>
                <span class="muted">${changeText(texts, symbols, symbol)}</span>
              </li>`,
            )}
            ${named.get(file.id)!.length > SYMBOLS_SHOWN ? html`<li class="muted">+${named.get(file.id)!.length - SYMBOLS_SHOWN}</li>` : empty}
          </ul>`
        : empty}
    </li>`;
  };

  return html`<article class="files-page">
  <header>
    <h1>${t('files.title')}</h1>
  </header>
  <form class="filter" method="get" action="${links.files}" role="search">
    <label for="file-filter">${t('files.filter')}</label>
    <input
      id="file-filter"
      type="search"
      name="q"
      value="${query}"
      autocomplete="off"
      spellcheck="false"
      hx-get="${links.files}"
      hx-trigger="input changed delay:150ms, search"
      hx-target="#file-list"
      hx-select="#file-list"
      hx-swap="outerMorph"
      hx-push-url="true"
    />
    <button type="submit">${t('files.apply')}</button>
  </form>
  <div id="file-list">
    <p class="muted" role="status">${files.length ? t('files.count', { shown: files.length, total: tour.files.length }) : t('files.none', { q: query.trim() })}</p>
    ${[...folders].map(
      ([dir, list]) => html`<section class="folder">
        <h2>${dir || '/'}</h2>
        <ul>
          ${list.map(row)}
        </ul>
      </section>`,
    )}
  </div>
</article>`;
}
