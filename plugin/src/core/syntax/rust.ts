/**
 * Rust: items (functions, structs, enums, traits, type aliases, constants, modules, macros),
 * `impl` blocks with their methods (named after the type, `Cart.total`), and `use` imports.
 * A `pub` item is exported; trait members and trait impls are as public as the trait.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, squeeze, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, localNames, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';

const ITEMS: Record<string, SymbolKind> = {
  function_item: 'function',
  function_signature_item: 'function',
  struct_item: 'struct',
  union_item: 'struct',
  enum_item: 'enum',
  trait_item: 'trait',
  impl_item: 'impl',
  type_item: 'type',
  associated_type: 'type',
  const_item: 'variable',
  static_item: 'variable',
  mod_item: 'module',
  macro_definition: 'macro',
};

const isComment = (n: Node) => n.type === 'line_comment' || n.type === 'block_comment';

/** Where items sit: the file, a module, a trait or an impl block. */
interface Scope {
  kind: 'file' | 'mod' | 'trait' | 'impl';
  /** What members are named after: the module path, the trait, or the impl's type. */
  prefix?: string;
  exported: boolean;
  /** An `impl Trait for Type`: its members are as public as the trait. */
  traitImpl?: boolean;
}

/** `Cart` in `Cart<T>`, `&mut Cart`, `crate::shop::Cart`. */
export function rustTypeName(type: Node | null | undefined): string | undefined {
  let at = type ?? undefined;
  for (let depth = 0; at && depth < 6; depth += 1) {
    if (at.type === 'type_identifier' || at.type === 'identifier') return at.text;
    if (at.type === 'scoped_type_identifier' || at.type === 'scoped_identifier') at = at.childForFieldName('name') ?? undefined;
    else if (at.type === 'generic_type') at = at.childForFieldName('type') ?? undefined;
    else if (at.type === 'reference_type' || at.type === 'pointer_type') at = at.childForFieldName('type') ?? undefined;
    else return undefined;
  }
  return undefined;
}

const noSemicolon = (signature: string) => signature.replace(/\s*;$/, '');

