// A PR too big to draw chapter by chapter, for the parts of a huge PR: three features of five
// folders each. Within a feature every folder uses all the ones before it; across features,
// billing uses one name from accounts and reports one from billing. Each folder is a chapter.
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { PreparedTour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

export const PARTS_FEATURES = ['accounts', 'billing', 'reports'] as const;
const STEPS = ['load', 'check', 'merge', 'store', 'notify'] as const;

/** Enough plain lines for a folder to make a chapter of its own (CHAPTER_MIN is 80). */
const filler = (prefix: string, n = 30) =>
  Array.from({ length: n }, (_, i) => `function ${prefix}Step${i}(value: number): number {\n  return value + ${i};\n}\n`).join('\n');

/** The one function a folder defines, which the folders after it use: `billingMergeEntry`. */
export const entryOf = (feature: string, step: string) => `${feature}${step[0]!.toUpperCase()}${step.slice(1)}Entry`;

function file(feature: string, index: number): string {
  const step = STEPS[index]!;
  const uses = STEPS.slice(0, index).map((before) => entryOf(feature, before));
  if (index === 0 && feature === 'billing') uses.push(entryOf('accounts', 'load'));
  if (index === 0 && feature === 'reports') uses.push(entryOf('billing', 'load'));
  return `export function ${entryOf(feature, step)}(value: number): number {
  return ${uses.length ? uses.map((name) => `${name}(value)`).join(' + ') : 'value'};
}

${filler(`${feature}${step}`)}`;
}

export function partsTour(): PreparedTour {
  const head = Object.fromEntries(PARTS_FEATURES.flatMap((feature) => STEPS.map((step, i) => [`src/${feature}/${step}/index.ts`, file(feature, i)])));
  return buildTour({
    pr: fakePr({ owner: 'acme', repo: 'ledger', number: 31, title: 'Accounts, billing and reports', body: 'Three features in one PR.' }),
    diff: diffOf({}, head),
    source: 'api',
  });
}
