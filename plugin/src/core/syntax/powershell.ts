/**
 * PowerShell: functions and filters, classes with their methods and properties, enums, and
 * the script's own variables. A module (`.psm1`) exports its functions, or the ones its
 * `Export-ModuleMember -Function` lists; a script's functions are exported too, since
 * dot-sourcing it brings them in. Names are not case-sensitive: `links.ts` compares them so.
 * Dot-sourcing (`. ./lib.ps1`), `Import-Module` and `using module` bring in a whole file.
 */
import type { Node } from 'web-tree-sitter';
import { errorLines, type SyntaxEngine } from './engine.ts';
import { capturesOn, commentSpans, declaration, dedupe, definitionList, finish, linesFor, ownerText, type LineRanges, type UseLines } from './extract.ts';
import type { FileSyntax, ImportBinding, Use, UseKind } from './model.ts';

const isComment = (n: Node) => n.type === 'comment';

/** `$script:Count` → "Count", `${a b}` → "a b". */
const variableName = (text: string) => text.replace(/^[$@]\{?/, '').replace(/\}$/, '').replace(/^(?:script|global|local|private|using):/i, '');

/** Variables PowerShell sets itself. */
const AUTOMATIC = new Set(['_', 'psitem', 'this', 'true', 'false', 'null', 'args', 'input', 'psscriptroot', 'pscommandpath', 'pscmdlet', 'psboundparameters', 'myinvocation', 'matches', 'lastexitcode', 'error', 'host', 'home', 'pwd', 'env', 'executioncontext', 'ofs', 'sender', 'eventargs', 'event', 'foreach', 'switch', 'profile', 'pshome', 'psversiontable', 'iswindows', 'islinux', 'ismacos', 'iscoreclr']);

