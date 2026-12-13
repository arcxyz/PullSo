import { apiVerdict, describeVerdict } from './api-levels.ts';
import { describeCapabilities } from './capabilities.ts';
import { describeDependencies } from './dependencies.ts';
import { describeSchema } from './schema/index.ts';
import { FLAG_LABEL } from './facts.ts';
import { languageLabel } from './language.ts';
import { partName, type ChapterParts } from './parts.ts';
import { chapterCalls } from './sequence.ts';
import { chapterTests } from './tests.ts';
import type { Chapter, FileChange, Flag, HunkMeta, SymbolChange, TestCase, Tour, TourSymbol } from './types.ts';

/**
 * Plain-text views of a tour for the LLM. Hunks carry stable ids (H12) so the model
 * cites ids instead of counting lines.
 */

const MAX_LINE = 400;
const BODY_LIMIT = 6000;

const fmt = (n: number) => n.toLocaleString('en-US');

function flagText(flags: Flag[]): string {
  const byKind = new Map<string, string[]>();
  for (const flag of flags) {
    const list = byKind.get(flag.kind) ?? [];
    if (!list.includes(flag.detail)) list.push(flag.detail);
    byKind.set(flag.kind, list);
  }
  return [...byKind]
    .map(([kind, details]) => `${FLAG_LABEL[kind as Flag['kind']]} (${details.slice(0, 2).join('; ')}${details.length > 2 ? '; …' : ''})`)
    .join(', ');
}

function hunkStat(hunk: HunkMeta): string {
  const counts = [hunk.additions ? `+${hunk.additions}` : '', hunk.deletions ? `-${hunk.deletions}` : ''].filter(Boolean).join(' ') || '±0';
  const marks = [
    hunk.kind === 'moved' ? 'moved' : hunk.kind === 'whitespace' ? 'whitespace' : hunk.kind === 'comments' ? 'comments only' : '',
    hunk.kind === 'change' && hunk.movedLines ? `${hunk.movedLines} moved` : '',
  ].filter(Boolean);
  return `${hunk.id} ${counts}${marks.length ? ` (${marks.join(', ')})` : ''}`;
}

const CHANGE_TEXT: Record<SymbolChange, string> = {
  added: 'new',
  removed: 'removed',
  declaration: 'declaration changed',
  body: 'body changed',
  layout: 'only spacing or comments',
  moved: 'moved',
  'moved-edited': 'moved and edited',
};

/** The tour's symbols and links, for the narrator's view of a hunk. */
interface SymbolView {
  byId: Map<string, TourSymbol>;
  files: Map<string, FileChange>;
  chapterOf: Map<string, string>;
}

const symbolView = (tour: Tour): SymbolView => ({
  byId: new Map((tour.symbols ?? []).map((s) => [s.id, s])),
  files: new Map(tour.files.map((f) => [f.id, f])),
  chapterOf: new Map(tour.chapters.flatMap((c) => c.hunkIds.map((id) => [id, c.id] as const))),
});

/** "function `computePrice` (exported, declaration changed)". */
function describeSymbol(view: SymbolView, symbol: TourSymbol): string {
  const notes = [symbol.exported ? 'exported' : '', CHANGE_TEXT[symbol.change]];
  if (symbol.movedFrom) notes.push(`from ${view.files.get(symbol.movedFrom)?.path ?? '?'}`);
  if (symbol.movedTo) notes.push(`to ${view.files.get(symbol.movedTo)?.path ?? '?'}`);
  return `${symbol.kind} \`${symbol.qname}\` (${notes.filter(Boolean).join(', ')})`;
}

