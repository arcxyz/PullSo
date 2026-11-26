// "More context": unchanged lines from the head file around a hunk, numbered right. And both
// versions of a file rebuilt from its head and its diff.
import { describe, expect, it } from 'vitest';
import { fileVersions, widenHunk } from '../../plugin/src/core/patch.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

const head = `${Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
const range = (oldStart: number, oldLines: number, newStart: number, newLines: number) => ({ oldStart, oldLines, newStart, newLines });

describe('widenHunk', () => {
  const hunk = { ...range(20, 3, 20, 3), header: '@@ -20,3 +20,3 @@ function f() {' };
  const lines = [' line 20', '-old 21', '+line 21', ' line 22'];

  it('adds unchanged lines above and below, and renumbers the header', () => {
    const widened = widenHunk(hunk, lines, head, 5, []);
    expect(widened.header).toBe('@@ -15,13 +15,13 @@ function f() {');
    expect(widened.lines.slice(0, 2)).toEqual([' line 15', ' line 16']);
    expect(widened.lines.slice(5, 9)).toEqual(lines);
    expect(widened.lines.at(-1)).toBe(' line 27');
    expect(widened).toMatchObject({ above: 5, below: 5, complete: false });
  });

  it('stops at the hunks around it and at the ends of the file', () => {
    const widened = widenHunk(hunk, lines, head, 100, [range(9, 3, 10, 3)]);
    expect(widened.lines[0]).toBe(' line 13');
    expect(widened.lines.at(-1)).toBe(' line 50');
    expect(widened).toMatchObject({ above: 7, below: 28, complete: true });
  });

  it('widens a hunk that only deletes lines', () => {
    const widened = widenHunk({ ...range(20, 2, 19, 0), header: '@@ -20,2 +19,0 @@' }, ['-gone 1', '-gone 2'], head, 3, []);
    // New lines 17-19 come before the deleted ones, 20-22 after (old 22-24).
    expect(widened.header).toBe('@@ -17,8 +17,6 @@');
    expect(widened.lines).toEqual([' line 17', ' line 18', ' line 19', '-gone 1', '-gone 2', ' line 20', ' line 21', ' line 22']);
  });

  it('adds nothing after a hunk that ends the file without a newline', () => {
    const widened = widenHunk({ ...range(49, 2, 49, 2), header: '@@ -49,2 +49,2 @@' }, [' line 49', '-old', '+line 50', '\\ No newline at end of file'], head, 5, []);
    expect(widened).toMatchObject({ above: 5, below: 0, complete: false });
    expect(widened.lines.at(-1)).toBe('\\ No newline at end of file');
  });
});

describe('fileVersions', () => {
  /** The file's hunks as PullSo stores them, from a real diff. */
  const versionsOf = (base: string | null, head: string | null, readHead = head) => {
    const prepared = buildTour({
      pr: fakePr(),
      diff: diffOf(base === null ? {} : { 'docs/guide.md': base }, { 'docs/guide.md': head }),
      source: 'api',
    });
    const file = prepared.tour.files[0]!;
    const hunks = prepared.tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: prepared.lines.get(h.id)! }));
    return { hunks: hunks.length, versions: fileVersions(file, hunks, readHead ?? undefined) };
  };
  const doc = (changes: Record<number, string> = {}, length = 60) =>
    `${Array.from({ length }, (_, i) => changes[i + 1] ?? `Paragraph ${i + 1}.`).join('\n\n')}\n`;

  it('rebuilds the base of a modified file from its head and every hunk', () => {
    const base = doc();
    const head = doc({ 3: 'Paragraph three, rewritten.', 30: 'A new middle.', 58: 'Near the end.' }, 62);
    const { hunks, versions } = versionsOf(base, head);
    expect(hunks).toBeGreaterThan(1);
    expect(versions).toEqual({ base, head });
  });

  it('keeps a missing newline at the end of either version', () => {
    expect(versionsOf('one\ntwo', 'one\ntwo\nthree\n').versions).toEqual({ base: 'one\ntwo', head: 'one\ntwo\nthree\n' });
    expect(versionsOf('one\ntwo\n', 'one\nthree').versions).toEqual({ base: 'one\ntwo\n', head: 'one\nthree' });
  });

  it('reads an added or deleted file from the diff alone', () => {
    expect(versionsOf(null, '# Title\n\nText.\n', null).versions).toEqual({ head: '# Title\n\nText.\n' });
    expect(versionsOf('# Title\n\nText.\n', null).versions).toEqual({ base: '# Title\n\nText.\n' });
  });

  it('gives up when the head does not match the diff', () => {
    expect(versionsOf(doc(), doc({ 3: 'Changed.' }), doc({ 3: 'Changed again.' })).versions).toBeUndefined();
    expect(versionsOf(doc(), doc({ 3: 'Changed.' }), null).versions).toBeUndefined();
  });
});
