import { EventEmitter } from 'node:events';
import { capabilityFilesOf, capabilityKind, capabilityReports, MAX_CAPABILITY_BYTES, readsYaml } from './capabilities.ts';
import { carryNarration, draftNarration, narrationNews, renderDraft, type NarrationDraft } from './carry.ts';
import { dependencyReports, lockfilesOf, MAX_LOCKFILE_BYTES } from './dependencies.ts';
import { MAX_SCHEMA_BYTES, schemaReports, touchesDataModel } from './schema/index.ts';
import { gitShow, gitShowBytes, gitShowMany } from './git.ts';
import { GitHubClient, resolveGitHubAuth } from './github.ts';
import {
  applyArrangement,
  buildDiffIndex,
  validateChapterNarration,
  validateOverview,
  type DiffIndex,
  type Validation,
} from './narration.ts';
import { languageLabel, resolveLanguage, tryResolveLanguage } from './language.ts';
import { chapterParts, type ChapterParts } from './parts.ts';
import { parsePrRef, prKey, tourId } from './pr-ref.ts';
import { renderChapter, renderHunks, renderIndex, type ChapterPage } from './render.ts';
import { defaultCacheDir, TourStore } from './store.ts';
import { MAX_TEST_SOURCE_BYTES, MAX_TEST_SOURCES, testsKnown } from './tests.ts';
import { grammarsFor, syntaxEngine, syntaxLanguageOf, SYNTAX_MAX_CHARS, type SourcePair, type SyntaxEngine } from './syntax/index.ts';
import { buildTour, chaptersToNarrate, fetchPrDiff, narrationBatches, refreshStats, type FetchedDiff, type SyntaxSources } from './tour.ts';
import { NOISE_CATEGORIES, TOUR_FORMAT, type ChapterNarration, type Grouping, type PrRef, type Tour } from './types.ts';
import { checkUiTranslation, needsTranslation, UI_STRINGS, type UiKey } from './ui-strings.ts';
import { chapterMap, codeChapters } from './visuals.ts';

export interface TourServiceOptions {
  cacheDir?: string;
  store?: TourStore;
  client?: GitHubClient;
  /** Who writes the narration through this service, stored on the tour. */
  narrator?: string;
  /**
   * Version of the PullSo whose narration rules the narrator follows, stored on the tour. A
   * chapter's narration carries over to the tour of a later push only from the same version.
   */
  narratorVersion?: string;
  log?: (message: string) => void;
}

export interface TourStatus {
  id: string;
  status: Tour['status'];
  narrated: string[];
  missing: string[];
  batches: string[][];
}

export interface PrepareOptions {
  /** Rebuild the tour even if one exists for this head commit (drops its narration). */
  refresh?: boolean;
  /** The language the user named for this tour (code or name). The PR's tour keeps it; it is no default. */
  language?: string;
  /**
   * The user's language setting from the plugin options (code or name). Empty, or the
   * `${user_config.language}` placeholder that Claude Code leaves when the option is not set,
   * counts as no setting.
   */
  configuredLanguage?: string;
  /** Used when the user named no language and has no setting: the language Claude replies to them in. */
  fallbackLanguage?: string;
  /**
   * How the user asked to cut the chapters. The PR's tour keeps it, also after new commits;
   * asking for the other one builds the chapters again and drops the narration.
   */
  grouping?: Grouping;
}

/** Where the tour's language came from. */
export type LanguageSource = 'argument' | 'tour' | 'setting' | 'reply';

export interface PrepareResult {
  tour: Tour;
  reused: boolean;
  languageSource?: LanguageSource;
  /** The language setting is not a language PullSo knows, so it was ignored. */
  invalidSetting?: string;
  /** No language setting, and the user has not been told yet how to set one. */
  settingHint?: boolean;
  /**
   * The stored narration was in another language, or in one PullSo did not record, so it was
   * cleared to be written again.
   */
  languageChanged?: { from?: string };
  /** The stored tour was built by an older PullSo and was built again (its narration is gone). */
  rebuilt?: boolean;
  /** The user asked for chapters cut the other way, so they were built again (the narration is gone). */
  regrouped?: Grouping;
  /**
   * Chapters of a new tour whose hunks are the same as in the last narrated tour of the PR, so
   * they kept its narration: that tour's id and the chapters.
   */
  carried?: { from: string; chapters: string[] };
}

/**
 * Settings key for the language of the last tour prepared, which the home page uses. Older
 * PullSo versions kept the user's chosen narration default here; it is no longer one.
 */
const LAST_LANGUAGE_SETTING = 'language';
/** Settings key set once the user has been told how to set a language for every tour. */
const SETTING_HINT_SHOWN = 'language-setting-hint';

/** The value of the language option, or undefined when it is empty or was never set. */
function settingValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && !trimmed.includes('${') ? trimmed : undefined;
}

const uiSetting = (language: string) => `ui:${language}`;

/** How many earlier tours of a PR to look through for one whose narration can carry over. */
const CARRY_HISTORY = 10;

/** A stored UI translation: each text with the English source it was translated from. */
interface StoredTranslation {
  strings: Record<string, string>;
  source: Record<string, string>;
}

