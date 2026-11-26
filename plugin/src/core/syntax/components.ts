/**
 * Svelte and Vue components hold a script, a template and a style in one file. Each part is
 * read with its own grammar, at its place in the file so line numbers stay right, and the
 * results are put together as one file.
 */
import type { Node, Range } from 'web-tree-sitter';
import { errorLines, hash, rangeOf, type SyntaxEngine } from './engine.ts';
import { dedupe, expressionUses, extractCss, extractScript, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, SyntaxLanguage, Use } from './model.ts';

const attribute = (tag: Node | null | undefined, name: string) => tag?.namedChildren.find((a) => a.type === 'attribute' && a.firstNamedChild?.text === name);

const attributeValue = (node: Node | undefined) => {
  const value = node?.namedChildren.find((c) => c.type === 'quoted_attribute_value' || c.type === 'attribute_value');
  return value?.type === 'quoted_attribute_value' ? value.firstNamedChild : value;
};

/** The grammar for a `<script lang="…">` block. Plain JavaScript reads fine as TypeScript. */
function scriptGrammar(tag: Node | null | undefined): 'typescript' | 'tsx' {
  const lang = attributeValue(attribute(tag, 'lang'))?.text;
  return lang === 'tsx' || lang === 'jsx' ? 'tsx' : 'typescript';
}

const onLines = (line: number, lines: LineRanges) => lines.some(([a, b]) => line >= a && line <= b);

/**
 * Puts the parts' results together under one definition for the component itself, whose own
 * text is what the parts leave out: the template, mostly.
 */
function merge(language: SyntaxLanguage, name: string, text: string, parts: FileSyntax[], uses: Use[], errors: Array<[number, number]>): FileSyntax {
  const lines = text.split('\n');
  const definitions: FileSyntax['definitions'] = [];
  for (const part of parts) {
    const offset = definitions.length + 1;
    // `Button.props`, `Button.toggle`: what the component defines is named after it (style rules keep their selector).
    for (const def of part.definitions) definitions.push({ ...def, qname: def.kind === 'rule' || def.name.startsWith('--') ? def.qname : `${name}.${def.qname}`, parent: def.parent === undefined ? 0 : def.parent + offset });
  }
  const inChild = new Set<number>();
  for (const def of definitions) if (def.parent === 0) for (let line = def.start; line <= def.end; line += 1) inChild.add(line);
  const own = lines.filter((_, i) => !inChild.has(i + 1)).join('');
  definitions.unshift({
    kind: 'component',
    name,
    qname: name,
    start: 1,
    end: lines.length,
    declStart: 1,
    nameLine: 1,
    exported: true,
    signature: `<${name}>`,
    tokens: hash(text.replace(/\s+/g, '')),
    own: hash(own.replace(/\s+/g, '')),
    text: hash(text),
  });
  const seen = new Set<string>();
  const allErrors = [...errors, ...parts.flatMap((p) => p.errors)].filter(([a, b]) => !seen.has(`${a}-${b}`) && seen.add(`${a}-${b}`));
  return {
    language,
    definitions,
    imports: parts.flatMap((p) => p.imports),
    uses: dedupe([...parts.flatMap((p) => p.uses), ...uses]),
    errors: allErrors.sort((x, y) => x[0] - y[0]),
  };
}

/** The script and style blocks at the top of a component. */
function blocks(engine: SyntaxEngine, root: Node, text: string, useLines: UseLines, isModule: (tag: Node | null) => boolean): FileSyntax[] {
  const plain = typeof useLines === 'function' ? useLines([]) : useLines;
  const parts: FileSyntax[] = [];
  for (const node of root.namedChildren) {
    if (node.type !== 'script_element' && node.type !== 'style_element') continue;
    const raw = node.namedChildren.find((c) => c.type === 'raw_text');
    if (!raw) continue;
    const tag = node.firstNamedChild;
    if (node.type === 'style_element') parts.push(extractCss(engine, text, plain, [rangeOf(raw)]));
    else parts.push(extractScript(engine, scriptGrammar(tag), text, useLines, { component: !isModule(tag), ranges: [rangeOf(raw)] }));
  }
  return parts;
}

