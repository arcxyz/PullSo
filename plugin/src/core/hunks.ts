import { classifyFile, languageOf, type AttributeRule } from './classify.ts';
import { hunkComments, isCommentOnly } from './comments.ts';
import type { ParsedFile, ParsedHunk } from './diff-parse.ts';
import { definedSymbols, detectMovedLines, hunkFlags, isFullyMoved, isWhitespaceOnly } from './facts.ts';
import type { AnalysedFile } from './syntax/index.ts';
import { splitAtDefinitions } from './syntax/split.ts';
import { NOISE_CATEGORIES, type FileChange, type Hunk } from './types.ts';
import { formatLabel, label } from './ui-strings.ts';

/** Hunks with more changed lines than this are split so a chapter can stay under 400 lines. */
export const SEGMENT_MAX = 300;
const SEGMENT_MIN = 150;
/** A moved block this long inside a bigger hunk becomes a hunk of its own. */
const MOVED_PIECE_MIN = 10;

const isChange = (line: string) => line[0] === '+' || line[0] === '-';

function header(h: Pick<ParsedHunk, 'oldStart' | 'oldLines' | 'newStart' | 'newLines' | 'context'>): string {
  return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@${h.context ? ` ${h.context}` : ''}`;
}

/** Cuts a hunk before each index in `cuts`, recomputing line numbers for every piece. */
export function sliceHunk(hunk: ParsedHunk, cuts: number[]): ParsedHunk[] {
  const bounds = [...new Set(cuts.filter((c) => c > 0 && c < hunk.lines.length))].sort((a, b) => a - b);
  const pieces: ParsedHunk[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  let start = 0;
  for (const end of [...bounds, hunk.lines.length]) {
    const lines = hunk.lines.slice(start, end);
    const oldLines = lines.filter((l) => l[0] === ' ' || l[0] === '-').length;
    const newLines = lines.filter((l) => l[0] === ' ' || l[0] === '+').length;
    pieces.push({ oldStart: oldLine, oldLines, newStart: newLine, newLines, context: hunk.context, lines });
    oldLine += oldLines;
    newLine += newLines;
    start = end;
  }
  return pieces;
}

/** Splits a very large hunk at blank or top-level lines so each part has at most SEGMENT_MAX changes. */
export function segmentHunk(hunk: ParsedHunk): ParsedHunk[] {
  const total = hunk.lines.filter(isChange).length;
  if (total <= SEGMENT_MAX) return [hunk];
  const cuts: number[] = [];
  let changed = 0;
  let done = 0;
  for (let i = 0; i < hunk.lines.length - 1; i += 1) {
    const line = hunk.lines[i]!;
    const next = hunk.lines[i + 1]!;
    if (isChange(line)) changed += 1;
    if (next.startsWith('\\')) continue;
    const nextText = next.slice(1);
    const boundary = line.slice(1).trim() === '' && nextText.length > 0 && !/^\s/.test(nextText);
    if (total - done - changed < SEGMENT_MIN / 2) continue;
    if ((changed >= SEGMENT_MIN && boundary) || changed >= SEGMENT_MAX) {
      cuts.push(i + 1);
      done += changed;
      changed = 0;
    }
  }
  return sliceHunk(hunk, cuts);
}

/** Separates long moved blocks from real edits inside the same hunk. */
function splitByMoved(hunk: ParsedHunk, mask: boolean[]): Array<{ hunk: ParsedHunk; mask: boolean[] }> {
  const cuts: number[] = [];
  let i = 0;
  while (i < mask.length) {
    if (!mask[i]) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < mask.length && mask[end]) end += 1;
    if (end - i >= MOVED_PIECE_MIN) cuts.push(i, end);
    i = end;
  }
  if (cuts.length === 0) return [{ hunk, mask }];
  const pieces = sliceHunk(hunk, cuts);
  let offset = 0;
  const result = pieces.map((piece) => {
    const pieceMask = mask.slice(offset, offset + piece.lines.length);
    offset += piece.lines.length;
    return { hunk: piece, mask: pieceMask };
  });
  // Pieces with only context lines join the previous piece so no hunk is empty.
  const merged: typeof result = [];
  for (const piece of result) {
    const last = merged.at(-1);
    if (last && !piece.hunk.lines.some(isChange)) {
      last.hunk = { ...last.hunk, lines: [...last.hunk.lines, ...piece.hunk.lines], oldLines: last.hunk.oldLines + piece.hunk.oldLines, newLines: last.hunk.newLines + piece.hunk.newLines };
      last.mask = [...last.mask, ...piece.mask];
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

export interface BuildInput {
  files: ParsedFile[];
  attributes?: AttributeRule[];
  /** First lines of each new file, used to find "@generated" markers. Keyed by path. */
  heads?: Map<string, string>;
  /** Files whose both versions were parsed, by path. */
  analysed?: ReadonlyMap<string, AnalysedFile>;
}

export interface BuiltHunks {
  files: FileChange[];
  hunks: Hunk[];
}

interface Draft {
  file: FileChange;
  hunk: ParsedHunk;
  noise: boolean;
  segment?: number;
  mask?: boolean[];
}

/** Turns parsed files into tour files and hunks with ids, categories, facts and moved-code marks. */
export function buildHunks(input: BuildInput): BuiltHunks {
  const files: FileChange[] = [];
  const drafts: Draft[] = [];

  input.files.forEach((parsed, index) => {
    const head =
      input.heads?.get(parsed.path) ??
      parsed.hunks
        .flatMap((h) => h.lines)
        .filter((l) => l[0] === '+' || l[0] === ' ')
        .slice(0, 12)
        .map((l) => l.slice(1))
        .join('\n');
    const { category, reason } = classifyFile(parsed.path, {
      binary: parsed.binary,
      head,
      ...(input.attributes ? { attributes: input.attributes } : {}),
    });
    const language = languageOf(parsed.path);
    const file: FileChange = {
      id: `F${index + 1}`,
      path: parsed.path,
      ...(parsed.oldPath ? { oldPath: parsed.oldPath } : {}),
      status: parsed.status,
      category,
      ...(reason ? { categoryReason: reason } : {}),
      ...(language ? { language } : {}),
      binary: parsed.binary,
      additions: parsed.additions,
      deletions: parsed.deletions,
      hunkIds: [],
    };
    files.push(file);
    const noise = NOISE_CATEGORIES.has(category);

    if (parsed.hunks.length === 0) {
      // Binary files, pure renames and mode changes have no hunks; give them an empty
      // one so every file shows up in some chapter.
      const what = parsed.binary ? 'binary file' : parsed.status === 'renamed' ? `renamed from ${parsed.oldPath}` : parsed.status;
      drafts.push({ file, noise, hunk: { oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, context: `(${what}, no text diff)`, lines: [] } });
      return;
    }
    const analysis = noise ? undefined : input.analysed?.get(parsed.path);
    if (analysis) file.syntax = analysis.language;
    // A modified file's hunks are cut between definitions; a new file is told by its outline.
    const split = analysis && analysis.base && analysis.head ? (h: ParsedHunk) => splitAtDefinitions(h, analysis) : (h: ParsedHunk) => [h];
    for (const hunk of parsed.hunks) {
      const segments = noise ? [hunk] : segmentHunk(hunk);
      segments.forEach((segment, i) => {
        for (const piece of split(segment)) drafts.push({ file, noise, hunk: piece, ...(segments.length > 1 ? { segment: i + 1 } : {}) });
      });
    }
  });

  // Moved code is only looked for outside noise: lockfiles and snapshots repeat lines by nature.
  const candidates = drafts.map((d, i) => ({ id: String(i), lines: d.hunk.lines, draft: d })).filter((c) => !c.draft.noise && c.lines.length > 0);
  const masks = detectMovedLines(candidates);
  const pieces: Draft[] = [];
  drafts.forEach((draft, i) => {
    const mask = masks.get(String(i));
    if (!mask) return pieces.push(draft);
    for (const piece of splitByMoved(draft.hunk, mask)) pieces.push({ ...draft, hunk: piece.hunk, mask: piece.mask });
  });

  const hunks: Hunk[] = pieces.map((draft, i) => {
    const { file, hunk: parsed, noise, mask } = draft;
    const empty = parsed.lines.length === 0;
    const additions = parsed.lines.filter((l) => l[0] === '+').length;
    const deletions = parsed.lines.filter((l) => l[0] === '-').length;
    const movedLines = mask ? mask.filter(Boolean).length : 0;
    let kind: Hunk['kind'] = noise ? 'noise' : 'change';
    if (!noise && empty && (file.status === 'renamed' || file.status === 'copied')) kind = 'moved';
    else if (!noise && mask && isFullyMoved(parsed.lines, mask)) kind = 'moved';
    else if (!noise && !empty && isWhitespaceOnly(parsed)) kind = 'whitespace';
    const comments = noise ? undefined : hunkComments(file.language, parsed.lines);
    if (kind === 'change' && comments && isCommentOnly(parsed.lines, comments)) kind = 'comments';
    const flags = noise ? [] : hunkFlags({ lines: parsed.lines, path: file.path, context: parsed.context }, file);
    if (comments?.commentedCode.length) {
      const note = label('fact.commentedOut', { count: comments.commentedCode.length });
      flags.push({ kind: 'commented-out-code', detail: formatLabel(note), note });
    }
    // Deleting data is never "just a move".
    if (kind === 'moved' && flags.some((f) => f.kind === 'data-deletion')) kind = 'change';

    const hunk: Hunk = {
      id: `H${i + 1}`,
      fileId: file.id,
      path: file.path,
      header: empty ? parsed.context : header(parsed),
      context: empty ? '' : parsed.context,
      oldStart: parsed.oldStart,
      oldLines: parsed.oldLines,
      newStart: parsed.newStart,
      newLines: parsed.newLines,
      lines: parsed.lines,
      additions,
      deletions,
      kind,
      movedLines,
      flags,
      defines: noise ? [] : definedSymbols(parsed.lines.filter((l) => l[0] === '+').map((l) => l.slice(1))),
      ...(draft.segment ? { segment: draft.segment } : {}),
      ...(comments?.hideable.length ? { comments: comments.hideable } : {}),
    };
    file.hunkIds.push(hunk.id);
    return hunk;
  });

  return { files, hunks };
}
