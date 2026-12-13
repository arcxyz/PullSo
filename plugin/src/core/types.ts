/**
 * Data model shared by every PullSo entry point (Claude Code plugin today, CLI later)
 * and by the web UI. Everything here is plain JSON so it can be stored and served as is.
 */
import type { Label } from './ui-strings.ts';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export interface PrInfo extends PrRef {
  url: string;
  title: string;
  body: string;
  author: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
  /** Commit the diff is computed against (merge base of base and head), when known. */
  mergeBaseSha?: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: number;
  createdAt: string;
  updatedAt: string;
}

/** How the file is treated by the tour. Noise categories are folded by default. */
export type FileCategory =
  | 'code'
  | 'test'
  | 'docs'
  | 'config'
  | 'generated'
  | 'lockfile'
  | 'vendored'
  | 'binary';

export const NOISE_CATEGORIES: ReadonlySet<FileCategory> = new Set([
  'generated',
  'lockfile',
  'vendored',
  'binary',
]);

export type FileStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'copied';

export interface FileChange {
  /** Stable id inside a tour, e.g. "F3". */
  id: string;
  path: string;
  oldPath?: string;
  status: FileStatus;
  category: FileCategory;
  /** Why the file got its category, e.g. "lockfile name" or ".gitattributes linguist-generated". */
  categoryReason?: string;
  language?: string;
  binary: boolean;
  additions: number;
  deletions: number;
  hunkIds: string[];
  /** The language PullSo parsed both versions of the file in; absent when it was read line by line. */
  syntax?: SyntaxLanguage;
}

/** The languages PullSo parses. Every other file is read line by line. */
export type SyntaxLanguage =
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'svelte'
  | 'vue'
  | 'python'
  | 'php'
  | 'css'
  | 'json'
  | 'yaml'
  | 'toml'
  | 'hcl'
  | 'bash'
  | 'go'
  | 'rust'
  | 'java'
  | 'csharp'
  | 'ruby'
  | 'cpp'
  | 'powershell';

export type SymbolKind =
  | 'function'
  | 'component'
  | 'method'
  | 'class'
  | 'struct'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable'
  | 'field'
  | 'namespace'
  | 'module'
  | 'trait'
  | 'impl'
  | 'macro'
  | 'props'
  | 'rule'
  | 'key'
  | 'resource'
  | 'output';

/**
 * How a definition changed: "declaration" when its signature (or a type's whole text) changed,
 * "body" when only what is inside did, "layout" when only spacing or comments did.
 */
export type SymbolChange = 'added' | 'removed' | 'declaration' | 'body' | 'layout' | 'moved' | 'moved-edited';

/** How changed code uses a name. */
export type UseKind = 'call' | 'type' | 'inheritance' | 'import' | 'reference';

/** How chapters are cut: by what the changes define and use (the default, for parsed code), or by folder. */
export type Grouping = 'symbols' | 'folders';

/** A definition the PR adds, removes or changes. */
export interface TourSymbol {
  /** Stable id inside a tour, e.g. "S4". */
  id: string;
  name: string;
  /** With its enclosing definitions: "Cart.total". */
  qname: string;
  kind: SymbolKind;
  fileId: string;
  change: SymbolChange;
  /** Part of the file's public surface: exported, public, or a component's props. */
  exported: boolean;
  /** Line of the definition's name: in the head, or in the base for a removed one. */
  line: number;
  /** Hunks whose changed lines fall in it, in order. */
  hunkIds: string[];
  /** The enclosing definition, when it changed too. */
  parent?: string;
  /** Its declaration (without the body) in the base and in the head. */
  before?: string;
  after?: string;
  /** For a definition moved between files: the file it came from, or went to. */
  movedFrom?: string;
  movedTo?: string;
  /**
   * For a definition moved with edits, on its new side: only what changed, as unified diff
   * lines whose `@@` headers count lines in the old and the new file.
   */
  edits?: string[];
}

/** Hunk `hunkId` uses symbol `symbol`, which other hunks change. */
export interface SymbolUse {
  symbol: string;
  hunkId: string;
  /** How the hunk uses it, most telling first: inheritance, call, type, import, reference. */
  kinds: UseKind[];
  /** Matched by name only, with no import or enclosing class to back it. */
  doubtful?: boolean;
  /** The changed symbol whose code holds the use, when there is one. */
  by?: string;
}

