import { buildChapters } from './chapters.ts';
import { parseGitAttributes } from './classify.ts';
import { isDirective } from './comments.ts';
import { parseUnifiedDiff } from './diff-parse.ts';
import { gitDiff } from './git.ts';
import { GitHubClient, GitHubError } from './github.ts';
import { buildHunks } from './hunks.ts';
import { findTests } from './tests.ts';
import { tourId } from './pr-ref.ts';
import { analyseFiles, type SourcePair, type SyntaxEngine } from './syntax/index.ts';
import { linkSymbols, type SymbolLinks } from './syntax/links.ts';
import { NOISE_CATEGORIES, TOUR_FORMAT, type Chapter, type Grouping, type Hunk, type PrInfo, type PrRef, type PreparedTour, type Tour, type TourStats } from './types.ts';
import { formatLabel, label } from './ui-strings.ts';

/** GitHub's own limits for the PR diff endpoint; above them we go straight to git. */
const API_DIFF_MAX_FILES = 300;
const API_DIFF_MAX_LINES = 20_000;

export interface FetchedDiff {
  pr: PrInfo;
  diff: string;
  source: 'api' | 'git';
  gitattributes?: string;
}

export interface FetchOptions {
  client: GitHubClient;
  cacheDir: string;
  /** PR metadata already fetched by the caller, to save a request. */
  pr?: PrInfo;
  log?: (message: string) => void;
}

/** Reads the PR and its diff: GitHub's diff endpoint for normal PRs, local git for big ones. */
export async function fetchPrDiff(ref: PrRef, options: FetchOptions): Promise<FetchedDiff> {
  const log = options.log ?? (() => {});
  const { client } = options;
  const pr = options.pr ?? (await client.getPullRequest(ref));
  log(`${pr.owner}/${pr.repo}#${pr.number}: ${pr.changedFiles} files, +${pr.additions} -${pr.deletions}`);

  const gitattributes = await client.getFileText(ref, '.gitattributes', pr.headSha).catch(() => undefined);
  const withAttributes = (value: FetchedDiff): FetchedDiff => (gitattributes ? { ...value, gitattributes } : value);

  if (pr.changedFiles <= API_DIFF_MAX_FILES && pr.additions + pr.deletions <= API_DIFF_MAX_LINES) {
    try {
      const diff = await client.getPullRequestDiff(ref);
      const files = (diff.match(/^diff --git /gm) ?? []).length;
      if (files >= pr.changedFiles) return withAttributes({ pr, diff, source: 'api' });
      log(`GitHub returned ${files} of ${pr.changedFiles} files; using local git`);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status === 401 || error.status === 404) throw error;
      log(`GitHub refused the diff (${error.status}); using local git`);
    }
  } else {
    log('PR is above the API diff limits; using local git');
  }

  let mergeBaseSha: string | undefined;
  try {
    mergeBaseSha = await client.getMergeBase(ref, pr.baseSha, pr.headSha);
  } catch (error) {
    log(`compare API failed (${(error as Error).message}); computing the merge base with git`);
  }
  const result = await gitDiff({
    cacheDir: options.cacheDir,
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
    ...(client.auth.token ? { token: client.auth.token } : {}),
    baseSha: pr.baseSha,
    headSha: pr.headSha,
    ...(mergeBaseSha ? { mergeBaseSha } : {}),
    log,
  });
  return withAttributes({ pr: { ...pr, mergeBaseSha: result.mergeBaseSha }, diff: result.diff, source: 'git' });
}

