import { z } from 'zod';
import { riskOf } from './facts.ts';
import { chapterStyleWarnings, overviewStyleWarnings } from './style.ts';
import { chapterTests } from './tests.ts';
import type { Part } from './parts.ts';
import { sequenceFacts } from './sequence.ts';
import type { Chapter, ChapterNarration, HunkMeta, Overview, Point, SequenceVisual, Tour, Visual } from './types.ts';
import { label, UI_STRINGS } from './ui-strings.ts';

/**
 * What the LLM writes, as Zod schemas. The same schemas validate Claude's MCP tool
 * calls today and an API model's structured output later.
 */
const HunkId = z.string().regex(/^H\d+$/, 'hunk ids look like "H12"');

export const PointSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe('One claim about the effect or the reason of a change, in a sentence of 20 words or fewer. Wrap code identifiers in backticks.'),
  cites: z.array(HunkId).min(1).max(12).describe('Hunk ids that back the claim, e.g. ["H12", "H14"].'),
  quote: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .optional()
    .describe('Optional exact fragment of one cited hunk (without the +/- prefix), copied literally.'),
  detail: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe('Optional: how it works, for readers who want the mechanics. Shown folded under the point. At most 60 words.'),
});

const VisualCites = z.array(HunkId).min(1).max(6).describe('Hunk ids that back this step or row.');
const Caption = z.string().trim().min(3).max(90).describe('What the visual shows, as a short title, such as "How one batch is archived".');

export const SequenceSchema = z.object({
  kind: z.literal('sequence'),
  caption: Caption,
  participants: z
    .array(z.string().trim().min(1).max(40))
    .min(2)
    .max(5)
    .describe('The parts that take part, left to right: functions, modules, services, tables. The names the code uses, without backticks.'),
  steps: z
    .array(
      z.object({
        from: z.string().trim().min(1).max(40).describe('A participant, exactly as listed.'),
        to: z.string().trim().min(1).max(40).describe('A participant, exactly as listed; the same as `from` for a step inside one part.'),
        text: z.string().trim().min(1).max(120).describe('What is called, sent or returned, in 10 words or fewer.'),
        cites: VisualCites,
      }),
    )
    .min(2)
    .max(8)
    .describe('The steps in the order they happen.'),
});

export const TableSchema = z.object({
  kind: z.literal('table'),
  caption: Caption,
  columns: z.array(z.string().trim().min(1).max(40)).min(2).max(4).describe('Column headings, such as "Input", "Before", "After".'),
  rows: z
    .array(
      z.object({
        cells: z.array(z.string().trim().min(1).max(120)).min(2).max(4).describe('One cell per column, a few words each.'),
        cites: VisualCites,
      }),
    )
    .min(2)
    .max(8),
});

export const VisualSchema = z.discriminatedUnion('kind', [SequenceSchema, TableSchema]);

export const ChapterNarrationSchema = z.object({
  title: z.string().trim().min(3).max(90).describe('What the chapter does, as a short sentence-case title (not file names).'),
  summary: z
    .string()
    .trim()
    .min(10)
    .max(300)
    .describe('One sentence of 25 words or fewer: what changes and why it matters. The reader decides from it how closely to look.'),
  points: z.array(PointSchema).min(1).max(5).describe('What changes: the effect and the reason of each change, not its mechanics. Each cites its hunks.'),
  reviewFocus: z
    .array(PointSchema)
    .max(3)
    .default([])
    .describe('Where a human should look carefully and why (risk, edge cases, behavior). Empty if nothing stands out.'),
  attention: z
    .enum(['careful', 'normal', 'skim'])
    .describe('careful: behavior, data, security or money; normal: ordinary code; skim: mechanical or trivial.'),
  tests: z
    .array(
      z.object({
        test: z.string().regex(/^T\d+$/, 'test ids look like "T3"'),
        checks: z
          .string()
          .trim()
          .min(5)
          .max(240)
          .describe('One sentence of 15 words or so on what the test really verifies, read from its assertions and setup, not from its name.'),
        concern: z
          .string()
          .trim()
          .min(5)
          .max(240)
          .optional()
          .describe('Only when the test checks less than its name promises, could pass with the bug still there, or looks adjusted to the new result.'),
      }),
    )
    .max(60)
    .default([])
    .describe('One entry per test this chapter adds or changes (listed as T ids in read_chapter). Removed tests are optional.'),
  visual: VisualSchema.optional().describe(
    'Optional, at most one: a sequence of calls that cross files in an order, or a table of cases and results. Only when it replaces points the reader would otherwise have to put together.',
  ),
});

