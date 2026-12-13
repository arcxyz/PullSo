// One chapter: Claude's explanation, the facts PullSo found, the test cards and the diff.
import { createHash } from 'node:crypto';
import { foldPatchLines, hunkPatch, nearestShown, type WidenedHunk } from '../core/patch.ts';
import type { Marks } from '../core/store.ts';
import type { Chapter, FileChange, Flag, HunkMeta, TestCase, TestNarration, TestWarningKind, Tour, TourSymbol } from '../core/types.ts';
import type { Label, UiKey } from '../core/ui-strings.ts';
import { signatureChanges } from '../core/visuals.ts';
import { noteSlot, renderPatch, revealInvisible, type NoteAnchor } from './diff.ts';
import { empty, html, inPlace, langAttr, raw, rich, type Html } from './html.ts';
import type { TourLinks } from './layout.ts';
import { newBadge, newsOf, points, previousCommit } from './overview.ts';
import { capabilityCard } from './capabilities.ts';
import { dependencyCard } from './packages.ts';
import { schemaCard } from './schema.ts';
import { isMarkdownPath } from './prose.ts';
import { attentionOf, type ReviewState } from './sidebar.ts';
import { chapterHeading, type Texts } from './texts.ts';
import { buildsOnLine, chapterOutline, hunkSummary, hunkUsedBy, hunkUses, lineRange, symbolsOf, unparsedApi } from './symbols.ts';

/** Research prototype: where "uses / used by" goes (box, footer or definition). */
import { chapterVisual } from './visual.ts';

/** Reader preferences, remembered in the store for every tour. */
export interface Prefs {
  testsFirst: boolean;
  hideComments: boolean;
  /** Old and new code side by side instead of one column. */
  split: boolean;
  /** Markdown files rendered as documents, with the change marked, instead of as source. */
  renderDocs: boolean;
}

/** Image files PullSo shows before and after, by extension, with the type it serves them as. */
export const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
  ['svg', 'image/svg+xml'],
]);

export const isImagePath = (path: string) => IMAGE_TYPES.has(/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '');

/** Unchanged lines each "More context" click adds above and below a hunk, and the most a hunk gets. */
export const CONTEXT_STEP = 20;
export const CONTEXT_MAX = 400;

/** Reads `more=H12:40,H13:20` from a chapter URL: how many extra lines each hunk shows. */
export function parseMore(value: string | undefined): Map<string, number> {
  const more = new Map<string, number>();
  for (const part of (value ?? '').split(',')) {
    const match = /^(H\d+):(\d+)$/.exec(part);
    if (match) more.set(match[1]!, Math.min(CONTEXT_MAX, Number(match[2])));
  }
  return more;
}

/** Most changed lines one page shows; the rest of a bigger chapter is listed as not loaded. */
export const MAX_DIFF_LINES = 20_000;

const hunkSize = (hunk: HunkMeta) => hunk.additions + hunk.deletions + Math.max(hunk.oldLines, hunk.newLines);

/** Whether every hunk of a file in this chapter is marked, so the file shows folded as seen. */
export const fileSeen = (hunks: readonly HunkMeta[], marks: Marks) => hunks.length > 0 && hunks.every((h) => marks.hunks.has(h.id));

/**
 * The hunks a chapter page shows: every hunk except those of files marked seen, or for a
 * folded chapter (generated files, lockfiles…) only those of the files the reader opened,
 * within MAX_DIFF_LINES.
 */
export function hunksToShow(tour: Tour, chapter: Chapter, open: ReadonlySet<string>, marks?: Marks): { ids: string[]; missing: number } {
  const hunks = chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)).filter((h) => h !== undefined);
  const seen = new Set<string>();
  if (marks && chapter.kind !== 'noise') {
    for (const fileId of new Set(hunks.map((h) => h.fileId))) if (fileSeen(hunks.filter((h) => h.fileId === fileId), marks)) seen.add(fileId);
  }
  const wanted = chapter.kind === 'noise' ? hunks.filter((h) => open.has(h.fileId)) : hunks.filter((h) => !seen.has(h.fileId) || open.has(h.fileId));
  const ids: string[] = [];
  let total = 0;
  for (const hunk of wanted) {
    if (ids.length && total + hunkSize(hunk) > MAX_DIFF_LINES) break;
    ids.push(hunk.id);
    total += hunkSize(hunk);
  }
  return { ids, missing: wanted.length - ids.length };
}

/** Where a chapter sits in the tour, for the bar above it. */
export interface Position {
  /** 1-based among the chapters to review; absent for a folded chapter. */
  n?: number;
  total: number;
  prev?: string;
  next?: string;
  /** Where "next not reviewed" leads: a chapter, or the summary when every chapter is done. */
  nextUnreviewed: string;
}

