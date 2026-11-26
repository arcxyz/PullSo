// A PR read with the syntax analysis, for the demo server and the tests: what each hunk
// changes by name, declarations that change for their callers, a function moved to another file
// and edited on the way, one moved within its file, a hunk that only re-indents, and a Go file
// the analysis does not parse. The cart and the API use what the tax code changes. The API
// chapter can get a narration with a sequence along those calls.
import type { TourStore } from '../../plugin/src/core/store.ts';
import { grammarsFor, syntaxEngine, type SourcePair } from '../../plugin/src/core/syntax/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { ChapterNarration, PreparedTour, SequenceVisual, Tour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

/**
 * A table of figures. Each folder gets one, so the PR is over CHAPTER_MAX (400 lines) and each
 * folder makes a chapter of its own.
 */
const table = (name: string, prefix: string, n: number) =>
  `export const ${name}: Record<string, number> = {\n${Array.from({ length: n }, (_, i) => `  '${prefix}-${String(i).padStart(2, '0')}': ${(0.05 + (i % 17) / 100).toFixed(2)},`).join('\n')}\n};\n`;

const percent = `
/** Rates are stored as fractions; people read them as percentages. */
export function percent(rate: number): number {
  return rate * 100;
}
`;

const taxed = `
/** Whether a country has any tax at all. */
export const taxed = (country: string): boolean =>
  country !== 'XX';
`;

const ratesBase = `// Tax rates by country.
const COUNTRY_RATES: Record<string, number> = { ES: 0.21, FR: 0.2, DE: 0.19 };
${taxed}
/** The tax rate for a country, as a fraction. */
export function taxRate(country: string): number {
  return COUNTRY_RATES[country] ?? 0;
}
${percent}
export function formatRate(rate: number): string {
  return \`\${Math.round(percent(rate))}%\`;
}

export default taxRate;
`;

const ratesHead = `// Tax rates by country.
const COUNTRY_RATES: Record<string, number> = { ES: 0.21, FR: 0.2, DE: 0.19 };

/** The tax rate for a country, or for one of its regions, as a fraction. */
export function taxRate(country: string, region?: string): number {
  const regional = region === undefined ? undefined : REGION_RATES[\`\${country}-\${region}\`];
  return regional ?? COUNTRY_RATES[country] ?? 0;
}
${percent}
export function formatRate(rate: number): string {
    return \`\${Math.round(percent(rate))}%\`;
}

/** Regions with a rate of their own, as country-region. */
${table('REGION_RATES', 'ES', 200)}
/** The regions of a country that have a rate of their own. */
export function regionsOf(country: string): string[] {
  return Object.keys(REGION_RATES).filter((key) => key.startsWith(\`\${country}-\`));
}
${taxed}
export default taxRate;
`;

const round = `/** Rounds to cents, half away from zero, so negative amounts round like positive ones. */
export function roundCents(value: number): number {
  const cents = Math.round(Math.abs(value) * 100 + Number.EPSILON);
  return (Math.sign(value) * cents) / 100;
}
`;

const totalBase = `import { taxRate } from '../tax/rates';

export interface Line {
  price: number;
  quantity: number;
}

export function cartTotal(lines: Line[], country: string): number {
  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  return roundCents(subtotal * (1 + taxRate(country)));
}

export function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** What one line costs before tax. */
function lineTotal(line: Line): number {
  return line.price * line.quantity;
}
`;

const totalHead = `import { taxRate } from '../tax/rates';
import { roundCents } from '../tax/round';

export interface Line {
  price: number;
  quantity: number;
}

export function cartTotal(lines: Line[], country: string, region?: string): number {
  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  return roundCents(subtotal * (1 + taxRate(country, region)));
}

/** What one line costs before tax. */
function lineTotal(line: Line): number {
  return line.price * line.quantity;
}

/** Shipping cost by zone, added after tax. */
${table('SHIPPING_ZONES', 'Z', 200)}`;

const summaryBase = `import { cartTotal, type Line } from '../cart/total';
import { formatRate, taxRate } from '../tax/rates';

export function summaryLine(lines: Line[], country: string): string {
  return \`\${cartTotal(lines, country)} (tax \${formatRate(taxRate(country))})\`;
}
`;

const summaryHead = `import { cartTotal, type Line } from '../cart/total';
import { formatRate, taxRate } from '../tax/rates';

export function summaryLine(lines: Line[], country: string, region?: string): string {
  return \`\${cartTotal(lines, country, region)} (tax \${formatRate(taxRate(country, region))})\`;
}

/** How many digits a summary shows, by currency. */
${table('DISPLAY_DIGITS', 'EUR', 200)}`;

const reportBase = `package report

// ExportTotals writes one line per country.
func ExportTotals(rows []Row) error {
\treturn write(rows, "")
}
`;

