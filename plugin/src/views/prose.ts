// Renders the change to a Markdown file the way its readers will see the document:
// GitHub-flavored Markdown, sanitized with GitHub's own rules, with added and removed text
// marked inside the rendered blocks. Everything runs on the server; the result goes into a
// shadow root, so the page's styles and the document's never mix.
//
// Rendering hides things a reviewer must see, so this view shows them: HTML comments
// (where instructions for an AI agent can hide), invisible characters, HTML that GitHub
// removes, the contents of folded <details>, and where a changed link now points.
// Remote images are never loaded: an image request tells its server who reads the PR.
import { renderMermaidSVG } from 'beautiful-mermaid';
import { createTwoFilesPatch, diffArrays } from 'diff';
import type { Element, ElementContent, Root as HastRoot, RootContent as HastContent } from 'hast';
import { raw as parseRawHtml } from 'hast-util-raw';
import { defaultSchema, sanitize, type Schema } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import type { Code, Definition, FootnoteDefinition, List, ListItem, Root, RootContent, Table, TableRow } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toHast } from 'mdast-util-to-hast';
import { gfm } from 'micromark-extension-gfm';
import { codePoint, hiddenAt, INVISIBLE } from '../core/facts.ts';
import { renderPatch } from './diff.ts';
import { escapeHtml } from './html.ts';

/** Where links and images in the document point to. */
export interface ProseContext {
  /** Path of the Markdown file in the repository, to resolve relative links. */
  path: string;
  /** GitHub page of a repository path at the PR head. */
  blobUrl(path: string): string;
  /** Local URL that serves an image of the repository at the base or the head. */
  rawUrl(path: string, side: 'base' | 'head'): string;
  /** Repository files this PR changes: an image among them shows its before and after. */
  changed: ReadonlySet<string>;
  /** Interface texts, in the page's language. */
  labels: ProseLabels;
}

export interface ProseLabels {
  before: string;
  after: string;
  diagram: string;
  diagramSource: string;
  comment: string;
  invisible: string;
  removedHtml: string;
  remoteImage(alt: string, host: string): string;
}

/** Markdown files PullSo shows rendered. MDX is left as source: its JSX is code. */
export const isMarkdownPath = (path: string) => /\.(md|markdown|mdown|mkdn?)$/i.test(path);

/** GitHub's sanitizer schema (hast-util-sanitize's default), plus the classes we read back. */
const SCHEMA: Schema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ['className', /^language-./]],
  },
};

interface Block {
  type: string;
  /** First and last source line (1-based). */
  start: number;
  end: number;
  /** Source text, what blocks are compared by. */
  key: string;
  nodes: RootContent[];
}

interface Parsed {
  source: string;
  blocks: Block[];
  /** Link and footnote definitions, which every block may refer to. */
  definitions: Array<Definition | FootnoteDefinition>;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Net count of HTML elements an HTML block opens and does not close, such as `<details>`. */
function openTags(html: string): number {
  let open = 0;
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
    const name = match[2]!.toLowerCase();
    if (VOID.has(name) || match[3]) continue;
    open += match[1] ? -1 : 1;
  }
  return open;
}

function parse(source: string): Parsed {
  const tree = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const definitions = tree.children.filter((n): n is Definition | FootnoteDefinition => n.type === 'definition' || n.type === 'footnoteDefinition');
  const blocks: Block[] = [];
  const children = tree.children;
  for (let i = 0; i < children.length; i++) {
    const nodes = [children[i]!];
    // An HTML block that opens an element closed further down (<details> … </details>)
    // holds the Markdown between them: keep them together so the element renders whole.
    if (children[i]!.type === 'html') {
      let open = openTags((children[i] as { value: string }).value);
      while (open > 0 && i + 1 < children.length) {
        i++;
        nodes.push(children[i]!);
        if (children[i]!.type === 'html') open += openTags((children[i] as { value: string }).value);
      }
    }
    const start = nodes[0]!.position!.start;
    const end = nodes.at(-1)!.position!.end;
    blocks.push({
      type: nodes.length > 1 ? 'html' : nodes[0]!.type,
      start: start.line,
      end: end.line,
      key: source.slice(start.offset, end.offset).replace(/[ \t]+$/gm, ''),
      nodes,
    });
  }
  return { source, blocks, definitions };
}