function computeStats(tour: Pick<Tour, 'files' | 'hunks' | 'chapters'>): TourStats {
  const changedLines = tour.files.reduce((n, f) => n + f.additions + f.deletions, 0);
  const noiseLines = tour.files.filter((f) => NOISE_CATEGORIES.has(f.category)).reduce((n, f) => n + f.additions + f.deletions, 0);
  const mechanicalLines = tour.hunks
    .filter((h) => h.kind === 'moved' || h.kind === 'whitespace' || h.kind === 'comments')
    .reduce((n, h) => n + h.additions + h.deletions, 0);
  const testFiles = new Set(tour.files.filter((f) => f.category === 'test').map((f) => f.id));
  const testLines = tour.hunks
    .filter((h) => h.kind === 'change' && testFiles.has(h.fileId))
    .reduce((n, h) => n + h.additions + h.deletions, 0);
  const riskLines = tour.chapters
    .filter((c) => (c.risk === 'high' || c.risk === 'medium') && c.kind !== 'noise' && c.kind !== 'mechanical')
    .reduce((n, c) => n + c.lines, 0);
  return {
    files: tour.files.length,
    hunks: tour.hunks.length,
    changedLines,
    noiseLines,
    mechanicalLines,
    reviewLines: changedLines - noiseLines - mechanicalLines,
    riskLines,
    testLines,
  };
}

export function refreshStats(tour: Tour): Tour {
  return { ...tour, stats: computeStats(tour) };
}

/** Both versions of the changed files PullSo could read, and the parser for them. */
export interface SyntaxSources {
  engine: SyntaxEngine;
  /** Base and head contents by head path. */
  texts: ReadonlyMap<string, SourcePair>;
  log?: (message: string) => void;
  /** How to cut chapters: by symbol (the default) or by folder (see buildChapters). */
  grouping?: Grouping;
}

const list = (names: string[]) => [...new Set(names)].slice(0, 4).join(', ');

/**
 * Puts what the syntax analysis found on the hunks: the symbols each one changes, and the API
 * facts, which replace the line-by-line guesses in the files that were parsed.
 */
function applySymbols(files: Tour['files'], hunks: Hunk[], links: SymbolLinks): void {
  const fileById = new Map(files.map((f) => [f.id, f]));
  const byId = new Map(links.symbols.map((s) => [s.id, s]));
  const hunkById = new Map(hunks.map((h) => [h.id, h]));
  /** Hunks of other files that still use each removed symbol, by symbol id. */
  const stillUsed = new Map<string, Set<string>>();
  for (const use of links.uses) {
    const symbol = byId.get(use.symbol)!;
    const gone = symbol.change === 'removed' || symbol.movedTo !== undefined;
    if (!gone || use.doubtful) continue;
    const user = hunkById.get(use.hunkId);
    if (user) stillUsed.set(symbol.id, new Set([...(stillUsed.get(symbol.id) ?? []), user.path]));
  }
  for (const hunk of hunks) {
    const entry = links.hunks.get(hunk.id);
    if (!entry) continue;
    const symbols = entry.symbols.map((id) => byId.get(id)!);
    hunk.symbols = entry.symbols;
    if (entry.scope) hunk.scope = entry.scope;
    if (entry.uncertain) hunk.uncertain = true;
    // What the head still defines, for ordering chapters and finding what tests mention.
    hunk.defines = [...new Set(symbols.filter((s) => s.change !== 'removed' && !s.movedTo && s.kind !== 'rule' && s.kind !== 'key').map((s) => s.name))];
    // Only spacing or comments changed in every definition it touches, and nothing outside them:
    // a trailing comment or a reflowed call the line-based checks could not tell apart.
    const file = fileById.get(hunk.fileId);
    if (
      hunk.kind === 'change' &&
      symbols.length &&
      !entry.scope &&
      !entry.uncertain &&
      symbols.every((s) => s.change === 'layout') &&
      !hunk.flags.some((f) => f.kind === 'commented-out-code') &&
      !hunk.lines.some((l) => (l[0] === '+' || l[0] === '-') && isDirective(file?.language, l.slice(1)))
    ) {
      hunk.kind = 'comments';
    }
    // A test's or a doc's definitions are no one's API.
    const category = file?.category;
    if (hunk.kind === 'noise' || (category !== 'code' && category !== 'config')) continue;
    hunk.flags = hunk.flags.filter((f) => f.kind !== 'api-change');
    // The members of a removed class go with it.
    const surface = symbols.filter((s) => s.exported && (s.parent === undefined || byId.get(s.parent)?.change !== 'removed'));
    const gone = surface.filter((s) => s.change === 'removed' || s.movedTo).map((s) => s.qname);
    const changed = surface.filter((s) => s.change === 'declaration' || (s.change === 'moved-edited' && !s.movedTo && s.before !== s.after)).map((s) => s.qname);
    const note = gone.length && changed.length ? label('fact.apiRemovedChanged', { removed: list(gone), changed: list(changed) }) : gone.length ? label('fact.apiRemoved', { items: list(gone) }) : changed.length ? label('fact.apiChanged', { items: list(changed) }) : undefined;
    if (note) hunk.flags.push({ kind: 'api-change', detail: formatLabel(note), note });
    const used = symbols.filter((s) => stillUsed.has(s.id));
    if (used.length) {
      const where = [...new Set(used.flatMap((s) => [...stillUsed.get(s.id)!]))];
      const stillNote = label('fact.stillUsed', { items: list(used.map((s) => s.qname)), files: list(where) });
      hunk.flags.push({ kind: 'still-used', detail: formatLabel(stillNote), note: stillNote });
    }
  }
}

