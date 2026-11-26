/**
 * Finds the lines of a hunk that hold only a comment, per language, with a small lexer that
 * skips strings. Comments that change what the code does (`@ts-ignore`, `//go:build`,
 * `/*#__PURE__*\/`…) are directives: they are never treated as hideable comments.
 */

interface Syntax {
  line: string[];
  block: Array<[open: string, close: string]>;
  /** Quote characters that start a string on one line. */
  quotes: string;
}

const C_LIKE: Syntax = { line: ['//'], block: [['/*', '*/']], quotes: `'"\`` };
const HASH: Syntax = { line: ['#'], block: [], quotes: `'"` };

const SYNTAX: Record<string, Syntax> = {
  typescript: C_LIKE,
  tsx: C_LIKE,
  javascript: C_LIKE,
  jsx: C_LIKE,
  java: C_LIKE,
  kotlin: C_LIKE,
  go: C_LIKE,
  rust: { ...C_LIKE, quotes: '"' },
  swift: C_LIKE,
  csharp: C_LIKE,
  php: { line: ['//', '#'], block: [['/*', '*/']], quotes: `'"` },
  scss: C_LIKE,
  css: { line: [], block: [['/*', '*/']], quotes: `'"` },
  python: HASH,
  ruby: HASH,
  shell: HASH,
  yaml: HASH,
  toml: HASH,
  elixir: HASH,
  sql: { line: ['--'], block: [['/*', '*/']], quotes: `'"` },
  html: { line: [], block: [['<!--', '-->']], quotes: '' },
};

/** True when PullSo can tell comments apart in this language. */
export const commentsKnown = (language: string | undefined): boolean => language !== undefined && language in SYNTAX;

/** Comments that change behavior, tooling or types: always shown, never folded. */
const DIRECTIVE = new RegExp(
  [
    String.raw`@ts-(?:ignore|expect-error|nocheck|check)\b`,
    String.raw`\b(?:eslint|tslint|jshint|stylelint)(?:-disable|-enable|-env)?\b`,
    String.raw`\b(?:prettier|biome|deno-lint|deno-fmt)-ignore\b`,
    String.raw`\b(?:istanbul|c8|v8)\s+ignore\b`,
    String.raw`\bnoqa\b`,
    String.raw`\btype:\s*ignore\b`,
    String.raw`\b(?:pylint|pyright|mypy|ruff|rubocop|swiftlint|shellcheck)\b`,
    String.raw`\bnolint\b`,
    String.raw`\bNOSONAR\b`,
    String.raw`\bnosec\b`,
    String.raw`\bpragma\b`,
    String.raw`\bfmt:\s*(?:off|on|skip)\b`,
    String.raw`\bisort:\s*skip`,
    String.raw`\/\/go:\w+`,
    String.raw`^\s*\/\/\s*\+build\b`,
    String.raw`^\s*\/\/export\s`,
    String.raw`[#@]__(?:PURE|NO_SIDE_EFFECTS)__`,
    String.raw`\bwebpack[A-Z]\w*\s*:`,
    String.raw`@vite-ignore`,
    String.raw`\bsvelte-ignore\b`,
    String.raw`@vue-(?:ignore|expect-error|skip)\b`,
    String.raw`@jsx(?:ImportSource|Runtime|Frag)?\b`,
    String.raw`@(?:flow|license|preserve|deprecated|internal)\b`,
    String.raw`@(?:vitest|jest)-environment\b`,
    String.raw`^\s*#!`,
    String.raw`-\*-\s*coding`,
    String.raw`\bvim:\s`,
    String.raw`\bsourceMappingURL=`,
  ].join('|'),
);