export interface ChapterData {
  tour: Tour;
  chapter: Chapter;
  state: ReviewState;
  position: Position;
  /** Diff lines of the hunks to show (see hunksToShow), by hunk id. */
  lines: Map<string, string[]>;
  missing: number;
  prefs: Prefs;
  /** Files of a folded chapter that the reader opened. */
  open: ReadonlySet<string>;
  /** This page's path and query, where the forms come back to. */
  url: string;
  /** Extra unchanged lines asked for around hunks, and the hunks widened with them. */
  more: ReadonlyMap<string, number>;
  widened: ReadonlyMap<string, WidenedHunk>;
  /** Whether the server can read files at the PR's head, which "More context" needs. */
  canWiden: boolean;
  /** Markdown hunks rendered as documents (HTML from views/prose.ts), by hunk id. */
  docs: ReadonlyMap<string, string>;
  /** The stylesheet for inside a rendered document. */
  proseCss: string;
  /** Whether the server can read images at the PR's base and head. */
  canShowImages: boolean;
}

interface Group {
  file: FileChange;
  hunks: HunkMeta[];
}

const WARN: ReadonlySet<TestWarningKind> = new Set(['focused', 'skipped', 'expectation-changed', 'no-assertions']);

const baseName = (path: string) => path.split('/').at(-1) ?? path;

/** A fact's detail in words: file names instead of whole paths (the path stays as a tooltip). */
function factDetail(texts: Texts, flag: Flag): { text: string; code: boolean; title?: string } {
  if (!flag.note) return { text: flag.detail, code: true };
  const path = flag.note.params?.path;
  if (typeof path !== 'string') return { text: texts.tl(flag.note), code: false };
  const note: Label = { ...flag.note, params: { ...flag.note.params, path: baseName(path) } };
  return { text: texts.tl(note), code: false, title: path };
}
const FOLDED_CATEGORIES = new Set(['generated', 'lockfile', 'vendored', 'binary']);
const lineCount = (groups: Group[]) => groups.reduce((n, g) => n + g.hunks.reduce((m, h) => m + h.additions + h.deletions, 0), 0);