/** The stored UI translation for a language, read straight from the store (the server uses it too). */
export function readUiTranslation(store: TourStore, language: string): UiTranslation {
  if (!needsTranslation(language)) return { language, strings: {}, missing: [] };
  const raw = store.getSetting(uiSetting(language));
  const stored: StoredTranslation = raw ? (JSON.parse(raw) as StoredTranslation) : { strings: {}, source: {} };
  const strings: Partial<Record<UiKey, string>> = {};
  const missing: UiKey[] = [];
  for (const key of Object.keys(UI_STRINGS) as UiKey[]) {
    if (stored.strings[key] && stored.source[key] === UI_STRINGS[key]) strings[key] = stored.strings[key];
    else missing.push(key);
  }
  const updatedAt = store.settingUpdatedAt(uiSetting(language));
  return { language, strings, missing, ...(updatedAt ? { updatedAt } : {}) };
}

/** When Claude last stored interface texts for a language, so open pages can refresh. */
export function uiTranslationUpdatedAt(store: TourStore, language: string): string | undefined {
  return needsTranslation(language) ? store.settingUpdatedAt(uiSetting(language)) : undefined;
}

export interface UiTranslation {
  language: string;
  /** Up-to-date translated texts; anything missing falls back to English. */
  strings: Partial<Record<UiKey, string>>;
  /** Keys never translated, or whose English text changed since. */
  missing: UiKey[];
  updatedAt?: string;
}

/**
 * "careful" ranks a chapter against the rest of the PR. When careful chapters hold more than
 * half of the lines to review, the mark no longer tells the reviewer where to look.
 */
export function carefulShareWarning(tour: Tour, narrations: Tour['narrations']): string | undefined {
  const chapters = chaptersToNarrate(tour);
  if (chapters.length < 3) return undefined;
  const total = chapters.reduce((n, c) => n + c.lines, 0);
  const careful = chapters.filter((c) => narrations[c.id]?.attention === 'careful').reduce((n, c) => n + c.lines, 0);
  if (careful * 2 <= total) return undefined;
  return `Chapters marked "careful" now hold ${careful} of the ${total} lines to review. "careful" ranks chapters within this PR, so keep it for the few where a mistake would hurt most and mark the rest "normal" (resubmit a chapter to change it).`;
}

/** At most this many changed files are parsed; the rest are read line by line. */
const MAX_SYNTAX_FILES = 400;
/** Without a token GitHub allows 60 requests an hour: only this many files are read for parsing. */
const ANONYMOUS_SYNTAX_READS = 12;

/** Files bigger than this are not read to show more lines around a hunk. */
const MAX_HEAD_FILE_BYTES = 2_000_000;
const HEAD_FILE_CACHE = 40;
/** Images bigger than this are not shown, and the most image bytes kept in memory. */
export const MAX_IMAGE_BYTES = 10_000_000;
const IMAGE_CACHE_BYTES = 64_000_000;

interface Cached {
  tour: Tour;
  index?: DiffIndex;
}

/**
 * The one entry point both front ends use. The prepare/submit split keeps the LLM step
 * outside: the Claude Code plugin lets Claude in the session write the narration through
 * MCP tools, a CLI would do the same loop with a provider SDK. The validator is the same.
 */
export class TourService extends EventEmitter<{ updated: [Tour] }> {
  readonly store: TourStore;
  readonly cacheDir: string;
  private clientPromise: Promise<GitHubClient> | undefined;
  private readonly narrator: string;
  private readonly narratorVersion: string | undefined;
  private readonly log: (message: string) => void;
  private readonly cache = new Map<string, Cached>();
  /** Head versions of files the reader asked to see more of, most recently used last. */
  private readonly headFiles = new Map<string, Promise<string | undefined>>();
  /** Images at the base or head, most recently used last, with their sizes. */
  private readonly images = new Map<string, { bytes: Promise<Uint8Array | undefined>; size: number }>();
  /** The commit each tour's diff starts from, by tour id. */
  private readonly baseShas = new Map<string, Promise<string>>();

  constructor(options: TourServiceOptions = {}) {
    super();
    this.cacheDir = options.cacheDir ?? defaultCacheDir();
    this.store = options.store ?? TourStore.open(this.cacheDir);
    if (options.client) this.clientPromise = Promise.resolve(options.client);
    this.narrator = options.narrator ?? 'unknown';
    this.narratorVersion = options.narratorVersion;
    this.log = options.log ?? (() => {});
  }

  private client(): Promise<GitHubClient> {
    this.clientPromise ??= resolveGitHubAuth().then((auth) => {
      this.log(`GitHub token: ${auth.source}`);
      return new GitHubClient(auth);
    });
    return this.clientPromise;
  }

