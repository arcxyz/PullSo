import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { validateChapterNarration, buildDiffIndex } from '../../plugin/src/core/narration.ts';
import { renderChapter, renderIndex } from '../../plugin/src/core/render.ts';
import { TourService } from '../../plugin/src/core/service.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

const BASE = {
  'src/cart.ts': 'export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n',
  'src/price.ts': 'export function priceOf(id: string) {\n  return id.length;\n}\n',
  'src/cart.test.ts': [
    "import { total } from './cart';",
    '',
    "describe('cart', () => {",
    "  test('sums items', () => {",
    '    expect(total([1, 2])).toBe(3);',
    '  });',
    '',
    "  test('old behavior', () => {",
    '    expect(total([])).toBe(0);',
    '  });',
    '});',
    '',
  ].join('\n'),
};

const HEAD = {
  'src/cart.ts':
    'export function total(items: number[]) {\n  return items.reduce((a, b) => a + b, 1);\n}\n\nexport function discount(value: number) {\n  return value * 0.9;\n}\n',
  'src/price.ts': 'export function priceOf(id: string) {\n  return id.length * 2;\n}\n',
  'src/cart.test.ts': [
    "import { discount, total } from './cart';",
    '',
    "describe('cart', () => {",
    "  test('sums items', () => {",
    '    expect(total([1, 2])).toBe(4);',
    '  });',
    '',
    "  test.only('applies discount', () => {",
    '    expect(discount(10)).toBeDefined();',
    '  });',
    '',
    "  it.skip('later', () => {});",
    '});',
    '',
  ].join('\n'),
};

function sample() {
  const sources = new Map([['src/cart.test.ts', HEAD['src/cart.test.ts']]]);
  const prepared = buildTour({ pr: fakePr(), source: 'api', diff: diffOf(BASE, HEAD) }, sources);
  const test = (name: string) => prepared.tour.tests!.find((t) => t.name === name)!;
  const path = (fileId: string) => prepared.tour.files.find((f) => f.id === fileId)!.path;
  return { ...prepared, sources, test, path };
}

describe('findTests', () => {
  it('finds added, changed and removed tests with their warnings and the code they mention', () => {
    const { tour, test, path } = sample();
    expect(tour.tests!.map((t) => [t.id, t.name, t.status])).toEqual([
      ['T1', 'sums items', 'changed'],
      ['T2', 'applies discount', 'added'],
      ['T3', 'later', 'added'],
      ['T4', 'old behavior', 'removed'],
    ]);
    expect(test('sums items')).toMatchObject({ suite: ['cart'], line: 4, assertions: 1, complete: true });
    expect(test('sums items').warnings).toEqual([{ kind: 'expectation-changed', detail: expect.stringContaining('toBe(3)') }]);
    expect(test('applies discount').warnings.map((w) => w.kind)).toEqual(['focused', 'weak-assertions']);
    // An empty skipped placeholder only warns that it is skipped.
    expect(test('later').warnings.map((w) => w.kind)).toEqual(['skipped']);
    expect(test('old behavior').warnings).toEqual([]);

    const mentions = (name: string) => test(name).mentions.map((m) => m.symbol);
    expect(mentions('applies discount')).toEqual(['discount']);
    // `total` changed inside its body, which git shows as context: it still counts as changed.
    expect(mentions('sums items')).toEqual(['total']);
    expect(tour.untested!.map(path)).toEqual(['src/price.ts']);
  });

  it('turns test facts into hunk flags and counts test lines apart', () => {
    const { tour } = sample();
    const testHunk = tour.hunks.find((h) => h.path === 'src/cart.test.ts')!;
    expect(testHunk.flags.map((f) => f.kind)).toEqual(expect.arrayContaining(['test-focused', 'expectation-changed', 'test-skipped', 'test-removed']));
    expect(tour.stats.testLines).toBe(testHunk.additions + testHunk.deletions);
  });

  it('shows tests in the index and the chapter, with the whole body of a changed test', () => {
    const { tour, lines, sources } = sample();
    expect(renderIndex(tour).text).toMatch(/Tests: 2 added, 1 changed, 1 removed/);
    expect(renderIndex(tour).text).toContain('src/price.ts');
    const chapter = tour.chapters.find((c) => c.hunkIds.includes(tour.tests![0]!.hunkIds[0]!))!;
    const text = renderChapter(tour, chapter, lines, 1, 700, sources).text;
    expect(text).toContain('T1');
    expect(text).toContain('sums items');
    expect(text).toContain('read_test_file');
  });
});