/** Resolves a link or image URL written in the document. */
function resolve(url: string, ctx: ProseContext): { url: string; external: boolean } | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return { url, external: true };
  if (url.startsWith('#')) return { url: `#user-content-${url.slice(1)}`, external: false };
  const [path = '', hash] = url.split('#');
  const dir = ctx.path.includes('/') ? ctx.path.slice(0, ctx.path.lastIndexOf('/') + 1) : '';
  const parts: string[] = [];
  for (const part of (path.startsWith('/') ? path.slice(1) : dir + path).split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return { url: parts.join('/') + (hash ? `#${hash}` : ''), external: false };
}

/** Makes links open GitHub, relative images load through PullSo, and remote images wait for a click. */
function rewrite(nodes: HastContent[], ctx: ProseContext, side: 'base' | 'head'): HastContent[] {
  const visit = (node: HastContent): HastContent => {
    if (node.type !== 'element') return node;
    if (node.tagName === 'a' && typeof node.properties.href === 'string') {
      const target = resolve(node.properties.href, ctx);
      if (target && !target.url.startsWith('#')) {
        node.properties.dataHref = node.properties.href;
        const [path, hash] = target.url.split('#');
        node.properties.href = target.external ? target.url : ctx.blobUrl(path!) + (hash ? `#${hash}` : '');
        node.properties.target = '_blank';
        node.properties.rel = ['noopener', 'noreferrer'];
      }
    }
    // A folded <details> would hide its change from the reviewer: show it open.
    if (node.tagName === 'details') node.properties.open = true;
    if (node.tagName === 'img' && typeof node.properties.src === 'string') {
      const target = resolve(node.properties.src, ctx);
      if (!target || target.external) {
        // A remote image would tell its server who reads this PR and when: show where it
        // points instead, as a link the reader can open.
        const host = target ? safeHost(target.url) : '';
        return {
          type: 'element',
          tagName: 'a',
          properties: { href: node.properties.src, target: '_blank', rel: ['noopener', 'noreferrer'], className: ['remote-image'] },
          children: [{ type: 'text', value: ctx.labels.remoteImage(String(node.properties.alt ?? '') || '—', host) }],
        };
      }
      const path = target.url.split('#')[0]!;
      // What the image is compared by: where it points, and its version when the PR changes it.
      node.properties.dataSrc = ctx.changed.has(path) ? `${side}:${path}` : path;
      node.properties.src = ctx.rawUrl(path, side);
      node.properties.loading = 'lazy';
    }
    node.children = node.children.map((child) => visit(child) as ElementContent);
    return node;
  };
  return nodes.map(visit);
}

const safeHost = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 40);
  }
};

// Private-use characters that carry HTML comments through the sanitizer, as text.
const COMMENT_START = '\uE000';
const COMMENT_END = '\uE001';
const HAS_INVISIBLE = new RegExp(INVISIBLE.source, 'u');
const REVEALED = new RegExp(`${COMMENT_START}([^${COMMENT_END}]*)${COMMENT_END}|(${INVISIBLE.source})`, 'gu');

/** Keeps HTML comments through the sanitizer as marked text, since a rendered document hides them. */
function markComments(node: HastRoot | Element): void {
  node.children = node.children.map((child) => {
    if (child.type === 'comment') return { type: 'text', value: `${COMMENT_START}${child.value.trim()}${COMMENT_END}` };
    if (child.type === 'element') markComments(child);
    return child;
  }) as typeof node.children;
}

/**
 * Shows what rendering would hide: HTML comments (where instructions for an AI agent can
 * hide) and invisible characters. Runs after the sanitizer, on its text, so the elements
 * added here are PullSo's own.
 */
