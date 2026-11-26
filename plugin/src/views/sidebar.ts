// The chapter list beside every tour page.
import type { Marks, Notes } from '../core/store.ts';
import type { Attention, Chapter, Tour } from '../core/types.ts';
import type { UiKey } from '../core/ui-strings.ts';
import { empty, html, keys, langAttr } from './html.ts';
import type { TourLinks } from './layout.ts';
import { chapterHeading, type Texts } from './texts.ts';

/**
 * Attention for a chapter: the narrator's call, or a default from the deterministic risk.
 * Before Claude has read a chapter only high risk asks for a careful read, so the color still
 * points somewhere in a PR where every file touches, say, billing.
 */
export function attentionOf(tour: Tour, chapter: Chapter): Attention | 'folded' {
  if (chapter.kind === 'noise') return 'folded';
  if (chapter.kind === 'mechanical') return 'skim';
  const narrated = tour.narrations[chapter.id]?.attention;
  if (narrated) return narrated;
  return chapter.risk === 'high' ? 'careful' : chapter.risk === 'low' ? 'skim' : 'normal';
}

/** Chapters to read; noise and mechanical changes are listed apart, folded. */
export const isFolded = (chapter: Chapter) => chapter.kind === 'noise' || chapter.kind === 'mechanical';

/** The chapters a review goes through, in tour order. They are numbered from 1. */
export const mainChapters = (tour: Tour) => tour.chapters.filter((c) => !isFolded(c));

/** What the reader has done in this PR: chapters reviewed, and hunks marked by content. */
export interface ReviewState {
  progress: Record<string, string>;
  marks: Marks;
  /** The reader's own notes on hunks. */
  notes: Notes;
}

/** The first chapter after `after` (wrapping around) that is not reviewed yet. */
export function nextUnreviewed(tour: Tour, progress: Record<string, string>, after?: string): Chapter | undefined {
  const main = mainChapters(tour);
  const start = after ? main.findIndex((c) => c.id === after) + 1 : 0;
  return [...main.slice(start), ...main.slice(0, start)].find((c) => c.id !== after && !progress[c.id]);
}

const SHORTCUTS: UiKey[] = ['keys.chapters', 'keys.reviewed', 'keys.unreviewed', 'keys.hunks', 'keys.files', 'keys.seen', 'keys.help'];

