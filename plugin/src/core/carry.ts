import { chaptersToNarrate } from './tour.ts';
import type { ChapterNarration, NarrationNews, Point, TestCase, Tour, Visual } from './types.ts';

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

  const { hunk, test } = idMaps(previous, previousHashes, next, nextHashes);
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

/** Moves the previous tour's hunk and test ids to `next`'s, where the content is the same. */
function idMaps(previous: Tour, previousHashes: ReadonlyMap<string, string>, next: Tour, nextHashes: ReadonlyMap<string, string>): { hunk: IdMap; test: IdMap } {
  const newHunkByHash = uniqueIndex([...nextHashes], ([, hash]) => hash, ([id]) => id);
  const newTestByKey = uniqueIndex(next.tests ?? [], (t) => testKey(next, t), (t) => t.id);
  const oldTests = new Map((previous.tests ?? []).map((t) => [t.id, t]));
  return {
    hunk: (id) => {
      const hash = previousHashes.get(id);
      return hash === undefined ? undefined : newHunkByHash.get(hash);
    },
    test: (id) => {
      const old = oldTests.get(id);
      return old ? newTestByKey.get(testKey(previous, old)) : undefined;
    },
  };
}

/** Stands for a hunk or test of the previous tour that this one does not have as it was. */
export const CHANGED = '(changed)';

/** The narration the previous tour gave the chapter that is closest to one of this tour's. */
export interface NarrationDraft {
  /** The chapter it was written for, in the previous tour. */
  fromChapterId: string;
  /** That narration, with its ids moved to this tour's, or `CHANGED` where the hunk or test is no longer the same. */
  narration: ChapterNarration;
  /** This chapter's hunks that the previous tour did not have, in chapter order. */
  changed: string[];
}

/**
 * What the narrator starts from for a chapter of `next` whose changes are not all the same as
 * before: the narration of the previous tour's chapter that shares the most hunks with it, or,
 * when none does, the most files. Undefined when no narrated chapter had any of its files.
 */
export function draftNarration(
  previous: Tour,
  previousHashes: ReadonlyMap<string, string>,
  next: Tour,
  nextHashes: ReadonlyMap<string, string>,
  chapterId: string,
): NarrationDraft | undefined {
  const chapter = next.chapters.find((c) => c.id === chapterId);
  if (!chapter) return undefined;
  const oldHashes = new Set(previousHashes.values());
  const hashes = new Set(chapter.hunkIds.map((id) => nextHashes.get(id)).filter((h) => h !== undefined));
  const pathOf = (tour: Tour) => new Map(tour.hunks.map((h) => [h.id, h.path]));
  const newPaths = pathOf(next);
  const oldPaths = pathOf(previous);
  const paths = new Set(chapter.hunkIds.map((id) => newPaths.get(id)));
  let best: { id: string; hunks: number; files: number } | undefined;
  for (const old of previous.chapters) {
    if (!previous.narrations[old.id]) continue;
    const hunks = old.hunkIds.filter((id) => hashes.has(previousHashes.get(id) ?? '')).length;
    const files = new Set(old.hunkIds.map((id) => oldPaths.get(id)).filter((p) => paths.has(p))).size;
    if (!files) continue;
    if (!best || hunks > best.hunks || (hunks === best.hunks && files > best.files)) best = { id: old.id, hunks, files };
  }
  if (!best) return undefined;
  const { hunk, test } = idMaps(previous, previousHashes, next, nextHashes);
  return {
    fromChapterId: best.id,
    narration: remapOrMark(previous.narrations[best.id]!, hunk, test),
    changed: chapter.hunkIds.filter((id) => !oldHashes.has(nextHashes.get(id) ?? '')),
  };
}

const same = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** The words of a diagram or table, without its citations. */
function visualWords(v: Visual | undefined): string {
  if (!v) return '';
  const words = v.kind === 'sequence' ? [v.caption, ...v.participants, ...v.steps.flatMap((s) => [s.from, s.to, s.text])] : [v.caption, ...v.columns, ...v.rows.flatMap((r) => r.cells)];
  return words.map(same).join('\0');
}

/**
 * What `narration` says that `draft` did not: sentences, test entries and diagrams that are new
 * or reworded. A sentence counts as said when either list of the draft has it word for word.
 * Without a draft the whole chapter is new.
 */
