import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHANGED, carryNarration, chapterBasis, narrationNews, type NarrationDraft } from '../../plugin/src/core/carry.ts';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { TourService } from '../../plugin/src/core/service.ts';
import type { PrInfo } from '../../plugin/src/core/types.ts';
import { codeLines, diffOf, fakePr } from '../helpers.ts';

const testFile = (from: string, names: string[]) =>
  `import { describe, expect, it } from 'vitest';\nimport { a1 } from '${from}';\ndescribe('suite', () => {\n${names
    .map((n) => `  it('${n}', () => {\n    expect(a1(2)).toBe(3);\n  });\n`)
    .join('')}});\n`;

const BASE = { 'billing/invoice.ts': codeLines('a', 60), 'search/index.ts': codeLines('s', 60) };
const FIRST_PUSH = {
  'billing/invoice.ts': codeLines('b', 60),
  'billing/invoice.test.ts': testFile('./invoice', ['adds tax']),
  'search/index.ts': codeLines('t', 60),
};
// The second push changes search and adds a test file that sorts first, so every hunk and test id moves.
const SECOND_PUSH = { ...FIRST_PUSH, 'api/search.test.ts': testFile('../search', ['finds an invoice']), 'search/index.ts': codeLines('u', 60) };

describe('carrying narration over to a new push', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function service(pr: PrInfo, diffs: { current: string }, narratorVersion = '1.0.0') {
    const dir = mkdtempSync(join(tmpdir(), 'pullso-carry-'));
    dirs.push(dir);
    const client = {
      auth: { source: 'test' },
      getPullRequest: async () => pr,
      getPullRequestDiff: async () => diffs.current,
      getFileText: async () => undefined,
      getMergeBase: async () => pr.baseSha,
    } as unknown as GitHubClient;
    return { dir, svc: new TourService({ cacheDir: dir, client, narratorVersion }), client };
  }

  /** Narrates every chapter, citing each hunk and describing each test. */
  function narrateAll(svc: TourService, id: string, extra = '') {
    const tour = svc.get(id);
    for (const chapter of tour.chapters.filter((c) => c.kind === 'change')) {
      const tests = (tour.tests ?? []).filter((t) => t.hunkIds.some((h) => chapter.hunkIds.includes(h)));
      const result = svc.submitChapter(id, chapter.id, {
        title: `Rework ${chapter.autoTitle}`,
        summary: `Every function in this chapter returns a new value${extra}.`,
        points: [{ text: 'The functions are rewritten.', cites: chapter.hunkIds }],
        attention: 'normal',
        tests: tests.map((t) => ({ test: t.id, checks: 'The function returns three for two.' })),
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    }
    const cites = tour.chapters.filter((c) => c.kind === 'change').flatMap((c) => c.hunkIds.slice(0, 1));
    const done = svc.finish(id, {
      intent: 'Rewrite the billing and search helpers.',
      behaviorChanges: [{ text: 'Every helper returns a new value.', cites }],
      mayBreak: [],
      notVerified: ['Callers outside the diff.'],
    });
    expect(done.ok, JSON.stringify(done)).toBe(true);
  }

  const chapterOf = (svc: TourService, id: string, path: string) => {
    const tour = svc.get(id);
    const file = tour.files.find((f) => f.path === path)!;
    const hunk = tour.hunks.find((h) => h.fileId === file.id)!;
    return tour.chapters.find((c) => c.hunkIds.includes(hunk.id))!;
  };

  it('keeps the narration of chapters whose hunks did not change, with their ids moved', async () => {
    const pr = fakePr({ changedFiles: 3, additions: 300, deletions: 200 });
    const diffs = { current: diffOf(BASE, FIRST_PUSH) };
    const { svc } = service(pr, diffs);
    const first = await svc.prepare('acme/shop#7', { language: 'en' });
    expect(first.carried).toBeUndefined();
    narrateAll(svc, first.tour.id);
    const billingBefore = chapterOf(svc, first.tour.id, 'billing/invoice.ts');

    pr.headSha = 'c'.repeat(40);
    diffs.current = diffOf(BASE, SECOND_PUSH);
    const second = await svc.prepare('acme/shop#7');
    const billing = chapterOf(svc, second.tour.id, 'billing/invoice.ts');
    const search = chapterOf(svc, second.tour.id, 'search/index.ts');
    expect(second.carried).toEqual({ from: first.tour.id, chapters: [billing.id] });

    const kept = second.tour.narrations[billing.id]!;
    const before = svc.get(first.tour.id).narrations[billingBefore.id]!;
    expect(kept).toMatchObject({ title: before.title, summary: before.summary, narratedAt: before.narratedAt, carriedFrom: first.tour.id });
    // The same hunks and test, under their new ids.
    expect(billing.hunkIds).not.toEqual(billingBefore.hunkIds);
    expect(kept.points[0]!.cites).toEqual(billing.hunkIds);
    const billingTest = second.tour.tests!.find((t) => t.name === 'adds tax')!;
    expect(billingTest.id).not.toBe(before.tests![0]!.test);
    expect(kept.tests).toEqual([{ test: billingTest.id, checks: before.tests![0]!.checks }]);

    // Only what changed is left to narrate, and the overview is written again.
    expect(second.tour.narrations[search.id]).toBeUndefined();
    expect(second.tour.overview).toBeUndefined();
    expect(second.tour.status).toBe('narrating');
    const status = svc.status(second.tour.id);
    expect(status.batches.flat()).not.toContain(billing.id);
    expect(status.batches.flat()).toContain(search.id);
  });

  it('carries nothing on a rebuild, to another language or from another PullSo version', async () => {
    const pr = fakePr({ changedFiles: 3, additions: 300, deletions: 200 });
    const diffs = { current: diffOf(BASE, FIRST_PUSH) };
    const { svc, dir, client } = service(pr, diffs);
    const first = await svc.prepare('acme/shop#7', { language: 'en' });
    narrateAll(svc, first.tour.id);

    // The user asked to build the same head again: its narration goes, as before.
    expect((await svc.prepare('acme/shop#7', { refresh: true })).carried).toBeUndefined();
    narrateAll(svc, first.tour.id);

    pr.headSha = 'c'.repeat(40);
    diffs.current = diffOf(BASE, SECOND_PUSH);
    const newer = new TourService({ cacheDir: dir, client, narratorVersion: '1.1.0' });
    const updated = await newer.prepare('acme/shop#7');
    expect(updated.carried).toBeUndefined();
    expect(updated.tour.narrations).toEqual({});

    pr.headSha = 'd'.repeat(40);
    const spanish = await svc.prepare('acme/shop#7', { language: 'es' });
    expect(spanish.carried).toBeUndefined();
  });

  it('gives the narrator what it wrote before for a chapter that changed, and marks only what is new', async () => {
    const pr = fakePr({ changedFiles: 3, additions: 300, deletions: 200 });
    const diffs = { current: diffOf(BASE, FIRST_PUSH) };
    const { svc } = service(pr, diffs);
    const first = await svc.prepare('acme/shop#7', { language: 'en' });
    narrateAll(svc, first.tour.id);
    const searchBefore = chapterOf(svc, first.tour.id, 'search/index.ts');
    const before = svc.get(first.tour.id).narrations[searchBefore.id]!;
    const firstSha = pr.headSha;

    pr.headSha = 'c'.repeat(40);
    diffs.current = diffOf(BASE, SECOND_PUSH);
    const second = await svc.prepare('acme/shop#7');
    expect(second.tour.previous).toEqual({ id: first.tour.id, headSha: firstSha });
    const billing = chapterOf(svc, second.tour.id, 'billing/invoice.ts');
    const search = chapterOf(svc, second.tour.id, 'search/index.ts');

    // The chapter that changed starts from its old narration; the one that was kept does not need it.
    const page = svc.chapter(second.tour.id, search.id).text;
    expect(page).toContain(`Narration of the previous tour of this PR, at commit ${firstSha.slice(0, 7)} (its chapter ${searchBefore.id})`);
    expect(page).toContain(`Title: ${before.title}`);
    expect(page).toContain(`- ${before.points[0]!.text} [${CHANGED}]`);
    expect(page).toMatch(/New or changed since \w+: H\d+/);
    expect(svc.chapter(second.tour.id, billing.id).text).not.toContain('Narration of the previous tour');

    const tests = (second.tour.tests ?? []).filter((t) => t.hunkIds.some((h) => search.hunkIds.includes(h)));
    const result = svc.submitChapter(second.tour.id, search.id, {
      title: before.title,
      summary: before.summary,
      points: [
        { text: before.points[0]!.text, cites: search.hunkIds },
        { text: 'Search now returns a new value too.', cites: search.hunkIds.slice(0, 1) },
      ],
      attention: 'normal',
      tests: tests.map((t) => ({ test: t.id, checks: 'The search finds the invoice.' })),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(svc.get(second.tour.id).narrations[search.id]!.news).toEqual({ points: [1], reviewFocus: [], tests: tests.map((t) => t.id) });
    // Kept narration is not new.
    expect(svc.get(second.tour.id).narrations[billing.id]!.news).toBeUndefined();
  });

  it('writes again a narration that names hunk, test or chapter ids in its words', async () => {
    const pr = fakePr({ changedFiles: 3, additions: 300, deletions: 200 });
    const diffs = { current: diffOf(BASE, FIRST_PUSH) };
    const { svc } = service(pr, diffs);
    const first = await svc.prepare('acme/shop#7', { language: 'en' });
    narrateAll(svc, first.tour.id, ', as H2 shows');
    pr.headSha = 'c'.repeat(40);
    diffs.current = diffOf(BASE, SECOND_PUSH);
    expect((await svc.prepare('acme/shop#7')).carried).toBeUndefined();
  });
});

describe('chapterBasis', () => {
  it('depends on the hunks content, not on their order or ids', () => {
    const hashes = new Map([
      ['H1', 'x'],
      ['H2', 'y'],
    ]);
    expect(chapterBasis(['H2', 'H1'], hashes)).toBe(chapterBasis(['H1', 'H2'], hashes));
    expect(chapterBasis(['H1', 'H3'], hashes)).toBeUndefined();
    expect(chapterBasis([], hashes)).toBeUndefined();
  });

  it('finds nothing to carry from a tour without narration', () => {
    const tour = { chapters: [], narrations: {}, tests: [], files: [] } as unknown as Parameters<typeof carryNarration>[0];
    expect(carryNarration(tour, new Map(), tour, new Map())).toEqual([]);
  });
});

describe('narrationNews', () => {
  const narration = {
    title: 'Cool down after a 429',
    summary: 'Every call waits after a 429.',
    points: [
      { text: 'The client waits  sixty seconds.', cites: ['H1'] },
      { text: 'The worker retries the upload.', cites: ['H2'] },
    ],
    reviewFocus: [{ text: '**Lost uploads**: a crash drops the queue.', cites: ['H2'] }],
    attention: 'normal' as const,
    tests: [
      { test: 'T1', checks: 'A 429 sets the cooldown.' },
      { test: 'T2', checks: 'The upload is retried.', concern: 'Never waits.' },
    ],
    visual: { kind: 'table' as const, caption: 'Status and wait', columns: ['Status', 'Wait'], rows: [{ cells: ['429', '60 s'], cites: ['H1'] }] },
    narratedAt: '2026-12-10T00:00:00.000Z',
  };
  const draft = (changes: Partial<typeof narration>): NarrationDraft => ({ fromChapterId: 'C2', narration: { ...narration, ...changes }, changed: [] });

  it('marks nothing when the words are the same, whatever the citations and spacing', () => {
    const moved = { ...narration, points: narration.points.map((p) => ({ ...p, text: p.text.replace(/\s+/g, ' '), cites: ['H9'] })) };
    expect(narrationNews(draft({}), moved)).toEqual({ points: [], reviewFocus: [], tests: [] });
  });

  it('marks reworded sentences, test entries and diagrams, and a sentence that moved lists is not new', () => {
    const old = draft({
      summary: 'Calls wait after a 429.',
      points: [narration.points[0]!, narration.reviewFocus[0]!],
      reviewFocus: [],
      tests: [{ test: 'T1', checks: 'A 429 sets the cooldown.' }, { test: CHANGED, checks: 'The upload is retried.', concern: 'Never waits.' }],
      visual: { ...narration.visual, rows: [{ cells: ['429', '30 s'], cites: ['H1'] }] },
    });
    expect(narrationNews(old, narration)).toEqual({ summary: true, points: [1], reviewFocus: [], tests: ['T2'], visual: true });
  });

  it('marks the whole chapter when the previous tour had none of its files', () => {
    expect(narrationNews(undefined, narration)).toEqual({ chapter: true, points: [], reviewFocus: [], tests: [] });
  });
});