/** The changed definitions a hunk holds, what it uses that other hunks change, and who uses them. */
function hunkSymbolLines(tour: Tour, view: SymbolView, hunk: HunkMeta): string[] {
  const out: string[] = [];
  const own = (hunk.symbols ?? []).map((id) => view.byId.get(id)).filter((s) => s !== undefined);
  if (own.length) {
    const listed = own.slice(0, 8).map((s) => describeSymbol(view, s));
    out.push(`changes: ${listed.join('; ')}${own.length > 8 ? `; and ${own.length - 8} more` : ''}`);
    for (const symbol of own) {
      if (symbol.change === 'declaration' && symbol.before && symbol.after) out.push(`  \`${symbol.qname}\` was: ${symbol.before}\n  now: ${symbol.after}`);
      const verdict = symbol.change === 'added' ? undefined : apiVerdict(symbol, view.files.get(symbol.fileId)?.syntax);
      if (verdict && verdict.level !== 'compatible') out.push(`  API, found by code: \`${symbol.qname}\` ${describeVerdict(verdict)}`);
    }
  }
  if (hunk.scope) out.push(`also changes: ${hunk.scope === 'imports' ? 'imports' : 'top-level code outside any definition'}`);
  if (hunk.uncertain) out.push('note: the parser could not read some of these lines');
  const where = (hunkId: string) => `${hunkId}${view.chapterOf.get(hunkId) && view.chapterOf.get(hunkId) !== view.chapterOf.get(hunk.id) ? `, ${view.chapterOf.get(hunkId)}` : ''}`;
  const uses = (tour.uses ?? []).filter((u) => u.hunkId === hunk.id && !u.doubtful);
  if (uses.length) {
    const names = [...new Map(uses.map((u) => [u.symbol, view.byId.get(u.symbol)!])).values()];
    out.push(`uses, changed elsewhere in this PR: ${names.slice(0, 10).map((s) => `\`${s.qname}\` (${CHANGE_TEXT[s.change]}, ${where(s.hunkIds[0]!)})`).join(', ')}${names.length > 10 ? ', …' : ''}`);
  }
  const ids = new Set(own.map((s) => s.id));
  const users = (tour.uses ?? []).filter((u) => ids.has(u.symbol) && !u.doubtful);
  if (users.length) {
    const named = [...new Set(users.map((u) => `${u.by ? `\`${view.byId.get(u.by)?.qname}\`` : (view.files.get(tour.hunks.find((h) => h.id === u.hunkId)?.fileId ?? '')?.path ?? '')} (${where(u.hunkId)})`))];
    out.push(`used by changed code: ${named.slice(0, 10).join(', ')}${named.length > 10 ? ', …' : ''}`);
  }
  return out;
}

/** One line per file: "- path (added): H3 +40 · H4 +2 -1 in `fn`". */
function fileLines(hunks: HunkMeta[], files: Map<string, FileChange>, view?: SymbolView): string[] {
  const byFile = new Map<string, HunkMeta[]>();
  for (const hunk of hunks) byFile.set(hunk.fileId, [...(byFile.get(hunk.fileId) ?? []), hunk]);
  const out: string[] = [];
  for (const [fileId, list] of byFile) {
    const file = files.get(fileId);
    const status = file && file.status !== 'modified' ? ` (${file.status}${file.oldPath ? ` from ${file.oldPath}` : ''})` : '';
    let last = '';
    const parts = list.map((hunk) => {
      const first = hunk.symbols?.length && view ? view.byId.get(hunk.symbols[0]!) : undefined;
      const named = first ? `${first.qname}${hunk.symbols!.length > 1 ? ` +${hunk.symbols!.length - 1}` : ''}` : '';
      const context = (named || hunk.context).slice(0, 50);
      const where = context && context !== last ? ` in \`${context}\`` : '';
      last = context;
      return `${hunkStat(hunk)}${where}`;
    });
    out.push(`- ${list[0]!.path}${status}: ${parts.join(' · ')}`);
  }
  return out;
}

export function renderPrHeader(tour: Tour): string {
  const { pr, stats } = tour;
  return [
    `# ${pr.owner}/${pr.repo}#${pr.number}: ${pr.title}`,
    `Author ${pr.author} · ${pr.state}${pr.draft ? ' (draft)' : ''} · ${pr.headRef} → ${pr.baseRef} · ${pr.commits} commits · head ${pr.headSha.slice(0, 12)}`,
    `${fmt(stats.files)} files, ${fmt(stats.changedLines)} changed lines: ${fmt(stats.reviewLines)} to review, ${fmt(stats.mechanicalLines)} moved, whitespace-only or comment-only, ${fmt(stats.noiseLines)} generated/lock/vendored. ${fmt(stats.riskLines)} lines sit in high or medium risk chapters.`,
    tour.language
      ? `Narration language: ${languageLabel(tour.language)}. Write every title, summary, point, detail and overview in it; keep code, identifiers and quotes exactly as in the diff.`
      : 'Narration language: not set; write in the language your prompt names.',
  ].join('\n');
}

