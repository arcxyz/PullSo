import { describe, expect, it } from 'vitest';
import { applyArrangement, buildDiffIndex, validateChapterNarration, validateOverview } from '../../plugin/src/core/narration.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

function sample() {
  const prepared = buildTour({
    pr: fakePr({ title: 'Cool down after 429', body: 'Adds a shared cooldown.' }),
    source: 'api',
    diff: diffOf(
      {
        'src/client/fetch.ts': 'export async function get(url: string) {\n  return fetch(url);\n}\n',
        'docs/notes.md': '# Notes\n',
      },
      {
        'src/client/fetch.ts':
          'let cooldownUntil = 0;\n\nexport async function get(url: string) {\n  if (Date.now() < cooldownUntil) throw new Error("cooling down");\n  const res = await fetch(url);\n  if (res.status === 429) cooldownUntil = Date.now() + 60_000;\n  return res;\n}\n',
        'docs/notes.md': '# Notes\n\nThe client now cools down for a minute after a 429.\n',
      },
    ),
  });
  const index = buildDiffIndex(prepared.tour, prepared.lines);
  const hunkOf = (path: string) => prepared.tour.hunks.find((h) => h.path === path)!.id;
  const chapterOf = (hunk: string) => prepared.tour.chapters.find((c) => c.hunkIds.includes(hunk))!;
  return { ...prepared, index, codeHunk: hunkOf('src/client/fetch.ts'), docsHunk: hunkOf('docs/notes.md'), chapterOf };
}