export function chapterView(texts: Texts, links: TourLinks, data: ChapterData): Html {
  const { t, tl, fmt } = texts;
  const { tour, chapter, prefs } = data;
  const narration = tour.narrations[chapter.id];
  const folded = chapter.kind === 'noise';
  const filesById = new Map(tour.files.map((f) => [f.id, f]));
  const hunks = chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)).filter((h) => h !== undefined);

  const groups: Group[] = [];
  for (const hunk of hunks) {
    const last = groups.at(-1);
    if (last && last.file.id === hunk.fileId) last.hunks.push(hunk);
    else groups.push({ file: filesById.get(hunk.fileId)!, hunks: [hunk] });
  }
  const codeGroups = groups.filter((g) => g.file.category !== 'test');
  const testGroups = groups.filter((g) => g.file.category === 'test');
  const testLines = lineCount(testGroups);
  const commentLines = hunks.reduce((n, h) => n + (h.comments?.length ?? 0), 0);

  // Tests start in the chapter that holds their first hunk.
  const ids = new Set(chapter.hunkIds);
  const tests = (tour.tests ?? []).filter((test) => ids.has(test.hunkIds[0]!));
  const testNotes = new Map((narration?.tests ?? []).map((n) => [n.test, n]));
  // What the narration says that the previous tour of the PR did not.
  const commit = previousCommit(tour);
  const news = commit ? newsOf(narration) : undefined;
  const fresh = news === 'updated' && commit ? narration?.news : undefined;
  const badge = (on: boolean | undefined) => (on && commit ? html`${newBadge(texts, commit)} ` : empty);

  const sections = (prefs.testsFirst ? [['tests', testGroups] as const, ['code', codeGroups] as const] : [['code', codeGroups] as const, ['tests', testGroups] as const]).filter(
    ([, list]) => list.length,
  );

  type Fact = { label: string; details: Map<string, ReturnType<typeof factDetail>>; hunks: string[] };
  const facts = new Map<string, Fact>();
  for (const hunk of hunks) {
    for (const flag of hunk.flags) {
      // The outline lists the API changes of parsed code, with their declarations.
      if (flag.kind === 'api-change' && hunk.symbols) continue;
      const entry: Fact = facts.get(flag.kind) ?? { label: t(`flag.${flag.kind}`), details: new Map(), hunks: [] };
      const detail = factDetail(texts, flag);
      entry.details.set(detail.text, detail);
      if (!entry.hunks.includes(hunk.id)) entry.hunks.push(hunk.id);
      facts.set(flag.kind, entry);
    }
  }

  // A file split across chapters links to the parts just before and after this one, in the
  // order of the file (chapters can come in another order).
  const chapterOfHunk = new Map(tour.chapters.flatMap((c) => c.hunkIds.map((id) => [id, c] as const)));
  const parts = (file: FileChange) => {
    const sequence = file.hunkIds.map((id) => chapterOfHunk.get(id)).filter((c) => c !== undefined);
    const before = sequence[sequence.indexOf(chapter) - 1];
    const after = sequence[sequence.lastIndexOf(chapter) + 1];
    return { before, after: after === before ? undefined : after };
  };
  const hasDocs = groups.some((g) => !g.file.binary && isMarkdownPath(g.file.path));
  const reviewed = Boolean(data.state.progress[chapter.id]);
  const seenCount = groups.filter((g) => fileSeen(g.hunks, data.state.marks)).length;
  const heading = chapterHeading(tour, chapter, texts);
  const { position } = data;

  // Exported declarations this chapter changes in files read line by line, from the hunks on the page.
  const signatures = folded ? [] : hunks.filter((hunk) => !hunk.symbols).flatMap((hunk) => signatureChanges(hunk.id, data.lines.get(hunk.id) ?? []));
  const symbols = symbolsOf(tour);

  const attention = attentionOf(tour, chapter);
  const reason = chapter.why ? chapter.why.map((l) => tl(l)).join('; ') : chapter.reason;
  const settingsForm = (name: keyof Prefs, value: boolean, body: Html) =>
    html`<form method="post" action="/settings" hx-post="/settings" ${inPlace}>
      <input type="hidden" name="back" value="${data.url}" />
      <input type="hidden" name="${name}" value="${value ? '1' : '0'}" />
      ${body}
    </form>`;
  const reviewForm = (reviewed: boolean, next: boolean, body: Html, attributes: Html = empty) =>
    html`<form method="post" action="${links.chapter(chapter.id)}/reviewed"${attributes}>
      <input type="hidden" name="reviewed" value="${reviewed ? '1' : '0'}" />
      ${next ? html`<input type="hidden" name="next" value="1" />` : empty}
      ${body}
    </form>`;

  const nextButton = (id: string | undefined) =>
    reviewed
      ? html`<a class="button primary"${id ? html` id="${id}"` : empty} href="${position.nextUnreviewed}">${position.nextUnreviewed === links.summary ? t('sidebar.summary') : t('bar.nextUnreviewed')} <kbd>r</kbd></a>`
      : reviewForm(true, true, html`<button type="submit" class="primary"${id ? html` id="${id}"` : empty}>${id ? t('bar.markReviewed') : t('chapter.markReviewed')} <kbd>r</kbd></button>`);

  return html`<article class="chapter">
  <div class="chapter-bar">
    <span class="position">${position.n ? t('bar.position', { n: position.n, total: position.total }) : t('bar.folded')}</span>
    ${groups.length > 1 && !folded ? html`<span class="seen-count">${t('bar.filesSeen', { seen: seenCount, total: groups.length })}</span>` : empty}
    ${reviewed ? html`<span class="done">✓ ${t('bar.reviewed')}</span>` : empty}
    <div class="steps">
      ${position.prev ? html`<a class="button" href="${position.prev}" rel="prev" aria-label="${t('bar.previous')}"><span aria-hidden="true">←</span><span class="label">${t('bar.previous')}</span></a>` : empty}
      ${position.next ? html`<a class="button" href="${position.next}" rel="next" aria-label="${t('bar.next')}"><span class="label">${t('bar.next')}</span><span aria-hidden="true">→</span></a>` : empty}
      ${nextButton('reviewed-next')}
    </div>
  </div>

  <header>
    <div class="eyebrow">
      <span class="id">${chapter.id}</span>
      ${attention !== 'folded'
        ? html`<span class="attention" data-attention="${attention}"><span class="dot attention-${attention}" aria-hidden="true"></span>${t(`attention.${attention}`)}</span>`
        : empty}
      <span>${t('chapter.size', { lines: chapter.lines, files: groups.length })}</span>
      ${testLines && codeGroups.length ? html`<span>${t('chapter.testLines', { count: testLines })}</span>` : empty}
      ${news && commit ? html`<span class="news">${t(news === 'chapter' ? 'news.chapter' : 'news.updated', { commit })}</span>` : empty}
    </div>
    <h1${langAttr(narration ? tour.language : undefined)}>${heading.main}</h1>
    ${heading.full ? html`<p class="where">${heading.full}</p>` : empty}
    ${narration
      ? html`<p class="summary"${langAttr(tour.language)}>${badge(fresh?.summary)}${rich(narration.summary)}</p>`
      : chapter.kind !== 'noise' && chapter.kind !== 'mechanical'
        ? html`<p class="pending">${t('chapter.pending')}</p>`
        : empty}
    <p class="reason">${t('chapter.groupedBy', { reason })}</p>
  </header>

  ${folded ? empty : chapterOutline(texts, links, symbols, chapter)}

  ${folded ? empty : buildsOnLine(texts, links, symbols, chapter)}

  ${folded ? empty : unparsedApi(texts, links, chapter, signatures, symbols.list.length > 0)}

  ${facts.size
    ? html`<section class="facts">
        <h2>${t('chapter.facts')}</h2>
        <ul>
          ${[...facts.values()].map(
            (fact) => html`<li class="fact">
              <strong>${fact.label}</strong>
              ${[...fact.details.values()].slice(0, 2).map((detail) =>
                detail.code
                  ? html`<code class="detail">${detail.text}</code>`
                  : html`<span class="detail muted"${detail.title ? html` title="${detail.title}"` : empty}>${detail.text}</span>`,
              )}
              ${fact.hunks.slice(0, 6).map((id) => html`<a class="chip" href="${links.hunk(id)}">${id}</a>`)}
            </li>`,
          )}
        </ul>
      </section>`
    : empty}

  ${narration?.reviewFocus.length
    ? html`<section class="focus"><h2>${t('chapter.focus')}</h2>${points(texts, links, narration.reviewFocus, tour.language, fresh && commit ? { items: fresh.reviewFocus, commit } : undefined)}</section>`
    : empty}
  ${narration?.visual ? html`<div class="chapter-visual">${chapterVisual(texts, links, tour, chapter.id, narration.visual, badge(fresh?.visual))}</div>` : empty}
  ${narration?.points.length
    ? html`<section class="what"><h2>${t('chapter.points')}</h2>${points(texts, links, narration.points, tour.language, fresh && commit ? { items: fresh.points, commit } : undefined)}</section>`
    : empty}

  ${data.missing ? html`<p class="muted">${t('chapter.tooBig', { count: data.missing })}</p>` : empty}

  ${!folded
    ? html`<div class="toolbar">
        ${codeGroups.length && testGroups.length
          ? settingsForm('testsFirst', !prefs.testsFirst, html`<button type="submit" class="link">${prefs.testsFirst ? t('chapter.codeFirst') : t('chapter.testsFirst')}</button>`)
          : empty}
        ${commentLines
          ? settingsForm(
              'hideComments',
              !prefs.hideComments,
              html`<button type="submit" class="toggle" aria-pressed="${prefs.hideComments ? 'true' : 'false'}">${t('chapter.hideComments')} <span class="muted">(${fmt(commentLines)})</span></button>`,
            )
          : empty}
        ${settingsForm('split', !prefs.split, html`<button type="submit" class="toggle" aria-pressed="${prefs.split ? 'true' : 'false'}">${t('chapter.split')}</button>`)}
        ${hasDocs
          ? settingsForm('renderDocs', !prefs.renderDocs, html`<button type="submit" class="toggle" aria-pressed="${prefs.renderDocs ? 'true' : 'false'}">${t('chapter.renderDocs')}</button>`)
          : empty}
      </div>`
    : empty}

  ${sections.map(
    ([key, list]) => html`<section class="part">
      ${sections.length > 1 || key === 'tests'
        ? html`<h2 class="part-head">
            ${key === 'tests' ? t('chapter.tests') : t('chapter.code')}
            <span class="muted">${key === 'tests' ? t('chapter.testLines', { count: lineCount(list) }) : t('chapter.size', { lines: lineCount(list), files: list.length })}</span>
          </h2>`
        : empty}
      ${key === 'tests' && tests.length ? testTable(texts, links, tour, tests, testNotes, Boolean(narration), fresh && commit ? { ids: fresh.tests, commit } : undefined) : empty}
      <div class="files">${list.map((group) => fileBlock(texts, links, data, group, tests, testNotes, parts(group.file)))}</div>
    </section>`,
  )}

  <footer class="actions">
    ${nextButton(undefined)}
    ${reviewed
      ? reviewForm(false, false, html`<button type="submit">${t('chapter.markNotReviewed')}</button>`, html` hx-post="${links.chapter(chapter.id)}/reviewed" ${inPlace}`)
      : empty}
  </footer>
</article>`;
}

