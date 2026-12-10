import { chaptersToNarrate } from './tour.ts';
import type { ChapterNarration, Point, TestCase, Tour, Visual } from './types.ts';

/**
 * Hunk, test and chapter ids as narration text could name them. They are numbered anew in
 * every tour, so a narration that names one in its words is written again rather than carried.
 */
const ID_IN_TEXT = /\b[HTC]\d+\b/;

/** A chapter's narration from an earlier tour, with its citations moved to this tour's ids. */
export interface CarriedNarration {
  chapterId: string;
  /** The chapter it was written for, in the earlier tour. */
  fromChapterId: string;
  narration: ChapterNarration;
}

/**
 * What a chapter's narration depends on: the content of its hunks (path and lines, not their
 * position). Two chapters with the same basis explain exactly the same changes.
 */
export function chapterBasis(hunkIds: readonly string[], hashes: ReadonlyMap<string, string>): string | undefined {
  const parts = hunkIds.map((id) => hashes.get(id));
  if (!parts.length || parts.some((p) => p === undefined)) return undefined;
  return parts.sort().join(',');
}

/** What identifies a test across pushes: its file, suites, name and whether the PR adds, changes or removes it. */
function testKey(tour: Tour, test: TestCase): string {
  const path = tour.files.find((f) => f.id === test.fileId)?.path ?? test.fileId;
  return [path, ...test.suite, test.name, test.status].join('\0');
}

/** Maps keys to ids, leaving out keys that more than one id shares, since those cannot be told apart. */
function uniqueIndex<T>(items: readonly T[], key: (item: T) => string, id: (item: T) => string): Map<string, string> {
  const result = new Map<string, string>();
  const shared = new Set<string>();
  for (const item of items) {
    const k = key(item);
    if (result.has(k)) shared.add(k);
    else result.set(k, id(item));
  }
  for (const k of shared) result.delete(k);
  return result;
}

/** The words a narration shows, to check that none of them names an id. */
function narrationTexts(n: ChapterNarration): string[] {
  const points = [...n.points, ...n.reviewFocus].flatMap((p) => [p.text, p.detail ?? '', p.quote ?? '']);
  const tests = (n.tests ?? []).flatMap((t) => [t.checks, t.concern ?? '']);
  const visual = !n.visual
    ? []
    : n.visual.kind === 'sequence'
      ? [n.visual.caption, ...n.visual.participants, ...n.visual.steps.flatMap((s) => [s.from, s.to, s.text])]
      : [n.visual.caption, ...n.visual.columns, ...n.visual.rows.flatMap((r) => r.cells)];
  return [n.title, n.summary, ...points, ...tests, ...visual];
}

/**
 * The narration of every chapter of `next` whose hunks are the same as those of a narrated
 * chapter of `previous`, an earlier tour of the same pull request. Citations and test ids move
 * to `next`'s ids. A chapter is left out when anything it cites cannot be found again, or its
 * text names an id; the caller still checks each one against `next`'s diff.
 */
export function carryNarration(
  previous: Tour,
  previousHashes: ReadonlyMap<string, string>,
  next: Tour,
  nextHashes: ReadonlyMap<string, string>,
): CarriedNarration[] {
  const byBasis = new Map<string, string>();
  for (const chapter of chaptersToNarrate(previous)) {
    if (!previous.narrations[chapter.id]) continue;
    const basis = chapterBasis(chapter.hunkIds, previousHashes);
    if (basis) byBasis.set(basis, chapter.id);
  }
  if (!byBasis.size) return [];

  const newHunkByHash = uniqueIndex([...nextHashes], ([, hash]) => hash, ([id]) => id);
  const hunk = (id: string) => {
    const hash = previousHashes.get(id);
    return hash === undefined ? undefined : newHunkByHash.get(hash);
  };
  const newTestByKey = uniqueIndex(next.tests ?? [], (t) => testKey(next, t), (t) => t.id);
  const oldTests = new Map((previous.tests ?? []).map((t) => [t.id, t]));
  const test = (id: string) => {
    const old = oldTests.get(id);
    return old ? newTestByKey.get(testKey(previous, old)) : undefined;
  };

  const carried: CarriedNarration[] = [];
  for (const chapter of chaptersToNarrate(next)) {
    const basis = chapterBasis(chapter.hunkIds, nextHashes);
    const fromChapterId = basis ? byBasis.get(basis) : undefined;
    if (!fromChapterId) continue;
    const old = previous.narrations[fromChapterId]!;
    if (narrationTexts(old).some((text) => ID_IN_TEXT.test(text))) continue;
    const narration = remap(old, hunk, test);
    if (narration) carried.push({ chapterId: chapter.id, fromChapterId, narration });
  }
  return carried;
}

type IdMap = (id: string) => string | undefined;

/** The same narration with every hunk and test id moved, or undefined when one has no match. */
function remap(n: ChapterNarration, hunk: IdMap, test: IdMap): ChapterNarration | undefined {
  let missing = false;
  const cites = (ids: string[]) =>
    ids.map((id) => {
      const moved = hunk(id);
      if (moved === undefined) missing = true;
      return moved ?? id;
    });
  const point = (p: Point): Point => ({ ...p, cites: cites(p.cites) });
  const visual = (v: Visual): Visual =>
    v.kind === 'sequence' ? { ...v, steps: v.steps.map((s) => ({ ...s, cites: cites(s.cites) })) } : { ...v, rows: v.rows.map((r) => ({ ...r, cites: cites(r.cites) })) };
  const tests = n.tests?.map((t) => {
    const moved = test(t.test);
    if (moved === undefined) missing = true;
    return { ...t, test: moved ?? t.test };
  });
  const result: ChapterNarration = {
    ...n,
    points: n.points.map(point),
    reviewFocus: n.reviewFocus.map(point),
    ...(tests ? { tests } : {}),
    ...(n.visual ? { visual: visual(n.visual) } : {}),
  };
  return missing ? undefined : result;
}
