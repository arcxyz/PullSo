/**
 * Ties the syntax analysis to the tour: which hunks change which definitions (the tour's
 * symbols), and which hunks use a symbol another hunk changes. A use is followed through its
 * import when there is one; a match by name alone is kept, but marked as doubtful.
 */
import type { FileChange, Hunk, HunkScope, SymbolCall, SymbolUse, TourSymbol, UseKind } from '../types.ts';
import type { AnalysedFile } from './index.ts';
import type { FileSyntax, ImportBinding, Use } from './model.ts';

export interface SymbolLinks {
  symbols: TourSymbol[];
  uses: SymbolUse[];
  /** Calls between changed definitions, on any line of the caller. */
  calls: SymbolCall[];
  /** Per hunk: the symbols it changes, what its other changed lines are, and whether the parser stumbled on them. */
  hunks: Map<string, { symbols: string[]; scope?: HunkScope; uncertain?: boolean }>;
}

const KIND_ORDER: UseKind[] = ['inheritance', 'call', 'type', 'import', 'reference'];

/** Names that say nothing on their own: a match on them alone is not kept. */
const VAGUE = new Set([
  'get', 'set', 'add', 'run', 'map', 'key', 'value', 'data', 'type', 'name', 'item', 'items', 'list', 'init', 'load', 'save', 'test', 'main', 'index',
  'props', 'state', 'result', 'error', 'errors', 'options', 'config', 'default', 'handler', 'update', 'create', 'delete', 'remove', 'render', 'call',
  'apply', 'bind', 'then', 'catch', 'push', 'pop', 'has', 'size', 'length', 'id', 'url', 'path', 'text', 'label', 'title', 'children', 'parent',
  'self', 'this', 'cls', 'emit', 'emits', 'model', 'constructor', '__init__', '__construct', 'toString', 'valueOf', 'equals', 'format', 'parse',
  'start', 'stop', 'close', 'open', 'read', 'write', 'send', 'next', 'done', 'resolve', 'reject', 'filter', 'reduce', 'find', 'some', 'every', 'keys',
  'values', 'entries', 'join', 'split', 'replace', 'trim', 'slice', 'concat', 'includes', 'forEach', 'log', 'info', 'warn', 'debug', 'handle',
]);

const SELF = new Set(['this', 'self', 'cls', '$this', 'static', 'parent']);

interface Target {
  file: AnalysedFile;
  side: 'head' | 'base';
  index: number;
  doubtful: boolean;
}

/** Changed lines of a hunk, on each side. */
function hunkLines(hunk: Pick<Hunk, 'lines' | 'oldStart' | 'newStart'>) {
  const added: number[] = [];
  const removed: number[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const line of hunk.lines) {
    if (line[0] === '+') added.push(newLine++);
    else if (line[0] === '-') removed.push(oldLine++);
    else if (line[0] === ' ') {
      oldLine += 1;
      newLine += 1;
    }
  }
  return { added, removed };
}

/** For each line, the innermost definition around it (definitions come parents first). */
function innermost(syntax: FileSyntax | undefined): Int32Array {
  const last = syntax?.definitions.reduce((n, d) => Math.max(n, d.end), 0) ?? 0;
  const owner = new Int32Array(last + 2).fill(-1);
  syntax?.definitions.forEach((def, i) => owner.fill(i, def.start, def.end + 1));
  return owner;
}

const extensionless = (path: string) => path.replace(/\.(?:d\.ts|[cm]?[jt]sx?|svelte|vue|py|php|css)$/, '');

/** Resolves module specifiers to the changed files they name. */
class Modules {
  private readonly byStem = new Map<string, AnalysedFile[]>();
  private readonly files: AnalysedFile[];

  constructor(files: AnalysedFile[]) {
    this.files = files;
    for (const file of files) {
      const stem = extensionless(file.path);
      for (const key of [stem, stem.replace(/\/(?:index|__init__)$/, '')]) this.byStem.set(key, [...(this.byStem.get(key) ?? []), file]);
    }
  }

  /** The exact file for a path without its extension. */
  exact(stem: string): AnalysedFile | undefined {
    return this.byStem.get(extensionless(stem))?.[0] ?? this.byStem.get(stem)?.[0];
  }