/**
 * Pure part of prepare: diff text in, tour out. Used by tests with fixture diffs.
 * `sources` holds the head contents of test files, so whole test bodies can be read; `syntax`
 * the base and head of the files to parse, so hunks can name the definitions they change.
 */
export function buildTour(fetched: FetchedDiff, sources?: Map<string, string>, syntax?: SyntaxSources): PreparedTour {
  const parsed = parseUnifiedDiff(fetched.diff);
  const attributes = fetched.gitattributes ? parseGitAttributes(fetched.gitattributes) : undefined;
  const analysed = syntax?.texts.size ? analyseFiles(syntax.engine, parsed, syntax.texts, syntax.log) : undefined;
  const { files, hunks } = buildHunks({ files: parsed, ...(attributes ? { attributes } : {}), ...(analysed ? { analysed } : {}) });
  const links = analysed?.size ? linkSymbols(files, hunks, analysed) : undefined;
  if (links) applySymbols(files, hunks, links);
  const chapters = buildChapters(files, hunks, links?.uses ?? [], links?.symbols ?? [], syntax?.grouping);

  const lines = new Map<string, string[]>();
  const metas = hunks.map((hunk: Hunk) => {
    const { lines: hunkLines, ...meta } = hunk;
    lines.set(hunk.id, hunkLines);
    return meta;
  });

  const tour: Tour = {
    id: tourId(fetched.pr, fetched.pr.headSha),
    format: TOUR_FORMAT,
    pr: fetched.pr,
    source: fetched.source,
    createdAt: new Date().toISOString(),
    status: 'prepared',
    stats: computeStats({ files, hunks: metas, chapters }),
    files,
    hunks: metas,
    chapters,
    narrations: {},
    ...(links?.symbols.length ? { symbols: links.symbols } : {}),
    ...(links?.uses.length ? { uses: links.uses } : {}),
    ...(links?.symbols.length ? { calls: links.calls } : {}),
  };
  const { tests, untested } = findTests(tour, lines, sources);
  if (tests.length) tour.tests = tests;
  if (untested.length) tour.untested = untested;
  return { tour, lines, ...(sources?.size ? { sources } : {}) };
}

/** Chapters that need an LLM narration (everything but noise and mechanical moves). */
export function chaptersToNarrate(tour: Tour): Chapter[] {
  return tour.chapters.filter((c) => c.kind !== 'noise' && c.kind !== 'mechanical');
}

/**
 * Splits the chapters still to narrate into batches of about `maxLines` for parallel narrators.
 * Chapters that already have a narration, such as one kept from an earlier push, are left out.
 */
export function narrationBatches(tour: Tour, maxLines = 2500): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let lines = 0;
  for (const chapter of chaptersToNarrate(tour)) {
    if (tour.narrations[chapter.id]) continue;
    if (current.length && lines + chapter.lines > maxLines) {
      batches.push(current);
      current = [];
      lines = 0;
    }
    current.push(chapter.id);
    lines += chapter.lines;
  }
  if (current.length) batches.push(current);
  return batches;
}
