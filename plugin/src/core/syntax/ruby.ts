/**
 * Ruby: modules, classes, methods (instance and `self.`), constants and `attr_*` attributes.
 * Methods after a bare `private` or `protected`, or passed to one, are not exported. Constants
 * are global in Ruby, so `links.ts` reads `Shop::Cart` and a `Cart` inside `module Shop` by
 * their full names; `require_relative` only says which file is loaded.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, Use, UseKind } from './model.ts';

const isComment = (n: Node) => n.type === 'comment';
const ATTRIBUTES = new Set(['attr_reader', 'attr_writer', 'attr_accessor']);
const VISIBILITY = new Set(['private', 'protected', 'public']);
/** Calls in a class body that make the class take on a module. */
const MIXINS = new Set(['include', 'extend', 'prepend']);

/** `Cart` and `Shop::Cart` as written, with `::` as the separator. */
const constantPath = (node: Node | null | undefined) => node?.text.replace(/\s+/g, '').replace(/^::/, '') ?? '';
const symbolName = (node: Node) => node.text.replace(/^:/, '').replace(/^["']|["']$/g, '');

/** Definitions, imports and uses of a Ruby file. */
export function extractRuby(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('ruby', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'ruby', root, '(comment) @c');
    const { raws, nameNodes, add } = definitionList(isComment);
    const sig = (start: number, end: number) => declaration(text, start, end, comments).replace(/\s*;$/, '');

    /** `owner` is the enclosing class or module. */
    const visitBody = (statements: Node[], owner: number | undefined) => {
      let visible = true;
      const hidden = new Set<string>();
      const methods: number[] = [];
      const qualify = (name: string) => (owner === undefined ? name : `${raws[owner]!.qname}.${name}`);
      const ownerExported = owner === undefined || raws[owner]!.exported;
      for (const node of statements) {
        if (node.type === 'identifier' && VISIBILITY.has(node.text)) {
          visible = node.text === 'public';
          continue;
        }
        if (node.type === 'module' || node.type === 'class') {
          const nameNode = node.childForFieldName('name');
          if (!nameNode) continue;
          const path = constantPath(nameNode);
          const body = node.childForFieldName('body');
          const index = add({
            kind: node.type === 'module' ? 'module' : 'class',
            name: path.split('::').pop()!,
            qname: qualify(path.replaceAll('::', '.')),
            ...(owner !== undefined ? { parent: owner } : {}),
            outer: node,
            nameNode,
            exported: ownerExported,
            signature: sig(node.startIndex, body?.startIndex ?? node.endIndex),
          });
          visitBody(body?.namedChildren ?? [], index);
          continue;
        }
        if (node.type === 'singleton_class') {
          visitBody(node.childForFieldName('body')?.namedChildren ?? [], owner);
          continue;
        }
        if (node.type === 'method' || node.type === 'singleton_method') {
          // `private` does not reach `def self.x`.
          methods.push(defineMethod(node, owner, (visible || node.type === 'singleton_method') && ownerExported));
          continue;
        }
        if (node.type === 'assignment') {
          const left = node.childForFieldName('left');
          if (left?.type !== 'constant') continue;
          const right = node.childForFieldName('right');
          add({ kind: 'variable', name: left.text, qname: qualify(left.text), ...(owner !== undefined ? { parent: owner } : {}), outer: node, nameNode: left, exported: ownerExported, signature: sig(node.startIndex, right?.startIndex ?? node.endIndex) });
          continue;
        }
        if (node.type !== 'call' || node.childForFieldName('receiver')) continue;
        const method = node.childForFieldName('method')?.text ?? '';
        const args = node.childForFieldName('arguments')?.namedChildren ?? [];
        if (VISIBILITY.has(method)) {
          // `private def x` and `private :x, :y`.
          for (const arg of args) {
            if (arg.type === 'method') methods.push(defineMethod(arg, owner, method === 'public' && ownerExported, node));
            else if (arg.type === 'simple_symbol' && method !== 'public') hidden.add(symbolName(arg));
          }
        } else if (ATTRIBUTES.has(method) && owner !== undefined) {
          for (const arg of args.filter((a) => a.type === 'simple_symbol')) {
            const name = symbolName(arg);
            add({ kind: 'field', name, qname: qualify(name), parent: owner, outer: node, nameNode: arg, exported: visible && ownerExported, signature: `${method} :${name}` });
          }
        }
      }
      for (const index of methods) if (hidden.has(raws[index]!.name)) raws[index]!.exported = false;
    };

    const defineMethod = (node: Node, owner: number | undefined, exported: boolean, outer: Node = node): number => {
      const nameNode = node.childForFieldName('name')!;
      const name = nameNode.text;
      const object = node.type === 'singleton_method' ? node.childForFieldName('object') : null;
      // `def self.build` belongs to the class around it; `def Cart.build` to Cart.
      const prefix = object && object.type !== 'self' ? constantPath(object) : owner !== undefined ? raws[owner]!.qname : undefined;
      const body = node.childForFieldName('body');
      return add({
        kind: owner !== undefined || object ? 'method' : 'function',
        name,
        qname: prefix ? `${prefix.replaceAll('::', '.')}.${name}` : name,
        ...(owner !== undefined ? { parent: owner } : {}),
        outer,
        nameNode,
        exported,
        signature: sig(outer.startIndex, body?.startIndex ?? node.endIndex),
      });
    };

    visitBody(root.namedChildren, undefined);

    const definitions = finish(text, raws, comments);
    return { language: 'ruby', definitions, imports: rubyImports(root), uses: rubyUses(engine, root, linesFor(useLines, definitions), nameNodes), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

/** `require_relative "x"` and `require "x/y"`: the whole file is loaded, nothing is named. */
function rubyImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const call of root.descendantsOfType('call')) {
    if (call.childForFieldName('receiver')) continue;
    const method = call.childForFieldName('method')?.text;
    if (method !== 'require' && method !== 'require_relative') continue;
    const arg = call.childForFieldName('arguments')?.firstNamedChild;
    const content = arg?.type === 'string' && arg.namedChildren.length === 1 && arg.firstNamedChild?.type === 'string_content' ? arg.firstNamedChild.text : undefined;
    if (!content) continue;
    out.push({ local: '', imported: '*', source: method === 'require_relative' && !content.startsWith('.') ? `./${content}` : content, line: call.startPosition.row + 1, end: call.endPosition.row + 1 });
  }
  return out;
}

/** Positions where an identifier is a name being bound, not a use. */
const RUBY_BINDINGS = new Set([
  'method_parameters',
  'lambda_parameters',
  'block_parameters',
  'optional_parameter',
  'keyword_parameter',
  'splat_parameter',
  'hash_splat_parameter',
  'block_parameter',
  'destructured_parameter',
  'exception_variable',
  'for',
  'left_assignment_list',
  'destructured_left_assignment',
  'rest_assignment',
]);
const SCOPES = new Set(['method', 'singleton_method', 'block', 'do_block', 'lambda', 'program', 'class', 'module']);

/** The local variables of each method or block: a bare name that is one of them is not a method call. */
function localsOf(scope: Node, cache: Map<number, Set<string>>): Set<string> {
  let names = cache.get(scope.id);
  if (names) return names;
  names = new Set();
  const visit = (node: Node) => {
    for (const child of node.namedChildren) {
      if (child.type === 'identifier' && child.parent && (RUBY_BINDINGS.has(child.parent.type) || (child.parent.type === 'assignment' && hasField(child.parent, 'left', child)) || (child.parent.type === 'operator_assignment' && hasField(child.parent, 'left', child)))) names!.add(child.text);
      // Nested methods have their own variables; blocks see the method's.
      if (!(child.type === 'method' || child.type === 'singleton_method' || child.type === 'class' || child.type === 'module')) visit(child);
    }
  };
  visit(scope);
  cache.set(scope.id, names);
  return names;
}

function rubyUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const locals = new Map<number, Set<string>>();
  for (const { node } of capturesOn(engine, 'ruby', '[(identifier) (constant) (simple_symbol)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent) continue;
    let owner: string | undefined;
    let kind: UseKind = 'reference';
    if (node.type === 'simple_symbol') {
      // `before_action :authenticate`, `validate :total_positive`: a method named by a symbol.
      const call = parent.type === 'argument_list' ? parent.parent : undefined;
      if (call?.type !== 'call' || call.childForFieldName('receiver') || ATTRIBUTES.has(call.childForFieldName('method')?.text ?? '') || VISIBILITY.has(call.childForFieldName('method')?.text ?? '')) continue;
      uses.push({ name: node.text.slice(1), line: node.startPosition.row + 1, kind: 'reference' });
      continue;
    }
    if (node.type === 'identifier') {
      if (RUBY_BINDINGS.has(parent.type) && !hasField(parent, 'value', node)) continue;
      if ((parent.type === 'assignment' || parent.type === 'operator_assignment') && hasField(parent, 'left', node)) continue;
      if (parent.type === 'call' && hasField(parent, 'method', node)) {
        const name = node.text;
        if (name === 'require' || name === 'require_relative') continue;
        kind = 'call';
        owner = ownerText(parent.childForFieldName('receiver'));
      } else if (parent.type === 'pair' || parent.type === 'setter' || parent.type === 'singleton_method' || parent.type === 'method') continue;
      else {
        // A bare name is a method call unless the method or block around it assigns it.
        let scope: Node | null = parent;
        while (scope && !SCOPES.has(scope.type)) scope = scope.parent;
        if (scope && localsOf(scope, locals).has(node.text)) continue;
        if (VISIBILITY.has(node.text)) continue;
        kind = 'call';
      }
    } else {
      // A constant: a class, module or constant.
      if (parent.type === 'scope_resolution') {
        // `Shop` in `Shop::Cart` is the namespace `Cart` is looked up in: `Cart` is the use.
        if (!hasField(parent, 'name', node)) continue;
        owner = constantPath(parent.childForFieldName('scope')) || undefined;
      }
      const outer = parent.type === 'scope_resolution' && hasField(parent, 'name', node) ? parent : node;
      const holder = outer.parent;
      if (holder?.type === 'superclass') kind = 'inheritance';
      else if (holder?.type === 'argument_list' && holder.parent?.type === 'call' && !holder.parent.childForFieldName('receiver') && MIXINS.has(holder.parent.childForFieldName('method')?.text ?? '')) kind = 'inheritance';
      else if (holder?.type === 'call' && hasField(holder, 'receiver', outer) && holder.childForFieldName('method')?.text === 'new') kind = 'call';
      // The name of a class or module being reopened elsewhere is a definition, not a use.
      if ((holder?.type === 'class' || holder?.type === 'module') && hasField(holder, 'name', outer)) continue;
    }
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind, ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}
