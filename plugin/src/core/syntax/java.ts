/**
 * Java: classes, interfaces, enums, records and annotation types, with their methods,
 * constructors, fields and enum constants, nested types included. `public` and `protected`
 * members of an exported type are exported; interface members are public. The package is the
 * file's namespace, which is how `links.ts` reads imports and names from the same package.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, squeeze, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, localNames, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';

const TYPES: Record<string, SymbolKind> = {
  class_declaration: 'class',
  record_declaration: 'class',
  interface_declaration: 'interface',
  annotation_type_declaration: 'interface',
  enum_declaration: 'enum',
};

const isComment = (n: Node) => n.type === 'line_comment' || n.type === 'block_comment';
const modifiers = (node: Node) => node.namedChildren.find((c) => c.type === 'modifiers')?.children.map((c) => c.type) ?? [];

/** Definitions, imports and uses of a Java file. */
export function extractJava(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('java', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'java', root, '[(line_comment) (block_comment)] @c');
    const { raws, nameNodes, add } = definitionList(isComment);
    const sig = (start: number, end: number) => declaration(text, start, end, comments).replace(/\s*;$/, '');
    let namespace: string | undefined;

    const visitType = (node: Node, parent: number | undefined) => {
      const kind = TYPES[node.type];
      const nameNode = node.childForFieldName('name');
      if (!kind || !nameNode) return;
      const mods = modifiers(node);
      const outerType = parent !== undefined ? raws[parent]! : undefined;
      const inInterface = outerType?.kind === 'interface';
      const exported = outerType ? outerType.exported && (inInterface || mods.includes('public') || mods.includes('protected')) : mods.includes('public');
      const body = node.childForFieldName('body');
      const qname = outerType ? `${outerType.qname}.${nameNode.text}` : nameNode.text;
      const index = add({ kind, name: nameNode.text, qname, ...(parent !== undefined ? { parent } : {}), outer: node, nameNode, exported, signature: sig(node.startIndex, body?.startIndex ?? node.endIndex) });
      const members = body?.namedChildren.flatMap((c) => (c.type === 'enum_body_declarations' ? c.namedChildren : [c])) ?? [];
      for (const member of members) visitMember(member, index, kind === 'interface');
    };

    const visitMember = (member: Node, parent: number, inInterface: boolean) => {
      if (TYPES[member.type]) return visitType(member, parent);
      const owner = raws[parent]!;
      const mods = modifiers(member);
      const visible = inInterface ? !mods.includes('private') : mods.includes('public') || mods.includes('protected');
      const exported = owner.exported && visible;
      switch (member.type) {
        case 'method_declaration':
        case 'constructor_declaration':
        case 'compact_constructor_declaration':
        case 'annotation_type_element_declaration': {
          const nameNode = member.childForFieldName('name');
          if (!nameNode) return;
          const body = member.childForFieldName('body');
          add({ kind: 'method', name: nameNode.text, qname: `${owner.qname}.${nameNode.text}`, parent, outer: member, nameNode, exported, signature: sig(member.startIndex, body?.startIndex ?? member.endIndex) });
          return;
        }
        case 'field_declaration':
        case 'constant_declaration': {
          const declarators = member.childrenForFieldName('declarator');
          for (const declarator of declarators) {
            const nameNode = declarator.childForFieldName('name');
            if (!nameNode) continue;
            const value = declarator.childForFieldName('value');
            add({
              kind: 'field',
              name: nameNode.text,
              qname: `${owner.qname}.${nameNode.text}`,
              parent,
              outer: member,
              nameNode,
              // Interface constants are public.
              exported: owner.exported && (inInterface || visible),
              signature: declarators.length === 1 ? sig(member.startIndex, value?.startIndex ?? member.endIndex) : `${sig(member.startIndex, declarators[0]!.startIndex)} ${nameNode.text}`,
            });
          }
          return;
        }
        case 'enum_constant': {
          const nameNode = member.childForFieldName('name');
          if (nameNode) add({ kind: 'field', name: nameNode.text, qname: `${owner.qname}.${nameNode.text}`, parent, outer: member, nameNode, exported: owner.exported, signature: sig(member.startIndex, member.childForFieldName('body')?.startIndex ?? member.endIndex) });
          return;
        }
        default:
          return;
      }
    };

    for (const node of root.namedChildren) {
      if (node.type === 'package_declaration') namespace = squeeze(node.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier')?.text ?? '');
      else visitType(node, undefined);
    }

    const definitions = finish(text, raws, comments);
    return {
      language: 'java',
      definitions,
      imports: javaImports(root),
      uses: javaUses(engine, root, linesFor(useLines, definitions), nameNodes),
      errors: errorLines(root),
      ...(namespace ? { namespace } : {}),
    };
  } finally {
    tree.delete();
  }
}