  /**
   * Fetches and analyses a PR, or reuses the stored tour for the same head commit. Asking for
   * another language than the stored tour's keeps its chapters but clears the narration.
   */
  async prepare(input: string, options: PrepareOptions = {}): Promise<PrepareResult> {
    const ref = parsePrRef(input);
    // Check the language before any network call, so a typo fails fast.
    const requested = options.language === undefined ? undefined : resolveLanguage(options.language).code;
    const setting = settingValue(options.configuredLanguage);
    const configured = tryResolveLanguage(setting)?.code;
    const client = await this.client();
    const pr = await client.getPullRequest(ref);
    // A pull request's tour keeps its language until the user names another one.
    const choose = (current: string | undefined): { language?: string; source?: LanguageSource } => {
      if (requested) return { language: requested, source: 'argument' };
      if (current) return { language: current, source: 'tour' };
      if (configured) return { language: configured, source: 'setting' };
      const reply = tryResolveLanguage(options.fallbackLanguage)?.code;
      return reply ? { language: reply, source: 'reply' } : {};
    };
    const finish = (result: PrepareResult, source: LanguageSource | undefined): PrepareResult => {
      if (result.tour.language) this.store.setSetting(LAST_LANGUAGE_SETTING, result.tour.language);
      const hint = !setting && this.store.getSetting(SETTING_HINT_SHOWN) === undefined;
      if (hint) this.store.setSetting(SETTING_HINT_SHOWN, 'shown');
      return {
        ...result,
        ...(source ? { languageSource: source } : {}),
        ...(setting && !configured ? { invalidSetting: setting } : {}),
        ...(hint ? { settingHint: true } : {}),
      };
    };
    const id = tourId(ref, pr.headSha);
    const stored = this.store.get(id);
    // A tour from an older PullSo lacks newer analysis (tests, comments): build it again.
    const outdated = stored !== undefined && stored.format !== TOUR_FORMAT;
    if (outdated) this.log(`the stored tour ${id} was built by an older PullSo; building it again`);
    const existing = outdated ? undefined : stored;
    const regroup = existing !== undefined && options.grouping !== undefined && options.grouping !== (existing.grouping ?? 'symbols');
    if (regroup) this.log(`building the chapters of ${id} again, by ${options.grouping === 'folders' ? 'folder' : 'symbol'}`);
    if (existing && !options.refresh && !regroup) {
      this.cache.set(id, { tour: existing });
      const narrated = Object.keys(existing.narrations).length > 0 || existing.overview !== undefined;
      const { language, source } = choose(existing.language);
      // Narration in another language, or in one nobody recorded, is written again.
      if (language && language !== existing.language && (narrated || requested)) {
        if (!narrated) return finish({ tour: this.save({ ...existing, language }), reused: true }, source);
        const { overview: _overview, ...rest } = existing;
        const tour = this.save({ ...rest, narrations: {}, status: 'prepared', language });
        return finish({ tour, reused: true, languageChanged: existing.language ? { from: existing.language } : {} }, source);
      }
      if (!existing.language && language) return finish({ tour: this.save({ ...existing, language }), reused: true }, source);
      return finish({ tour: existing, reused: true }, source);
    }
    // A new build keeps the language and grouping of the tour it replaces, or of the PR's tour before new commits.
    const previous = stored ?? this.store.latest(prKey(ref));
    const { language, source } = choose(previous?.language);
    const grouping = options.grouping ?? previous?.grouping ?? 'symbols';
    const fetched = await fetchPrDiff(ref, { client, cacheDir: this.cacheDir, pr, log: this.log });
    // A first pass says which files there are; the second reads them with their syntax.
    const first = buildTour(fetched);
    const syntax = await this.syntaxSources(client, ref, fetched, first.tour, grouping);
    const sources = await this.testSources(client, ref, fetched, first.tour, syntax?.texts);
    const prepared = buildTour(fetched, sources, syntax);
    const dependencies = await this.dependencies(client, ref, fetched, prepared.tour, prepared.lines);
    if (dependencies.length) prepared.tour.dependencies = dependencies;
    const schemas = await this.schemas(client, ref, fetched, prepared.tour, prepared.lines);
    if (schemas.length) prepared.tour.schemas = schemas;
    const capabilities = await this.capabilities(client, ref, fetched, prepared.tour, prepared.lines, syntax?.texts);
    if (capabilities.length) prepared.tour.capabilities = capabilities;
    prepared.tour.narrator = this.narrator;
    if (this.narratorVersion) prepared.tour.narratorVersion = this.narratorVersion;
    if (language) prepared.tour.language = language;
    if (grouping === 'folders') prepared.tour.grouping = 'folders';
    this.store.save(prepared);
    this.cache.set(id, { tour: prepared.tour });
    // New commits: chapters that did not change keep what was written for them.
    const kept = options.refresh || regroup ? { tour: prepared.tour } : this.carryOver(prepared.tour);
    this.emit('updated', kept.tour);
    return finish(
      {
        tour: kept.tour,
        reused: false,
        ...(outdated ? { rebuilt: true } : {}),
        ...(regroup ? { regrouped: grouping } : {}),
        ...(kept.carried ? { carried: kept.carried } : {}),
      },
      source,
    );
  }

  /**
   * Keeps the narration of the chapters whose hunks did not change since the last narrated
   * tour of the same PR, written in the same language, with the same grouping and the same
   * narration rules: what it says still holds, so only the other chapters are written again.
   * Each kept narration is checked against the new diff like a new one.
   */
  private carryOver(tour: Tour): { tour: Tour; carried?: { from: string; chapters: string[] } } {
    const previous = this.store
      .history(prKey(tour.pr), CARRY_HISTORY)
      .find(
        (t) =>
          t.id !== tour.id &&
          t.format === TOUR_FORMAT &&
          t.language === tour.language &&
          t.grouping === tour.grouping &&
          t.narratorVersion === tour.narratorVersion &&
          Object.keys(t.narrations).length > 0,
      );
    if (!previous) return { tour };
    const from = { id: previous.id, headSha: previous.pr.headSha };
    const candidates = carryNarration(previous, this.store.hunkHashes(previous), tour, this.store.hunkHashes(tour));
    const index = this.diffIndex(tour.id);
    const narrations: Tour['narrations'] = {};
    for (const candidate of candidates) {
      const checked = validateChapterNarration(tour, candidate.chapterId, candidate.narration, index);
      if (!checked.ok) {
        this.log(`not keeping the narration of ${candidate.fromChapterId} for ${candidate.chapterId}: ${checked.errors.join('; ')}`);
        continue;
      }
      narrations[candidate.chapterId] = { ...checked.value, narratedAt: candidate.narration.narratedAt, carriedFrom: previous.id };
    }
    const chapters = Object.keys(narrations);
    if (!chapters.length) return { tour: this.save({ ...tour, previous: from }) };
    this.log(`kept the narration of ${chapters.length} chapters from ${previous.id}`);
    return { tour: this.save({ ...tour, previous: from, narrations, status: 'narrating' }), carried: { from: previous.id, chapters } };
  }

