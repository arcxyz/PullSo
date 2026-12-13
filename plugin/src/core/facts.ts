import { SUPPRESSION } from './comments.ts';
import type { FileChange, Flag, FlagKind, Hunk, RiskLevel } from './types.ts';
import { formatLabel, label, UI_STRINGS, type Label } from './ui-strings.ts';

export const FLAG_RISK: Record<FlagKind, RiskLevel> = {
  migration: 'high',
  'data-deletion': 'high',
  security: 'high',
  money: 'high',
  'test-removed': 'high',
  'test-skipped': 'high',
  'assertions-removed': 'high',
  'api-change': 'medium',
  dependency: 'medium',
  ci: 'medium',
  config: 'medium',
  concurrency: 'medium',
  'error-handling': 'medium',
  'test-focused': 'high',
  'expectation-changed': 'medium',
  'check-suppressed': 'medium',
  'commented-out-code': 'normal',
  'agent-config': 'high',
  'hidden-characters': 'high',
  'still-used': 'high',
};

/** English label of each fact kind, from the UI catalog. */
export const FLAG_LABEL = Object.fromEntries(
  (Object.keys(FLAG_RISK) as FlagKind[]).map((kind) => [kind, UI_STRINGS[`flag.${kind}`]]),
) as Record<FlagKind, string>;

const added = (h: Pick<Hunk, 'lines'>) => h.lines.filter((l) => l.startsWith('+')).map((l) => l.slice(1));
const removed = (h: Pick<Hunk, 'lines'>) => h.lines.filter((l) => l.startsWith('-')).map((l) => l.slice(1));

function firstMatches(lines: string[], re: RegExp, max = 3): string[] {
  const found = new Set<string>();
  const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const line of lines) {
    for (const match of line.matchAll(global)) {
      found.add(match[0].trim());
      if (found.size >= max) return [...found];
    }
  }
  return [...found];
}