/**
 * Changed definition `from` calls changed definition `to`, or passes it on, somewhere in its
 * code: on a changed line or not.
 */
export interface SymbolCall {
  from: string;
  to: string;
  /** call, or reference (passed on, as a callback or a handler, without being called there). */
  kinds: UseKind[];
  /**
   * Where the code makes it: only in the head (the PR adds the call), only in the base (the PR
   * removes it), or in both. The base side is matched by name: `from` used that name before.
   */
  side: 'head' | 'base' | 'both';
  /** A line that makes the call changes. */
  edited?: boolean;
  /** Matched by name only, with no import or enclosing class to back it. */
  doubtful?: boolean;
}

/** What a hunk's changed lines outside every changed definition are. */
export type HunkScope = 'imports' | 'top-level';

/** A deterministic fact about a hunk. The LLM explains facts; it does not have to discover them. */
export type FlagKind =
  | 'migration'
  | 'data-deletion'
  | 'security'
  | 'money'
  | 'test-removed'
  | 'test-skipped'
  | 'assertions-removed'
  | 'api-change'
  | 'dependency'
  | 'agent-config'
  | 'hidden-characters'
  | 'ci'
  | 'config'
  | 'concurrency'
  | 'error-handling'
  | 'test-focused'
  | 'expectation-changed'
  | 'check-suppressed'
  | 'commented-out-code'
  | 'still-used';

export interface Flag {
  kind: FlagKind;
  /** Short human-readable evidence, e.g. "DROP TABLE users" or "path matches billing/". */
  detail: string;
  /** The same evidence as a catalog label, so the UI can show it in the tour's language. */
  note?: Label;
}

/** "comments": every changed line only touches a comment (directives such as `@ts-ignore` are code). */
export type HunkKind = 'change' | 'moved' | 'whitespace' | 'comments' | 'noise';

export interface Hunk {
  /** Stable id inside a tour, e.g. "H17". The LLM cites these ids. */
  id: string;
  fileId: string;
  path: string;
  /** Original "@@ -a,b +c,d @@ context" header, recomputed for split segments. */
  header: string;
  /** Function or section name git printed after the @@ header, if any. */
  context: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Raw diff lines including their prefix (' ', '+', '-' or '\\'). */
  lines: string[];
  additions: number;
  deletions: number;
  kind: HunkKind;
  /** Changed lines that also appear elsewhere in the PR on the other side (moved code). */
  movedLines: number;
  flags: Flag[];
  /** Symbols defined or redefined by the added lines. */
  defines: string[];
  /** Ids of the tour symbols the hunk changes, when its file was parsed. */
  symbols?: string[];
  /** What its changed lines outside those symbols are. */
  scope?: HunkScope;
  /** Some changed lines are where the parser could not read the file: what it says about them may be wrong. */
  uncertain?: boolean;
  /** Part number when a very large hunk was split into segments (1-based). */
  segment?: number;
  /** Indexes into `lines` of lines that only hold a comment, which the reviewer may fold. */
  comments?: number[];
}

/** Hunk without its lines, as stored in tour metadata and sent to the UI index. */
export type HunkMeta = Omit<Hunk, 'lines'>;

export type ChapterKind = 'change' | 'tests' | 'docs' | 'mechanical' | 'noise';

export type RiskLevel = 'high' | 'medium' | 'normal' | 'low';

export interface Chapter {
  /** Stable id inside a tour, e.g. "C4". */
  id: string;
  kind: ChapterKind;
  /** Deterministic title (paths); the narration replaces it in the UI. */
  autoTitle: string;
  /** autoTitle as a catalog label; absent when the title is just a path or came from the narrator. */
  autoLabel?: Label;
  /** Why these hunks were grouped together. */
  reason: string;
  /** reason as catalog labels, joined with "; ". */
  why?: Label[];
  risk: RiskLevel;
  hunkIds: string[];
  /** Changed lines (additions + deletions). */
  lines: number;
}