  /** What the narrator corrects for a chapter the previous tour of the PR explained differently. */
  private draft(tour: Tour, chapterId: string): NarrationDraft | undefined {
    if (!tour.previous) return undefined;
    const previous = this.store.get(tour.previous.id);
    if (!previous) return undefined;
    return draftNarration(previous, this.store.hunkHashes(previous), tour, this.store.hunkHashes(tour), chapterId);
  }

  /**
   * Head versions of the test files the PR changes, so test bodies, setup and helpers outside
   * the diff can be read. One request per file (or a local `git show` for big PRs); a file
   * that cannot be read is simply left out.
   */
  private async testSources(client: GitHubClient, ref: PrRef, fetched: FetchedDiff, tour: Tour, known?: ReadonlyMap<string, SourcePair>): Promise<Map<string, string>> {
    const sources = new Map<string, string>();
    const wanted = tour.files
      .filter((f) => f.category === 'test' && f.status !== 'removed' && !f.binary && testsKnown(f.language))
      .slice(0, MAX_TEST_SOURCES)
      .map((f) => f.path)
      .filter((path) => {
        // Already read for the syntax analysis.
        const head = known?.get(path)?.head;
        if (head !== undefined && head.length <= MAX_TEST_SOURCE_BYTES) sources.set(path, head);
        return head === undefined;
      });
    const read = async (path: string) => {
      try {
        const text =
          fetched.source === 'git'
            ? await gitShow(this.cacheDir, ref.owner, ref.repo, fetched.pr.headSha, path)
            : await client.getFileText(ref, path, fetched.pr.headSha);
        if (text !== undefined && text.length <= MAX_TEST_SOURCE_BYTES) sources.set(path, text);
      } catch (error) {
        this.log(`could not read ${path} at head: ${(error as Error).message}`);
      }
    };
    for (let i = 0; i < wanted.length; i += 6) await Promise.all(wanted.slice(i, i + 6).map(read));
    if (sources.size) this.log(`read ${sources.size} test files in full`);
    return sources;
  }

  /**
   * Base and head of the changed files PullSo parses, for the syntax analysis: a few GraphQL
   * queries (or one local `git cat-file` for big PRs). Without a token, only small PRs are
   * read, one request per file. Nothing read means the tour is built line by line, as before.
   */
  private async syntaxSources(client: GitHubClient, ref: PrRef, fetched: FetchedDiff, tour: Tour, grouping: Grouping): Promise<SyntaxSources | undefined> {
    const files = tour.files
      .filter((f) => !NOISE_CATEGORIES.has(f.category) && f.category !== 'docs' && !f.binary && syntaxLanguageOf(f.path))
      .slice(0, MAX_SYNTAX_FILES);
    if (!files.length) return undefined;
    const started = performance.now();
    const base = await this.baseSha(tour);
    const head = fetched.pr.headSha;
    const wanted = files.flatMap((f) => [
      ...(f.status !== 'added' ? [{ sha: base, path: f.oldPath ?? f.path }] : []),
      ...(f.status !== 'removed' ? [{ sha: head, path: f.path }] : []),
    ]);
    let got = new Map<string, string>();
    try {
      if (fetched.source === 'git') got = await gitShowMany(this.cacheDir, ref.owner, ref.repo, wanted, SYNTAX_MAX_CHARS);
      else if (client.auth.token) got = await client.getFileTexts(ref, wanted, SYNTAX_MAX_CHARS);
      else if (wanted.length <= ANONYMOUS_SYNTAX_READS) {
        for (const { sha, path } of wanted) {
          const text = await client.getFileText(ref, path, sha).catch(() => undefined);
          if (text !== undefined && text.length <= SYNTAX_MAX_CHARS) got.set(`${sha}:${path}`, text);
        }
      } else this.log(`no GitHub token: reading ${files.length} files one by one would use too many requests, so they are read line by line`);
    } catch (error) {
      this.log(`could not read the changed files for the syntax analysis: ${(error as Error).message}`);
    }
    const texts = new Map<string, SourcePair>();
    for (const f of files) {
      const pair: SourcePair = {};
      const before = got.get(`${base}:${f.oldPath ?? f.path}`);
      const after = got.get(`${head}:${f.path}`);
      if (before !== undefined) pair.base = before;
      if (after !== undefined) pair.head = after;
      if (pair.base !== undefined || pair.head !== undefined) texts.set(f.path, pair);
    }
    if (!texts.size) return undefined;
    const languages = [...new Set(files.flatMap((f) => syntaxLanguageOf(f.path) ?? []))];
    try {
      const engine = await syntaxEngine(grammarsFor(languages));
      this.log(`read ${texts.size} of ${files.length} files to parse in ${Math.round(performance.now() - started)} ms`);
      return { engine, texts, log: this.log, grouping };
    } catch (error) {
      this.log(`could not load the parsers: ${(error as Error).message}; reading files line by line`);
      return undefined;
    }
  }

