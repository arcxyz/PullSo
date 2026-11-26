import { describe, expect, it } from 'vitest';
import { hunkComments, isCommentOnly } from '../../plugin/src/core/comments.ts';
import { foldPatchLines, nearestShown } from '../../plugin/src/core/patch.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

describe('hunkComments', () => {
  it('finds comment lines, keeps directives as code and spots commented-out code', () => {
    const lines = [
      ' const a = 1;',
      '+// explain why',
      '+/* block',
      '+ * more */',
      '+// @ts-ignore',
      '+const b = 2; // trailing',
      '+// const old = compute(a, b);',
      '-// removed note',
      ' const c = 3;',
    ];
    const found = hunkComments('typescript', lines);
    expect(found.hideable).toEqual([1, 2, 3, 7]);
    expect(found.directives).toEqual([4]);
    expect(found.commentedCode).toEqual([6]);
    expect(isCommentOnly(lines, found)).toBe(false);
  });

  it('ignores comment markers inside strings and knows hash comments', () => {
    expect(hunkComments('typescript', ['+const url = "http://example.com"; ', '+const re = "/* not a comment */";']).hideable).toEqual([]);
    expect(hunkComments('python', ['+# note', '+x = 1  # trailing', '+# noqa: E501']).hideable).toEqual([0]);
  });

  it('starts inside a block comment when the hunk opens on a continuation line', () => {
    expect(hunkComments('typescript', ['  * the old doc', '- * says this', '+ * says that', '  */', ' export const x = 1;']).hideable).toEqual([0, 1, 2, 3]);
  });
});

describe('comment-only changes', () => {
  it('fold into a low-risk mechanical chapter and count as mechanical lines', () => {
    const { tour } = buildTour({
      pr: fakePr(),
      source: 'api',
      diff: diffOf({ 'src/a.ts': 'const a = 1;\n// old note\nconst b = 2;\n' }, { 'src/a.ts': 'const a = 1;\n// new note\nconst b = 2;\n' }),
    });
    expect(tour.hunks.map((h) => [h.kind, h.comments])).toEqual([['comments', [1, 2]]]);
    expect(tour.chapters.map((c) => [c.kind, c.autoTitle, c.risk])).toEqual([['mechanical', 'Comment-only changes', 'low']]);
    expect(tour.stats).toMatchObject({ mechanicalLines: 2, reviewLines: 0 });
  });

  it('are not folded when they change a directive', () => {
    const { tour } = buildTour({
      pr: fakePr(),
      source: 'api',
      diff: diffOf({ 'src/a.ts': 'const a = 1;\nconst b: number = a;\n' }, { 'src/a.ts': 'const a = 1;\n// @ts-expect-error\nconst b: number = a;\n' }),
    });
    expect(tour.hunks[0]!.kind).toBe('change');
    expect(tour.hunks[0]!.flags.map((f) => f.kind)).toContain('check-suppressed');
  });
});

describe('foldPatchLines', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,5 +10,6 @@ export function f() {',
    ' const a = 1;',
    '-// old note',
    '+// new note',
    '+const b = 2;',
    ' const c = 3;',
    ' const d = 4;',
    ' const e = 5;',
    '',
  ].join('\n');

  it('splits the hunk around hidden lines and keeps the real line numbers', () => {
    const folded = foldPatchLines(patch, [1, 2]);
    expect(folded.hidden).toBe(2);
    expect(folded.patch).toBe(
      [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -10,1 +10,1 @@',
        ' const a = 1;',
        '@@ -12,3 +12,4 @@',
        '+const b = 2;',
        ' const c = 3;',
        ' const d = 4;',
        ' const e = 5;',
        '',
      ].join('\n'),
    );
    expect(folded.shown.additions).toEqual([10, 12, 13, 14, 15]);
    expect(folded.shown.deletions).toEqual([10, 12, 13, 14]);
    expect(nearestShown(folded.shown.additions, 11)).toBe(12);
    expect(nearestShown(folded.shown.additions, 99)).toBe(15);
  });

  it('leaves nothing to show when only comments changed', () => {
    // Context lines alone are not worth showing.
    expect(foldPatchLines(patch, [1, 2, 3])).toMatchObject({ patch: undefined, hidden: 3 });
  });
});