/** Rows of the test table shown before the rest fold away. */
const TESTS_SHOWN = 5;

/**
 * The chapter's tests as one table: what each verifies, the ones with a warning or a concern
 * first. The same words sit in the diff under each test's first line.
 */
function testTable(
  texts: Texts,
  links: TourLinks,
  tour: Tour,
  tests: TestCase[],
  notes: Map<string, TestNarration>,
  narrated: boolean,
  fresh?: { ids: readonly string[]; commit: string },
) {
  const { t } = texts;
  const flagged = (test: TestCase) => Boolean(notes.get(test.id)?.concern) || test.warnings.some((w) => WARN.has(w.kind));
  const ordered = [...tests.filter(flagged), ...tests.filter((test) => !flagged(test))];
  const shown = Math.max(TESTS_SHOWN, tests.filter(flagged).length);
  const row = (test: TestCase) => {
    const note = notes.get(test.id);
    return html`<tr class="test" id="test-${test.id}">
      <th scope="row">
        <a class="test-id" href="${links.hunk(test.hunkIds[0]!)}" title="${t('chapter.jumpToHunk', { id: test.hunkIds[0]! })}">${test.id}</a>
        <span class="test-status status-${test.status}">${t(`test.${test.status}`)}</span>
        <span class="test-name">${test.name}</span>
      </th>
      <td>
        ${note
          ? html`<span class="checks"${langAttr(tour.language)}>${fresh?.ids.includes(test.id) ? html`${newBadge(texts, fresh.commit)} ` : empty}${rich(note.checks)}</span>
            ${note.concern ? html`<p class="concern"${langAttr(tour.language)}><span class="concern-label">${t('test.concern')}</span> ${rich(note.concern)}</p>` : empty}`
          : test.status === 'removed'
            ? html`<span class="muted">${t('test.removedNote')}</span>`
            : !narrated
              ? html`<span class="pending">${t('test.pending')}</span>`
              : empty}
        ${test.warnings.length || !test.complete
          ? html`<span class="tags">
              ${test.warnings.map((w) => html`<span class="tag${WARN.has(w.kind) ? ' tag-warn' : ''}"${w.detail ? html` title="${w.detail}"` : empty}>${t(`test.warning.${w.kind}`)}</span>`)}
              ${test.complete ? empty : html`<span class="tag">${t('test.partial')}</span>`}
            </span>`
          : empty}
      </td>
    </tr>`;
  };
  const table = (rows: TestCase[], head: boolean) => html`<table class="test-table">
    <colgroup><col class="test-col" /><col /></colgroup>
    ${head ? html`<thead><tr><th scope="col">${t('test.table.test')}</th><th scope="col">${t('test.table.checks')}</th></tr></thead>` : empty}
    <tbody>${rows.map(row)}</tbody>
  </table>`;
  const rest = ordered.slice(shown);
  return html`<div class="tests">
    ${table(ordered.slice(0, shown), true)}
    ${rest.length
      ? html`<details class="more-tests" id="more-tests-${tests[0]!.id}">
          <summary>${t('test.table.more', { count: rest.length })}</summary>
          ${table(rest, false)}
        </details>`
      : empty}
  </div>`;
}