/** A database schema that migrations are made from: a change to it changes the tables. */
const SCHEMA_PATH = /\.prisma$/i;
/** Drizzle declares tables in TypeScript: `pgTable('users', { email: text('email').notNull() })`. */
const DRIZZLE_TABLE = /\b(pg|mysql|sqlite|singlestore)(Table|Enum|View|MaterializedView|Schema)\s*\(/;
const DRIZZLE_COLUMN = /\b\w+\(\s*["'`]\w+["'`][^)]*\)(\.\w+\([^)]*\))*\.(notNull|primaryKey|unique|references|default|defaultNow|defaultRandom|\$defaultFn|\$onUpdate|array)\(/;
const DB_PATH = /(^|\/)(schemas?|db|database|drizzle|tables?|models?)(\/|\.|[-_])/i;

/**
 * Whether a hunk changes Drizzle tables: it sits in a `pgTable(…)` (or MySQL, SQLite,
 * SingleStore) declaration, or changes column builders in a file of the database code.
 */
export function isDrizzleSchemaHunk(hunk: Pick<Hunk, 'lines' | 'path'> & { context?: string }): boolean {
  if (!/\.(m|c)?[jt]sx?$/.test(hunk.path)) return false;
  const changed = hunk.lines.filter((l) => l[0] === '+' || l[0] === '-');
  if (!changed.length) return false;
  if (DRIZZLE_TABLE.test(hunk.context ?? '') || changed.some((l) => DRIZZLE_TABLE.test(l))) return true;
  return DB_PATH.test(hunk.path) && changed.some((l) => DRIZZLE_COLUMN.test(l)) && hunk.lines.some((l) => DRIZZLE_TABLE.test(l) || DRIZZLE_COLUMN.test(l));
}
const MIGRATION_PATH = /(^|\/)(migrations?|migrate|schema-migrations|alembic\/versions|db\/migrate)\/|\.sql$/i;
const DATA_DELETION = /\b(DROP\s+(?:TABLE|COLUMN|INDEX|SCHEMA|DATABASE|TYPE)|TRUNCATE(?:\s+TABLE)?|DELETE\s+FROM|ALTER\s+TABLE\s+\S+\s+DROP)\b|\.(dropTable|dropColumn|deleteMany|truncate)\(/i;
const SECURITY_PATH = /(^|\/)[^/]*(auth|permission|rbac|acl|security|crypto|session|oauth|jwt|csrf|secret|credential|policy|policies)[^/]*(\/|\.)/i;
const SECURITY_WORDS = /\b(password|passwd|secrets?|authori[sz]\w*|authenticat\w*|permissions?|privileges?|isAdmin|rbac|acl|csrf|jwt|oauth|sessions?|encrypt\w*|decrypt\w*|hmac|signatures?|saniti[sz]\w*|api[_-]?keys?|access[_-]?tokens?|bearer|cookies?)\b/i;
const MONEY_PATH = /(^|\/)[^/]*(billing|payments?|invoices?|pricing|checkout|subscriptions?|stripe|paddle|wallet|refunds?|quotas?|trials?)[^/]*(\/|\.)/i;
const MONEY_WORDS = /\b(prices?|pricing|billing|invoices?|payments?|charges?|refunds?|stripe|subscriptions?|credits?|currency|quotas?|trials?|paid|unpaid|checkout)\b/i;
const TEST_DEFINITION = /\b(it|test|describe|context|scenario)\s*(\.each\s*\([^)]*\))?\s*\(|^\s*def test_\w+|^\s*func Test\w+/;
const TEST_SKIP = /\b(?:it|test|describe)\.(?:skip|todo|fixme)\b|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.(?:skip|xfail)|\bt\.Skip\(|@Disabled\b|@Ignore\b/;
const TEST_FOCUS = /\b(?:it|test|describe|context|suite)\.only\s*\(|\b(?:fit|fdescribe|fcontext)\s*\(/;
/** A line that checks something in a test, in the common frameworks. */
export const ASSERTION =
  /\bexpect\s*\(|\bassert\w*!?\s*[(.]|^\s*assert\s|\bshould\b[.(]|\.to(?:Be|Equal|Match|Throw|Have|Contain|Strict|Satisfy|Reject|Resolve)\w*\s*\(|\bt\.(?:Error|Fatal)f?\(|\b(?:require|assert)\.\w+\(|\bXCTAssert\w*\s*\(|\bassertThat\s*\(|\b(?:refute|assert)_\w*|\bself\.assert\w+\(|\bAssert\.\w+\(|\bexpectTypeOf\b|\bassertType\b|\bExpect<|\bEqual<|@ts-expect-error\b/;
const CONCURRENCY = /\b(mutex|semaphore|locks?|unlock|Promise\.(?:all|race|any|allSettled)|setTimeout|setInterval|retry|retries|backoff|cooldown|rate[_-]?limit\w*|throttle|debounce|concurren\w*|race|atomic\w*|transaction|deadlock|AbortController|signal)\b/;
const ERROR_HANDLING = /\b(catch|throw|except|rescue|finally|onError|reject)\b/;
const DEPENDENCY_LINE = /^\s*"(?:@[\w.-]+\/)?[\w.-]+"\s*:\s*"(?:[~^<>=]*\d|workspace:|npm:|catalog:|\*|latest|github:|file:|link:)/;
const DEPENDENCY_FILES = /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|build\.gradle(\.kts)?|pom\.xml)$/;
/**
 * Files that AI coding agents read as instructions, or that set what they may do and which
 * tools they get: a change here steers every later agent run in the repository.
 */
export const AGENT_CONFIG_PATH =
  /(^|\/)(CLAUDE(\.local)?\.md|AGENTS?\.md|GEMINI\.md|SKILL\.md|\.cursorrules|\.windsurfrules|\.clinerules|\.mcp\.json|\.aider\.conf\.ya?ml|opencode\.jsonc?)$|(^|\/)\.(claude|cursor|windsurf|clinerules|codex|gemini|roo|kiro|junie|continue|opencode)\/|(^|\/)\.github\/(copilot-instructions\.md$|instructions\/|prompts\/|chatmodes\/|agents\/)|(^|\/)\.vscode\/mcp\.json$|\.(prompt|instructions|chatmode|agent)\.md$/;

/**
 * Characters a reader cannot see: zero-width spaces and joiners, bidirectional controls
 * (the "Trojan Source" trick) and Unicode tag characters, which can carry hidden text for
 * an LLM. A byte order mark only counts away from the start of a line.
 */
export const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u{E0000}-\u{E007F}]|(?<!^)\uFEFF/gu;

/** What may sit on both sides of a joiner that belongs there: emoji, or letters of a script that joins them. */
const JOINABLE = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}]|(?![\p{Script=Latin}\p{Script=Common}])[\p{L}\p{M}]/u;
/** Flag emoji of a region, such as England's: a black flag, tag letters and a cancel tag. */
const FLAG_TAGS = /\u{1F3F4}[\u{E0061}-\u{E007A}]{1,6}\u{E007F}/gu;

/**
 * Whether the invisible character INVISIBLE found at `index` hides something. Not when it is
 * a joiner inside an emoji (👨‍👩‍👧) or a word in a script that needs one (Persian, Hindi…), or
 * a tag of a regional flag emoji.
 */
export function hiddenAt(text: string, index: number): boolean {
  const char = text[index];
  if (char === '\u200C' || char === '\u200D') {
    const before = [...text.slice(Math.max(0, index - 2), index)].at(-1) ?? '';
    const after = String.fromCodePoint(text.codePointAt(index + 1) ?? 32);
    return !(JOINABLE.test(before) && JOINABLE.test(after));
  }
  if ((text.codePointAt(index) ?? 0) >= 0xe0000) {
    for (const flag of text.matchAll(FLAG_TAGS)) if (index > flag.index && index < flag.index + flag[0].length) return false;
  }
  return true;
}

/** "U+200B" for each kind of invisible character in `lines`, in order of first appearance. */
export function invisibleCodes(lines: readonly string[]): string[] {
  const codes = new Set<string>();
  for (const line of lines) {
    for (const match of line.matchAll(INVISIBLE)) if (hiddenAt(line, match.index)) codes.add(codePoint(match[0]));
  }
  return [...codes];
}

export const codePoint = (char: string) => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

const CI_PATH = /(^|\/)(\.github\/workflows\/|\.github\/actions\/|\.gitlab-ci\.ya?ml$|\.circleci\/|azure-pipelines\.ya?ml$|Jenkinsfile$|\.buildkite\/)/;

const DEFINITION_RES: RegExp[] = [
  // JS / TS / Svelte
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/,
  /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  // Python
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/,
  // Go
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/,
  // Rust
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/,
];

const EXPORTED = /^\s*export\s+|^\s*pub\s+|^func\s+[A-Z]|^type\s+[A-Z]/;

export function definedSymbols(lines: string[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    for (const re of DEFINITION_RES) {
      const match = re.exec(line);
      if (match?.[1] && match[1].length >= 3) {
        names.add(match[1]);
        break;
      }
    }
  }
  return [...names];
}

/** Exported definitions on these lines, by name, with the line squeezed to single spaces. */
export function exportedDefinitions(lines: string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of lines) {
    if (!EXPORTED.test(line)) continue;
    for (const re of DEFINITION_RES) {
      const match = re.exec(line);
      if (match?.[1]) {
        result.set(match[1], line.trim().replace(/\s+/g, ' '));
        break;
      }
    }
  }
  return result;
}

const squeeze = (line: string) => line.trim().replace(/\s+/g, ' ');
/** The line with every literal replaced, to spot an assertion whose expected value changed. */
const literalShape = (line: string) =>
  line
    .trim()
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, 'S')
    .replace(/\b\d+(?:\.\d+)?(?:e\d+)?n?\b/g, 'N')
    .replace(/\b(?:true|false|null|undefined|None|nil|True|False|NaN)\b/g, 'L')
    .replace(/\s+/g, '');
const clip = (text: string, max = 70) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * "before → after" for the first removed assertion that comes back with only its literals
 * changed, such as `toBe(3)` becoming `toBe(4)`: the test was adjusted to a new result.
 */
export function changedExpectation(minus: string[], plus: string[]): string | undefined {
  const added = plus.filter((l) => ASSERTION.test(l));
  for (const before of minus) {
    if (!ASSERTION.test(before)) continue;
    const after = added.find((a) => literalShape(a) === literalShape(before) && squeeze(a) !== squeeze(before) && expectedPartDiffers(squeeze(before), squeeze(a)));
    if (after) return `${clip(squeeze(before))} → ${clip(squeeze(after))}`;
  }
  return undefined;
}

/**
 * In `expect(input).toBe(expected)` only a change after the matcher counts: a new input with
 * the same expectation is a new case, not an adjusted one. Other styles cannot tell which
 * argument is expected, so any change counts.
 */
function expectedPartDiffers(before: string, after: string): boolean {
  const matcher = /\)\s*(?:\.\s*(?:not|resolves|rejects))*\.\s*to\w+\s*\(/;
  const a = matcher.exec(before);
  const b = matcher.exec(after);
  if (!a || !b) return true;
  return before.slice(a.index + a[0].length) !== after.slice(b.index + b[0].length);
}

/** A flag whose evidence is prose: English detail for the narrator, a label for the UI. */
const noted = (kind: FlagKind, note: Label): Flag => ({ kind, detail: formatLabel(note), note });

/** Facts about a single hunk, from its path, its file and its changed lines. */
export function hunkFlags(hunk: Pick<Hunk, 'lines' | 'path'> & { context?: string }, file: Pick<FileChange, 'category' | 'status' | 'path'>): Flag[] {
  const flags: Flag[] = [];
  const plus = added(hunk);
  const minus = removed(hunk);
  const changed = [...plus, ...minus];
  const path = file.path;

  if (MIGRATION_PATH.test(path)) flags.push(noted('migration', label('fact.migrationFile', { file: path.split('/').pop()! })));
  else if (SCHEMA_PATH.test(path) || (file.category === 'code' && isDrizzleSchemaHunk(hunk))) flags.push(noted('migration', label('fact.schemaFile', { file: path.split('/').pop()! })));

  if (file.category !== 'test' && file.category !== 'docs') {
    const deletions = firstMatches(plus, DATA_DELETION);
    if (deletions.length) flags.push({ kind: 'data-deletion', detail: deletions.join(', ') });
  }

  if (file.category === 'code' || file.category === 'config') {
    const words = firstMatches(changed, SECURITY_WORDS);
    if (SECURITY_PATH.test(path)) flags.push(noted('security', label('fact.path', { path })));
    else if (words.length >= 2 || (words.length === 1 && changed.length <= 40)) {
      flags.push(noted('security', label('fact.mentions', { items: words.join(', ') })));
    }
    const money = firstMatches(changed, MONEY_WORDS);
    if (MONEY_PATH.test(path)) flags.push(noted('money', label('fact.path', { path })));
    else if (money.length >= 2) flags.push(noted('money', label('fact.mentions', { items: money.join(', ') })));

    const timing = firstMatches(plus, CONCURRENCY);
    if (timing.length >= 2) flags.push(noted('concurrency', label('fact.uses', { items: timing.join(', ') })));

    const errorsRemoved = minus.filter((l) => ERROR_HANDLING.test(l)).length;
    const errorsAdded = plus.filter((l) => ERROR_HANDLING.test(l)).length;
    if (errorsRemoved >= 2 && errorsRemoved > errorsAdded * 2) {
      flags.push(noted('error-handling', label('fact.errorLines', { removed: errorsRemoved, added: errorsAdded })));
    }

    const before = exportedDefinitions(minus);
    const after = exportedDefinitions(plus);
    const gone: string[] = [];
    const changedApi: string[] = [];
    for (const [name, signature] of before) {
      const next = after.get(name);
      if (next === undefined) gone.push(name);
      else if (next !== signature) changedApi.push(name);
    }
    const list = (names: string[]) => names.slice(0, 4).join(', ');
    if (gone.length && changedApi.length) {
      flags.push(noted('api-change', label('fact.apiRemovedChanged', { removed: list(gone), changed: list(changedApi) })));
    } else if (gone.length) flags.push(noted('api-change', label('fact.apiRemoved', { items: list(gone) })));
    else if (changedApi.length) flags.push(noted('api-change', label('fact.apiChanged', { items: list(changedApi) })));
  }

  if (file.category === 'test') {
    if (file.status === 'removed') flags.push(noted('test-removed', label('fact.testFileDeleted')));
    else {
      const testsRemoved = minus.filter((l) => TEST_DEFINITION.test(l)).length;
      const testsAdded = plus.filter((l) => TEST_DEFINITION.test(l)).length;
      if (testsRemoved > testsAdded) {
        flags.push(noted('test-removed', label('fact.testsRemoved', { count: testsRemoved - testsAdded })));
      }
      const assertsRemoved = minus.filter((l) => ASSERTION.test(l)).length;
      const assertsAdded = plus.filter((l) => ASSERTION.test(l)).length;
      if (assertsRemoved - assertsAdded >= 2) {
        flags.push(noted('assertions-removed', label('fact.assertionsRemoved', { count: assertsRemoved - assertsAdded })));
      }
    }
    const skips = firstMatches(plus, TEST_SKIP);
    if (skips.length) flags.push({ kind: 'test-skipped', detail: skips.join(', ') });
    const focus = firstMatches(plus, TEST_FOCUS);
    if (focus.length) flags.push({ kind: 'test-focused', detail: focus.join(', ') });
    const expectation = changedExpectation(minus, plus);
    if (expectation) flags.push({ kind: 'expectation-changed', detail: expectation });
  }

  if (file.category === 'code' || file.category === 'test' || file.category === 'config') {
    const suppressed = firstMatches(plus, SUPPRESSION);
    if (suppressed.length) flags.push({ kind: 'check-suppressed', detail: suppressed.join(', ') });
  }

  if (DEPENDENCY_FILES.test(path)) {
    // In package.json only dependency-shaped lines count; the package's own "version" bump does not.
    const deps = path.endsWith('package.json')
      ? changed.filter((l) => DEPENDENCY_LINE.test(l) && !/^\s*"version"\s*:/.test(l))
      : changed;
    if (deps.length) {
      const names = firstMatches(deps, /"(?:@[\w.-]+\/)?[\w.-]+"(?=\s*:)/, 4).map((n) => n.replaceAll('"', ''));
      flags.push({ kind: 'dependency', detail: names.length ? names.join(', ') : path });
    }
  }
  if (AGENT_CONFIG_PATH.test(path)) flags.push(noted('agent-config', label('fact.path', { path })));
  const hidden = invisibleCodes(plus);
  if (hidden.length) flags.push(noted('hidden-characters', label('fact.hiddenCharacters', { codes: hidden.slice(0, 4).join(', ') })));

  if (CI_PATH.test(path)) flags.push({ kind: 'ci', detail: path });
  else if (file.category === 'config' && !DEPENDENCY_FILES.test(path)) flags.push({ kind: 'config', detail: path });

  return flags;
}

/** Whitespace-insensitive key for a line; short or trivial lines return undefined. */
export function moveKey(line: string): string | undefined {
  const key = line.replace(/\s+/g, '');
  if (key.length < 6) return undefined;
  if (/^[{}()[\];,]+$/.test(key)) return undefined;
  return key;
}

const MIN_RUN = 3;

/**
 * Marks moved code in the style of `git diff --color-moved`: runs of at least three
 * changed lines whose text appears on the other side of the diff in another hunk.
 * Returns, per hunk id, one flag per line (true = moved). Context lines are never moved.
 */
export function detectMovedLines(hunks: Array<Pick<Hunk, 'id' | 'lines'>>): Map<string, boolean[]> {
  // key -> ids of the hunks that hold it. A match inside the same hunk is an edit
  // or a re-indent, not a move, so it never counts.
  const removedKeys = new Map<string, Set<string>>();
  const addedKeys = new Map<string, Set<string>>();
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      const sign = line[0];
      if (sign !== '+' && sign !== '-') continue;
      const key = moveKey(line.slice(1));
      if (!key) continue;
      const map = sign === '+' ? addedKeys : removedKeys;
      let owners = map.get(key);
      if (!owners) map.set(key, (owners = new Set()));
      owners.add(hunk.id);
    }
  }
  const elsewhere = (owners: Set<string> | undefined, id: string) =>
    owners !== undefined && (owners.size > 1 || !owners.has(id));

  const result = new Map<string, boolean[]>();
  for (const hunk of hunks) {
    const mask = hunk.lines.map(() => false);
    let runStart = -1;
    let runSignificant = 0;
    let runSign = '';
    const flush = (end: number) => {
      if (runStart >= 0 && runSignificant >= MIN_RUN) for (let i = runStart; i < end; i += 1) mask[i] = true;
      runStart = -1;
      runSignificant = 0;
    };
    hunk.lines.forEach((line, i) => {
      const sign = line[0];
      if (sign !== '+' && sign !== '-') return flush(i);
      if (sign !== runSign) {
        flush(i);
        runSign = sign;
      }
      const key = moveKey(line.slice(1));
      if (!key) {
        // Blank lines and lone braces ride along inside a run but never start one.
        if (runStart >= 0) return;
        return;
      }
      const other = sign === '+' ? removedKeys : addedKeys;
      if (elsewhere(other.get(key), hunk.id)) {
        if (runStart < 0) runStart = i;
        runSignificant += 1;
      } else {
        flush(i);
      }
    });
    flush(hunk.lines.length);
    // Trivial lines at the end of a run were included; trivial lines alone stay unmoved.
    result.set(hunk.id, mask);
  }
  return result;
}

/**
 * A hunk counts as moved only when every meaningful changed line was found elsewhere:
 * a moved function with a real edit inside must stay in front of the reviewer.
 */
export function isFullyMoved(lines: string[], mask: boolean[]): boolean {
  let moved = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line[0] !== '+' && line[0] !== '-') continue;
    if (mask[i]) moved += 1;
    else if (moveKey(line.slice(1))) return false;
  }
  return moved >= 6;
}

/** True when the hunk only changes whitespace (same lines once spaces are ignored). */
export function isWhitespaceOnly(hunk: Pick<Hunk, 'lines'>): boolean {
  const minus = removed(hunk).map((l) => l.replace(/\s+/g, '')).filter(Boolean).sort();
  const plus = added(hunk).map((l) => l.replace(/\s+/g, '')).filter(Boolean).sort();
  if (minus.length === 0 && plus.length === 0) return removed(hunk).length + added(hunk).length > 0;
  return minus.length === plus.length && minus.every((line, i) => line === plus[i]);
}

export function riskOf(flags: Flag[]): RiskLevel {
  let level: RiskLevel = 'normal';
  for (const flag of flags) {
    const risk = FLAG_RISK[flag.kind];
    if (risk === 'high') return 'high';
    if (risk === 'medium') level = 'medium';
  }
  return level;
}