/** Compact index of the whole tour: chapters, their hunks, facts. Noise is summarized. */
/** `parts` are a huge PR's parts, listed before the chapters for Claude to name. */
export function renderIndex(tour: Tour, page = 1, maxChars = 30_000, parts?: ChapterParts): ChapterPage {
  const files = new Map(tour.files.map((f) => [f.id, f]));
  const view = symbolView(tour);
  const hunks = new Map(tour.hunks.map((h) => [h.id, h]));
  const intro: string[] = [renderPrHeader(tour), ''];
  const out = intro;

  const tests = tour.tests ?? [];
  if (tests.length) {
    const count = (status: TestCase['status']) => tests.filter((t) => t.status === status).length;
    out.push(`Tests: ${count('added')} added, ${count('changed')} changed, ${count('removed')} removed (ids T1-T${tests.length}; each chapter lists its own).`);
  } else {
    out.push('Tests: this PR adds, changes or removes no test cases PullSo could find.');
  }
  const untested = (tour.untested ?? []).map((id) => tour.files.find((f) => f.id === id)?.path).filter(Boolean);
  if (untested.length) out.push(`Changed code files no test in this PR mentions, imports or sits next to: ${untested.slice(0, 20).join(', ')}${untested.length > 20 ? ', …' : ''}`);
  if (tour.dependencies?.length) {
    out.push('Packages, read from the changed lockfiles (the reader sees this list in place of the lockfile diff):');
    for (const report of tour.dependencies) out.push(...describeDependencies(report));
  }
  if (tour.schemas?.length) {
    out.push('The data model, read by code from the changed schema files and migrations (the reader sees it as tables above each file; explain every change marked LOOK and how the migration handles the rows already stored, or say why it is safe):');
    for (const report of tour.schemas) out.push(...describeSchema(report));
  }
  if (tour.capabilities?.length) {
    out.push("What the changed CI workflows and agent settings can do, found by code (the reader sees each list above its file; explain every change marked LOOK, or say why it is safe):");
    for (const report of tour.capabilities) out.push(...describeCapabilities(report));
  }
  out.push('');

  const body = tour.pr.body.trim();
  out.push('## PR description (written by the author or their agent; check it against the code)');
  out.push(body ? (body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT)}\n[… ${fmt(body.length - BODY_LIMIT)} more characters]` : body) : '(empty)');
  out.push('');
  if (parts) {
    out.push('## Parts (this PR is too big to draw chapter by chapter, so PullSo grouped the chapters with links by what they use of each other; give each part a name in finish_tour)');
    for (const part of parts.parts) {
      const uses = parts.edges.filter((e) => e.to === part.id).map((e) => e.from);
      const named = partName(tour, part);
      out.push(
        `- ${part.id}: ${part.chapters.join(', ')} (${fmt(part.chapters.length)} chapters, ${fmt(part.lines)} lines) · most changes in ${part.folder || 'the repository root'}` +
          (part.names.length ? ` · other parts use its ${part.names.join(', ')}` : '') +
          (uses.length ? ` · uses ${uses.join(', ')}` : '') +
          (named ? ` · named: "${named}"` : ''),
      );
    }
    if (parts.unlinked.length) out.push(`Chapters with no link to any other: ${parts.unlinked.join(', ')}`);
    out.push('');
  }
  out.push('## Chapters (deterministic first cut, in reading order)');

  const blocks: string[][] = [];
  for (const chapter of tour.chapters) {
    const out: string[] = [];
    blocks.push(out);
    const narrated = tour.narrations[chapter.id] ? ` · narrated: "${tour.narrations[chapter.id]!.title}"` : '';
    out.push('');
    out.push(`### ${chapter.id} [${chapter.kind}, risk ${chapter.risk}] ${chapter.autoTitle} · ${fmt(chapter.lines)} lines${narrated}`);
    out.push(`Why grouped: ${chapter.reason}`);
    const chapterHunks = chapter.hunkIds.map((id) => hunks.get(id)!).filter(Boolean);
    if (chapter.kind === 'noise') {
      const paths = [...new Set(chapterHunks.map((h) => h.path))];
      out.push(`${chapterHunks.length} hunks in ${paths.length} files (folded in the UI, not shown here): ${paths.slice(0, 15).join(', ')}${paths.length > 15 ? ', …' : ''}`);
      continue;
    }
    const facts = chapterHunks.filter((h) => h.flags.length).map((h) => `${h.id} ${flagText(h.flags)}`);
    if (facts.length) out.push(`Facts: ${facts.join('; ')}`);
    const own = chapterTests(tour, chapter.hunkIds);
    if (own.length) out.push(`Tests: ${own.map((t) => `${t.id} ${t.status}`).join(', ')}`);
    const limit = chapter.kind === 'mechanical' ? 40 : Infinity;
    out.push(...fileLines(chapterHunks.slice(0, limit), files, view));
    if (chapterHunks.length > limit) out.push(`- … ${chapterHunks.length - limit} more moved hunks`);
  }

  // Pages of whole chapters, so a big PR stays under the MCP output limits.
  const pages: string[][] = [[...intro]];
  let size = intro.join('\n').length;
  for (const block of blocks) {
    const text = block.join('\n');
    if (size + text.length > maxChars && pages.at(-1)!.length > (pages.length === 1 ? intro.length : 0)) {
      pages.push([]);
      size = 0;
    }
    pages.at(-1)!.push(text);
    size += text.length;
  }
  const index = Math.min(Math.max(1, page), pages.length);
  const footer = pages.length > 1 ? `\n\n[Index page ${index} of ${pages.length}${index < pages.length ? `; read page ${index + 1} next` : ''}]` : '';
  return { text: pages[index - 1]!.join('\n') + footer, page: index, pages: pages.length };
}

