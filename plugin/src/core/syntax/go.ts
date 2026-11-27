/**
 * Go: functions, methods (named after their receiver's type), types with their fields and
 * interface methods, constants and variables. A capitalised name is exported. Imports name
 * packages, which are folders: `links.ts` reads `store.Open` through the folder.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, localNames, ownerText, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';
import type { SyntaxEngine } from './engine.ts';

const exported = (name: string) => /^\p{Lu}/u.test(name);

/** The type a method's receiver names: `Store` in `(s *Store)` and `(s Store[T])`. */
function receiverType(method: Node): Node | undefined {
  const parameter = method.childForFieldName('receiver')?.namedChildren.find((c) => c.type === 'parameter_declaration');
  let type = parameter?.childForFieldName('type') ?? undefined;
  while (type && (type.type === 'pointer_type' || type.type === 'generic_type' || type.type === 'parenthesized_type')) type = type.namedChildren.find((c) => c.type !== 'type_arguments') ?? undefined;
  return type?.type === 'type_identifier' ? type : undefined;
}

/** The name a method's body calls its receiver by: `s` in `func (s *Store) Total()`. */
function receiverName(method: Node): string | undefined {
  const parameter = method.childForFieldName('receiver')?.namedChildren.find((c) => c.type === 'parameter_declaration');
  return parameter?.childForFieldName('name')?.text;
}

/** Definitions, imports and uses of a Go file. */
export function extractGo(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('go', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'go', root, '(comment) @c');
    const { raws, nameNodes, add } = definitionList((n) => n.type === 'comment');
    const sig = (start: number, end: number) => declaration(text, start, end, comments);
    let pkg: string | undefined;

    for (const node of root.namedChildren) {
      switch (node.type) {
        case 'package_clause':
          pkg = node.namedChildren[0]?.text;
          break;
        case 'function_declaration': {
          const nameNode = node.childForFieldName('name');
          if (!nameNode) break;
          const body = node.childForFieldName('body');
          add({ kind: 'function', name: nameNode.text, qname: nameNode.text, outer: node, nameNode, exported: exported(nameNode.text), signature: sig(node.startIndex, body?.startIndex ?? node.endIndex) });
          break;
        }
        case 'method_declaration': {
          const nameNode = node.childForFieldName('name');
          if (!nameNode) break;
          const type = receiverType(node)?.text;
          const body = node.childForFieldName('body');
          add({
            kind: 'method',
            name: nameNode.text,
            qname: type ? `${type}.${nameNode.text}` : nameNode.text,
            outer: node,
            nameNode,
            exported: exported(nameNode.text) && (!type || exported(type)),
            signature: sig(node.startIndex, body?.startIndex ?? node.endIndex),
          });
          break;
        }
        case 'type_declaration': {
          const specs = node.namedChildren.filter((c) => c.type === 'type_spec' || c.type === 'type_alias');
          for (const spec of specs) {
            const nameNode = spec.childForFieldName('name');
            if (!nameNode) continue;
            const type = spec.childForFieldName('type');
            const kind: SymbolKind = type?.type === 'struct_type' ? 'struct' : type?.type === 'interface_type' ? 'interface' : 'type';
            const carrier = specs.length === 1 ? node : spec;
            // A struct's or interface's members are definitions of their own; a type's whole text is its declaration.
            const members = type?.type === 'struct_type' ? type.namedChildren.find((c) => c.type === 'field_declaration_list') : type?.type === 'interface_type' ? type : undefined;
            const end = members ? members.startIndex + Math.max(0, members.text.indexOf('{')) : carrier.endIndex;
            const name = nameNode.text;
            const index = add({ kind, name, qname: name, outer: carrier, nameNode, exported: exported(name), signature: `${carrier === node ? '' : 'type '}${sig(carrier.startIndex, end)}` });
            for (const member of members?.namedChildren ?? []) {
              if (member.type === 'field_declaration') {
                const names = member.childrenForFieldName('name');
                // An embedded type is a field named after the type.
                const embedded = names.length ? [] : [embeddedName(member.childForFieldName('type'))].filter((n): n is Node => !!n);
                for (const field of [...names, ...embedded]) {
                  add({ kind: 'field', name: field.text, qname: `${name}.${field.text}`, parent: index, outer: member, nameNode: field, exported: exported(name) && exported(field.text), signature: sig(member.startIndex, member.childForFieldName('tag')?.startIndex ?? member.endIndex) });
                }
              } else if (member.type === 'method_elem') {
                const field = member.childForFieldName('name');
                if (field) add({ kind: 'method', name: field.text, qname: `${name}.${field.text}`, parent: index, outer: member, nameNode: field, exported: exported(name) && exported(field.text), signature: sig(member.startIndex, member.endIndex) });
              }
            }
          }
          break;
        }
        case 'const_declaration':
        case 'var_declaration': {
          const keyword = node.type === 'const_declaration' ? 'const' : 'var';
          const specs = node.descendantsOfType(node.type === 'const_declaration' ? 'const_spec' : 'var_spec').filter((s) => s.parent?.id === node.id || s.parent?.parent?.id === node.id);
          for (const spec of specs) {
            const names = spec.childrenForFieldName('name');
            const value = spec.childForFieldName('value');
            for (const nameNode of names) {
              const carrier = specs.length === 1 && names.length === 1 ? node : spec;
              add({
                kind: 'variable',
                name: nameNode.text,
                qname: nameNode.text,
                outer: carrier,
                nameNode,
                exported: exported(nameNode.text),
                signature: `${carrier === node ? '' : `${keyword} `}${sig(carrier.startIndex, value?.startIndex ?? carrier.endIndex)}`,
              });
            }
          }
          break;
        }
        default:
          break;
      }
    }

    const definitions = finish(text, raws, comments);
    return {
      language: 'go',
      definitions,
      imports: goImports(root),
      uses: goUses(engine, root, linesFor(useLines, definitions), nameNodes),
      errors: errorLines(root),
      ...(pkg ? { namespace: pkg } : {}),
    };
  } finally {
    tree.delete();
  }
}

