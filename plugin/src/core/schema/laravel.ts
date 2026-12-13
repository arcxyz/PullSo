/**
 * Laravel migrations, read from the `up()` method with the PHP grammar: `Schema::create` and
 * `Schema::table` with their Blueprint calls (`$table->string('email')->nullable()`),
 * `Schema::drop`, `Schema::rename`, SQL run through `DB::statement`, and rows written with
 * `DB::table(…)->update(…)`.
 */
import type { Node } from 'web-tree-sitter';
import { syntaxEngine } from '../syntax/engine.ts';
import { chainText, descendants, literal, literalKeys, literalList, phpChain, type Call, type Chain } from './calls.ts';
import type { Column, Key, Operation } from './model.ts';
import { sqlOperations } from './sql.ts';

/** Whether a PHP file is a Laravel migration that changes tables. */
export const mentionsSchema = (text: string) => /\bSchema::|\bDB::/.test(text) && /\bfunction\s+up\s*\(/.test(text);

/** Column types that take the column's name first. Increments are keys the database numbers itself. */
const INCREMENTS = new Set(['increments', 'bigIncrements', 'smallIncrements', 'tinyIncrements', 'mediumIncrements', 'integerIncrements']);
const COLUMN_TYPES = new Set([
  ...INCREMENTS,
  'bigInteger', 'binary', 'boolean', 'char', 'dateTimeTz', 'dateTime', 'date', 'decimal', 'double', 'enum', 'float', 'foreignId', 'foreignUlid',
  'foreignUuid', 'geography', 'geometry', 'integer', 'ipAddress', 'json', 'jsonb', 'longText', 'macAddress', 'mediumInteger', 'mediumText',
  'smallInteger', 'string', 'text', 'timeTz', 'time', 'timestampTz', 'timestamp', 'tinyInteger', 'tinyText', 'unsignedBigInteger',
  'unsignedInteger', 'unsignedMediumInteger', 'unsignedSmallInteger', 'unsignedTinyInteger', 'unsignedDecimal', 'ulid', 'uuid', 'year',
  'vector', 'set', 'point', 'polygon', 'lineString', 'multiPoint', 'multiPolygon', 'multiLineString', 'geometryCollection',
]);

/** `user_id` points at `users`, as Laravel's `constrained()` guesses it. */
const plural = (word: string) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
const snake = (word: string) => word.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** The column of `foreignIdFor(User::class)`: `user_id`. */
const columnForModel = (node: Node | undefined) => {
  const model = node?.text.replace(/::class$/, '').split('\\').at(-1);
  return model ? `${snake(model)}_id` : undefined;
};

/** One Blueprint statement on `$table`, as steps on the table. */
function blueprint(table: string, chain: Chain, out: Operation[]) {
  const [first, ...modifiers] = chain.calls;
  if (!first) return;
  const has = (name: string) => modifiers.find((m) => m.name === name);
  const arg = (call: Call | undefined, index = 0) => literal(call?.args[index]);
  const declaration = chainText(chain);

  const column = (name: string, options: { type: string; filled?: boolean; optional?: boolean; unique?: boolean }): Column => {
    const nullable = has('nullable');
    const optional = nullable ? arg(nullable) !== 'false' : (options.optional ?? false);
    return {
      name,
      key: name,
      type: options.type,
      optional,
      filled: Boolean(options.filled || has('default') || has('useCurrent') || has('autoIncrement') || has('storedAs') || has('virtualAs') || has('generatedAs')),
      // `->unique()` and `->primary()` are added as keys of their own.
      unique: Boolean(options.unique),
      declaration,
    };
  };
  const keyName = (kind: string, columns: string[]) => `${table}_${columns.join('_')}_${kind}`.replace(/[-.]/g, '_').toLowerCase();
  const addKey = (kind: 'index' | 'unique' | 'primary' | 'fulltext' | 'spatialindex', columns: string[], name?: string) => {
    const id = name ?? (kind === 'primary' ? 'primary' : keyName(kind, columns));
    const text = kind === 'primary' ? `PRIMARY KEY (${columns.join(', ')})` : `${kind === 'unique' ? 'UNIQUE' : 'INDEX'} ${id} (${columns.join(', ')})`;
    out.push({ op: 'add-key', table, key: { id, columns, unique: kind === 'unique' || kind === 'primary', text } });
  };
  const addForeign = (columns: string[], target: string | undefined, references: string | undefined) => {
    const on = modifiers.filter((m) => /^(cascade|nullOn|restrictOn|noActionOn)|^on(Delete|Update)$/.test(m.name)).map((m) => `${m.name}(${m.args.map((a) => a.text).join(', ')})`);
    const to = target ?? plural(columns[0]!.replace(/_id$/, ''));
    out.push({
      op: 'add-column',
      table,
      column: { name: columns.join(', '), key: `relation:${keyName('foreign', columns)}`, type: '', optional: true, filled: false, unique: false, relation: true, columns, declaration: [`${to}(${references ?? 'id'})`, ...on].join(' ') },
    });
  };

  // A column, with its modifiers.
  if (COLUMN_TYPES.has(first.name) || first.name === 'id' || first.name === 'foreignIdFor') {
    const name = first.name === 'id' ? (arg(first) ?? 'id') : first.name === 'foreignIdFor' ? (arg(first, 1) ?? columnForModel(first.args[0])) : arg(first);
    if (!name) return;
    const increments = INCREMENTS.has(first.name) || first.name === 'id';
    const made = column(name, { type: `${first.name}(${first.args.slice(1).map((a) => a.text).join(', ')})`, filled: increments, unique: increments });
    if (has('change')) {
      out.push({ op: 'alter-column', table, name, redefined: declaration });
      return;
    }
    out.push({ op: 'add-column', table, column: made });
    if (has('index')) addKey('index', [name], arg(has('index')));
    if (has('unique')) addKey('unique', [name], arg(has('unique')));
    if (has('primary') && !increments) addKey('primary', [name]);
    const constrained = has('constrained');
    if (constrained || has('references')) {
      const target = constrained ? arg(constrained) : arg(has('on'));
      addForeign([name], target ?? (first.name === 'foreignIdFor' ? plural(snake(first.args[0]?.text.replace(/::class$/, '').split('\\').at(-1) ?? '')) : undefined), constrained ? arg(constrained, 1) : arg(has('references')));
    }
    return;
  }
  const names = (call: Call) => call.args.flatMap((a) => literalList(a));
  switch (first.name) {
    case 'timestamps':
    case 'timestampsTz':
    case 'nullableTimestamps':
    case 'datetimes':
      for (const name of ['created_at', 'updated_at']) out.push({ op: 'add-column', table, column: { ...column(name, { type: first.name, optional: true }), filled: false, unique: false } });
      return;
    case 'softDeletes':
    case 'softDeletesTz':
    case 'softDeletesDatetime':
      out.push({ op: 'add-column', table, column: { ...column(arg(first) ?? 'deleted_at', { type: first.name, optional: true }), filled: false } });
      return;
    case 'rememberToken':
      out.push({ op: 'add-column', table, column: column('remember_token', { type: 'string(100)', optional: true }) });
      return;
    case 'morphs':
    case 'nullableMorphs':
    case 'uuidMorphs':
    case 'nullableUuidMorphs':
    case 'ulidMorphs':
    case 'nullableUlidMorphs': {
      const name = arg(first);
      if (!name) return;
      const optional = first.name.startsWith('nullable');
      for (const suffix of ['_type', '_id']) out.push({ op: 'add-column', table, column: { ...column(`${name}${suffix}`, { type: first.name, optional }), filled: false, unique: false } });
      addKey('index', [`${name}_type`, `${name}_id`], arg(first, 1));
      return;
    }
    case 'index':
    case 'unique':
    case 'primary':
    case 'fullText':
    case 'spatialIndex':
      addKey(first.name === 'fullText' ? 'fulltext' : (first.name.toLowerCase() as 'index' | 'unique' | 'primary' | 'spatialindex'), literalList(first.args[0]), arg(first, 1));
      return;
    case 'foreign': {
      const columns = literalList(first.args[0]);
      if (columns.length) addForeign(columns, arg(has('on')), literalList(has('references')?.args[0]).join(', ') || undefined);
      return;
    }
    case 'dropColumn':
    case 'dropColumns':
      for (const name of names(first)) out.push({ op: 'drop-column', table, name });
      return;
    case 'dropTimestamps':
    case 'dropTimestampsTz':
      for (const name of ['created_at', 'updated_at']) out.push({ op: 'drop-column', table, name });
      return;
    case 'dropSoftDeletes':
    case 'dropSoftDeletesTz':
      out.push({ op: 'drop-column', table, name: arg(first) ?? 'deleted_at' });
      return;
    case 'dropRememberToken':
      out.push({ op: 'drop-column', table, name: 'remember_token' });
      return;
    case 'dropMorphs': {
      const name = arg(first);
      if (name) for (const suffix of ['_type', '_id']) out.push({ op: 'drop-column', table, name: `${name}${suffix}` });
      return;
    }
    case 'dropConstrainedForeignId':
    case 'dropConstrainedForeignIdFor': {
      const name = first.name === 'dropConstrainedForeignId' ? arg(first) : columnForModel(first.args[0]);
      if (!name) return;
      out.push({ op: 'drop-key', table, name: keyName('foreign', [name]) });
      out.push({ op: 'drop-column', table, name });
      return;
    }
    case 'renameColumn': {
      const [name, to] = [arg(first), arg(first, 1)];
      if (name && to) out.push({ op: 'rename-column', table, name, to });
      return;
    }
    case 'dropIndex':
    case 'dropUnique':
    case 'dropPrimary':
    case 'dropFullText':
    case 'dropSpatialIndex':
    case 'dropForeign': {
      const kind = { dropIndex: 'index', dropUnique: 'unique', dropPrimary: 'primary', dropFullText: 'fulltext', dropSpatialIndex: 'spatialindex', dropForeign: 'foreign' }[first.name]!;
      // An array names the columns; a string names the index itself.
      const given = first.args[0];
      const name = given?.type === 'array_creation_expression' ? keyName(kind, literalList(given)) : (arg(first) ?? (kind === 'primary' ? 'primary' : ''));
      if (name) out.push({ op: 'drop-key', table, name });
      return;
    }
    case 'rename': {
      const to = arg(first);
      if (to) out.push({ op: 'rename-table', table, to });
      return;
    }
    case 'drop':
    case 'dropIfExists':
      out.push({ op: 'drop-table', table });
      return;
    default:
      // Engine, charset, comments, renamed indexes: nothing a reviewer reads as a change of data.
      return;
  }
}

/** The Blueprint calls in a `Schema::create` or `Schema::table` closure, in order. */
function closureSteps(table: string, closure: Node | undefined, out: Operation[]) {
  if (!closure || (closure.type !== 'anonymous_function' && closure.type !== 'arrow_function')) return;
  const parameter = descendants(closure.childForFieldName('parameters') ?? closure, new Set(['variable_name']))[0]?.text;
  const body = closure.childForFieldName('body') ?? closure;
  const roots = body.type === 'compound_statement' ? descendants(body, new Set(['expression_statement'])).map((s) => s.namedChildren[0]) : [body];
  for (const node of roots) {
    if (!node) continue;
    const chain = phpChain(node);
    if (chain.root.text === parameter) blueprint(table, chain, out);
  }
}

/** The `up()` method's body, or the whole file when it has none. */
function upMethod(root: Node): Node {
  return descendants(root, new Set(['method_declaration'])).find((m) => m.childForFieldName('name')?.text === 'up')?.childForFieldName('body') ?? root;
}

const CHAIN_CALLS = new Set(['member_call_expression', 'scoped_call_expression', 'nullsafe_member_call_expression']);

/** The class constants of the migration, for SQL built from them: `'CREATE INDEX '.self::INDEX`. */
function constants(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const element of descendants(root, new Set(['const_element']))) {
    const [name, value] = element.namedChildren;
    const text = literal(value ?? undefined);
    if (name && text !== undefined) out.set(name.text, text);
  }
  return out;
}

