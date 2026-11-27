/**
 * Pairs the definitions of a file's base and head versions and says how each one changed:
 * added, removed, its declaration changed, only its body changed, only its layout or comments
 * changed, or it moved (in the file or from another file), with or without edits.
 */
import { squeeze } from './engine.ts';
import type { SymbolChange } from '../types.ts';
import type { Definition, FileSyntax, SymbolKind } from './model.ts';

export type ChangeKind = SymbolChange;

export interface DefinitionChange {
  change: ChangeKind;
  /** Index in the base version's definitions. */
  before?: number;
  /** Index in the head version's definitions. */
  after?: number;
  /** For a definition moved between files: the head path of the file on the other side. */
  otherPath?: string;
  /** For a definition moved between files: its index in that file's other version. */
  other?: number;
  /** For a definition moved with edits: the edits alone, as unified diff lines (see moveEdits). */
  edits?: string[];
}

/** Kinds that can turn into each other without the definition becoming another one. */
const FAMILY: Record<SymbolKind, string> = {
  function: 'value',
  component: 'value',
  variable: 'value',
  method: 'member',
  field: 'member',
  class: 'class',
  struct: 'class',
  interface: 'type',
  type: 'type',
  enum: 'enum',
  namespace: 'namespace',
  module: 'namespace',
  trait: 'trait',
  impl: 'impl',
  macro: 'value',
  props: 'props',
  rule: 'rule',
  key: 'key',
  resource: 'resource',
  output: 'output',
};

export const definitionKey = (def: Definition) => `${FAMILY[def.kind]}\0${def.qname}`;

/** 1-based line numbers the diff marks as added (head) or removed (base). */
export interface ChangedLines {
  added: ReadonlySet<number>;
  removed: ReadonlySet<number>;
  /** Which run of consecutive changed lines each line is in, on each side. */
  addedBlock?: ReadonlyMap<number, number>;
  removedBlock?: ReadonlyMap<number, number>;
}

/** True when some removed line of `b` and some added line of `h` are in the same run of changes: an edit in place. */
function samePlace(b: Definition, h: Definition, lines: ChangedLines): boolean {
  const blocks = new Set<number>();
  for (let line = b.declStart; line <= b.end; line += 1) {
    const block = lines.removedBlock?.get(line);
    if (block !== undefined) blocks.add(block);
  }
  for (let line = h.declStart; line <= h.end; line += 1) if (blocks.has(lines.addedBlock?.get(line) ?? -1)) return true;
  return false;
}

const allIn = (def: Definition, lines: ReadonlySet<number>) => {
  if (!lines.size) return false;
  for (let line = def.declStart; line <= def.end; line += 1) if (!lines.has(line)) return false;
  return true;
};

/** Pairs equal keys in order, so overloads and repeated CSS selectors match one to one. */
function pairs(base: Definition[], head: Definition[]) {
  const byKey = new Map<string, number[]>();
  base.forEach((def, i) => byKey.set(definitionKey(def), [...(byKey.get(definitionKey(def)) ?? []), i]));
  const matched: Array<[number, number]> = [];
  const usedBase = new Set<number>();
  const unmatchedHead: number[] = [];
  head.forEach((def, j) => {
    const queue = byKey.get(definitionKey(def));
    const i = queue?.shift();
    if (i === undefined) unmatchedHead.push(j);
    else {
      matched.push([i, j]);
      usedBase.add(i);
    }
  });
  const unmatchedBase = base.map((_, i) => i).filter((i) => !usedBase.has(i));
  return { matched, unmatchedBase, unmatchedHead };
}

/** How each definition of one file changed between its base and head versions. */
export function compareFile(base: FileSyntax | undefined, head: FileSyntax | undefined, lines: ChangedLines): DefinitionChange[] {
  const before = base?.definitions ?? [];
  const after = head?.definitions ?? [];
  const { matched, unmatchedBase, unmatchedHead } = pairs(before, after);
  const changes: DefinitionChange[] = [];
  for (const [i, j] of matched) {
    const b = before[i]!;
    const h = after[j]!;
    // Removed from one place and added at another, in the same file.
    if (allIn(h, lines.added) && allIn(b, lines.removed) && !samePlace(b, h, lines)) {
      // Edits inside enclosed definitions are told by those definitions.
      changes.push({ change: b.tokens === h.tokens || b.own === h.own ? 'moved' : 'moved-edited', before: i, after: j });
      continue;
    }
    if (b.text === h.text) continue;
    if (b.tokens === h.tokens) {
      changes.push({ change: 'layout', before: i, after: j });
      continue;
    }
    // Only enclosed definitions changed: they say so themselves.
    if (b.own === h.own) continue;
    changes.push({ change: squeeze(b.signature) !== squeeze(h.signature) ? 'declaration' : 'body', before: i, after: j });
  }
  for (const j of unmatchedHead) changes.push({ change: 'added', after: j });
  for (const i of unmatchedBase) changes.push({ change: 'removed', before: i });
  return changes;
}

/** Names too common to say that a definition removed here and one added there are the same. */
const GENERIC = new Set(['default', 'props', 'emits', 'model', 'constructor', '__init__', '__construct', 'index', 'main', 'render', 'setup', 'init', 'handler', 'config', 'options', 'data', 'type', 'name', 'value', 'id', 'run', 'test']);

export interface FileChanges {
  path: string;
  base?: FileSyntax;
  head?: FileSyntax;
  changes: DefinitionChange[];
}

/**
 * Turns a definition removed from one file and added to another into a move, when its name and
 * kind are found once on each side. Changes the entries in place.
 */
export function matchMovesBetweenFiles(files: FileChanges[]): void {
  const removed = new Map<string, Array<{ file: FileChanges; change: DefinitionChange; def: Definition }>>();
  const added = new Map<string, Array<{ file: FileChanges; change: DefinitionChange; def: Definition }>>();
  for (const file of files) {
    for (const change of file.changes) {
      const def = change.change === 'removed' ? file.base?.definitions[change.before!] : change.change === 'added' ? file.head?.definitions[change.after!] : undefined;
      // Members move with their class; only whole top-level definitions are matched, and those of a component's script.
      const syntax = change.change === 'removed' ? file.base : file.head;
      const topLevel = def?.parent === undefined || (def.parent === 0 && syntax?.definitions[0]?.kind === 'component');
      if (!def || !topLevel || def.name.length < 3 || GENERIC.has(def.name) || def.kind === 'key' || def.kind === 'rule' || def.kind === 'component') continue;
      const side = change.change === 'removed' ? removed : added;
      const key = `${FAMILY[def.kind]}\0${def.name}`;
      side.set(key, [...(side.get(key) ?? []), { file, change, def }]);
    }
  }
  for (const [key, gone] of removed) {
    const came = added.get(key);
    if (gone.length !== 1 || came?.length !== 1) continue;
    const from = gone[0]!;
    const to = came[0]!;
    if (from.file === to.file) continue;
    const change: ChangeKind = from.def.tokens === to.def.tokens ? 'moved' : 'moved-edited';
    from.change.change = change;
    from.change.otherPath = to.file.path;
    from.change.other = to.change.after!;
    to.change.change = change;
    to.change.otherPath = from.file.path;
    to.change.other = from.change.before!;
  }
}