export interface Point {
  text: string;
  /** Hunk ids the point is about. Validated against the diff. */
  cites: string[];
  /** Optional literal fragment of a cited hunk. Validated against the diff. */
  quote?: string;
  /** Optional mechanics behind the claim, shown folded under it. */
  detail?: string;
}

export type Attention = 'careful' | 'normal' | 'skim';

/** What one test really checks, in the narrator's words. */
export interface TestNarration {
  /** Test id, e.g. "T3". */
  test: string;
  /** What the test's assertions verify, not what its name says. */
  checks: string;
  /** Set when the test checks less than its name promises, or something looks off. */
  concern?: string;
}

export interface ChapterNarration {
  title: string;
  /** One sentence: what changes and why it matters. Tours narrated before 2026-11-25 have two or three. */
  summary: string;
  points: Point[];
  reviewFocus: Point[];
  attention: Attention;
  /** One entry per added or changed test of the chapter. */
  tests?: TestNarration[];
  /** At most one diagram or table, when it replaces points the reader would have to put together. */
  visual?: Visual;
  narratedAt: string;
  /**
   * Set when the narration was written for an earlier tour of the same PR, whose chapter had
   * exactly the same hunks, and kept after new commits: that tour's id.
   */
  carriedFrom?: string;
  /** What this narration says that the previous tour of the same PR did not, when the tour has one. */
  news?: NarrationNews;
}

/**
 * What a chapter's narration says that the previous tour of the same PR did not: the page marks
 * it as new since that tour's commit. Wording that stayed the same is not marked.
 */
export interface NarrationNews {
  /** No chapter of the previous tour had any of this chapter's files. */
  chapter?: true;
  summary?: true;
  /** Indexes of the points and review focus items that are new or reworded. */
  points: number[];
  reviewFocus: number[];
  /** Ids of the tests whose entry is new or reworded. */
  tests: string[];
  visual?: true;
}

/** Calls or messages that cross files, in order, drawn as a sequence diagram with a list beside it. */
export interface SequenceVisual {
  kind: 'sequence';
  caption: string;
  participants: string[];
  steps: Array<{ from: string; to: string; text: string; cites: string[] }>;
}

/** Cases and what each leads to, as a table. */
export interface TableVisual {
  kind: 'table';
  caption: string;
  columns: string[];
  rows: Array<{ cells: string[]; cites: string[] }>;
}

export type Visual = SequenceVisual | TableVisual;

export type TestStatus = 'added' | 'changed' | 'removed';

/** Deterministic remarks about one test case. */
export type TestWarningKind =
  | 'no-assertions'
  | 'weak-assertions'
  | 'snapshot-only'
  | 'snapshot-updated'
  | 'focused'
  | 'skipped'
  | 'expectation-changed';

export interface TestWarning {
  kind: TestWarningKind;
  /** Evidence, e.g. "toBe(3) → toBe(4)". */
  detail?: string;
}

/** One test case (an `it`, a `def test_`, a `func TestX`…) that the PR adds, changes or removes. */
export interface TestCase {
  /** Stable id inside a tour, e.g. "T3". */
  id: string;
  fileId: string;
  /** The test's title or function name, exactly as written. */
  name: string;
  /** Enclosing suites (describe, class), outermost first. */
  suite: string[];
  status: TestStatus;
  /** Hunks that add, change or remove the test; the first one holds its start when it is in the diff. */
  hunkIds: string[];
  /** First line of the test: in the head file, or in the base file for a removed test. */
  line: number;
  /** Lines in the test body as PullSo saw it. */
  length: number;
  /** Assertion lines in the test body (head version; base version for a removed test). */
  assertions: number;
  warnings: TestWarning[];
  /** Symbols defined or changed by code hunks of this PR that the test body mentions. */
  mentions: Array<{ symbol: string; hunkId: string }>;
  /** False when part of the body is outside what PullSo could read. */
  complete: boolean;
}

export interface Overview {
  intent: string;
  behaviorChanges: Point[];
  mayBreak: Point[];
  notVerified: string[];
  /** Names of a huge PR's parts, each kept with the chapters it was given for. */
  parts?: PartName[];
  writtenAt: string;
}

/** Claude's name for one part of a huge PR. A part with other chapters is another part, so it loses the name. */
export interface PartName {
  chapters: string[];
  title: string;
}

