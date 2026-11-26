/**
 * What PullSo knows about one version of a file once it is parsed: its definitions, its
 * imports and the names its changed lines use. Plain data: the parse trees themselves are
 * dropped as soon as these are read from them.
 */

import type { SymbolKind, SyntaxLanguage, UseKind } from '../types.ts';

export type { SymbolKind, SyntaxLanguage, UseKind };

export interface Definition {
  kind: SymbolKind;
  name: string;
  /** The name with its enclosing definitions, e.g. "Cart.total" for a method. */
  qname: string;
  /** Index of the enclosing definition in the same list, e.g. a method's class. */
  parent?: number;
  /** First and last line, 1-based and inclusive, from the comment or decorators above it. */
  start: number;
  end: number;
  /** Line where the declaration itself starts (its `export`, `def` or `class`), after comments. */
  declStart: number;
  nameLine: number;
  /** Part of the file's public surface: exported, public, or a component's props. */
  exported: boolean;
  /** The declaration without its body, comments removed and spaces squeezed. */
  signature: string;
  /** Hash of the text without comments and whitespace: equal when only layout or comments changed. */
  tokens: string;
  /** Hash of the same text with the enclosed definitions left out: what changed in this definition itself. */
  own: string;
  /** Hash of the exact text. */
  text: string;
}

export interface Use {
  name: string;
  line: number;
  kind: UseKind;
  /** The object in front of the name, `cart` in `cart.total()`. */
  owner?: string;
}

/**
 * One name an import brings into the file: `import { a as b } from './x'` gives local "b",
 * imported "a". An import for its side effects only (`import './x.css'`) has an empty local.
 */
export interface ImportBinding {
  local: string;
  /** "*" for a namespace import (`import * as ns`), "default" for a default import. */
  imported: string;
  /** The module as written: "./x", "$lib/api", "App\\Models\\User", ".models". */
  source: string;
  /** First and last line of the import statement. */
  line: number;
  end: number;
  /** `export { a } from './x'`: the file passes the name on. */
  reexport?: boolean;
}

export interface FileSyntax {
  language: SyntaxLanguage;
  definitions: Definition[];
  imports: ImportBinding[];
  /** Names used on the lines asked for (the PR's added lines), outside their definitions. */
  uses: Use[];
  /** Line ranges the parser could not read; what falls in them is uncertain. */
  errors: Array<[number, number]>;
  /** PHP namespace of the file. */
  namespace?: string;
  /** Name of the definition `export default` gives, when it names one. */
  defaultExport?: string;
}
