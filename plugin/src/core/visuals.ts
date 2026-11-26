// What PullSo can draw from the diff alone, with no narrator: which chapter uses what another
// defines, which chapters the PR's tests reach, and exported signatures before and after.
// Only what the code shows with confidence; anything doubtful is left out, not guessed.
import { definedSymbols, exportedDefinitions } from './facts.ts';
import type { Chapter, FileCategory, TestCase, Tour, UseKind } from './types.ts';

/** Files whose names other files use: code and tests. Documentation only mentions them. */
const SOURCE: ReadonlySet<FileCategory> = new Set(['code', 'test']);
const CODE: ReadonlySet<FileCategory> = new Set(['code']);

/** The hunks of a tour whose file is in one of these categories. */
function hunksIn(tour: Tour, categories: ReadonlySet<FileCategory>): Set<string> {
  const files = new Set(tour.files.filter((f) => categories.has(f.category)).map((f) => f.id));
  return new Set(tour.hunks.filter((h) => files.has(h.fileId)).map((h) => h.id));
}

/** Chapters with changes to code or tests: the ones the map can link. */
export function codeChapters(tour: Tour): Chapter[] {
  const source = hunksIn(tour, SOURCE);
  return tour.chapters.filter((c) => c.kind === 'change' && c.hunkIds.some((id) => source.has(id)));
}

/**
 * A name distinctive enough to say that one chapter uses another: `runCheck`, `TAX_RATE` or
 * `OutboxDrain`, not `rows` or `before`, which any file may use for something else.
 */
export const distinctive = (name: string) => name.length >= 5 && /[A-Z_]/.test(name.slice(1));

const WORD = /[A-Za-z_$][\w$]{4,}/g;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#|--)/;

/** One arrow of the map: `to` uses names that `from` defines. */
export interface MapEdge {
  from: string;
  to: string;
  symbols: string[];
  /** How `to` uses them, as the syntax analysis found (see UseKind), in that order. */
  kinds?: UseKind[];
  /** Some of the names were matched line by line, in files the syntax analysis did not read. */
  guessed?: true;
}

const USE_ORDER: readonly UseKind[] = ['inheritance', 'call', 'type', 'import', 'reference'];

export interface ChapterMap {
  chapters: Chapter[];
  edges: MapEdge[];
}

/** The fewest code chapters, and arrows between them, for a map to say more than the chapter list. */
export const MAP_MIN_CHAPTERS = 4;
export const MAP_MIN_EDGES = 2;

/**
 * Which code chapter uses what another defines. In parsed files that is what the syntax
 * analysis followed through an import, a class or the same file (never a match by name alone).
 * Elsewhere a definition counts only at the top level of a file (not indented) and with a
 * distinctive name, and a use is any added line that names it, comments aside. `lines` holds
 * the diff lines of the code chapters' hunks.
 */