export type TourStatus = 'prepared' | 'narrating' | 'ready';

export interface TourStats {
  files: number;
  hunks: number;
  /** Additions + deletions over every file. */
  changedLines: number;
  /** Changed lines in generated, lock, vendored and binary files. */
  noiseLines: number;
  /** Changed lines detected as moved, whitespace-only or comment-only. */
  mechanicalLines: number;
  /** Changed lines left to actually read. */
  reviewLines: number;
  /** Lines in chapters with high or medium risk. */
  riskLines: number;
  /** Lines to review that are in test files. */
  testLines?: number;
}

/** Version of the analysis a tour was built with; older stored tours are rebuilt. */
export const TOUR_FORMAT = 6;

export interface Tour {
  /** "owner/repo/number/headSha12". */
  id: string;
  /** TOUR_FORMAT of the PullSo that built it; absent before tests and comments were analysed. */
  format?: number;
  pr: PrInfo;
  source: 'api' | 'git';
  createdAt: string;
  status: TourStatus;
  stats: TourStats;
  files: FileChange[];
  hunks: HunkMeta[];
  chapters: Chapter[];
  narrations: Record<string, ChapterNarration>;
  overview?: Overview;
  /** BCP 47 code of the language the narration is written in, e.g. "es". */
  language?: string;
  /** Set when the user asked for chapters by folder; otherwise parsed code is grouped by symbol. */
  grouping?: 'folders';
  /** Who wrote the narration, e.g. "claude-code" or "anthropic-api". */
  narrator?: string;
  /** Version of the PullSo whose narration rules the narration follows. Narration carries over to a newer tour only with the same version. */
  narratorVersion?: string;
  /**
   * The earlier tour of the same PR whose narration this one starts from: chapters with the same
   * changes keep it, and the narrator corrects it for the others.
   */
  previous?: { id: string; headSha: string };
  /** Test cases the PR adds, changes or removes, in file order. */
  tests?: TestCase[];
  /** Ids of changed code files that no test in the PR mentions, imports or sits next to. */
  untested?: string[];
  /** Packages each changed lockfile adds, removes or moves to another version. */
  dependencies?: DependencyReport[];
  /** What each changed database schema file does to the tables, columns and enums. */
  schemas?: SchemaReport[];
  /** What each changed CI workflow or agent configuration file can do now that it could not before, and the reverse. */
  capabilities?: CapabilityReport[];
  /** Definitions the PR adds, removes or changes, in the files PullSo parsed. */
  symbols?: TourSymbol[];
  /** Hunks that use a symbol other hunks change. */
  uses?: SymbolUse[];
  /** Calls between the changed definitions. Set whenever `symbols` is, so a tour from before it has none. */
  calls?: SymbolCall[];
}

export type DependencyChangeKind = 'added' | 'removed' | 'upgraded' | 'downgraded' | 'changed';

/** One package whose locked versions the PR changes. */
export interface DependencyChange {
  name: string;
  kind: DependencyChangeKind;
  /** Versions at the base and at the head, lowest first. */
  from: string[];
  to: string[];
  /** A new major version (or a new minor below 1.0), which may break the code that uses it. */
  major?: boolean;
  /** Listed by the project itself (a manifest or workspace), not only pulled in by another package. */
  direct?: boolean;
  /** Only a development dependency. */
  dev?: boolean;
  /** Runs an install script now and did not before (or is new and runs one). */
  installScript?: boolean;
  /** Comes from outside the package registry now (a git URL, a tarball, a path) and did not before. */
  source?: string;
}

/** What one lockfile's change means in packages. */
export interface DependencyReport {
  fileId: string;
  path: string;
  /** npm, pnpm, yarn, bun, cargo, uv, poetry, go, composer or bundler. */
  manager: string;
  changes: DependencyChange[];
  /** Why the lockfile could not be compared, when it could not. */
  error?: string;
}

/** Why PullSo asks the reviewer to look at a change of the data model. */
export type SchemaRisk =
  | 'drops-data'
  | 'required-no-default'
  | 'now-required'
  | 'type-changed'
  | 'redefined'
  | 'new-unique'
  | 'new-rule'
  | 'enum-value-removed';

