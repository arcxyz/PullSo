/**
 * C++ and C: functions, classes, structs, unions, enums, typedefs and aliases, macros, and the
 * members of each class, in namespaces and `#if` blocks too. A method defined outside its class
 * (`int Cart::total() {…}`) is named after it, `Cart.total`. Names in a namespace are exported
 * unless `static` or in an anonymous namespace; class members unless private. `#include "x.h"`
 * brings in the whole header.
 *
 * The grammar does not expand macros, and a macro where C++ has a keyword or an attribute
 * (`FMT_CONSTEXPR inline auto f()`, `int g() const LIFETIMEBOUND;`, a line `FMT_BEGIN_NAMESPACE`)
 * can leave much of a file unread. When the parse has errors, the file is parsed again with such
 * macros blanked out, and the parse that reads more lines is kept. Names, declarations and
 * hashes always come from the file as written.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, hasField, linesFor, localNames, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, SymbolKind, Use, UseKind } from './model.ts';

const isComment = (n: Node) => n.type === 'comment';

/** A name in capitals, as macros are written: `FMT_API`, `LIFETIMEBOUND`. */
const MACRO = String.raw`[A-Z][A-Z0-9_]+[A-Z0-9_]`;
/** The arguments of a macro, with one level of parentheses inside: `(warning(push))`. */
const ARGS = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`;
/** What can follow macros that stand for specifiers at the start of a declaration. */
const DECLARES = String.raw`(?:inline|static|constexpr|consteval|constinit|virtual|explicit|extern|friend|auto|void|bool|char|wchar_t|int|long|short|unsigned|signed|float|double|const|volatile|class|struct|union|enum|template|typename|typedef|using|namespace|operator)\b|std::|[A-Za-z_~][\w:]*(?:<[^;\n]*>)?[ \t*&]+[A-Za-z_~]|~?[A-Za-z_][\w:]*[ \t]*\(`;
const MACRO_PATTERNS = [
  // A line with only a macro: `FMT_BEGIN_NAMESPACE`, `Q_OBJECT`, `FMT_PRAGMA_GCC(optimize("Og"))`. Not
  // one a block follows, `BOOST_AUTO_TEST_CASE(name)` and `{` on the next line: that reads as a function.
  new RegExp(String.raw`^[ \t]*(${MACRO}(?:[ \t]*${ARGS})?)[ \t]*(?:\/\/[^\n]*)?(?=\r?\n(?!\s*\{)|(?![\s\S]))`, 'gm'),
  // Macros before a declaration: `FMT_CONSTEXPR inline auto fg(…)`, `template <class T> FMT_API int f(…)`.
  new RegExp(String.raw`^[ \t]*(?:template[ \t]*<[^\n]*?>[ \t]*)?((?:${MACRO}(?:${ARGS})?[ \t]+)+)(?=${DECLARES})`, 'gm'),
  // A macro between the type and the name: `btck_Block* BITCOINKERNEL_WARN_UNUSED_RESULT btck_block_create(`.
  new RegExp(String.raw`[\w>][*&]+[ \t]*(${MACRO}[ \t]+)(?=[A-Za-z_]\w*[ \t]*\()`, 'g'),
  // Macros after a declarator: `Txid& GetHash() const LIFETIMEBOUND {`, `void f() EXCLUSIVE_LOCKS_REQUIRED(cs);`.
  new RegExp(String.raw`\)\s*(?:(?:const|noexcept|override|final|volatile|&&?)\s*)*((?:${MACRO}(?:[ \t]*\((?:[^()]|\([^()]*\))*\))?\s*)+)(?=[;{:=]|override\b|final\b|->|//|/\*)`, 'g'),
];

/** The text with macros that stand for keywords or attributes replaced by spaces, line breaks kept. */
export function blankMacros(text: string): string {
  let out = text;
  for (const pattern of MACRO_PATTERNS) {
    out = out.replace(pattern, (match: string, macros: string) => {
      const at = match.lastIndexOf(macros);
      return match.slice(0, at) + macros.replace(/[^\n]/g, ' ') + match.slice(at + macros.length);
    });
  }
  return out;
}

/** How many lines a parse leaves unread. */
const unread = (root: Node) => errorLines(root).reduce((n, [a, b]) => n + b - a + 1, 0);

/** Wrappers around a declared name: `*p`, `&r`, `a[3]`, `(*f)`. */
const WRAPPERS = new Set(['pointer_declarator', 'reference_declarator', 'array_declarator', 'parenthesized_declarator', 'attributed_declarator', 'init_declarator']);
const SPECIFIERS: Record<string, SymbolKind> = { class_specifier: 'class', struct_specifier: 'struct', union_specifier: 'struct', enum_specifier: 'enum' };
/** Blocks whose contents are at the level around them. */
const PREPROCESSOR = new Set(['preproc_if', 'preproc_ifdef', 'preproc_else', 'preproc_elif', 'preproc_elifdef']);

/** The declarator a wrapper holds: `&r` has it as its only child, not in a field. */
const inner = (node: Node) => node.childForFieldName('declarator') ?? (node.type === 'reference_declarator' ? node.namedChildren.at(-1) : undefined) ?? undefined;

/** The function declarator inside a declarator, if it declares a function. */
function functionDeclarator(node: Node | null | undefined): Node | undefined {
  let at = node ?? undefined;
  while (at && WRAPPERS.has(at.type)) at = inner(at);
  return at?.type === 'function_declarator' ? at : undefined;
}

/** The name a declarator declares, without its `*`, `&` or `[]`. */
function declaredName(node: Node | null | undefined): Node | undefined {
  let at = node ?? undefined;
  while (at && (WRAPPERS.has(at.type) || at.type === 'function_declarator')) at = inner(at);
  return at;
}

/** `Cart::total` → ["Cart", "total"]; template arguments are left out. */
function nameParts(node: Node | null | undefined): string[] {
  if (!node) return [];
  if (node.type === 'qualified_identifier') {
    const scope = node.childForFieldName('scope');
    return [...(scope ? nameParts(scope) : []), ...nameParts(node.childForFieldName('name'))];
  }
  if (node.type === 'template_type' || node.type === 'template_function') return nameParts(node.childForFieldName('name'));
  if (node.type === 'destructor_name') return [`~${node.namedChildren[0]?.text ?? ''}`];
  return [node.text.replace(/\s+/g, '')];
}

const isStatic = (node: Node) => node.namedChildren.some((c) => c.type === 'storage_class_specifier' && c.text === 'static');

interface Scope {
  /** The class around, for members. */
  owner?: number;
  access: 'public' | 'protected' | 'private';
  /** Whether names here can be reached from other files. */
  exported: boolean;
}

/** Definitions, imports and uses of a C++ file or a C header. */
export function extractCpp(engine: SyntaxEngine, text: string, useLines: UseLines): FileSyntax {
  let tree = engine.parse('cpp', text);
  let source = text;
  if (tree.rootNode.hasError) {
    const blanked = blankMacros(text);
    if (blanked !== text) {
      const other = engine.parse('cpp', blanked);
      if (unread(other.rootNode) < unread(tree.rootNode)) {
        tree.delete();
        tree = other;
        source = blanked;
      } else other.delete();
    }
  }
  /** Where a declaration starts with the macros blanked before it on its line: `FMT_API int f()`. */
  const withMacros = (index: number) => {
    let at = index;
    for (let i = index; i > 0 && (source[i - 1] === ' ' || source[i - 1] === '\t'); i -= 1) if (text[i - 1] !== ' ' && text[i - 1] !== '\t') at = i - 1;
    return at;
  };
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'cpp', root, '(comment) @c');
    const { raws, nameNodes, add: addRaw } = definitionList(isComment);
    // `Cart::total` and `~Cart` name a definition with all their parts: none of them is a use.
    const add: typeof addRaw = (raw, docNode) => {
      for (const part of raw.nameNode.descendantsOfType(['identifier', 'field_identifier', 'type_identifier', 'namespace_identifier'])) nameNodes.add(part.id);
      const start = withMacros(raw.outer.startIndex);
      if (start === raw.outer.startIndex) return addRaw(raw, docNode);
      const index = addRaw({ ...raw, start: { index: start, row: raw.outer.startPosition.row } }, docNode);
      raws[index]!.docStartIndex = Math.min(raws[index]!.docStartIndex, start);
      return index;
    };
    const sig = (start: number, end: number) => declaration(text, withMacros(start), end, comments).replace(/\s*;$/, '');

    const visible = (scope: Scope, node: Node) => (scope.owner !== undefined ? raws[scope.owner]!.exported && scope.access !== 'private' : scope.exported && !isStatic(node));
    const qualify = (scope: Scope, parts: string[]) => [...(scope.owner !== undefined ? [raws[scope.owner]!.qname] : []), ...parts].join('.');
    const parentOf = (scope: Scope) => (scope.owner !== undefined ? { parent: scope.owner } : {});

    const visitAll = (nodes: Node[], scope: Scope) => {
      for (const node of nodes) {
        if (node.type === 'access_specifier') scope.access = node.text.replace(/:$/, '').trim() as Scope['access'];
        else visit(node, node, scope);
      }
    };

    /** `outer` carries the text: the node itself, or the `template <…>` around it. */
    const visit = (node: Node, outer: Node, scope: Scope): void => {
      if (node.type === 'namespace_definition') {
        const body = node.childForFieldName('body');
        // Names in an anonymous namespace stay in their file.
        if (body) visitAll(body.namedChildren, { access: 'public', exported: scope.exported && !!node.childForFieldName('name') });
        return;
      }
      // What the parser could not place still holds the declarations it read whole.
      if (node.type === 'ERROR') {
        visitAll(node.namedChildren, scope);
        return;
      }
      if (node.type === 'linkage_specification') {
        const body = node.childForFieldName('body');
        if (body?.type === 'declaration_list') visitAll(body.namedChildren, scope);
        else if (body) visit(body, body, scope);
        return;
      }
      if (PREPROCESSOR.has(node.type)) {
        visitAll(node.namedChildren.filter((c) => !hasField(node, 'name', c) && !hasField(node, 'condition', c)), scope);
        return;
      }
      if (node.type === 'template_declaration') {
        const inner = node.namedChildren.at(-1);
        if (inner && inner.type !== 'template_parameter_list') visit(inner, outer === node ? node : outer, scope);
        return;
      }
      if (SPECIFIERS[node.type]) {
        defineType(node, outer, scope);
        return;
      }
      switch (node.type) {
        case 'function_definition': {
          const declarator = functionDeclarator(node.childForFieldName('declarator'));
          const nameNode = declarator?.childForFieldName('declarator');
          let parts = nameParts(nameNode);
          if (!nameNode || !parts.length) return;
          const body = node.childForFieldName('body');
          const init = node.namedChildren.find((c) => c.type === 'field_initializer_list');
          // A test or other function a macro declares, `TEST(Cart, Total) {…}`, is named with its arguments.
          const parameters = declarator!.childForFieldName('parameters');
          if (!node.childForFieldName('type') && parts.length === 1 && new RegExp(`^${MACRO}$`).test(parts[0]!) && parameters) {
            parts = [`${parts[0]}${parameters.text.replace(/\s+/g, ' ')}`];
            for (const part of parameters.descendantsOfType(['identifier', 'type_identifier'])) nameNodes.add(part.id);
          }
          const member = scope.owner !== undefined || parts.length > 1;
          add({
            kind: member ? 'method' : 'function',
            name: parts.at(-1)!,
            qname: qualify(scope, parts),
            ...parentOf(scope),
            outer,
            nameNode,
            exported: visible(scope, node),
            signature: sig(outer.startIndex, init?.startIndex ?? body?.startIndex ?? node.endIndex),
          });
          return;
        }
        case 'declaration':
        case 'field_declaration': {
          const type = node.childForFieldName('type');
          if (type && SPECIFIERS[type.type] && type.childForFieldName('body')) defineType(type, type, scope);
          const declarators = node.childrenForFieldName('declarator');
          for (const declarator of declarators) {
            const fn = functionDeclarator(declarator);
            const nameNode = fn ? fn.childForFieldName('declarator') : declaredName(declarator);
            const parts = nameParts(nameNode);
            if (!nameNode || !parts.length || nameNode.type === 'parenthesized_declarator') continue;
            const value = node.type === 'field_declaration' ? node.childForFieldName('default_value') : declarator.type === 'init_declarator' ? declarator.childForFieldName('value') : undefined;
            const kind: SymbolKind = fn ? (scope.owner !== undefined || parts.length > 1 ? 'method' : 'function') : scope.owner !== undefined ? 'field' : 'variable';
            const end = fn ? outer.endIndex : declarators.length === 1 ? (value?.startIndex ?? outer.endIndex) : declarators[0]!.startIndex;
            add({
              kind,
              name: parts.at(-1)!,
              qname: qualify(scope, parts),
              ...parentOf(scope),
              outer,
              nameNode,
              exported: visible(scope, node),
              signature: `${sig(outer.startIndex, end).replace(/\s*=$/, '')}${!fn && declarators.length > 1 ? ` ${parts.at(-1)}` : ''}`,
            });
          }
          return;
        }
        case 'type_definition': {
          const type = node.childForFieldName('type');
          const names = node.childrenForFieldName('declarator').map((d) => declaredName(d)).filter((n): n is Node => n?.type === 'type_identifier');
          // `typedef struct { … } Point;` names the struct.
          const anonymous = type && SPECIFIERS[type.type] && type.childForFieldName('body') && !type.childForFieldName('name');
          if (type && SPECIFIERS[type.type] && type.childForFieldName('body')) defineType(type, anonymous ? outer : type, scope, anonymous ? names[0] : undefined);
          for (const nameNode of anonymous ? names.slice(1) : names) add({ kind: 'type', name: nameNode.text, qname: qualify(scope, [nameNode.text]), ...parentOf(scope), outer, nameNode, exported: visible(scope, node), signature: sig(outer.startIndex, outer.endIndex) });
          return;
        }
        case 'alias_declaration':
        case 'concept_definition': {
          const nameNode = node.childForFieldName('name');
          if (nameNode) add({ kind: 'type', name: nameNode.text, qname: qualify(scope, [nameNode.text]), ...parentOf(scope), outer, nameNode, exported: visible(scope, node), signature: sig(outer.startIndex, outer.endIndex) });
          return;
        }
        case 'preproc_def':
        case 'preproc_function_def': {
          const nameNode = node.childForFieldName('name');
          if (!nameNode) return;
          const parameters = node.childForFieldName('parameters');
          add({ kind: 'macro', name: nameNode.text, qname: nameNode.text, outer, nameNode, exported: scope.exported, signature: `#define ${nameNode.text}${parameters?.text.replace(/\s+/g, '') ?? ''}` });
          return;
        }
        default:
          return;
      }
    };

    /** A class, struct, union or enum with a body; `forced` names an anonymous one after its typedef. */
    const defineType = (node: Node, outer: Node, scope: Scope, forced?: Node) => {
      const body = node.childForFieldName('body');
      const nameNode = forced ?? node.childForFieldName('name');
      const parts = nameParts(nameNode);
      if (!body || !nameNode || !parts.length) return;
      const kind = SPECIFIERS[node.type]!;
      const index = add({
        kind,
        name: parts.at(-1)!,
        qname: qualify(scope, parts),
        ...parentOf(scope),
        outer,
        nameNode,
        exported: scope.owner !== undefined ? raws[scope.owner]!.exported && scope.access !== 'private' : scope.exported,
        signature: sig(outer.startIndex, body.startIndex),
      });
      if (kind === 'enum') {
        for (const item of body.namedChildren.filter((c) => c.type === 'enumerator')) {
          const itemName = item.childForFieldName('name');
          if (itemName) add({ kind: 'field', name: itemName.text, qname: `${raws[index]!.qname}.${itemName.text}`, parent: index, outer: item, nameNode: itemName, exported: raws[index]!.exported, signature: sig(item.startIndex, item.endIndex) });
        }
        return;
      }
      visitAll(body.namedChildren, { owner: index, access: node.type === 'class_specifier' ? 'private' : 'public', exported: raws[index]!.exported });
    };

    visitAll(root.namedChildren, { access: 'public', exported: true });

    const definitions = finish(text, raws, comments);
    return { language: 'cpp', definitions, imports: cppImports(root), uses: cppUses(engine, root, linesFor(useLines, definitions), nameNodes), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

/** `#include "cart.h"` and `#include <shop/cart.h>`: the whole header is brought in. */
function cppImports(root: Node): ImportBinding[] {
  return root.descendantsOfType('preproc_include').flatMap((node) => {
    const path = node.childForFieldName('path');
    const source = path?.type === 'system_lib_string' ? path.text.slice(1, -1) : path?.namedChildren.find((c) => c.type === 'string_content')?.text;
    return source ? [{ local: '', imported: '*', source, line: node.startPosition.row + 1, end: node.endPosition.row + 1 }] : [];
  });
}

/** Parents whose `declarator` is a name being declared, not a use. */
const DECLARING = new Set([
  ...WRAPPERS,
  'declaration',
  'field_declaration',
  'parameter_declaration',
  'optional_parameter_declaration',
  'variadic_parameter_declaration',
  'function_declarator',
  'for_range_loop',
  'type_definition',
]);
const SKIP = new Set(['labeled_statement', 'goto_statement', 'field_designator', 'structured_binding_declarator', 'namespace_definition', 'namespace_alias_definition', 'preproc_params', 'preproc_def', 'preproc_function_def', 'type_parameter_declaration', 'optional_type_parameter_declaration', 'variadic_type_parameter_declaration', 'template_template_parameter_declaration']);

const CPP_SCOPES = new Set(['function_definition', 'lambda_expression']);

/** Whether an identifier is a parameter or a variable being declared. */
const cppBinds = (node: Node) => !!node.parent && DECLARING.has(node.parent.type) && (hasField(node.parent, 'declarator', node) || node.parent.type === 'reference_declarator');

function cppUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  const isLocal = localNames(CPP_SCOPES, cppBinds);
  for (const { node } of capturesOn(engine, 'cpp', '[(identifier) (field_identifier) (type_identifier) (namespace_identifier)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent || SKIP.has(parent.type)) continue;
    if (cppBinds(node) || (node.type === 'identifier' && parent.type !== 'qualified_identifier' && isLocal(node))) continue;
    let owner: string | undefined;
    if (node.type === 'field_identifier') {
      if (parent.type === 'field_expression') {
        if (!hasField(parent, 'field', node)) continue;
        owner = ownerText(parent.childForFieldName('argument'));
      } else if (parent.type === 'field_initializer') owner = 'this';
      else continue;
    } else if (parent.type === 'qualified_identifier' && hasField(parent, 'name', node)) owner = ownerText(parent.childForFieldName('scope'));
    else if ((parent.type === 'template_type' || parent.type === 'template_function') && parent.parent?.type === 'qualified_identifier' && hasField(parent.parent, 'name', parent)) owner = ownerText(parent.parent.childForFieldName('scope'));
    uses.push({ name: node.text, line: node.startPosition.row + 1, kind: cppUseKind(node, parent), ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

function cppUseKind(node: Node, parent: Node): UseKind {
  let at: Node = node;
  let holder: Node | null = parent;
  // `a::b::f`, `f<T>` and `x.f` stand for the name.
  while (holder && ((holder.type === 'qualified_identifier' && hasField(holder, 'name', at)) || ((holder.type === 'template_function' || holder.type === 'template_type') && hasField(holder, 'name', at)) || (holder.type === 'field_expression' && hasField(holder, 'field', at)))) {
    at = holder;
    holder = holder.parent;
  }
  if (holder?.type === 'call_expression' && hasField(holder, 'function', at)) return 'call';
  if (holder?.type === 'new_expression' && hasField(holder, 'type', at)) return 'call';
  if (holder?.type === 'base_class_clause') return 'inheritance';
  if (node.type === 'type_identifier') return 'type';
  return 'reference';
}