function fileBlock(
  texts: Texts,
  links: TourLinks,
  data: ChapterData,
  group: Group,
  tests: TestCase[],
  notes: Map<string, TestNarration>,
  parts: { before?: Chapter | undefined; after?: Chapter | undefined },
) {
  const { t, fmt } = texts;
  const { file } = group;
  const folded = data.chapter.kind === 'noise';
  const seen = !folded && fileSeen(group.hunks, data.state.marks);
  const open = folded || seen ? data.open.has(file.id) : true;
  const partLink = (chapter: Chapter, key: 'file.continues' | 'file.continuedFrom') =>
    html`<a class="file-part" href="${links.chapter(chapter.id)}#file-${file.id}">${key === 'file.continuedFrom' ? html`<span aria-hidden="true">← </span>` : empty}${t(key, {
      chapter: `${chapter.id} · ${chapterHeading(data.tour, chapter, texts).main}`,
    })}${key === 'file.continues' ? html`<span aria-hidden="true"> →</span>` : empty}</a>`;
  const status =
    file.status === 'added' ? t('file.added') : file.status === 'removed' ? t('file.removed') : file.status === 'renamed' ? t('file.renamedFrom', { path: file.oldPath ?? '' }) : '';
  const toggled = new Set(data.open);
  if (toggled.has(file.id)) toggled.delete(file.id);
  else toggled.add(file.id);
  const path = data.url.split('?')[0]!;
  const toggleHref = `${path}${toggled.size ? `?open=${[...toggled].join(',')}` : ''}#file-${file.id}`;
  const report = data.tour.dependencies?.find((r) => r.fileId === file.id);
  const schema = data.tour.schemas?.find((r) => r.fileId === file.id);
  const capabilities = data.tour.capabilities?.find((r) => r.fileId === file.id);
  // Once the tour parsed some files, say which code it only read line by line.
  const linesOnly = !folded && !file.syntax && !file.binary && (file.category === 'code' || file.category === 'test') && data.tour.files.some((f) => f.syntax);

  return html`<div class="file${seen ? ' seen' : ''}" id="file-${file.id}">
    <div class="file-head">
      <span class="path">${file.path}</span>
      ${status ? html`<span class="status">${status}</span>` : empty}
      ${linesOnly ? html`<span class="lines-only" title="${t('file.linesOnly.hint')}">${t('file.linesOnly')}</span>` : empty}
      ${!seen && !folded && data.state.marks.changed.has(file.path) ? html`<span class="tag tag-changed">${t('file.changed')}</span>` : empty}
      <span class="counts"><span class="add">+${fmt(group.hunks.reduce((n, h) => n + h.additions, 0))}</span> <span class="del">−${fmt(group.hunks.reduce((n, h) => n + h.deletions, 0))}</span></span>
      ${folded
        ? html`<span class="muted"${file.categoryReason ? html` title="${file.categoryReason}"` : empty}>${FOLDED_CATEGORIES.has(file.category) ? t(`file.category.${file.category}` as UiKey) : file.category}</span>
          <a class="link" href="${toggleHref}">${open ? t('chapter.hideDiff') : t('chapter.showDiff')}</a>
          <a class="link" href="${links.github(file.path)}" target="_blank" rel="noopener">${t('chapter.onGitHub')}</a>`
        : html`${seen ? html`<a class="link" href="${toggleHref}">${open ? t('chapter.hideDiff') : t('file.show')}</a>` : empty}
          <form method="post" action="${links.chapter(data.chapter.id)}/seen" hx-post="${links.chapter(data.chapter.id)}/seen" ${inPlace}>
            <input type="hidden" name="file" value="${file.id}" />
            <input type="hidden" name="seen" value="${seen ? '0' : '1'}" />
            <input type="hidden" name="back" value="${data.url}" />
            <button type="submit" class="toggle seen-toggle" aria-pressed="${seen ? 'true' : 'false'}" title="${t('file.seen.hint')}">${t('file.seen')}</button>
          </form>`}
    </div>
    ${report ? dependencyCard(texts, report) : empty}
    ${schema ? schemaCard(texts, schema) : empty}
    ${capabilities ? capabilityCard(texts, capabilities) : empty}
    ${parts.before && open ? html`<p class="file-parts">${partLink(parts.before, 'file.continuedFrom')}</p>` : empty}
    ${open && data.canShowImages && isImagePath(file.path) ? imageCompare(texts, links, file) : empty}
    ${open ? group.hunks.map((hunk) => hunkBlock(texts, links, data, file, hunk, tests, notes)) : empty}
    ${parts.after && open ? html`<p class="file-parts">${partLink(parts.after, 'file.continues')}</p>` : empty}
  </div>`;
}

