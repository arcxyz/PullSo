import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../../plugin/src/core/diff-parse.ts';
import { diffOf } from '../helpers.ts';

describe('parseUnifiedDiff', () => {
  it('reads added, removed, modified and renamed files with their hunks', () => {
    const diff = diffOf(
      { 'a.ts': 'one\ntwo\nthree\n', 'gone.ts': 'bye\n', 'old/name.ts': 'same content line 1\nsame content line 2\nsame content line 3\n' },
      { 'a.ts': 'one\nTWO\nthree\n', 'gone.ts': null, 'new.ts': 'hello\n', 'old/name.ts': null, 'new/name.ts': 'same content line 1\nsame content line 2\nsame content line 3\n' },
    );
    const files = parseUnifiedDiff(diff);
    const byPath = new Map(files.map((f) => [f.path, f]));

    expect(byPath.get('a.ts')).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    expect(byPath.get('a.ts')!.hunks[0]!.lines).toEqual([' one', '-two', '+TWO', ' three']);
    expect(byPath.get('gone.ts')).toMatchObject({ status: 'removed', deletions: 1 });
    expect(byPath.get('new.ts')).toMatchObject({ status: 'added', additions: 1 });
    expect(byPath.get('new/name.ts')).toMatchObject({ status: 'renamed', oldPath: 'old/name.ts', hunks: [] });
  });

  it('handles paths with spaces and non-ASCII names', () => {
    const diff = diffOf({ 'my file.ts': 'x\n', 'café.ts': 'y\n' }, { 'my file.ts': 'x2\n', 'café.ts': 'y2\n' });
    const paths = parseUnifiedDiff(diff).map((f) => f.path).sort();
    expect(paths).toEqual(['café.ts', 'my file.ts']);
  });

  it('marks binary files', () => {
    const diff = diffOf({}, { 'logo.png': '\u0000\u0001\u0002binary' });
    expect(parseUnifiedDiff(diff)[0]).toMatchObject({ path: 'logo.png', binary: true, status: 'added' });
  });

  it('keeps "no newline at end of file" markers inside the hunk', () => {
    const diff = diffOf({ 'a.txt': 'one' }, { 'a.txt': 'two' });
    expect(parseUnifiedDiff(diff)[0]!.hunks[0]!.lines).toEqual(['-one', '\\ No newline at end of file', '+two', '\\ No newline at end of file']);
  });
});
