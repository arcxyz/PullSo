// Whole pages: the home page with recent tours, and a tour page (overview or chapter).
import type { TourSummary } from '../core/store.ts';
import type { Tour } from '../core/types.ts';
import type { ChapterShape } from '../core/parts.ts';
import { chapterView, type ChapterData } from './chapter.ts';
import { filesView } from './files.ts';
import { empty, html, rich, type Html } from './html.ts';
import { messagePage, page, tourLinks, type PageContext } from './layout.ts';
import { overview } from './overview.ts';
import { mainChapters, nextUnreviewed, sidebar, type ReviewState } from './sidebar.ts';
import { summaryView } from './summary.ts';
import { chapterTitle } from './texts.ts';

export function homePage(ctx: PageContext, tours: TourSummary[]): Html {
  const { t, date } = ctx.texts;
  const href = (prKey: string) => {
    const [owner, repo, number] = prKey.split('/');
    return `/${owner}/${repo}/pull/${number}`;
  };
  return page(ctx, {
    title: 'PullSo',
    body: html`<div id="shell">
      <main class="home" id="content">
        <h1>PullSo</h1>
        <p class="lead">${rich(t('app.tagline'))}</p>
        ${tours.length
          ? html`<h2>${t('home.recent')}</h2>
            <ul class="tours">
              ${tours.map(
                (tour) => html`<li>
                  <a href="${href(tour.prKey)}">
                    <span class="title">${tour.title}</span>
                    <span class="meta">${tour.prKey.replace(/\/(\d+)$/, '#$1')} · ${t(`status.${tour.status}`)} · ${date(tour.updatedAt)}</span>
                  </a>
                </li>`,
              )}
            </ul>`
          : html`<p class="muted">${t('home.empty')}</p>`}
      </main>
    </div>`,
  });
}

/** A PR with no tour yet. It refreshes itself when Claude prepares one. */
export function missingTourPage(ctx: PageContext, events: string, prUrl: string): Html {
  const { t } = ctx.texts;
  return messagePage(ctx, {
    title: t('tour.missing.title'),
    heading: t('tour.missing.title'),
    live: events,
    body: html`<p class="muted">${rich(t('tour.missing.body', { url: prUrl }))}</p>
      <p><a href="/">${t('tour.missing.home')}</a></p>`,
  });
}

/** What a tour page shows beside the chapter list. */
export type TourView =
  | { kind: 'overview'; shape?: ChapterShape }
  | { kind: 'summary' }
  | { kind: 'files'; query: string }
  | { kind: 'chapter'; data: Omit<ChapterData, 'tour' | 'state' | 'position' | 'proseCss'> };

/**
 * The overview, one chapter, or the closing summary of a tour, with the chapter list beside
 * it. `j`/`k` follow the prev/next links in the head, `u` the shell's data-unreviewed link.
 */
export function tourPage(
  ctx: PageContext,
  tour: Tour,
  state: ReviewState,
  view: TourView,
  /** The page's live-update stream (see the server's /events route). */
  live: string,
): Html {
  const chapter = view.kind === 'chapter' ? view.data.chapter : undefined;
  const selected = chapter?.id ?? view.kind;
  const links = tourLinks(tour, chapter?.id);
  const order = ['overview', ...tour.chapters.map((c) => c.id), 'summary'];
  const at = order.indexOf(selected);
  const href = (id: string | undefined) => (id === 'overview' ? links.base : id === 'summary' ? links.summary : id ? links.chapter(id) : undefined);
  const prev = href(order[at - 1]);
  const next = href(order[at + 1]);
  const unreviewed = nextUnreviewed(tour, state.progress, chapter?.id);
  const unreviewedHref = unreviewed ? links.chapter(unreviewed.id) : links.summary;
  const main = mainChapters(tour);

  const content =
    view.kind === 'chapter'
      ? chapterView(ctx.texts, links, {
          ...view.data,
          tour,
          state,
          proseCss: ctx.assets.prose,
          position: {
            ...(main.includes(view.data.chapter) ? { n: main.indexOf(view.data.chapter) + 1 } : {}),
            total: main.length,
            ...(prev ? { prev } : {}),
            ...(next ? { next } : {}),
            nextUnreviewed: unreviewedHref,
          },
        })
      : view.kind === 'summary'
        ? summaryView(ctx.texts, links, tour, state)
        : view.kind === 'files'
          ? filesView(ctx.texts, links, tour, state, view.query)
          : overview(ctx.texts, links, tour, state, view.shape);

  const title = chapter
    ? `${chapterTitle(tour, chapter, ctx.texts)} · ${chapter.id}`
    : view.kind === 'summary'
      ? `${ctx.texts.t('summary.title')} · ${tour.pr.title}`
      : view.kind === 'files'
        ? `${ctx.texts.t('files.title')} · ${tour.pr.title}`
        : tour.pr.title;
  return page(ctx, {
    // The chapter's own title first, so several open tabs can be told apart.
    title: `${title} · PullSo`,
    live,
    view: links.view,
    head: html`${prev ? html`<link rel="prev" href="${prev}" />` : empty}${next ? html`<link rel="next" href="${next}" />` : empty}`,
    body: html`<div id="shell" class="layout" data-unreviewed="${unreviewedHref}"${chapter ? html` data-chapter="${chapter.id}"` : empty}>
      <aside>${sidebar(ctx.texts, links, tour, state, selected)}</aside>
      <main id="content">
        <div class="content">${content}</div>
      </main>
    </div>`,
  });
}