/** A changed image before and after the PR (only one side for an added or deleted one). */
function imageCompare(texts: Texts, links: TourLinks, file: FileChange) {
  const { t } = texts;
  const side = (which: 'before' | 'after') => {
    const src = which === 'before' ? links.file('base', file.oldPath ?? file.path) : links.file('head', file.path);
    return html`<figure data-side="${which}">
      <img src="${src}" alt="${t(`image.alt.${which}`, { path: file.path })}" loading="lazy" />
      <figcaption>${t(`image.${which}`)}</figcaption>
    </figure>`;
  };
  return html`<div class="image-compare">
    ${file.status !== 'added' ? side('before') : empty}
    ${file.status !== 'removed' ? side('after') : empty}
  </div>`;
}

const keyOf = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 12);

/**
 * A Markdown hunk rendered as a document, in its own shadow root so the page's styles and
 * the document's never mix. The HTML comes from views/prose.ts, sanitized with GitHub's
 * rules; the id changes with it, so a page refresh keeps an unchanged document as it is.
 */
function proseBlock(data: ChapterData, hunk: HunkMeta, prose: string) {
  return html`<pullso-prose id="prose-${hunk.id}-${keyOf(prose)}"><template shadowrootmode="open"><link rel="stylesheet" href="${data.proseCss}" /><div class="prose">${raw(prose)}</div></template></pullso-prose>`;
}

/** The chapter URL with `extra` more context lines around one hunk, scrolled to it. */
function moreHref(data: ChapterData, hunkId: string): string {
  const url = new URL(data.url, 'http://localhost');
  const more = new Map(data.more);
  more.set(hunkId, (more.get(hunkId) ?? 0) + CONTEXT_STEP);
  url.searchParams.set('more', [...more].map(([id, n]) => `${id}:${n}`).join(','));
  return `${url.pathname}${url.search.replaceAll('%2C', ',').replaceAll('%3A', ':')}#hunk-${hunkId}`;
}