function reveal(nodes: HastContent[], ctx: ProseContext): HastContent[] {
  const split = (value: string): ElementContent[] => {
    const out: ElementContent[] = [];
    let at = 0;
    for (const match of value.matchAll(REVEALED)) {
      // A joiner inside an emoji or a word that needs it stays as it is.
      if (match[2] !== undefined && !hiddenAt(value, match.index)) continue;
      if (match.index > at) out.push({ type: 'text', value: value.slice(at, match.index) });
      if (match[1] !== undefined) {
        out.push({ type: 'element', tagName: 'span', properties: { dataHidden: 'comment', title: ctx.labels.comment }, children: [{ type: 'text', value: `<!-- ${match[1]} -->` }] });
      } else {
        out.push({ type: 'element', tagName: 'span', properties: { dataHidden: 'char', title: ctx.labels.invisible }, children: [{ type: 'text', value: codePoint(match[2]!) }] });
      }
      at = match.index + match[0].length;
    }
    if (at < value.length) out.push({ type: 'text', value: value.slice(at) });
    return out;
  };
  const visit = (node: HastContent): HastContent[] => {
    if (node.type === 'text') return node.value.includes(COMMENT_START) || HAS_INVISIBLE.test(node.value) ? split(node.value) : [node];
    if (node.type === 'element') node.children = node.children.flatMap((c) => visit(c) as ElementContent[]);
    return [node];
  };
  return nodes.flatMap(visit);
}

const ALLOWED = new Set(SCHEMA.tagNames ?? []);
const STRIPPED = new Set(SCHEMA.strip ?? []);

/** HTML elements the sanitizer will drop (or unwrap), such as <script>, <iframe> or <style>. */
function droppedTags(node: HastRoot | Element, found = new Set<string>()): Set<string> {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (!ALLOWED.has(child.tagName) || STRIPPED.has(child.tagName)) found.add(child.tagName);
    droppedTags(child, found);
  }
  return found;
}

/**
 * Renders Markdown nodes to sanitized hast, with the document's definitions in scope. When
 * the sanitizer drops HTML, the block's source follows, so what GitHub hides from readers
 * (and an agent reading the file still sees) is on the page.
 */
function toSafeHast(nodes: RootContent[], parsed: Parsed, ctx: ProseContext, side: 'base' | 'head', source?: string): HastContent[] {
  const root: Root = { type: 'root', children: [...nodes, ...parsed.definitions.filter((d) => !nodes.includes(d))] };
  let hast = toHast(root, { allowDangerousHtml: true }) as HastRoot;
  hast = parseRawHtml(hast) as HastRoot;
  markComments(hast);
  // Footnote definitions are listed at the end of a rendered document; here they show
  // where they are written, so drop the list toHast appends.
  hast.children = hast.children.filter((n) => !(n.type === 'element' && n.tagName === 'section' && (n.properties.dataFootnotes || n.properties.className)));
  const dropped = droppedTags(hast);
  const clean = sanitize(hast, SCHEMA) as HastRoot;
  const notice: HastContent[] = [];
  if (dropped.size) {
    const first = nodes[0]?.position?.start.offset;
    const last = nodes.at(-1)?.position?.end.offset;
    const text = source ?? parsed.source.slice(first, last);
    notice.push(
      { type: 'element', tagName: 'p', properties: { dataHidden: 'html' }, children: [{ type: 'text', value: `${ctx.labels.removedHtml} ${[...dropped].map((tag) => `<${tag}>`).join(' ')}` }] },
      { type: 'element', tagName: 'pre', properties: { dataHidden: 'html' }, children: [{ type: 'text', value: text.trim() }] },
    );
  }
  return reveal([...rewrite(clean.children, ctx, side), ...notice], ctx);
}

// ---------------------------------------------------------------------------------------
// Inline diff of two rendered blocks: tokens are tags and words, compared in order.

interface Token {
  kind: 'open' | 'close' | 'void' | 'text';
  /** HTML of the token, already escaped. */
  html: string;
  /** What tokens are compared by. */
  key: string;
  tag?: string;
}