/** Function names `Export-ModuleMember -Function` lists, as patterns; undefined when there is none. */
function moduleExports(text: string): RegExp[] | undefined {
  const lines = [...text.matchAll(/^[ \t]*Export-ModuleMember\b([^\n]*)/gim)];
  if (!lines.length) return undefined;
  const out: RegExp[] = [];
  for (const [, args] of lines) {
    const list = /-Function\s+((?:[\w*?.-]+|'[^']*'|"[^"]*")(?:\s*,\s*(?:[\w*?.-]+|'[^']*'|"[^"]*"))*)/i.exec(args!)?.[1];
    for (const name of list?.split(',') ?? []) {
      const clean = name.trim().replace(/^['"]|['"]$/g, '');
      if (clean) out.push(new RegExp(`^${clean.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
    }
  }
  return out;
}

/** Definitions, imports and uses of a PowerShell script or module. */
export function extractPowershell(engine: SyntaxEngine, text: string, useLines: UseLines, path = ''): FileSyntax {
  const tree = engine.parse('powershell', text);
  try {
    const root = tree.rootNode;
    const comments = commentSpans(engine, 'powershell', root, '(comment) @c');
    const { raws, nameNodes, add } = definitionList(isComment);
    const sig = (start: number, end: number) => declaration(text, start, end, comments);
    const listed = /\.psm1$/i.test(path) ? moduleExports(text) : undefined;
    const exportedFunction = (name: string) => !listed || listed.some((re) => re.test(name));

    const statements = root.namedChildren.find((c) => c.type === 'statement_list')?.namedChildren ?? [];
    for (const node of statements) {
      if (node.type === 'function_statement') {
        const nameNode = node.namedChildren.find((c) => c.type === 'function_name');
        if (!nameNode) continue;
        const block = node.namedChildren.find((c) => c.type === 'script_block');
        const params = block?.namedChildren.find((c) => c.type === 'param_block');
        // The `param(…)` block at the top of the body is the function's declaration.
        const head = sig(node.startIndex, block?.startIndex ?? node.endIndex);
        add({ kind: 'function', name: nameNode.text, qname: nameNode.text, outer: node, nameNode, exported: exportedFunction(nameNode.text), signature: params ? `${head} ${sig(params.startIndex, params.endIndex)}` : head });
      } else if (node.type === 'class_statement' || node.type === 'enum_statement') {
        const names = node.namedChildren.filter((c) => c.type === 'simple_name');
        const nameNode = names[0];
        if (!nameNode) continue;
        const firstMember = node.namedChildren.find((c) => c.type === 'class_property_definition' || c.type === 'class_method_definition' || c.type === 'enum_member');
        const open = text.indexOf('{', (names.at(-1) ?? nameNode).endIndex);
        const end = open >= 0 && (!firstMember || open < firstMember.startIndex) ? open : (firstMember?.startIndex ?? node.endIndex);
        const index = add({ kind: node.type === 'class_statement' ? 'class' : 'enum', name: nameNode.text, qname: nameNode.text, outer: node, nameNode, exported: true, signature: sig(node.startIndex, end) });
        for (const member of node.namedChildren) {
          const hidden = member.namedChildren.some((c) => c.type === 'class_attribute' && /^hidden$/i.test(c.text));
          if (member.type === 'class_method_definition') {
            const memberName = member.namedChildren.find((c) => c.type === 'simple_name');
            if (!memberName) continue;
            const block = member.namedChildren.find((c) => c.type === 'script_block');
            add({ kind: 'method', name: memberName.text, qname: `${nameNode.text}.${memberName.text}`, parent: index, outer: member, nameNode: memberName, exported: !hidden, signature: sig(member.startIndex, block?.startIndex ?? member.endIndex) });
          } else if (member.type === 'class_property_definition') {
            const variable = member.namedChildren.find((c) => c.type === 'variable');
            if (!variable) continue;
            const name = variableName(variable.text);
            add({ kind: 'field', name, qname: `${nameNode.text}.${name}`, parent: index, outer: member, nameNode: variable, exported: !hidden, signature: sig(member.startIndex, variable.endIndex) });
          } else if (member.type === 'enum_member') {
            const memberName = member.namedChildren.find((c) => c.type === 'simple_name');
            if (memberName) add({ kind: 'field', name: memberName.text, qname: `${nameNode.text}.${memberName.text}`, parent: index, outer: member, nameNode: memberName, exported: true, signature: sig(member.startIndex, member.endIndex) });
          }
        }
      } else if (node.type === 'pipeline') {
        // `$Name = …` at the top of the script.
        const assignment = node.namedChildren.find((c) => c.type === 'assignment_expression');
        const left = assignment?.namedChildren.find((c) => c.type === 'left_assignment_expression');
        const variable = left?.descendantsOfType('variable')[0];
        if (!assignment || !variable || left!.text.trim() !== variable.text) continue;
        const name = variableName(variable.text);
        if (/^env:/i.test(name)) continue;
        // Variables keep their `$`: `$Cart` is not the class Cart.
        add({ kind: 'variable', name: `$${name}`, qname: `$${name}`, outer: node, nameNode: variable, exported: false, signature: `$${name} =` });
      }
    }

    const definitions = finish(text, raws, comments);
    return { language: 'powershell', definitions, imports: powershellImports(root), uses: powershellUses(engine, root, linesFor(useLines, definitions), nameNodes), errors: errorLines(root) };
  } finally {
    tree.delete();
  }
}

/** A path as a script writes it, relative to the script: `$PSScriptRoot\lib\x.ps1` → "./lib/x.ps1". */
function scriptPath(raw: string): string | undefined {
  const clean = raw.trim().replace(/^['"]|['"]$/g, '').replaceAll('\\', '/');
  const relative = clean.replace(/^\$\{?PSScriptRoot\}?\/?/i, './').replace(/^\(Join-Path\s+\$PSScriptRoot\s+/i, './');
  if (/[$()]/.test(relative) || !relative) return undefined;
  return relative;
}

function powershellImports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const command of root.descendantsOfType('command')) {
    const operator = command.namedChildren.find((c) => c.type === 'command_invokation_operator')?.text;
    const name = command.childForFieldName('command_name');
    const args = command.childForFieldName('command_elements')?.namedChildren.filter((c) => c.type !== 'command_argument_sep' && c.type !== 'command_parameter') ?? [];
    let source: string | undefined;
    if (operator === '.' && name) source = scriptPath(name.text);
    else if (name && /^Import-Module$/i.test(name.text) && args[0]) source = scriptPath(args[0].text);
    else if (name && /^using$/i.test(name.text) && /^module$/i.test(args[0]?.text ?? '') && args[1]) source = scriptPath(args[1].text);
    if (source) out.push({ local: '', imported: '*', source, line: command.startPosition.row + 1, end: command.endPosition.row + 1 });
  }
  return out;
}

function powershellUses(engine: SyntaxEngine, root: Node, lines: LineRanges, defNames: Set<number>): Use[] {
  if (!lines.length) return [];
  const uses: Use[] = [];
  for (const { node } of capturesOn(engine, 'powershell', '[(command_name) (type_identifier) (member_name) (variable)] @n', root, lines)) {
    if (defNames.has(node.id)) continue;
    const parent = node.parent;
    if (!parent) continue;
    let owner: string | undefined;
    let name = node.text;
    let kind: UseKind = 'reference';
    if (node.type === 'command_name') {
      if (parent.type !== 'command' || /^(?:Import-Module|using|Export-ModuleMember)$/i.test(name)) continue;
      kind = 'call';
    } else if (node.type === 'type_identifier') {
      // `[CmdletBinding()]` and `[Parameter()]` are PowerShell's own.
      if (node.parent?.parent?.parent?.type === 'attribute_name') continue;
      kind = 'type';
    } else if (node.type === 'member_name') {
      // `$cart.Clear()`, `[Money]::Round()`, `$this.Count`.
      const object = parent.namedChildren[0];
      owner = object?.type === 'type_literal' ? object.descendantsOfType('type_identifier')[0]?.text : ownerText(object);
      if (parent.type === 'invokation_expression') kind = 'call';
      else if (parent.type !== 'member_access') continue;
    } else {
      const bare = variableName(node.text);
      if (AUTOMATIC.has(bare.toLowerCase()) || /^env:/i.test(bare)) continue;
      name = `$${bare}`;
      // A parameter, or a variable being set, is bound, not used.
      if (parent.type === 'script_parameter' || parent.type === 'class_property_definition' || parent.type === 'class_method_parameter') continue;
      if (isAssigned(node)) continue;
    }
    uses.push({ name, line: node.startPosition.row + 1, kind, ...(owner ? { owner } : {}) });
  }
  return dedupe(uses);
}

/** Whether a variable is the whole left side of an assignment. */
function isAssigned(variable: Node): boolean {
  for (let p = variable.parent; p; p = p.parent) {
    if (p.type === 'left_assignment_expression') return p.text.trim() === variable.text;
    if (p.type === 'assignment_expression' || p.type === 'pipeline' || p.type === 'statement_list') return false;
  }
  return false;
}