/** A string the migration builds: literals joined with `.`, and its own constants. */
function phpString(node: Node | undefined, known: ReadonlyMap<string, string>): string | undefined {
  if (!node) return undefined;
  if (node.type === 'binary_expression' && node.childForFieldName('operator')?.text === '.') {
    const left = phpString(node.childForFieldName('left') ?? undefined, known);
    const right = phpString(node.childForFieldName('right') ?? undefined, known);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (node.type === 'class_constant_access_expression' && /^(self|static)$/.test(node.namedChildren[0]?.text ?? '')) return known.get(node.namedChildren[1]?.text ?? '');
  if (node.type === 'parenthesized_expression') return phpString(node.namedChildren[0] ?? undefined, known);
  return literal(node);
}

/** The steps of a Laravel migration, in order. */
export async function laravelOperations(source: string): Promise<Operation[]> {
  const engine = await syntaxEngine(['php']);
  const tree = engine.parse('php', source);
  try {
    const out: Operation[] = [];
    const known = constants(tree.rootNode);
    // The outermost call of each chain, wherever it is: in a loop, a closure, a transaction.
    const calls = descendants(upMethod(tree.rootNode), CHAIN_CALLS).filter((node) => {
      const parent = node.parent;
      return !(parent && CHAIN_CALLS.has(parent.type) && (parent.childForFieldName('object') ?? parent.childForFieldName('scope'))?.equals(node));
    });
    for (const node of calls) {
      const chain = phpChain(node);
      const facade = chain.root.text.replace(/^\\/, '').split('\\').at(-1);
      if (facade === 'Schema') schemaCall(chain, out);
      else if (facade === 'DB') dbCall(chain, out, known);
    }
    return out;
  } finally {
    tree.delete();
  }
}

function schemaCall(chain: Chain, out: Operation[]) {
  const call = chain.calls.find((c) => c.name !== 'connection');
  if (!call) return;
  const table = literal(call.args[0]);
  switch (call.name) {
    case 'create':
      if (!table) return;
      {
        const steps: Operation[] = [];
        closureSteps(table, call.args[1], steps);
        const columns: Column[] = [];
        const keys: Key[] = [];
        for (const step of steps) {
          if (step.op === 'add-column') columns.push(step.column);
          else if (step.op === 'add-key') keys.push(step.key);
        }
        out.push({ op: 'create-table', table, columns, keys });
      }
      return;
    case 'table':
      if (table) closureSteps(table, call.args[1], out);
      return;
    case 'drop':
    case 'dropIfExists':
      if (table) out.push({ op: 'drop-table', table });
      return;
    case 'rename': {
      const to = literal(call.args[1]);
      if (table && to) out.push({ op: 'rename-table', table, to });
      return;
    }
    case 'dropColumns':
      if (table) for (const name of literalList(call.args[1])) out.push({ op: 'drop-column', table, name });
      return;
    default:
      if (!/^(has|get|enable|disable|without|morph|default|blueprintResolver)/.test(call.name)) out.push({ op: 'skipped', text: `Schema::${call.name}` });
  }
}

/** SQL run as is, and rows written with the query builder. */
function dbCall(chain: Chain, out: Operation[], known: ReadonlyMap<string, string>) {
  const [first, ...rest] = chain.calls.filter((c) => c.name !== 'connection');
  if (!first) return;
  if (first.name === 'statement' || first.name === 'unprepared') {
    const sql = phpString(first.args[0], known);
    if (sql !== undefined) out.push(...sqlOperations(sql));
    else out.push({ op: 'skipped', text: `DB::${first.name}(…)` });
    return;
  }
  if (first.name !== 'table') return;
  const table = literal(first.args[0]);
  const last = rest.at(-1);
  if (!table || !last) return;
  const verb = ({ update: 'UPDATE', insert: 'INSERT', insertOrIgnore: 'INSERT', upsert: 'INSERT', updateOrInsert: 'UPDATE', delete: 'DELETE', truncate: 'TRUNCATE' } as const)[last.name as 'update'];
  if (!verb) return;
  const columns = verb === 'UPDATE' ? literalKeys(last.args[last.name === 'updateOrInsert' ? 1 : 0]) : [];
  out.push({ op: 'data', table, verb, ...(columns.length ? { columns } : {}) });
}
