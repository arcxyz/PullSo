// A small but complete tour for the demo server and the browser tests: code, tests with a
// changed expectation, comment-only lines, a lockfile, and narration that arrives in steps.
import { dependencyReports } from '../../plugin/src/core/dependencies.ts';
import type { TourStore } from '../../plugin/src/core/store.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { ChapterNarration, PreparedTour, Tour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

const cart = (tax: string, extra = '') => `// Cart totals.
export interface Line {
  price: number;
  quantity: number;
}

/** Sum of every line, before tax. */
export function subtotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
}

// Tax rate for the shop's country.
export const TAX = ${tax};

export function total(lines: Line[]): number {
  return Math.round(subtotal(lines) * (1 + TAX) * 100) / 100;
}
${extra}`;

const discount = `
// Discounts apply before tax.
// They never make a total negative.
export function discounted(lines: Line[], percent: number): number {
  const base = subtotal(lines) * (1 - percent / 100);
  return Math.max(0, Math.round(base * (1 + TAX) * 100) / 100);
}
`;

const cartTest = (expected: string, more = '') => `import { describe, expect, it } from 'vitest';
import { total } from './cart';

describe('cart', () => {
  it('adds tax to the subtotal', () => {
    expect(total([{ price: 10, quantity: 2 }])).toBe(${expected});
  });
${more}});
`;

const discountTest = `
  it('never goes below zero', () => {
    expect(discounted([{ price: 5, quantity: 1 }], 150)).toBe(0);
  });
`;

const lock = (version: string) => `${JSON.stringify({ name: 'shop', lockfileVersion: 3, packages: { 'node_modules/left-pad': { version } } }, null, 2)}\n`;

/** The demo PR's files at its head, for "More context" around a hunk. */
export const demoHead: Record<string, string> = {
  'src/cart.ts': cart('0.21', discount),
  'src/cart.test.ts': cartTest('24.2', discountTest),
  'package-lock.json': lock('1.3.0'),
};

/** Reads a demo file at the PR's head, as the server's `headFile` option. */
export const demoHeadFile = async (_tour: unknown, path: string) => demoHead[path];

export function demoTour(): PreparedTour {
  const prepared = buildTour({
    pr: fakePr({
      title: 'Apply discounts before tax',
      body: 'Adds percentage discounts to the cart and raises the tax rate to 21%.',
      author: 'octo',
      additions: 24,
      deletions: 4,
      changedFiles: 4,
    }),
    diff: diffOf(
      { 'src/cart.ts': cart('0.2'), 'src/cart.test.ts': cartTest('24'), 'package-lock.json': lock('1.0.0') },
      {
        'src/cart.ts': cart('0.21', discount),
        'src/cart.test.ts': cartTest('24.2', discountTest),
        'package-lock.json': lock('1.3.0'),
        'docs/discounts.md': '# Discounts\n\nA discount is a percentage taken off the subtotal, before tax.\n',
      },
    ),
    source: 'api',
  });
  const dependencies = dependencyReports(prepared.tour, prepared.lines, new Map(Object.entries(demoHead)));
  if (dependencies.length) prepared.tour.dependencies = dependencies;
  return prepared;
}

/** The narration Claude would write for the first chapter: title, points citing hunks with folded detail, a sequence, tests. */
export function narrateFirstChapter(store: TourStore, tour: Tour): Tour {
  const chapter = tour.chapters[0]!;
  const [first, second] = chapter.hunkIds;
  const tests = (tour.tests ?? []).filter((test) => chapter.hunkIds.includes(test.hunkIds[0]!));
  const narration: ChapterNarration = {
    title: 'Discounts come off before tax',
    summary: '**Every total changes**: tax rises to 21%, and discounts come off before it.',
    points: [
      { text: 'The tax rate goes from 20% to 21%.', cites: [first!], detail: 'Only `TAX` changes; every total that adds tax reads it.' },
      { text: 'A percentage discount comes off the subtotal, before tax.', cites: [second ?? first!], detail: '`discounted()` rounds to cents and never returns less than zero.' },
    ],
    reviewFocus: [{ text: 'Check that `discounted()` clamps at zero after rounding.', cites: [second ?? first!] }],
    attention: 'careful',
    visual: {
      kind: 'sequence',
      caption: 'How a discounted total is worked out',
      participants: ['discounted()', 'subtotal()', 'TAX'],
      steps: [
        { from: 'discounted()', to: 'subtotal()', text: 'Sums every line', cites: [second ?? first!] },
        { from: 'subtotal()', to: 'discounted()', text: 'Returns the subtotal', cites: [second ?? first!] },
        { from: 'discounted()', to: 'TAX', text: 'Takes the percentage off, then adds tax', cites: [second ?? first!, first!] },
        { from: 'discounted()', to: 'discounted()', text: 'Rounds to cents, never below zero', cites: [second ?? first!] },
      ],
    },
    tests: tests.map((test) => ({
      test: test.id,
      checks: `Checks \`${test.name}\` with one cart line.`,
      ...(test.status === 'changed' ? { concern: 'Its expected total changed in the same PR that changed the tax rate.' } : {}),
    })),
    narratedAt: new Date().toISOString(),
  };
  const next: Tour = { ...tour, status: 'narrating', narrations: { ...tour.narrations, [chapter.id]: narration } };
  store.update(next);
  return next;
}
