/**
 * Cuts a hunk of a modified file where one definition ends and the next begins, so each piece
 * is about one function, method or rule and its header can name it.
 */
import type { ParsedHunk } from '../diff-parse.ts';
import { sliceHunk } from '../hunks.ts';
import { definitionKey } from './compare.ts';
import type { AnalysedFile } from './index.ts';
import type { Definition, FileSyntax } from './model.ts';

/** Definitions whose members are told apart: a hunk across two methods becomes two hunks. */
const CONTAINERS = new Set(['class', 'struct', 'interface', 'enum', 'namespace', 'module', 'trait', 'impl', 'component']);
/** Members too small to stand alone: they stay with their class. */
const SMALL = new Set(['field', 'variable', 'key', 'props']);
/** Definitions worth a hunk of their own. Constants, keys and CSS rules are cut only when long. */
const BLOCKS = new Set(['function', 'component', 'method', 'class', 'struct', 'interface', 'type', 'enum', 'namespace', 'module', 'trait', 'impl', 'resource']);
const LONG = 10;

interface Unit {
  key: string;
  block: boolean;
}

/** The definition a line is about: the innermost one, but not finer than a member of a class. */
function units(syntax: FileSyntax | undefined): (line: number) => Unit | undefined {
  const defs = syntax?.definitions ?? [];
  const owner = new Int32Array((defs.reduce((n, d) => Math.max(n, d.end), 0) || 0) + 2).fill(-1);
  defs.forEach((def, i) => owner.fill(i, def.start, def.end + 1));
  const chain = (index: number): Definition[] => {
    const out: Definition[] = [];
    for (let i = index; i >= 0; i = defs[i]!.parent ?? -1) out.unshift(defs[i]!);
    return out;
  };
  return (line) => {
    const index = owner[line] ?? -1;
    if (index < 0) return undefined;
    const path = chain(index);
    let unit = path[0]!;
    for (const next of path.slice(1)) {
      if (!CONTAINERS.has(unit.kind) || SMALL.has(next.kind)) break;
      unit = next;
    }
    return { key: definitionKey(unit), block: BLOCKS.has(unit.kind) || unit.end - unit.start + 1 >= LONG };
  };
}

const isChange = (line: string) => line[0] === '+' || line[0] === '-';

/**
 * The hunk cut at each boundary between definitions. Definitions the diff rewrites into each
 * other (a context line that sits in one on the base side and in another on the head side, or
 * removed lines followed by added ones) are kept in one piece.
 */
export function splitAtDefinitions(hunk: ParsedHunk, analysis: AnalysedFile): ParsedHunk[] {
  const headUnit = units(analysis.head);
  const baseUnit = units(analysis.base);
  const owners: Array<Unit | undefined> = [];
  const group = new Map<string, string>();
  const root = (key: string): string => {
    let at = key;
    while (group.get(at) !== undefined && group.get(at) !== at) at = group.get(at)!;
    return at;
  };
  const join = (a: Unit | undefined, b: Unit | undefined) => {
    if (a && b && root(a.key) !== root(b.key)) group.set(root(a.key), root(b.key));
  };
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const [i, line] of hunk.lines.entries()) {
    // A blank line between two definitions goes with the one before it.
    const blank = line.slice(1).trim() === '';
    if (line[0] === '-') owners.push(blank ? (oldLine++, undefined) : baseUnit(oldLine++));
    else if (line[0] === '+') {
      owners.push(blank ? (newLine++, undefined) : headUnit(newLine++));
      if (hunk.lines[i - 1]?.[0] === '-') join(owners[i - 1], owners[i]);
    } else if (line[0] === ' ') {
      const head = headUnit(newLine++);
      const base = baseUnit(oldLine++);
      if (!blank) join(base, head);
      owners.push(blank ? undefined : head);
    } else owners.push(undefined);
  }
  // A cut needs a block on one side at least: a run of one-line constants or keys stays whole.
  const cuts: number[] = [];
  let current: Unit | undefined;
  owners.forEach((owner, i) => {
    if (owner === undefined || (current && root(owner.key) === root(current.key))) return;
    if (current && (owner.block || current.block)) cuts.push(i);
    current = owner;
  });
  if (!cuts.length) return [hunk];
  // Pieces without changes join their neighbour, so no hunk is only context.
  const pieces = sliceHunk(hunk, cuts);
  const merged: ParsedHunk[] = [];
  for (const piece of pieces) {
    const last = merged.at(-1);
    if (last && (!piece.lines.some(isChange) || !last.lines.some(isChange))) {
      merged[merged.length - 1] = { ...last, lines: [...last.lines, ...piece.lines], oldLines: last.oldLines + piece.oldLines, newLines: last.newLines + piece.newLines };
    } else merged.push(piece);
  }
  return merged;
}
