/**
 * Syntax analysis of a PR: which languages PullSo parses, and for each changed file it could
 * read, the definitions of both versions and how each one changed.
 */
import { structuredPatch } from 'diff';
import type { ParsedHunk } from '../diff-parse.ts';
import type { FileStatus } from '../types.ts';
import { matchMovesBetweenFiles, compareFile, type ChangedLines, type FileChanges } from './compare.ts';
import { extractSvelte, extractVue } from './components.ts';
import type { Grammar, SyntaxEngine } from './engine.ts';
import { extractBash, extractCss, extractHcl, extractJson, extractPhp, extractPython, extractScript, extractToml, extractYaml, type LineRanges, type UseLines } from './extract.ts';
import type { Definition, FileSyntax, SymbolKind, SyntaxLanguage } from './model.ts';
import { extractCpp } from './cpp.ts';
import { extractCsharp } from './csharp.ts';
import { extractGo } from './go.ts';
import { extractJava } from './java.ts';
import { extractPowershell } from './powershell.ts';
import { extractRuby } from './ruby.ts';
import { extractRust } from './rust.ts';

export type { ChangeKind, DefinitionChange } from './compare.ts';
export type { Definition, FileSyntax, ImportBinding, SymbolKind, SyntaxLanguage, Use, UseKind } from './model.ts';
export { syntaxEngine, type SyntaxEngine } from './engine.ts';