  /** The one changed file whose path ends with `suffix` (without extension). */
  suffix(suffix: string): AnalysedFile | undefined {
    const clean = extensionless(suffix).replace(/^\/+/, '');
    const found = new Set<AnalysedFile>();
    for (const [stem, files] of this.byStem) if (stem === clean || stem.endsWith(`/${clean}`)) for (const f of files) found.add(f);
    return found.size === 1 ? [...found][0] : undefined;
  }

  /** The folder a relative or aliased specifier points into, for imports through an unchanged index file. */
  folder(from: string, source: string): string | undefined {
    if (source.startsWith('.')) return normalize(`${dirname(from)}/${source}`);
    return undefined;
  }

  under(folder: string): AnalysedFile[] {
    return this.files.filter((f) => f.path.startsWith(`${folder}/`));
  }

  resolve(from: AnalysedFile, source: string): AnalysedFile | undefined {
    const language = from.language;
    if (language === 'python') return this.python(from.path, source);
    if (language === 'php') return undefined;
    if (source.startsWith('.')) return this.exact(normalize(`${dirname(from.path)}/${source}`));
    if (source.startsWith('$lib/')) return this.suffix(`lib/${source.slice(5)}`);
    if (/^[@~#]\//.test(source)) return this.suffix(source.slice(2));
    // A workspace package: `@acme/ui/button` is a file ending in ui/button or ui/src/button.
    const bare = source.replace(/^@[^/]+\//, '');
    return this.suffix(bare) ?? this.suffix(bare.replace(/^([^/]+)\//, '$1/src/'));
  }

  private python(from: string, source: string): AnalysedFile | undefined {
    const dots = /^\.+/.exec(source)?.[0].length ?? 0;
    const rest = source.slice(dots).replaceAll('.', '/');
    if (dots) {
      let dir = dirname(from);
      for (let i = 1; i < dots; i += 1) dir = dirname(dir);
      return this.exact(rest ? `${dir}/${rest}` : dir);
    }
    return this.suffix(rest);
  }
}

const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/**
 * Builds the tour's symbols from the changed definitions, says which hunks change each one,
 * and finds which hunks use a symbol that another hunk changes.
 */
export function linkSymbols(files: readonly FileChange[], hunks: readonly Hunk[], analysed: ReadonlyMap<string, AnalysedFile>): SymbolLinks {
  const symbols: TourSymbol[] = [];
  /** The symbols each hunk changes; their ids are given once every symbol is known. */
  const perHunk = new Map<string, { found: TourSymbol[]; scope?: HunkScope; uncertain?: boolean }>();
  const fileByPath = new Map(files.map((f) => [f.path, f]));
  const hunksByFile = new Map<string, Hunk[]>();
  for (const hunk of hunks) hunksByFile.set(hunk.fileId, [...(hunksByFile.get(hunk.fileId) ?? []), hunk]);
  /** Symbol of each changed definition, by file path and side. */
  const symbolOf = new Map<string, { head: Map<number, TourSymbol>; base: Map<number, TourSymbol> }>();
  /** Hunk that holds each added line, by file path. */
  const hunkAt = new Map<string, Map<number, string>>();

  for (const file of files) {
    const analysis = analysed.get(file.path);
    if (!analysis) continue;
    const head = new Map<number, TourSymbol>();
    const base = new Map<number, TourSymbol>();
    const list: TourSymbol[] = [];
    symbolOf.set(file.path, { head, base });
    const ordered = [...analysis.changes].sort((a, b) => lineOf(analysis, a) - lineOf(analysis, b));
    for (const change of ordered) {
      const def = change.after !== undefined ? analysis.head!.definitions[change.after]! : analysis.base!.definitions[change.before!]!;
      const before = change.before !== undefined ? analysis.base!.definitions[change.before] : undefined;
      const after = change.after !== undefined ? analysis.head!.definitions[change.after] : undefined;
      const showSignatures = def.exported || change.change === 'declaration' || change.change === 'moved-edited';
      const other = change.otherPath ? fileByPath.get(change.otherPath)?.id : undefined;
      const symbol: TourSymbol = {
        id: '',
        name: def.name,
        qname: def.qname,
        kind: def.kind,
        fileId: file.id,
        change: change.change,
        exported: def.exported,
        line: def.nameLine,
        hunkIds: [],
        ...(showSignatures && before && def.kind !== 'key' && def.kind !== 'rule' ? { before: before.signature } : {}),
        ...(showSignatures && after && def.kind !== 'key' && def.kind !== 'rule' ? { after: after.signature } : {}),
        ...(other && change.after !== undefined ? { movedFrom: other } : {}),
        ...(other && change.after === undefined ? { movedTo: other } : {}),
        ...(change.edits ? { edits: change.edits } : {}),
      };
      if (change.after !== undefined) head.set(change.after, symbol);
      if (change.before !== undefined) base.set(change.before, symbol);
      list.push(symbol);
    }

    const ownerHead = innermost(analysis.head);
    const ownerBase = innermost(analysis.base);
    const changedOf = (side: 'head' | 'base', line: number): TourSymbol | undefined => {
      const syntax = side === 'head' ? analysis.head : analysis.base;
      const map = side === 'head' ? head : base;
      let index = (side === 'head' ? ownerHead : ownerBase)[line] ?? -1;
      while (index >= 0) {
        const symbol = map.get(index);
        if (symbol) return symbol;
        index = syntax!.definitions[index]!.parent ?? -1;
      }
      return undefined;
    };
    const importLine = (side: 'head' | 'base', line: number) => (side === 'head' ? analysis.head : analysis.base)?.imports.some((b) => line >= b.line && line <= b.end) ?? false;
    const lineText = new Map<string, string>();
    const at = new Map<number, string>();
    hunkAt.set(file.path, at);

    for (const hunk of hunksByFile.get(file.id) ?? []) {
      const { added, removed } = hunkLines(hunk);
      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      for (const line of hunk.lines) {
        if (line[0] === '+') lineText.set(`h${newLine++}`, line.slice(1));
        else if (line[0] === '-') lineText.set(`b${oldLine++}`, line.slice(1));
        else if (line[0] === ' ') {
          oldLine += 1;
          newLine += 1;
        }
      }
      for (const line of added) at.set(line, hunk.id);
      const found: TourSymbol[] = [];
      let imports = false;
      let topLevel = false;
      const visit = (side: 'head' | 'base', line: number) => {
        const symbol = changedOf(side, line);
        if (symbol) {
          if (!found.includes(symbol)) found.push(symbol);
          if (!symbol.hunkIds.includes(hunk.id)) symbol.hunkIds.push(hunk.id);
        } else if ((lineText.get(`${side[0]}${line}`) ?? '').trim() === '') {
          // A blank line between definitions belongs to none of them.
        } else if (importLine(side, line)) imports = true;
        else topLevel = true;
      };
      for (const line of added) visit('head', line);
      for (const line of removed) visit('base', line);
      const unread = (errors: Array<[number, number]> | undefined, lines: number[]) => !!errors?.length && lines.some((l) => errors.some(([a, b]) => l >= a && l <= b));
      const uncertain = unread(analysis.head?.errors, added) || unread(analysis.base?.errors, removed);
      perHunk.set(hunk.id, { found, ...(topLevel ? { scope: 'top-level' as const } : imports ? { scope: 'imports' as const } : {}), ...(uncertain ? { uncertain } : {}) });
    }

    // A symbol whose lines fall in no hunk (a change only in its leading comment's spacing) is left out.
    symbols.push(...list.filter((symbol) => symbol.hunkIds.length));
  }

  // Ids in tour order: by file, then by line.
  symbols.forEach((symbol, i) => (symbol.id = `S${i + 1}`));
  for (const [path, maps] of symbolOf) {
    const analysis = analysed.get(path)!;
    for (const [side, map] of [['head', maps.head], ['base', maps.base]] as const) {
      for (const [index, symbol] of map) {
        let parent = (side === 'head' ? analysis.head : analysis.base)!.definitions[index]!.parent;
        while (parent !== undefined) {
          const found = map.get(parent);
          if (found?.id) {
            symbol.parent = found.id;
            break;
          }
          parent = (side === 'head' ? analysis.head : analysis.base)!.definitions[parent]!.parent;
        }
      }
    }
  }
  const hunkSymbols: SymbolLinks['hunks'] = new Map();
  for (const [id, { found, scope, uncertain }] of perHunk) {
    hunkSymbols.set(id, { symbols: found.filter((s) => s.id).map((s) => s.id), ...(scope ? { scope } : {}), ...(uncertain ? { uncertain } : {}) });
  }

  const { uses, calls } = findUses([...analysed.values()], symbolOf, hunkAt, symbols);
  return { symbols, uses, calls, hunks: hunkSymbols };
}

function lineOf(analysis: AnalysedFile, change: { after?: number; before?: number }): number {
  if (change.after !== undefined) return analysis.head!.definitions[change.after]!.start;
  return analysis.base!.definitions[change.before!]!.start;
}

/** Uses that run code: a call, or a function passed on to be called later. */
const CALL_KINDS: ReadonlySet<UseKind> = new Set(['call', 'reference']);

/**
 * Every use on an added line that resolves to a symbol another hunk changes, and every call
 * from inside a changed definition to another, on any line of the head.
 */
function findUses(
  files: AnalysedFile[],
  symbolOf: Map<string, { head: Map<number, TourSymbol>; base: Map<number, TourSymbol> }>,
  hunkAt: Map<string, Map<number, string>>,
  symbols: TourSymbol[],
): { uses: SymbolUse[]; calls: SymbolCall[] } {
  const modules = new Modules(files);
  const phpClasses = new Map<string, { file: AnalysedFile; index: number }>();
  const byName = new Map<string, Array<{ file: AnalysedFile; side: 'head' | 'base'; index: number }>>();
  for (const file of files) {
    const maps = symbolOf.get(file.path);
    for (const [side, syntax] of [['head', file.head], ['base', file.base]] as const) {
      syntax?.definitions.forEach((def, index) => {
        if (side === 'head' && file.language === 'php' && def.parent === undefined) phpClasses.set(`${syntax.namespace ? `${syntax.namespace}\\` : ''}${def.name}`, { file, index });
        const symbol = maps?.[side].get(index);
        if (!symbol?.id) return;
        // A removed definition can still be used by name: the head side is enough for the rest.
        if (side === 'base' && symbol.change !== 'removed') return;
        byName.set(def.name, [...(byName.get(def.name) ?? []), { file, side, index }]);
      });
    }
  }

  const symbolAt = (target: Target): TourSymbol | undefined => {
    const map = symbolOf.get(target.file.path)?.[target.side];
    let symbol = map?.get(target.index);
    // Importing a component whose props changed but not its template uses the props.
    const def = (target.side === 'head' ? target.file.head : target.file.base)!.definitions[target.index]!;
    if (!symbol && def.kind === 'component' && def.parent === undefined) {
      const props = (target.side === 'head' ? target.file.head : target.file.base)!.definitions.findIndex((d) => d.kind === 'props' && d.name === 'props');
      if (props >= 0) symbol = map?.get(props);
    }
    return symbol?.id ? symbol : undefined;
  };

  const found = new Map<string, { kinds: Set<UseKind>; doubtful: boolean; symbol: TourSymbol; hunkId: string; by?: string }>();
  const calls = new Map<string, { from: string; to: string; kinds: Set<UseKind>; edited: boolean; doubtful: boolean }>();
  /** The names each changed definition calls or passes on, on each side, and whether a changed line does. */
  const named = { head: new Map<string, Map<string, boolean>>(), base: new Map<string, Map<string, boolean>>() };
  const byId = new Map(symbols.map((s) => [s.id, s]));
  for (const file of files) {
    for (const side of ['head', 'base'] as const) {
      const syntax = file[side];
      if (!syntax) continue;
      const owner = innermost(syntax);
      const changed = symbolOf.get(file.path)?.[side];
      const lines = side === 'head' ? file.lines.added : file.lines.removed;
      /** The innermost changed definition around a line. */
      const enclosing = (line: number) => {
        let index = owner[line] ?? -1;
        while (index >= 0) {
          const symbol = changed?.get(index);
          if (symbol?.id) return symbol.id;
          index = syntax.definitions[index]!.parent ?? -1;
        }
        return undefined;
      };
      const at = side === 'head' ? hunkAt.get(file.path) : undefined;
      for (const use of syntax.uses) {
        const by = enclosing(use.line);
        const calling = by !== undefined && CALL_KINDS.has(use.kind);
        if (calling) {
          const names = named[side].get(by) ?? new Map<string, boolean>();
          names.set(use.name, (names.get(use.name) ?? false) || lines.has(use.line));
          named[side].set(by, names);
        }
        if (side === 'base') continue;
        const hunkId = at?.get(use.line);
        if (!hunkId && !calling) continue;
        for (const target of resolve(use, file, syntax, modules, phpClasses, byName)) {
          const symbol = symbolAt(target);
          if (!symbol) continue;
          if (calling && symbol.id !== by) {
            const key = `${by}>${symbol.id}`;
            const call = calls.get(key) ?? { from: by, to: symbol.id, kinds: new Set<UseKind>(), edited: false, doubtful: true };
            call.kinds.add(use.kind);
            call.edited ||= hunkId !== undefined;
            call.doubtful &&= target.doubtful;
            calls.set(key, call);
          }
          if (!hunkId || symbol.hunkIds.includes(hunkId)) continue;
          const key = `${hunkId}\0${symbol.id}`;
          const entry = found.get(key) ?? { kinds: new Set<UseKind>(), doubtful: true, symbol, hunkId, ...(by ? { by } : {}) };
          entry.kinds.add(use.kind);
          entry.doubtful &&= target.doubtful;
          found.set(key, entry);
        }
      }
    }
  }
  const order = new Map(symbols.map((s, i) => [s.id, i]));
  const uses = [...found.values()]
    .map(({ kinds, doubtful, symbol, hunkId, by }) => ({
      symbol: symbol.id,
      hunkId,
      kinds: KIND_ORDER.filter((k) => kinds.has(k)),
      ...(doubtful ? { doubtful: true } : {}),
      ...(by ? { by } : {}),
    }))
    .sort((a, b) => Number(a.hunkId.slice(1)) - Number(b.hunkId.slice(1)) || order.get(a.symbol)! - order.get(b.symbol)!);

  // A call the head makes was there before when its caller already used that name. One the
  // base makes and the head does not is one the PR removes: by name, when one changed
  // definition (in the caller's file first) has it.
  const callList: SymbolCall[] = [...calls.values()].map(({ from, to, kinds, edited, doubtful }) => {
    const before = named.base.get(from)?.get(byId.get(to)!.name);
    return {
      from,
      to,
      kinds: KIND_ORDER.filter((k) => kinds.has(k)),
      side: before === undefined ? 'head' : 'both',
      ...(edited || before ? { edited: true } : {}),
      ...(doubtful ? { doubtful: true } : {}),
    };
  });
  for (const [from, names] of named.base) {
    const caller = byId.get(from)!;
    for (const name of names.keys()) {
      if (VAGUE.has(name) || named.head.get(from)?.has(name)) continue;
      const fits = symbols.filter((s) => s.id && s.name === name && s.id !== from);
      const near = fits.filter((s) => s.fileId === caller.fileId);
      const pick = near.length ? near : fits;
      if (pick.length !== 1 || calls.has(`${from}>${pick[0]!.id}`)) continue;
      callList.push({ from, to: pick[0]!.id, kinds: ['call'], side: 'base', edited: true, doubtful: true });
    }
  }
  callList.sort((a, b) => order.get(a.from)! - order.get(b.from)! || order.get(a.to)! - order.get(b.to)!);
  return { uses, calls: callList };
}

function topLevel(syntax: FileSyntax | undefined, name: string): number {
  return syntax?.definitions.findIndex((d) => d.parent === undefined && d.name === name) ?? -1;
}

/** Follows a name exported by `file` through its re-exports, up to three files away. */
function exported(file: AnalysedFile, name: string, modules: Modules, hops = 0): Target | undefined {
  const head = file.head;
  const wanted = name === 'default' ? (head?.defaultExport ?? (file.language === 'svelte' || file.language === 'vue' ? head?.definitions[0]?.name : undefined)) : name;
  if (wanted) {
    let index = topLevel(head, wanted);
    // Components: the file's definition is the default export.
    if (index < 0 && name === 'default' && head?.definitions[0]?.kind === 'component') index = 0;
    if (index >= 0) return { file, side: 'head', index, doubtful: false };
    const removed = topLevel(file.base, wanted);
    if (removed >= 0 && !head?.definitions.some((d) => d.name === wanted)) return { file, side: 'base', index: removed, doubtful: false };
  }
  if (hops >= 3 || !head) return undefined;
  for (const binding of head.imports) {
    if (!binding.reexport || (binding.local !== name && binding.local !== '*')) continue;
    const next = modules.resolve(file, binding.source);
    const target = next && exported(next, binding.local === '*' ? name : binding.imported, modules, hops + 1);
    if (target) return target;
  }
  return undefined;
}

/** The definitions a use may point at, most certain first. */
function resolve(
  use: Use,
  file: AnalysedFile,
  head: FileSyntax,
  modules: Modules,
  phpClasses: Map<string, { file: AnalysedFile; index: number }>,
  byName: Map<string, Array<{ file: AnalysedFile; side: 'head' | 'base'; index: number }>>,
): Target[] {
  // CSS custom properties are global: every changed definition of the name counts.
  if (use.name.startsWith('--')) {
    return (byName.get(use.name) ?? []).map((t) => ({ ...t, doubtful: false }));
  }

  // Through an import: `import { a as b }`, `import * as ns` with `ns.a`, PHP `use`, Python `from`.
  const binding = importFor(use, head.imports);
  if (binding) {
    if (file.language === 'php') {
      const hit = phpClasses.get(binding.source);
      return hit ? [{ file: hit.file, side: 'head', index: hit.index, doubtful: false }] : [];
    }
    const name = binding.imported === '*' ? (use.owner === binding.local ? use.name : undefined) : binding.imported;
    if (!name || !binding.local) return [];
    const module = modules.resolve(file, binding.source);
    if (module) {
      const target = exported(module, name, modules);
      return target ? [target] : [];
    }
    // `./components` through an unchanged index file: an exported definition of that name in the folder.
    const folder = modules.folder(file.path, binding.source);
    if (folder && name !== 'default') {
      const hits = modules.under(folder).flatMap((f) => {
        const index = topLevel(f.head, name);
        return index >= 0 && f.head!.definitions[index]!.exported ? [{ file: f, side: 'head' as const, index, doubtful: false }] : [];
      });
      if (hits.length === 1) return hits;
    }
    return [];
  }

  // `this.total()`, `self.total`, `$this->total()`: a member of the class around the use.
  if (use.owner && SELF.has(use.owner)) {
    const cls = head.definitions.findIndex((d) => d.kind === 'class' && d.start <= use.line && d.end >= use.line && !head.definitions.some((inner) => inner.kind === 'class' && inner !== d && inner.start > d.start && inner.end < d.end && inner.start <= use.line && inner.end >= use.line));
    if (cls >= 0) {
      const index = head.definitions.findIndex((d) => d.parent === cls && d.name === use.name);
      if (index >= 0) return [{ file, side: 'head', index, doubtful: false }];
    }
    return [];
  }

  // A definition of the same file.
  if (!use.owner) {
    const local = topLevel(head, use.name);
    if (local >= 0) return [{ file, side: 'head', index: local, doubtful: false }];
    if (file.language === 'php' && head.namespace) {
      const hit = phpClasses.get(`${head.namespace}\\${use.name}`);
      if (hit) return [{ file: hit.file, side: 'head', index: hit.index, doubtful: false }];
    }
  }

  // By name alone: only a distinctive name found once among the changed definitions.
  if (use.name.length < 4 || VAGUE.has(use.name) || use.kind === 'import') return [];
  const candidates = (byName.get(use.name) ?? []).filter((c) => {
    const def = (c.side === 'head' ? c.file.head : c.file.base)!.definitions[c.index]!;
    // A method call on some object matches a method; reading `x.name` is too common a pattern to match a field.
    return use.owner ? def.parent !== undefined && def.kind === 'method' && use.kind === 'call' : def.parent === undefined && (def.exported || c.file === file);
  });
  if (candidates.length !== 1) return [];
  return [{ ...candidates[0]!, doubtful: true }];
}

function importFor(use: Use, imports: ImportBinding[]): ImportBinding | undefined {
  if (use.kind === 'import') return imports.find((b) => use.line >= b.line && use.line <= b.end && (b.imported === use.name || b.local === use.name) && !b.reexport);
  if (use.owner) return imports.find((b) => b.imported === '*' && b.local === use.owner);
  return imports.find((b) => b.local === use.name && !b.reexport);
}