function renderHunk(tour: Tour, view: SymbolView, hunk: HunkMeta, file: FileChange | undefined, lines: string[]): string {
  const out: string[] = [];
  const status = file && file.status !== 'modified' ? ` (${file.status}${file.oldPath ? ` from ${file.oldPath}` : ''})` : '';
  out.push(`### ${hunk.id} · ${hunk.path}${status}${hunk.segment ? ` · part ${hunk.segment}` : ''}`);
  out.push(hunk.header);
  out.push(...hunkSymbolLines(tour, view, hunk));
  if (hunk.flags.length) out.push(`facts: ${flagText(hunk.flags)}`);
  if (hunk.kind === 'moved') out.push('note: these lines appear unchanged elsewhere in the PR (moved code)');
  else if (hunk.movedLines) out.push(`note: ${hunk.movedLines} of these changed lines appear elsewhere in the PR (moved)`);
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const raw of lines) {
    const sign = raw[0] ?? ' ';
    let text = raw.slice(1);
    if (text.length > MAX_LINE) text = `${text.slice(0, MAX_LINE)}… [${fmt(text.length - MAX_LINE)} more characters]`;
    if (sign === '\\') {
      out.push(`         ${raw}`);
      continue;
    }
    const number = sign === '-' ? oldLine : newLine;
    out.push(`${sign} ${String(number).padStart(5)} | ${text}`);
    if (sign !== '+') oldLine += 1;
    if (sign !== '-') newLine += 1;
  }
  if (lines.length === 0) out.push('(no text diff)');
  return out.join('\n');
}

export interface ChapterPage {
  text: string;
  page: number;
  pages: number;
}

const WARNING_TEXT: Record<string, string> = {
  'no-assertions': 'no assertion in its body',
  'weak-assertions': 'only checks that something exists or is truthy',
  'snapshot-only': 'only compares against a snapshot',
  'snapshot-updated': 'its snapshot file changed in this PR',
  focused: 'focused with .only: other tests may not run',
  skipped: 'skipped',
  'expectation-changed': 'expected value changed',
};

