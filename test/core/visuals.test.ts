// What PullSo draws from the diff alone: the chapter map, the test coverage table and exported
// signatures. Each must leave out what it cannot tell with confidence.
import { describe, expect, it } from 'vitest';
import { chapterMap, codeChapters, distinctive, mapWorthDrawing, signatureChanges, testCoverage } from '../../plugin/src/core/visuals.ts';
import { mapTour } from '../fixtures/map-tour.ts';
import { symbolsTour } from '../fixtures/symbols-tour.ts';

describe('chapterMap', () => {
  const { tour, lines } = mapTour();
  const chapterOf = (path: string) => tour.chapters.find((c) => c.hunkIds.some((id) => tour.hunks.find((h) => h.id === id)!.path === path))!.id;
  const pricing = chapterOf('src/pricing/price.ts');
  const stock = chapterOf('src/inventory/stock.ts');
  const routes = chapterOf('src/api/routes.ts');
  const receipts = chapterOf('src/receipts/send.ts');

  it('links the chapter that defines a name to every chapter that uses it', () => {
    const map = chapterMap(tour, lines);
    // Matched line by line (nothing here was parsed), so how each name is used is not known.
    expect(map.edges).toEqual(
      expect.arrayContaining([
        { from: stock, to: pricing, symbols: ['reserveStock'], guessed: true },
        { from: pricing, to: routes, symbols: ['placeOrder'], guessed: true },
        { from: pricing, to: receipts, symbols: ['placeOrder', 'computePrice'], guessed: true },
      ]),
    );
    expect(map.edges).toHaveLength(3);
    expect(mapWorthDrawing(map)).toBe(true);
  });

  it('says how each name is used when the syntax analysis read both chapters', async () => {
    const parsed = await symbolsTour();
    expect(chapterMap(parsed.tour, parsed.lines).edges).toEqual([
      { from: 'C1', to: 'C2', symbols: ['taxRate'], kinds: ['call'] },
      { from: 'C1', to: 'C3', symbols: ['taxRate'], kinds: ['call'] },
      { from: 'C2', to: 'C3', symbols: ['cartTotal'], kinds: ['call'] },
    ]);
  });

  it('ignores short or plain names, indented definitions and comments', () => {
    const hunk = (chapter: string) => tour.chapters.find((c) => c.id === chapter)!.hunkIds[0]!;
    const synthetic = new Map<string, string[]>([
      [hunk(stock), ['+export function value(x) {', '+  function innerHelper() {}', '+export const PAGE_SIZE = 50;']],
      [hunk(pricing), ['+const total = value(1);', '+// innerHelper() runs first', '+  return innerHelper();']],
      [hunk(routes), ['+// PAGE_SIZE rows per page', '+const size = 10;']],
      [hunk(receipts), ['+const PAGE_SIZE = 20;']],
    ]);
    // `value` is too plain, `innerHelper` is indented, and the only mention of PAGE_SIZE
    // outside its chapter is a comment or a definition of its own.
    expect(chapterMap(tour, synthetic).edges).toEqual([]);
  });

  it('leaves out chapters with no code or tests, whose names are only mentioned', () => {
    const asDocs = { ...tour, files: tour.files.map((f) => (f.path === 'src/inventory/stock.ts' ? { ...f, category: 'docs' as const } : f)) };
    expect(codeChapters(asDocs).map((c) => c.id)).not.toContain(stock);
    expect(chapterMap(asDocs, lines).edges.map((e) => e.from)).not.toContain(stock);
    expect(testCoverage(asDocs).map((c) => c.chapter.id)).not.toContain(stock);
  });

  it('is not worth drawing for a few chapters or a single link', () => {
    const map = chapterMap(tour, lines);
    expect(mapWorthDrawing({ ...map, edges: map.edges.slice(0, 1) })).toBe(false);
    expect(mapWorthDrawing({ ...map, chapters: map.chapters.slice(0, 3) })).toBe(false);
  });
});

describe('distinctive', () => {
  it.each(['runCheck', 'TAX_RATE', 'OutboxDrain', 'is_valid'])('takes %s as a name worth following', (name) => {
    expect(distinctive(name)).toBe(true);
  });

  it.each(['rows', 'before', 'value', 'Order'])('leaves %s out: any file may use it for something else', (name) => {
    expect(distinctive(name)).toBe(false);
  });
});

describe('testCoverage', () => {
  it('lists the tests that name code each chapter changes, and none for the others', () => {
    const { tour } = mapTour();
    const coverage = testCoverage(tour);
    expect(coverage.map((c) => c.chapter.id)).toEqual(tour.chapters.filter((c) => c.kind === 'change').map((c) => c.id));
    const pricing = coverage.find((c) => c.chapter.hunkIds.includes(tour.hunks.find((h) => h.path === 'src/pricing/price.ts')!.id))!;
    expect(pricing.tests.map((t) => t.name)).toEqual(['places an order', 'prices an empty order at zero']);
    const stock = coverage.find((c) => c.chapter.hunkIds.includes(tour.hunks.find((h) => h.path === 'src/inventory/stock.ts')!.id))!;
    expect(stock.tests).toEqual([]);
  });

  it('leaves out removed tests', () => {
    const { tour } = mapTour();
    const removed = { ...tour, tests: (tour.tests ?? []).map((t) => ({ ...t, status: 'removed' as const })) };
    expect(testCoverage(removed).every((c) => c.tests.length === 0)).toBe(true);
  });
});

describe('signatureChanges', () => {
  it('shows an exported declaration before and after, without its body brace', () => {
    expect(signatureChanges('H1', ['-export function price(order: Order): number {', '+export function price(order: Order, rules: Rule[]): number {', ' }'])).toEqual([
      { name: 'price', hunkId: 'H1', before: 'export function price(order: Order): number', after: 'export function price(order: Order, rules: Rule[]): number' },
    ]);
  });

  it('marks a removed export with no after', () => {
    expect(signatureChanges('H2', ['-export const LIMIT = 10;'])).toEqual([{ name: 'LIMIT', hunkId: 'H2', before: 'export const LIMIT = 10' }]);
  });

  it('leaves out unchanged declarations and ones spread over several lines', () => {
    const lines = ['-export function same(a: number) {', '+export function same(a: number) {', '-export function long(', '-  a: number,', '+export function long<T>(', '+  a: T,'];
    expect(signatureChanges('H3', lines)).toEqual([]);
  });
});