export const ArrangementSchema = z.object({
  moves: z
    .array(z.object({ hunk: HunkId, to: z.string().describe('Target chapter id ("C3") or "new:<key>" for a new chapter.') }))
    .max(300)
    .default([]),
  newChapters: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9-]{1,30}$/, 'keys are short lowercase words like "auth-flow"'),
        title: z.string().trim().min(3).max(90),
      }),
    )
    .max(20)
    .default([]),
  order: z.array(z.string()).optional().describe('Every chapter id (and new:<key>) in reading order. Omit to keep the order.'),
});

export const OverviewSchema = z.object({
  intent: z
    .string()
    .trim()
    .min(10)
    .max(500)
    .describe('Why this PR exists and what it is meant to achieve, checked against the code. One or two sentences.'),
  behaviorChanges: z
    .array(PointSchema)
    .min(1)
    .max(5)
    .describe('What behaves differently after the merge, for the people and systems that use the code, not how it is implemented.'),
  mayBreak: z
    .array(PointSchema)
    .max(4)
    .default([])
    .describe('What could break outside the diff (callers, consumers, data, deploys), citing the hunks that cause it.'),
  notVerified: z
    .array(z.string().trim().min(3).max(240))
    .min(1)
    .max(4)
    .describe('What you could not check from the diff alone (e.g. tests were not run, callers outside the diff not read).'),
  parts: z
    .array(
      z.object({
        part: z.string().regex(/^P\d+$/, 'part ids look like "P2"'),
        title: z.string().trim().min(3).max(60).describe('What the part\'s chapters do together, in sentence case, 2 to 6 words. Not a folder name.'),
      }),
    )
    .max(8)
    .default([])
    .describe('Only when read_index lists parts: a name for every part.'),
});

export type ChapterNarrationInput = z.input<typeof ChapterNarrationSchema>;
export type ArrangementInput = z.input<typeof ArrangementSchema>;
export type OverviewInput = z.input<typeof OverviewSchema>;

export type Validation<T> = { ok: true; value: T; warnings: string[] } | { ok: false; errors: string[] };

function zodErrors(error: z.ZodError, prefix: string): string[] {
  return error.issues.map((issue) => `${[prefix, ...issue.path].filter((p) => p !== '').join('.')}: ${issue.message}`);
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
const hunkText = (lines: string[]) => normalize(lines.map((l) => l.slice(1)).join(' '));

/** Everything the validator needs to know about the diff. */
export interface DiffIndex {
  hunks: Map<string, HunkMeta>;
  /** Hunk id -> whitespace-normalized text of its lines, without +/- prefixes. */
  text: Map<string, string>;
  /** Text of the whole reviewable diff plus PR title and body, for "does this exist at all" checks. */
  corpus: string;
  /** Path -> whitespace-normalized head text of the test files PullSo read in full. */
  sources: Map<string, string>;
}

export function buildDiffIndex(tour: Tour, lines: Map<string, string[]>, sources: Map<string, string> = new Map()): DiffIndex {
  const text = new Map<string, string>();
  const parts: string[] = [normalize(tour.pr.title), normalize(tour.pr.body)];
  // A hunk also backs the names of the definitions it changes, `Cart.total` included.
  const qnames = new Map((tour.symbols ?? []).map((s) => [s.id, s.qname]));
  for (const hunk of tour.hunks) {
    if (hunk.kind === 'noise') continue;
    const value = [hunkText(lines.get(hunk.id) ?? []), ...(hunk.symbols ?? []).map((id) => qnames.get(id) ?? '')].join(' ').trim();
    text.set(hunk.id, value);
    parts.push(value);
    parts.push(hunk.path);
  }
  for (const file of tour.files) parts.push(file.path, file.oldPath ?? '');
  const normalized = new Map([...sources].map(([path, source]) => [path, normalize(source)]));
  return { hunks: new Map(tour.hunks.map((h) => [h.id, h])), text, corpus: parts.join(' '), sources: normalized };
}

const BACKTICKS = /`([^`\n]{2,80})`/g;

/** Code in backticks must exist in what backs the text (cited hunks, a test file), or at least in the PR. */
function checkCode(text: string, path: string, backing: string, index: DiffIndex, errors: string[], warnings: string[]) {
  for (const match of text.matchAll(BACKTICKS)) {
    const code = normalize(match[1]!);
    // `new Worker(...)` and `foo…bar` elide code: each literal piece must still be in the diff.
    const pieces = code.split(/\.\.\.|…/).map((p) => p.trim()).filter((p) => p.length >= 2);
    if (!pieces.length || pieces.every((p) => backing.includes(p))) continue;
    if (pieces.every((p) => index.corpus.includes(p))) {
      warnings.push(`${path}: \`${code}\` is not in the cited hunks; consider citing the hunk that has it`);
    } else {
      errors.push(`${path}: \`${code}\` appears nowhere in this PR's diff or description; cite the hunk that has it or drop the backticks`);
    }
  }
}

