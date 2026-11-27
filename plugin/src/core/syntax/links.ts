/**
 * Ties the syntax analysis to the tour: which hunks change which definitions (the tour's
 * symbols), and which hunks use a symbol another hunk changes. A use is followed through its
 * import when there is one; a match by name alone is kept, but marked as doubtful.
 */
import type { FileChange, Hunk, HunkScope, SymbolCall, SymbolUse, SyntaxLanguage, TourSymbol, UseKind } from '../types.ts';
import type { AnalysedFile } from './index.ts';
import type { Definition, FileSyntax, ImportBinding, SymbolKind, Use } from './model.ts';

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
  // Container and object methods of the standard libraries of C++, Rust, Go, Java, C# and Ruby.
  'empty', 'back', 'front', 'clear', 'insert', 'erase', 'push_back', 'emplace_back', 'reserve', 'resize', 'count', 'swap', 'c_str', 'reset', 'release',
  'lock', 'unlock', 'wait', 'clone', 'unwrap', 'expect', 'iter', 'into_iter', 'iter_mut', 'collect', 'is_empty', 'as_ref', 'as_mut', 'as_str', 'to_string',
  'to_owned', 'into', 'from', 'with_capacity', 'contains', 'is_some', 'is_none', 'extend', 'borrow', 'borrow_mut', 'hashCode', 'getName', 'getValue',
  'isEmpty', 'build', 'builder', 'stream', 'each', 'to_s', 'to_h', 'to_a', 'present?', 'blank?', 'empty?', 'initialize', 'String', 'Error', 'Close',
  'Read', 'Write', 'Reset', 'ToString', 'Equals', 'GetHashCode', 'Dispose', 'Contains', 'Count', 'Select', 'Where', 'First', 'ToList', 'ToArray', 'Clear',
  'Remove', 'Insert', 'Invoke', 'Execute', 'Start', 'Stop', 'Update', 'Create', 'Delete', 'Name', 'Value', 'Type', 'Data', 'Item', 'Items', 'Load', 'Save',
  'Init', 'Open', 'Main', 'Parse', 'Format', 'Handle', 'Apply', 'Send', 'Next', 'Find', 'Filter', 'Join', 'Split', 'Replace', 'Trim',
]);

const SELF = new Set(['this', 'self', 'cls', '$this', 'static', 'parent', 'Self']);

/** Definitions whose members `this.x` and `self.x` name. */
const CLASSLIKE: ReadonlySet<SymbolKind> = new Set(['class', 'struct', 'interface', 'trait', 'enum', 'impl', 'module']);

/** Languages where a bare name inside a class may be one of its members, without `this.`. */
const IMPLICIT_SELF: ReadonlySet<SyntaxLanguage> = new Set(['java', 'csharp', 'cpp', 'ruby']);

/** Languages read before Go, Rust, Java, C#, Ruby, C++ and PowerShell: their imports name files by stem. */
const STEMMED: ReadonlySet<SyntaxLanguage> = new Set(['typescript', 'tsx', 'javascript', 'svelte', 'vue', 'python', 'php', 'css', 'json', 'bash']);

/** Languages that can use each other's definitions by name: a TypeScript call never runs a Go function. */
const family = (language: SyntaxLanguage) => (language === 'typescript' || language === 'tsx' || language === 'javascript' || language === 'svelte' || language === 'vue' ? 'script' : language);