function hunkBlock(
  texts: Texts,
  links: TourLinks,
  data: ChapterData,
  file: FileChange,
  hunk: HunkMeta,
  tests: TestCase[],
  notes: Map<string, TestNarration>,
) {
  const { t, tl } = texts;
  const lines = data.lines.get(hunk.id);
  const widened = data.widened.get(hunk.id);
  const note = data.state.notes.byHunk.get(hunk.id);
  const prose = data.docs.get(hunk.id);
  // A rendered document shows whole blocks already; the source view needs the file to be rendered.
  const unrendered = data.prefs.renderDocs && !prose && !file.binary && isMarkdownPath(file.path) && Boolean(lines?.length);
  const widenable =
    data.canWiden &&
    !prose &&
    Boolean(lines?.length) &&
    !file.binary &&
    (file.status === 'modified' || file.status === 'renamed') &&
    !widened?.complete &&
    (data.more.get(hunk.id) ?? 0) < CONTEXT_MAX;
  const more = moreHref(data, hunk.id);
  const action = `${links.chapter(data.chapter.id)}/note`;
  const symbols = symbolsOf(data.tour);
  const parsed = Boolean(hunk.symbols?.length || hunk.scope);
  const own = (hunk.symbols ?? []).map((id) => symbols.byId.get(id)).filter((s) => s !== undefined);
  // A definition moved with edits shows them on its new side; once they are shown, the whole
  // moved code (on both sides) folds away.
  const edited = own.filter((s) => s.edits && !s.movedTo && headHunk(data.tour, s) === hunk.id);
  const movedWhole = own.length > 0 && !hunk.scope && own.every((s) => s.change === 'moved' || (s.change === 'moved-edited' && s.edits));
  // The editor's id changes when the note is saved, so the page update brings a closed one;
  // a live refresh while the reader types keeps it open, with their text.
  return html`<div class="hunk" id="hunk-${hunk.id}">
    <div class="hunk-head">
      <span class="hunk-id">${hunk.id}</span>
      ${parsed ? html`${hunkSummary(texts, symbols, hunk)}${lineRange(texts, hunk)}` : html`<code>${widened?.header ?? hunk.header}</code>`}
      ${hunk.uncertain ? html`<span class="tag tag-uncertain" title="${t('hunk.uncertain.hint')}">${t('hunk.uncertain')}</span>` : empty}
      ${hunkUses(texts, links, symbols, hunk)}${hunkUsedBy(texts, links, symbols, hunk)}
      ${hunk.kind === 'moved' ? html`<span class="tag">${t('hunk.moved')}</span>` : empty}
      ${hunk.kind === 'whitespace' ? html`<span class="tag">${t('hunk.whitespace')}</span>` : empty}
      ${hunk.kind === 'comments' ? html`<span class="tag">${t('hunk.comments')}</span>` : empty}
      ${hunk.kind === 'change' && hunk.movedLines ? html`<span class="tag">${t('hunk.movedLines', { count: hunk.movedLines })}</span>` : empty}
      ${hunk.flags.map((flag) => html`<span class="tag tag-flag" title="${flag.note ? tl(flag.note) : flag.detail}">${t(`flag.${flag.kind}`)}</span>`)}
      <div class="hunk-tools">
        ${widenable
          ? html`<a class="link" href="${more}" hx-get="${more}" hx-push-url="true" ${inPlace} title="${t('hunk.more.hint', { count: CONTEXT_STEP })}">${t('hunk.more')}</a>`
          : empty}
        <details class="note-editor" id="note-editor-${hunk.id}-${note ? note.updatedAt.replace(/\D/g, '') : 'new'}">
          <summary>${note ? t('note.edit') : t('note.add')}</summary>
          <form method="post" action="${action}" hx-post="${action}" ${inPlace}>
            <input type="hidden" name="hunk" value="${hunk.id}" />
            <input type="hidden" name="back" value="${data.url}" />
            <label class="sr-only" for="note-text-${hunk.id}">${t('note.field', { hunk: hunk.id })}</label>
            <textarea id="note-text-${hunk.id}" name="text" rows="3" maxlength="4000">${note?.text ?? ''}</textarea>
            <p class="hint">${t('note.hint')}</p>
            <div class="note-actions">
              <button type="submit" class="primary">${t('note.save')}</button>
              ${note ? html`<button type="submit" name="delete" value="1">${t('note.delete')}</button>` : empty}
            </div>
          </form>
        </details>
      </div>
    </div>
    ${note ? html`<div class="hunk-note"><strong>${t('note.label')}</strong><p>${note.text}</p></div>` : empty}
    ${unrendered ? html`<p class="muted prose-note">${t('prose.unavailable')}</p>` : empty}
    ${edited.map((symbol) => moveEditsBlock(texts, data, file, hunk, symbol))}

    ${prose
      ? proseBlock(data, hunk, prose)
      : lines?.length
        ? movedWhole
          ? html`<details class="moved-whole" id="moved-whole-${hunk.id}">
              <summary>${t('move.whole', { count: hunk.additions + hunk.deletions })}</summary>
              ${hunkDiff(texts, data, file, hunk, lines, tests, notes)}
            </details>`
          : hunkDiff(texts, data, file, hunk, lines, tests, notes)
        : hunk.additions + hunk.deletions === 0 && !(data.canShowImages && isImagePath(file.path))
          ? html`<p class="muted empty">${t('chapter.noTextDiff')}</p>`
          : empty}
  </div>`;
}

/** The hunk that holds a definition's new lines. */
function headHunk(tour: Tour, symbol: TourSymbol): string | undefined {
  return symbol.hunkIds.find((id) => {
    const hunk = tour.hunks.find((h) => h.id === id);
    return hunk && hunk.additions > 0 && symbol.line >= hunk.newStart && symbol.line < hunk.newStart + hunk.newLines;
  });
}

