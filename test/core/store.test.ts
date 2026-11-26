// What the reader marked: hunks are remembered by content for the whole PR, so a push keeps
// the review of everything it did not change.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTour, TourStore } from '../../plugin/src/core/index.ts';
import { carefulShareWarning } from '../../plugin/src/core/service.ts';
import type { ChapterNarration } from '../../plugin/src/core/types.ts';
import { codeLines, diffOf, fakePr } from '../helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'pullso-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base = { 'src/a.ts': codeLines('a', 20), 'src/b.ts': codeLines('b', 20) };
const version = (sha: string, b: string) =>
  buildTour({
    pr: fakePr({ headSha: sha.repeat(40) }),
    diff: diffOf(base, { 'src/a.ts': `${codeLines('a', 20)}export const added = 1;\n`, 'src/b.ts': `${codeLines('b', 20)}${b}` }),
    source: 'api',
  });

describe('review marks', () => {
  it('survive new commits for the hunks they did not change', () => {
    const store = new TourStore(join(dir, 'push.db'));
    const first = version('1', 'export const b = 1;\n');
    store.save(first);
    const hunkOf = (tour: typeof first.tour, path: string) => tour.hunks.find((h) => h.path === path)!.id;
    store.markHunks(first.tour, [hunkOf(first.tour, 'src/a.ts'), hunkOf(first.tour, 'src/b.ts')], true);
    expect(store.marks(first.tour).hunks.size).toBe(2);

    // A push changes b.ts only: a.ts stays marked, b.ts shows as changed since it was seen.
    const second = version('2', 'export const b = 2;\n');
    store.save(second);
    const marks = store.marks(second.tour);
    expect([...marks.hunks.keys()]).toEqual([hunkOf(second.tour, 'src/a.ts')]);
    expect([...marks.changed]).toEqual(['src/b.ts']);

    // Marking b.ts again clears the old version.
    store.markHunks(second.tour, [hunkOf(second.tour, 'src/b.ts')], true);
    expect(store.marks(second.tour).changed.size).toBe(0);
    store.close();
  });

  it('count a chapter as reviewed once all its hunks are marked', () => {
    const store = new TourStore(join(dir, 'chapters.db'));
    const prepared = version('3', 'export const b = 3;\n');
    store.save(prepared);
    const { tour } = prepared;
    const chapter = tour.chapters.find((c) => c.hunkIds.length > 1)!;
    store.markHunks(tour, chapter.hunkIds.slice(0, 1), true);
    expect(store.progress(tour)).toEqual({});
    store.setReviewed(tour, chapter.id, true);
    expect(store.progress(tour)[chapter.id]).toEqual(expect.any(String));
    store.setReviewed(tour, chapter.id, false);
    expect(store.progress(tour)).toEqual({});
    store.close();
  });
});

describe('notes', () => {
  it('stay with their change across commits, and come back apart when it changes', () => {
    const store = new TourStore(join(dir, 'notes.db'));
    const first = version('4', 'export const b = 4;\n');
    store.save(first);
    const hunkOf = (tour: typeof first.tour, path: string) => tour.hunks.find((h) => h.path === path)!.id;
    store.setNote(first.tour, hunkOf(first.tour, 'src/a.ts'), '  Why a constant?  ');
    store.setNote(first.tour, hunkOf(first.tour, 'src/b.ts'), 'Check b');
    expect(store.notes(first.tour).byHunk.get(hunkOf(first.tour, 'src/a.ts'))).toMatchObject({ path: 'src/a.ts', text: 'Why a constant?' });

    const second = version('5', 'export const b = 5;\n');
    store.save(second);
    const notes = store.notes(second.tour);
    expect([...notes.byHunk.keys()]).toEqual([hunkOf(second.tour, 'src/a.ts')]);
    expect(notes.stale).toMatchObject([{ path: 'src/b.ts', text: 'Check b' }]);

    store.setNote(second.tour, hunkOf(second.tour, 'src/a.ts'), '');
    expect(store.notes(second.tour).byHunk.size).toBe(0);
    store.close();
  });
});

describe('careful share', () => {
  const narration = (attention: ChapterNarration['attention']): ChapterNarration => ({
    title: 'x',
    summary: 'x',
    points: [],
    reviewFocus: [],
    attention,
    narratedAt: '2026-11-25T00:00:00Z',
  });

  it('warns when careful chapters hold more than half the lines to review', () => {
    const built = buildTour({ pr: fakePr(), diff: diffOf({}, { 'src/a.ts': codeLines('a', 40) }), source: 'api' }).tour;
    // Three chapters of 40 lines each.
    const tour = { ...built, chapters: ['C1', 'C2', 'C3'].map((id) => ({ ...built.chapters[0]!, id, lines: 40 })) };
    const [a, b, c] = tour.chapters;
    expect(carefulShareWarning(tour, { [a!.id]: narration('careful') })).toBeUndefined();
    expect(carefulShareWarning(tour, { [a!.id]: narration('careful'), [b!.id]: narration('careful'), [c!.id]: narration('normal') })).toMatch(
      /hold 80 of the 120 lines/,
    );
  });
});
