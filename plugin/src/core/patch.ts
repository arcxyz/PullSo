/**
 * Helpers for the one-hunk file patches the tour pages render (`diff --git`, `---`, `+++`,
 * one `@@` header, then exactly the hunk's lines).
 */
import type { FileChange, HunkMeta } from './types.ts';

/** A unified diff holding one hunk of a file, in the format @pierre/diffs parses. */
export function hunkPatch(file: Pick<FileChange, 'path' | 'oldPath' | 'status'>, header: string, lines: readonly string[]): string {
  const oldPath = file.oldPath ?? file.path;
  return `${[
    `diff --git a/${oldPath} b/${file.path}`,
    file.status === 'added' ? '--- /dev/null' : `--- a/${oldPath}`,
    file.status === 'removed' ? '+++ /dev/null' : `+++ b/${file.path}`,
    header,
    ...lines,
  ].join('\n')}\n`;
}

export interface FoldedPatch {
  /** The patch without the hidden lines, split into hunks with correct headers; undefined when no change is left. */
  patch: string | undefined;
  /** How many lines were hidden. */
  hidden: number;
  /** Line numbers still shown, per side, in order. */
  shown: { additions: number[]; deletions: number[] };
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Removes the hunk lines at `hidden` (indexes into the lines after the `@@` header) and
 * splits what is left into hunks whose `@@` headers keep the real line numbers, so the
 * diff viewer shows the gap instead of renumbering.
 */
export function foldPatchLines(patch: string, hidden: readonly number[]): FoldedPatch {
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const at = lines.findIndex((l) => l.startsWith('@@'));
  const match = at >= 0 ? HEADER.exec(lines[at]!) : null;
  const body = at >= 0 ? lines.slice(at + 1) : [];
  const shown = { additions: [] as number[], deletions: [] as number[] };
  if (!match) return { patch, hidden: 0, shown };

  const skip = new Set(hidden.filter((i) => i >= 0 && i < body.length && body[i]![0] !== '\\'));
  let oldLine = Number(match[1]);
  let newLine = Number(match[3]);
  // A hunk that starts at line 0 adds to (or empties) a file; its next line is 1.
  if (match[2] === '0') oldLine += 1;
  if (match[4] === '0') newLine += 1;

  const out: string[] = lines.slice(0, at);
  let run: string[] = [];
  let runOld = 0;
  let runNew = 0;
  let olds = 0;
  let news = 0;
  let changes = 0;
  let previousSkipped = false;
  const flush = () => {
    if (!run.length) return;
    const oldStart = olds ? runOld : runOld - 1;
    const newStart = news ? runNew : runNew - 1;
    out.push(`@@ -${oldStart},${olds} +${newStart},${news} @@`, ...run);
    run = [];
  };

  body.forEach((line, i) => {
    const sign = line[0];
    if (sign === '\\') {
      // "\ No newline at end of file" belongs to the line before it.
      if (!previousSkipped && run.length) run.push(line);
      return;
    }
    if (skip.has(i)) {
      flush();
      previousSkipped = true;
    } else {
      if (!run.length) {
        runOld = oldLine;
        runNew = newLine;
        olds = 0;
        news = 0;
      }
      run.push(line);
      if (sign !== '+') {
        olds++;
        shown.deletions.push(oldLine);
      }
      if (sign !== '-') {
        news++;
        shown.additions.push(newLine);
      }
      if (sign === '+' || sign === '-') changes++;
      previousSkipped = false;
    }
    if (sign !== '+') oldLine++;
    if (sign !== '-') newLine++;
  });
  flush();
  return { patch: changes ? `${out.join('\n')}\n` : undefined, hidden: skip.size, shown };
}

/** The shown line nearest to `line` on its side (the next one, else the last one before). */
export function nearestShown(shown: readonly number[], line: number): number | undefined {
  return shown.find((n) => n >= line) ?? shown.at(-1);
}

/** A hunk with unchanged lines added around it, read from the head version of its file. */
export interface WidenedHunk {
  header: string;
  lines: string[];
  /** Lines added above and below the hunk. */
  above: number;
  below: number;
  /** True when no more lines can be added: the file or a neighbouring hunk is reached on both sides. */
  complete: boolean;
}

type Range = Pick<HunkMeta, 'oldStart' | 'oldLines' | 'newStart' | 'newLines'>;

/** First and last head line a hunk covers; for a hunk that only deletes, the empty range after `newStart`. */
const newSpan = (h: Range): [number, number] => (h.newLines ? [h.newStart, h.newStart + h.newLines - 1] : [h.newStart + 1, h.newStart]);

/**
 * Adds up to `count` unchanged lines above and below a hunk. Lines come from the head file, as
 * context lines are the same on both sides; they stop at the file's ends and at the hunks
 * before and after it in the same file, so no line shows twice.
 */
export function widenHunk(
  hunk: Range & Pick<HunkMeta, 'header'>,
  lines: readonly string[],
  head: string,
  count: number,
  neighbours: readonly Range[],
): WidenedHunk {
  const file = head.split('\n');
  if (file.at(-1) === '') file.pop();
  const [first, last] = newSpan(hunk);
  const before = neighbours.filter((n) => newSpan(n)[1] < first).map((n) => newSpan(n)[1]);
  const after = neighbours.filter((n) => newSpan(n)[0] > last).map((n) => newSpan(n)[0]);
  const floor = Math.max(1, ...before.map((end) => end + 1));
  const ceiling = Math.min(file.length, ...after.map((start) => start - 1));
  // "\ No newline at end of file" ends the hunk: nothing can follow it.
  const endsFile = lines.some((line) => line.startsWith('\\'));

  const aboveStart = Math.max(floor, first - count);
  const above = Math.max(0, first - aboveStart);
  const belowEnd = endsFile ? last : Math.min(ceiling, last + count);
  const below = Math.max(0, belowEnd - last);

  // Old line numbers shift by the same amount on each side of the hunk.
  const oldFirst = hunk.oldLines ? hunk.oldStart : hunk.oldStart + 1;
  const oldCount = hunk.oldLines + above + below;
  const newCount = hunk.newLines + above + below;
  const oldStart = oldCount ? oldFirst - above : hunk.oldStart;
  const newStart = newCount ? first - above : hunk.newStart;
  const rest = /^@@ [^@]+ @@(.*)$/.exec(hunk.header)?.[1] ?? '';
  return {
    header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${rest}`,
    lines: [...file.slice(aboveStart - 1, first - 1).map((l) => ` ${l}`), ...lines, ...file.slice(last, belowEnd).map((l) => ` ${l}`)],
    above,
    below,
    complete: aboveStart <= floor && (endsFile || belowEnd >= ceiling),
  };
}

/** Base and head text of one file, rebuilt from the PR's diff. */
export interface FileVersions {
  /** Undefined for an added file. */
  base?: string;
  /** Undefined for a removed file. */
  head?: string;
}

/**
 * Rebuilds both versions of a changed file without reading the base: an added file's
 * head and a removed file's base are all in the diff, and a modified file's base is its
 * head with every hunk undone. `hunks` are all the file's hunks, with their diff lines.
 * Returns undefined when the hunks do not fit `head` (a diff GitHub cut short, or a head
 * read at another commit), so the caller falls back to the diff.
 */
export function fileVersions(
  file: Pick<FileChange, 'status'>,
  hunks: ReadonlyArray<{ range: Range; lines: readonly string[] }>,
  head?: string,
): FileVersions | undefined {
  const side = (sign: '+' | '-') => {
    const out: string[] = [];
    let newline = true;
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if (line[0] === sign) out.push(line.slice(1));
        else if (line[0] === '\\' && out.length) newline = false;
      }
    }
    return out.length ? `${out.join('\n')}${newline ? '\n' : ''}` : '';
  };
  if (file.status === 'added') return { head: side('+') };
  if (file.status === 'removed') return { base: side('-') };
  if (head === undefined) return undefined;

  const lines = head.split('\n');
  const headNewline = lines.at(-1) === '';
  if (headNewline) lines.pop();
  const base: string[] = [];
  let baseNewline = headNewline;
  let cursor = 0;
  for (const { range, lines: body } of [...hunks].sort((a, b) => a.range.newStart - b.range.newStart)) {
    // "+12,0" inserts after line 12; "+12,3" starts at line 12.
    const start = range.newLines ? range.newStart - 1 : range.newStart;
    if (start < cursor || start > lines.length) return undefined;
    base.push(...lines.slice(cursor, start));
    let at = start;
    let last = ' ';
    for (const line of body) {
      const sign = line[0];
      if (sign === '\\') {
        // "\ No newline at end of file" after a removed or unchanged line: the base ends there.
        if (last === '-' || last === ' ') baseNewline = false;
        if (last === '+') baseNewline = true;
        continue;
      }
      if (sign === '-') base.push(line.slice(1));
      else if (lines[at] !== line.slice(1)) return undefined;
      else {
        if (sign === ' ') base.push(line.slice(1));
        at++;
      }
      last = sign ?? ' ';
    }
    cursor = at;
  }
  base.push(...lines.slice(cursor));
  return { base: base.length ? `${base.join('\n')}${baseNewline ? '\n' : ''}` : '', head };
}
