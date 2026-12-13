// The tour's first page: what the PR is about, the attention budget, tests and checks.
import type { ChapterNarration, Point, Tour } from '../core/types.ts';
import type { ChapterShape } from '../core/parts.ts';
import { mapWorthDrawing, testCoverage } from '../core/visuals.ts';
import { empty, html, langAttr, rich } from './html.ts';
import type { TourLinks } from './layout.ts';
import { capabilitySummary } from './capabilities.ts';
import { dependencySummary } from './packages.ts';
import { schemaSummary } from './schema.ts';
import { attentionOf, mainChapters, type ReviewState } from './sidebar.ts';
import { overviewApi, symbolsOf } from './symbols.ts';
import { chapterHeading, type Texts } from './texts.ts';
import { coverageTable, structureFigure } from './visual.ts';

/** Narrated points, each followed by links to the hunks it cites and, folded, how it works. */
/** Marks what is new since the previous tour's commit: which items of a list, and that commit. */
export interface Fresh {
  items: readonly number[];
  commit: string;
}

/** The short commit of the tour this one corrected, when it has one. */
export function previousCommit(tour: Tour): string | undefined {
  return tour.previous?.headSha.slice(0, 7);
}

/** Whether a chapter's narration is all new since the previous tour, has new parts, or neither. */
export function newsOf(narration: ChapterNarration | undefined): 'chapter' | 'updated' | undefined {
  const news = narration?.news;
  if (!news) return undefined;
  if (news.chapter) return 'chapter';
  return news.summary || news.visual || news.points.length || news.reviewFocus.length || news.tests.length ? 'updated' : undefined;
}

/** The "New" mark on a sentence or entry written since the previous tour. */
export function newBadge(texts: Texts, commit: string) {
  return html`<span class="news-badge" title="${texts.t('news.since', { commit })}">${texts.t('news.badge')}</span>`;
}

export function points(texts: Texts, links: TourLinks, list: Point[], lang: string | undefined, fresh?: Fresh) {
  return html`<ul class="points"${langAttr(lang)}>
    ${list.map(
      (point, i) => html`<li>
        <span class="text">${fresh?.items.includes(i) ? html`${newBadge(texts, fresh.commit)} ` : empty}${rich(point.text)}</span>
        ${point.quote ? html`<code class="quote">${point.quote}</code>` : empty}
        <span class="cites">${point.cites.map((cite) => html`<a class="chip" href="${links.hunk(cite)}" title="${texts.t('chapter.jumpToHunk', { id: cite })}">${cite}</a>`)}</span>
        ${point.detail ? html`<details class="detail"><summary>${texts.t('point.detail')}</summary><p>${rich(point.detail)}</p></details>` : empty}
      </li>`,
    )}
  </ul>`;
}