/**
 * `import a.b.C;` brings in C from a.b, `import a.b.*;` every type of a.b, and
 * `import static a.b.C.m;` the member m of C. The source is the whole dotted name.
 */
function javaImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const node of root.namedChildren.filter((n) => n.type === 'import_declaration')) {
    const path = node.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
    if (!path) continue;
    const name = squeeze(path.text).replace(/\s/g, '');
    const line = node.startPosition.row + 1;
    const end = node.endPosition.row + 1;
    if (node.namedChildren.some((c) => c.type === 'asterisk')) out.push({ local: '*', imported: '*', source: name, line, end });
    else {
      const imported = name.split('.').pop()!;
      out.push({ local: imported, imported, source: name, line, end });
    }
  }
  return out;
}

/** Positions where an identifier is a name being bound, not a use. */
const JAVA_BINDINGS = new Set(['variable_declarator', 'formal_parameter', 'spread_parameter', 'catch_formal_parameter', 'inferred_parameters', 'enhanced_for_statement', 'labeled_statement', 'break_statement', 'continue_statement', 'resource', 'type_parameter', 'record_pattern_component', 'type_pattern']);

const JAVA_SCOPES = new Set(['method_declaration', 'constructor_declaration', 'compact_constructor_declaration', 'lambda_expression', 'static_initializer']);

/** Whether an identifier is a parameter or a variable being declared. */
function javaBinds(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (JAVA_BINDINGS.has(parent.type) && !hasField(parent, 'value', node) && !hasField(parent, 'type', node)) return true;
  return parent.type === 'lambda_expression' && hasField(parent, 'parameters', node);
}

function javaUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const isLocal = localNames(JAVA_SCOPES, javaBinds);
  for (const { node } of capturesOn(engine, 'java', '[(identifier) (type_identifier)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent || javaBinds(node)) continue;
    // A bare name a method binds itself is that local, whatever else has its name.
    if (node.type === 'identifier' && !hasField(parent, 'name', node) && !hasField(parent, 'field', node) && isLocal(node)) continue;
    let owner: string | undefined;
    let kind: UseKind | undefined;
    // In an import or the package line, only the name brought in counts.
    let inImport = false;
    for (let p: Node | null = parent; p && p.type !== 'program'; p = p.parent) {
      if (p.type === 'package_declaration') inImport = true;
      if (p.type === 'import_declaration') {
        inImport = true;
        const path = p.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
        const last = path?.type === 'scoped_identifier' ? path.childForFieldName('name') : path;
        if (last?.id === node.id && !p.namedChildren.some((c) => c.type === 'asterisk')) kind = 'import';
        break;
      }
    }
    if (inImport && kind !== 'import') continue;
    if (parent.type === 'method_invocation') {
      if (hasField(parent, 'name', node)) {
        kind = 'call';
        owner = ownerText(parent.childForFieldName('object'));
      }
    } else if (parent.type === 'field_access') {
      if (!hasField(parent, 'field', node)) continue;
      owner = ownerText(parent.childForFieldName('object'));
    } else if (parent.type === 'scoped_type_identifier' || parent.type === 'scoped_identifier') {
      // `Map.Entry`: the last name, with the rest as its owner.
      const names = parent.namedChildren.filter((c) => c.type === node.type);
      if (names.at(-1)?.id === node.id && names.length > 1) owner = ownerText(parent.namedChildren[0]);
    } else if (parent.type === 'method_reference') {
      if (parent.namedChildren[0]?.id !== node.id) owner = ownerText(parent.namedChildren[0]);
    }
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: kind ?? javaUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function javaUseKind(node: Node, parent: Node): UseKind {
  for (let p: Node | null = parent, child: Node = node, depth = 0; p && depth < 5; child = p, p = p.parent, depth += 1) {
    if (p.type === 'superclass' || p.type === 'super_interfaces' || p.type === 'extends_interfaces' || p.type === 'permits') return 'inheritance';
    if (p.type === 'marker_annotation' || p.type === 'annotation') return hasField(p, 'name', child) ? 'call' : 'reference';
    if (p.type === 'object_creation_expression') return hasField(p, 'type', child) ? 'call' : 'reference';
    if (p.type === 'block' || p.type === 'class_body' || p.type === 'argument_list') break;
  }
  if (node.type === 'type_identifier') return 'type';
  return 'reference';
}
