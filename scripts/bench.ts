// Builds the tours of a fixed list of public pull requests and compares what the analysis
// found with the last accepted run, so a change to the chapters, the syntax analysis or the
// links shows what it does to real code before it ships. No GitHub API and no Claude: each
// repository is fetched with git (only the two commits and the files the PR changes) into a
// cache, and the tours are built as `prepare_tour` builds them.
//
//   npm run bench                       compare with bench/results.json
//   npm run bench -- --update           and write the new results there
//   npm run bench -- calcom/cal.com#30354 twentyhq/twenty#32063   only these
//
// The cache is in ~/.cache/pullso-bench, or PULLSO_BENCH_CACHE.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubClient } from '../plugin/src/core/github.ts';
import { TourService } from '../plugin/src/core/service.ts';
import { syntaxLanguageOf } from '../plugin/src/core/syntax/index.ts';
import { NOISE_CATEGORIES, type PrInfo, type PrRef, type Tour } from '../plugin/src/core/types.ts';
import { chapterMap, codeChapters } from '../plugin/src/core/visuals.ts';

interface Entry {
  /** "owner/repo#number". */
  pr: string;
  /** The commit the PR's diff starts from (the merge base) and its head: the PR as merged. */
  base: string;
  head: string;
  /** What the PR is there for: its languages, its size. */
  about: string;
}

/** What the analysis found in one PR. */
interface Result {
  files: number;
  hunks: number;
  chapters: number;
  /** Changed lines left to read, and those folded as generated, moved or comment-only. */
  review: number;
  folded: number;
  /** Changed files PullSo could parse, and those it did. */
  parsable: number;
  parsed: number;
  symbols: number;
  uses: number;
  /** Uses matched by name only. */
  doubtful: number;
  /** Uses of a definition in another file: how many sit in the same chapter as the definition. */
  crossFile: number;
  together: number;
  /** Uses in a chapter read before the chapter that defines what they use. */
  early: number;
  /** Links between chapters, as the overview draws them. */
  links: number;
  calls: number;
  tests: number;
  testWarnings: number;
  /** Time to build the tour, in milliseconds: shown in the totals only, since it varies. */
  ms: number;
}

const ROOT = new URL('../', import.meta.url);
const LIST = new URL('bench/prs.json', ROOT);
const RESULTS = new URL('bench/results.json', ROOT);
const CACHE = process.env.PULLSO_BENCH_CACHE ?? join(homedir(), '.cache', 'pullso-bench');
const ZERO = /^0+$/;

/** Measures where higher is better or worse; the others only change. */
const BETTER_HIGH: ReadonlyArray<keyof Result> = ['parsed', 'together'];
const BETTER_LOW: ReadonlyArray<keyof Result> = ['doubtful', 'early'];