/** The tour's first page. `shape` is how the chapters connect, when the server worked it out. */
export function overview(texts: Texts, links: TourLinks, tour: Tour, review: ReviewState, shape?: ChapterShape) {
  const { t, fmt } = texts;
  const s = tour.stats;
  const narrative = tour.overview;
  const narratable = tour.chapters.filter((c) => c.kind !== 'noise' && c.kind !== 'mechanical').length;
  const covered = new Set(tour.chapters.flatMap((c) => c.hunkIds)).size;
  const coverage = testCoverage(tour);
  const state = t(`pr.${tour.pr.state}`);
  const tests = tour.tests ?? [];
  const count = (status: string) => tests.filter((test) => test.status === status).length;
  const warned = tests.filter((test) => test.warnings.length);
  const filesById = new Map(tour.files.map((f) => [f.id, f]));
  const firstHunk = (fileId: string) => tour.hunks.find((h) => h.fileId === fileId)?.id;
  const untested = (tour.untested ?? []).map((id) => ({ path: filesById.get(id)?.path ?? id, hunk: firstHunk(id) }));
  // Old tours were built before PullSo looked for tests.
  const analysed = tour.tests !== undefined || tour.untested !== undefined || s.testLines !== undefined;
  const chip = (hunkId: string | undefined, label: string) => (hunkId ? html`<a class="chip" href="${links.hunk(hunkId)}">${label}</a>` : empty);
  const first = tour.chapters[0];
  const main = mainChapters(tour);
  const careful = main.filter((c) => attentionOf(tour, c) === 'careful');
  // Files the reader had marked whose content new commits changed, and that are not marked again.
  const changed = tour.files.filter((f) => review.marks.changed.has(f.path) && f.hunkIds.some((id) => !review.marks.hunks.has(id)));
  const codeFiles = tour.files.filter((f) => !f.binary && (f.category === 'code' || f.category === 'test' || f.syntax));
  const parsed = codeFiles.filter((f) => f.syntax).length;
  // Chapters whose explanation says something new since the previous tour of the PR.
  const commit = previousCommit(tour);
  const updated = main.flatMap((chapter) => {
    const kind = newsOf(tour.narrations[chapter.id]);
    return kind ? [{ chapter, kind }] : [];
  });

  return html`<article class="overview">
  <header>
    <div class="eyebrow">
      <a href="${tour.pr.url}" target="_blank" rel="noopener">${tour.pr.owner}/${tour.pr.repo}#${tour.pr.number}</a>
      <span>${t('overview.by', { author: tour.pr.author })}</span>
      <span>${tour.pr.headRef} → ${tour.pr.baseRef}</span>
      <span>${tour.pr.draft ? t('overview.draft', { state }) : state}</span>
      ${tour.language ? html`<span>${t('overview.narratedIn', { language: texts.languageName(tour.language) })}</span>` : empty}
    </div>
    <h1>${tour.pr.title}</h1>
  </header>

  ${commit && updated.length
    ? html`<section class="changed-since news-since">
        <p>${rich(t('overview.news', { count: updated.length, commit }))}</p>
        <ul>
          ${updated.map(
            ({ chapter, kind }) => html`<li>
              <a class="chip" href="${links.chapter(chapter.id)}">${chapter.id}</a>
              <span${langAttr(tour.language)}>${chapterHeading(tour, chapter, texts).main}</span>
              <span class="muted">${t(kind === 'chapter' ? 'news.chapter' : 'news.updated', { commit })}</span>
            </li>`,
          )}
        </ul>
      </section>`
    : empty}

  ${changed.length
    ? html`<section class="changed-since">
        <p>${t('overview.changed', { count: changed.length })}</p>
        <ul>
          ${changed.slice(0, 20).map((file) => {
            const hunk = file.hunkIds.find((id) => !review.marks.hunks.has(id));
            return html`<li>${chip(hunk, (hunk && links.chapterOf(hunk)) || '')}<code>${file.path}</code></li>`;
          })}
          ${changed.length > 20 ? html`<li class="muted">+${changed.length - 20}</li>` : empty}
        </ul>
      </section>`
    : empty}

  <section class="budget" aria-label="${t('overview.budget')}">
    <p class="headline">${rich(t('overview.headline', { changed: fmt(s.changedLines), review: fmt(s.reviewLines), risk: fmt(s.riskLines) }))}</p>
    <p class="muted">${t('overview.folded', { noise: s.noiseLines, mechanical: s.mechanicalLines })}</p>
    ${s.testLines ? html`<p class="muted">${t('overview.testShare', { tests: fmt(s.testLines) })}</p>` : empty}
  </section>

  ${main.length
    ? html`<section class="careful">
        <h2>${t('overview.careful')}</h2>
        ${careful.length
          ? html`<ol class="chapter-list">
              ${careful.map((chapter) => {
                const narrated = Boolean(tour.narrations[chapter.id]);
                return html`<li>
                  <a href="${links.chapter(chapter.id)}">
                    <span class="dot attention-careful" aria-hidden="true"></span>
                    <span class="num">${main.indexOf(chapter) + 1}</span>
                    <span${langAttr(narrated ? tour.language : undefined)}>${chapterHeading(tour, chapter, texts).main}</span>
                    <span class="lines">${t('sidebar.lineCount', { count: chapter.lines })}</span>
                  </a>
                </li>`;
              })}
            </ol>`
          : html`<p class="muted">${t('overview.careful.none')}</p>`}
      </section>`
    : empty}

  ${overviewApi(texts, links, symbolsOf(tour))}

  ${narrative
    ? html`<section>
        <h2>${t('overview.intent')}</h2>
        <p${langAttr(tour.language)}>${rich(narrative.intent)}</p>
      </section>
      <section>
        <h2>${t('overview.behavior')}</h2>
        ${points(texts, links, narrative.behaviorChanges, tour.language)}
      </section>
      ${narrative.mayBreak.length
        ? html`<section class="focus">
            <h2>${t('overview.mayBreak')}</h2>
            ${points(texts, links, narrative.mayBreak, tour.language)}
          </section>`
        : empty}
      <section>
        <h2>${t('overview.notVerified')}</h2>
        <ul${langAttr(tour.language)}>${narrative.notVerified.map((item) => html`<li>${rich(item)}</li>`)}</ul>
      </section>`
    : html`<section class="pending">
        <p>${t('overview.pending', { done: Object.keys(tour.narrations).length, total: narratable })}</p>
      </section>`}

  ${shape && mapWorthDrawing(shape.map) ? structureFigure(texts, links, tour, shape) : empty}

  ${analysed
    ? html`<section class="tests">
        <h2>${t('overview.tests')}</h2>
        ${tests.length
          ? html`<p>${t('overview.tests.counts', { added: count('added'), changed: count('changed'), removed: count('removed') })}</p>
            ${warned.length
              ? html`<p>${t('overview.tests.warnings', { count: warned.length })}</p>
                <ul class="warned">
                  ${warned.slice(0, 10).map(
                    (test) => html`<li>
                      ${chip(test.hunkIds[0], links.chapterOf(test.hunkIds[0]!) ?? test.id)}
                      <code>${test.name}</code>
                      <span class="muted">${test.warnings.map((w) => t(`test.warning.${w.kind}`)).join(' · ')}</span>
                    </li>`,
                  )}
                  ${warned.length > 10 ? html`<li class="muted">+${warned.length - 10}</li>` : empty}
                </ul>`
              : empty}
            ${coverage.length > 1 ? coverageTable(texts, links, tour, coverage) : empty}
            ${untested.length
              ? html`<p>${t('overview.tests.untested')}</p>
                <ul class="untested">
                  ${untested.slice(0, 12).map(
                    (file) => html`<li>${chip(file.hunk, (file.hunk && links.chapterOf(file.hunk)) || file.hunk || '')}<code>${file.path}</code></li>`,
                  )}
                  ${untested.length > 12 ? html`<li class="muted">+${untested.length - 12}</li>` : empty}
                </ul>`
              : html`<p>${t('overview.tests.allMentioned')}</p>`}
            <p class="muted">${t('overview.tests.caveat')}</p>`
          : html`<p class="muted">${t('overview.tests.none')}</p>`}
      </section>`
    : empty}

  ${tour.dependencies?.length
    ? html`<section class="packages">
        <h2>${t('overview.dependencies')}</h2>
        <ul>
          ${tour.dependencies.map((report) => {
            const hunk = firstHunk(report.fileId);
            const chapter = hunk ? links.chapterOf(hunk) : undefined;
            const risky = report.changes.filter((c) => c.installScript || c.source).length;
            return html`<li>
              ${chapter ? html`<a href="${links.chapter(chapter)}#file-${report.fileId}"><code>${report.path}</code></a>` : html`<code>${report.path}</code>`}
              <span>${report.error ? t('deps.error', { message: report.error }) : dependencySummary(texts, report)}</span>
              ${risky ? html`<span class="deps-risky">${t('deps.risky', { count: risky })}</span>` : empty}
            </li>`;
          })}
        </ul>
      </section>`
    : empty}

  ${tour.schemas?.length
    ? html`<section class="packages schemas">
        <h2>${t('overview.schemas')}</h2>
        <ul>
          ${tour.schemas.map((report) => {
            const hunk = firstHunk(report.fileId);
            const chapter = hunk ? links.chapterOf(hunk) : undefined;
            const risky = report.changes.filter((c) => c.risk).length;
            return html`<li>
              ${chapter ? html`<a href="${links.chapter(chapter)}#file-${report.fileId}"><code>${report.path}</code></a>` : html`<code>${report.path}</code>`}
              <span>${report.error ? t('schema.error', { message: report.error }) : schemaSummary(texts, report)}</span>
              ${risky ? html`<span class="deps-risky">${t('schema.risky', { count: risky })}</span>` : empty}
            </li>`;
          })}
        </ul>
      </section>`
    : empty}

  ${tour.capabilities?.length
    ? html`<section class="packages capabilities">
        <h2>${t('overview.capabilities')}</h2>
        <ul>
          ${tour.capabilities.map((report) => {
            const hunk = firstHunk(report.fileId);
            const chapter = hunk ? links.chapterOf(hunk) : undefined;
            const risky = report.changes.filter((c) => c.risk).length;
            return html`<li>
              ${chapter ? html`<a href="${links.chapter(chapter)}#file-${report.fileId}"><code>${report.path}</code></a>` : html`<code>${report.path}</code>`}
              <span>${report.error ? t('cap.error', { message: report.error }) : capabilitySummary(texts, report)}</span>
              ${risky ? html`<span class="deps-risky">${t('cap.risky', { count: risky })}</span>` : empty}
            </li>`;
          })}
        </ul>
      </section>`
    : empty}

  <section>
    <h2>${t('overview.description')}</h2>
    ${tour.pr.body.trim()
      ? html`<details>
          <summary>${t('overview.description.hint')}</summary>
          <pre class="body">${tour.pr.body}</pre>
        </details>`
      : html`<p class="muted">${t('overview.description.empty')}</p>`}
  </section>

  <section class="checks">
    <h2>${t('overview.checks')}</h2>
    <ul>
      <li>${covered === tour.hunks.length
        ? t('overview.check.coverage', { hunks: fmt(tour.hunks.length), chapters: tour.chapters.length })
        : t('overview.check.coverageMismatch', { hunks: fmt(tour.hunks.length), covered: fmt(covered) })}</li>
      <li>${rich(t('overview.check.citations'))}</li>
      <li>${t('overview.check.noise')}</li>
      <li>${t('overview.check.moved')}</li>
      ${analysed ? html`<li>${t('overview.check.tests')}</li><li>${rich(t('overview.check.comments'))}</li>` : empty}
      ${parsed ? html`<li>${t('overview.check.syntax', { parsed, total: codeFiles.length })}</li>` : empty}
      <li>${t('overview.check.limits')}</li>
    </ul>
  </section>

  ${first ? html`<footer class="actions"><a class="button primary" href="${links.chapter(first.id)}">${t('overview.start')} <kbd>j</kbd></a></footer>` : empty}
</article>`;
}
