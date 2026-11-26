// The last page of a tour: what is left to review, and everything the narration asked the
// reader to look at closely, gathered from every chapter before they leave their review.
import type { Tour } from '../core/types.ts';
import { empty, html, langAttr, rich } from './html.ts';
import type { TourLinks } from './layout.ts';
import { points } from './overview.ts';
import { attentionOf, mainChapters, type ReviewState } from './sidebar.ts';
import { chapterHeading, type Texts } from './texts.ts';

export function summaryView(texts: Texts, links: TourLinks, tour: Tour, state: ReviewState) {
  const { t } = texts;
  const main = mainChapters(tour);
  const left = main.filter((c) => !state.progress[c.id]);
  const focus = main.filter((c) => tour.narrations[c.id]?.reviewFocus.length);
  const narrative = tour.overview;
  const notes = tour.hunks.flatMap((hunk) => {
    const note = state.notes.byHunk.get(hunk.id);
    return note ? [{ hunk, note }] : [];
  });
  const name = (chapter: (typeof main)[number]) => {
    const heading = chapterHeading(tour, chapter, texts);
    return html`<span${langAttr(tour.narrations[chapter.id] ? tour.language : undefined)}>${heading.main}</span>`;
  };

  return html`<article class="summary-page">
  <header>
    <div class="eyebrow">
      <a href="${tour.pr.url}" target="_blank" rel="noopener">${tour.pr.owner}/${tour.pr.repo}#${tour.pr.number}</a>
    </div>
    <h1>${t('summary.title')}</h1>
    <p class="lead">${left.length ? t('summary.progress', { done: main.length - left.length, total: main.length }) : t('summary.allDone')}</p>
    ${tour.status !== 'ready' ? html`<p class="pending">${t('summary.pending')}</p>` : empty}
  </header>

  ${left.length
    ? html`<section>
        <h2>${t('summary.left')}</h2>
        <ol class="chapter-list">
          ${left.map((chapter) => {
            const attention = attentionOf(tour, chapter);
            return html`<li>
              <a href="${links.chapter(chapter.id)}">
                <span class="dot attention-${attention}" aria-hidden="true"></span>
                <span class="num">${main.indexOf(chapter) + 1}</span>
                ${name(chapter)}
                <span class="lines">${t(`attention.${attention}`)} · ${t('sidebar.lineCount', { count: chapter.lines })}</span>
              </a>
            </li>`;
          })}
        </ol>
      </section>`
    : empty}

  <section class="focus">
    <h2>${t('summary.focus')}</h2>
    ${focus.length
      ? focus.map(
          (chapter) => html`<h3><a href="${links.chapter(chapter.id)}"><span class="num">${main.indexOf(chapter) + 1}</span> ${name(chapter)}</a></h3>
            ${points(texts, links, tour.narrations[chapter.id]!.reviewFocus, tour.language)}`,
        )
      : html`<p class="muted">${t('summary.focus.none')}</p>`}
  </section>

  ${narrative?.mayBreak.length
    ? html`<section>
        <h2>${t('overview.mayBreak')}</h2>
        ${points(texts, links, narrative.mayBreak, tour.language)}
      </section>`
    : empty}
  ${narrative?.notVerified.length
    ? html`<section>
        <h2>${t('overview.notVerified')}</h2>
        <ul${langAttr(tour.language)}>${narrative.notVerified.map((item) => html`<li>${rich(item)}</li>`)}</ul>
      </section>`
    : empty}

  ${notes.length || state.notes.stale.length
    ? html`<section class="notes">
        <h2>${t('summary.notes')}</h2>
        <p class="muted">${t('summary.notes.hint')}</p>
        <ul class="note-list">
          ${notes.map(
            ({ hunk, note }) => html`<li>
              <a class="chip" href="${links.hunk(hunk.id)}">${hunk.id}</a>
              <code>${hunk.path}</code>
              <p>${note.text}</p>
            </li>`,
          )}
        </ul>
        ${state.notes.stale.length
          ? html`<h3>${t('summary.notes.stale')}</h3>
            <ul class="note-list">
              ${state.notes.stale.map(
                (note) => html`<li>
                  <code>${note.path}</code>
                  <p>${note.text}</p>
                </li>`,
              )}
            </ul>`
          : empty}
      </section>`
    : empty}

  <footer class="actions">
    <a class="button primary" href="${tour.pr.url}/files" target="_blank" rel="noopener">${t('summary.github')}</a>
    <a class="button" href="${links.base}">${t('summary.back')}</a>
  </footer>
</article>`;
}