function checkPoint(point: Point, path: string, index: DiffIndex, chapter: Chapter | undefined, errors: string[], warnings: string[]) {
  const unknown = point.cites.filter((id) => !index.hunks.has(id));
  if (unknown.length) errors.push(`${path}.cites: ${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not a hunk of this PR`);
  const known = point.cites.filter((id) => index.hunks.has(id));
  if (chapter && known.length && !known.some((id) => chapter.hunkIds.includes(id))) {
    errors.push(`${path}.cites: cite at least one hunk of ${chapter.id} (${chapter.hunkIds.slice(0, 8).join(', ')}${chapter.hunkIds.length > 8 ? ', …' : ''})`);
  }
  // A cited hunk backs its own code and its file's path.
  const cited = known.map((id) => `${index.text.get(id) ?? ''} ${index.hunks.get(id)!.path}`).join(' ');

  if (point.quote) {
    const quote = normalize(point.quote.replace(/^[+-]\s?/gm, ''));
    if (!cited.includes(quote)) {
      errors.push(`${path}.quote: "${point.quote.slice(0, 60)}" does not appear literally in ${known.join(', ') || 'the cited hunks'}`);
    }
  }

  checkCode(point.text, `${path}.text`, cited, index, errors, warnings);
  if (point.detail) checkCode(point.detail, `${path}.detail`, cited, index, errors, warnings);
}

/** Every step or row cites hunks of this PR, one at least of this chapter, and its code is in them. */
function checkVisual(visual: Visual, index: DiffIndex, chapter: Chapter, errors: string[], warnings: string[]) {
  const items: Array<{ path: string; texts: Array<[string, string]>; cites: string[] }> =
    visual.kind === 'sequence'
      ? visual.steps.map((step, i) => ({ path: `visual.steps.${i}`, texts: [[`visual.steps.${i}.text`, step.text]], cites: step.cites }))
      : visual.rows.map((row, i) => ({ path: `visual.rows.${i}`, texts: row.cells.map((cell, j) => [`visual.rows.${i}.cells.${j}`, cell] as [string, string]), cites: row.cites }));

  if (visual.kind === 'sequence') {
    const names = new Set<string>();
    for (const name of visual.participants) {
      if (names.has(name)) errors.push(`visual.participants: "${name}" appears twice`);
      names.add(name);
    }
    visual.steps.forEach((step, i) => {
      for (const side of ['from', 'to'] as const) {
        if (!names.has(step[side])) errors.push(`visual.steps.${i}.${side}: "${step[side]}" is not one of the participants (${visual.participants.join(', ')})`);
      }
    });
  } else {
    visual.rows.forEach((row, i) => {
      if (row.cells.length !== visual.columns.length) {
        errors.push(`visual.rows.${i}.cells: ${row.cells.length} cells for ${visual.columns.length} columns; give one cell per column`);
      }
    });
  }

  let inChapter = false;
  for (const item of items) {
    const unknown = item.cites.filter((id) => !index.hunks.has(id));
    if (unknown.length) errors.push(`${item.path}.cites: ${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not a hunk of this PR`);
    const known = item.cites.filter((id) => index.hunks.has(id));
    if (known.some((id) => chapter.hunkIds.includes(id))) inChapter = true;
    const cited = known.map((id) => `${index.text.get(id) ?? ''} ${index.hunks.get(id)!.path}`).join(' ');
    for (const [path, text] of item.texts) checkCode(text, path, cited, index, errors, warnings);
  }
  if (!inChapter) errors.push(`visual: cite at least one hunk of ${chapter.id} in a step or row`);
}