/** Definitions, imports and uses of a Rust file. */
export function extractRust(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('rust', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'rust', root, '[(line_comment) (block_comment)] @c');
    const { raws, nameNodes, add } = definitionList(isComment);
    const sig = (start: number, end: number) => noSemicolon(declaration(text, start, end, comments));

    const visitItems = (items: Node[], parent: number | undefined, scope: Scope) => {
      // Attributes (`#[derive(…)]`, `#[test]`) are siblings of the item they belong to.
      let attributes: Node[] = [];
      for (const node of items) {
        if (node.type === 'attribute_item') {
          attributes.push(node);
          continue;
        }
        if (isComment(node)) continue;
        const from = attributes[0];
        attributes = [];
        visitItem(node, from, parent, scope);
      }
    };

    const visitItem = (node: Node, from: Node | undefined, parent: number | undefined, scope: Scope) => {
      if (node.type === 'foreign_mod_item') {
        const body = node.childForFieldName('body');
        if (body) visitItems(body.namedChildren, parent, scope);
        return;
      }
      let kind = ITEMS[node.type];
      if (!kind) return;
      const start = (from ?? node).startIndex;
      const pub = node.namedChildren.some((c) => c.type === 'visibility_modifier' && c.text === 'pub');
      const exported = scope.exported && (pub || scope.kind === 'trait' || (scope.kind === 'impl' && !!scope.traitImpl));
      const base = { ...(from ? { from } : {}), ...(parent !== undefined ? { parent } : {}), outer: node };
      const qualify = (name: string) => (scope.prefix ? `${scope.prefix}.${name}` : name);

      if (kind === 'impl') {
        const type = node.childForFieldName('type');
        const trait = node.childForFieldName('trait');
        const typeName = rustTypeName(type);
        if (!type || !typeName) return;
        const label = `impl ${trait ? `${squeeze(trait.text)} for ` : ''}${squeeze(type.text)}`;
        const body = node.childForFieldName('body');
        const index = add({ ...base, kind, name: label, qname: label, nameNode: type, exported: false, signature: sig(start, body?.startIndex ?? node.endIndex) });
        if (body) visitItems(body.namedChildren, index, { kind: 'impl', prefix: typeName, exported: scope.exported, traitImpl: !!trait });
        return;
      }

      const nameNode = node.childForFieldName('name');
      if (!nameNode) return;
      const name = nameNode.text;
      if (kind === 'function' && (scope.kind === 'impl' || scope.kind === 'trait')) kind = 'method';
      const body = node.childForFieldName('body');
      let end: number;
      if (kind === 'function' || kind === 'method' || kind === 'struct' || kind === 'enum' || kind === 'trait' || kind === 'module') end = body?.startIndex ?? node.endIndex;
      else if (kind === 'variable') end = node.childForFieldName('value')?.startIndex ?? node.endIndex;
      else if (kind === 'macro') end = nameNode.endIndex;
      else end = node.endIndex;
      const index = add({ ...base, kind, name, qname: qualify(name), nameNode, exported, signature: sig(start, end) });

      if (!body) return;
      if (kind === 'module') visitItems(body.namedChildren, index, { kind: 'mod', prefix: qualify(name), exported });
      else if (kind === 'trait') visitItems(body.namedChildren, index, { kind: 'trait', prefix: qualify(name), exported });
      else if (kind === 'struct' && body.type === 'field_declaration_list') {
        for (const field of body.namedChildren.filter((c) => c.type === 'field_declaration')) {
          const fieldName = field.childForFieldName('name');
          if (!fieldName) continue;
          const fieldPub = field.namedChildren.some((c) => c.type === 'visibility_modifier' && c.text === 'pub');
          add({ kind: 'field', name: fieldName.text, qname: `${qualify(name)}.${fieldName.text}`, parent: index, outer: field, nameNode: fieldName, exported: exported && fieldPub, signature: sig(field.startIndex, field.endIndex) });
        }
      } else if (kind === 'enum') {
        for (const variant of body.namedChildren.filter((c) => c.type === 'enum_variant')) {
          const variantName = variant.childForFieldName('name');
          if (variantName) add({ kind: 'field', name: variantName.text, qname: `${qualify(name)}.${variantName.text}`, parent: index, outer: variant, nameNode: variantName, exported, signature: sig(variant.startIndex, variant.endIndex) });
        }
      }
    };

    visitItems(root.namedChildren, undefined, { kind: 'file', exported: true });

    const definitions = finish(text, raws, comments);
    return { language: 'rust', definitions, imports: rustImports(root), uses: rustUses(engine, root, linesFor(useLines, definitions), nameNodes), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

/** The parts of a path, `crate::shop::Cart` → ["crate", "shop", "Cart"]. */
const segments = (node: Node | null | undefined): string[] => (node ? node.text.replace(/\s+/g, '').split('::').filter(Boolean) : []);

function rustImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const declaration of root.descendantsOfType('use_declaration')) {
    const line = declaration.startPosition.row + 1;
    const end = declaration.endPosition.row + 1;
    const reexport = declaration.namedChildren.some((c) => c.type === 'visibility_modifier' && c.text === 'pub');
    const push = (local: string, imported: string, path: string[]) => out.push({ local, imported, source: path.join('::'), line, end, ...(reexport ? { reexport } : {}) });
    const visit = (node: Node | null | undefined, prefix: string[]) => {
      if (!node) return;
      switch (node.type) {
        case 'identifier':
        case 'scoped_identifier': {
          const path = [...prefix, ...segments(node)];
          const last = path.pop();
          if (last && last !== 'self') push(last, last, path);
          // `use a::b::{self}` binds the module `b`.
          else if (last === 'self' && path.length) push(path.at(-1)!, '*', path);
          return;
        }
        case 'self':
          if (prefix.length) push(prefix.at(-1)!, '*', prefix);
          return;
        case 'use_as_clause': {
          const path = [...prefix, ...segments(node.childForFieldName('path'))];
          const imported = path.pop();
          const alias = node.childForFieldName('alias')?.text;
          if (imported && alias && alias !== '_') push(alias, imported, path);
          return;
        }
        case 'use_wildcard':
          push('*', '*', [...prefix, ...segments(node.namedChildren[0])]);
          return;
        case 'scoped_use_list':
          for (const item of node.childForFieldName('list')?.namedChildren ?? []) visit(item, [...prefix, ...segments(node.childForFieldName('path'))]);
          return;
        case 'use_list':
          for (const item of node.namedChildren) visit(item, prefix);
          return;
        default:
          return;
      }
    };
    visit(declaration.childForFieldName('argument'), []);
  }
  return out;
}

