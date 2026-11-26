// How the overview shows the chapters connect: the chapters to read first, the links drawn
// among the rest, and when a drawing would not help.
import { describe, expect, it } from 'vitest';
import { CARD_WIDTH, chapterStructure, drawnLink, layoutStructure } from '../../plugin/src/core/structure.ts';
import type { Chapter, UseKind } from '../../plugin/src/core/types.ts';
import type { ChapterMap, MapEdge } from '../../plugin/src/core/visuals.ts';

const chapter = (id: string) => ({ id, kind: 'change', hunkIds: [], autoTitle: id }) as unknown as Chapter;
const link = (from: string, to: string, ...kinds: UseKind[]): MapEdge => ({ from, to, symbols: [`${from}To${to}`], kinds });
const mapOf = (ids: string[], edges: MapEdge[]): ChapterMap => ({ chapters: ids.map(chapter), edges });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `C${i + 1}`);

describe('drawnLink', () => {
  it('draws calls, inheritance, references and links matched line by line, not types or imports alone', () => {
    expect(drawnLink(link('C1', 'C2', 'call'))).toBe(true);
    expect(drawnLink(link('C1', 'C2', 'inheritance'))).toBe(true);
    expect(drawnLink(link('C1', 'C2', 'type', 'reference'))).toBe(true);
    expect(drawnLink({ from: 'C1', to: 'C2', symbols: ['placeOrder'], guessed: true })).toBe(true);
    expect(drawnLink(link('C1', 'C2', 'type'))).toBe(false);
    expect(drawnLink(link('C1', 'C2', 'type', 'import'))).toBe(false);
  });
});

describe('chapterStructure', () => {
  // C1 defines what C2 to C5 use; among those, C2 calls into C3, C4 shares a type with C5,
  // and C5 calls into C6, which uses nothing from C1. C7 links to nothing.
  const edges = [
    link('C1', 'C2', 'call'),
    link('C1', 'C3', 'type'),
    link('C1', 'C4', 'call'),
    link('C1', 'C5', 'inheritance'),
    link('C2', 'C3', 'call'),
    link('C4', 'C5', 'type'),
    link('C5', 'C6', 'call', 'type'),
  ];
  const map = mapOf(ids(7), edges);

  it('puts first the chapter most of the others use, types included', () => {
    const structure = chapterStructure(map);
    expect(structure.linked).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6']);
    expect(structure.base).toEqual(['C1']);
    expect(structure.rest).toEqual(['C2', 'C3', 'C4', 'C5', 'C6']);
    expect(structure.usesBase).toEqual(['C2', 'C3', 'C4', 'C5']);
  });

  it('draws the links that carry behaviour among the rest, and only lists those that share types', () => {
    const structure = chapterStructure(map);
    expect(structure.drawn.map((e) => `${e.from}>${e.to}`)).toEqual(['C2>C3', 'C5>C6']);
    expect(structure.typesOnly.map((e) => `${e.from}>${e.to}`)).toEqual(['C4>C5']);
    expect(structure.mutual).toEqual([]);
    expect(structure.cycle).toEqual([]);
    expect(structure.verdict).toBe('drawing');
  });

  it('names the chapters that use each other', () => {
    const structure = chapterStructure(mapOf(ids(7), [...edges, link('C3', 'C2', 'call')]));
    expect(structure.mutual).toEqual([['C2', 'C3']]);
    expect(structure.cycle).toEqual(['C2', 'C3']);
  });

  it('keeps a base only when at least two thirds of the others, and three or more, use it', () => {
    // Used by two of the three others: too few to read first.
    expect(chapterStructure(mapOf(ids(4), [link('C1', 'C2', 'call'), link('C1', 'C3', 'call'), link('C3', 'C4', 'call')])).base).toEqual([]);
    // Used by four of the six others: two thirds.
    const four = chapterStructure(mapOf(ids(7), [...['C2', 'C3', 'C4', 'C5'].map((to) => link('C1', to, 'call')), link('C6', 'C7', 'call')]));
    expect(four.base).toEqual(['C1']);
  });

  it('calls a loop through most of the rest a tangle, too big to draw', () => {
    const ring = ids(12).map((id, i, all) => link(id, all[(i + 1) % all.length]!, 'call'));
    const structure = chapterStructure(mapOf(ids(12), ring));
    expect(structure.verdict).toBe('tangle');
    expect(structure.cycle).toEqual(ids(12));
  });

  it('calls many chapters without such a loop too large to draw', () => {
    const chain = ids(12).slice(1).map((id, i) => link(`C${i + 1}`, id, 'call'));
    const structure = chapterStructure(mapOf(ids(12), chain));
    expect(structure.verdict).toBe('large');
    expect(structure.cycle).toEqual([]);
  });
});

describe('layoutStructure', () => {
  it('puts each card above the chapters that use it, with an arrow from one to the other', async () => {
    const structure = chapterStructure(mapOf(ids(4), [link('C1', 'C2', 'call'), link('C2', 'C3', 'call'), link('C2', 'C4', 'call')]));
    const layout = (await layoutStructure(structure))!;
    const y = Object.fromEntries(layout.cards.map((c) => [c.id, c.y]));
    expect(y['C1']!).toBeLessThan(y['C2']!);
    expect(y['C2']!).toBeLessThan(y['C3']!);
    expect(y['C3']).toBe(y['C4']);
    expect(layout.links.map((l) => `${l.from}>${l.to}`)).toEqual(['C1>C2', 'C2>C3', 'C2>C4']);
    for (const l of layout.links) expect(l.points.length).toBeGreaterThanOrEqual(2);
    expect(layout.width).toBeGreaterThan(2 * CARD_WIDTH);
  });

  it('lays out nothing when nothing is drawn', async () => {
    const ring = ids(12).map((id, i, all) => link(id, all[(i + 1) % all.length]!, 'call'));
    expect(await layoutStructure(chapterStructure(mapOf(ids(12), ring)))).toBeUndefined();
    expect(await layoutStructure(chapterStructure(mapOf(ids(4), [link('C1', 'C2', 'type'), link('C3', 'C4', 'import')])))).toBeUndefined();
  });
});