function tokenize(nodes: HastContent[]): Token[] {
  const tokens: Token[] = [];
  const walk = (node: HastContent) => {
    if (node.type === 'text') {
      for (const word of node.value.match(/\s+|[\p{L}\p{N}_'’-]+|[^\s\p{L}\p{N}_]/gu) ?? []) {
        tokens.push({ kind: 'text', html: escapeHtml(word), key: word });
      }
    } else if (node.type === 'element') {
      const shallow = toHtml({ ...node, children: [] });
      if (VOID.has(node.tagName)) {
        const { src: _src, ...compared } = node.properties;
        const key = node.properties.dataSrc ? toHtml({ ...node, properties: compared, children: [] }) : shallow;
        tokens.push({ kind: 'void', html: shallow, key, tag: node.tagName });
        return;
      }
      const close = `</${node.tagName}>`;
      const open = shallow.slice(0, -close.length);
      tokens.push({ kind: 'open', html: open, key: open, tag: node.tagName });
      node.children.forEach(walk);
      tokens.push({ kind: 'close', html: close, key: close, tag: node.tagName });
    }
  };
  nodes.forEach(walk);
  return tokens;
}

const WORD = /[\p{L}\p{N}]/u;
const words = (tokens: Token[]) => tokens.filter((t) => t.kind === 'void' || (t.kind === 'text' && WORD.test(t.key))).length;

/** Marks an opening tag whose attributes changed (a link's target, an image's source). */
const markChanged = (open: string) => open.replace(/^<([a-z][\w-]*)/, '<$1 data-changed=""');

/**
 * Old and new HTML merged: the new document's structure, with removed words in <del> and
 * added words in <ins>. Returns undefined when the two are too different to read that way.
 */
function inlineDiff(before: HastContent[], after: HastContent[]): string | undefined {
  const a = tokenize(before);
  const b = tokenize(after);
  const changes = diffArrays(a, b, { comparator: (x, y) => x.key === y.key });
  const count = (pick: (c: (typeof changes)[number]) => boolean) => changes.filter(pick).reduce((n, c) => n + words(c.value), 0);
  const same = count((c) => !c.added && !c.removed);
  const removed = count((c) => Boolean(c.removed));
  const added = count((c) => Boolean(c.added));
  // Text only added (or only removed) reads well inline; a rewrite reads better as two blocks.
  if (!same || (removed && added && same / Math.max(same + removed, same + added) < 0.4)) return undefined;

  let out = '';
  let pending: { kind: 'ins' | 'del'; text: string } | undefined;
  const flush = () => {
    if (pending?.text) out += `<${pending.kind}>${pending.text}</${pending.kind}>`;
    pending = undefined;
  };
  const add = (kind: 'ins' | 'del', text: string) => {
    if (pending && pending.kind !== kind) flush();
    pending ??= { kind, text: '' };
    pending.text += text;
  };
  for (const [i, change] of changes.entries()) {
    // Spaces alone between two insertions (or two deletions) join them into one mark.
    const next = changes[i + 1];
    const joins =
      !change.added && !change.removed && pending && next && (pending.kind === 'ins' ? next.added : next.removed) && change.value.every((t) => t.kind === 'text' && !t.key.trim());
    for (const token of change.value) {
      if (joins) add(pending!.kind, token.html);
      else if (!change.added && !change.removed) {
        flush();
        out += token.html;
      } else if (change.removed) {
        // Removed tags are dropped (the new structure wins); their words stay, struck out.
        if (token.kind === 'text' || token.kind === 'void') add('del', token.html);
      } else if (token.kind === 'text' || token.kind === 'void') {
        add('ins', token.html);
      } else {
        flush();
        out += token.kind === 'open' ? markChanged(token.html) : token.html;
      }
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------
// Blocks of the two versions, aligned.

type Op = { op: 'same' | 'removed' | 'added'; block: Block } | { op: 'changed'; before: Block; after: Block };

function similarity(a: string, b: string): number {
  const wa = a.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const wb = b.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const same = diffArrays(wa, wb)
    .filter((c) => !c.added && !c.removed)
    .reduce((n, c) => n + c.value.length, 0);
  return (2 * same) / Math.max(wa.length + wb.length, 1);
}

function align(before: Block[], after: Block[]): Op[] {
  const ops: Op[] = [];
  const changes = diffArrays(before, after, { comparator: (x, y) => x.key === y.key });
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    if (!change.added && !change.removed) {
      ops.push(...change.value.map((block) => ({ op: 'same' as const, block })));
      continue;
    }
    // A run of removed blocks next to a run of added ones: pair those of the same kind
    // that still read alike, so they show as one edited block.
    const removed = change.removed ? [...change.value] : [];
    const added = change.added ? [...change.value] : [];
    if (change.removed && changes[i + 1]?.added) {
      added.push(...changes[i + 1]!.value);
      i++;
    }
    let r = 0;
    let a = 0;
    while (r < removed.length || a < added.length) {
      const old = removed[r];
      const match = old ? added.findIndex((b, j) => j >= a && b.type === old.type && similarity(old.key, b.key) >= 0.3) : -1;
      if (old && match >= 0) {
        while (a < match) ops.push({ op: 'added', block: added[a++]! });
        ops.push({ op: 'changed', before: old, after: added[a++]! });
        r++;
      } else if (old) {
        ops.push({ op: 'removed', block: old });
        r++;
      } else {
        ops.push({ op: 'added', block: added[a++]! });
      }
    }
  }
  return ops;
}

// ---------------------------------------------------------------------------------------
// Rendering.

const LANG_FILE: Record<string, string> = {
  ts: 'x.ts', typescript: 'x.ts', tsx: 'x.tsx', js: 'x.js', javascript: 'x.js', jsx: 'x.jsx', json: 'x.json', jsonc: 'x.json',
  sh: 'x.sh', bash: 'x.sh', shell: 'x.sh', zsh: 'x.sh', console: 'x.sh', yaml: 'x.yaml', yml: 'x.yaml', toml: 'x.toml',
  py: 'x.py', python: 'x.py', go: 'x.go', rust: 'x.rs', rs: 'x.rs', sql: 'x.sql', html: 'x.html', css: 'x.css', diff: 'x.diff',
};

const MERMAID_LIGHT = { bg: '#ffffff', fg: '#1c2128', transparent: true, font: 'system-ui' };
const MERMAID_DARK = { bg: '#151b23', fg: '#e6edf3', transparent: true, font: 'system-ui' };

/** A Mermaid diagram as images (light and dark), never as inline SVG, so nothing in it can run. */
function mermaid(code: string, alt: string): string | undefined {
  try {
    const svg = (colors: object) =>
      // The SVG loads a web font from Google; an <img> never loads it, but strip it anyway.
      `data:image/svg+xml;base64,${Buffer.from(renderMermaidSVG(code, colors).replace(/@import url\([^)]*\);?/g, '')).toString('base64')}`;
    return `<picture class="diagram"><source media="(prefers-color-scheme: dark)" srcset="${svg(MERMAID_DARK)}"><img alt="${escapeHtml(alt)}" src="${svg(MERMAID_LIGHT)}"></picture>`;
  } catch {
    return undefined;
  }
}

const isMermaid = (block: Block) => block.type === 'code' && (block.nodes[0] as Code).lang === 'mermaid';

async function renderBlock(op: Op, before: Parsed, after: Parsed, ctx: ProseContext): Promise<string> {
  if (op.op !== 'changed') {
    const parsed = op.op === 'removed' ? before : after;
    const side = op.op === 'removed' ? 'base' : 'head';
    const diagram = isMermaid(op.block) ? mermaid((op.block.nodes[0] as Code).value, ctx.labels.diagram) : undefined;
    let body = diagram ?? toHtml(toSafeHast(op.block.nodes, parsed, ctx, side));
    if (!body.trim() && op.block.key.trim()) body = `<p data-hidden="html">${escapeHtml(ctx.labels.removedHtml)}</p><pre data-hidden="html">${escapeHtml(op.block.key)}</pre>`;
    return `<div class="block" data-diff="${op.op}" data-lines="${op.block.start}-${op.block.end}">${body}</div>`;
  }
  const { before: old, after: now } = op;
  const lines = `data-lines="${now.start}-${now.end}"`;

  // A diagram that changed: both versions side by side, then its source as a diff.
  if (isMermaid(old) && isMermaid(now)) {
    const was = mermaid((old.nodes[0] as Code).value, ctx.labels.diagram);
    const is = mermaid((now.nodes[0] as Code).value, ctx.labels.diagram);
    if (was && is) {
      const source = await codeDiff(old.nodes[0] as Code, now.nodes[0] as Code);
      return `<div class="block" data-diff="changed" ${lines}><div class="sides"><figure data-side="before">${was}<figcaption>${escapeHtml(ctx.labels.before)}</figcaption></figure><figure data-side="after">${is}<figcaption>${escapeHtml(ctx.labels.after)}</figcaption></figure></div><details><summary>${escapeHtml(ctx.labels.diagramSource)}</summary>${source}</details></div>`;
    }
  }
  // A code block that changed: a real diff of its lines, highlighted like the source view.
  if (old.type === 'code' && now.type === 'code') {
    return `<div class="block" data-diff="changed" ${lines}>${await codeDiff(old.nodes[0] as Code, now.nodes[0] as Code)}</div>`;
  }
  // Lists and tables: compare item by item and row by row.
  if (old.type === 'list' && now.type === 'list') {
    return `<div class="block" data-diff="changed" ${lines}>${listDiff(old.nodes[0] as List, now.nodes[0] as List, before, after, ctx)}</div>`;
  }
  if (old.type === 'table' && now.type === 'table') {
    const table = tableDiff(old.nodes[0] as Table, now.nodes[0] as Table, before, after, ctx);
    if (table) return `<div class="block" data-diff="changed" ${lines}>${table}</div>`;
  }
  const merged = inlineDiff(toSafeHast(old.nodes, before, ctx, 'base'), toSafeHast(now.nodes, after, ctx, 'head'));
  if (merged !== undefined) return `<div class="block" data-diff="changed" ${lines}>${merged}</div>`;
  // Rewritten beyond recognition: the old block struck out, then the new one.
  return (
    (await renderBlock({ op: 'removed', block: old }, before, after, ctx)) + (await renderBlock({ op: 'added', block: now }, before, after, ctx))
  );
}

async function codeDiff(old: Code, now: Code): Promise<string> {
  const file = LANG_FILE[(now.lang ?? old.lang ?? '').toLowerCase()] ?? 'x.txt';
  const patch = createTwoFilesPatch(file, file, `${old.value}\n`, `${now.value}\n`, '', '', { context: 3 });
  const body = patch.split('\n').slice(2).join('\n');
  const rendered = await renderPatch(`diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${body}`);
  return `<diffs-container><template shadowrootmode="open">${rendered.html}</template></diffs-container>`;
}

/** The last element named `tag` in sanitized hast. */
function last(nodes: HastContent[], tag: string): Element | undefined {
  let hit: Element | undefined;
  const walk = (node: HastContent) => {
    if (node.type !== 'element') return;
    if (node.tagName === tag) hit = node;
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return hit;
}

/** One list item, rendered inside a list like the one it came from. */
const itemOf = (list: List, item: ListItem, parsed: Parsed, ctx: ProseContext, side: 'base' | 'head') =>
  withNotice(toSafeHast([{ ...list, children: [item] }], parsed, ctx, side, keyOf(parsed, item)), 'li');

/** One table row, rendered under the table's header row (or the header row itself). */
const rowOf = (table: Table, row: TableRow, parsed: Parsed, ctx: ProseContext, side: 'base' | 'head') =>
  withNotice(toSafeHast([{ ...table, children: row === table.children[0] ? [row] : [table.children[0]!, row] }], parsed, ctx, side, keyOf(parsed, row)), 'tr');

/** The last `tag` element, holding the notice about removed HTML that follows it (in its last cell for a row). */
function withNotice(nodes: HastContent[], tag: 'li' | 'tr'): Element | undefined {
  const element = last(nodes, tag);
  const notice = nodes.filter((n): n is Element => n.type === 'element' && n.properties.dataHidden === 'html');
  if (!element || !notice.length) return element;
  const holder = tag === 'tr' ? element.children.filter((c): c is Element => c.type === 'element').at(-1) : element;
  holder?.children.push(...notice);
  return element;
}

const keyOf = (parsed: Parsed, node: { position?: { start: { offset?: number }; end: { offset?: number } } }) =>
  parsed.source.slice(node.position!.start.offset, node.position!.end.offset).replace(/[ \t]+$/gm, '');

function childDiff<T extends ListItem | TableRow>(
  oldItems: T[],
  newItems: T[],
  before: Parsed,
  after: Parsed,
  render: (item: T, parsed: Parsed, side: 'base' | 'head') => Element | undefined,
): string {
  const asBlocks = (items: T[], parsed: Parsed): Block[] =>
    items.map((item) => ({ type: item.type, start: item.position!.start.line, end: item.position!.end.line, key: keyOf(parsed, item), nodes: [item as unknown as RootContent] }));
  const ops = align(asBlocks(oldItems, before), asBlocks(newItems, after));
  return ops
    .map((op) => {
      if (op.op !== 'changed') {
        const el = render(op.block.nodes[0] as unknown as T, op.op === 'removed' ? before : after, op.op === 'removed' ? 'base' : 'head');
        if (!el) return '';
        return `<${el.tagName} data-diff="${op.op}">${toHtml(el.children)}</${el.tagName}>`;
      }
      const was = render(op.before.nodes[0] as unknown as T, before, 'base');
      const is = render(op.after.nodes[0] as unknown as T, after, 'head');
      if (!was || !is) return '';
      if (is.tagName === 'tr' && was.children.length === is.children.length) {
        // Cell by cell, so a changed cell stays in its column.
        const cells = is.children.map((cell, i) => {
          if (cell.type !== 'element') return '';
          const old = was.children[i];
          const merged = old?.type === 'element' ? inlineDiff(old.children, cell.children) : undefined;
          return `<${cell.tagName}>${merged ?? `<del>${toHtml(old && old.type === 'element' ? old.children : [])}</del><ins>${toHtml(cell.children)}</ins>`}</${cell.tagName}>`;
        });
        return `<tr data-diff="changed">${cells.join('')}</tr>`;
      }
      const merged = inlineDiff(was.children, is.children);
      return merged !== undefined
        ? `<${is.tagName} data-diff="changed">${merged}</${is.tagName}>`
        : `<${was.tagName} data-diff="removed">${toHtml(was.children)}</${was.tagName}><${is.tagName} data-diff="added">${toHtml(is.children)}</${is.tagName}>`;
    })
    .join('');
}

function listDiff(old: List, now: List, before: Parsed, after: Parsed, ctx: ProseContext): string {
  const tag = now.ordered ? 'ol' : 'ul';
  const start = now.ordered && now.start && now.start !== 1 ? ` start="${now.start}"` : '';
  const items = childDiff(old.children, now.children, before, after, (item, parsed, side) => itemOf(side === 'base' ? old : now, item, parsed, ctx, side));
  return `<${tag}${start}>${items}</${tag}>`;
}

function tableDiff(old: Table, now: Table, before: Parsed, after: Parsed, ctx: ProseContext): string | undefined {
  if (!old.children[0] || !now.children[0]) return undefined;
  const render = (row: TableRow, parsed: Parsed, side: 'base' | 'head') => rowOf(side === 'base' ? old : now, row, parsed, ctx, side);
  const header = childDiff(old.children.slice(0, 1), now.children.slice(0, 1), before, after, render);
  const rows = childDiff(old.children.slice(1), now.children.slice(1), before, after, render);
  return `<table><thead>${header}</thead><tbody>${rows}</tbody></table>`;
}

const parseCache = new Map<string, Parsed>();
function parsedOf(text: string): Parsed {
  let parsed = parseCache.get(text);
  if (!parsed) {
    parsed = parse(text);
    parseCache.set(text, parsed);
    if (parseCache.size > 50) parseCache.delete(parseCache.keys().next().value!);
  }
  return parsed;
}

export interface ProseRange {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

/**
 * The rendered change of one hunk: the blocks of each version that the hunk touches
 * (whole blocks, so a list or a code block is never cut in half), aligned and merged.
 * `base` is undefined for an added file and `head` for a removed one.
 */
export async function renderProseHunk(base: string | undefined, head: string | undefined, range: ProseRange, ctx: ProseContext): Promise<string> {
  const before = parsedOf(base ?? '');
  const after = parsedOf(head ?? '');
  const touches = (block: Block, start: number, count: number) => block.start <= start + Math.max(count, 1) - 1 && block.end >= start;
  const oldBlocks = base === undefined ? [] : before.blocks.filter((b) => touches(b, range.oldStart, range.oldLines));
  const newBlocks = head === undefined ? [] : after.blocks.filter((b) => touches(b, range.newStart, range.newLines));
  const ops = align(oldBlocks, newBlocks);
  const parts = await Promise.all(ops.map((op) => renderBlock(op, before, after, ctx)));
  return parts.join('');
}