const reportHead = `package report

// ExportTotals writes one line per country, or per region when one is given.
func ExportTotals(rows []Row, region string) error {
\treturn write(rows, region)
}
`;

const ratesTest = (more: string) => `import { expect, it } from 'vitest';
import { taxRate } from './rates';

it('knows the Spanish rate', () => {
  expect(taxRate('ES')).toBe(0.21);
});
${more}`;

const regionTest = `
it('prefers the rate of the region', () => {
  expect(taxRate('ES', '07')).toBe(0.12);
});
`;

const base: Record<string, string> = {
  'src/tax/rates.ts': ratesBase,
  'src/tax/rates.test.ts': ratesTest(''),
  'src/cart/total.ts': totalBase,
  'src/api/summary.ts': summaryBase,
  'src/api/report.go': reportBase,
};

const head: Record<string, string> = {
  'src/tax/rates.ts': ratesHead,
  'src/tax/rates.test.ts': ratesTest(regionTest),
  'src/tax/round.ts': round,
  'src/cart/total.ts': totalHead,
  'src/api/summary.ts': summaryHead,
  'src/api/report.go': reportHead,
};

/** The PR's files at its head, for "More context" around a hunk. */
export const symbolsHead = head;

/** Reads a file of the PR at its head, as the server's `headFile` option. */
export const symbolsHeadFile = async (tour: { pr: { repo: string } }, path: string) => (tour.pr.repo === 'billing' ? head[path] : undefined);

export async function symbolsTour(): Promise<PreparedTour> {
  const engine = await syntaxEngine(grammarsFor(['typescript']));
  const texts = new Map<string, SourcePair>();
  for (const path of new Set([...Object.keys(base), ...Object.keys(head)])) {
    if (path.endsWith('.go')) continue;
    texts.set(path, { ...(base[path] !== undefined ? { base: base[path] } : {}), ...(head[path] !== undefined ? { head: head[path] } : {}) });
  }
  return buildTour(
    {
      pr: fakePr({ owner: 'acme', repo: 'billing', number: 21, title: 'Charge tax by region', body: 'Regions can have their own tax rate.', additions: 643, deletions: 19, changedFiles: 6 }),
      diff: diffOf(base, head),
      source: 'api',
    },
    undefined,
    { engine, texts },
  );
}

/**
 * A sequence along the calls of the PR, as the narrator would give the API chapter: changed
 * calls, a new lookup, an answer, and one step (the last) that no call in the code backs.
 */
export function billingSequence(tour: Tour): SequenceVisual {
  const at = (qname: string) => tour.symbols!.find((s) => s.qname === qname && !s.movedTo)!.hunkIds[0]!;
  return {
    kind: 'sequence',
    caption: 'How a summary line gets its regional total',
    participants: ['summaryLine', 'cartTotal', 'taxRate', 'REGION_RATES', 'roundCents'],
    steps: [
      { from: 'summaryLine', to: 'cartTotal', text: 'Totals the cart, now for a region', cites: [at('summaryLine'), at('cartTotal')] },
      { from: 'cartTotal', to: 'taxRate', text: 'Asks the rate of the region', cites: [at('cartTotal'), at('taxRate')] },
      { from: 'taxRate', to: 'REGION_RATES', text: 'Looks up `ES-07` and the like', cites: [at('taxRate'), at('REGION_RATES')] },
      { from: 'taxRate', to: 'cartTotal', text: 'Returns the regional or the country rate', cites: [at('taxRate')] },
      { from: 'cartTotal', to: 'roundCents', text: 'Rounds half away from zero', cites: [at('cartTotal'), at('roundCents')] },
      { from: 'summaryLine', to: 'roundCents', text: 'Rounds the total it shows', cites: [at('summaryLine')] },
    ],
  };
}

/** Writes the API chapter's narration, with the sequence above. */
export function narrateApiChapter(store: TourStore, tour: Tour): Tour {
  const chapter = tour.chapters.find((c) => c.hunkIds.some((id) => tour.hunks.find((h) => h.id === id)!.path === 'src/api/summary.ts'))!;
  const hunk = chapter.hunkIds.find((id) => tour.hunks.find((h) => h.id === id)!.path === 'src/api/summary.ts')!;
  const narration: ChapterNarration = {
    title: 'Summaries show the regional total',
    summary: 'A summary line passes the region on, so its total and its tax rate are the regional ones.',
    points: [{ text: '`summaryLine` takes an optional region and passes it to `cartTotal` and `taxRate`.', cites: [hunk] }],
    reviewFocus: [],
    attention: 'normal',
    visual: billingSequence(tour),
    narratedAt: new Date().toISOString(),
  };
  const next: Tour = { ...tour, narrations: { ...tour.narrations, [chapter.id]: narration } };
  store.update(next);
  return next;
}