export function sidebar(
  texts: Texts,
  links: TourLinks,
  tour: Tour,
  state: ReviewState,
  /** "overview", "summary" or the id of the chapter on screen. */
  selected: string,
) {
  const { t, fmt } = texts;
  const main = mainChapters(tour);
  const folded = tour.chapters.filter(isFolded);
  const reviewed = main.filter((c) => state.progress[c.id]);
  const totalLines = main.reduce((n, c) => n + c.lines, 0);
  // Lines of every marked hunk count, so files marked seen show up before the chapter is done.
  const hunkLines = new Map(tour.hunks.map((h) => [h.id, h.additions + h.deletions]));
  const reviewedLines = main.reduce((n, c) => n + c.hunkIds.reduce((m, id) => m + (state.marks.hunks.has(id) ? (hunkLines.get(id) ?? 0) : 0), 0), 0);

  const sums = { careful: 0, normal: 0, skim: 0, folded: 0 };
  for (const chapter of tour.chapters) sums[attentionOf(tour, chapter)] += chapter.lines;
  const total = Math.max(1, sums.careful + sums.normal + sums.skim + sums.folded);
  const width = (n: number) => `width: ${((n / total) * 100).toFixed(2)}%`;
  const current = (id: string) => (selected === id ? html` aria-current="page"` : empty);
  const pathOf = new Map(tour.hunks.map((h) => [h.id, h.path]));

  const item = (chapter: Chapter, number: number | undefined) => {
    const narrated = Boolean(tour.narrations[chapter.id]);
    const done = Boolean(state.progress[chapter.id]);
    const partly = !done && chapter.hunkIds.some((id) => state.marks.hunks.has(id));
    // New commits changed a file the reader had already marked in this chapter.
    const changed = !done && chapter.hunkIds.some((id) => !state.marks.hunks.has(id) && state.marks.changed.has(pathOf.get(id) ?? ''));
    const attention = attentionOf(tour, chapter);
    const heading = chapterHeading(tour, chapter, texts);
    return html`<li>
      <a class="item${selected === chapter.id ? ' active' : ''}${done ? ' reviewed' : ''}" href="${links.chapter(chapter.id)}"${current(chapter.id)}>
        <span class="check">${done
          ? html`<span role="img" aria-label="${t('sidebar.reviewed')}">✓</span>`
          : changed
            ? html`<span class="changed" role="img" aria-label="${t('sidebar.changed')}" title="${t('sidebar.changed')}">↻</span>`
            : partly
            ? html`<span class="partly" role="img" aria-label="${t('sidebar.partly')}">◐</span>`
            : empty}</span>
        <span class="dot attention-${attention}" title="${t(`attention.${attention}`)}"></span>
        <span class="title${narrated ? '' : ' auto'}">
          <span class="name"${langAttr(narrated ? tour.language : undefined)}>${number ? html`<span class="num">${number}</span> ` : empty}${heading.main}</span>
          ${heading.where ? html`<span class="where" title="${heading.full ?? ''}">${heading.where}</span>` : empty}
        </span>
        <span class="lines"><span aria-hidden="true">${fmt(chapter.lines)}</span><span class="sr-only">${t(`attention.${attention}`)}, ${t('sidebar.lineCount', { count: chapter.lines })}</span></span>
      </a>
    </li>`;
  };

  return html`<nav class="sidebar" aria-label="${t('sidebar.chapters')}">
  <div class="brand">
    <a href="/">PullSo</a>
    ${tour.status !== 'ready'
      ? html`<span class="live" title="${t('sidebar.writing.hint')}">${t('sidebar.writing', { done: Object.keys(tour.narrations).length, total: main.length })}</span>`
      : html`<span class="done">${t('sidebar.ready')}</span>`}
  </div>

  <div class="bar" role="img" aria-label="${t('sidebar.budget')}">
    <span class="careful" style="${width(sums.careful)}" title="${t('sidebar.careful.hint', { count: sums.careful })}"></span>
    <span class="normal" style="${width(sums.normal)}" title="${t('sidebar.read.hint', { count: sums.normal })}"></span>
    <span class="skim" style="${width(sums.skim)}" title="${t('sidebar.skim.hint', { count: sums.skim })}"></span>
    <span class="folded" style="${width(sums.folded)}" title="${t('sidebar.folded.hint', { count: sums.folded })}"></span>
  </div>
  <div class="legend">
    <span><i class="dot attention-careful"></i>${t('sidebar.careful', { count: fmt(sums.careful) })}</span>
    <span><i class="dot attention-normal"></i>${t('sidebar.read', { count: fmt(sums.normal) })}</span>
    <span><i class="dot attention-skim"></i>${t('sidebar.skim', { count: fmt(sums.skim) })}</span>
    <span><i class="dot attention-folded"></i>${t('sidebar.folded', { count: fmt(sums.folded) })}</span>
  </div>

  <p class="progress">${t('sidebar.progress', { done: reviewed.length, total: main.length, doneLines: fmt(reviewedLines), totalLines: fmt(totalLines) })}</p>

  <a class="item overview${selected === 'overview' ? ' active' : ''}" href="${links.base}"${current('overview')}>${t('sidebar.overview')}</a>
  <a class="item overview${selected === 'files' ? ' active' : ''}" href="${links.files}"${current('files')}>${t('sidebar.files')}</a>

  <p class="list-head" aria-hidden="true"><span>${t('sidebar.chapters')}</span><span>${t('sidebar.lines')}</span></p>
  <ol class="list">
    ${main.map((chapter, i) => item(chapter, i + 1))}
  </ol>

  ${folded.length
    ? html`<p class="section">${t('sidebar.foldedSection')}</p>
      <ol class="list">
        ${folded.map((chapter) => item(chapter, undefined))}
      </ol>`
    : empty}

  <a class="item overview${selected === 'summary' ? ' active' : ''}" href="${links.summary}"${current('summary')}>${t('sidebar.summary')}</a>

  <details class="keys" id="keys">
    <summary>${keys(t('sidebar.keys'))}</summary>
    <ul>
      ${SHORTCUTS.map((key) => html`<li>${keys(t(key))}</li>`)}
    </ul>
  </details>
</nav>`;
}