/** A step between two changed definitions with no call between them in the code: kept, and marked on the page. */
function sequenceWarnings(tour: Tour, visual: SequenceVisual): string[] {
  const facts = sequenceFacts(tour, visual);
  return visual.steps.flatMap((step, i) => {
    if (!facts.steps[i]!.unseen) return [];
    const from = facts.participants.get(step.from)!.qname;
    const to = facts.participants.get(step.to)!.qname;
    return [
      `visual.steps.${i}: PullSo found no call between \`${from}\` and \`${to}\` in the code, so the page marks this step as not seen in the code. Fix the step if it is wrong; if the call goes through code this PR does not change, the step can stay.`,
    ];
  });
}

export function validateChapterNarration(
  tour: Tour,
  chapterId: string,
  input: unknown,
  index: DiffIndex,
): Validation<ChapterNarration> {
  const chapter = tour.chapters.find((c) => c.id === chapterId);
  if (!chapter) return { ok: false, errors: [`chapterId: ${chapterId} is not a chapter of this tour (${tour.chapters.map((c) => c.id).join(', ')})`] };
  const parsed = ChapterNarrationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error, '') };

  const errors: string[] = [];
  const warnings: string[] = [];
  parsed.data.points.forEach((p, i) => checkPoint(p, `points.${i}`, index, chapter, errors, warnings));
  parsed.data.reviewFocus.forEach((p, i) => checkPoint(p, `reviewFocus.${i}`, index, chapter, errors, warnings));
  if (parsed.data.visual) checkVisual(parsed.data.visual, index, chapter, errors, warnings);

  // Tests: every added or changed test of the chapter gets one entry, backed by its own hunks
  // and by the whole test file when PullSo read it.
  const tests = chapterTests(tour, chapter.hunkIds);
  const byId = new Map((tour.tests ?? []).map((t) => [t.id, t]));
  const seen = new Set<string>();
  parsed.data.tests.forEach((entry, i) => {
    const test = byId.get(entry.test);
    if (!test) return errors.push(`tests.${i}.test: ${entry.test} is not a test of this PR${tour.tests?.length ? '' : ' (it has none)'}`);
    if (!tests.includes(test)) return errors.push(`tests.${i}.test: ${entry.test} belongs to another chapter; this chapter has ${tests.map((t) => t.id).join(', ') || 'no tests'}`);
    if (seen.has(entry.test)) return errors.push(`tests.${i}.test: ${entry.test} appears twice`);
    seen.add(entry.test);
    const file = tour.files.find((f) => f.id === test.fileId);
    const backing = [...test.hunkIds.map((id) => index.text.get(id) ?? ''), file ? (index.sources.get(file.path) ?? '') : '', test.name].join(' ');
    checkCode(entry.checks, `tests.${i}.checks`, backing, index, errors, warnings);
    if (entry.concern) checkCode(entry.concern, `tests.${i}.concern`, backing, index, errors, warnings);
  });
  const required = tests.filter((t) => t.status !== 'removed').slice(0, 40);
  const missingTests = required.filter((t) => !seen.has(t.id)).map((t) => t.id);
  if (missingTests.length) {
    errors.push(`tests: add one entry for each added or changed test of ${chapter.id}; missing ${missingTests.join(', ')}`);
  }

  const covered = new Set([...parsed.data.points, ...parsed.data.reviewFocus].flatMap((p) => p.cites));
  const uncited = chapter.hunkIds.filter((id) => !covered.has(id) && (index.hunks.get(id)?.additions ?? 0) + (index.hunks.get(id)?.deletions ?? 0) >= 20);
  if (uncited.length) warnings.push(`No point cites ${uncited.join(', ')} (20+ changed lines each); say what they do if it matters`);
  if (chapter.risk === 'high' && parsed.data.reviewFocus.length === 0) {
    warnings.push(`${chapter.id} has high-risk facts (${[...new Set(chapter.hunkIds.flatMap((id) => index.hunks.get(id)?.flags.map((f) => f.kind) ?? []))].join(', ')}); reviewFocus is empty`);
  }

  if (errors.length) return { ok: false, errors };
  if (parsed.data.visual?.kind === 'sequence') warnings.push(...sequenceWarnings(tour, parsed.data.visual));
  warnings.push(...chapterStyleWarnings(parsed.data, tour.language));
  const { tests: entries, ...rest } = parsed.data;
  return { ok: true, value: { ...rest, ...(entries.length ? { tests: entries } : {}), narratedAt: new Date().toISOString() }, warnings };
}