/** Nodes an identifier inside of binds a new name (`let (a, b)`, `Some(x) =>`, `|x|`). */
const PATTERNS = new Set([
  'tuple_pattern',
  'slice_pattern',
  'tuple_struct_pattern',
  'struct_pattern',
  'field_pattern',
  'ref_pattern',
  'mut_pattern',
  'captured_pattern',
  'or_pattern',
  'reference_pattern',
  'match_pattern',
  'closure_parameters',
]);
const BINDS = new Set(['let_declaration', 'parameter', 'for_expression', 'let_condition', 'closure_parameters', 'match_pattern', 'match_arm']);

function isBinding(node: Node): boolean {
  let at: Node = node;
  let parent = node.parent;
  while (parent && PATTERNS.has(parent.type)) {
    // `Some(x)`, `Point { x, .. }`: the type is a use; the names in it are bound.
    if ((parent.type === 'tuple_struct_pattern' || parent.type === 'struct_pattern') && hasField(parent, 'type', at)) return false;
    if (parent.type === 'match_pattern' || parent.type === 'closure_parameters') return true;
    at = parent;
    parent = parent.parent;
  }
  if (!parent) return false;
  if (parent.type === 'let_declaration' || parent.type === 'for_expression' || parent.type === 'let_condition' || parent.type === 'parameter') return hasField(parent, 'pattern', at);
  return at !== node && BINDS.has(parent.type);
}

/** In a `use`, only the names brought in count: not the path in front of them, nor an alias. */
function importedName(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (parent.type === 'use_list' || parent.type === 'use_declaration') return true;
  if (parent.type === 'use_as_clause') return hasField(parent, 'path', node);
  if (parent.type === 'scoped_identifier' && hasField(parent, 'name', node)) {
    const up = parent.parent;
    return up?.type === 'use_list' || up?.type === 'use_declaration' || (up?.type === 'use_as_clause' && hasField(up, 'path', parent));
  }
  return false;
}

const SKIP_PARENTS = new Set(['lifetime', 'label', 'type_parameter', 'constrained_type_parameter', 'field_initializer', 'field_declaration', 'function_signature_item', 'self_parameter', 'mod_item', 'macro_definition', 'extern_crate_declaration']);

const RUST_SCOPES = new Set(['function_item', 'closure_expression']);

function rustUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const isLocal = localNames(RUST_SCOPES, isBinding);
  for (const { node } of capturesOn(engine, 'rust', '[(identifier) (type_identifier) (field_identifier)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent || SKIP_PARENTS.has(parent.type)) continue;
    let inUse = false;
    for (let p: Node | null = parent, depth = 0; p && depth < 8; p = p.parent, depth += 1) {
      if (p.type === 'use_declaration') inUse = true;
    }
    if (inUse && !importedName(node)) continue;
    let owner: string | undefined;
    if (node.type === 'field_identifier') {
      if (parent.type !== 'field_expression' || !hasField(parent, 'field', node)) continue;
      owner = ownerText(parent.childForFieldName('value'));
    } else if ((parent.type === 'scoped_identifier' || parent.type === 'scoped_type_identifier') && hasField(parent, 'name', node)) {
      if (!inUse) owner = ownerText(parent.childForFieldName('path'));
    } else if (node.type === 'identifier' && !inUse && (isBinding(node) || isLocal(node))) continue;
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: inUse ? 'import' : rustUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function rustUseKind(node: Node, parent: Node): UseKind {
  const outer = (parent.type === 'scoped_identifier' || parent.type === 'scoped_type_identifier' || parent.type === 'field_expression') && hasField(parent, parent.type === 'field_expression' ? 'field' : 'name', node) ? parent : node;
  let holder = outer.parent;
  let at = outer;
  // `f::<T>()` and `Vec::<u8>::new()`: the turbofish wraps the callee.
  if (holder?.type === 'generic_function') {
    at = holder;
    holder = holder.parent;
  }
  if (holder?.type === 'call_expression' && hasField(holder, 'function', at)) return 'call';
  if (holder?.type === 'macro_invocation' && hasField(holder, 'macro', at)) return 'call';
  if (holder?.type === 'struct_expression' && hasField(holder, 'name', at)) return 'call';
  for (let p: Node | null = holder, child: Node = at, depth = 0; p && depth < 4; child = p, p = p.parent, depth += 1) {
    if (p.type === 'impl_item') return hasField(p, 'trait', child) ? 'inheritance' : 'type';
    if (p.type === 'trait_bounds' && p.parent?.type === 'trait_item') return 'inheritance';
    if (p.type === 'block' || p.type === 'arguments' || p.type === 'declaration_list') break;
  }
  if (node.type === 'type_identifier') return 'type';
  return 'reference';
}
