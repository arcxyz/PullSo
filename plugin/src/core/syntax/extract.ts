/**
 * Reads definitions, imports and uses out of a syntax tree, one function per language family.
 * Definitions are only what a reviewer would look up by name: top-level declarations, class
 * members and namespace members. What sits inside a function body is that function's body.
 */
import type { Node, Range, Tree } from 'web-tree-sitter';
import { errorLines, hash, sliceWithout, squeeze, type Grammar, type SyntaxEngine } from './engine.ts';
import type { Definition, FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';

/** 1-based, inclusive line ranges whose uses are wanted (the PR's added lines). */
export type LineRanges = ReadonlyArray<readonly [number, number]>;

/** The lines to read uses on: given, or worked out from the definitions once they are known. */
export type UseLines = LineRanges | ((definitions: readonly Definition[]) => LineRanges);

export const linesFor = (useLines: UseLines, definitions: readonly Definition[]): LineRanges => (typeof useLines === 'function' ? useLines(definitions) : useLines);

/** A definition found in the tree, before its hashes are worked out. */
export interface Raw {
  kind: SymbolKind;
  name: string;
  qname: string;
  parent?: number;
  /** The node whose text is the definition: with its `export`, decorators or declaration keyword. */
  outer: Node;
  /** Where that text starts when it begins before `outer`: Rust attributes are siblings of their item. */
  from?: Node;
  /** Where it starts when that is no node at all: C++ macros the parser read as spaces. */
  start?: { index: number; row: number };
  /** Where the comment directly above it starts (or `outer`'s start). */
  docStartIndex: number;
  docStartRow: number;
  nameNode: Node;
  exported: boolean;
  signature: string;
}

const MAX_SIGNATURE = 2000;

/** Comment spans of the tree, as [startIndex, endIndex), sorted. */
export function commentSpans(engine: SyntaxEngine, grammar: Grammar, root: Node, source: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const { node } of engine.query(grammar, source).captures(root)) spans.push([node.startIndex, node.endIndex]);
  spans.sort((a, b) => a[0] - b[0]);
  return spans;
}

/** The comment block right above `node` (no blank line between), or `node` itself. */
export function docStart(node: Node, isComment: (n: Node) => boolean): Node {
  let first = node;
  let prev = node.previousSibling;
  while (prev && isComment(prev) && prev.endPosition.row >= first.startPosition.row - 1) {
    // A comment that ends a line of code belongs to that code, not to what follows.
    const before = prev.previousSibling;
    if (before && !isComment(before) && before.endPosition.row === prev.startPosition.row) break;
    first = prev;
    prev = prev.previousSibling;
  }
  return first;
}