function git(dir: string, args: string[]): string {
  const run = spawnSync('git', args, { cwd: dir, maxBuffer: 1 << 30, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (run.status !== 0) throw new Error(`git ${args.slice(0, 3).join(' ')}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString('utf8');
}

const parse = (pr: string) => {
  const match = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(pr);
  if (!match) throw new Error(`Not owner/repo#number: ${pr}`);
  return { owner: match[1]!, repo: match[2]!, number: Number(match[3]) };
};

/**
 * A blobless copy of the repository with the PR's two commits and the files it changes, so
 * the diff and every file PullSo reads are local. Fetched once, then kept in the cache.
 */
function fetchPr(entry: Entry): string {
  const { owner, repo } = parse(entry.pr);
  const dir = join(CACHE, `${owner}__${repo}.git`);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    git(dir, ['init', '--quiet', '--bare']);
    git(dir, ['remote', 'add', 'origin', `https://github.com/${owner}/${repo}.git`]);
  }
  const done = `refs/bench/${entry.head}`;
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', done], { cwd: dir }).status === 0) return dir;
  git(dir, ['fetch', '--quiet', '--no-tags', '--filter=blob:none', '--depth=1', 'origin', entry.base, entry.head]);
  const blobs = new Set<string>();
  for (const line of git(dir, ['diff', '--raw', '--no-abbrev', '--find-renames', entry.base, entry.head]).split('\n')) {
    const [from, to, oldBlob, newBlob] = line.split(/\s+/);
    if (from !== ':160000' && oldBlob && !ZERO.test(oldBlob)) blobs.add(oldBlob);
    if (to !== '160000' && newBlob && !ZERO.test(newBlob)) blobs.add(newBlob);
  }
  const attributes = git(dir, ['ls-tree', entry.head, '.gitattributes']).split(/\s+/)[2];
  if (attributes) blobs.add(attributes);
  const wanted = [...blobs];
  for (let i = 0; i < wanted.length; i += 500) {
    git(dir, ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', 'origin', ...wanted.slice(i, i + 500)]);
  }
  git(dir, ['update-ref', `refs/bench/base-${entry.base}`, entry.base]);
  git(dir, ['update-ref', done, entry.head]);
  return dir;
}

/** GitHub as seen from the local copy: the PR is the diff from `base` to `head`. */
class LocalGit extends GitHubClient {
  private readonly dir: string;
  private readonly entry: Entry;

  constructor(dir: string, entry: Entry) {
    super({ token: 'local', source: 'local git' });
    this.dir = dir;
    this.entry = entry;
  }

  override async getPullRequest(ref: PrRef): Promise<PrInfo> {
    let additions = 0;
    let deletions = 0;
    const stats = git(this.dir, ['diff', '--numstat', '--find-renames', this.entry.base, this.entry.head]).trim().split('\n').filter(Boolean);
    for (const line of stats) {
      const [added, removed] = line.split('\t');
      additions += Number(added) || 0;
      deletions += Number(removed) || 0;
    }
    return {
      ...ref,
      url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
      title: this.entry.about,
      body: '',
      author: 'bench',
      state: 'merged',
      draft: false,
      baseRef: 'main',
      baseSha: this.entry.base,
      headRef: 'bench',
      headSha: this.entry.head,
      additions,
      deletions,
      changedFiles: stats.length,
      commits: 1,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
  }

  override async getPullRequestDiff(): Promise<string> {
    return git(this.dir, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--find-renames', this.entry.base, this.entry.head]);
  }

  override async getMergeBase(): Promise<string> {
    return this.entry.base;
  }

  override async getFileText(_ref: PrRef, path: string, sha: string): Promise<string | undefined> {
    const run = spawnSync('git', ['cat-file', 'blob', `${sha}:${path}`], { cwd: this.dir, maxBuffer: 1 << 30, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    return run.status === 0 ? run.stdout.toString('utf8') : undefined;
  }

  override async getFileTexts(ref: PrRef, wanted: ReadonlyArray<{ sha: string; path: string }>, maxChars: number): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    for (const { sha, path } of wanted) {
      const text = await this.getFileText(ref, path, sha);
      if (text !== undefined && text.length <= maxChars) texts.set(`${sha}:${path}`, text);
    }
    return texts;
  }

  override async getFileBytes(ref: PrRef, path: string, sha: string, maxBytes: number): Promise<Uint8Array | undefined> {
    const text = await this.getFileText(ref, path, sha);
    return text !== undefined && text.length <= maxBytes ? new TextEncoder().encode(text) : undefined;
  }
}

function measure(tour: Tour, lines: ReadonlyMap<string, readonly string[]>, ms: number): Result {
  const chapterOf = new Map(tour.chapters.flatMap((c, i) => c.hunkIds.map((id) => [id, i] as const)));
  const fileOf = new Map(tour.hunks.map((h) => [h.id, h.fileId]));
  const symbols = new Map((tour.symbols ?? []).map((s) => [s.id, s]));
  let crossFile = 0;
  let together = 0;
  let early = 0;
  const uses = tour.uses ?? [];
  for (const use of uses) {
    const symbol = symbols.get(use.symbol);
    if (!symbol || use.doubtful) continue;
    const defined = symbol.hunkIds.map((id) => chapterOf.get(id)).find((c) => c !== undefined);
    const used = chapterOf.get(use.hunkId);
    if (defined === undefined || used === undefined) continue;
    if (fileOf.get(use.hunkId) !== symbol.fileId) {
      crossFile++;
      if (defined === used) together++;
    }
    if (defined > used) early++;
  }
  const parsable = tour.files.filter((f) => !NOISE_CATEGORIES.has(f.category) && f.category !== 'docs' && !f.binary && syntaxLanguageOf(f.path));
  return {
    files: tour.stats.files,
    hunks: tour.stats.hunks,
    chapters: tour.chapters.length,
    review: tour.stats.reviewLines,
    folded: tour.stats.noiseLines + tour.stats.mechanicalLines,
    parsable: parsable.length,
    parsed: parsable.filter((f) => f.syntax).length,
    symbols: tour.symbols?.length ?? 0,
    uses: uses.length,
    doubtful: uses.filter((u) => u.doubtful).length,
    crossFile,
    together,
    early,
    links: chapterMap(tour, lines).edges.length,
    calls: tour.calls?.length ?? 0,
    tests: tour.tests?.length ?? 0,
    testWarnings: (tour.tests ?? []).reduce((sum, t) => sum + t.warnings.length, 0),
    ms: Math.round(ms),
  };
}

const LABELS: Record<keyof Result, string> = {
  files: 'files',
  hunks: 'changes',
  chapters: 'chapters',
  review: 'lines to read',
  folded: 'lines folded',
  parsable: 'files to parse',
  parsed: 'files parsed',
  symbols: 'definitions',
  uses: 'uses',
  doubtful: 'uses by name only',
  crossFile: 'uses across files',
  together: 'uses across files in the same chapter',
  early: 'uses read before their definition',
  links: 'links between chapters',
  calls: 'calls',
  tests: 'tests',
  testWarnings: 'test warnings',
  ms: 'ms',
};

/** "chapters 5 → 6", with "(worse)" or "(better)" for measures that have a direction. */
function differences(before: Result, after: Result): { text: string[]; worse: number } {
  const text: string[] = [];
  let worse = 0;
  for (const key of Object.keys(LABELS) as Array<keyof Result>) {
    if (key === 'ms' || before[key] === after[key]) continue;
    const up = after[key] > before[key];
    const verdict = BETTER_HIGH.includes(key) ? (up ? 'better' : 'worse') : BETTER_LOW.includes(key) ? (up ? 'worse' : 'better') : '';
    if (verdict === 'worse') worse++;
    text.push(`${LABELS[key]} ${before[key]} → ${after[key]}${verdict ? ` (${verdict})` : ''}`);
  }
  return { text, worse };
}

const args = process.argv.slice(2);
const update = args.includes('--update');
const only = args.filter((a) => !a.startsWith('--'));
const list = (JSON.parse(readFileSync(LIST, 'utf8')) as Entry[]).filter((e) => !only.length || only.includes(e.pr));
if (!list.length) throw new Error(`None of ${only.join(', ')} is in bench/prs.json.`);
const previous: Record<string, Result> = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : {};
const results: Record<string, Result> = {};
const storeDir = mkdtempSync(join(tmpdir(), 'pullso-bench-'));
mkdirSync(CACHE, { recursive: true });

try {
  for (const entry of list) {
    const dir = fetchPr(entry);
    const service = new TourService({ cacheDir: storeDir, client: new LocalGit(dir, entry), narrator: 'bench', log: () => {} });
    const started = performance.now();
    const { tour } = await service.prepare(entry.pr.replace('#', '/pull/').replace(/^/, 'https://github.com/'), { refresh: true });
    const ms = performance.now() - started;
    results[entry.pr] = measure(tour, service.store.lines(tour.id, codeChapters(tour).flatMap((c) => c.hunkIds)), ms);
    service.store.close();
  }
} finally {
  rmSync(storeDir, { recursive: true, force: true });
}

const lines: string[] = [`PullSo bench: ${list.length} pull requests, compared with bench/results.json.`, ''];
let worse = 0;
let changed = 0;
for (const entry of list) {
  const before = previous[entry.pr];
  const after = results[entry.pr]!;
  if (!before) {
    lines.push(`${entry.pr}: new, ${after.chapters} chapters, ${after.parsed} of ${after.parsable} files parsed, ${after.uses} uses.`);
    continue;
  }
  const diff = differences(before, after);
  if (!diff.text.length) continue;
  changed++;
  worse += diff.worse;
  lines.push(`${entry.pr} (${entry.about}): ${diff.text.join(', ')}.`);
}
const sum = (from: Record<string, Result>, key: keyof Result) => list.reduce((total, e) => total + (from[e.pr]?.[key] ?? 0), 0);
const share = (from: Record<string, Result>) => Math.round((100 * sum(from, 'together')) / Math.max(1, sum(from, 'crossFile')));
const compared = list.filter((e) => previous[e.pr]);
if (compared.length) {
  const was = Object.fromEntries(compared.map((e) => [e.pr, previous[e.pr]!]));
  const now = Object.fromEntries(compared.map((e) => [e.pr, results[e.pr]!]));
  lines.push(
    ...(changed ? [''] : []),
    `${compared.length - changed} of ${compared.length} pull requests unchanged.`,
    `In all: ${sum(was, 'parsed')} → ${sum(now, 'parsed')} files parsed of ${sum(now, 'parsable')}; uses across files in the same chapter ${share(was)} % → ${share(now)} %; uses read before their definition ${sum(was, 'early')} → ${sum(now, 'early')}; built in ${(sum(was, 'ms') / 1000).toFixed(1)} s → ${(sum(now, 'ms') / 1000).toFixed(1)} s.`,
    worse ? `Worse: ${worse} measures. Check them before you update the results.` : 'Nothing got worse.',
  );
}
if (update) {
  const next = { ...previous, ...results };
  const ordered = Object.fromEntries((JSON.parse(readFileSync(LIST, 'utf8')) as Entry[]).flatMap((e) => (next[e.pr] ? [[e.pr, next[e.pr]]] : [])));
  writeFileSync(RESULTS, `${JSON.stringify(ordered, null, 2)}\n`);
  lines.push('', 'Wrote bench/results.json.');
}
console.log(lines.join('\n'));