  /**
   * What the changed lockfiles mean in packages. Reads each modified lockfile at the head (the
   * base comes from the head and the diff), and at the base too only when the diff does not
   * fit the head.
   */
  private async dependencies(client: GitHubClient, ref: PrRef, fetched: FetchedDiff, tour: Tour, lines: Map<string, string[]>) {
    const files = lockfilesOf(tour);
    if (!files.length) return [];
    const read = async (path: string, sha: string) => {
      try {
        const text = fetched.source === 'git' ? await gitShow(this.cacheDir, ref.owner, ref.repo, sha, path) : await client.getFileText(ref, path, sha);
        return text !== undefined && text.length <= MAX_LOCKFILE_BYTES ? text : undefined;
      } catch (error) {
        this.log(`could not read ${path}: ${(error as Error).message}`);
        return undefined;
      }
    };
    const heads = new Map<string, string>();
    for (const file of files.filter((f) => f.status !== 'added' && f.status !== 'removed')) {
      const text = await read(file.path, fetched.pr.headSha);
      if (text !== undefined) heads.set(file.path, text);
    }
    let reports = dependencyReports(tour, lines, heads);
    const unread = reports.filter((r) => r.error).map((r) => tour.files.find((f) => f.id === r.fileId)!);
    if (unread.length) {
      const bases = new Map<string, string>();
      const sha = await this.baseSha(tour);
      for (const file of unread) {
        const text = await read(file.oldPath ?? file.path, sha);
        if (text !== undefined) bases.set(file.oldPath ?? file.path, text);
      }
      reports = dependencyReports(tour, lines, heads, bases);
    }
    this.log(`compared ${reports.filter((r) => !r.error).length} of ${files.length} lockfiles`);
    return reports;
  }

