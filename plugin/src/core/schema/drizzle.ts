/**
 * Drizzle's snapshots: `drizzle-kit generate` writes, next to each SQL migration, the whole
 * schema as JSON (`meta/0012_snapshot.json`). The snapshot before the PR's first migration and
 * the one after its last give the tables before and after, exactly as drizzle-kit saw them,
 * renames included. Formats of drizzle-kit 0.x for PostgreSQL, MySQL, SingleStore and SQLite.
 */
import type { Column, DataModel, Key, Table } from './model.ts';

/** A snapshot: `drizzle/meta/0012_snapshot.json`, with its folder and number. */
export const DRIZZLE_SNAPSHOT = /^(.*?)meta\/(\d+)_snapshot\.json$/;

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const text = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined);

/** `public.users` and `users` are one table; another schema stays in the name: `auth.users`. */
const tableName = (schema: unknown, name: string) => (typeof schema === 'string' && schema && schema !== 'public' ? `${schema}.${name}` : name);

/** `"public"."users"."name"` (or with backticks) as `users.name`. */
const metaName = (value: string) => {
  const parts = value.split('.').map((p) => p.replace(/^["`]|["`]$/g, ''));
  if (parts.length > 1 && parts[0] === 'public') parts.shift();
  return parts.join('.');
};

const DIALECTS = new Set(['postgresql', 'pg', 'mysql', 'singlestore', 'sqlite', 'turso']);

/** Whether the JSON is a snapshot this reader understands: drizzle-kit 0.x writes versions 5 to 7. */
export function isDrizzleSnapshot(json: unknown): json is Json {
  const snapshot = record(json);
  return DIALECTS.has(String(snapshot['dialect'])) && Number(snapshot['version']) <= 7 && typeof snapshot['tables'] === 'object';
}

function column(raw: Json): Column {
  const name = String(raw['name']);
  const type = String(raw['type'] ?? '');
  const primary = raw['primaryKey'] === true;
  const notNull = raw['notNull'] === true;
  const fallback = text(raw['default']);
  const identity = record(raw['identity']);
  const generated = record(raw['generated']);
  const parts = [
    type,
    primary ? 'PRIMARY KEY' : notNull ? 'NOT NULL' : '',
    fallback !== undefined ? `DEFAULT ${fallback}` : '',
    raw['autoincrement'] === true ? 'AUTOINCREMENT' : '',
    identity['type'] ? `GENERATED ${identity['type'] === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY` : '',
    generated['as'] ? `GENERATED ALWAYS AS (${String(generated['as'])})` : '',
    raw['onUpdate'] === true ? 'ON UPDATE' : '',
    raw['isUnique'] === true ? 'UNIQUE' : '',
  ];
  return {
    name,
    key: name,
    type: raw['typeSchema'] && raw['typeSchema'] !== 'public' ? `${String(raw['typeSchema'])}.${type}` : type,
    optional: !notNull && !primary,
    filled: fallback !== undefined || Boolean(identity['type']) || Boolean(generated['as']) || raw['autoincrement'] === true || /serial/i.test(type),
    unique: raw['isUnique'] === true,
    declaration: parts.filter(Boolean).join(' '),
  };
}

/** An index's columns: strings in older formats, `{ expression }` in newer ones. */
const indexColumns = (value: unknown) =>
  (Array.isArray(value) ? value : []).map((c) => (typeof c === 'string' ? c : String(record(c)['expression'] ?? ''))).join(', ');

function table(raw: Json): Table {
  const name = tableName(raw['schema'], String(raw['name']));
  const columns = Object.values(record(raw['columns'])).map((c) => column(record(c)));
  for (const [id, value] of Object.entries(record(raw['foreignKeys']))) {
    const fk = record(value);
    if (!fk['tableTo']) continue;
    const from = strings(fk['columnsFrom']);
    const on = [fk['onDelete'] && fk['onDelete'] !== 'no action' ? `ON DELETE ${String(fk['onDelete']).toUpperCase()}` : '', fk['onUpdate'] && fk['onUpdate'] !== 'no action' ? `ON UPDATE ${String(fk['onUpdate']).toUpperCase()}` : ''];
    columns.push({
      name: from.join(', '),
      key: `relation:${String(fk['name'] ?? id)}`,
      type: '',
      optional: true,
      filled: false,
      unique: false,
      relation: true,
      columns: from,
      declaration: [`${tableName(fk['schemaTo'], String(fk['tableTo']))}(${strings(fk['columnsTo']).join(', ')})`, ...on].filter(Boolean).join(' '),
    });
  }
  const keys: Key[] = [];
  for (const [id, value] of Object.entries(record(raw['indexes']))) {
    const index = record(value);
    const where = text(index['where']);
    const unique = index['isUnique'] === true;
    keys.push({ id: `index:${id}`, unique, text: `${unique ? 'UNIQUE' : 'INDEX'} ${String(index['name'] ?? id)} (${indexColumns(index['columns'])})${where ? ` WHERE ${where}` : ''}` });
  }
  for (const [id, value] of Object.entries(record(raw['uniqueConstraints']))) {
    const unique = record(value);
    keys.push({ id: `unique:${id}`, unique: true, text: `UNIQUE ${String(unique['name'] ?? id)} (${strings(unique['columns']).join(', ')})${unique['nullsNotDistinct'] === true ? ' NULLS NOT DISTINCT' : ''}` });
  }
  for (const [id, value] of Object.entries(record(raw['compositePrimaryKeys']))) {
    // Older formats squash it into "name;a,b".
    const columns = typeof value === 'string' ? (value.split(';').at(-1) ?? '').split(',') : strings(record(value)['columns']);
    keys.push({ id: `pk:${id}`, unique: true, text: `PRIMARY KEY (${columns.join(', ')})` });
  }
  for (const [id, value] of Object.entries({ ...record(raw['checkConstraints']), ...record(raw['checkConstraint']) })) {
    const check = record(value);
    keys.push({ id: `check:${id}`, unique: false, rule: true, text: `CHECK ${String(check['name'] ?? id)} (${String(check['value'] ?? '')})` });
  }
  return { kind: 'table', name, key: name, columns, keys, values: [] };
}

/** A snapshot as a data model, with the tables and columns drizzle-kit was told were renamed. */
export function drizzleModel(snapshot: Json): DataModel {
  const tables = Object.values(record(snapshot['tables'])).map((t) => table(record(t)));
  for (const value of Object.values(record(snapshot['enums']))) {
    const raw = record(value);
    const name = tableName(raw['schema'], String(raw['name']));
    // Older formats keep the values as an object of value to value.
    const values = Array.isArray(raw['values']) ? strings(raw['values']) : Object.keys(record(raw['values']));
    tables.push({ kind: 'enum', name, key: name, columns: [], keys: [], values });
  }
  const meta = record(snapshot['_meta']);
  const renames = (value: unknown) => Object.fromEntries(Object.entries(record(value)).map(([from, to]) => [metaName(from), metaName(String(to))]));
  const renamed = { tables: renames(meta['tables']), columns: renames(meta['columns']) };
  return { tables, ...(Object.keys(renamed.tables).length || Object.keys(renamed.columns).length ? { renamed } : {}) };
}

/** The renames of several snapshots in a row, oldest first, as the last one's. */
export function mergeRenames(models: readonly DataModel[]): DataModel['renamed'] {
  const tables: Record<string, string> = {};
  const columns: Record<string, string> = {};
  for (const model of models) {
    Object.assign(tables, model.renamed?.tables);
    Object.assign(columns, model.renamed?.columns);
  }
  return Object.keys(tables).length || Object.keys(columns).length ? { tables, columns } : undefined;
}
