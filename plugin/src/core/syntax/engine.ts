/**
 * Loads tree-sitter (compiled to WebAssembly) and the grammars PullSo uses, once per process.
 * Everything is JavaScript and `.wasm` files from npm: nothing is compiled when the plugin is
 * installed, and the same files run on every platform.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Language, Parser, Query, type Node, type Range, type Tree } from 'web-tree-sitter';

export type Grammar =
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'python'
  | 'php'
  | 'css'
  | 'bash'
  | 'go'
  | 'rust'
  | 'java'
  | 'csharp'
  | 'ruby'
  | 'cpp'
  | 'powershell'
  | 'svelte'
  | 'html'
  | 'json'
  | 'yaml'
  | 'toml'
  | 'hcl';

/** Where each grammar's `.wasm` file lives: VS Code's bundle, plus Svelte, HTML (for Vue), JSON, YAML, TOML and HCL. */
const WASM: Record<Grammar, string> = {
  typescript: '@vscode/tree-sitter-wasm/wasm/tree-sitter-typescript.wasm',
  tsx: '@vscode/tree-sitter-wasm/wasm/tree-sitter-tsx.wasm',
  javascript: '@vscode/tree-sitter-wasm/wasm/tree-sitter-javascript.wasm',
  python: '@vscode/tree-sitter-wasm/wasm/tree-sitter-python.wasm',
  php: '@vscode/tree-sitter-wasm/wasm/tree-sitter-php.wasm',
  css: '@vscode/tree-sitter-wasm/wasm/tree-sitter-css.wasm',
  bash: '@vscode/tree-sitter-wasm/wasm/tree-sitter-bash.wasm',
  go: '@vscode/tree-sitter-wasm/wasm/tree-sitter-go.wasm',
  rust: '@vscode/tree-sitter-wasm/wasm/tree-sitter-rust.wasm',
  java: '@vscode/tree-sitter-wasm/wasm/tree-sitter-java.wasm',
  csharp: '@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm',
  ruby: '@vscode/tree-sitter-wasm/wasm/tree-sitter-ruby.wasm',
  cpp: '@vscode/tree-sitter-wasm/wasm/tree-sitter-cpp.wasm',
  powershell: '@vscode/tree-sitter-wasm/wasm/tree-sitter-powershell.wasm',
  svelte: '@tree-sitter-grammars/tree-sitter-svelte/tree-sitter-svelte.wasm',
  html: 'tree-sitter-html/tree-sitter-html.wasm',
  json: 'tree-sitter-json/tree-sitter-json.wasm',
  yaml: '@tree-sitter-grammars/tree-sitter-yaml/tree-sitter-yaml.wasm',
  toml: '@tree-sitter-grammars/tree-sitter-toml/tree-sitter-toml.wasm',
  hcl: '@tree-sitter-grammars/tree-sitter-hcl/tree-sitter-hcl.wasm',
};

const require = createRequire(import.meta.url);

let runtime: Promise<Parser> | undefined;
const languages = new Map<Grammar, Promise<Language>>();

/** Parses text with one grammar at a time, and keeps compiled queries. */
export class SyntaxEngine {
  private readonly parser: Parser;
  private readonly loaded: Map<Grammar, Language>;
  private readonly queries = new Map<string, Query>();
  private current: Grammar | undefined;

  constructor(parser: Parser, loaded: Map<Grammar, Language>) {
    this.parser = parser;
    this.loaded = loaded;
  }

  has(grammar: Grammar): boolean {
    return this.loaded.has(grammar);
  }

  add(grammar: Grammar, language: Language): void {
    this.loaded.set(grammar, language);
  }

  /** A syntax tree of `text`, or of the parts of it in `ranges`. The caller deletes it. */
  parse(grammar: Grammar, text: string, ranges?: Range[]): Tree {
    const language = this.loaded.get(grammar);
    if (!language) throw new Error(`The ${grammar} grammar is not loaded`);
    if (this.current !== grammar) {
      this.parser.setLanguage(language);
      this.current = grammar;
    }
    const tree = this.parser.parse(text, null, ranges?.length ? { includedRanges: ranges } : undefined);
    if (!tree) throw new Error(`tree-sitter could not parse the ${grammar} text`);
    return tree;
  }

  /** A compiled query, kept for the life of the process. */
  query(grammar: Grammar, source: string): Query {
    const key = `${grammar}\0${source}`;
    let query = this.queries.get(key);
    if (!query) {
      const language = this.loaded.get(grammar);
      if (!language) throw new Error(`The ${grammar} grammar is not loaded`);
      query = new Query(language, source);
      this.queries.set(key, query);
    }
    return query;
  }
}

let engine: SyntaxEngine | undefined;

/** The engine with at least these grammars loaded. Loading takes a few milliseconds per grammar. */
export async function syntaxEngine(grammars: Iterable<Grammar>): Promise<SyntaxEngine> {
  runtime ??= Parser.init().then(() => new Parser());
  const parser = await runtime;
  const wanted = [...new Set(grammars)];
  const loaded = await Promise.all(
    wanted.map(async (grammar) => {
      let language = languages.get(grammar);
      if (!language) {
        language = Language.load(require.resolve(WASM[grammar]));
        languages.set(grammar, language);
        // A failed load is not cached, so a later call can try again.
        language.catch(() => languages.delete(grammar));
      }
      return [grammar, await language] as const;
    }),
  );
  engine ??= new SyntaxEngine(parser, new Map());
  for (const [grammar, language] of loaded) engine.add(grammar, language);
  return engine;
}

/** A node's span, as tree-sitter takes it for `includedRanges`. */
export const rangeOf = (node: Node): Range => ({
  startIndex: node.startIndex,
  endIndex: node.endIndex,
  startPosition: node.startPosition,
  endPosition: node.endPosition,
});

export const hash = (text: string) => createHash('sha1').update(text).digest('base64url').slice(0, 16);
export const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim();

/** `text[start, end)` without the parts covered by `skip` (sorted, non-overlapping [start, end) spans). */
export function sliceWithout(text: string, start: number, end: number, skip: ReadonlyArray<readonly [number, number]>): string {
  let out = '';
  let at = start;
  for (const [a, b] of skip) {
    if (b <= at || a >= end) continue;
    if (a > at) out += text.slice(at, a);
    at = Math.max(at, b);
  }
  if (at < end) out += text.slice(at, end);
  return out;
}

/**
 * Line ranges (1-based, inclusive) the parser could not read: the loose tokens of each ERROR
 * node, and each MISSING token. An ERROR node can hold a large part of the file (a grammar that
 * stumbles on one construct, or on a macro, can do that): the complete statements inside it
 * still count as read.
 */
export function errorLines(root: Node): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!root.hasError) return out;
  const push = (node: Node) => out.push([node.startPosition.row + 1, node.endPosition.row + 1]);
  const visit = (node: Node) => {
    if (node.isMissing) return push(node);
    if (!node.hasError && !node.isError) return;
    for (const child of node.children) {
      if (node.isError && !child.isError && (!child.isNamed || child.childCount === 0)) {
        if (!child.type.includes('comment')) push(child);
      } else visit(child);
    }
  };
  visit(root);
  out.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [a, b] of out) {
    const last = merged.at(-1);
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}