/** The tests a chapter adds, changes or removes, for the narrator. */
function renderTests(tour: Tour, chapter: Chapter, sources: Map<string, string>): string[] {
  const tests = chapterTests(tour, chapter.hunkIds);
  if (!tests.length) return [];
  const files = new Map(tour.files.map((f) => [f.id, f]));
  const out = [
    `### Tests in ${chapter.id}`,
    'Write one `tests` entry for each added or changed test: what its assertions and setup really check, not what its name says. Add a `concern` only when it checks less than its name promises, could pass with the bug still there, or looks adjusted to the new result.',
  ];
  for (const test of tests) {
    const file = files.get(test.fileId);
    const where = `${file?.path ?? test.fileId} line ${test.line}`;
    const suite = test.suite.length ? ` in ${test.suite.map((s) => `"${s}"`).join(' › ')}` : '';
    const mentions = test.mentions.length ? `mentions ${test.mentions.map((m) => `${m.symbol} (${m.hunkId})`).join(', ')}` : 'mentions no symbol the PR changes';
    out.push(`- ${test.id} ${test.status} · "${test.name}"${suite} · ${where} · ${test.assertions} assertion line${test.assertions === 1 ? '' : 's'} · ${mentions} · hunks ${test.hunkIds.join(', ')}`);
    for (const warning of test.warnings) out.push(`  PullSo warning: ${WARNING_TEXT[warning.kind]}${warning.detail ? ` (${warning.detail})` : ''}`);
    const source = file ? sources.get(file.path) : undefined;
    if (test.status === 'changed' && source !== undefined) {
      // A changed test is only partly in the diff: show its whole body as of the head.
      const body = source.split('\n').slice(test.line - 1, test.line - 1 + Math.min(test.length, 80));
      out.push(`  Whole test at the head (lines ${test.line}-${test.line + body.length - 1}):`);
      out.push(...body.map((line, i) => `  ${String(test.line + i).padStart(5)} | ${line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line}`));
      if (test.length > 80) out.push(`  … ${test.length - 80} more lines: read_test_file path="${file!.path}" startLine=${test.line + 80}`);
    } else if (!test.complete && test.status !== 'removed') {
      out.push(`  Part of this test is outside the diff and PullSo could not read the file; say so if it matters.`);
    }
  }
  const readable = [...new Set(tests.map((t) => files.get(t.fileId)?.path).filter((p): p is string => !!p && sources.has(p)))];
  if (readable.length) out.push(`Setup and helpers outside the diff (beforeEach, fixtures, helper functions): read_test_file with path ${readable.map((p) => `"${p}"`).join(' or ')}.`);
  return out;
}

/** One chapter's hunks with line numbers ("+ 12 | code"), split in pages of about `pageLines` lines. */
export function renderChapter(
  tour: Tour,
  chapter: Chapter,
  lines: Map<string, string[]>,
  page = 1,
  pageLines = 700,
  sources: Map<string, string> = new Map(),
  /** Lines shown on the first page after the header, such as the narration to start from. */
  before: string[] = [],
): ChapterPage {
  const files = new Map(tour.files.map((f) => [f.id, f]));
  const hunks = chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!).filter(Boolean);
  const pagesOfHunks: HunkMeta[][] = [];
  let current: HunkMeta[] = [];
  let size = 0;
  for (const hunk of hunks) {
    const length = lines.get(hunk.id)?.length ?? 0;
    if (current.length && size + length > pageLines) {
      pagesOfHunks.push(current);
      current = [];
      size = 0;
    }
    current.push(hunk);
    size += length;
  }
  if (current.length) pagesOfHunks.push(current);
  const pages = Math.max(1, pagesOfHunks.length);
  const index = Math.min(Math.max(1, page), pages);

  const header = [
    `## ${chapter.id} [${chapter.kind}, risk ${chapter.risk}] ${chapter.autoTitle} · ${fmt(chapter.lines)} lines · page ${index} of ${pages}`,
    `Why grouped: ${chapter.reason}`,
    `Hunks: ${chapter.hunkIds.join(', ')}`,
    'Format: "+ 12 | text" added at new line 12, "- 12 | text" removed from old line 12, "  12 | text" unchanged context.',
  ];
  const tests = index === 1 ? renderTests(tour, chapter, sources) : [];
  const view = symbolView(tour);
  const calls = index === 1 ? renderCalls(tour, view, chapter) : [];
  const body = (pagesOfHunks[index - 1] ?? []).map((h) => renderHunk(tour, view, h, files.get(h.fileId), lines.get(h.id) ?? []));
  const draft = index === 1 && before.length ? [before.join('\n')] : [];
  return { text: [...header, '', ...draft, ...(calls.length ? [calls.join('\n')] : []), ...(tests.length ? [tests.join('\n')] : []), ...body].join('\n\n').replace(/\n\n\n+/g, '\n\n'), page: index, pages };
}

