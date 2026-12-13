/**
 * Method chains in PHP and TypeScript syntax trees, as Laravel's `$table->string('x')->nullable()`
 * and Kysely's `db.schema.createTable('x').addColumn(…)` write a migration, and the literal
 * values of their arguments.
 */
import type { Node } from 'web-tree-sitter';

export interface Call {
  name: string;
  args: Node[];
  node: Node;
}

/** The calls of a chain, innermost first, and what the chain starts from. */
export interface Chain {
  root: Node;
  calls: Call[];
}

const named = (node: Node | null): Node[] => (node ? node.namedChildren.filter((c): c is Node => c !== null && c.type !== 'comment') : []);

/** A PHP chain: `$t->a()->b()` starts from `$t`; `Schema::a()->b()` from `Schema`, with `a` as its first call. */
export function phpChain(node: Node): Chain {
  const calls: Call[] = [];
  let current: Node = node;
  for (;;) {
    if (current.type === 'member_call_expression' || current.type === 'nullsafe_member_call_expression') {
      calls.unshift({ name: current.childForFieldName('name')?.text ?? '', args: named(current.childForFieldName('arguments')).map((a) => a.namedChildren.at(-1) ?? a), node: current });
      const object = current.childForFieldName('object');
      if (!object) break;
      current = object;
      continue;
    }
    if (current.type === 'scoped_call_expression') {
      calls.unshift({ name: current.childForFieldName('name')?.text ?? '', args: named(current.childForFieldName('arguments')).map((a) => a.namedChildren.at(-1) ?? a), node: current });
      current = current.childForFieldName('scope') ?? current;
    }
    break;
  }
  return { root: current, calls };
}

/** A TypeScript chain: `db.schema.createTable('x').execute()` starts from `db.schema`. */
export function tsChain(node: Node): Chain {
  const calls: Call[] = [];
  let current: Node = node;
  while (current.type === 'call_expression' || current.type === 'await_expression' || current.type === 'non_null_expression') {
    if (current.type !== 'call_expression') {
      current = current.namedChildren[0] ?? current;
      continue;
    }
    const callee = current.childForFieldName('function');
    if (callee?.type !== 'member_expression') break;
    calls.unshift({ name: callee.childForFieldName('property')?.text ?? '', args: named(current.childForFieldName('arguments')), node: current });
    current = callee.childForFieldName('object') ?? current;
  }
  return { root: current, calls };
}

/** The text of a string literal, a heredoc, a template without `${}`, or `sql\`…\``; undefined otherwise. */
export function literal(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  switch (node.type) {
    case 'string':
    case 'encapsed_string': {
      const text = node.text;
      const quote = text[0];
      if (quote !== '"' && quote !== "'") return undefined;
      return text.slice(1, -1).replace(new RegExp(`\\\\([\\\\${quote}])`, 'g'), '$1');
    }
    case 'heredoc':
    case 'nowdoc':
      return node.namedChildren.find((c) => c?.type === 'heredoc_body' || c?.type === 'nowdoc_body')?.text.replace(/^\s+/gm, '') ?? '';
    case 'template_string':
      // `${…}` parts stand in for values the migration computes.
      return node.text.slice(1, -1).replace(/\$\{[^}]*\}/g, '?');
    case 'integer':
    case 'float':
    case 'number':
    case 'boolean':
    case 'true':
    case 'false':
    case 'null':
      return node.text;
    case 'call_expression': {
      // Kysely's sql`now()` and sql.raw('…').
      const args = node.childForFieldName('arguments');
      if (args?.type === 'template_string') return literal(args);
      const callee = node.childForFieldName('function')?.text;
      if (callee === 'sql.raw' || callee === 'sql.lit' || callee === 'sql.id' || callee === 'sql.ref') return literal(named(args)[0]);
      return undefined;
    }
    default:
      return undefined;
  }
}

/** The values of an array literal (`['a', 'b']` or `["a", "b"]`), or of a single value as a list of one. */
export function literalList(node: Node | undefined): string[] {
  if (!node) return [];
  if (node.type === 'array_creation_expression' || node.type === 'array') {
    return named(node).flatMap((element) => {
      const value = literal(element.type === 'array_element_initializer' ? (element.namedChildren.at(-1) ?? undefined) : element);
      return value === undefined ? [] : [value];
    });
  }
  const value = literal(node);
  return value === undefined ? [] : [value];
}

/** The keys of a PHP array or a JS object literal: `['a' => 1]`, `{ a: 1 }`. */
export function literalKeys(node: Node | undefined): string[] {
  if (!node) return [];
  if (node.type === 'array_creation_expression') {
    return named(node).flatMap((element) => (element.namedChildren.length > 1 ? (literal(element.namedChildren[0] ?? undefined) ?? []) : []));
  }
  if (node.type === 'object') {
    return named(node).flatMap((pair) => {
      if (pair.type === 'shorthand_property_identifier') return [pair.text];
      const key = pair.childForFieldName('key');
      return key ? [literal(key) ?? key.text] : [];
    });
  }
  return [];
}

/** Every node of these types under `node`, in the order they are written; nested ones too. */
export function descendants(node: Node, types: ReadonlySet<string>): Node[] {
  const out: Node[] = [];
  const visit = (current: Node) => {
    if (types.has(current.type)) out.push(current);
    for (const child of current.namedChildren) if (child) visit(child);
  };
  visit(node);
  return out;
}

/** `$table->string('x')->nullable()` as `string('x')->nullable()`: a chain after its root, spaces squeezed. */
export const chainText = (chain: Chain, from = 0) => {
  const first = chain.calls[from];
  const last = chain.calls.at(-1);
  if (!first || !last) return '';
  const start = first.node.childForFieldName('name') ?? first.node.childForFieldName('function')?.childForFieldName('property') ?? first.node;
  return last.node.text.slice(start.startIndex - last.node.startIndex).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*(->|\.)\s*/g, '$1');
};
