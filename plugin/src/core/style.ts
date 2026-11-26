// Plain-language checks on the narration, the same in every language: sentence length,
// identifiers per sentence and a word budget per chapter. They only warn. A rejection would make
// the narrator rewrite a whole chapter for a long sentence, and that costs the user's plan.
import type { Attention, Visual } from './types.ts';

/** Words a chapter's summary, points and review focus may use, by attention. Tests and folded detail do not count. */
export const WORD_BUDGET: Record<Attention, number> = { skim: 60, normal: 140, careful: 180 };

/** A sentence longer than this gets a warning; the prompt asks for 20 or fewer. */
export const SENTENCE_MAX = 30;
/** Backticked identifiers one sentence may name before it reads like code. */
export const IDENTIFIERS_MAX = 2;
export const SUMMARY_MAX = 25;
export const DETAIL_MAX = 60;
export const CHECKS_MAX = 25;
export const INTENT_MAX = 50;
/** Words in one step of a sequence, and in one cell of a table. Visuals do not count against the budget. */
export const STEP_MAX = 12;
export const CELL_MAX = 15;

const CODE = /`[^`\n]+`/g;

function segmenter(language: string | undefined, granularity: 'word' | 'sentence'): Intl.Segmenter {
  try {
    return new Intl.Segmenter(language, { granularity });
  } catch {
    return new Intl.Segmenter(undefined, { granularity });
  }
}

/** Counts words with Intl.Segmenter, so languages without spaces count too. A backticked identifier is one word. */
export function wordCount(text: string, language?: string): number {
  let n = 0;
  for (const part of segmenter(language, 'word').segment(text.replace(CODE, ' x '))) if (part.isWordLike) n++;
  return n;
}

/** The sentences of a text. Backticked code is kept whole, so `a.b()` does not end a sentence. */
function sentencesOf(text: string, language: string | undefined): string[] {
  const codes: string[] = [];
  const masked = text.replace(CODE, (code) => `\u0000${codes.push(code) - 1}\u0000`);
  return [...segmenter(language, 'sentence').segment(masked)]
    .map((part) => part.segment.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]!).trim())
    .filter(Boolean);
}

/** A text the checks look at, with the field path the warning names. */
export interface Field {
  path: string;
  text: string;
}

/** Long sentences and sentences dense with identifiers, field by field. */
export function sentenceWarnings(fields: Field[], language?: string): string[] {
  const warnings: string[] = [];
  for (const { path, text } of fields) {
    let long = 0;
    let dense = 0;
    for (const sentence of sentencesOf(text, language)) {
      if (wordCount(sentence, language) > SENTENCE_MAX) long++;
      if ((sentence.match(CODE)?.length ?? 0) > IDENTIFIERS_MAX) dense++;
    }
    if (long) warnings.push(`${path}: ${long > 1 ? `${long} sentences have` : 'a sentence has'} more than ${SENTENCE_MAX} words; one idea per sentence, 20 words or fewer`);
    if (dense) warnings.push(`${path}: ${dense > 1 ? `${dense} sentences name` : 'a sentence names'} more than ${IDENTIFIERS_MAX} identifiers; keep the ones the reader needs, or say it without code`);
  }
  return warnings;
}

/** A field that should stay under a number of words. */
export function lengthWarning(field: Field, max: number, language?: string): string[] {
  const n = wordCount(field.text, language);
  return n > max ? [`${field.path}: ${n} words; keep it to ${max} or fewer`] : [];
}

export interface ChapterText {
  summary: string;
  points: Array<{ text: string; detail?: string | undefined }>;
  reviewFocus: Array<{ text: string; detail?: string | undefined }>;
  attention: Attention;
  tests: Array<{ checks: string; concern?: string | undefined }>;
  visual?: Visual | undefined;
}

/** Steps and cells of a visual over their length. */
function visualWarnings(visual: Visual, language: string | undefined): string[] {
  const fields: Field[] =
    visual.kind === 'sequence'
      ? visual.steps.map((step, i) => ({ path: `visual.steps.${i}.text`, text: step.text }))
      : visual.rows.flatMap((row, i) => row.cells.map((cell, j) => ({ path: `visual.rows.${i}.cells.${j}`, text: cell })));
  const max = visual.kind === 'sequence' ? STEP_MAX : CELL_MAX;
  return fields.flatMap((field) => lengthWarning(field, max, language));
}

/** Plain-language warnings for one chapter's narration. */
export function chapterStyleWarnings(narration: ChapterText, language?: string): string[] {
  const visible: Field[] = [
    { path: 'summary', text: narration.summary },
    ...narration.reviewFocus.map((p, i) => ({ path: `reviewFocus.${i}.text`, text: p.text })),
    ...narration.points.map((p, i) => ({ path: `points.${i}.text`, text: p.text })),
  ];
  const details: Field[] = [...narration.reviewFocus.map((p, i) => ({ p, path: `reviewFocus.${i}.detail` })), ...narration.points.map((p, i) => ({ p, path: `points.${i}.detail` }))]
    .filter(({ p }) => p.detail)
    .map(({ p, path }) => ({ path, text: p.detail! }));
  const tests: Field[] = narration.tests.flatMap((entry, i) => [
    { path: `tests.${i}.checks`, text: entry.checks },
    ...(entry.concern ? [{ path: `tests.${i}.concern`, text: entry.concern }] : []),
  ]);
  const warnings = [
    ...lengthWarning(visible[0]!, SUMMARY_MAX, language),
    ...sentenceWarnings([...visible, ...details, ...tests], language),
    ...details.flatMap((field) => lengthWarning(field, DETAIL_MAX, language)),
    ...tests.filter((field) => field.path.endsWith('.checks')).flatMap((field) => lengthWarning(field, CHECKS_MAX, language)),
    ...(narration.visual ? visualWarnings(narration.visual, language) : []),
  ];
  const words = visible.reduce((n, field) => n + wordCount(field.text, language), 0);
  const budget = WORD_BUDGET[narration.attention];
  if (words > budget) {
    warnings.push(
      `The summary, points and review focus have ${words} words; the budget for a ${narration.attention} chapter is ${budget}. Cut what the diff already shows, or move the mechanics into a point's detail`,
    );
  }
  return warnings;
}

export interface OverviewText {
  intent: string;
  behaviorChanges: Array<{ text: string; detail?: string | undefined }>;
  mayBreak: Array<{ text: string; detail?: string | undefined }>;
  notVerified: string[];
}

/** Plain-language warnings for the overview. */
export function overviewStyleWarnings(overview: OverviewText, language?: string): string[] {
  const fields: Field[] = [
    { path: 'intent', text: overview.intent },
    ...overview.behaviorChanges.map((p, i) => ({ path: `behaviorChanges.${i}.text`, text: p.text })),
    ...overview.mayBreak.map((p, i) => ({ path: `mayBreak.${i}.text`, text: p.text })),
    ...overview.notVerified.map((text, i) => ({ path: `notVerified.${i}`, text })),
  ];
  return [...lengthWarning(fields[0]!, INTENT_MAX, language), ...sentenceWarnings(fields, language)];
}