/** `parts` are the parts the index lists for a huge PR, which every overview must name. */
export function validateOverview(tour: Tour, input: unknown, index: DiffIndex, parts: readonly Part[] = []): Validation<Overview> {
  const parsed = OverviewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error, '') };
  const errors: string[] = [];
  const warnings: string[] = [];
  parsed.data.behaviorChanges.forEach((p, i) => checkPoint(p, `behaviorChanges.${i}`, index, undefined, errors, warnings));
  parsed.data.mayBreak.forEach((p, i) => checkPoint(p, `mayBreak.${i}`, index, undefined, errors, warnings));

  const { parts: names, ...overview } = parsed.data;
  const byId = new Map(parts.map((p) => [p.id, p]));
  names.forEach((name, i) => {
    if (!byId.has(name.part)) errors.push(`parts.${i}.part: ${name.part} is not a part of this PR${parts.length ? ` (parts: ${parts.map((p) => p.id).join(', ')})` : '; leave parts out'}`);
    else if (names.findIndex((n) => n.part === name.part) !== i) errors.push(`parts.${i}.part: ${name.part} is named twice`);
  });
  const unnamed = parts.filter((p) => !names.some((n) => n.part === p.id)).map((p) => p.id);
  if (unnamed.length) errors.push(`parts: name every part read_index lists; missing ${unnamed.join(', ')}`);

  const missing = tour.chapters
    .filter((c) => c.kind !== 'noise' && c.kind !== 'mechanical' && !tour.narrations[c.id])
    .map((c) => c.id);
  if (missing.length) errors.push(`Chapters without narration: ${missing.join(', ')}. Call submit_chapter for each before finishing.`);
  if (errors.length) return { ok: false, errors };
  warnings.push(...overviewStyleWarnings(overview, tour.language));
  const named = names.map((n) => ({ chapters: byId.get(n.part)!.chapters, title: n.title }));
  return { ok: true, value: { ...overview, ...(named.length ? { parts: named } : {}), writtenAt: new Date().toISOString() }, warnings };
}

export interface ArrangementResult {
  chapters: Chapter[];
  /** Chapters whose hunks changed; their narration was dropped. */
  invalidated: string[];
}

/** Applies hunk moves, new chapters and a new order. Every hunk stays in exactly one chapter. */
const regrouped = { reason: UI_STRINGS['reason.regrouped'], why: [label('reason.regrouped')] };