/** JSDoc tags that are the types of plain JavaScript checked by TypeScript. */
const JSDOC_TYPES = /@(?:type|param|returns?|property|prop|satisfies|this|enum|extends|implements)\s*\{|@(?:typedef|template|callback|import)\b/;

/** Rust doc comments can hold doctests, which run with the test suite. */
const RUST_DOC = /^\s*\/\/[/!]/;

/** True when a comment's text changes behavior, tooling or types, so it counts as code. */
export const isDirective = (language: string | undefined, text: string): boolean =>
  DIRECTIVE.test(text) || (language === 'rust' && RUST_DOC.test(text)) || ((language === 'javascript' || language === 'jsx') && JSDOC_TYPES.test(text));

/** Suppressions of a check: a new one deserves a fact of its own. */
export const SUPPRESSION =
  /@ts-(?:ignore|expect-error|nocheck)\b|\beslint-disable(?:-next-line|-line)?\b|\bbiome-ignore\b|\bdeno-lint-ignore\b|\bnoqa\b|\btype:\s*ignore\b|\bpylint:\s*disable\b|\bpyright:\s*ignore\b|\bnolint\b|\bNOSONAR\b|\bnosec\b|\b(?:istanbul|c8|v8)\s+ignore\b|\brubocop:\s*disable\b|\bswiftlint:disable\b|\bshellcheck\s+disable\b/;

/** Comment text that reads like code someone commented out rather than prose. */
const CODE_LIKE =
  /[;{]\s*$|^\}|^(?:import|export|return|const|let|var|if|for|while|function|def|class|from|await|async|print|console)\b.*[(;{:=]|^[\w$.]+\s*\(.*\)\s*;?\s*$|^[\w$.[\]]+\s*[-+*/]?=\s*[^=\s]/;

interface State {
  /** Closing token of the block comment the line starts in, if any. */
  block?: string;
}

interface LineScan {
  code: boolean;
  comment: boolean;
}

function scan(text: string, syntax: Syntax, state: State): LineScan {
  let code = false;
  let comment = false;
  let i = 0;
  while (i < text.length) {
    if (state.block) {
      comment = true;
      const end = text.indexOf(state.block, i);
      if (end < 0) return { code, comment };
      i = end + state.block.length;
      delete state.block;
      continue;
    }
    const ch = text[i]!;
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (syntax.line.some((marker) => text.startsWith(marker, i))) return { code, comment: true };
    const block = syntax.block.find(([open]) => text.startsWith(open, i));
    if (block) {
      state.block = block[1];
      i += block[0].length;
      continue;
    }
    code = true;
    if (syntax.quotes.includes(ch)) {
      // Skip to the closing quote on this line; an unclosed string runs to the end.
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return { code, comment };
}

/** Strips comment markers, for the "looks like code" check. */
const commentText = (text: string) =>
  text
    .trim()
    .replace(/^(?:\/\/+|#+|--|\/\*+|\*+\/?|<!--)\s?/, '')
    .replace(/\s*(?:\*\/|-->)\s*$/, '')
    .trim();

export interface HunkComments {
  /** Indexes of hunk lines that only hold a comment a reviewer may fold. */
  hideable: number[];
  /** Indexes of comment lines carrying a directive; always shown. */
  directives: number[];
  /** Indexes of added comment lines that look like commented-out code; always shown. */
  commentedCode: number[];
}

/**
 * Classifies the lines of one hunk (raw diff lines with their ' ', '+', '-' or '\' prefix).
 * The old and new sides are scanned separately, so a block comment opened on one side does
 * not leak into the other.
 */
export function hunkComments(language: string | undefined, lines: string[]): HunkComments {
  const result: HunkComments = { hideable: [], directives: [], commentedCode: [] };
  const syntax = language ? SYNTAX[language] : undefined;
  if (!syntax) return result;
  // A hunk can start inside a /* … */ block: its first line then looks like " * text".
  const first = lines.find((l) => l[0] !== '\\' && l.slice(1).trim() !== '')?.slice(1) ?? '';
  const inside = syntax.block.some(([open]) => open === '/*') && /^\s*\*(?:\s|\/|$)/.test(first) && !first.includes('/*');
  const sides: Record<'old' | 'new', State> = { old: inside ? { block: '*/' } : {}, new: inside ? { block: '*/' } : {} };

  lines.forEach((raw, index) => {
    const sign = raw[0];
    if (sign === '\\') return;
    const text = raw.slice(1);
    let found: LineScan;
    if (sign === '-') found = scan(text, syntax, sides.old);
    else if (sign === '+') found = scan(text, syntax, sides.new);
    else {
      found = scan(text, syntax, sides.new);
      scan(text, syntax, sides.old);
    }
    if (!found.comment || found.code) return;
    if (isDirective(language, text)) {
      result.directives.push(index);
    } else if (sign === '+' && CODE_LIKE.test(commentText(text))) {
      result.commentedCode.push(index);
    } else {
      result.hideable.push(index);
    }
  });
  return result;
}

/** True when every changed, non-blank line of the hunk is a hideable comment. */
export function isCommentOnly(lines: string[], comments: HunkComments): boolean {
  const hideable = new Set(comments.hideable);
  let changed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line[0] !== '+' && line[0] !== '-') continue;
    if (line.slice(1).trim() === '') continue;
    if (!hideable.has(i)) return false;
    changed += 1;
  }
  return changed > 0;
}