/** A capitalized tag is a component used in the template. */
function componentTags(root: Node, useLines: LineRanges, known?: Set<string>): Use[] {
  const uses: Use[] = [];
  for (const name of root.descendantsOfType('tag_name')) {
    if (name.parent?.type === 'end_tag') continue;
    const line = name.startPosition.row + 1;
    if (!onLines(line, useLines)) continue;
    let tag = name.text.split('.')[0]!;
    // Vue lets `<my-button>` stand for `MyButton`: only when the script imports that name.
    if (tag.includes('-') && known) {
      const pascal = tag.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase());
      if (!known.has(pascal)) continue;
      tag = pascal;
    }
    if (/^[A-Z]/.test(tag)) uses.push({ name: tag, line, kind: 'call' });
  }
  return uses;
}

/** A Svelte component: `<script>` (instance and module), the template's `{…}` expressions and `<style>`. */
export function extractSvelte(engine: SyntaxEngine, name: string, text: string, lines: UseLines): FileSyntax {
  const tree = engine.parse('svelte', text);
  try {
    const root = tree.rootNode;
    // The template is no definition: its uses are read on the lines given.
    const useLines = typeof lines === 'function' ? lines([]) : lines;
    const isModule = (tag: Node | null) => !!attribute(tag, 'module') || attributeValue(attribute(tag, 'context'))?.text === 'module';
    const parts = blocks(engine, root, text, lines, isModule);
    const expressions = useLines.length ? root.descendantsOfType('svelte_raw_text').map(rangeOf) : [];
    const uses = [...expressionUses(engine, text, expressions, useLines), ...componentTags(root, useLines)];
    return merge('svelte', name, text, parts, uses, errorLines(root));
  } finally {
    tree.delete();
  }
}

const VUE_DIRECTIVE = /^(?::|@|#|v-)/;

/** A Vue single-file component: `<script>` or `<script setup>`, the template's bindings and `<style>`. */
export function extractVue(engine: SyntaxEngine, name: string, text: string, lines: UseLines): FileSyntax {
  const tree = engine.parse('html', text);
  try {
    const root = tree.rootNode;
    const useLines = typeof lines === 'function' ? lines([]) : lines;
    const parts = blocks(engine, root, text, lines, () => false);
    const uses: Use[] = [];
    const template = root.namedChildren.find((n) => n.type === 'element' && n.firstNamedChild?.firstNamedChild?.text === 'template');
    if (template && useLines.length) {
      const lineStarts = [0];
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
      const point = (index: number) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (lineStarts[mid]! <= index) lo = mid;
          else hi = mid - 1;
        }
        return { row: lo, column: index - lineStarts[lo]! };
      };
      const span = (start: number, end: number): Range => ({ startIndex: start, endIndex: end, startPosition: point(start), endPosition: point(end) });
      const expressions: Range[] = [];
      for (const attr of template.descendantsOfType('attribute')) {
        if (!VUE_DIRECTIVE.test(attr.firstNamedChild?.text ?? '')) continue;
        const value = attributeValue(attr);
        if (value) expressions.push(rangeOf(value));
      }
      for (const node of template.descendantsOfType('text')) {
        for (const match of node.text.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
          const start = node.startIndex + match.index + 2;
          expressions.push(span(start, start + match[1]!.length));
        }
      }
      const imported = new Set(parts.flatMap((p) => p.imports.map((i) => i.local)));
      uses.push(...expressionUses(engine, text, expressions, useLines), ...componentTags(template, useLines, imported));
    }
    return merge('vue', name, text, parts, uses, errorLines(root));
  } finally {
    tree.delete();
  }
}
