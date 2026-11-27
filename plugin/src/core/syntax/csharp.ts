/**
 * C#: classes, structs, interfaces, enums, records and delegates, with their methods,
 * constructors, properties, fields, events and enum members, nested types included. `public`
 * and `protected` members of an exported type are exported; interface members are public. The
 * namespace is the file's, which is how `links.ts` reads `using` directives and names from the
 * same namespace.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, localNames, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';

const TYPES: Record<string, SymbolKind> = {
  class_declaration: 'class',
  record_declaration: 'class',
  struct_declaration: 'struct',
  record_struct_declaration: 'struct',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  delegate_declaration: 'type',
};

const isComment = (n: Node) => n.type === 'comment';
const modifiersOf = (node: Node) => node.namedChildren.filter((c) => c.type === 'modifier').map((c) => c.text);
const qualified = (node: Node | null | undefined) => node?.text.replace(/\s+/g, '') ?? '';

/** Definitions, imports and uses of a C# file. */
export function extractCsharp(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('csharp', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'csharp', root, '(comment) @c');
    const { raws, nameNodes, add } = definitionList(isComment);
    const sig = (start: number, end: number) => declaration(text, start, end, comments).replace(/\s*;$/, '');
    let namespace: string | undefined;

    const visitType = (node: Node, parent: number | undefined) => {
      let kind = TYPES[node.type];
      const nameNode = node.childForFieldName('name');
      if (!kind || !nameNode) return;
      if (node.type === 'record_declaration' && node.children.some((c) => c.type === 'struct')) kind = 'struct';
      const mods = modifiersOf(node);
      const outerType = parent !== undefined ? raws[parent]! : undefined;
      const visible = mods.includes('public') || mods.includes('protected') || outerType?.kind === 'interface';
      const exported = (outerType ? outerType.exported : true) && visible;
      const body = node.childForFieldName('body');
      const qname = outerType ? `${outerType.qname}.${nameNode.text}` : nameNode.text;
      const index = add({ kind, name: nameNode.text, qname, ...(parent !== undefined ? { parent } : {}), outer: node, nameNode, exported, signature: sig(node.startIndex, body?.startIndex ?? node.endIndex) });
      for (const member of body?.namedChildren ?? []) visitMember(member, index, kind === 'interface');
    };

    const visitMember = (member: Node, parent: number, inInterface: boolean) => {
      if (TYPES[member.type]) return visitType(member, parent);
      const owner = raws[parent]!;
      const mods = modifiersOf(member);
      const exported = owner.exported && (inInterface ? !mods.includes('private') : mods.includes('public') || mods.includes('protected'));
      const addMember = (kind: SymbolKind, nameNode: Node, name: string, end: number) =>
        add({ kind, name, qname: `${owner.qname}.${name}`, parent, outer: member, nameNode, exported, signature: sig(member.startIndex, end) });
      switch (member.type) {
        case 'method_declaration':
        case 'constructor_declaration':
        case 'destructor_declaration': {
          const nameNode = member.childForFieldName('name');
          if (!nameNode) return;
          const body = member.childForFieldName('body');
          const name = member.type === 'destructor_declaration' ? `~${nameNode.text}` : nameNode.text;
          addMember('method', nameNode, name, member.namedChildren.find((c) => c.type === 'constructor_initializer')?.startIndex ?? body?.startIndex ?? member.endIndex);
          return;
        }
        case 'operator_declaration':
        case 'conversion_operator_declaration': {
          const body = member.childForFieldName('body');
          const operator = member.childForFieldName('operator')?.text ?? member.childForFieldName('type')?.text ?? '';
          addMember('method', member, `operator ${operator}`.trim(), body?.startIndex ?? member.endIndex);
          return;
        }
        case 'property_declaration':
        case 'indexer_declaration':
        case 'event_declaration': {
          const nameNode = member.childForFieldName('name');
          const name = member.type === 'indexer_declaration' ? 'this[]' : nameNode?.text;
          if (!name) return;
          const value = member.childForFieldName('value') ?? member.childForFieldName('accessors');
          addMember('field', nameNode ?? member, name, value?.startIndex ?? member.endIndex);
          return;
        }
        case 'field_declaration':
        case 'event_field_declaration': {
          const variables = member.namedChildren.find((c) => c.type === 'variable_declaration');
          const declarators = variables?.namedChildren.filter((c) => c.type === 'variable_declarator') ?? [];
          for (const declarator of declarators) {
            const nameNode = declarator.childForFieldName('name');
            if (!nameNode) continue;
            const value = declarator.namedChildren.find((c) => c.id !== nameNode.id && c.type !== 'bracketed_argument_list');
            const end = declarators.length === 1 ? (value?.startIndex ?? member.endIndex) : declarators[0]!.startIndex;
            add({
              kind: 'field',
              name: nameNode.text,
              qname: `${owner.qname}.${nameNode.text}`,
              parent,
              outer: member,
              nameNode,
              exported,
              signature: `${sig(member.startIndex, end).replace(/\s*=$/, '')}${declarators.length === 1 ? '' : ` ${nameNode.text}`}`,
            });
          }
          return;
        }
        case 'enum_member_declaration': {
          const nameNode = member.childForFieldName('name');
          if (nameNode) add({ kind: 'field', name: nameNode.text, qname: `${owner.qname}.${nameNode.text}`, parent, outer: member, nameNode, exported: owner.exported, signature: sig(member.startIndex, member.endIndex) });
          return;
        }
        default:
          return;
      }
    };

    const visit = (nodes: Node[], prefix: string) => {
      for (const node of nodes) {
        if (node.type === 'namespace_declaration' || node.type === 'file_scoped_namespace_declaration') {
          const name = [prefix, qualified(node.childForFieldName('name'))].filter(Boolean).join('.');
          // The innermost namespace of the first ones the file opens.
          if (namespace === undefined || name.startsWith(`${namespace}.`)) namespace = name;
          const body = node.childForFieldName('body');
          if (body) visit(body.namedChildren, name);
          // A file-scoped namespace holds what follows it in the file.
          else prefix = name;
        } else visitType(node, undefined);
      }
    };
    visit(root.namedChildren, '');

    const definitions = finish(text, raws, comments);
    return {
      language: 'csharp',
      definitions,
      imports: csharpImports(root),
      uses: csharpUses(engine, root, linesFor(useLines, definitions), nameNodes),
      errors: errorLines(root),
      ...(namespace ? { namespace } : {}),
    };
  } finally {
    tree.delete();
  }
}