/** PowerShell names are not case-sensitive. */
const nameKey = (language: SyntaxLanguage, name: string) => (language === 'powershell' ? name.toLowerCase() : name);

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
  private readonly byPath = new Map<string, AnalysedFile>();
  /** Rust modules by path: `src/shop` for src/shop.rs and src/shop/mod.rs. */
  private readonly rustStems = new Map<string, AnalysedFile[]>();
  /** The `src` folder of each Rust crate. */
  private readonly crates = new Set<string>();
  /** Go packages: the files of each folder. */
  private readonly goDirs = new Map<string, AnalysedFile[]>();
  private readonly goImports = new Map<string, AnalysedFile[]>();
  private readonly files: AnalysedFile[];

  constructor(files: AnalysedFile[]) {
    this.files = files;
    for (const file of files) {
      this.byPath.set(file.path, file);
      if (file.language === 'rust') {
        const stem = file.path.replace(/\.rs$/, '').replace(/\/mod$/, '');
        this.rustStems.set(stem, [...(this.rustStems.get(stem) ?? []), file]);
        this.crates.add(crateRoot(file.path));
      } else if (file.language === 'go') {
        const dir = dirname(file.path);
        this.goDirs.set(dir, [...(this.goDirs.get(dir) ?? []), file]);
      }
      if (!STEMMED.has(file.language)) continue;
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

  /** The other changed files in the folder of `path`. */
  beside(path: string): AnalysedFile[] {
    return this.files.filter((f) => f.path !== path && dirname(f.path) === dirname(path));
  }

  /** What each file exports under a name, for `exported`. */
  readonly exports = new Map<AnalysedFile, Map<string, Target | undefined>>();
  /** Resolved specifiers by file and specifier: a PR reads the same imports for many uses. */
  private readonly resolved = new Map<string, AnalysedFile | undefined>();

  resolve(from: AnalysedFile, source: string): AnalysedFile | undefined {
    const key = `${from.path}\0${source}`;
    if (this.resolved.has(key)) return this.resolved.get(key);
    const file = this.resolveOnce(from, source);
    this.resolved.set(key, file);
    return file;
  }

  private resolveOnce(from: AnalysedFile, source: string): AnalysedFile | undefined {
    const language = from.language;
    if (language === 'python') return this.python(from.path, source);
    if (language === 'rust') return this.rust(from.path, source);
    if (!STEMMED.has(language) || language === 'php') return undefined;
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

  /**
   * The file of a Rust module path: `crate::shop` from the crate's `src`, `self::` and `super::`
   * from the file's own module, and a bare path from either. The last part may be an item of
   * the module before it (`crate::shop::Cart`).
   */
  private rust(from: string, source: string): AnalysedFile | undefined {
    const parts = source.split('::').filter(Boolean);
    if (!parts.length) return undefined;
    const dir = dirname(from);
    const base = from.slice(dir ? dir.length + 1 : 0).replace(/\.rs$/, '');
    // The folder of the file's own submodules.
    const own = /^(?:mod|lib|main)$/.test(base) ? dir : [dir, base].filter(Boolean).join('/');
    const crate = crateRoot(from);
    if (parts[0] === 'crate') return this.rustModule(crate, parts.slice(1));
    if (parts[0] === 'self') return this.rustModule(own, parts.slice(1));
    if (parts[0] === 'super') {
      let at = own;
      let i = 0;
      while (parts[i] === 'super') {
        at = dirname(at);
        i += 1;
      }
      return this.rustModule(at, parts.slice(i));
    }
    const near = this.rustModule(own, parts) ?? this.rustModule(crate, parts);
    if (near) return near;
    // Another crate of the workspace: `shop_core::cart` is cart.rs in the crate folder shop_core or shop-core.
    const [first, ...rest] = parts;
    for (const root of this.crates) {
      if (root.split('/').at(-2)?.replaceAll('-', '_') !== first) continue;
      const hit = this.rustModule(root, rest);
      if (hit) return hit;
    }
    return undefined;
  }

  private rustModule(at: string, rest: string[]): AnalysedFile | undefined {
    for (let n = rest.length; n >= Math.max(0, rest.length - 1); n -= 1) {
      if (n === 0) {
        const root = this.byPath.get(`${at ? `${at}/` : ''}lib.rs`) ?? this.byPath.get(`${at ? `${at}/` : ''}main.rs`) ?? this.rustStems.get(at)?.[0];
        if (root) return root;
        continue;
      }
      const hit = this.rustStems.get([at, ...rest.slice(0, n)].filter(Boolean).join('/'))?.[0];
      if (hit) return hit;
    }
    return undefined;
  }

  /** The Go package an import path names: the changed folder its path ends with, the longest one. */
  goPackage(importPath: string): AnalysedFile[] {
    const known = this.goImports.get(importPath);
    if (known) return known;
    let best: string | undefined;
    for (const dir of this.goDirs.keys()) {
      if (dir && (importPath === dir || importPath.endsWith(`/${dir}`)) && (best === undefined || dir.length > best.length)) best = dir;
    }
    const files = best === undefined ? [] : this.goDirs.get(best)!;
    this.goImports.set(importPath, files);
    return files;
  }

  /** The other files of a Go file's package. */
  goSiblings(file: AnalysedFile): AnalysedFile[] {
    return this.goDirs.get(dirname(file.path)) ?? [];
  }

  /**
   * The file an `#include`, `require` or dot-sourcing brings in: by its path from the file,
   * else the one file of that language whose path ends with it.
   */
  wholeFile(from: AnalysedFile, source: string): AnalysedFile | undefined {
    const key = `${from.path}\0#${source}`;
    if (this.resolved.has(key)) return this.resolved.get(key);
    let file = this.wholeFileOnce(from, source);
    // An unchanged header stands for its source file: `#include "list.h"` and a changed list.c.
    if (!file && from.language === 'cpp' && /\.(?:h|hh|hpp|hxx)$/i.test(source)) {
      for (const extension of ['.c', '.cc', '.cpp', '.cxx']) {
        file = this.wholeFileOnce(from, source.replace(/\.\w+$/, extension));
        if (file) break;
      }
    }
    this.resolved.set(key, file);
    return file;
  }

  private wholeFileOnce(from: AnalysedFile, source: string): AnalysedFile | undefined {
    const extensions = from.language === 'ruby' ? ['.rb', ''] : from.language === 'powershell' ? ['', '.ps1', '.psm1'] : [''];
    const named = source.replace(/^\.\//, '');
    for (const ext of extensions) {
      const near = this.byPath.get(normalize(`${dirname(from.path)}/${source}${ext}`));
      if (near?.language === from.language) return near;
    }
    if (source.startsWith('.')) return undefined;
    const found = new Set<AnalysedFile>();
    for (const file of this.files) {
      if (file.language !== from.language || file === from) continue;
      for (const ext of extensions) if (file.path === `${named}${ext}` || file.path.endsWith(`/${named}${ext}`)) found.add(file);
      // `Import-Module Shop` loads Shop/Shop.psm1.
      if (from.language === 'powershell' && file.path.endsWith(`${named}/${named.split('/').pop()}.psm1`)) found.add(file);
    }
    return found.size === 1 ? [...found][0] : undefined;
  }
}

/** The folder a Rust file's crate starts in: the `src` above it. */
function crateRoot(path: string): string {
  const at = path.lastIndexOf('/src/');
  if (at >= 0) return path.slice(0, at + 4);
  return path.startsWith('src/') ? 'src' : dirname(path);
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
  const resolver = new Resolver(files, symbolOf);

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
        for (const target of resolver.resolve(use, file, syntax)) {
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

/** The first top-level definition of each name in a file, as found by topLevel; PowerShell's in lower case. */
const topLevelNames = new WeakMap<FileSyntax, Map<string, number>>();

/** A top-level definition of that name: not a method, even one declared outside its type (Go, C++). */
function topLevel(syntax: FileSyntax | undefined, name: string, language?: SyntaxLanguage): number {
  if (!syntax) return -1;
  let names = topLevelNames.get(syntax);
  if (!names) {
    names = new Map();
    for (const [index, d] of syntax.definitions.entries()) {
      if (d.parent !== undefined || d.kind === 'method') continue;
      if (!names.has(d.name)) names.set(d.name, index);
      const lower = `\0${d.name.toLowerCase()}`;
      if (!names.has(lower)) names.set(lower, index);
    }
    topLevelNames.set(syntax, names);
  }
  return names.get(language === 'powershell' ? `\0${name.toLowerCase()}` : name) ?? -1;
}

/** Follows a name exported by `file` through its re-exports, up to three files away. */
function exported(file: AnalysedFile, name: string, modules: Modules, hops = 0): Target | undefined {
  // Crates and packages re-export whole modules from many files: each answer is worked out once.
  let known = modules.exports.get(file);
  if (!known) modules.exports.set(file, (known = new Map()));
  const key = `${hops}\0${name}`;
  if (known.has(key)) return known.get(key);
  const target = exportedOnce(file, name, modules, hops);
  known.set(key, target);
  return target;
}

function exportedOnce(file: AnalysedFile, name: string, modules: Modules, hops: number): Target | undefined {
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

type Candidate = Omit<Target, 'doubtful'>;

/** More definitions than this under one full name, and the name says too little to link. */
const MAX_SAME_NAME = 3;

/** Finds the definitions a use may point at, through imports, packages, namespaces and classes. */
class Resolver {
  readonly modules: Modules;
  private readonly phpClasses = new Map<string, { file: AnalysedFile; index: number }>();
  /** Changed definitions by name, for a match by name alone. */
  private readonly byName = new Map<string, Candidate[]>();
  /** Every definition by its full name (namespace or package first), for the languages that have one. */
  private readonly byFullName = new Map<string, Candidate[]>();

  constructor(files: AnalysedFile[], symbolOf: Map<string, { head: Map<number, TourSymbol>; base: Map<number, TourSymbol> }>) {
    this.modules = new Modules(files);
    const push = <T>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...(map.get(key) ?? []), value]);
    for (const file of files) {
      const maps = symbolOf.get(file.path);
      for (const [side, syntax] of [['head', file.head], ['base', file.base]] as const) {
        syntax?.definitions.forEach((def, index) => {
          if (side === 'head' && file.language === 'php' && def.parent === undefined) this.phpClasses.set(`${syntax.namespace ? `${syntax.namespace}\\` : ''}${def.name}`, { file, index });
          const symbol = maps?.[side].get(index);
          // A removed definition can still be used by name: the head side is enough for the rest.
          const removed = side === 'base' && symbol?.id && symbol.change === 'removed';
          if (side === 'head' || removed) {
            const key = fullName(file, syntax, def.qname);
            if (key) push(this.byFullName, key, { file, side, index });
          }
          if (!symbol?.id || (side === 'base' && !removed)) return;
          push(this.byName, `${family(file.language)}\0${nameKey(file.language, def.name)}`, { file, side, index });
        });
      }
    }
  }

  /** Definitions under a key from fullName or absoluteName, unless too many share it. */
  private named(key: string | undefined, doubtful = false): Target[] {
    const hits = key ? (this.byFullName.get(key) ?? []) : [];
    return hits.length <= MAX_SAME_NAME ? hits.map((hit) => ({ ...hit, doubtful })) : [];
  }

  /** The definitions a use may point at, most certain first. */
  resolve(use: Use, file: AnalysedFile, head: FileSyntax, depth = 0): Target[] {
    const targets = this.find(use, file, head, depth);
    if (file.language !== 'cpp' || depth > 0) return targets;
    // A function declared in a header and defined in a source file is one: either may be the one that changed.
    const out = [...targets];
    for (const target of targets) {
      const syntax = (target.side === 'head' ? target.file.head : target.file.base)!;
      for (const hit of this.named(fullName(target.file, syntax, syntax.definitions[target.index]!.qname), target.doubtful)) {
        if (!out.some((t) => t.file === hit.file && t.index === hit.index && t.side === hit.side)) out.push(hit);
      }
    }
    return out;
  }

  private find(use: Use, file: AnalysedFile, head: FileSyntax, depth: number): Target[] {
    if (file.language === 'hcl') return this.terraform(use, file, head);

    // CSS custom properties are global: every changed definition of the name counts.
    if (use.name.startsWith('--')) {
      return (this.byName.get(`${family(file.language)}\0${use.name}`) ?? []).map((t) => ({ ...t, doubtful: false }));
    }

    // Through an import: `import { a as b }`, `import * as ns` with `ns.a`, PHP `use`, Python `from`, Java `import`, Go packages.
    const binding = importFor(use, head.imports);
    if (binding) return this.throughImport(use, file, binding);

    if (file.language === 'go' && use.owner) {
      const hits = this.goQualified(use, file, head);
      if (hits) return hits;
    }
    if (file.language === 'rust' && use.owner) {
      const hits = this.rustPath(use, file, head);
      if (hits) return hits;
    }

    // `this.total()`, `self.total`, `$this->total()`: a member of the class around the use.
    if (use.owner && SELF.has(use.owner)) return this.self(use, file, head);

    if (use.owner) {
      // `Cart.create()`, `Store::new()`, `Shop::Cart`: a member of the type or module the owner names.
      if (depth < 2) {
        const members = this.ofOwner(use, file, head, depth);
        if (members.length) return members;
      }
    } else {
      const near = this.unqualified(use, file, head);
      if (near.length) return near;
    }

    // By name alone: only a distinctive name found once among the changed definitions.
    if (use.name.length < 4 || VAGUE.has(use.name) || use.kind === 'import') return [];
    const candidates = (this.byName.get(`${family(file.language)}\0${nameKey(file.language, use.name)}`) ?? []).filter((c) => {
      const def = (c.side === 'head' ? c.file.head : c.file.base)!.definitions[c.index]!;
      // A method call on some object matches a method; reading `x.name` is too common a pattern to match a field.
      if (use.owner) return def.kind === 'method' && use.kind === 'call';
      // A bare call inside a class may be a method it inherits.
      return (def.parent === undefined && def.kind !== 'method' && (def.exported || c.file === file)) || (IMPLICIT_SELF.has(file.language) && use.kind === 'call' && def.kind === 'method');
    });
    if (candidates.length !== 1) return [];
    // PowerShell finds a command by its name alone, wherever it was loaded from: `Get-DbaDatabase`.
    const command = file.language === 'powershell' && use.kind === 'call' && !use.owner && use.name.includes('-');
    return [{ ...candidates[0]!, doubtful: !command }];
  }

  /**
   * A Terraform module is the files of one folder: `var.region` and `aws_vpc.main` name blocks of
   * that folder, and `module.vpc` gives the folder of the module's `source` for the variables its
   * arguments set and the outputs read from it. A `.tfvars` file may sit in another folder than
   * the variables it sets: there a match by name is kept when only one changed variable has it.
   */
  private terraform(use: Use, file: AnalysedFile, head: FileSyntax): Target[] {
    let folder: string | undefined = dirname(file.path);
    if (use.owner) {
      // The module block may be in another file of the folder than the use.
      const blocks = [head, ...this.modules.beside(file.path).map((f) => f.head ?? f.base)];
      const binding = blocks.flatMap((s) => s?.imports ?? []).find((b) => b.local === use.owner);
      folder = binding && this.modules.folder(file.path, binding.source);
      if (folder === undefined) return [];
    }
    const named = this.byName.get(`hcl\0${use.name}`) ?? [];
    const near = named.filter((c) => dirname(c.file.path) === folder);
    if (near.length) return near.map((c) => ({ ...c, doubtful: false }));
    if (!use.owner && file.path.endsWith('.tfvars') && named.length === 1) return [{ ...named[0]!, doubtful: true }];
    return [];
  }

  private throughImport(use: Use, file: AnalysedFile, binding: ImportBinding): Target[] {
    const { modules } = this;
    if (file.language === 'php') {
      const hit = this.phpClasses.get(binding.source);
      return hit ? [{ file: hit.file, side: 'head', index: hit.index, doubtful: false }] : [];
    }
    // `import a.b.Cart;`, `import static a.b.Money.round;`, `using M = A.B.Money;`: the full name.
    if (file.language === 'java' || file.language === 'csharp') return this.named(absoluteName(file.language, binding.source.replace(/^global::/, '')));
    if (file.language === 'go') {
      if (use.owner !== binding.local) return [];
      return this.inGoPackage(modules.goPackage(binding.source), use.name);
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

  /** A top-level definition of `name` in the files of a Go package. */
  private inGoPackage(files: AnalysedFile[], name: string): Target[] {
    return files.flatMap((f): Target[] => {
      const index = topLevel(f.head, name);
      if (index >= 0) return [{ file: f, side: 'head', index, doubtful: false }];
      const removed = topLevel(f.base, name);
      return removed >= 0 ? [{ file: f, side: 'base', index: removed, doubtful: false }] : [];
    });
  }

  /** `yaml.Marshal` when the package `gopkg.in/yaml.v3` declares itself `yaml`: by the package names the files declare. */
  private goQualified(use: Use, file: AnalysedFile, head: FileSyntax): Target[] | undefined {
    for (const binding of head.imports) {
      if (binding.local === '' || binding.local === '*') continue;
      const files = this.modules.goPackage(binding.source);
      if (files.some((f) => (f.head ?? f.base)?.namespace === use.owner)) return this.inGoPackage(files, use.name);
    }
    return undefined;
  }

  /** `store::helper()`, `crate::shop::helper()`, `fmt::Display`: through the module the path names. */
  private rustPath(use: Use, file: AnalysedFile, head: FileSyntax): Target[] | undefined {
    const parts = use.owner!.split('::');
    const binding = head.imports.find((b) => b.local === parts[0] && !b.reexport);
    const path = ['crate', 'self', 'super'].includes(parts[0]!) ? parts : binding ? [...(binding.source ? binding.source.split('::') : []), ...(binding.imported === '*' ? [] : [binding.imported]), ...parts.slice(1)] : undefined;
    if (!path) return undefined;
    const module = this.modules.resolve(file, path.join('::'));
    if (!module) return undefined;
    const target = exported(module, use.name, this.modules);
    return target ? [target] : undefined;
  }

  /** The definitions a member access on `this`, `self` or a Go receiver names. */
  private self(use: Use, file: AnalysedFile, head: FileSyntax): Target[] {
    const key = nameKey(file.language, use.name);
    const cls = head.definitions.findIndex((d) => CLASSLIKE.has(d.kind) && d.start <= use.line && d.end >= use.line && !head.definitions.some((inner) => CLASSLIKE.has(inner.kind) && inner !== d && inner.start > d.start && inner.end < d.end && inner.start <= use.line && inner.end >= use.line));
    if (cls >= 0) {
      const index = head.definitions.findIndex((d) => d.parent === cls && nameKey(file.language, d.name) === key);
      if (index >= 0) return [{ file, side: 'head', index, doubtful: false }];
    }
    // The type a method belongs to when it is declared apart from it: `func (s *Store) Total()`, `impl Cart`, `int Cart::total()`.
    return this.ofMethodType(use.name, file, head, use.line);
  }

  /** `name` as a member of the type the method around `line` is named after (`Cart` for `Cart.total`). */
  private ofMethodType(name: string, file: AnalysedFile, head: FileSyntax, line: number): Target[] {
    const method = innermostOf(head, line, (d) => d.kind === 'method' && d.qname.includes('.'));
    if (!method) return [];
    const type = method.qname.slice(0, method.qname.lastIndexOf('.'));
    return this.member(file, head, 'head', type, name, false);
  }

  /** Definitions named `${type}.${name}`: in the file, else wherever the language says the type's members are. */
  private member(file: AnalysedFile, syntax: FileSyntax, side: 'head' | 'base', type: string, name: string, doubtful: boolean): Target[] {
    const qname = nameKey(file.language, `${type}.${name}`);
    const out: Target[] = [];
    syntax.definitions.forEach((d, index) => {
      if (nameKey(file.language, d.qname) === qname) out.push({ file, side, index, doubtful });
    });
    if (side === 'head') for (const hit of this.named(fullName(file, syntax, `${type}.${name}`), doubtful)) if (hit.file !== file) out.push(hit);
    return out;
  }

  /** A member of what the owner of the use names: a type, a module or a namespace, followed part by part. */
  private ofOwner(use: Use, file: AnalysedFile, head: FileSyntax, depth: number): Target[] {
    const parts = use.owner!.split(/::|\./);
    if (!parts.every((p) => /^[A-Za-z_$][\w$-]*$/.test(p))) return [];
    // `com.acme.shop.Prices.round()`: a name written in full.
    if ((file.language === 'java' || file.language === 'csharp') && parts.length > 1) {
      const hits = this.named(absoluteName(file.language, `${use.owner}.${use.name}`));
      if (hits.length) return hits;
    }
    let targets = this.resolve({ name: parts[0]!, line: use.line, kind: 'reference' }, file, head, depth + 1);
    // An unchanged type of the same file, package or namespace.
    if (!targets.length) {
      const local = topLevel(head, parts[0]!, file.language);
      targets = local >= 0 ? [{ file, side: 'head', index: local, doubtful: false }] : this.unqualified({ name: parts[0]!, line: use.line, kind: 'reference' }, file, head);
    }
    // C++ namespaces are no definitions: `shop::round_price` is read as `round_price`.
    if (!targets.length && file.language === 'cpp') {
      const rest = parts.slice(1);
      const bare = { name: use.name, line: use.line, kind: use.kind };
      return rest.length ? this.ofOwner({ ...bare, owner: rest.join('::') }, file, head, depth) : this.unqualified(bare, file, head);
    }
    for (const part of [...parts.slice(1), use.name]) {
      targets = targets.flatMap((target) => {
        const syntax = (target.side === 'head' ? target.file.head : target.file.base)!;
        const def = syntax.definitions[target.index]!;
        const key = nameKey(target.file.language, part);
        const children: Target[] = [];
        syntax.definitions.forEach((d, index) => {
          if (d.parent === target.index && nameKey(target.file.language, d.name) === key) children.push({ ...target, index });
        });
        const apart = this.member(target.file, syntax, target.side, def.qname, part, target.doubtful).filter((t) => !children.some((c) => c.file === t.file && c.index === t.index));
        return [...children, ...apart];
      });
      if (!targets.length) break;
    }
    return targets.slice(0, MAX_SAME_NAME);
  }

  /** A bare name: a member of the class around, a definition of the file, its package or namespace, or of what it brings in whole. */
  private unqualified(use: Use, file: AnalysedFile, head: FileSyntax): Target[] {
    const language = file.language;
    const key = nameKey(language, use.name);
    if (IMPLICIT_SELF.has(language) && use.kind !== 'import') {
      for (const cls of enclosing(head, use.line, (d) => CLASSLIKE.has(d.kind))) {
        const index = head.definitions.findIndex((d) => d.parent === head.definitions.indexOf(cls) && nameKey(language, d.name) === key);
        if (index >= 0) return [{ file, side: 'head', index, doubtful: false }];
      }
      // Inside `int Cart::total() {…}`, a bare `count` may be `Cart::count`.
      if (language === 'cpp') {
        const members = this.ofMethodType(use.name, file, head, use.line);
        if (members.length) return members;
      }
    }

    // A definition of the same file.
    const local = topLevel(head, use.name, language);
    if (local >= 0) return [{ file, side: 'head', index: local, doubtful: false }];
    if (language === 'php' && head.namespace) {
      const hit = this.phpClasses.get(`${head.namespace}\\${use.name}`);
      if (hit) return [{ file: hit.file, side: 'head', index: hit.index, doubtful: false }];
    }

    // The same package or namespace, or the modules and classes the use sits in (Ruby).
    if (language === 'go') {
      const hits = this.inGoPackage(this.modules.goSiblings(file).filter((f) => f !== file), use.name);
      if (hits.length) return hits;
    } else if (language === 'java' || language === 'csharp' || language === 'ruby') {
      const scopes = language === 'ruby' ? [...enclosing(head, use.line, (d) => d.kind === 'module' || d.kind === 'class').map((d) => d.qname), ''] : namespaces(head.namespace, language);
      for (const scope of scopes) {
        const hits = this.named(absoluteName(language, scope ? `${scope}.${use.name}` : use.name));
        if (hits.length) return hits;
      }
    }

    // Files brought in whole: `#include "cart.h"`, `require_relative "cart"`, `. ./lib.ps1`.
    if (language === 'cpp' || language === 'ruby' || language === 'powershell') {
      const seen = new Set<AnalysedFile>([file]);
      let level = head.imports.filter((b) => b.local === '').map((b) => this.modules.wholeFile(file, b.source));
      for (let hop = 0; hop < 3 && level.length; hop += 1) {
        const next: Array<AnalysedFile | undefined> = [];
        for (const target of level) {
          if (!target?.head || seen.has(target)) continue;
          seen.add(target);
          const index = topLevel(target.head, use.name, language);
          if (index >= 0) return [{ file: target, side: 'head', index, doubtful: false }];
          next.push(...target.head.imports.filter((b) => b.local === '').map((b) => this.modules.wholeFile(target, b.source)));
        }
        level = next;
      }
    }

    // Everything a module or namespace has: `import a.b.*;`, `using A.B;`, `use shop::*;`, `import . "x"`.
    for (const binding of head.imports) {
      if (binding.local !== '*' || binding.reexport) continue;
      if (language === 'java' || language === 'csharp') {
        const hits = this.named(absoluteName(language, `${binding.source}.${use.name}`));
        if (hits.length) return hits;
      } else if (language === 'rust') {
        const module = this.modules.resolve(file, binding.source);
        const target = module && exported(module, use.name, this.modules);
        if (target) return [target];
      } else if (language === 'go') {
        const hits = this.inGoPackage(this.modules.goPackage(binding.source), use.name);
        if (hits.length) return hits;
      }
    }
    return [];
  }
}

/**
 * The name a definition is found by across files, or undefined in languages that import files
 * by path: Java and C# put the namespace first, Go the package folder; Ruby, C++, Rust and
 * PowerShell use the qualified name as it is.
 */
function fullName(file: AnalysedFile, syntax: FileSyntax, qname: string): string | undefined {
  if (file.language === 'go') return `go\0${dirname(file.path)}\0${qname}`;
  if ((file.language === 'java' || file.language === 'csharp') && syntax.namespace) return absoluteName(file.language, `${syntax.namespace}.${qname}`);
  return absoluteName(file.language, qname);
}

/** The key of a name already written in full, as an import or a namespace gives it: `com.acme.shop.Prices`. */
function absoluteName(language: SyntaxLanguage, name: string): string | undefined {
  switch (language) {
    case 'java':
    case 'csharp':
    case 'ruby':
    case 'cpp':
    case 'rust':
      return `${language}\0${name}`;
    case 'powershell':
      return `powershell\0${name.toLowerCase()}`;
    default:
      return undefined;
  }
}

/** `A.B.C`, then `A.B`, `A` and none: C# finds a name in the namespaces around too. Java only in its own package. */
function namespaces(namespace: string | undefined, language: SyntaxLanguage): string[] {
  if (!namespace) return [''];
  if (language === 'java') return [namespace];
  const parts = namespace.split('.');
  return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('.')), ''];
}

/** The definitions around a line that `accept` takes, innermost first. */
function enclosing(syntax: FileSyntax, line: number, accept: (def: Definition) => boolean): Definition[] {
  return syntax.definitions.filter((d) => accept(d) && d.start <= line && d.end >= line).sort((a, b) => b.start - a.start || a.end - b.end);
}

const innermostOf = (syntax: FileSyntax, line: number, accept: (def: Definition) => boolean) => enclosing(syntax, line, accept)[0];

function importFor(use: Use, imports: ImportBinding[]): ImportBinding | undefined {
  if (use.kind === 'import') return imports.find((b) => use.line >= b.line && use.line <= b.end && (b.imported === use.name || b.local === use.name) && !b.reexport);
  if (use.owner) return imports.find((b) => b.imported === '*' && b.local === use.owner);
  return imports.find((b) => b.local === use.name && !b.reexport);
}