describe('test narration', () => {
  const entry = (test: string, checks: string) => ({ test, checks });
  const base = (hunk: string) => ({
    title: 'Count a discount in the cart',
    summary: 'The cart total starts at one and a discount helper is added.',
    points: [{ text: 'Adds `discount`.', cites: [hunk] }],
    attention: 'normal',
  });

  it('asks for every added or changed test of the chapter and checks their code mentions', () => {
    const { tour, lines, sources } = sample();
    const index = buildDiffIndex(tour, lines, sources);
    const chapter = tour.chapters.find((c) => c.hunkIds.includes(tour.tests![0]!.hunkIds[0]!))!;
    const hunk = chapter.hunkIds[0]!;

    const missing = validateChapterNarration(tour, chapter.id, { ...base(hunk), tests: [entry('T1', 'Checks that `total([1, 2])` is now 4.')] }, index);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.join('\n')).toMatch(/missing T2, T3/);

    const wrong = validateChapterNarration(
      tour,
      chapter.id,
      {
        ...base(hunk),
        tests: [
          entry('T1', 'Checks that `total([1, 2])` is now 4.'),
          entry('T2', 'Only checks that `discount(10)` returns something.'),
          entry('T3', 'Is skipped, so it checks nothing yet.'),
          entry('T9', 'Does not exist.'),
        ],
      },
      index,
    );
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.errors.join('\n')).toMatch(/T9 is not a test of this PR/);

    const good = validateChapterNarration(
      tour,
      chapter.id,
      {
        ...base(hunk),
        tests: [
          entry('T1', 'Checks that `total([1, 2])` is now 4.'),
          { test: 'T2', checks: 'Only checks that `discount(10)` returns something.', concern: 'It never checks the 10% value.' },
          entry('T3', 'Is skipped, so it checks nothing yet.'),
        ],
      },
      index,
    );
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.value.tests).toHaveLength(3);
  });
});

describe('TourService test sources', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reads changed test files at head, so test bodies outside the diff are complete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pullso-tests-'));
    dirs.push(dir);
    const pr = fakePr({ changedFiles: 3, additions: 12, deletions: 6 });
    const diff = diffOf(BASE, HEAD);
    const asked: string[] = [];
    const client = {
      auth: { source: 'test' },
      getPullRequest: async () => pr,
      getPullRequestDiff: async () => diff,
      getFileText: async (_ref: unknown, path: string) => {
        asked.push(path);
        return HEAD[path as keyof typeof HEAD];
      },
      getMergeBase: async () => pr.baseSha,
    } as unknown as GitHubClient;
    const service = new TourService({ cacheDir: dir, client });
    const { tour } = await service.prepare('acme/shop#7');
    // Without a token a small PR is read file by file: the base and head of each file to parse,
    // once. The test file's head read for parsing is the one the tests are read from.
    expect(asked.filter((p) => p !== '.gitattributes').sort()).toEqual(['src/cart.test.ts', 'src/cart.test.ts', 'src/cart.ts', 'src/cart.ts', 'src/price.ts', 'src/price.ts']);
    expect(tour.tests!.every((t) => t.complete)).toBe(true);

    expect(service.testFile(tour.id, 'src/cart.test.ts', 4, 5)).toBe(
      "src/cart.test.ts at the PR head (14 lines)\n4 |   test('sums items', () => {\n5 |     expect(total([1, 2])).toBe(4);\n[Lines 4-5 of 14; call again with startLine=6 for more]",
    );
    expect(() => service.testFile(tour.id, 'src/cart.ts')).toThrow(/not a test file this PR changes. Test files: src\/cart.test.ts/);
    service.store.close();
  });
});