/**
 * `using A.B;` brings in every type of the namespace A.B (local "*"), `using static A.B.C;`
 * the members of C, and `using M = A.B.C;` names C (or a namespace) M.
 */
function csharpImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  const directives = root.descendantsOfType('using_directive').filter((d) => d.parent?.type === 'compilation_unit' || d.parent?.type === 'declaration_list' || d.parent?.type === 'namespace_declaration');
  for (const directive of directives) {
    const target = directive.namedChildren.filter((c) => c.type === 'qualified_name' || c.type === 'identifier' || c.type === 'generic_name').at(-1);
    if (!target) continue;
    const source = qualified(target);
    const alias = directive.childForFieldName('name');
    const line = directive.startPosition.row + 1;
    const end = directive.endPosition.row + 1;
    if (alias && alias.id !== target.id) out.push({ local: alias.text, imported: source.split('.').pop()!, source, line, end });
    else out.push({ local: '*', imported: '*', source, line, end });
  }
  return out;
}

/** Positions where an identifier is a name being bound, not a use. */
const CS_BINDINGS = new Set([
  'variable_declarator',
  'parameter',
  'catch_declaration',
  'foreach_statement',
  'labeled_statement',
  'goto_statement',
  'type_parameter',
  'single_variable_designation',
  'tuple_element',
  'anonymous_object_creation_expression',
  'name_colon',
  'name_equals',
  'implicit_parameter',
  'from_clause',
  'let_clause',
  'join_into_clause',
  'query_continuation',
]);