/** What changed in a definition that also moved: its edits alone, above the whole moved code. */
async function moveEditsBlock(texts: Texts, data: ChapterData, file: FileChange, hunk: HunkMeta, symbol: TourSymbol) {
  const { t, fmt } = texts;
  const edits = symbol.edits!;
  const from = symbol.movedFrom ? data.tour.files.find((f) => f.id === symbol.movedFrom) : file;
  const patch = hunkPatch({ path: file.path, oldPath: from?.path ?? file.path, status: 'modified' }, edits[0]!, edits.slice(1));
  const added = edits.filter((l) => l[0] === '+').length;
  const removed = edits.filter((l) => l[0] === '-').length;
  const head = html`<p class="move-edits-head">${t('move.edits')} <code>${symbol.qname}</code> <span class="counts"><span class="add">+${fmt(added)}</span> <span class="del">−${fmt(removed)}</span></span></p>`;
  try {
    const rendered = await renderPatch(revealInvisible(patch), [], { split: data.prefs.split });
    return html`<div class="move-edits">${head}<diffs-container id="edits-${hunk.id}-${symbol.id}-${rendered.key}"><template shadowrootmode="open">${raw(rendered.html)}</template></diffs-container></div>`;
  } catch {
    return html`<div class="move-edits">${head}<pre class="fallback">${patch}</pre></div>`;
  }
}

/** What each test checks, under the line where it starts (or the first line of its hunk). */
function testNotes(texts: Texts, data: ChapterData, hunk: HunkMeta, tests: TestCase[], notes: Map<string, TestNarration>) {
  const { t } = texts;
  return tests
    .filter((test) => test.hunkIds[0] === hunk.id)
    .map((test) => {
      const removed = test.status === 'removed';
      const start = removed ? hunk.oldStart : hunk.newStart;
      const count = removed ? hunk.oldLines : hunk.newLines;
      const inside = test.line >= start && test.line < start + count;
      return {
        test,
        side: removed ? ('deletions' as const) : ('additions' as const),
        line: inside ? test.line : Math.max(start, 1),
        title: removed ? `${test.name} (${t('test.removed')})` : test.name,
        text: notes.get(test.id)?.checks,
        concern: notes.get(test.id)?.concern,
        warning: test.warnings.length ? test.warnings.map((w) => t(`test.warning.${w.kind}`)).join(' · ') : undefined,
        lang: data.tour.language,
      };
    });
}

async function hunkDiff(texts: Texts, data: ChapterData, file: FileChange, hunk: HunkMeta, lines: string[], tests: TestCase[], notes: Map<string, TestNarration>) {
  const { t } = texts;
  // "More context" adds unchanged lines above the hunk, so comment line indexes move down.
  const widened = data.widened.get(hunk.id);
  const patch = hunkPatch(file, widened?.header ?? hunk.header, widened?.lines ?? lines);
  const hidden = data.prefs.hideComments ? (hunk.comments ?? []).map((i) => i + (widened?.above ?? 0)) : [];
  const foldedPatch = hidden.length ? foldPatchLines(patch, hidden) : undefined;
  // Invisible characters show as ‹U+200B›: a source view must hide nothing.
  const kept = foldedPatch ? foldedPatch.patch : patch;
  const shown = kept && revealInvisible(kept);

  // Notes on hidden lines move to the next line still shown.
  const placed = testNotes(texts, data, hunk, tests, notes).flatMap((note) => {
    const line = foldedPatch ? nearestShown(foldedPatch.shown[note.side], note.line) : note.line;
    return line === undefined ? [] : [{ ...note, anchor: { side: note.side, line } satisfies NoteAnchor }];
  });

  const hiddenNote = foldedPatch?.hidden
    ? html`<p class="hidden-note">${shown ? t('chapter.hiddenComments', { count: foldedPatch.hidden }) : t('chapter.onlyComments')}</p>`
    : empty;
  if (!shown) return html`${hiddenNote}`;

  try {
    const rendered = await renderPatch(
      shown,
      placed.map((p) => p.anchor),
      { split: data.prefs.split },
    );
    // The id changes with the rendered diff, so a page refresh replaces a diff that changed
    // and keeps one that did not; the notes in it are ordinary page content.
    return html`${hiddenNote}<diffs-container id="diff-${hunk.id}-${rendered.key}"><template shadowrootmode="open">${raw(rendered.html)}</template>${placed.map(
      (note) => html`<div class="diff-note" slot="${noteSlot(note.anchor)}" id="note-${note.test.id}">
        <a class="diff-note-id" href="#test-${note.test.id}">${note.test.id}</a>
        <strong>${note.title}</strong>
        ${note.warning ? html`<span class="diff-note-warning">${note.warning}</span>` : empty}
        ${note.text ? html`<span class="diff-note-text"${langAttr(note.lang)}>${rich(note.text)}</span>` : empty}
        ${note.concern
          ? html`<span class="diff-note-concern"><span class="concern-label">${t('test.concern')}</span> <span${langAttr(note.lang)}>${rich(note.concern)}</span></span>`
          : empty}
      </div>`,
    )}</diffs-container>`;
  } catch (error) {
    return html`${hiddenNote}<pre class="fallback">${shown}</pre>
      <p class="error">${t('diff.renderError', { message: (error as Error).message })}</p>`;
  }
}