export function chapterMap(tour: Tour, lines: ReadonlyMap<string, readonly string[]>): ChapterMap {
  const chapters = codeChapters(tour);
  const source = hunksIn(tour, SOURCE);
  const parsed = new Set(tour.hunks.filter((h) => h.symbols).map((h) => h.id));
  const chapterOf = new Map(chapters.flatMap((c) => c.hunkIds.map((id) => [id, c.id] as const)));
  const edges = new Map<string, MapEdge>();
  const link = (from: string, to: string, name: string, kinds?: readonly UseKind[]) => {
    const key = `${from}>${to}`;
    const edge = edges.get(key) ?? { from, to, symbols: [] };
    if (!edge.symbols.includes(name)) edge.symbols.push(name);
    if (kinds) edge.kinds = USE_ORDER.filter((k) => kinds.includes(k) || edge.kinds?.includes(k));
    else edge.guessed = true;
    edges.set(key, edge);
  };
  const symbols = new Map((tour.symbols ?? []).map((s) => [s.id, s]));
  for (const use of tour.uses ?? []) {
    const symbol = symbols.get(use.symbol);
    if (!symbol || use.doubtful || !source.has(use.hunkId)) continue;
    const to = chapterOf.get(use.hunkId);
    const from = symbol.hunkIds.map((id) => chapterOf.get(id)).find((c) => c !== undefined);
    if (from && to && from !== to) link(from, to, symbol.name, use.kinds);
  }

  // Files read line by line may still use what a parsed file defines.
  const definedIn = new Map<string, string>();
  const hunkById = new Map(tour.hunks.map((h) => [h.id, h]));
  for (const chapter of chapters) {
    for (const id of chapter.hunkIds) {
      if (!source.has(id)) continue;
      if (parsed.has(id)) {
        for (const name of hunkById.get(id)!.defines) if (distinctive(name) && !definedIn.has(name)) definedIn.set(name, chapter.id);
        continue;
      }
      const top = (lines.get(id) ?? []).filter((l) => l[0] === '+' && /^\S/.test(l.slice(1))).map((l) => l.slice(1));
      for (const name of definedSymbols(top)) if (distinctive(name) && !definedIn.has(name)) definedIn.set(name, chapter.id);
    }
  }
  for (const chapter of chapters) {
    for (const id of chapter.hunkIds) {
      if (!source.has(id) || parsed.has(id)) continue;
      for (const line of lines.get(id) ?? []) {
        if (line[0] !== '+' || COMMENT.test(line.slice(1))) continue;
        const defined = definedSymbols([line.slice(1)]);
        for (const [name] of line.matchAll(WORD)) {
          const owner = definedIn.get(name);
          if (owner && owner !== chapter.id && !defined.includes(name)) link(owner, chapter.id, name);
        }
      }
    }
  }
  const order = new Map(chapters.map((c, i) => [c.id, i]));
  const sorted = [...edges.values()].sort((a, b) => order.get(a.to)! - order.get(b.to)! || order.get(a.from)! - order.get(b.from)!);
  return { chapters, edges: sorted };
}

/** Whether a map of this tour says more than the chapter list, so the overview shows it. */
export const mapWorthDrawing = (map: ChapterMap) => map.chapters.length >= MAP_MIN_CHAPTERS && map.edges.length >= MAP_MIN_EDGES;

/** The tests of the PR that name code a chapter changes, for every chapter that changes code. */
export interface Coverage {
  chapter: Chapter;
  tests: TestCase[];
}

export function testCoverage(tour: Tour): Coverage[] {
  const code = hunksIn(tour, CODE);
  const chapterOf = new Map(tour.chapters.flatMap((c) => c.hunkIds.filter((id) => code.has(id)).map((id) => [id, c.id] as const)));
  const tests = (tour.tests ?? []).filter((test) => test.status !== 'removed');
  return tour.chapters
    .filter((c) => c.kind === 'change' && c.hunkIds.some((id) => code.has(id)))
    .map((chapter) => ({
      chapter,
      tests: tests.filter((test) => test.mentions.some((m) => chapterOf.get(m.hunkId) === chapter.id)),
    }));
}

/** An exported definition whose declaration line changed or went away. */
export interface SignatureChange {
  name: string;
  hunkId: string;
  before: string;
  /** Absent when the definition was removed. */
  after?: string;
}

const PAIRS: Array<[string, string]> = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
];

/** A declaration that fits on its line: every bracket it opens closes there, apart from a body's `{`. */
function complete(line: string): boolean {
  if (line.length > 200) return false;
  const body = line.replace(/\s*\{\s*$/, '');
  return PAIRS.every(([open, close]) => body.split(open).length === body.split(close).length);
}

const tidy = (line: string) => line.replace(/\s*\{\s*$/, '').replace(/\s*;\s*$/, '');

/**
 * Exported declarations a hunk changes or removes, when each fits on one line. A signature
 * spread over several lines is left out rather than shown cut.
 */
export function signatureChanges(hunkId: string, lines: readonly string[]): SignatureChange[] {
  const minus = lines.filter((l) => l[0] === '-').map((l) => l.slice(1));
  const plus = lines.filter((l) => l[0] === '+').map((l) => l.slice(1));
  const before = exportedDefinitions(minus);
  const after = exportedDefinitions(plus);
  const changes: SignatureChange[] = [];
  for (const [name, old] of before) {
    const next = after.get(name);
    if (next === old || !complete(old) || (next !== undefined && !complete(next))) continue;
    changes.push({ name, hunkId, before: tidy(old), ...(next !== undefined ? { after: tidy(next) } : {}) });
  }
  return changes;
}