function embeddedName(type: Node | null | undefined): Node | undefined {
  let at = type ?? undefined;
  while (at && at.type !== 'type_identifier') at = at.type === 'qualified_type' ? (at.childForFieldName('name') ?? undefined) : (at.namedChildren.find((c) => c.type !== 'type_arguments') ?? undefined);
  return at;
}

/** The name a package is used by when its import gives none: the path's last part, without a major version. */
export function goPackageName(path: string): string {
  const parts = path.split('/');
  let last = parts.pop() ?? path;
  if (/^v\d+$/.test(last) && parts.length) last = parts.pop()!;
  return last.replace(/\.v\d+$/, '').replace(/^go-|-go$/g, '').replace(/[^\w]/g, '_');
}

function goImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const declaration of root.namedChildren.filter((n) => n.type === 'import_declaration')) {
    for (const spec of declaration.descendantsOfType('import_spec')) {
      const path = spec.childForFieldName('path')?.text.replace(/^["`]|["`]$/g, '');
      if (!path) continue;
      const name = spec.childForFieldName('name');
      // `import . "x"` brings its names in as they are; `import _ "x"` only runs the package.
      const local = name?.type === 'dot' ? '*' : name?.type === 'blank_identifier' ? '' : (name?.text ?? goPackageName(path));
      out.push({ local, imported: '*', source: path, line: spec.startPosition.row + 1, end: spec.endPosition.row + 1 });
    }
  }
  return out;
}

/** Positions where an identifier is a name being bound, not a use. */
const GO_BINDINGS = new Set(['parameter_declaration', 'variadic_parameter_declaration', 'type_parameter_declaration', 'range_clause', 'labeled_statement', 'label_name', 'const_spec', 'var_spec', 'type_spec', 'import_spec', 'field_declaration', 'method_elem']);

const GO_SCOPES = new Set(['function_declaration', 'method_declaration', 'func_literal']);

/** Whether an identifier is a name being bound (a parameter, `x :=`, `for k, v := range`), not a use. */
function goBinds(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (GO_BINDINGS.has(parent.type) && !hasField(parent, 'value', node) && !hasField(parent, 'right', node) && !hasField(parent, 'type', node)) return true;
  const statement = parent.parent;
  return parent.type === 'expression_list' && (statement?.type === 'short_var_declaration' || statement?.type === 'range_clause') && hasField(statement, 'left', parent);
}

function goUses(engine: SyntaxEngine, root: Node, lines: ReturnType<typeof linesFor>, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const isLocal = localNames(GO_SCOPES, goBinds);
  const receivers = new Map<number, string | undefined>();
  /** The receiver name of the method around a node, if any. */
  const receiverAround = (node: Node): string | undefined => {
    for (let p = node.parent; p; p = p.parent) {
      if (p.type === 'method_declaration') {
        if (!receivers.has(p.id)) receivers.set(p.id, receiverName(p));
        return receivers.get(p.id);
      }
      if (p.type === 'function_declaration') return undefined;
    }
    return undefined;
  };
  for (const { node } of capturesOn(engine, 'go', '[(identifier) (type_identifier) (field_identifier)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent) continue;
    let owner: string | undefined;
    if (node.type === 'identifier') {
      if (goBinds(node) || isLocal(node)) continue;
      // `Item{Name: "a"}` names a field of the literal's type.
      if (parent.type === 'literal_element' && parent.parent?.type === 'keyed_element' && hasField(parent.parent, 'key', parent)) continue;
    } else if (node.type === 'field_identifier') {
      if (parent.type !== 'selector_expression' || !hasField(parent, 'field', node)) continue;
      const operand = parent.childForFieldName('operand');
      owner = operand?.type === 'identifier' && operand.text === receiverAround(node) ? 'self' : ownerText(operand);
    } else if (parent.type === 'qualified_type') {
      if (!hasField(parent, 'name', node)) continue;
      owner = parent.childForFieldName('package')?.text;
    }
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: goUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function goUseKind(node: Node, parent: Node): UseKind {
  // `pkg.Type` and `x.Field` stand for the name after the dot.
  const outer = (parent.type === 'qualified_type' && hasField(parent, 'name', node)) || (parent.type === 'selector_expression' && hasField(parent, 'field', node)) ? parent : node;
  const holder = outer.parent;
  if (holder?.type === 'call_expression' && hasField(holder, 'function', outer)) return 'call';
  if (holder?.type === 'composite_literal' && hasField(holder, 'type', outer)) return 'call';
  // An embedded struct field or interface: the type takes on what the embedded one has.
  for (let p: Node | null = holder, at: Node = outer, depth = 0; p && depth < 4; at = p, p = p.parent, depth += 1) {
    if (p.type === 'field_declaration' && !p.childForFieldName('name') && hasField(p, 'type', at)) return 'inheritance';
    if (p.type === 'type_elem' && p.parent?.type === 'interface_type') return 'inheritance';
    if (p.type === 'block' || p.type === 'argument_list') break;
  }
  if (node.type === 'type_identifier') return 'type';
  return 'reference';
}