/** Wrappers a type name sits in. */
const TYPE_WRAPPERS = new Set(['generic_name', 'qualified_name', 'nullable_type', 'array_type', 'pointer_type', 'ref_type', 'type_argument_list', 'tuple_element', 'tuple_type']);

/** Climbs from a name through the qualified names it is part of: `Acme.Db` in `using Acme.Db;`. */
function climb(node: Node): { top: Node; holder: Node | null } {
  let top = node;
  let holder = node.parent;
  while (holder && (holder.type === 'qualified_name' || holder.type === 'generic_name' || holder.type === 'type_argument_list')) {
    top = holder;
    holder = holder.parent;
  }
  return { top, holder };
}

const CS_SCOPES = new Set(['method_declaration', 'constructor_declaration', 'local_function_statement', 'lambda_expression', 'accessor_declaration', 'operator_declaration']);

/** Whether an identifier is a parameter or a variable being declared. */
function csharpBinds(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (CS_BINDINGS.has(parent.type) && !hasField(parent, 'type', node)) return true;
  return parent.type === 'lambda_expression' && hasField(parent, 'parameters', node);
}

function csharpUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const isLocal = localNames(CS_SCOPES, csharpBinds);
  for (const { node } of capturesOn(engine, 'csharp', '(identifier) @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent || csharpBinds(node)) continue;
    // A bare name a method binds itself is that local, whatever else has its name.
    if (!((parent.type === 'member_access_expression' || parent.type === 'qualified_name') && hasField(parent, 'name', node)) && isLocal(node)) continue;
    const { top, holder } = climb(node);
    if ((holder?.type === 'namespace_declaration' || holder?.type === 'file_scoped_namespace_declaration') && hasField(holder, 'name', top)) continue;
    if (holder?.type === 'using_directive') {
      // Only the type or namespace brought in counts, not the path in front of it nor the alias.
      const last = top.type === 'qualified_name' ? top.childForFieldName('name') : top;
      if (last?.id === node.id && !hasField(holder, 'name', node)) uses.push({ name: node.text, line: node.startPosition.row + 1, kind: 'import' });
      continue;
    }
    let owner: string | undefined;
    if (parent.type === 'member_access_expression') {
      if (!hasField(parent, 'name', node)) {
        // The object of `x.y` is used as itself.
      } else owner = ownerText(parent.childForFieldName('expression'));
    } else if (parent.type === 'qualified_name' && hasField(parent, 'name', node)) owner = ownerText(parent.childForFieldName('qualifier'));
    else if (parent.type === 'generic_name' && parent.parent?.type === 'member_access_expression' && hasField(parent.parent, 'name', parent)) owner = ownerText(parent.parent.childForFieldName('expression'));
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: csharpUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function csharpUseKind(node: Node, parent: Node): UseKind {
  let at: Node = node;
  let holder: Node | null = parent;
  // `x.Name` and `Name<T>` stand for the name.
  if ((holder.type === 'member_access_expression' && hasField(holder, 'name', at)) || (holder.type === 'generic_name' && holder.firstNamedChild?.id === at.id) || (holder.type === 'qualified_name' && hasField(holder, 'name', at))) {
    at = holder;
    holder = holder.parent;
    if (holder?.type === 'member_access_expression' && hasField(holder, 'name', at)) {
      at = holder;
      holder = holder.parent;
    }
  }
  if (holder?.type === 'invocation_expression' && hasField(holder, 'function', at)) return 'call';
  if (holder?.type === 'object_creation_expression' && hasField(holder, 'type', at)) return 'call';
  if (holder?.type === 'attribute' && hasField(holder, 'name', at)) return 'call';
  for (let p: Node | null = holder, child: Node = at, depth = 0; p && depth < 6; child = p, p = p.parent, depth += 1) {
    if (p.type === 'base_list') return 'inheritance';
    if (p.type === 'type_parameter_constraint' || p.type === 'type_argument_list') return 'type';
    if (hasField(p, 'type', child) || hasField(p, 'returns', child)) return 'type';
    if (!TYPE_WRAPPERS.has(p.type)) break;
  }
  return 'reference';
}
