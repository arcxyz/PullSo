import { ASSERTION, changedExpectation, definedSymbols } from './facts.ts';
import type { FileChange, HunkMeta, TestCase, TestStatus, TestWarning, Tour } from './types.ts';

/**
 * Finds the test cases a PR adds, changes or removes, and what can be said about them
 * without an LLM: how many assertions they make, whether they only check that something
 * exists, whether an expected value changed, and which changed code they mention.
 * With the head version of a test file it reads whole test bodies; without it, only the
 * lines the diff shows.
 */

/** Test files PullSo reads in full at most, and their maximum size. */
export const MAX_TEST_SOURCES = 60;
export const MAX_TEST_SOURCE_BYTES = 400_000;

const JS_LIKE = new Set(['typescript', 'tsx', 'javascript', 'jsx', 'svelte', 'vue', 'astro']);
const BRACES = new Set([...JS_LIKE, 'go', 'rust', 'java', 'kotlin', 'csharp', 'swift', 'php']);
const SUPPORTED = new Set([...BRACES, 'python', 'ruby', 'elixir']);

/** True when PullSo can find individual test cases in files of this language. */
export const testsKnown = (language: string | undefined) => language !== undefined && SUPPORTED.has(language);

const QUOTED = String.raw`(['"\`])((?:\\.|(?!\3).)*)\3`;
const JS_TEST = new RegExp(String.raw`^\s*((?:x|f)?(?:it|test|specify)|Deno\.test|bench)((?:\.(?:only|skip|todo|concurrent|sequential|fails|skipIf\([^)]*\)|runIf\([^)]*\)|each\(.*?\)))*)\s*\(\s*${QUOTED}`);
const JS_SUITE = new RegExp(String.raw`^\s*((?:x|f)?(?:describe|context|suite))((?:\.(?:only|skip|todo|concurrent|sequential|each\(.*?\)))*)\s*\(\s*${QUOTED}`);
const RUBY_TEST = /^\s*((?:f|x)?it|specify|scenario|test)\s+(['"])((?:\\.|(?!\2).)*)\2/;
const RUBY_SUITE = /^\s*(describe|context|RSpec\.describe)\s+(?:(['"])((?:\\.|(?!\2).)*)\2|([\w:]+))/;
const PY_TEST = /^(\s*)(?:async\s+)?def\s+(test\w*)\s*\(/;
const PY_SUITE = /^(\s*)class\s+(Test\w*)/;
const GO_TEST = /^func\s+(Test\w+|Example\w*|Fuzz\w+)\s*\(/;
const ANNOTATION = /^\s*(?:@(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b|#\[(?:\w+::)*(?:test|rstest)\b|\[(?:Fact|Theory|Test|TestMethod|TestCase)\b)/;
const METHOD = /^\s*(?:(?:public|private|protected|internal|static|async|override|open|suspend|final|pub(?:\([^)]*\))?|unsafe)\s+)*(?:fun\s+(`[^`]+`|\w+)|fn\s+(\w+)|func\s+(\w+)|(?:[\w<>[\],?]+\s+)+(\w+))\s*[(<]/;
const XCTEST = /^\s*(?:override\s+)?func\s+(test\w*)\s*\(/;
const PHP_TEST = /^\s*(?:public\s+)?function\s+(test\w*)\s*\(/;
const ELIXIR_TEST = /^\s*test\s+(['"])((?:\\.|(?!\1).)*)\1/;
const ELIXIR_SUITE = /^\s*describe\s+(['"])((?:\\.|(?!\1).)*)\1/;

/** Assertions that only check that something exists, is truthy or was called at all. */
const WEAK =
  /\.to(?:BeDefined|BeTruthy|BeInstanceOf|HaveBeenCalled)\s*\(\s*\)|\.not\.to(?:BeNull|BeUndefined|BeFalsy)\s*\(\s*\)|\bassert(?:NotNull|IsNotNone|IsNotNil|True)\s*\(|\bassert\.ok\s*\(|^\s*assert\s+[\w.]+\s*$|\bXCTAssertNotNil\s*\(/;
const SNAPSHOT = /\.toMatch(?:Inline|File)?Snapshot\s*\(|\bassert_snapshot!|\bsnapshot\s*\(\s*\)|\.toMatchImageSnapshot\s*\(/;
const SKIP_MARK = /@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|@(?:Disabled|Ignore)\b|#\[ignore\]|\[(?:Ignore|Skip)\b/;
const SKIP_BODY = /\bt\.Skip(?:Now|f)?\(|\bself\.skipTest\(|\bpytest\.skip\(|\bskip\(\s*['"]/;

interface Start {
  kind: 'test' | 'suite';
  name: string;
  focused: boolean;
  skipped: boolean;
}

/** Whether the line at `i` starts a test or a suite, for this language. */
function startAt(language: string, text: (i: number) => string | undefined, i: number): Start | undefined {
  const line = text(i);
  if (line === undefined) return undefined;
  const above = [1, 2, 3].map((d) => text(i - d) ?? '').join('\n');
  if (JS_LIKE.has(language)) {
    const test = JS_TEST.exec(line);
    if (test) {
      const modifiers = test[2] ?? '';
      return { kind: 'test', name: test[4]!, focused: /\.only\b/.test(modifiers) || test[1] === 'fit', skipped: /\.(?:skip|todo)\b/.test(modifiers) || test[1]!.startsWith('x') };
    }
    const suite = JS_SUITE.exec(line);
    if (suite) {
      const modifiers = suite[2] ?? '';
      return { kind: 'suite', name: suite[4]!, focused: /\.only\b/.test(modifiers) || suite[1] === 'fdescribe', skipped: /\.(?:skip|todo)\b/.test(modifiers) || suite[1]!.startsWith('x') };
    }
    return undefined;
  }
  if (language === 'python') {
    const test = PY_TEST.exec(line);
    if (test) return { kind: 'test', name: test[2]!, focused: false, skipped: SKIP_MARK.test(above) };
    const suite = PY_SUITE.exec(line);
    if (suite) return { kind: 'suite', name: suite[2]!, focused: false, skipped: SKIP_MARK.test(above) };
    return undefined;
  }
  if (language === 'ruby') {
    const test = RUBY_TEST.exec(line);
    if (test) return { kind: 'test', name: test[3]!, focused: test[1]!.startsWith('f'), skipped: test[1]!.startsWith('x') };
    const def = /^\s*def\s+(test_\w+)/.exec(line);
    if (def) return { kind: 'test', name: def[1]!, focused: false, skipped: false };
    const suite = RUBY_SUITE.exec(line);
    if (suite) return { kind: 'suite', name: suite[3] ?? suite[4]!, focused: false, skipped: false };
    return undefined;
  }
  if (language === 'elixir') {
    const test = ELIXIR_TEST.exec(line);
    if (test) return { kind: 'test', name: test[2]!, focused: false, skipped: /@tag\s+:skip/.test(above) };
    const suite = ELIXIR_SUITE.exec(line);
    if (suite) return { kind: 'suite', name: suite[2]!, focused: false, skipped: false };
    return undefined;
  }
  if (language === 'go') {
    const test = GO_TEST.exec(line);
    return test ? { kind: 'test', name: test[1]!, focused: false, skipped: false } : undefined;
  }
  if (language === 'swift') {
    const test = XCTEST.exec(line);
    return test ? { kind: 'test', name: test[1]!, focused: false, skipped: false } : undefined;
  }
  if (language === 'php') {
    const test = PHP_TEST.exec(line);
    if (test) return { kind: 'test', name: test[1]!, focused: false, skipped: false };
  }
  // Java, Kotlin, C#, Rust, PHP with @test: an annotation in the three lines above a method.
  if (/^\s*(?:@|#\[|\[)/.test(line)) return undefined;
  const method = METHOD.exec(line);
  if (!method) return undefined;
  const annotated = [1, 2, 3].some((d) => ANNOTATION.test(text(i - d) ?? '') || /@test\b/.test(text(i - d) ?? ''));
  if (!annotated) return undefined;
  const name = (method[1] ?? method[2] ?? method[3] ?? method[4]!).replace(/^`|`$/g, '');
  return { kind: 'test', name, focused: false, skipped: SKIP_MARK.test(above) };
}

/** A line of the file as PullSo can see it: the whole head file, or only the diff's lines. */
interface DocLine {
  text: string;
  /** Line number on this side (new for head, old for base). */
  n: number;
}

const indentOf = (text: string) => /^\s*/.exec(text)![0].replace(/\t/g, '    ').length;

/** Bracket depth change of one line, skipping strings and line comments. */
function depthDelta(text: string): { delta: number; opened: boolean } {
  let delta = 0;
  let opened = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
      i = j;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') break;
    if (ch === '(' || ch === '{' || ch === '[') {
      delta += 1;
      opened = true;
    } else if (ch === ')' || ch === '}' || ch === ']') delta -= 1;
  }
  return { delta, opened };
}

/**
 * Index of the last line of the block that starts at `start` in `doc`, and whether the end
 * was really found (false when the visible lines ran out or jumped over unseen lines).
 */
function blockEnd(language: string, doc: DocLine[], start: number, full: boolean): { end: number; complete: boolean } {
  const first = doc[start]!;
  const limit = Math.min(doc.length, start + 600);
  if (!BRACES.has(language)) {
    const indent = indentOf(first.text);
    let last = start;
    for (let i = start + 1; i < limit; i += 1) {
      if (doc[i]!.n !== doc[i - 1]!.n + 1) return { end: last, complete: false };
      const text = doc[i]!.text;
      if (text.trim() === '') continue;
      if (indentOf(text) <= indent) {
        // Ruby and Elixir close the block with `end` at the same indentation.
        return { end: /^\s*end\b/.test(text) ? i : last, complete: true };
      }
      last = i;
    }
    // Python bodies may run to the end of the file.
    return { end: last, complete: full && limit === doc.length && language === 'python' };
  }
  let depth = 0;
  let opened = false;
  for (let i = start; i < limit; i += 1) {
    if (i > start && doc[i]!.n !== doc[i - 1]!.n + 1) return { end: i - 1, complete: false };
    const step = depthDelta(doc[i]!.text);
    depth += step.delta;
    // `test('x', () => {});` opens and closes on its first line; an annotation like `@Test(…)` does not count.
    opened ||= step.opened && (depth > 0 || (i === start && !/^\s*[@#[]/.test(first.text)));
    if (opened && depth <= 0) return { end: i, complete: true };
  }
  return { end: limit - 1, complete: false };
}

interface Found extends Start {
  /** Index in the doc of the first line and of the last line of its block. */
  from: number;
  to: number;
  complete: boolean;
  suite: string[];
}

function findStarts(language: string, doc: DocLine[], full: boolean): Found[] {
  const text = (i: number) => doc[i]?.text;
  const found: Found[] = [];
  const suites: Array<{ name: string; to: number; focused: boolean; skipped: boolean }> = [];
  for (let i = 0; i < doc.length; i += 1) {
    while (suites.length && suites.at(-1)!.to < i) suites.pop();
    const start = startAt(language, text, i);
    if (!start) continue;
    const { end, complete } = blockEnd(language, doc, i, full);
    if (start.kind === 'suite') {
      suites.push({ name: start.name, to: end, focused: start.focused, skipped: start.skipped });
      continue;
    }
    found.push({
      ...start,
      focused: start.focused || suites.some((s) => s.focused),
      skipped: start.skipped || suites.some((s) => s.skipped),
      from: i,
      to: end,
      complete,
      suite: suites.map((s) => s.name),
    });
  }
  return found;
}

interface HunkLine {
  sign: string;
  text: string;
  /** New-side line number for ' ' and '+'; for '-', the new line it sits before. */
  newLine: number;
  oldLine: number;
  hunkId: string;
}

function walk(hunk: HunkMeta, lines: string[]): HunkLine[] {
  const out: HunkLine[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const raw of lines) {
    const sign = raw[0] ?? ' ';
    if (sign === '\\') continue;
    out.push({ sign, text: raw.slice(1), newLine, oldLine, hunkId: hunk.id });
    if (sign !== '+') oldLine += 1;
    if (sign !== '-') newLine += 1;
  }
  return out;
}

/** Contiguous runs of the given side, as a doc with real line numbers. */
function docFromHunks(changes: HunkLine[], side: 'new' | 'old'): DocLine[] {
  const doc: DocLine[] = [];
  for (const line of changes) {
    if (side === 'new' && line.sign !== '-') doc.push({ text: line.text, n: line.newLine });
    if (side === 'old' && line.sign !== '+') doc.push({ text: line.text, n: line.oldLine });
  }
  return doc.sort((a, b) => a.n - b.n);
}

/** A test case before ids and mentions, with what the warnings need. */
type Draft = Omit<TestCase, 'id' | 'mentions'>;

interface Body {
  lines: string[];
  focused: boolean;
  skipped: boolean;
  /** First and last line of the test on its side. */
  from: number;
  to: number;
}

export interface TestScan {
  tests: Draft[];
  /** Body text of each test, in the same order, for finding mentions. */
  bodies: string[];
  /** Relative imports of the file, as written. */
  imports: string[];
}

function warningsFor(draft: Draft, body: Body, changes: HunkLine[]): TestWarning[] {
  if (draft.status === 'removed') return [];
  const warnings: TestWarning[] = [];
  if (body.focused) warnings.push({ kind: 'focused' });
  if (body.skipped) warnings.push({ kind: 'skipped' });
  const asserts = body.lines.filter((l) => ASSERTION.test(l));
  // A skipped test is often an empty placeholder; the skip itself is the warning.
  if (draft.complete && asserts.length === 0 && !body.skipped && !/^Example/.test(draft.name)) warnings.push({ kind: 'no-assertions' });
  else if (asserts.length && asserts.every((l) => SNAPSHOT.test(l))) warnings.push({ kind: 'snapshot-only' });
  else if (asserts.length && asserts.every((l) => WEAK.test(l) || SNAPSHOT.test(l))) warnings.push({ kind: 'weak-assertions' });
  if (draft.status === 'changed') {
    const inside = changes.filter((l) => l.newLine >= body.from && l.newLine <= body.to + 1);
    const detail = changedExpectation(
      inside.filter((l) => l.sign === '-').map((l) => l.text),
      inside.filter((l) => l.sign === '+').map((l) => l.text),
    );
    if (detail) warnings.push({ kind: 'expectation-changed', detail });
  }
  return warnings;
}

/** Test cases of one test file that the PR touches. */
export function scanTestFile(file: FileChange, hunks: HunkMeta[], lines: Map<string, string[]>, source?: string): TestScan {
  const language = file.language;
  const result: TestScan = { tests: [], bodies: [], imports: [] };
  if (!language || !SUPPORTED.has(language)) return result;
  const changes = hunks.flatMap((h) => walk(h, lines.get(h.id) ?? []));
  if (!changes.length) return result;

  const added = new Map<number, string>();
  const deletedBefore = new Map<number, string>();
  for (const line of changes) {
    if (line.sign === '+') added.set(line.newLine, line.hunkId);
    if (line.sign === '-' && !deletedBefore.has(line.newLine)) deletedBefore.set(line.newLine, line.hunkId);
  }

  const full = source !== undefined && file.status !== 'removed';
  const head: DocLine[] = full
    ? source.split('\n').map((text, i) => ({ text, n: i + 1 }))
    : file.status === 'removed'
      ? []
      : docFromHunks(changes, 'new');

  const drafts: Array<{ draft: Draft; body: Body }> = [];
  const headNames = new Set<string>();
  for (const found of findStarts(language, head, full)) {
    headNames.add(found.name);
    const from = head[found.from]!.n;
    const to = head[found.to]!.n;
    const hunkIds: string[] = [];
    const note = (id: string | undefined) => {
      if (id && !hunkIds.includes(id)) hunkIds.push(id);
    };
    for (let n = from; n <= to; n += 1) note(added.get(n));
    for (let n = from + 1; n <= to; n += 1) note(deletedBefore.get(n));
    if (!hunkIds.length) continue;
    const bodyLines = head.slice(found.from, found.to + 1).map((l) => l.text);
    drafts.push({
      draft: {
        fileId: file.id,
        name: found.name,
        suite: found.suite,
        status: added.has(from) ? 'added' : 'changed',
        hunkIds,
        line: from,
        length: bodyLines.length,
        assertions: bodyLines.filter((l) => ASSERTION.test(l)).length,
        warnings: [],
        complete: found.complete,
      },
      body: { lines: bodyLines, focused: found.focused, skipped: found.skipped || bodyLines.some((l) => SKIP_BODY.test(l)), from, to },
    });
  }

  // A test whose first line was removed and whose name is gone from the head file was
  // deleted; one written again under the same name counts as changed.
  const base = docFromHunks(changes, 'old');
  for (const found of findStarts(language, base, false)) {
    const from = base[found.from]!.n;
    const removed = changes.find((l) => l.sign === '-' && l.oldLine === from);
    if (!removed) continue;
    if (headNames.has(found.name)) {
      const rewritten = drafts.find((d) => d.draft.name === found.name && d.draft.status === 'added');
      if (rewritten) rewritten.draft.status = 'changed';
      continue;
    }
    const bodyLines = base.slice(found.from, found.to + 1).map((l) => l.text);
    drafts.push({
      draft: {
        fileId: file.id,
        name: found.name,
        suite: found.suite,
        status: 'removed',
        hunkIds: [removed.hunkId],
        line: from,
        length: bodyLines.length,
        assertions: bodyLines.filter((l) => ASSERTION.test(l)).length,
        warnings: [],
        complete: found.complete,
      },
      body: { lines: bodyLines, focused: false, skipped: false, from, to: from },
    });
  }

  for (const { draft, body } of drafts) {
    draft.warnings = warningsFor(draft, body, changes);
    result.tests.push(draft);
    result.bodies.push(body.lines.join('\n'));
  }

  const text = source ?? changes.filter((l) => l.sign !== '-').map((l) => l.text).join('\n');
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\s*\(\s*|import\s+)(['"])(\.{1,2}\/[^'"]+)\1/g)) result.imports.push(m[2]!);
  if (language === 'python') for (const m of text.matchAll(/^\s*from\s+(\.*[\w.]+)\s+import\b/gm)) result.imports.push(m[1]!);
  return result;
}

const IDENT = /[A-Za-z_$][\w$]{3,}/g;
/** Names too common to say that a test is about the code that defines them. */
const COMMON = new Set(
  'path name type data value result response request headers header body html text json context options config params param args error errors message next item items list key keys index count size state props children client server app main init default test tests utils helpers handler callback event events model view node root file files dir url uri id ids res req ctx env'.split(' '),
);
/** Definitions at the top of a file or exported, and methods: what a test can be about. */
/**
 * Definitions a code hunk adds, removes or changes: changed definition lines, plus the
 * definition (in the hunk's context lines) whose body holds a changed line.
 */
function changedDefinitions(hunkLines: string[]): string[] {
  const found: string[] = [];
  let enclosing: string | undefined;
  for (const line of hunkLines) {
    const sign = line[0];
    const text = line.slice(1);
    if (sign === '\\') continue;
    const changed = sign === '+' || sign === '-';
    if (TOP_LEVEL.test(text)) {
      if (changed) found.push(text);
      // Only a definition that opens a body can enclose the lines after it.
      enclosing = !changed && OPENS_BODY.test(text) ? text : undefined;
      continue;
    }
    if (!changed && /^[}\])]/.test(text)) enclosing = undefined;
    if (changed && enclosing) {
      found.push(enclosing);
      enclosing = undefined;
    }
  }
  return found;
}

const OPENS_BODY = /(?:[{(:]|=>|=)\s*$/;

const TOP_LEVEL = /^(?:export\s|pub\s|func\s|def\s|class\s|function\s|async\s+function\s|const\s|let\s|type\s|interface\s|enum\s|fn\s|struct\s|trait\s|impl\s)|^\s{1,4}(?:(?:public|private|protected|static|async|override)\s+)*(?:def|fn|func|function)\s/;
const CODE_EXT = /\.(?:[cm]?[jt]sx?|svelte|vue|py|go|rs|rb|java|kt|cs|swift|php|exs?)$/;

/** Code files an import specifier can point at, from the test file's folder. */
function importTargets(testPath: string, spec: string): string[] {
  if (spec.startsWith('.') && spec.includes('/')) {
    const parts = testPath.split('/').slice(0, -1);
    for (const piece of spec.split('/')) {
      if (piece === '.' || piece === '') continue;
      if (piece === '..') parts.pop();
      else parts.push(piece);
    }
    const base = parts.join('/');
    return [base.replace(CODE_EXT, ''), `${base}/index`];
  }
  // Python: "app.billing" or ".billing".
  const dots = /^\.*/.exec(spec)![0].length;
  const module = spec.slice(dots).replace(/\./g, '/');
  if (dots) {
    const parts = testPath.split('/').slice(0, -1);
    for (let i = 1; i < dots; i += 1) parts.pop();
    const base = [...parts, module].filter(Boolean).join('/');
    return [base, `${base}/__init__`];
  }
  return [module, `${module}/__init__`];
}

/**
 * Every test case the PR adds, changes or removes, with ids, warnings and the changed code
 * each one mentions; plus the changed code files no test in the PR mentions, imports or
 * sits next to.
 */
export function findTests(
  tour: Pick<Tour, 'files' | 'hunks'>,
  lines: Map<string, string[]>,
  sources: Map<string, string> = new Map(),
): { tests: TestCase[]; untested: string[] } {
  const hunksByFile = new Map<string, HunkMeta[]>();
  for (const hunk of tour.hunks) {
    if (hunk.kind === 'noise') continue;
    hunksByFile.set(hunk.fileId, [...(hunksByFile.get(hunk.fileId) ?? []), hunk]);
  }

  // Symbols the PR's code hunks define or change, and where.
  const symbols = new Map<string, string>();
  const codeFiles = tour.files.filter((f) => f.category === 'code' && CODE_EXT.test(f.path) && !/\.d\.[cm]?ts$/.test(f.path) && (hunksByFile.get(f.id) ?? []).some((h) => h.kind === 'change'));
  const fileOfSymbol = new Map<string, string>();
  for (const file of codeFiles) {
    for (const hunk of hunksByFile.get(file.id) ?? []) {
      if (hunk.kind !== 'change') continue;
      // A parsed file says what it defines; others are read line by line.
      const names = hunk.symbols ? hunk.defines : definedSymbols([...changedDefinitions(lines.get(hunk.id) ?? []), hunk.context]);
      for (const name of names) {
        if (name.length < 4 || COMMON.has(name.toLowerCase()) || symbols.has(name)) continue;
        symbols.set(name, hunk.id);
        fileOfSymbol.set(name, file.id);
      }
    }
  }

  const snapshotFiles = tour.files.filter((f) => /(^|\/)__snapshots__\/|\.snap$/.test(f.path)).map((f) => f.path);
  const tests: TestCase[] = [];
  const mentionedFiles = new Set<string>();
  const stem = (path: string) =>
    (path.split('/').pop() ?? '')
      .replace(/\.(test|spec|e2e)(?=\.)/, '')
      .replace(/^test_/, '')
      .replace(/_test(?=\.)/, '')
      .replace(/Tests?(?=\.)/, '')
      .replace(/\.[^.]+$/, '');
  const codeByStem = new Map<string, string[]>();
  for (const file of codeFiles) codeByStem.set(stem(file.path), [...(codeByStem.get(stem(file.path)) ?? []), file.id]);
  const codeByBase = new Map(codeFiles.map((f) => [f.path.replace(CODE_EXT, ''), f.id]));

  for (const file of tour.files) {
    if (file.category !== 'test') continue;
    for (const id of codeByStem.get(stem(file.path)) ?? []) mentionedFiles.add(id);
    const scan = scanTestFile(file, hunksByFile.get(file.id) ?? [], lines, sources.get(file.path));
    for (const spec of scan.imports) {
      for (const target of importTargets(file.path, spec)) {
        const id = codeByBase.get(target) ?? codeFiles.find((f) => f.path.replace(CODE_EXT, '').endsWith(`/${target}`))?.id;
        if (id) mentionedFiles.add(id);
      }
    }
    const snapshotChanged = snapshotFiles.some((p) => p.includes((file.path.split('/').pop() ?? '').replace(/\.[^.]+$/, '')));
    scan.tests.forEach((test, i) => {
      const mentions: TestCase['mentions'] = [];
      for (const match of (scan.bodies[i] ?? '').matchAll(IDENT)) {
        const hunkId = symbols.get(match[0]);
        if (!hunkId || mentions.some((m) => m.symbol === match[0])) continue;
        mentions.push({ symbol: match[0], hunkId });
        mentionedFiles.add(fileOfSymbol.get(match[0])!);
        if (mentions.length >= 6) break;
      }
      const warnings = [...test.warnings];
      if (snapshotChanged && /toMatch(?:Inline|File)?Snapshot|assert_snapshot/.test(scan.bodies[i] ?? '') && test.status !== 'removed') {
        warnings.push({ kind: 'snapshot-updated' });
      }
      tests.push({ ...test, id: '', warnings, mentions });
    });
  }

  const order = new Map(tour.files.map((f, i) => [f.id, i]));
  const rank: Record<TestStatus, number> = { added: 0, changed: 0, removed: 1 };
  tests.sort((a, b) => order.get(a.fileId)! - order.get(b.fileId)! || rank[a.status] - rank[b.status] || a.line - b.line);
  tests.forEach((test, i) => (test.id = `T${i + 1}`));
  const untested = codeFiles.filter((f) => !mentionedFiles.has(f.id)).map((f) => f.id);
  return { tests, untested };
}

/** The tests a chapter narrates: those whose first hunk is in it. */
export function chapterTests(tour: Pick<Tour, 'tests'>, hunkIds: string[]): TestCase[] {
  const ids = new Set(hunkIds);
  return (tour.tests ?? []).filter((t) => ids.has(t.hunkIds[0]!));
}
