// The parts of a huge PR: chapters grouped by what they use of each other, the links between
// parts, the narrator's index that lists them and the overview that names them.
import { describe, expect, it } from 'vitest';
import { buildDiffIndex, validateOverview } from '../../plugin/src/core/narration.ts';
import { chapterParts, chapterShape, communities, partName } from '../../plugin/src/core/parts.ts';
import { renderIndex } from '../../plugin/src/core/render.ts';
import type { ChapterNarration, Tour } from '../../plugin/src/core/types.ts';
import { chapterMap } from '../../plugin/src/core/visuals.ts';
import { entryOf, partsTour } from '../fixtures/parts-tour.ts';
import { mapTour } from '../fixtures/map-tour.ts';

describe('communities', () => {
  it('splits two groups that link a lot inside and once between them', () => {
    const weights = new Map([
      ['a>b', 3],
      ['a>c', 2],
      ['b>c', 2],
      ['c>d', 1],
      ['d>e', 3],
      ['d>f', 2],
      ['e>f', 2],
    ]);
    expect(communities(['a', 'b', 'c', 'd', 'e', 'f'], weights)).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
    ]);
  });

  it('gives the same groups every time, and leaves nodes alone when nothing links them', () => {
    const weights = new Map([...'abcdefgh'].slice(1).map((n, i) => [`${'abcdefgh'[i]}>${n}`, 1]));
    const first = communities([...'abcdefgh'], weights);
    expect(communities([...'abcdefgh'], weights)).toEqual(first);
    expect(first.flat().sort()).toEqual([...'abcdefgh']);
    expect(communities(['a', 'b'], new Map())).toEqual([['a'], ['b']]);
  });
});

describe('chapterParts', () => {
  const prepared = partsTour();
  const { tour } = prepared;
  const map = chapterMap(tour, prepared.lines);
  const chapterOf = (feature: string) => tour.chapters.filter((c) => tour.hunks.find((h) => h.id === c.hunkIds[0])!.path.startsWith(`src/${feature}/`)).map((c) => c.id);
  const parts = chapterParts(tour, map)!;

  it('groups the chapters of a PR too big to draw by what they use of each other', () => {
    expect(parts.parts.map((p) => p.chapters)).toEqual([chapterOf('billing'), chapterOf('accounts'), chapterOf('reports')]);
    expect(parts.parts.map((p) => p.folder)).toEqual(['src/billing', 'src/accounts', 'src/reports']);
    expect(parts.parts.map((p) => p.lines)).toEqual(parts.parts.map((p) => p.chapters.reduce((n, id) => n + tour.chapters.find((c) => c.id === id)!.lines, 0)));
    expect(parts.unlinked).toEqual([]);
  });

  it('links a part to the parts that use its names, and draws the parts', () => {
    expect(parts.edges).toEqual([
      { from: 'P2', to: 'P1', symbols: [entryOf('accounts', 'load')], guessed: true },
      { from: 'P1', to: 'P3', symbols: [entryOf('billing', 'load')], guessed: true },
    ]);
    expect(parts.parts.map((p) => p.names)).toEqual([[entryOf('billing', 'load')], [entryOf('accounts', 'load')], []]);
    expect(parts.structure.verdict).toBe('drawing');
  });

  it('leaves out PRs small enough to draw chapter by chapter', async () => {
    const small = mapTour();
    expect(chapterParts(small.tour, chapterMap(small.tour, small.lines))).toBeUndefined();
    const shape = await chapterShape(tour, map);
    expect(shape.parts?.parts).toHaveLength(3);
    expect(shape.partsLayout?.cards).toHaveLength(3);
  });

  it('lists the parts in the index, for Claude to name', () => {
    const index = renderIndex(tour, 1, undefined, parts).text;
    expect(index).toContain('## Parts (this PR is too big to draw chapter by chapter');
    expect(index).toContain(`- P1: ${chapterOf('billing').join(', ')} (5 chapters, 615 lines) · most changes in src/billing · other parts use its ${entryOf('billing', 'load')} · uses P2`);
    expect(renderIndex(tour, 1).text).not.toContain('## Parts');
  });

  describe('names in the overview', () => {
    const narrated: Tour = {
      ...tour,
      narrations: Object.fromEntries(
        tour.chapters.map((c) => [c.id, { title: 'A step', summary: 'Adds a step.', points: [{ text: 'Adds it.', cites: [c.hunkIds[0]!] }], reviewFocus: [], attention: 'normal', narratedAt: '' } satisfies ChapterNarration]),
      ),
    };
    const index = buildDiffIndex(narrated, prepared.lines);
    const overview = {
      intent: 'Adds accounts, billing and reports in one go.',
      behaviorChanges: [{ text: 'Billing loads accounts first.', cites: [tour.hunks[0]!.id] }],
      notVerified: ['Tests were not run.'],
    };

    it('keeps a name with the chapters of its part', () => {
      const result = validateOverview(narrated, { ...overview, parts: [{ part: 'P1', title: 'Bill accounts' }, { part: 'P2', title: 'Load accounts' }, { part: 'P3', title: 'Report on bills' }] }, index, parts.parts);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.parts).toEqual([
        { chapters: chapterOf('billing'), title: 'Bill accounts' },
        { chapters: chapterOf('accounts'), title: 'Load accounts' },
        { chapters: chapterOf('reports'), title: 'Report on bills' },
      ]);
      const named = { ...narrated, overview: result.value };
      expect(partName(named, parts.parts[1]!)).toBe('Load accounts');
      // A part with other chapters is another part.
      expect(partName(named, { ...parts.parts[1]!, chapters: parts.parts[1]!.chapters.slice(1) })).toBeUndefined();
    });

    it('asks for a name for every part, and only for parts the PR has', () => {
      const missing = validateOverview(narrated, { ...overview, parts: [{ part: 'P1', title: 'Bill accounts' }, { part: 'P9', title: 'Nothing' }] }, index, parts.parts);
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.errors).toContain('parts.1.part: P9 is not a part of this PR (parts: P1, P2, P3)');
        expect(missing.errors).toContain('parts: name every part read_index lists; missing P2, P3');
      }
      const none = validateOverview(narrated, { ...overview, parts: [{ part: 'P1', title: 'Bill accounts' }] }, index);
      expect(none.ok).toBe(false);
      if (!none.ok) expect(none.errors).toContain('parts.0.part: P1 is not a part of this PR; leave parts out');
      const plain = validateOverview(narrated, overview, index);
      expect(plain.ok && plain.value.parts).toBe(undefined);
    });
  });
});