  /**
   * What the changed schema files and migrations do to the data model. Added files are read
   * from the diff; a modified schema at its head (its base comes from the head and the diff),
   * and a Drizzle snapshot from before the PR at the head too.
   */
  private async schemas(client: GitHubClient, ref: PrRef, fetched: FetchedDiff, tour: Tour, lines: Map<string, string[]>) {
    if (!touchesDataModel(tour)) return [];
    const cache = new Map<string, Promise<string | undefined>>();
    const read = (path: string, side: 'base' | 'head') => {
      const key = `${side}:${path}`;
      let text = cache.get(key);
      if (!text) {
        text = (async () => {
          try {
            const sha = side === 'head' ? fetched.pr.headSha : await this.baseSha(tour);
            const found = fetched.source === 'git' ? await gitShow(this.cacheDir, ref.owner, ref.repo, sha, path) : await client.getFileText(ref, path, sha);
            return found !== undefined && found.length <= MAX_SCHEMA_BYTES ? found : undefined;
          } catch (error) {
            this.log(`could not read ${path}: ${(error as Error).message}`);
            return undefined;
          }
        })();
        cache.set(key, text);
      }
      return text;
    };
    try {
      const reports = await schemaReports(tour, lines, read);
      if (reports.length) this.log(`read the data model from ${reports.length} schema files and migrations`);
      return reports;
    } catch (error) {
      this.log(`could not read the data model: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * What the changed CI workflows and agent configuration files can do now, compared with
   * before. Uses the texts the syntax analysis already read, and reads the rest as lockfiles are.
   */
  private async capabilities(client: GitHubClient, ref: PrRef, fetched: FetchedDiff, tour: Tour, lines: Map<string, string[]>, known?: ReadonlyMap<string, SourcePair>) {
    const files = capabilityFilesOf(tour);
    if (!files.length) return [];
    const read = async (path: string, sha: string) => {
      try {
        const text = fetched.source === 'git' ? await gitShow(this.cacheDir, ref.owner, ref.repo, sha, path) : await client.getFileText(ref, path, sha);
        return text !== undefined && text.length <= MAX_CAPABILITY_BYTES ? text : undefined;
      } catch (error) {
        this.log(`could not read ${path}: ${(error as Error).message}`);
        return undefined;
      }
    };
    const heads = new Map<string, string>();
    const bases = new Map<string, string>();
    for (const file of files) {
      const pair = known?.get(file.path);
      if (pair?.head !== undefined) heads.set(file.path, pair.head);
      if (pair?.base !== undefined) bases.set(file.oldPath ?? file.path, pair.base);
      if (file.status === 'added' || file.status === 'removed' || pair?.head !== undefined) continue;
      const text = await read(file.path, fetched.pr.headSha);
      if (text !== undefined) heads.set(file.path, text);
    }
    let engine: SyntaxEngine | undefined;
    if (files.some((f) => readsYaml(capabilityKind(f.path)!))) {
      try {
        engine = await syntaxEngine(['yaml']);
      } catch (error) {
        this.log(`could not load the YAML parser: ${(error as Error).message}`);
      }
    }
    let reports = capabilityReports(tour, lines, heads, bases, engine);
    const unread = reports.filter((r) => r.error === 'the file could not be read').map((r) => tour.files.find((f) => f.id === r.fileId)!);
    if (unread.length) {
      const sha = await this.baseSha(tour);
      for (const file of unread) {
        const text = await read(file.oldPath ?? file.path, sha);
        if (text !== undefined) bases.set(file.oldPath ?? file.path, text);
      }
      reports = capabilityReports(tour, lines, heads, bases, engine);
    }
    this.log(`compared what ${reports.filter((r) => !r.error).length} CI and agent files can do`);
    return reports;
  }

  /** The commit the PR's diff starts from: the merge base of its base and head. */
  private baseSha(tour: Tour): Promise<string> {
    if (tour.pr.mergeBaseSha) return Promise.resolve(tour.pr.mergeBaseSha);
    let sha = this.baseShas.get(tour.id);
    if (!sha) {
      const { owner, repo, number, baseSha, headSha } = tour.pr;
      sha = this.client()
        .then((client) => client.getMergeBase({ owner, repo, number }, baseSha, headSha))
        .catch((error: Error) => {
          this.log(`could not find the merge base: ${error.message}; using the base branch's commit`);
          return baseSha;
        });
      this.baseShas.set(tour.id, sha);
    }
    return sha;
  }

  /**
   * An image at the PR's base or head, for showing it before and after. Read on demand (from
   * the local git cache when it has the file, else one GitHub request) and kept for a while.
   */
  fileBytes(tour: Tour, side: 'base' | 'head', path: string): Promise<Uint8Array | undefined> {
    const key = `${tour.id}\0${side}\0${path}`;
    const hit = this.images.get(key);
    if (hit) {
      this.images.delete(key);
      this.images.set(key, hit);
      return hit.bytes;
    }
    const { owner, repo, number } = tour.pr;
    const entry = { size: 0, bytes: Promise.resolve<Uint8Array | undefined>(undefined) };
    entry.bytes = (async () => {
      try {
        const sha = side === 'head' ? tour.pr.headSha : await this.baseSha(tour);
        const local = tour.source === 'git' ? await gitShowBytes(this.cacheDir, owner, repo, sha, path, MAX_IMAGE_BYTES) : undefined;
        const bytes = local ?? (await (await this.client()).getFileBytes({ owner, repo, number }, path, sha, MAX_IMAGE_BYTES));
        entry.size = bytes?.length ?? 0;
        this.trimImages();
        return bytes;
      } catch (error) {
        this.log(`could not read ${path} at ${side}: ${(error as Error).message}`);
        this.images.delete(key);
        return undefined;
      }
    })();
    this.images.set(key, entry);
    return entry.bytes;
  }

  private trimImages() {
    let total = [...this.images.values()].reduce((n, e) => n + e.size, 0);
    for (const [key, entry] of this.images) {
      if (total <= IMAGE_CACHE_BYTES) break;
      this.images.delete(key);
      total -= entry.size;
    }
  }

  /** The head version of a changed test file, numbered, as the narrator reads it. */
  testFile(id: string, path: string, from = 1, to?: number): string {
    const tour = this.get(id);
    const file = tour.files.find((f) => f.path === path);
    if (!file || file.category !== 'test') {
      const paths = tour.files.filter((f) => f.category === 'test').map((f) => f.path);
      throw new Error(`${path} is not a test file this PR changes. Test files: ${paths.slice(0, 20).join(', ') || 'none'}`);
    }
    const source = this.store.source(id, path);
    if (source === undefined) return `PullSo could not read ${path} at the PR head; only its diff hunks are available (read_chapter or read_hunks).`;
    const lines = source.split('\n');
    const start = Math.max(1, from);
    const end = Math.min(lines.length, to ?? start + 399, start + 399);
    const width = String(end).length;
    const body = lines.slice(start - 1, end).map((line, i) => `${String(start + i).padStart(width)} | ${line}`);
    const more = end < lines.length ? `\n[Lines ${start}-${end} of ${lines.length}; call again with startLine=${end + 1} for more]` : '';
    return `${path} at the PR head (${lines.length} lines)\n${body.join('\n')}${more}`;
  }

  get(id: string): Tour {
    const cached = this.cache.get(id);
    if (cached) return cached.tour;
    const tour = this.store.get(id);
    if (!tour) throw new Error(`No tour ${id}. Run prepare_tour with the PR URL first.`);
    this.cache.set(id, { tour });
    return tour;
  }

  latest(owner: string, repo: string, number: number): Tour | undefined {
    return this.store.latest(prKey({ owner, repo, number }));
  }

  /**
   * A changed file at the PR's head, for showing more lines around a hunk. Read on demand
   * (from the local git cache for big PRs, else one GitHub request) and kept for a while.
   */
  headFile(tour: Tour, path: string): Promise<string | undefined> {
    const stored = this.store.source(tour.id, path);
    if (stored !== undefined) return Promise.resolve(stored);
    const key = `${tour.id}\0${path}`;
    const hit = this.headFiles.get(key);
    if (hit) {
      this.headFiles.delete(key);
      this.headFiles.set(key, hit);
      return hit;
    }
    const { owner, repo, number, headSha } = tour.pr;
    const read = (async () => {
      try {
        const text =
          tour.source === 'git'
            ? await gitShow(this.cacheDir, owner, repo, headSha, path)
            : await (await this.client()).getFileText({ owner, repo, number }, path, headSha);
        return text !== undefined && text.length <= MAX_HEAD_FILE_BYTES ? text : undefined;
      } catch (error) {
        this.log(`could not read ${path} at head: ${(error as Error).message}`);
        this.headFiles.delete(key);
        return undefined;
      }
    })();
    this.headFiles.set(key, read);
    if (this.headFiles.size > HEAD_FILE_CACHE) this.headFiles.delete(this.headFiles.keys().next().value!);
    return read;
  }

  /**
   * What the reader has open in a tour, as text for Claude: the PR, the page and, on a chapter,
   * the change at the top of their window with its lines, what the tour says about it and
   * their note on it. Without `pr`, the tour page they looked at last.
   */
  currentView(pr?: string, now = new Date()): string {
    const key = pr ? prKey(parsePrRef(pr)) : undefined;
    const view = this.store.view(key);
    if (!view) return key ? `The reader has not opened the tour of ${key} yet.` : 'The reader has not opened a PullSo tour page yet.';
    const tour = this.store.get(view.tourId);
    if (!tour) return `The page the reader looked at last belongs to a tour of ${view.prKey} that is no longer stored.`;
    const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(view.seenAt)) / 60_000));
    const ago = minutes < 1 ? 'less than a minute ago' : minutes < 120 ? `${minutes} minute${minutes === 1 ? '' : 's'} ago` : `${Math.round(minutes / 60)} hours ago`;
    const latest = this.store.latest(view.prKey);
    const lines = [
      `The reader is on the PullSo tour of ${tour.pr.url} ("${tour.pr.title}"), tour ${tour.id}. Last seen ${ago}.`,
      ...(minutes >= 30 ? ['That was a while ago: the page may be closed. If the question does not fit it, ask which change they mean.'] : []),
      ...(latest && latest.id !== tour.id ? [`That page shows an older tour: the PR has new commits since, in tour ${latest.id}.`] : []),
    ];
    const pages: Record<string, string> = {
      overview: 'Page: the overview (why the PR exists, what behaves differently, what could break, how the chapters connect).',
      files: 'Page: the list of changed files.',
      summary: 'Page: the closing summary (what to check, and their notes).',
    };
    const chapter = tour.chapters.find((c) => c.id === view.page);
    if (!chapter) return [...lines, pages[view.page] ?? `Page: ${view.page}.`].join('\n');
    const narration = tour.narrations[chapter.id];
    lines.push(`Page: chapter ${chapter.id}${narration ? ` "${narration.title}"` : ''}, ${chapter.lines} lines in ${chapter.hunkIds.length} changes. read_chapter reads all of it.`);
    const hunk = view.hunkId ? tour.hunks.find((h) => h.id === view.hunkId) : undefined;
    if (!hunk) {
      lines.push('PullSo does not know which change of the chapter is at the top of their window: the page sends it only with JavaScript on, once they scroll.');
      return lines.join('\n');
    }
    const end = hunk.newStart + Math.max(hunk.newLines, 1) - 1;
    lines.push(`At the top of their window: ${hunk.id}, ${hunk.path}, lines ${hunk.newStart}-${end} on the PR's head.`);
    const said = narration ? [...narration.points, ...narration.reviewFocus].filter((p) => p.cites.includes(hunk.id)) : [];
    if (said.length) lines.push('', 'What the tour says about it:', ...said.map((p) => `- ${p.text}`));
    const note = this.store.notes(tour).byHunk.get(hunk.id);
    if (note) lines.push('', `Their note on it: ${note.text}`);
    lines.push('', renderHunks(tour, [hunk.id], this.store.lines(tour.id, [hunk.id])));
    return lines.join('\n');
  }

  /** The reader's notes on the latest tour of a PR, as text for Claude. */
  notes(pr: string): string {
    const ref = parsePrRef(pr);
    const tour = this.store.latest(prKey(ref));
    if (!tour) throw new Error(`No tour for ${prKey(ref)}. Run prepare_tour with the PR URL first.`);
    const { byHunk, stale } = this.store.notes(tour);
    if (!byHunk.size && !stale.length) return `No notes on ${tour.pr.url} yet. The reader writes them on the tour page, under "Add a note" on each change.`;
    const chapterOf = new Map(tour.chapters.flatMap((c) => c.hunkIds.map((id) => [id, c.id] as const)));
    const lines = [`Notes the reader wrote on ${tour.pr.url} (tour ${tour.id}):`, ''];
    for (const hunk of tour.hunks) {
      const note = byHunk.get(hunk.id);
      if (!note) continue;
      const end = hunk.newStart + Math.max(hunk.newLines, 1) - 1;
      lines.push(`## ${hunk.id} (${chapterOf.get(hunk.id) ?? '?'}) ${hunk.path}, lines ${hunk.newStart}-${end} on the PR's head`, hunk.header, '', note.text, '');
    }
    if (stale.length) {
      lines.push('## Notes on changes that later commits replaced', '');
      for (const note of stale) lines.push(`- ${note.path} ${note.header} (written ${note.updatedAt}): ${note.text}`);
    }
    return lines.join('\n').trimEnd();
  }

  private diffIndex(id: string): DiffIndex {
    const tour = this.get(id);
    const cached = this.cache.get(id)!;
    cached.index ??= buildDiffIndex(tour, this.store.allLines(id, { skipNoise: tour }), this.store.sources(id));
    return cached.index;
  }

  private save(tour: Tour): Tour {
    const next = refreshStats(tour);
    this.store.update(next);
    const cached = this.cache.get(tour.id);
    this.cache.set(tour.id, cached ? { ...cached, tour: next } : { tour: next });
    this.emit('updated', next);
    return next;
  }

  index(id: string, page = 1): ChapterPage {
    const tour = this.get(id);
    return renderIndex(tour, page, undefined, this.parts(tour));
  }

  /** A huge PR's parts, which the index lists and the overview names. */
  private parts(tour: Tour): ChapterParts | undefined {
    const chapters = codeChapters(tour);
    return chapterParts(tour, chapterMap(tour, this.store.lines(tour.id, chapters.flatMap((c) => c.hunkIds))));
  }

  chapter(id: string, chapterId: string, page = 1): ChapterPage {
    const tour = this.get(id);
    const chapter = tour.chapters.find((c) => c.id === chapterId);
    if (!chapter) throw new Error(`No chapter ${chapterId} in ${id}. Chapters: ${tour.chapters.map((c) => c.id).join(', ')}`);
    if (chapter.kind === 'noise') {
      return { text: `${chapter.id} is ${chapter.autoTitle.toLowerCase()}: folded in the UI and not meant to be narrated line by line.`, page: 1, pages: 1 };
    }
    const kept = tour.narrations[chapter.id]?.carriedFrom;
    const draft = tour.previous && !kept && page <= 1 ? this.draft(tour, chapter.id) : undefined;
    const before = draft && tour.previous ? renderDraft(draft, tour.previous.headSha.slice(0, 7)) : [];
    return renderChapter(tour, chapter, this.store.lines(id, chapter.hunkIds), page, undefined, this.store.sources(id), before);
  }

  hunks(id: string, hunkIds: string[]): string {
    const tour = this.get(id);
    return renderHunks(tour, hunkIds.slice(0, 40), this.store.lines(id, hunkIds.slice(0, 40)));
  }

  arrange(id: string, input: unknown): Validation<{ tour: Tour; invalidated: string[] }> {
    const tour = this.get(id);
    const result = applyArrangement(tour, input);
    if (!result.ok) return result;
    const narrations = { ...tour.narrations };
    for (const chapterId of result.value.invalidated) delete narrations[chapterId];
    const next = this.save({ ...tour, chapters: result.value.chapters, narrations, status: 'narrating' });
    return { ok: true, value: { tour: next, invalidated: result.value.invalidated }, warnings: result.warnings };
  }

  submitChapter(id: string, chapterId: string, input: unknown): Validation<ChapterNarration> {
    const tour = this.get(id);
    const result = validateChapterNarration(tour, chapterId, input, this.diffIndex(id));
    if (!result.ok) return result;
    // After new commits, the page marks what the narration says that the previous tour did not.
    const narration = tour.previous ? { ...result.value, news: narrationNews(this.draft(tour, chapterId), result.value) } : result.value;
    const narrations = { ...tour.narrations, [chapterId]: narration };
    this.save({ ...tour, narrations, status: tour.status === 'ready' ? 'ready' : 'narrating' });
    const warning = result.value.attention === 'careful' ? carefulShareWarning(tour, narrations) : undefined;
    return warning ? { ...result, warnings: [...result.warnings, warning] } : result;
  }

  finish(id: string, input: unknown): Validation<Tour> {
    const tour = this.get(id);
    const result = validateOverview(tour, input, this.diffIndex(id), this.parts(tour)?.parts);
    if (!result.ok) return result;
    const next = this.save({ ...tour, overview: result.value, status: 'ready', narrator: this.narrator });
    return { ok: true, value: next, warnings: result.warnings };
  }

  status(id: string): TourStatus {
    const tour = this.get(id);
    const narratable = chaptersToNarrate(tour).map((c) => c.id);
    return {
      id,
      status: tour.status,
      narrated: narratable.filter((c) => tour.narrations[c]),
      missing: narratable.filter((c) => !tour.narrations[c]),
      batches: narrationBatches(tour),
    };
  }

  lines(id: string, hunkIds: string[]): Map<string, string[]> {
    return this.store.lines(id, hunkIds);
  }

  /** The stored UI translation for a language; English needs none. */
  uiTranslation(language: string): UiTranslation {
    return readUiTranslation(this.store, language);
  }

  /**
   * Stores Claude's translation of UI texts into a tour's language. Every missing key must be
   * there with the same values, plural forms and code spans as the English text.
   */
  submitUiTranslation(id: string, input: Record<string, unknown>): Validation<{ language: string; missing: UiKey[] }> {
    const language = this.get(id).language;
    if (!language || !needsTranslation(language)) {
      return { ok: false, errors: [`The tour language is ${language ? languageLabel(language) : 'not set'}; its interface needs no translation.`] };
    }
    const current = this.uiTranslation(language);
    const offered = Object.keys(input).filter((key): key is UiKey => key in UI_STRINGS);
    const keys = [...new Set([...current.missing, ...offered])];
    const errors = checkUiTranslation(keys, input);
    if (errors.length) return { ok: false, errors };
    const raw = this.store.getSetting(uiSetting(language));
    const stored: StoredTranslation = raw ? (JSON.parse(raw) as StoredTranslation) : { strings: {}, source: {} };
    for (const key of keys) {
      stored.strings[key] = (input[key] as string).trim();
      stored.source[key] = UI_STRINGS[key];
    }
    this.store.setSetting(uiSetting(language), JSON.stringify(stored));
    return { ok: true, value: { language, missing: this.uiTranslation(language).missing }, warnings: [] };
  }
}