/** `text[start, end)` with comments removed and spaces squeezed: a declaration as people read it. */
export function declaration(text: string, start: number, end: number, comments: Array<[number, number]>): string {
  const clean = squeeze(sliceWithout(text, start, end, comments))
    .replace(/\s*(?:\{|=>?|:)\s*$/, (m) => (m.includes('=>') ? ' =>' : ''))
    .trim();
  return clean.length > MAX_SIGNATURE ? `${clean.slice(0, MAX_SIGNATURE)}…` : clean;
}

/** Works out each definition's hashes and line numbers. */
export function finish(text: string, raws: Raw[], comments: Array<[number, number]>): Definition[] {
  const children = new Map<number, Raw[]>();
  raws.forEach((raw) => {
    if (raw.parent !== undefined) children.set(raw.parent, [...(children.get(raw.parent) ?? []), raw]);
  });
  return raws.map((raw, index) => {
    const { outer } = raw;
    const first = raw.from ?? outer;
    const startIndex = raw.start?.index ?? first.startIndex;
    const startRow = raw.start?.row ?? first.startPosition.row;
    const flat = sliceWithout(text, startIndex, outer.endIndex, comments).replace(/\s+/g, '');
    const skip = [...comments, ...(children.get(index) ?? []).map((c) => [c.docStartIndex, c.outer.endIndex] as [number, number])].sort((a, b) => a[0] - b[0]);
    const own = sliceWithout(text, startIndex, outer.endIndex, skip).replace(/\s+/g, '');
    return {
      kind: raw.kind,
      name: raw.name,
      qname: raw.qname,
      ...(raw.parent !== undefined ? { parent: raw.parent } : {}),
      start: raw.docStartRow + 1,
      // A node that takes the line break with it (a `#define`) ends on the line before.
      end: outer.endPosition.column === 0 && outer.endPosition.row > startRow ? outer.endPosition.row : outer.endPosition.row + 1,
      declStart: startRow + 1,
      nameLine: raw.nameNode.startPosition.row + 1,
      exported: raw.exported,
      signature: raw.signature,
      tokens: hash(flat),
      own: hash(own),
      text: hash(text.slice(raw.docStartIndex, outer.endIndex)),
    };
  });
}

/** Captures of `source` on the given lines only. */
export function capturesOn(engine: SyntaxEngine, grammar: Grammar, source: string, root: Node, lines: LineRanges) {
  const query = engine.query(grammar, source);
  return lines.flatMap(([a, b]) => query.captures(root, { startPosition: { row: a - 1, column: 0 }, endPosition: { row: b, column: 0 } }));
}

export const ownerText = (node: Node | null | undefined): string | undefined => {
  if (!node) return undefined;
  const text = node.text.replace(/\s+/g, '');
  return text.length <= 60 ? text : undefined;
};

/** Merges uses that repeat on the same line. */
export function dedupe(uses: Use[]): Use[] {
  const seen = new Set<string>();
  return uses.filter((u) => {
    const key = `${u.line}\0${u.name}\0${u.kind}\0${u.owner ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A list to add definitions to as a tree is walked. Each one starts at the comment block right
 * above it (or above `docNode`), and its name node is remembered so it is not read as a use.
 */
export function definitionList(isComment: (node: Node) => boolean) {
  const raws: Raw[] = [];
  const nameNodes = new Set<number>();
  const add = (raw: Omit<Raw, 'docStartIndex' | 'docStartRow'>, docNode: Node = raw.from ?? raw.outer): number => {
    const doc = docStart(docNode, isComment);
    raws.push({ ...raw, docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row });
    nameNodes.add(raw.nameNode.id);
    return raws.length - 1;
  };
  return { raws, nameNodes, add };
}

/**
 * Whether a bare name is a parameter or local variable of a function around it, which hides
 * any definition of that name. `scopes` are the node types of functions, `binds` tells a name
 * being bound. Each function is read once.
 */
export function localNames(scopes: ReadonlySet<string>, binds: (node: Node) => boolean, types: string[] = ['identifier']): (node: Node) => boolean {
  const cache = new Map<number, Set<string>>();
  const of = (scope: Node) => {
    let names = cache.get(scope.id);
    if (!names) {
      names = new Set(scope.descendantsOfType(types).filter(binds).map((n) => n.text));
      cache.set(scope.id, names);
    }
    return names;
  };
  return (node) => {
    for (let p = node.parent; p; p = p.parent) if (scopes.has(p.type) && of(p).has(node.text)) return true;
    return false;
  };
}

/** Whether `child` is the node in `node`'s `field`. */
export const hasField = (node: Node | null | undefined, field: string, child: Node) => node?.childForFieldName(field)?.id === child.id;

// --- TypeScript and JavaScript --------------------------------------------------------------

const TS_COMMENTS = '(comment) @c';
const TS_USES = '[(identifier) (type_identifier) (property_identifier) (shorthand_property_identifier)] @n';
/** JavaScript has no type names. */
const JS_USES = '[(identifier) (property_identifier) (shorthand_property_identifier)] @n';

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const CLASS_KINDS = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

export interface ScriptOptions {
  /** Inside a Svelte or Vue component: module declarations are the component's internals. */
  component?: boolean;
  /** Which parts of the text to parse (a component's `<script>` blocks). */
  ranges?: Range[];
}

/** Definitions, imports and uses of a TypeScript, TSX or JavaScript text. */
export function extractScript(engine: SyntaxEngine, grammar: 'typescript' | 'tsx' | 'javascript', text: string, useLines: UseLines, options: ScriptOptions = {}): FileSyntax {
  const tree = engine.parse(grammar, text, options.ranges);
  try {
    return readScript(engine, grammar, tree, text, useLines, options);
  } finally {
    tree.delete();
  }
}

function readScript(engine: SyntaxEngine, grammar: 'typescript' | 'tsx' | 'javascript', tree: Tree, text: string, useLines: UseLines, options: ScriptOptions): FileSyntax {
  const root = tree.rootNode;
  const comments = commentSpans(engine, grammar, root, TS_COMMENTS);
  const isComment = (n: Node) => n.type === 'comment';
  const jsx = grammar !== 'typescript';

  // Names exported apart from their declaration: `export { a, b as c }` and `export default a`.
  const exportedNames = new Set<string>();
  let defaultExport: string | undefined;
  for (const statement of root.namedChildren) {
    if (statement.type !== 'export_statement' || statement.childForFieldName('source')) continue;
    for (const clause of statement.namedChildren) {
      if (clause.type !== 'export_clause') continue;
      for (const spec of clause.namedChildren) {
        const name = spec.childForFieldName('name')?.text ?? '';
        exportedNames.add(name);
        if (spec.childForFieldName('alias')?.text === 'default') defaultExport = name;
      }
    }
    if (!statement.children.some((c) => c.type === 'default')) continue;
    const value = statement.childForFieldName('value');
    if (value?.type === 'identifier') exportedNames.add(value.text);
    defaultExport = value?.type === 'identifier' ? value.text : (statement.childForFieldName('declaration') ?? value)?.childForFieldName('name')?.text ?? 'default';
  }

  const raws: Raw[] = [];
  const nameNodes = new Set<number>();
  const add = (raw: Omit<Raw, 'docStartIndex' | 'docStartRow'>, docNode: Node): number => {
    const doc = docStart(docNode, isComment);
    raws.push({ ...raw, docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row });
    nameNodes.add(raw.nameNode.id);
    return raws.length - 1;
  };
  const sig = (start: number, end: number) => declaration(text, start, end, comments);
  const qualify = (parent: number | undefined, name: string) => (parent === undefined ? name : `${raws[parent]!.qname}.${name}`);

  /** `outer` is what carries the text (export statement or declaration); `node` is the declaration. */
  const visitDeclaration = (node: Node, outer: Node, exported: boolean, parent: number | undefined): void => {
    const top = parent === undefined || raws[parent]!.kind === 'namespace';
    switch (node.type) {
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_signature':
      case 'function_expression': {
        const nameNode = node.childForFieldName('name');
        const name = nameNode?.text ?? 'default';
        const body = node.childForFieldName('body');
        const component = jsx && /^[A-Z]/.test(name) && hasJsx(node);
        add(
          {
            kind: component ? 'component' : 'function',
            name,
            qname: qualify(parent, name),
            ...(parent !== undefined ? { parent } : {}),
            outer,
            nameNode: nameNode ?? node,
            exported: exported || (top && exportedNames.has(name)),
            signature: sig(outer.startIndex, body?.startIndex ?? outer.endIndex),
          },
          outer,
        );
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const nameNode = node.childForFieldName('name');
        const name = nameNode?.text ?? 'default';
        const body = node.childForFieldName('body');
        const index = add(
          {
            kind: 'class',
            name,
            qname: qualify(parent, name),
            ...(parent !== undefined ? { parent } : {}),
            outer,
            nameNode: nameNode ?? node,
            exported: exported || (top && exportedNames.has(name)),
            signature: sig(outer.startIndex, body?.startIndex ?? outer.endIndex),
          },
          outer,
        );
        if (body) for (const member of body.namedChildren) visitMember(member, index);
        return;
      }
      case 'interface_declaration':
      case 'type_alias_declaration':
      case 'enum_declaration': {
        const nameNode = node.childForFieldName('name');
        if (!nameNode) return;
        const kind: SymbolKind = node.type === 'interface_declaration' ? 'interface' : node.type === 'enum_declaration' ? 'enum' : 'type';
        add(
          {
            kind,
            name: nameNode.text,
            qname: qualify(parent, nameNode.text),
            ...(parent !== undefined ? { parent } : {}),
            outer,
            nameNode,
            exported: exported || (top && exportedNames.has(nameNode.text)),
            signature: sig(outer.startIndex, outer.endIndex),
          },
          outer,
        );
        return;
      }
      case 'lexical_declaration':
      case 'variable_declaration': {
        const declarators = node.namedChildren.filter((c) => c.type === 'variable_declarator');
        for (const declarator of declarators) {
          const nameNode = declarator.childForFieldName('name');
          const value = declarator.childForFieldName('value');
          // A component's interface: `let { a } = $props()` (Svelte 5), `const p = defineProps<…>()` (Vue).
          const macro = options.component ? componentMacro(value) : undefined;
          if (macro) {
            add({ kind: 'props', name: macro, qname: macro, outer: outer, nameNode: nameNode ?? declarator, exported: true, signature: sig(outer.startIndex, outer.endIndex) }, outer);
            continue;
          }
          if (nameNode?.type !== 'identifier') continue;
          const name = nameNode.text;
          const fn = value && FUNCTION_VALUES.has(value.type);
          const component = fn && jsx && /^[A-Z]/.test(name) && hasJsx(value);
          const carrier = declarators.length === 1 ? outer : declarator;
          // Svelte 4 props: `export let name` in a component.
          const prop = options.component && exported && node.text.startsWith('let');
          const end = fn ? (value.childForFieldName('body')?.startIndex ?? declarator.endIndex) : (value?.startIndex ?? declarator.endIndex);
          const keyword = carrier === outer ? '' : `${node.child(0)?.text ?? 'const'} `;
          add(
            {
              kind: prop ? 'props' : component ? 'component' : fn ? 'function' : 'variable',
              name,
              qname: qualify(parent, name),
              ...(parent !== undefined ? { parent } : {}),
              outer: carrier,
              nameNode,
              exported: exported || (top && exportedNames.has(name)),
              signature: keyword + sig(carrier.startIndex, end),
            },
            carrier,
          );
        }
        return;
      }
      case 'internal_module':
      case 'module': {
        const nameNode = node.childForFieldName('name');
        if (!nameNode) return;
        const name = nameNode.text.replace(/^['"]|['"]$/g, '');
        const body = node.childForFieldName('body');
        const index = add(
          { kind: 'namespace', name, qname: qualify(parent, name), ...(parent !== undefined ? { parent } : {}), outer, nameNode, exported: exported || node.parent?.type === 'ambient_declaration', signature: sig(outer.startIndex, body?.startIndex ?? outer.endIndex) },
          outer,
        );
        if (body) for (const statement of body.namedChildren) visitStatement(statement, index);
        return;
      }
      default:
        return;
    }
  };

  const visitMember = (member: Node, parent: number): void => {
    const cls = raws[parent]!;
    let kind: SymbolKind | undefined;
    if (member.type === 'method_definition' || member.type === 'abstract_method_signature' || member.type === 'method_signature') kind = 'method';
    else if (member.type === 'public_field_definition' || member.type === 'field_definition') kind = 'field';
    if (!kind) return;
    const nameNode = member.childForFieldName('name') ?? member.childForFieldName('property');
    if (!nameNode) return;
    const name = nameNode.text;
    const isPrivate = nameNode.type === 'private_property_identifier' || member.namedChildren.some((c) => c.type === 'accessibility_modifier' && c.text !== 'public');
    const body = member.childForFieldName('body');
    const value = member.childForFieldName('value');
    const end = kind === 'method' ? (body?.startIndex ?? member.endIndex) : (value?.startIndex ?? member.endIndex);
    add(
      { kind, name, qname: `${cls.qname}.${name}`, parent, outer: member, nameNode, exported: cls.exported && !isPrivate, signature: sig(member.startIndex, end) },
      member,
    );
  };

  const visitStatement = (statement: Node, parent: number | undefined): void => {
    if (options.component && parent === undefined) {
      // `defineProps<…>()` on its own line, and the `props` of a Vue options object.
      const macro = statement.type === 'expression_statement' ? componentMacro(statement.firstNamedChild) : undefined;
      if (macro) {
        add({ kind: 'props', name: macro, qname: macro, outer: statement, nameNode: statement, exported: true, signature: sig(statement.startIndex, statement.endIndex) }, statement);
        return;
      }
      const props = statement.type === 'export_statement' ? optionsProps(statement.childForFieldName('value')) : undefined;
      if (props) {
        add({ kind: 'props', name: 'props', qname: 'props', outer: props, nameNode: props.childForFieldName('key') ?? props, exported: true, signature: sig(props.startIndex, props.endIndex) }, props);
        return;
      }
    }
    if (statement.type === 'export_statement') {
      const declaration = statement.childForFieldName('declaration') ?? statement.childForFieldName('value');
      if (declaration) visitDeclaration(declaration, statement, true, parent);
      return;
    }
    if (statement.type === 'expression_statement' && statement.firstNamedChild?.type === 'internal_module') {
      visitDeclaration(statement.firstNamedChild, statement, false, parent);
      return;
    }
    if (statement.type === 'ambient_declaration') {
      for (const child of statement.namedChildren) visitDeclaration(child, statement, true, parent);
      return;
    }
    visitDeclaration(statement, statement, false, parent);
  };

  for (const statement of root.namedChildren) visitStatement(statement, undefined);

  const definitions = finish(text, raws, comments);
  if (options.component) for (const def of definitions) if (def.kind !== 'props') def.exported = false;

  return {
    language: grammar,
    definitions,
    imports: scriptImports(root),
    uses: scriptUses(engine, grammar, root, linesFor(useLines, definitions), nameNodes),
    errors: errorLines(root),
    ...(defaultExport ? { defaultExport } : {}),
  };
}

/** The calls that declare a Svelte or Vue component's props and events, and what each declares. */
const MACROS: Record<string, string> = { $props: 'props', defineProps: 'props', withDefaults: 'props', defineEmits: 'emits', defineModel: 'model' };

function componentMacro(value: Node | null | undefined): string | undefined {
  if (value?.type !== 'call_expression') return undefined;
  return MACROS[value.childForFieldName('function')?.text ?? ''];
}

/** The `props` entry of `export default { … }` or `export default defineComponent({ … })`. */
function optionsProps(value: Node | null | undefined): Node | undefined {
  const object = value?.type === 'call_expression' ? value.childForFieldName('arguments')?.firstNamedChild : value;
  if (object?.type !== 'object') return undefined;
  return object.namedChildren.find((pair) => pair.type === 'pair' && pair.childForFieldName('key')?.text.replace(/['"]/g, '') === 'props');
}

const hasJsx = (node: Node) => node.descendantsOfType(['jsx_element', 'jsx_self_closing_element', 'jsx_fragment']).length > 0;

const unquote = (node: Node | null | undefined) => node?.text.replace(/^['"`]|['"`]$/g, '');

function scriptImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const statement of root.namedChildren) {
    const sourceNode = statement.childForFieldName('source');
    if (!sourceNode) continue;
    const source = unquote(sourceNode) ?? '';
    const line = statement.startPosition.row + 1;
    const end = statement.endPosition.row + 1;
    if (statement.type === 'import_statement') {
      const clause = statement.namedChildren.find((c) => c.type === 'import_clause');
      if (!clause) out.push({ local: '', imported: '*', source, line, end });
      for (const part of clause?.namedChildren ?? []) {
        if (part.type === 'identifier') out.push({ local: part.text, imported: 'default', source, line, end });
        else if (part.type === 'namespace_import') {
          const local = part.namedChildren.find((c) => c.type === 'identifier')?.text;
          if (local) out.push({ local, imported: '*', source, line, end });
        } else if (part.type === 'named_imports') {
          for (const spec of part.namedChildren) {
            if (spec.type !== 'import_specifier') continue;
            const imported = spec.childForFieldName('name')?.text;
            if (!imported) continue;
            out.push({ local: spec.childForFieldName('alias')?.text ?? imported, imported, source, line, end });
          }
        }
      }
    } else if (statement.type === 'export_statement') {
      const clause = statement.namedChildren.find((c) => c.type === 'export_clause');
      if (!clause) out.push({ local: '*', imported: '*', source, line, end, reexport: true });
      for (const spec of clause?.namedChildren ?? []) {
        const imported = spec.childForFieldName('name')?.text;
        if (imported) out.push({ local: spec.childForFieldName('alias')?.text ?? imported, imported, source, line, end, reexport: true });
      }
    }
  }
  return out;
}

const BINDING_PARENTS = new Set([
  'variable_declarator',
  'required_parameter',
  'optional_parameter',
  'formal_parameters',
  'catch_clause',
  'labeled_statement',
  'break_statement',
  'continue_statement',
  'arrow_function',
  'import_specifier',
  'export_specifier',
  'namespace_import',
  'import_clause',
  'pair_pattern',
  'shorthand_property_identifier_pattern',
]);

/** Names used on the asked lines, with how each is used. */
function scriptUses(engine: SyntaxEngine, grammar: Grammar, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  for (const { node } of capturesOn(engine, grammar, grammar === 'javascript' ? JS_USES : TS_USES, root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent) continue;
    let owner: string | undefined;
    if (node.type === 'property_identifier') {
      // Only `x.name`: object keys, class members and JSX attributes are not uses.
      if (parent.type !== 'member_expression' || parent.childForFieldName('property')?.id !== node.id) continue;
      owner = ownerText(parent.childForFieldName('object'));
    } else if (node.type === 'identifier') {
      if (parent.type === 'import_specifier') {
        if (parent.childForFieldName('name')?.id !== node.id) continue;
      } else if (parent.type === 'import_clause' || parent.type === 'namespace_import') {
        // A default or namespace import binds a local name: the use is the import itself.
      } else if (BINDING_PARENTS.has(parent.type)) {
        const isValue = (parent.type === 'variable_declarator' && parent.childForFieldName('value')?.id === node.id) || (parent.type === 'arrow_function' && parent.childForFieldName('body')?.id === node.id);
        if (!isValue) continue;
      }
      if (parent.type === 'jsx_closing_element') continue;
      // `<div>` is an HTML element, `<Button>` a component.
      if ((parent.type === 'jsx_opening_element' || parent.type === 'jsx_self_closing_element') && /^[a-z]/.test(node.text)) continue;
    }
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: scriptUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function scriptUseKind(node: Node, parent: Node): UseKind {
  for (let p: Node | null = parent, depth = 0; p && depth < 6; p = p.parent, depth += 1) {
    if (p.type === 'import_statement') return 'import';
    if (p.type === 'class_heritage' || p.type === 'extends_clause' || p.type === 'implements_clause' || p.type === 'extends_type_clause') return 'inheritance';
    if (p.type === 'statement_block' || p.type === 'class_body' || p.type === 'arguments') break;
  }
  if (node.type === 'type_identifier') return 'type';
  const callee = parent.type === 'member_expression' && parent.childForFieldName('property')?.id === node.id ? parent : node;
  const holder = callee.parent;
  if (holder?.type === 'call_expression' && holder.childForFieldName('function')?.id === callee.id) return 'call';
  if (holder?.type === 'new_expression' && holder.childForFieldName('constructor')?.id === callee.id) return 'call';
  if (holder?.type === 'decorator') return 'call';
  if ((parent.type === 'jsx_opening_element' || parent.type === 'jsx_self_closing_element') && parent.childForFieldName('name')?.id === node.id) return 'call';
  return 'reference';
}

// --- Python ------------------------------------------------------------------------------------

const PY_COMMENTS = `
(comment) @c
(module . (expression_statement (string) @c))
(block . (expression_statement (string) @c))
`;

/** Definitions, imports and uses of a Python file. Docstrings count as comments. */
export function extractPython(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('python', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'python', root, PY_COMMENTS);
    const isComment = (n: Node) => n.type === 'comment';
    const raws: Raw[] = [];
    const nameNodes = new Set<number>();
    const sig = (start: number, end: number) => declaration(text, start, end, comments);
    const isPublic = (name: string) => !name.startsWith('_') || /^__\w+__$/.test(name);

    const visit = (statement: Node, parent: number | undefined) => {
      let outer = statement;
      let node = statement;
      if (statement.type === 'decorated_definition') node = statement.childForFieldName('definition') ?? statement;
      const inClass = parent !== undefined && raws[parent]!.kind === 'class';
      const parentExported = parent === undefined || raws[parent]!.exported;
      const doc = docStart(outer, isComment);
      const push = (raw: Omit<Raw, 'docStartIndex' | 'docStartRow'>) => {
        raws.push({ ...raw, docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row });
        nameNodes.add(raw.nameNode.id);
        return raws.length - 1;
      };
      if (node.type === 'function_definition' || node.type === 'class_definition') {
        const nameNode = node.childForFieldName('name');
        if (!nameNode) return;
        const name = nameNode.text;
        const body = node.childForFieldName('body');
        const kind: SymbolKind = node.type === 'class_definition' ? 'class' : inClass ? 'method' : 'function';
        const index = push({
          kind,
          name,
          qname: parent === undefined ? name : `${raws[parent]!.qname}.${name}`,
          ...(parent !== undefined ? { parent } : {}),
          outer,
          nameNode,
          exported: parentExported && isPublic(name),
          signature: sig(outer.startIndex, body?.startIndex ?? outer.endIndex),
        });
        if (kind === 'class' && body) for (const member of body.namedChildren) visit(member, index);
        return;
      }
      // Module constants and class attributes: `NAME = …`, `field: int = …`.
      if (statement.type === 'expression_statement' && (parent === undefined || inClass)) {
        const assignment = statement.firstNamedChild;
        if (assignment?.type !== 'assignment') return;
        const left = assignment.childForFieldName('left');
        if (left?.type !== 'identifier') return;
        const right = assignment.childForFieldName('right');
        push({
          kind: inClass ? 'field' : 'variable',
          name: left.text,
          qname: parent === undefined ? left.text : `${raws[parent]!.qname}.${left.text}`,
          ...(parent !== undefined ? { parent } : {}),
          outer,
          nameNode: left,
          exported: parentExported && isPublic(left.text),
          signature: sig(outer.startIndex, right?.startIndex ?? outer.endIndex),
        });
      }
    };
    for (const statement of root.namedChildren) visit(statement, undefined);

    const definitions = finish(text, raws, comments);
    return { language: 'python', definitions, imports: pythonImports(root), uses: pythonUses(engine, root, linesFor(useLines, definitions), nameNodes), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

function pythonImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  const statements = root.descendantsOfType(['import_from_statement', 'import_statement']);
  for (const statement of statements) {
    const line = statement.startPosition.row + 1;
    const end = statement.endPosition.row + 1;
    if (statement.type === 'import_from_statement') {
      const source = statement.childForFieldName('module_name')?.text ?? '';
      for (const name of statement.childrenForFieldName('name')) {
        if (name.type === 'aliased_import') {
          const imported = name.childForFieldName('name')?.text ?? '';
          out.push({ local: name.childForFieldName('alias')?.text ?? imported, imported, source, line, end });
        } else out.push({ local: name.text, imported: name.text, source, line, end });
      }
    } else {
      for (const name of statement.childrenForFieldName('name')) {
        if (name.type === 'aliased_import') out.push({ local: name.childForFieldName('alias')?.text ?? '', imported: '*', source: name.childForFieldName('name')?.text ?? '', line, end });
        else out.push({ local: name.text.split('.')[0]!, imported: '*', source: name.text, line, end });
      }
    }
  }
  return out;
}

const PY_BINDINGS = new Set(['parameters', 'lambda_parameters', 'default_parameter', 'typed_parameter', 'typed_default_parameter', 'keyword_argument', 'for_statement', 'for_in_clause', 'as_pattern_target', 'global_statement', 'nonlocal_statement']);

function pythonUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  for (const { node } of capturesOn(engine, 'python', '(identifier) @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent) continue;
    // A name being bound is not a use; the value or iterable next to it is.
    if (PY_BINDINGS.has(parent.type) && parent.childForFieldName('value')?.id !== node.id && parent.childForFieldName('right')?.id !== node.id) continue;
    if (parent.type === 'assignment' && parent.childForFieldName('left')?.id === node.id) continue;
    if (!pythonImportedName(node)) continue;
    let owner: string | undefined;
    if (parent.type === 'attribute') {
      if (parent.childForFieldName('attribute')?.id !== node.id) {
        // The object of `x.y` is used as itself.
      } else owner = ownerText(parent.childForFieldName('object'));
    }
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: pythonUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

/** In an import, only the names brought in count: not module paths, aliases or `__future__` flags. */
function pythonImportedName(node: Node): boolean {
  let child = node;
  for (let p = node.parent; p; child = p, p = p.parent) {
    if (p.type === 'future_import_statement' || p.type === 'import_statement') return false;
    if (p.type === 'import_from_statement') return p.childForFieldName('module_name')?.id !== child.id;
    if (p.type === 'aliased_import') {
      if (p.childForFieldName('alias')?.id === child.id) return false;
      continue;
    }
    if (p.type !== 'dotted_name') return true;
  }
  return true;
}

function pythonUseKind(node: Node, parent: Node): UseKind {
  for (let p: Node | null = parent, depth = 0; p && depth < 6; p = p.parent, depth += 1) {
    if (p.type === 'import_from_statement' || p.type === 'import_statement') return 'import';
    if (p.type === 'type') return 'type';
    if (p.type === 'argument_list' && p.parent?.type === 'class_definition') return 'inheritance';
    if (p.type === 'block' || p.type === 'call') break;
  }
  const callee = parent.type === 'attribute' && parent.childForFieldName('attribute')?.id === node.id ? parent : node;
  if (callee.parent?.type === 'call' && callee.parent.childForFieldName('function')?.id === callee.id) return 'call';
  if (callee.parent?.type === 'decorator') return 'call';
  return 'reference';
}

// --- PHP ---------------------------------------------------------------------------------------

const PHP_TYPES: Record<string, SymbolKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  trait_declaration: 'trait',
  enum_declaration: 'enum',
};

/** Definitions, imports and uses of a PHP file. */
export function extractPhp(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  const tree = engine.parse('php', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'php', root, '(comment) @c');
    const isComment = (n: Node) => n.type === 'comment';
    const raws: Raw[] = [];
    const nameNodes = new Set<number>();
    const sig = (start: number, end: number) => declaration(text, start, end, comments);
    let namespace: string | undefined;
    const isPublic = (node: Node) => !node.namedChildren.some((c) => c.type === 'visibility_modifier' && c.text !== 'public');

    const push = (raw: Omit<Raw, 'docStartIndex' | 'docStartRow'>, docNode: Node) => {
      const doc = docStart(docNode, isComment);
      raws.push({ ...raw, docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row });
      nameNodes.add(raw.nameNode.id);
      return raws.length - 1;
    };
    const visitMember = (member: Node, parent: number) => {
      const owner = raws[parent]!;
      const qualify = (name: string) => `${owner.qname}.${name}`;
      if (member.type === 'method_declaration') {
        const nameNode = member.childForFieldName('name');
        if (!nameNode) return;
        const body = member.childForFieldName('body');
        push({ kind: 'method', name: nameNode.text, qname: qualify(nameNode.text), parent, outer: member, nameNode, exported: owner.exported && isPublic(member), signature: sig(member.startIndex, body?.startIndex ?? member.endIndex) }, member);
      } else if (member.type === 'property_declaration') {
        for (const element of member.namedChildren.filter((c) => c.type === 'property_element')) {
          const nameNode = element.childForFieldName('name');
          if (!nameNode) continue;
          const value = element.childForFieldName('default_value');
          const single = member.namedChildren.filter((c) => c.type === 'property_element').length === 1;
          // `$total` is declared, `$this->total` reads it: the name is without the `$`.
          push(
            { kind: 'field', name: nameNode.text.replace(/^\$/, ''), qname: qualify(nameNode.text), parent, outer: single ? member : element, nameNode, exported: owner.exported && isPublic(member), signature: sig(member.startIndex, value ? value.startIndex : (single ? member : element).endIndex).replace(/\s*=$/, '') },
            single ? member : element,
          );
        }
      } else if (member.type === 'const_declaration') {
        for (const element of member.namedChildren.filter((c) => c.type === 'const_element')) {
          const nameNode = element.namedChildren.find((c) => c.type === 'name');
          if (!nameNode) continue;
          push({ kind: 'variable', name: nameNode.text, qname: qualify(nameNode.text), parent, outer: member, nameNode, exported: owner.exported && isPublic(member), signature: sig(member.startIndex, member.endIndex) }, member);
        }
      } else if (member.type === 'enum_case') {
        const nameNode = member.childForFieldName('name');
        if (nameNode) push({ kind: 'field', name: nameNode.text, qname: qualify(nameNode.text), parent, outer: member, nameNode, exported: owner.exported, signature: sig(member.startIndex, member.endIndex) }, member);
      }
    };
    const visit = (statement: Node) => {
      if (statement.type === 'namespace_definition') {
        namespace = statement.childForFieldName('name')?.text;
        const body = statement.childForFieldName('body');
        if (body) for (const child of body.namedChildren) visit(child);
        return;
      }
      const kind = PHP_TYPES[statement.type];
      if (kind) {
        const nameNode = statement.childForFieldName('name');
        if (!nameNode) return;
        const body = statement.childForFieldName('body');
        const index = push({ kind, name: nameNode.text, qname: nameNode.text, outer: statement, nameNode, exported: true, signature: sig(statement.startIndex, body?.startIndex ?? statement.endIndex) }, statement);
        if (body) for (const member of body.namedChildren) visitMember(member, index);
        return;
      }
      if (statement.type === 'function_definition') {
        const nameNode = statement.childForFieldName('name');
        if (!nameNode) return;
        const body = statement.childForFieldName('body');
        push({ kind: 'function', name: nameNode.text, qname: nameNode.text, outer: statement, nameNode, exported: true, signature: sig(statement.startIndex, body?.startIndex ?? statement.endIndex) }, statement);
      }
    };
    for (const statement of root.namedChildren) visit(statement);

    const definitions = finish(text, raws, comments);
    return {
      language: 'php',
      definitions,
      imports: phpImports(root),
      uses: phpUses(engine, root, linesFor(useLines, definitions), nameNodes),
      errors: errorLines(root),
      ...(namespace ? { namespace } : {}),
    };
  } finally {
    tree.delete();
  }
}

function phpImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const declaration of root.descendantsOfType('namespace_use_declaration')) {
    const line = declaration.startPosition.row + 1;
    const end = declaration.endPosition.row + 1;
    const prefix = declaration.namedChildren.find((c) => c.type === 'namespace_name')?.text;
    for (const clause of declaration.descendantsOfType('namespace_use_clause')) {
      const target = clause.namedChildren.find((c) => c.type === 'qualified_name' || c.type === 'name');
      if (!target) continue;
      const full = (prefix ? `${prefix}\\${target.text}` : target.text).replace(/^\\/, '');
      const imported = full.split('\\').pop()!;
      out.push({ local: clause.childForFieldName('alias')?.text ?? imported, imported, source: full, line, end });
    }
  }
  return out;
}

function phpUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  for (const { node } of capturesOn(engine, 'php', '(name) @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    let parent = node.parent;
    let current = node;
    // `App\Models\User` in code: the last part names the class.
    if (parent?.type === 'qualified_name') {
      if (parent.lastNamedChild?.id !== node.id) continue;
      current = parent;
      parent = parent.parent;
    }
    if (!parent || parent.type === 'variable_name' || parent.type === 'namespace_name' || parent.type === 'namespace_definition') continue;
    if (parent.type === 'method_declaration' || parent.type === 'function_definition' || parent.type === 'class_declaration') continue;
    let kind: UseKind = 'reference';
    let owner: string | undefined;
    if (parent.type === 'namespace_use_clause') {
      if (parent.childForFieldName('alias')?.id === current.id) continue;
      kind = 'import';
    }
    else if (parent.type === 'function_call_expression' && parent.childForFieldName('function')?.id === current.id) kind = 'call';
    else if (parent.type === 'object_creation_expression') kind = 'call';
    else if (parent.type === 'scoped_call_expression') {
      if (parent.childForFieldName('name')?.id === current.id) {
        kind = 'call';
        owner = ownerText(parent.childForFieldName('scope'));
      }
    } else if (parent.type === 'member_call_expression' || parent.type === 'nullsafe_member_call_expression') {
      if (parent.childForFieldName('name')?.id !== current.id) continue;
      kind = 'call';
      owner = ownerText(parent.childForFieldName('object'));
    } else if (parent.type === 'member_access_expression' || parent.type === 'nullsafe_member_access_expression') {
      if (parent.childForFieldName('name')?.id !== current.id) continue;
      owner = ownerText(parent.childForFieldName('object'));
    } else if (parent.type === 'class_constant_access_expression') {
      if (parent.firstNamedChild?.id !== current.id) owner = ownerText(parent.firstNamedChild);
    } else if (parent.type === 'named_type' || parent.type === 'optional_type' || parent.type === 'union_type') kind = 'type';
    else if (parent.type === 'base_clause' || parent.type === 'class_interface_clause' || parent.type === 'use_declaration') kind = 'inheritance';
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind, ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

// --- CSS ---------------------------------------------------------------------------------------

/** Rules, at-rules and custom properties of a stylesheet, and the custom properties it uses. */
export function extractCss(engine: SyntaxEngine, text: string, useLines: LineRanges, ranges?: Range[], prefix = ''): FileSyntax {
  const tree = engine.parse('css', text, ranges);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'css', root, '(comment) @c');
    const isComment = (n: Node) => n.type === 'comment';
    const raws: Raw[] = [];
    const nameNodes = new Set<number>();
    const push = (raw: Omit<Raw, 'docStartIndex' | 'docStartRow'>, docNode: Node) => {
      const doc = docStart(docNode, isComment);
      raws.push({ ...raw, docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row });
      nameNodes.add(raw.nameNode.id);
      return raws.length - 1;
    };
    const qualify = (parent: number | undefined, name: string) => (parent === undefined ? `${prefix}${name}` : `${raws[parent]!.qname} ${name}`);
    const visit = (node: Node, parent: number | undefined) => {
      const block = node.namedChildren.find((c) => c.type === 'block' || c.type === 'keyframe_block_list');
      if (node.type === 'rule_set') {
        const selectors = node.namedChildren.find((c) => c.type === 'selectors');
        if (!selectors) return;
        const name = squeeze(selectors.text);
        const index = push({ kind: 'rule', name, qname: qualify(parent, name), ...(parent !== undefined ? { parent } : {}), outer: node, nameNode: selectors, exported: false, signature: name }, node);
        for (const declaration of block?.namedChildren ?? []) {
          if (declaration.type === 'rule_set') visit(declaration, index);
          if (declaration.type !== 'declaration') continue;
          const property = declaration.namedChildren.find((c) => c.type === 'property_name');
          if (!property?.text.startsWith('--')) continue;
          push({ kind: 'variable', name: property.text, qname: property.text, parent: index, outer: declaration, nameNode: property, exported: false, signature: property.text }, declaration);
        }
        return;
      }
      if (node.type.endsWith('_statement') && node.type !== 'import_statement' && node.type !== 'charset_statement' && node.type !== 'namespace_statement') {
        const header = squeeze(text.slice(node.startIndex, block?.startIndex ?? node.endIndex));
        const index = push({ kind: 'rule', name: header, qname: qualify(parent, header), ...(parent !== undefined ? { parent } : {}), outer: node, nameNode: node, exported: false, signature: header }, node);
        if (node.type !== 'keyframes_statement') for (const child of block?.namedChildren ?? []) visit(child, index);
      }
    };
    for (const node of root.namedChildren) visit(node, undefined);

    const uses: Use[] = [];
    if (useLines.length) {
      for (const match of capturesOn(engine, 'css', '(call_expression (function_name) @f (arguments (plain_value) @v))', root, useLines)) {
        if (match.name !== 'v' || !match.node.text.startsWith('--')) continue;
        if (match.node.parent?.parent?.namedChildren[0]?.text !== 'var') continue;
        uses.push({ name: match.node.text, line: match.node.startPosition.row + 1, kind: 'reference' });
      }
    }
    // `@import "./modules/button.css";` and `@import url(…)`: the whole sheet is brought in.
    const imports: ImportBinding[] = root.namedChildren
      .filter((n) => n.type === 'import_statement')
      .flatMap((n) => {
        const value = n.namedChildren[0];
        const source = (value?.type === 'call_expression' ? value.namedChildren.find((c) => c.type === 'arguments')?.firstNamedChild : value)?.text.replace(/^['"]|['"]$/g, '');
        return source ? [{ local: '', imported: '*', source, line: n.startPosition.row + 1, end: n.endPosition.row + 1 }] : [];
      });
    return { language: 'css', definitions: finish(text, raws, comments), imports, uses: dedupe(uses), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

// --- JSON --------------------------------------------------------------------------------------

/** Keys this deep and no deeper are definitions: `scripts.build`, not every leaf of a big file. */
const JSON_DEPTH = 3;
const JSON_MAX_KEYS = 20_000;

/** Each object key, down to JSON_DEPTH levels, named by its path. */
export function extractJson(engine: SyntaxEngine, text: string): FileSyntax {
  const tree = engine.parse('json', text);
  try {
    const root = tree.rootNode;
    const raws: Raw[] = [];
    const visit = (object: Node, parent: number | undefined, depth: number) => {
      for (const pair of object.namedChildren) {
        if (pair.type !== 'pair' || raws.length >= JSON_MAX_KEYS) continue;
        const key = pair.childForFieldName('key');
        if (!key) continue;
        const name = key.text.replace(/^"|"$/g, '');
        const qname = parent === undefined ? name : `${raws[parent]!.qname}.${name}`;
        raws.push({ kind: 'key', name, qname, ...(parent !== undefined ? { parent } : {}), outer: pair, docStartIndex: pair.startIndex, docStartRow: pair.startPosition.row, nameNode: key, exported: false, signature: qname });
        const value = pair.childForFieldName('value');
        if (value?.type === 'object' && depth + 1 < JSON_DEPTH) visit(value, raws.length - 1, depth + 1);
      }
    };
    const top = root.firstNamedChild;
    if (top?.type === 'object') visit(top, undefined, 0);
    return { language: 'json', definitions: finish(text, raws, []), imports: [], uses: [], errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

// --- Bash --------------------------------------------------------------------------------------

/** Functions and top-level variables of a shell script, and the functions and variables it uses. */
export function extractBash(engine: SyntaxEngine, text: string, useLines: LineRanges): FileSyntax {
  const tree = engine.parse('bash', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'bash', root, '(comment) @c');
    const isComment = (n: Node) => n.type === 'comment';
    const raws: Raw[] = [];
    const nameNodes = new Set<number>();
    for (const statement of root.namedChildren) {
      const doc = docStart(statement, isComment);
      const base = { docStartIndex: doc.startIndex, docStartRow: doc.startPosition.row, exported: false, outer: statement };
      if (statement.type === 'function_definition') {
        const nameNode = statement.childForFieldName('name');
        if (!nameNode) continue;
        raws.push({ ...base, kind: 'function', name: nameNode.text, qname: nameNode.text, nameNode, signature: `${nameNode.text}()` });
        nameNodes.add(nameNode.id);
      } else {
        const assignment = statement.type === 'variable_assignment' ? statement : statement.type === 'declaration_command' ? statement.namedChildren.find((c) => c.type === 'variable_assignment') : undefined;
        const nameNode = assignment?.childForFieldName('name');
        if (!nameNode) continue;
        raws.push({ ...base, kind: 'variable', name: nameNode.text, qname: nameNode.text, nameNode, exported: statement.type === 'declaration_command', signature: `${nameNode.text}=` });
        nameNodes.add(nameNode.id);
      }
    }
    const uses: Use[] = [];
    if (useLines.length) {
      for (const { node, name } of capturesOn(engine, 'bash', '(command_name (word) @call) (simple_expansion (variable_name) @var) (expansion (variable_name) @var)', root, useLines)) {
        // `$1`, `$@` and `$?` are the shell's own.
        if (name === 'var' && !/^[A-Za-z_]/.test(node.text)) continue;
        uses.push({ name: node.text, line: node.startPosition.row + 1, kind: name === 'call' ? 'call' : 'reference' });
      }
    }
    return { language: 'bash', definitions: finish(text, raws, comments), imports: [], uses: dedupe(uses), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

// --- Template expressions ------------------------------------------------------------------------

const touches = (range: Range, lines: LineRanges) => lines.some(([a, b]) => range.startPosition.row + 1 <= b && range.endPosition.row + 1 >= a);

/** Uses in a component's template expressions (Svelte `{…}`, Vue `:attr="…"` and `{{ … }}`), each read as TypeScript. */
export function expressionUses(engine: SyntaxEngine, text: string, ranges: Range[], useLines: LineRanges): Use[] {
  const out: Use[] = [];
  for (const range of ranges) {
    if (!touches(range, useLines)) continue;
    const tree = engine.parse('typescript', text, [range]);
    try {
      out.push(...scriptUses(engine, 'typescript', tree.rootNode, useLines, new Set()));
    } finally {
      tree.delete();
    }
  }
  return out;
}
