/**
 * Kysely migrations, read from the `up` function with the TypeScript grammar: the schema
 * builder (`db.schema.createTable(…).addColumn(…)`, `alterTable`, `createIndex`, `createType`),
 * SQL run with `sql\`…\``, and rows written with `updateTable`, `insertInto` and `deleteFrom`.
 */
import type { Node } from 'web-tree-sitter';
import { syntaxEngine } from '../syntax/engine.ts';
import { chainText, descendants, literal, literalKeys, literalList, tsChain, type Call, type Chain } from './calls.ts';
import type { Column, Key, Operation } from './model.ts';
import { sqlOperations } from './sql.ts';

/** Whether a script is a Kysely migration. */
export const mentionsKysely = (text: string) => /\bKysely\b|from\s+['"]kysely['"]/.test(text) && /\bup\b/.test(text);

const CALLS = new Set(['call_expression']);

/** What a column callback says: `(col) => col.notNull().defaultTo(0).references('person.id')`. */
function columnOptions(callback: Node | undefined) {
  const options = { notNull: false, primary: false, unique: false, filled: false, references: undefined as string | undefined, on: [] as string[], text: '' };
  if (!callback || (callback.type !== 'arrow_function' && callback.type !== 'function_expression')) return options;
  const body = callback.childForFieldName('body');
  const expression = body?.type === 'statement_block' ? descendants(body, new Set(['return_statement']))[0]?.namedChildren[0] : body;
  if (!expression) return options;
  const chain = tsChain(expression);
  options.text = chainText(chain);
  for (const call of chain.calls) {
    if (call.name === 'notNull') options.notNull = true;
    else if (call.name === 'primaryKey') options.primary = true;
    else if (call.name === 'unique') options.unique = true;
    else if (/^(defaultTo|autoIncrement|identity|generatedAlwaysAs|generatedAlwaysAsIdentity|generatedByDefaultAsIdentity)$/.test(call.name)) options.filled = true;
    else if (call.name === 'references') options.references = literal(call.args[0]);
    else if (call.name === 'onDelete' || call.name === 'onUpdate') options.on.push(`${call.name === 'onDelete' ? 'ON DELETE' : 'ON UPDATE'} ${(literal(call.args[0]) ?? '').toUpperCase()}`);
  }
  return options;
}

/** `person.id` as `person(id)`. */
const target = (reference: string) => {
  const at = reference.lastIndexOf('.');
  return at < 0 ? `${reference}(id)` : `${reference.slice(0, at)}(${reference.slice(at + 1)})`;
};

/** `addColumn('email', 'varchar(255)', (col) => col.notNull())`: the column, and the foreign key it declares. */
function addColumn(call: Call): Column[] {
  const name = literal(call.args[0]);
  if (!name) return [];
  const type = literal(call.args[1]) ?? call.args[1]?.text ?? '';
  const options = columnOptions(call.args[2]);
  const column: Column = {
    name,
    key: name,
    type: type.toLowerCase(),
    optional: !options.notNull && !options.primary,
    filled: options.filled || /serial/i.test(type),
    unique: options.unique || options.primary,
    declaration: `${type}${options.text ? ` ${options.text}` : ''}`,
  };
  if (!options.references) return [column];
  return [column, { name, key: `relation:${name}`, type: '', optional: true, filled: false, unique: false, relation: true, columns: [name], declaration: [target(options.references), ...options.on].join(' ') }];
}

/** `addUniqueConstraint`, `addPrimaryKeyConstraint`, `addForeignKeyConstraint`, `addCheckConstraint`. */
function constraint(call: Call): Key | Column | undefined {
  const name = literal(call.args[0]);
  const columns = literalList(call.args[1]);
  switch (call.name) {
    case 'addPrimaryKeyConstraint':
      return { id: name ?? 'primary', unique: true, columns, text: `PRIMARY KEY (${columns.join(', ')})` };
    case 'addUniqueConstraint':
      return { id: name ?? columns.join(','), unique: true, columns, text: `UNIQUE${name ? ` ${name}` : ''} (${columns.join(', ')})` };
    case 'addCheckConstraint':
      return { id: name ?? '', unique: false, rule: true, text: `CHECK${name ? ` ${name}` : ''} (${literal(call.args[1]) ?? call.args[1]?.text ?? ''})` };
    case 'addForeignKeyConstraint': {
      const table = literal(call.args[2]) ?? '';
      const to = literalList(call.args[3]);
      const on = columnOptions(call.args[4]).on;
      return { name: columns.join(', '), key: `relation:${name ?? columns.join(',')}`, type: '', optional: true, filled: false, unique: false, relation: true, columns, declaration: [`${table}(${to.join(', ')})`, ...on].join(' ') };
    }
    default:
      return undefined;
  }
}

/** A schema builder chain: `db.schema.createTable('x')…`, as steps. */
function schemaChain(chain: Chain, out: Operation[]) {
  const calls = chain.calls.filter((c) => c.name !== 'withSchema' && c.name !== 'execute' && c.name !== 'ifExists' && c.name !== 'ifNotExists' && c.name !== 'cascade');
  const [first, ...rest] = calls;
  if (!first) return;
  const name = literal(first.args[0]);
  if (!name) return;
  switch (first.name) {
    case 'createTable': {
      const columns: Column[] = [];
      const keys: Key[] = [];
      for (const call of rest) {
        if (call.name === 'addColumn') columns.push(...addColumn(call));
        else {
          const found = constraint(call);
          if (found && 'relation' in found) columns.push(found);
          else if (found) keys.push(found as Key);
        }
      }
      out.push({ op: 'create-table', table: name, columns, keys });
      return;
    }
    case 'alterTable':
      for (const call of rest) alterStep(name, call, out);
      return;
    case 'dropTable':
      out.push({ op: 'drop-table', table: name });
      return;
    case 'createIndex': {
      const table = literal(rest.find((c) => c.name === 'on')?.args[0]);
      const columns = rest.flatMap((c) => (c.name === 'column' || c.name === 'columns' ? literalList(c.args[0]) : c.name === 'expression' ? [c.args[0]?.text ?? ''] : []));
      const unique = rest.some((c) => c.name === 'unique');
      const where = rest.find((c) => c.name === 'where');
      const condition = where?.args.map((a) => literal(a) ?? a.text).join(' ');
      if (table) out.push({ op: 'add-key', table, key: { id: name, unique, columns, text: `${unique ? 'UNIQUE' : 'INDEX'} ${name} (${columns.join(', ')})${condition ? ` WHERE ${condition}` : ''}` } });
      return;
    }
    case 'dropIndex': {
      const table = literal(rest.find((c) => c.name === 'on')?.args[0]);
      out.push({ op: 'drop-key', name, ...(table ? { table } : {}) });
      return;
    }
    case 'createType': {
      const values = literalList(rest.find((c) => c.name === 'asEnum')?.args[0]);
      if (rest.some((c) => c.name === 'asEnum')) out.push({ op: 'create-enum', name, values });
      else out.push({ op: 'skipped', text: `createType ${name}` });
      return;
    }
    case 'dropType':
      out.push({ op: 'drop-enum', name });
      return;
    case 'createView':
      out.push({ op: 'create-view', name });
      return;
    case 'dropView':
      out.push({ op: 'drop-view', name });
      return;
    default:
      out.push({ op: 'skipped', text: `${first.name} ${name}` });
  }
}

/** One step of `alterTable('x')`. */
function alterStep(table: string, call: Call, out: Operation[]) {
  const name = literal(call.args[0]);
  switch (call.name) {
    case 'addColumn':
      for (const column of addColumn(call)) out.push({ op: 'add-column', table, column });
      return;
    case 'dropColumn':
      if (name) out.push({ op: 'drop-column', table, name });
      return;
    case 'renameColumn': {
      const to = literal(call.args[1]);
      if (name && to) out.push({ op: 'rename-column', table, name, to });
      return;
    }
    case 'renameTo':
      if (name) out.push({ op: 'rename-table', table, to: name });
      return;
    case 'alterColumn': {
      const callback = call.args[1];
      if (!name || !callback) return;
      const body = callback.childForFieldName('body');
      const chain = body ? tsChain(body) : undefined;
      for (const step of chain?.calls ?? []) {
        if (step.name === 'setDataType') out.push({ op: 'alter-column', table, name, type: (literal(step.args[0]) ?? step.args[0]?.text ?? '').toLowerCase() });
        else if (step.name === 'setNotNull') out.push({ op: 'alter-column', table, name, required: true });
        else if (step.name === 'dropNotNull') out.push({ op: 'alter-column', table, name, required: false });
        else if (step.name === 'setDefault') out.push({ op: 'alter-column', table, name, default: step.args[0]?.text ?? '' });
        else if (step.name === 'dropDefault') out.push({ op: 'alter-column', table, name, default: null });
      }
      return;
    }
    case 'modifyColumn': {
      const [column] = addColumn(call);
      if (column) out.push({ op: 'alter-column', table, name: column.name, redefined: column.declaration });
      return;
    }
    case 'dropConstraint':
    case 'dropIndex':
      if (name) out.push({ op: 'drop-key', table, name });
      return;
    case 'addIndex':
      // MySQL's `alterTable('x').addIndex('i').column('a')` continues on the same chain; read whole below.
      return;
    default: {
      const found = constraint(call);
      if (found && 'relation' in found) out.push({ op: 'add-column', table, column: found });
      else if (found) out.push({ op: 'add-key', table, key: found as Key });
    }
  }
}

/** The `up` function: `export async function up(db)`, `export const up = async (db) => …`, or `up(db) {…}`. */
function upFunction(root: Node): Node {
  for (const node of descendants(root, new Set(['function_declaration', 'method_definition', 'variable_declarator', 'pair']))) {
    const name = (node.childForFieldName('name') ?? node.childForFieldName('key'))?.text;
    if (name !== 'up') continue;
    const value = node.type === 'variable_declarator' || node.type === 'pair' ? node.childForFieldName('value') : node;
    const body = value?.childForFieldName('body');
    if (body) return body;
  }
  return root;
}

/** The steps of a Kysely migration, in order. */
export async function kyselyOperations(source: string): Promise<Operation[]> {
  // The TypeScript grammar reads JavaScript migrations too.
  const engine = await syntaxEngine(['typescript']);
  const tree = engine.parse('typescript', source);
  try {
    const out: Operation[] = [];
    // Only the outermost call of each chain: its inner calls are read with it.
    const calls = descendants(upFunction(tree.rootNode), CALLS).filter((node) => {
      const parent = node.parent;
      return !(parent?.type === 'member_expression' && parent.parent?.type === 'call_expression' && parent.parent.childForFieldName('function')?.equals(parent));
    });
    for (const node of calls) {
      const chain = tsChain(node);
      const root = chain.root;
      if (root.type === 'member_expression' && root.childForFieldName('property')?.text === 'schema') schemaChain(chain, out);
      else if (root.type === 'call_expression' && chain.calls.at(-1)?.name === 'execute' && /^sql\b/.test(root.text)) {
        // sql`…`.execute(db): SQL run as is.
        const text = literal(root);
        if (text !== undefined) out.push(...sqlOperations(text));
      } else if (root.text === 'sql' && chain.calls[0]?.name === 'raw' && chain.calls.at(-1)?.name === 'execute') {
        const text = literal(chain.calls[0].args[0]);
        if (text !== undefined) out.push(...sqlOperations(text));
      } else dataChain(chain, out);
    }
    return out;
  } finally {
    tree.delete();
  }
}

/** Rows written by the migration: `db.updateTable('x').set({ a: 1 })`, `insertInto`, `deleteFrom`. */
function dataChain(chain: Chain, out: Operation[]) {
  const first = chain.calls[0];
  if (!first) return;
  const verb = ({ updateTable: 'UPDATE', insertInto: 'INSERT', replaceInto: 'INSERT', deleteFrom: 'DELETE' } as const)[first.name as 'updateTable'];
  const table = literal(first.args[0]);
  if (!verb || !table) return;
  const columns = verb === 'UPDATE' ? chain.calls.filter((c) => c.name === 'set').flatMap((c) => literalKeys(c.args[0])) : [];
  out.push({ op: 'data', table, verb, ...(columns.length ? { columns } : {}) });
}
