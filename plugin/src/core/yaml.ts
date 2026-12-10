// A YAML document as plain values, read with the tree-sitter grammar PullSo already loads for
// the syntax analysis. Scalars stay strings: `on`, `yes` and `1.10` keep the text the file has,
// which is what a reviewer compares.
import type { Node } from 'web-tree-sitter';
import type { SyntaxEngine } from './syntax/engine.ts';

export type YamlValue = string | null | YamlValue[] | { [key: string]: YamlValue };

const QUOTED = new Set(['double_quote_scalar', 'single_quote_scalar']);

/** The content node of a `block_node` or `flow_node`, past its anchor and tag. */
function content(node: Node): Node | undefined {
  if (node.type !== 'block_node' && node.type !== 'flow_node') return node;
  return node.namedChildren.find((c) => c.type !== 'anchor' && c.type !== 'tag') ?? undefined;
}

const anchorOf = (node: Node) => node.namedChildren.find((c) => c.type === 'anchor')?.namedChildren.find((c) => c.type === 'anchor_name')?.text;

function unquote(node: Node): string {
  const inner = node.text.slice(1, -1);
  if (node.type === 'single_quote_scalar') return inner.replaceAll("''", "'");
  return inner.replace(/\\(["\\/nt0]|u[0-9a-fA-F]{4})/g, (_, c: string) =>
    c === 'n' ? '\n' : c === 't' ? '\t' : c === '0' ? '\0' : c.startsWith('u') ? String.fromCharCode(parseInt(c.slice(1), 16)) : c,
  );
}

/** A `|` or `>` scalar: its lines without the common indentation, folded for `>`. */
function blockScalar(node: Node): string {
  const [header = '', ...rest] = node.text.split('\n');
  const lines = rest.map((l) => l.replace(/\r$/, ''));
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  const body = lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
  while (body.length && !body.at(-1)!.trim()) body.pop();
  if (header.trim().startsWith('>')) return body.reduce((text, line) => (!text ? line : line && !text.endsWith('\n') ? `${text} ${line}` : `${text}\n${line}`), '');
  return body.join('\n');
}

class Reader {
  readonly anchors = new Map<string, YamlValue>();

  value(node: Node | null | undefined): YamlValue {
    if (!node) return null;
    const inner = content(node);
    const value = inner ? this.content(inner) : null;
    const anchor = node.type === 'block_node' || node.type === 'flow_node' ? anchorOf(node) : undefined;
    if (anchor) this.anchors.set(anchor, value);
    return value;
  }

  private content(node: Node): YamlValue {
    switch (node.type) {
      case 'plain_scalar':
        return node.text.trim();
      case 'double_quote_scalar':
      case 'single_quote_scalar':
        return unquote(node);
      case 'block_scalar':
        return blockScalar(node);
      case 'alias':
        return this.anchors.get(node.namedChildren.find((c) => c.type === 'alias_name')?.text ?? '') ?? null;
      case 'block_sequence':
        return node.namedChildren.filter((c) => c.type === 'block_sequence_item').map((item) => this.value(item.namedChildren[0]));
      case 'flow_sequence':
        return node.namedChildren.map((c) => (c.type === 'flow_pair' ? this.pairs([c]) : this.value(c)));
      case 'block_mapping':
      case 'flow_mapping':
        return this.pairs(node.namedChildren);
      default:
        return null;
    }
  }

  /** Key-value pairs as an object; `<<` merges the mapping it points at, as most readers do. */
  private pairs(nodes: Node[]): { [key: string]: YamlValue } {
    const result: { [key: string]: YamlValue } = {};
    for (const pair of nodes) {
      if (pair.type === 'flow_node') {
        const key = this.value(pair);
        if (typeof key === 'string') result[key] = null;
        continue;
      }
      if (pair.type !== 'block_mapping_pair' && pair.type !== 'flow_pair') continue;
      const keyNode = pair.childForFieldName('key');
      const key = this.value(keyNode);
      const value = this.value(pair.childForFieldName('value'));
      if (key === '<<' && keyNode && !QUOTED.has(content(keyNode)?.type ?? '')) {
        for (const source of Array.isArray(value) ? value : [value]) {
          if (source && typeof source === 'object' && !Array.isArray(source)) for (const [k, v] of Object.entries(source)) if (!(k in result)) result[k] = v;
        }
        continue;
      }
      if (typeof key === 'string') result[key] = value;
    }
    return result;
  }
}

/**
 * The first document of a YAML text as plain values, or undefined when the text is not YAML
 * PullSo can read (a syntax error, or no document).
 */
export function parseYaml(engine: SyntaxEngine, text: string): YamlValue | undefined {
  const tree = engine.parse('yaml', text);
  try {
    const root = tree.rootNode;
    if (root.hasError) return undefined;
    const document = root.namedChildren.find((c) => c.type === 'document');
    const node = document?.namedChildren.find((c) => c.type === 'block_node' || c.type === 'flow_node');
    return node ? new Reader().value(node) : undefined;
  } finally {
    tree.delete();
  }
}
