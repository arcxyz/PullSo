import type { FileStatus } from './types.ts';

export interface ParsedHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  context: string;
  lines: string[];
}

export interface ParsedFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: ParsedHunk[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  // Git C-style quoting: "a/caf\303\251.txt"
  const inner = path.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch));
      continue;
    }
    const next = inner[i + 1]!;
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(inner.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      const map: Record<string, string> = { n: '\n', t: '\t', '"': '"', '\\': '\\', a: '\x07', b: '\b', f: '\f', r: '\r', v: '\v' };
      bytes.push(...Buffer.from(map[next] ?? next));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(path: string): string {
  const clean = unquote(path.replace(/\t.*$/, ''));
  return clean.replace(/^[ab]\//, '');
}

/** Paths from "diff --git a/X b/Y" when there are no ---/+++ lines (renames, mode changes, binaries). */
function pathsFromGitHeader(rest: string): { oldPath: string; newPath: string } {
  if (rest.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*"|\S.*)$/.exec(rest);
    if (match) return { oldPath: stripPrefix(match[1]!), newPath: stripPrefix(match[2]!) };
  }
  // Same path on both sides is the common case: "a/P b/P".
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half)) {
    const left = rest.slice(0, half);
    const right = rest.slice(half + 1);
    if (left.slice(2) === right.slice(2)) return { oldPath: stripPrefix(left), newPath: stripPrefix(right) };
  }
  const split = rest.indexOf(' b/');
  return { oldPath: stripPrefix(rest.slice(0, split)), newPath: stripPrefix(rest.slice(split + 1)) };
}

/** Parses the output of `git diff` (or GitHub's .diff) into files and hunks. */
export function parseUnifiedDiff(diff: string): ParsedFile[] {
  const files: ParsedFile[] = [];
  const lines = diff.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.startsWith('diff --git ')) {
      i += 1;
      continue;
    }
    const header = pathsFromGitHeader(line.slice('diff --git '.length));
    const file: ParsedFile = {
      path: header.newPath,
      status: 'modified',
      binary: false,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    let oldPath = header.oldPath;
    let newPath = header.newPath;
    i += 1;

    // Extended header lines until the first hunk or the next file.
    while (i < lines.length && !lines[i]!.startsWith('diff --git ') && !lines[i]!.startsWith('@@ ')) {
      const meta = lines[i]!;
      if (meta.startsWith('new file mode')) file.status = 'added';
      else if (meta.startsWith('deleted file mode')) file.status = 'removed';
      else if (meta.startsWith('rename from ')) {
        file.status = 'renamed';
        oldPath = unquote(meta.slice('rename from '.length));
      } else if (meta.startsWith('rename to ')) newPath = unquote(meta.slice('rename to '.length));
      else if (meta.startsWith('copy from ')) {
        file.status = 'copied';
        oldPath = unquote(meta.slice('copy from '.length));
      } else if (meta.startsWith('copy to ')) newPath = unquote(meta.slice('copy to '.length));
      else if (meta.startsWith('--- ')) {
        const path = meta.slice(4);
        if (path !== '/dev/null') oldPath = stripPrefix(path);
      } else if (meta.startsWith('+++ ')) {
        const path = meta.slice(4);
        if (path !== '/dev/null') newPath = stripPrefix(path);
      } else if (meta.startsWith('Binary files ') || meta.startsWith('GIT binary patch')) file.binary = true;
      i += 1;
    }

    file.path = file.status === 'removed' ? oldPath : newPath;
    if (file.status === 'renamed' || file.status === 'copied' || oldPath !== newPath) {
      if (oldPath !== newPath) {
        file.oldPath = oldPath;
        if (file.status === 'modified') file.status = 'renamed';
      }
    }

    // Hunks.
    while (i < lines.length && lines[i]!.startsWith('@@ ')) {
      const match = HUNK_RE.exec(lines[i]!);
      if (!match) break;
      const hunk: ParsedHunk = {
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
        context: (match[5] ?? '').trim(),
        lines: [],
      };
      i += 1;
      let oldLeft = hunk.oldLines;
      let newLeft = hunk.newLines;
      while (i < lines.length && (oldLeft > 0 || newLeft > 0 || lines[i]!.startsWith('\\'))) {
        let body = lines[i]!;
        const kind = body[0];
        if (kind === '+') {
          newLeft -= 1;
          file.additions += 1;
        } else if (kind === '-') {
          oldLeft -= 1;
          file.deletions += 1;
        } else if (kind === ' ' || body === '') {
          if (body === '') body = ' ';
          oldLeft -= 1;
          newLeft -= 1;
        } else if (kind !== '\\') {
          break;
        }
        hunk.lines.push(body);
        i += 1;
      }
      file.hunks.push(hunk);
    }
    files.push(file);
  }
  return files;
}