export function narrationNews(draft: NarrationDraft | undefined, narration: ChapterNarration): NarrationNews {
  if (!draft) return { chapter: true, points: [], reviewFocus: [], tests: [] };
  const old = draft.narration;
  const said = new Set([...old.points, ...old.reviewFocus].map((p) => same(p.text)));
  const fresh = (list: Point[]) => list.flatMap((p, i) => (said.has(same(p.text)) ? [] : [i]));
  const entry = (t: { checks: string; concern?: string }) => `${same(t.checks)}\0${same(t.concern)}`;
  const oldTests = new Map((old.tests ?? []).map((t) => [t.test, entry(t)]));
  return {
    ...(same(old.summary) !== same(narration.summary) ? { summary: true as const } : {}),
    points: fresh(narration.points),
    reviewFocus: fresh(narration.reviewFocus),
    tests: (narration.tests ?? []).filter((t) => oldTests.get(t.test) !== entry(t)).map((t) => t.test),
    ...(narration.visual && visualWords(narration.visual) !== visualWords(old.visual) ? { visual: true as const } : {}),
  };
}

/** The draft as `read_chapter` shows it to the narrator, ahead of the chapter's hunks. */
export function renderDraft(draft: NarrationDraft, commit: string): string[] {
  const n = draft.narration;
  const cites = (ids: string[]) => (ids.length ? ` [${ids.join(', ')}]` : '');
  const point = (p: Point) => [`- ${p.text}${cites(p.cites)}`, ...(p.quote ? [`  Quote: ${p.quote}`] : []), ...(p.detail ? [`  Detail: ${p.detail}`] : [])];
  const visual = (v: Visual) =>
    v.kind === 'sequence'
      ? [`Visual: sequence "${v.caption}", participants ${v.participants.join(', ')}`, ...v.steps.map((s) => `- ${s.from} -> ${s.to}: ${s.text}${cites(s.cites)}`)]
      : [`Visual: table "${v.caption}", columns ${v.columns.join(' | ')}`, ...v.rows.map((r) => `- ${r.cells.join(' | ')}${cites(r.cites)}`)];
  return [
    `Narration of the previous tour of this PR, at commit ${commit} (its chapter ${draft.fromChapterId}). Start from it: keep each sentence that still holds word for word, rewrite only what the new commits changed, drop what no longer holds and add what is new. Cite this tour's ids; ${CHANGED} stands for a hunk or test that is no longer the same. The page marks every new or reworded sentence as new since ${commit}.`,
    draft.changed.length ? `New or changed since ${commit}: ${draft.changed.join(', ')}.` : `No hunk of this chapter changed since ${commit}; the chapter now groups them differently.`,
    `Title: ${n.title}`,
    `Attention: ${n.attention}`,
    `Summary: ${n.summary}`,
    ...(n.points.length ? ['Points:', ...n.points.flatMap(point)] : []),
    ...(n.reviewFocus.length ? ['Review focus:', ...n.reviewFocus.flatMap(point)] : []),
    ...(n.tests?.length ? ['Tests:', ...n.tests.map((t) => `- ${t.test}: ${t.checks}${t.concern ? ` Concern: ${t.concern}` : ''}`)] : []),
    ...(n.visual ? visual(n.visual) : []),
  ];
}

/** The same narration with every hunk and test id moved, and `CHANGED` for those with no match. */
function remapOrMark(n: ChapterNarration, hunk: IdMap, test: IdMap): ChapterNarration {
  const cites = (ids: string[]) => ids.map((id) => hunk(id) ?? CHANGED);
  const point = (p: Point): Point => ({ ...p, cites: cites(p.cites) });
  return {
    ...n,
    points: n.points.map(point),
    reviewFocus: n.reviewFocus.map(point),
    ...(n.tests ? { tests: n.tests.map((t) => ({ ...t, test: test(t.test) ?? CHANGED })) } : {}),
    ...(n.visual
      ? {
          visual:
            n.visual.kind === 'sequence'
              ? { ...n.visual, steps: n.visual.steps.map((s) => ({ ...s, cites: cites(s.cites) })) }
              : { ...n.visual, rows: n.visual.rows.map((r) => ({ ...r, cites: cites(r.cites) })) },
        }
      : {}),
  };
}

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