const MAX_CALLERS = 12;

/** The calls between changed definitions that this chapter's definitions make or receive, by caller. */
function renderCalls(tour: Tour, view: SymbolView, chapter: Chapter): string[] {
  const byCaller = new Map<TourSymbol, Array<{ callee: TourSymbol; added: boolean }>>();
  for (const { caller, callee, added } of chapterCalls(tour, chapter)) byCaller.set(caller, [...(byCaller.get(caller) ?? []), { callee, added }]);
  if (!byCaller.size) return [];
  const name = (symbol: TourSymbol) => {
    const where = view.chapterOf.get(symbol.hunkIds[0]!);
    return `\`${symbol.qname}\`${where && where !== chapter.id ? ` (${where})` : ''}`;
  };
  const callers = [...byCaller];
  return [
    'Calls between changed definitions, found by parsing the code (a sequence can follow them; name each participant as written here, so the page can mark how the PR changes it):',
    ...callers.slice(0, MAX_CALLERS).map(([caller, callees]) => `- ${name(caller)} calls ${callees.map(({ callee, added }) => `${name(callee)}${added ? ' (new call)' : ''}`).join(', ')}`),
    ...(callers.length > MAX_CALLERS ? [`- … and ${callers.length - MAX_CALLERS} more callers`] : []),
  ];
}

export function renderHunks(tour: Tour, ids: string[], lines: Map<string, string[]>): string {
  const files = new Map(tour.files.map((f) => [f.id, f]));
  const view = symbolView(tour);
  return ids
    .map((id) => {
      const hunk = tour.hunks.find((h) => h.id === id);
      if (!hunk) return `### ${id}: not a hunk of this PR`;
      return renderHunk(tour, view, hunk, files.get(hunk.fileId), lines.get(id) ?? []);
    })
    .join('\n\n');
}

/** Short, human-readable list of what PullSo itself checked, shown in the UI and to the narrator. */
export function renderChecks(tour: Tour): string[] {
  const chapters = tour.chapters.length;
  const covered = new Set(tour.chapters.flatMap((c) => c.hunkIds)).size;
  return [
    `Every one of the ${fmt(tour.hunks.length)} hunks is in exactly one of ${chapters} chapters (${covered === tour.hunks.length ? 'verified' : `MISMATCH: ${covered} covered`}).`,
    'Every citation in the narration points to a real hunk; quotes and `code` mentions were matched against the diff text.',
    'Generated, lock, vendored and binary files were detected from file names, headers and .gitattributes, not by the LLM.',
    'Moved code was detected by matching changed lines across the PR, ignoring whitespace.',
    'Test cases, their assertions and their warnings were found by reading the test code, not by running it.',
    'Comment-only changes were folded; comments that change behavior, such as `@ts-ignore` or `//go:build`, count as code.',
    ...(tour.files.some((f) => f.syntax)
      ? [
          `What each hunk changes, and which other hunks use it, was found by parsing ${tour.files.filter((f) => f.syntax).length} of the changed files; a use matched by name alone links nothing.`,
        ]
      : []),
  ];
}