/** A table, column, relation, index, enum, enum value or write of rows that a schema change adds, removes or changes. */
export interface SchemaChange {
  aspect: 'model' | 'field' | 'relation' | 'index' | 'enum' | 'enum-value' | 'data';
  change: 'added' | 'removed' | 'changed';
  /** The model (table) or enum it belongs to, or that it is; empty for an index dropped by name alone. */
  model: string;
  /** The field, the index as written, the enum value, or the statement that writes rows (UPDATE); absent for the model or enum itself. */
  name?: string;
  /** How it is declared before and after: "String? @unique", or the model's name and table. A table SQLite copies to change it is "rebuilt". */
  from?: string;
  to?: string;
  /** Set when the change needs a careful look for the data already stored, found by code. */
  risk?: SchemaRisk;
}

/** Where a data model report comes from. */
export type SchemaSource = 'prisma' | 'drizzle' | 'sql' | 'laravel' | 'kysely';

/** What one changed schema file or migration does to the data model. */
export interface SchemaReport {
  /** The file the card stands above: the schema, the first migration of a Drizzle change, or the migration itself. */
  fileId: string;
  path: string;
  kind: SchemaSource;
  /**
   * `versions`: the tables before and after were compared (a schema file, Drizzle snapshots,
   * a schema dump). `statements`: only the migration's statements were read, so tables it does
   * not create are taken to hold rows.
   */
  basis: 'versions' | 'statements';
  changes: SchemaChange[];
  /** Fields the PR leaves as they were, by changed model. */
  unchanged: Record<string, number>;
  /** Migration files the PR adds next to the schema. */
  migrations: string[];
  /** Statements PullSo did not turn into changes (functions, triggers, policies), by their first words. */
  skipped?: string[];
  /** An existing migration was edited: databases that already ran it do not get the change. */
  edited?: boolean;
  /** Why the file could not be compared, when it could not. */
  error?: string;
}

/** Which kind of file a capability report reads. */
export type CapabilityKind = 'workflow' | 'action' | 'agent-settings' | 'mcp' | 'plugin' | 'hooks' | 'agent-tools';

/** One thing a CI workflow or an agent configuration lets run, use or reach. */
export type CapabilityAspect =
  | 'trigger'
  | 'permission'
  | 'secret'
  | 'action'
  | 'ignored-failure'
  | 'download-run'
  | 'untrusted-input'
  | 'pr-checkout'
  | 'allow'
  | 'ask'
  | 'deny'
  | 'mode'
  | 'directory'
  | 'hook'
  | 'env'
  | 'mcp-server'
  | 'tool'
  | 'command';

/** Why PullSo asks the reviewer to look at a capability change. */
export type CapabilityRisk =
  | 'privileged-trigger'
  | 'write'
  | 'all-secrets'
  | 'unpinned'
  | 'ignores-failure'
  | 'download-run'
  | 'untrusted-input'
  | 'pr-code'
  | 'broad-rule'
  | 'deny-removed'
  | 'bypass'
  | 'runs-command'
  | 'new-server'
  | 'all-tools';

/** A capability the PR adds, removes or changes in one file. */
export interface CapabilityChange {
  aspect: CapabilityAspect;
  change: 'added' | 'removed' | 'changed';
  /** What it names: an event, a permission scope, a secret, an action, a rule, a server. */
  name: string;
  /** Its value before and after, when it has one other than its name (a level, a version, a command). */
  from?: string;
  to?: string;
  /** The job, step or event it belongs to. */
  where?: string;
  /** Set when the change needs a careful look, found by code. */
  risk?: CapabilityRisk;
}

/** What one CI workflow or agent configuration file can do after the PR, compared with before. */
export interface CapabilityReport {
  fileId: string;
  path: string;
  kind: CapabilityKind;
  changes: CapabilityChange[];
  /** Why the file could not be compared, when it could not. */
  error?: string;
}

/** A tour plus the diff lines of every hunk, as built by prepare(). */
export interface PreparedTour {
  tour: Tour;
  lines: Map<string, string[]>;
  /** Head contents of changed test files, keyed by path, when PullSo could read them. */
  sources?: Map<string, string>;
}