export function applyArrangement(tour: Tour, input: unknown): Validation<ArrangementResult> {
  const parsed = ArrangementSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error, '') };
  const { moves, newChapters, order } = parsed.data;
  const errors: string[] = [];

  const hunks = new Map(tour.hunks.map((h) => [h.id, h]));
  const chapters = new Map(tour.chapters.map((c) => [c.id, { ...c, hunkIds: [...c.hunkIds] }]));
  const owner = new Map<string, string>();
  for (const chapter of tour.chapters) for (const id of chapter.hunkIds) owner.set(id, chapter.id);

  let next = Math.max(0, ...tour.chapters.map((c) => Number(c.id.slice(1)))) + 1;
  const keys = new Map<string, string>();
  for (const draft of newChapters) {
    if (keys.has(draft.key)) {
      errors.push(`newChapters: key "${draft.key}" is used twice`);
      continue;
    }
    const id = `C${next++}`;
    keys.set(draft.key, id);
    chapters.set(id, { id, kind: 'change', autoTitle: draft.title, ...regrouped, risk: 'normal', hunkIds: [], lines: 0 });
  }

  const resolve = (ref: string) => (ref.startsWith('new:') ? keys.get(ref.slice(4)) : chapters.has(ref) ? ref : undefined);
  const moved = new Set<string>();
  const touched = new Set<string>();
  for (const [i, move] of moves.entries()) {
    const hunk = hunks.get(move.hunk);
    const target = resolve(move.to);
    if (!hunk) errors.push(`moves.${i}.hunk: ${move.hunk} is not a hunk of this PR`);
    if (!target) errors.push(`moves.${i}.to: ${move.to} is neither a chapter id nor a declared new:<key>`);
    if (moved.has(move.hunk)) errors.push(`moves.${i}.hunk: ${move.hunk} is moved twice`);
    if (!hunk || !target || moved.has(move.hunk)) continue;
    moved.add(move.hunk);
    const from = owner.get(move.hunk)!;
    if (from === target) continue;
    const source = chapters.get(from)!;
    source.hunkIds = source.hunkIds.filter((id) => id !== move.hunk);
    chapters.get(target)!.hunkIds.push(move.hunk);
    owner.set(move.hunk, target);
    touched.add(from).add(target);
  }

  for (const [key, id] of keys) if (chapters.get(id)!.hunkIds.length === 0) errors.push(`newChapters: new:${key} receives no hunks`);

  // Keep hunks of a chapter in diff order and refresh derived fields.
  const position = new Map(tour.hunks.map((h, i) => [h.id, i]));
  for (const id of touched) {
    const chapter = chapters.get(id)!;
    chapter.hunkIds.sort((a, b) => position.get(a)! - position.get(b)!);
    const metas = chapter.hunkIds.map((h) => hunks.get(h)!);
    chapter.lines = metas.reduce((n, h) => n + h.additions + h.deletions, 0);
    if (chapter.kind !== 'noise' && chapter.kind !== 'mechanical') chapter.risk = riskOf(metas.flatMap((h) => h.flags));
  }

  const remaining = [...chapters.values()].filter((c) => c.hunkIds.length > 0);
  let ordered = remaining;
  if (order) {
    const ids = order.map((ref) => resolve(ref) ?? ref);
    const unknown = ids.filter((id) => !remaining.some((c) => c.id === id));
    const missing = remaining.filter((c) => !ids.includes(c.id)).map((c) => c.id);
    const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (unknown.length) errors.push(`order: unknown or empty chapters ${unknown.join(', ')}`);
    if (missing.length) errors.push(`order: missing chapters ${missing.join(', ')} (list every chapter once)`);
    if (duplicates.length) errors.push(`order: repeated chapters ${duplicates.join(', ')}`);
    if (!unknown.length && !missing.length && !duplicates.length) ordered = ids.map((id) => remaining.find((c) => c.id === id)!);
  } else {
    // New chapters go right after the first chapter that gave them a hunk.
    ordered = tour.chapters.map((c) => chapters.get(c.id)!).filter((c) => c.hunkIds.length > 0);
    for (const id of keys.values()) {
      const chapter = chapters.get(id)!;
      if (!chapter.hunkIds.length) continue;
      const donor = tour.chapters.findIndex((c) => c.hunkIds.includes(chapter.hunkIds[0]!));
      const at = ordered.findIndex((c) => c.id === tour.chapters[donor]?.id);
      ordered.splice(at === -1 ? ordered.length : at + 1, 0, chapter);
    }
  }

  if (errors.length) return { ok: false, errors };
  const invalidated = [...touched].filter((id) => tour.narrations[id]);
  return { ok: true, value: { chapters: ordered, invalidated }, warnings: [] };
}