describe('validateChapterNarration', () => {
  it('accepts a narration whose citations, quotes and code mentions exist in the diff', () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const chapter = chapterOf(hunk);
    const result = validateChapterNarration(
      tour,
      chapter.id,
      {
        title: 'Shared cooldown after rate limits',
        summary: 'The client stops calling for a minute once the server answers 429.',
        points: [
          { text: 'A module-level `cooldownUntil` is set on HTTP 429.', cites: [hunk], quote: 'if (res.status === 429)' },
          { text: 'Calls during the cooldown throw `new Error(...)` before `fetch(…)` runs.', cites: [hunk] },
        ],
        reviewFocus: [{ text: 'The cooldown is process-wide, so one tenant can block others.', cites: [hunk] }],
        attention: 'careful',
      },
      index,
    );
    expect(result.ok).toBe(true);
  });

  it('rejects unknown hunks, invented quotes and code that is not in the PR', () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const chapter = chapterOf(hunk);
    const result = validateChapterNarration(
      tour,
      chapter.id,
      {
        title: 'Shared cooldown',
        summary: 'The client stops calling for a minute.',
        points: [
          { text: 'Retries use `exponentialBackoff()`.', cites: [hunk] },
          { text: 'Sets a timer.', cites: ['H999'] },
          { text: 'Checks the status.', cites: [hunk], quote: 'if (res.status >= 500)' },
        ],
        attention: 'normal',
      },
      index,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toMatch(/exponentialBackoff\(\)` appears nowhere/);
    expect(result.errors.join('\n')).toMatch(/H999 is not a hunk/);
    expect(result.errors.join('\n')).toMatch(/does not appear literally/);
  });

  it("checks code in a point's folded detail like the point itself", () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const result = validateChapterNarration(
      tour,
      chapterOf(hunk).id,
      {
        title: 'Shared cooldown',
        summary: 'The client stops calling for a minute after a 429.',
        points: [{ text: 'Calls wait out a shared cooldown.', cites: [hunk], detail: 'A 429 sets `cooldownUntil`; retries use `exponentialBackoff()`.' }],
        attention: 'normal',
      },
      index,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual([expect.stringMatching(/^points\.0\.detail: `exponentialBackoff\(\)` appears nowhere/)]);
  });

  it('accepts long or code-dense narration, with style warnings the narrator can act on', () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const long = 'The client now keeps a module-level timestamp that every caller shares, and while that timestamp lies in the future it refuses to send any request at all to the server.';
    const result = validateChapterNarration(
      tour,
      chapterOf(hunk).id,
      {
        title: 'Shared cooldown',
        summary: long,
        points: [
          { text: 'A 429 sets `cooldownUntil`, and `get` checks it before `fetch` runs.', cites: [hunk] },
          { text: long, cites: [hunk] },
          { text: long, cites: [hunk] },
        ],
        attention: 'skim',
        tests: [],
      },
      index,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^summary: 31 words; keep it to 25 or fewer$/),
        expect.stringMatching(/^summary: a sentence has more than 30 words/),
        expect.stringMatching(/^points\.0\.text: a sentence names more than 2 identifiers/),
        expect.stringMatching(/^The summary, points and review focus have 104 words; the budget for a skim chapter is 60/),
      ]),
    );
    expect(result.value.summary).toBe(long);
  });

  it('requires citing at least one hunk of the chapter itself', () => {
    const { tour, index, codeHunk, docsHunk } = sample();
    const arranged = applyArrangement(tour, { newChapters: [{ key: 'docs', title: 'Docs' }], moves: [{ hunk: docsHunk, to: 'new:docs' }] });
    expect(arranged.ok).toBe(true);
    if (!arranged.ok) return;
    const next = { ...tour, chapters: arranged.value.chapters };
    const docs = next.chapters.find((c) => c.hunkIds.includes(docsHunk))!;
    const result = validateChapterNarration(
      next,
      docs.id,
      { title: 'Notes', summary: 'Documents the cooldown.', points: [{ text: 'Explains it.', cites: [codeHunk] }], attention: 'skim' },
      index,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toMatch(/cite at least one hunk of/);
  });
});

describe('visual', () => {
  const base = { title: 'Shared cooldown', summary: 'The client stops calling for a minute.', attention: 'normal' as const };

  it('accepts a cited call sequence or table of cases, and warns about long steps', () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const chapter = chapterOf(hunk).id;
    const sequence = validateChapterNarration(
      tour,
      chapter,
      {
        ...base,
        points: [{ text: 'Every call waits while the cooldown lasts.', cites: [hunk] }],
        visual: {
          kind: 'sequence',
          caption: 'A call after a 429',
          participants: ['caller', '`get`', 'server'],
          steps: [
            { from: 'caller', to: '`get`', text: 'Asks for a page', cites: [hunk] },
            { from: '`get`', to: 'server', text: 'Sends the request unless `cooldownUntil` lies ahead, and otherwise throws an error back at the caller', cites: [hunk] },
          ],
        },
      },
      index,
    );
    expect(sequence.ok).toBe(true);
    if (sequence.ok) expect(sequence.warnings).toEqual([expect.stringMatching(/^visual\.steps\.1\.text: 16 words; keep it to 12 or fewer$/)]);
    const table = validateChapterNarration(
      tour,
      chapter,
      {
        ...base,
        points: [{ text: 'Every call waits while the cooldown lasts.', cites: [hunk] }],
        visual: {
          kind: 'table',
          caption: 'What a call gets back',
          columns: ['Server answer', 'Next call'],
          rows: [
            { cells: ['429', 'Throws for a minute'], cites: [hunk] },
            { cells: ['200', 'Goes through'], cites: [hunk] },
          ],
        },
      },
      index,
    );
    expect(table.ok).toBe(true);
  });

  it('rejects steps between unknown participants, rows that do not fit the columns and invented code', () => {
    const { tour, index, codeHunk: hunk, chapterOf } = sample();
    const sequence = validateChapterNarration(
      tour,
      chapterOf(hunk).id,
      {
        ...base,
        points: [{ text: 'Every call waits.', cites: [hunk] }],
        visual: {
          kind: 'sequence',
          caption: 'A call after a 429',
          participants: ['caller', 'caller'],
          steps: [
            { from: 'caller', to: 'server', text: 'Calls `retryLater()`', cites: [hunk] },
            { from: 'caller', to: 'caller', text: 'Waits', cites: ['H999'] },
          ],
        },
      },
      index,
    );
    expect(sequence.ok).toBe(false);
    if (!sequence.ok) {
      const errors = sequence.errors.join('\n');
      expect(errors).toMatch(/visual\.participants: "caller" appears twice/);
      expect(errors).toMatch(/visual\.steps\.0\.to: "server" is not one of the participants/);
      expect(errors).toMatch(/visual\.steps\.0\.text: `retryLater\(\)` appears nowhere/);
      expect(errors).toMatch(/visual\.steps\.1\.cites: H999 is not a hunk/);
    }
    const table = validateChapterNarration(
      tour,
      chapterOf(hunk).id,
      {
        ...base,
        points: [{ text: 'Every call waits.', cites: [hunk] }],
        visual: { kind: 'table', caption: 'Answers', columns: ['Answer', 'Next call', 'Wait'], rows: [{ cells: ['429', 'Throws'], cites: [hunk] }, { cells: ['200', 'Goes through', 'None'], cites: [hunk] }] },
      },
      index,
    );
    expect(table.ok).toBe(false);
    if (!table.ok) expect(table.errors.join('\n')).toMatch(/visual\.rows\.0\.cells: 2 cells for 3 columns/);
  });

  it('must cite the chapter it sits in', () => {
    const { tour, index, codeHunk, docsHunk } = sample();
    const arranged = applyArrangement(tour, { newChapters: [{ key: 'docs', title: 'Docs' }], moves: [{ hunk: docsHunk, to: 'new:docs' }] });
    if (!arranged.ok) throw new Error(arranged.errors.join('\n'));
    const next = { ...tour, chapters: arranged.value.chapters };
    const docs = next.chapters.find((c) => c.hunkIds.includes(docsHunk))!;
    const result = validateChapterNarration(
      next,
      docs.id,
      {
        ...base,
        points: [{ text: 'Explains the cooldown.', cites: [docsHunk] }],
        visual: { kind: 'table', caption: 'Answers', columns: ['Answer', 'Next call'], rows: [{ cells: ['429', 'Waits'], cites: [codeHunk] }, { cells: ['200', 'Goes'], cites: [codeHunk] }] },
      },
      index,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain(`visual: cite at least one hunk of ${docs.id} in a step or row`);
  });
});

describe('validateOverview', () => {
  it('refuses to finish while a chapter has no narration', () => {
    const { tour, index } = sample();
    const result = validateOverview(
      tour,
      {
        intent: 'Avoid hammering the API after it rate-limits us.',
        behaviorChanges: [{ text: 'Calls fail fast during the cooldown.', cites: [tour.hunks[0]!.id] }],
        notVerified: ['Tests were not run.'],
      },
      index,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toMatch(/Chapters without narration/);
  });
});

describe('applyArrangement', () => {
  it('moves hunks into a new chapter, keeps coverage and drops empty chapters', () => {
    const { tour } = sample();
    const result = applyArrangement(tour, {
      newChapters: [{ key: 'cooldown', title: 'Cooldown and its docs' }],
      moves: tour.hunks.map((h) => ({ hunk: h.id, to: 'new:cooldown' })),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const all = result.value.chapters.flatMap((c) => c.hunkIds);
    expect(new Set(all)).toEqual(new Set(tour.hunks.map((h) => h.id)));
    expect(result.value.chapters).toHaveLength(1);
  });

  it('rejects an order that does not list every chapter once', () => {
    const { tour } = sample();
    const result = applyArrangement(tour, { order: [tour.chapters[0]!.id, tour.chapters[0]!.id] });
    expect(result.ok).toBe(false);
  });
});