/** What only an Objective-C header has. */
const OBJECTIVE_C = /^\s*(?:@(?:interface|protocol|implementation|end|property|class)\b|#import\b)/m;

/** Bigger files are read line by line, as before. */
export const SYNTAX_MAX_CHARS = 1_000_000;

const BY_EXTENSION: Array<[RegExp, SyntaxLanguage]> = [
  [/\.(?:ts|mts|cts)$/i, 'typescript'],
  [/\.tsx$/i, 'tsx'],
  [/\.(?:js|mjs|cjs|jsx)$/i, 'javascript'],
  [/\.svelte$/i, 'svelte'],
  [/\.vue$/i, 'vue'],
  [/\.pyi?$/i, 'python'],
  [/\.php$/i, 'php'],
  [/\.css$/i, 'css'],
  [/\.json$/i, 'json'],
  [/\.ya?ml$/i, 'yaml'],
  [/\.toml$/i, 'toml'],
  [/\.(?:tf|tfvars|hcl)$/i, 'hcl'],
  [/\.(?:sh|bash)$/i, 'bash'],
  [/\.go$/i, 'go'],
  [/\.rs$/i, 'rust'],
  [/\.java$/i, 'java'],
  [/\.cs$/i, 'csharp'],
  [/\.(?:rb|rake)$/i, 'ruby'],
  // C reads as well with the C++ grammar as with its own, and a `.h` file may be either.
  [/\.(?:cpp|cc|cxx|c\+\+|hpp|hh|hxx|h\+\+|ipp|tpp|inl|c|h)$/i, 'cpp'],
  [/\.(?:ps1|psm1)$/i, 'powershell'],
];

/** The language PullSo parses a file in, from its name or its `#!` line; undefined for every other file. */
export function syntaxLanguageOf(path: string, firstLine?: string): SyntaxLanguage | undefined {
  // Minified bundles and type declarations generated from them say little about the change.
  if (/\.min\.(?:js|css)$/i.test(path)) return undefined;
  for (const [re, language] of BY_EXTENSION) if (re.test(path)) return language;
  const name = path.split('/').pop() ?? '';
  if (!name.includes('.') && firstLine?.startsWith('#!')) {
    if (/\b(?:ba|z|da)?sh\b/.test(firstLine)) return 'bash';
    if (/\bruby\b/.test(firstLine)) return 'ruby';
    if (/\bpwsh\b/.test(firstLine)) return 'powershell';
  }
  if (/^(?:Rakefile|Guardfile|Capfile)$/.test(name)) return 'ruby';
  return undefined;
}

const GRAMMARS: Record<SyntaxLanguage, Grammar[]> = {
  typescript: ['typescript'],
  tsx: ['tsx'],
  javascript: ['javascript'],
  svelte: ['svelte', 'typescript', 'tsx', 'css'],
  vue: ['html', 'typescript', 'tsx', 'css'],
  python: ['python'],
  php: ['php'],
  css: ['css'],
  json: ['json'],
  yaml: ['yaml'],
  toml: ['toml'],
  hcl: ['hcl'],
  bash: ['bash'],
  go: ['go'],
  rust: ['rust'],
  java: ['java'],
  csharp: ['csharp'],
  ruby: ['ruby'],
  cpp: ['cpp'],
  powershell: ['powershell'],
};

/** The grammars these languages need. */
export const grammarsFor = (languages: Iterable<SyntaxLanguage>): Grammar[] => [...new Set([...languages].flatMap((l) => GRAMMARS[l]))];

/** One version of a file's definitions, imports and uses (on `lines`). */
export function extractFile(engine: SyntaxEngine, language: SyntaxLanguage, path: string, text: string, lines: UseLines): FileSyntax {
  const name = (path.split('/').pop() ?? path).replace(/\.\w+$/, '');
  // Styles, data and shell scripts call no definitions of the PR: their uses stay on the lines given.
  const useLines = typeof lines === 'function' ? lines([]) : lines;
  switch (language) {
    case 'typescript':
    case 'tsx':
    case 'javascript':
      return extractScript(engine, language, text, lines);
    case 'svelte':
      return extractSvelte(engine, name, text, lines);
    case 'vue':
      return extractVue(engine, name, text, lines);
    case 'python':
      return extractPython(engine, text, lines);
    case 'php':
      return extractPhp(engine, text, lines);
    case 'css':
      return extractCss(engine, text, useLines);
    case 'json':
      return extractJson(engine, text);
    case 'yaml':
      return extractYaml(engine, text);
    case 'toml':
      return extractToml(engine, text);
    case 'hcl':
      return extractHcl(engine, path, text, lines);
    case 'bash':
      return extractBash(engine, text, useLines);
    case 'go':
      return extractGo(engine, text, lines);
    case 'rust':
      return extractRust(engine, text, lines);
    case 'java':
      return extractJava(engine, text, lines);
    case 'csharp':
      return extractCsharp(engine, text, lines);
    case 'ruby':
      return extractRuby(engine, text, lines);
    case 'cpp':
      return extractCpp(engine, text, lines);
    case 'powershell':
      return extractPowershell(engine, text, lines, path);
  }
}

/** Base and head contents of one changed file; a side is missing when the file does not exist there. */
export interface SourcePair {
  base?: string;
  head?: string;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  hunks: ParsedHunk[];
}

export interface AnalysedFile extends FileChanges {
  language: SyntaxLanguage;
  oldPath?: string;
  lines: ChangedLines;
}

/** Line numbers the hunks add (head) and remove (base). */
export function changedLines(hunks: readonly ParsedHunk[]): ChangedLines {
  const added = new Set<number>();
  const removed = new Set<number>();
  const addedBlock = new Map<number, number>();
  const removedBlock = new Map<number, number>();
  let block = 0;
  for (const hunk of hunks) {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    let inBlock = false;
    for (const line of hunk.lines) {
      const change = line[0] === '+' || line[0] === '-';
      if (change && !inBlock) block += 1;
      inBlock = change || (inBlock && line[0] === '\\');
      if (line[0] === '+') {
        addedBlock.set(newLine, block);
        added.add(newLine++);
      } else if (line[0] === '-') {
        removedBlock.set(oldLine, block);
        removed.add(oldLine++);
      } else if (line[0] === ' ') {
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  return { added, removed, addedBlock, removedBlock };
}

/** The lines the hunks span on one side, their context included. */
function hunkSpans(hunks: readonly ParsedHunk[], side: 'base' | 'head'): Array<[number, number]> {
  return hunks
    .map((h): [number, number] => (side === 'head' ? [h.newStart, h.newStart + h.newLines - 1] : [h.oldStart, h.oldStart + h.oldLines - 1]))
    .filter(([a, b]) => b >= a);
}

/** Definitions whose code runs: the ones that make calls, or in Terraform refer to other blocks. A class or a namespace is read through its members. */
const RUNS: ReadonlySet<SymbolKind> = new Set(['function', 'method', 'component', 'variable', 'field', 'resource', 'output']);

/**
 * The lines to read uses on, once the definitions are known: those the hunks span, and every
 * line of the innermost function, method or variable around each, so the calls a changed one
 * makes are read wherever they are in it, and on both sides.
 */
export function aroundSpans(spans: LineRanges): (definitions: readonly Definition[]) => LineRanges {
  return (definitions) => {
    const last = definitions.reduce((n, d) => Math.max(n, d.end), 0);
    const owner = new Int32Array(last + 2).fill(-1);
    definitions.forEach((def, i) => owner.fill(i, def.start, def.end + 1));
    const ranges: Array<[number, number]> = spans.map(([a, b]) => [a, b]);
    const seen = new Set<number>();
    for (const [a, b] of spans) {
      for (let line = a; line <= Math.min(b, last); line++) {
        const index = owner[line]!;
        if (index < 0 || seen.has(index) || !RUNS.has(definitions[index]!.kind)) continue;
        seen.add(index);
        ranges.push([definitions[index]!.start, definitions[index]!.end]);
      }
    }
    ranges.sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const [a, b] of ranges) {
      const prev = merged.at(-1);
      if (prev && a <= prev[1] + 1) prev[1] = Math.max(prev[1], b);
      else merged.push([a, b]);
    }
    return merged;
  };
}

/**
 * Parses both versions of every file it has the text of, and pairs their definitions. A file
 * the parser fails on is left out (and logged), so it is read line by line like any other.
 */
export function analyseFiles(engine: SyntaxEngine, files: readonly DiffFile[], texts: ReadonlyMap<string, SourcePair>, log: (message: string) => void = () => {}): Map<string, AnalysedFile> {
  const result = new Map<string, AnalysedFile>();
  for (const file of files) {
    const pair = texts.get(file.path);
    if (!pair) continue;
    // Each side the diff has must be read, or every definition would look added or removed.
    if ((file.status !== 'added' && pair.base === undefined) || (file.status !== 'removed' && pair.head === undefined)) continue;
    const language = syntaxLanguageOf(file.path, (pair.head ?? pair.base)?.slice(0, 200).split('\n')[0]);
    if (!language) continue;
    // A `.h` file of Objective-C would read as broken C++.
    if (language === 'cpp' && /\.h$/i.test(file.path) && [pair.base, pair.head].some((t) => t !== undefined && OBJECTIVE_C.test(t))) continue;
    const lines = changedLines(file.hunks);
    try {
      // Uses on the added lines link hunks; anywhere in a changed definition, on either side,
      // they tell which other changed definitions it calls before and after.
      const base = pair.base !== undefined && file.status !== 'added' ? extractFile(engine, language, file.oldPath ?? file.path, pair.base, aroundSpans(hunkSpans(file.hunks, 'base'))) : undefined;
      const head = pair.head !== undefined && file.status !== 'removed' ? extractFile(engine, language, file.path, pair.head, aroundSpans(hunkSpans(file.hunks, 'head'))) : undefined;
      if (yamlTemplate(base, pair.base) || yamlTemplate(head, pair.head)) continue;
      result.set(file.path, {
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        language,
        lines,
        ...(base ? { base } : {}),
        ...(head ? { head } : {}),
        changes: compareFile(base, head, lines),
      });
    } catch (error) {
      log(`could not parse ${file.path}: ${(error as Error).message}`);
    }
  }
  matchMovesBetweenFiles([...result.values()]);
  for (const file of result.values()) {
    for (const change of file.changes) {
      if (change.change !== 'moved-edited' || change.after === undefined) continue;
      const from = change.otherPath ? result.get(change.otherPath) : file;
      const index = change.otherPath ? change.other : change.before;
      const before = index !== undefined ? from?.base?.definitions[index] : undefined;
      const baseText = from && texts.get(from.path)?.base;
      const headText = texts.get(file.path)?.head;
      if (!before || baseText === undefined || headText === undefined) continue;
      const edits = moveEdits(baseText, before, headText, file.head!.definitions[change.after]!);
      if (edits) change.edits = edits;
    }
  }
  return result;
}

/** A `{{` or `{%` that opens a line or a value, as in Helm and Jinja templates. */
const TEMPLATE_TAG = /^[ \t]*(?:- +)?(?:[\w./-]+: +)?\{[{%]/m;

/**
 * A Helm or Jinja template is YAML only once it is rendered: when the parser cannot read some
 * of it, that is the template's own syntax, so the file is read line by line, not flagged as
 * partly unparsed. A template inside a block of text (as in a chart's values) reads fine.
 */
const yamlTemplate = (syntax: FileSyntax | undefined, text: string | undefined): boolean =>
  syntax?.language === 'yaml' && syntax.errors.length > 0 && text !== undefined && TEMPLATE_TAG.test(text);

/** Definitions longer than this are not compared line by line. */
const MOVE_MAX_LINES = 2000;
/** More edits than this and the move reads better as the whole definition. */
const EDITS_MAX_LINES = 400;

/** Lines `def` spans in `text`, without the indentation they all share. */
function definitionLines(text: string, def: Definition): string[] {
  const lines = text.split('\n').slice(def.start - 1, def.end);
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0).replace(/\r$/, ''));
}

/**
 * What changed in a definition that also moved: a diff of its old text against its new one,
 * with the indentation each side shares left out (so moving it into a block is not an edit)
 * and `@@` headers that count lines in the files. Undefined when the edits are too many to
 * be read apart from the definition.
 */
export function moveEdits(baseText: string, before: Definition, headText: string, after: Definition): string[] | undefined {
  if (before.end - before.start > MOVE_MAX_LINES || after.end - after.start > MOVE_MAX_LINES) return undefined;
  const old = definitionLines(baseText, before);
  const now = definitionLines(headText, after);
  const patch = structuredPatch('', '', `${old.join('\n')}\n`, `${now.join('\n')}\n`, undefined, undefined, { context: 2 });
  const lines: string[] = [];
  for (const hunk of patch.hunks) {
    lines.push(`@@ -${hunk.oldStart + before.start - 1},${hunk.oldLines} +${hunk.newStart + after.start - 1},${hunk.newLines} @@`, ...hunk.lines);
  }
  const changed = lines.filter((l) => l[0] === '+' || l[0] === '-').length;
  return changed && changed <= EDITS_MAX_LINES ? lines : undefined;
}
