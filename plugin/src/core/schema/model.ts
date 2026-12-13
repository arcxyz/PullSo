/**
 * The data model every schema reader fills in, and how two of them compare. A schema file
 * (Prisma) or a pair of snapshots (Drizzle) gives the tables before and after, compared here;
 * a migration (SQL, Laravel, Kysely) gives only its statements, turned into changes by
 * `migrationChanges`. Either way the changes that put the rows already stored at risk are
 * found by code: a dropped table or column, a new required column with no default, a column
 * that becomes required, a changed type, a new unique or other rule, a removed enum value.
 */
import type { SchemaChange, SchemaRisk } from '../types.ts';

/** One column of a table, or a relation to another table. */
export interface Column {
  /** How the source names it: a Prisma field, or the column itself. */
  name: string;
  /** What it is matched by before and after: its column, or `relation:` and its name. */
  key: string;
  /** What a change of type is judged by: the type, whether it is a list, the native type. */
  type: string;
  optional: boolean;
  /** The database fills it in for a new row: a default, an identity, a generated value. */
  filled: boolean;
  unique: boolean;
  /** A link to another table, not a column of its own (a Prisma relation, a foreign key). */
  relation?: boolean;
  /** For a foreign key: the columns it is made of, to tell a rule on stored rows from one on new columns. */
  columns?: string[];
  /** How it reads in its source, after its name: `String? @unique`, `text NOT NULL DEFAULT ''`. */
  declaration: string;
}

/** An index or a rule over a table's columns, as written: `@@unique([a, b])`, `UNIQUE "x" (a, b)`. */
export interface Key {
  text: string;
  /** The columns it covers, when they are plain columns. */
  columns?: string[];
  /** What it is matched by before and after, when its text is not enough (a named constraint). */
  id?: string;
  unique: boolean;
  /** A check or a foreign key, which rows already stored must follow. */
  rule?: boolean;
}

export interface Table {
  kind: 'table' | 'view' | 'type' | 'enum';
  /** How the PR's code names it: the Prisma model, or the table. */
  name: string;
  /** What it is matched by before and after: the table it is stored in. */
  key: string;
  /** How it reads when it is renamed: `Account (accounts)`. */
  label?: string;
  columns: Column[];
  keys: Key[];
  /** For an enum: its values. */
  values: string[];
  /** Known only from changes to it (a migration that alters a table it does not create). */
  partial?: boolean;
}

export interface DataModel {
  tables: Table[];
  /** Tables and columns renamed on purpose (Drizzle records them): old key to new key. */
  renamed?: { tables?: Record<string, string>; columns?: Record<string, string> };
}

const isEnum = (table: Table) => table.kind === 'enum';
const aspectOf = (column: Column) => (column.relation ? 'relation' : 'field');

/**
 * Whether a new unique rule or foreign key can break the rows already stored: not when it
 * covers only new columns that start empty (NULL is never a duplicate nor a broken link), and
 * always when it covers a column that was there, or a new one every row gets a value in.
 */
const mayBreakRows = (columns: readonly string[] | undefined, added: ReadonlyMap<string, Column>) =>
  !columns?.length || !columns.every((name) => {
    const column = added.get(name);
    return column !== undefined && column.optional && !column.filled;
  });

/** A new column's risk in a table that may hold rows. */
function addedColumnRisk(column: Column, added: ReadonlyMap<string, Column>): SchemaRisk | undefined {
  // A Prisma back-relation (`posts Post[]`) stores nothing in this table.
  if (column.relation) return column.columns?.length && mayBreakRows(column.columns, added) ? 'new-rule' : undefined;
  if (!column.optional && !column.filled) return 'required-no-default';
  if (column.unique && mayBreakRows([column.name], added)) return 'new-unique';
  return undefined;
}

/** Changes of one table that exists before and after. */
function compareTable(before: Table, after: Table, renamedColumns: Readonly<Record<string, string>>, renamedOnPurpose: boolean): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const model = after.name;
  // A stored table holds rows; a view or a composite type holds none of its own to lose.
  const stored = after.kind === 'table';
  const renamed = new Map<string, string>();
  for (const [from, to] of Object.entries(renamedColumns)) {
    const [table, column] = [from.slice(0, from.lastIndexOf('.')), from.slice(from.lastIndexOf('.') + 1)];
    if (table === before.key) renamed.set(column, to.slice(to.lastIndexOf('.') + 1));
  }
  const old = new Map(before.columns.map((c) => [renamed.get(c.key) ?? c.key, c]));
  const now = new Map(after.columns.map((c) => [c.key, c]));
  const added = new Map([...now].filter(([key]) => !old.has(key)).map(([, column]) => [column.name, column]));
  for (const [key, column] of now) {
    const was = old.get(key);
    const aspect = aspectOf(column);
    if (!was) {
      const risk = stored ? addedColumnRisk(column, added) : undefined;
      changes.push({ aspect, change: 'added', model, name: column.name, to: column.declaration, ...(risk ? { risk } : {}) });
      continue;
    }
    if (was.declaration === column.declaration && was.name === column.name) continue;
    let risk: SchemaRisk | undefined;
    if (stored && aspect === 'field') {
      if (was.type !== column.type) risk = 'type-changed';
      else if (was.optional && !column.optional) risk = 'now-required';
      else if (!was.unique && column.unique) risk = 'new-unique';
    }
    changes.push({ aspect, change: 'changed', model, name: column.name, from: `${was.name === column.name ? '' : `${was.name} `}${was.declaration}`, to: column.declaration, ...(risk ? { risk } : {}) });
  }
  for (const [key, column] of old) {
    if (now.has(key)) continue;
    changes.push({ aspect: aspectOf(column), change: 'removed', model, name: column.name, from: column.declaration, ...(stored && !column.relation ? { risk: 'drops-data' as const } : {}) });
  }
  const keyOf = (key: Key) => key.id ?? key.text.replace(/\s+/g, '');
  const oldKeys = new Map(before.keys.map((k) => [keyOf(k), k]));
  const newKeys = new Set(after.keys.map(keyOf));
  for (const key of after.keys) {
    const was = oldKeys.get(keyOf(key));
    if (was && was.text.replace(/\s+/g, '') === key.text.replace(/\s+/g, '')) continue;
    const risk: SchemaRisk | undefined =
      !stored || !mayBreakRows(key.columns, added) ? undefined : key.unique && !was?.unique ? 'new-unique' : key.rule && !was?.rule ? 'new-rule' : undefined;
    changes.push(was ? { aspect: 'index', change: 'changed', model, name: key.text, from: was.text, to: key.text, ...(risk ? { risk } : {}) } : { aspect: 'index', change: 'added', model, name: key.text, ...(risk ? { risk } : {}) });
  }
  for (const key of before.keys) if (!newKeys.has(keyOf(key))) changes.push({ aspect: 'index', change: 'removed', model, name: key.text });
  if (before.key !== after.key || before.name !== after.name) {
    const label = (table: Table) => table.label ?? table.name;
    // A table stored under another name loses its rows, unless the source says it was renamed.
    const lost = before.key !== after.key && stored && !renamedOnPurpose;
    changes.unshift({ aspect: 'model', change: 'changed', model, from: label(before), to: label(after), ...(lost ? { risk: 'drops-data' as const } : {}) });
  }
  return changes;
}

/** Every change from one data model to the other, tables and enums in the order the new one has them. */
export function compareModels(before: DataModel | undefined, after: DataModel | undefined): SchemaChange[] {
  const old = before?.tables ?? [];
  const now = after?.tables ?? [];
  const renamedTables = after?.renamed?.tables ?? {};
  const key = (table: Table) => `${isEnum(table) ? 'enum' : 'table'}:${table.key}`;
  const oldByKey = new Map(old.map((t) => [key(t), t]));
  // A table renamed on purpose is matched by its old key.
  for (const [from, to] of Object.entries(renamedTables)) {
    const table = oldByKey.get(`table:${from}`);
    if (table) oldByKey.set(`table:${to}`, table);
  }
  const renamedColumns = after?.renamed?.columns ?? {};
  const matched = new Set<Table>();
  const changes: SchemaChange[] = [];
  for (const table of now) {
    const was = oldByKey.get(key(table));
    if (was) matched.add(was);
    if (isEnum(table)) {
      if (!was) {
        changes.push({ aspect: 'enum', change: 'added', model: table.name, to: table.values.join(', ') });
        continue;
      }
      for (const value of table.values) if (!was.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'added', model: table.name, name: value });
      for (const value of was.values) if (!table.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'removed', model: table.name, name: value, risk: 'enum-value-removed' });
      continue;
    }
    if (!was) {
      // A table known only from changes to it was not created: only those changes are new.
      changes.push(...(table.partial ? compareTable({ ...table, columns: [], keys: [] }, table, {}, false) : addedTable(table)));
      continue;
    }
    changes.push(...compareTable(was, table, renamedColumns, Object.hasOwn(renamedTables, was.key)));
  }
  for (const table of old) {
    if (matched.has(table)) continue;
    if (isEnum(table)) changes.push({ aspect: 'enum', change: 'removed', model: table.name, from: table.values.join(', ') });
    else if (table.partial) changes.push(...compareTable(table, { ...table, columns: [], keys: [] }, {}, false));
    else changes.push({ aspect: 'model', change: 'removed', model: table.name, from: columnCount(table), ...(table.kind === 'table' ? { risk: 'drops-data' as const } : {}) });
  }
  return changes;
}

const columnCount = (table: Table) => `${table.columns.length} ${table.columns.length === 1 ? 'field' : 'fields'}`;

/** A new table: itself, then each of its columns and keys. Nothing in it is at risk: it holds no rows yet. */
function addedTable(table: Table): SchemaChange[] {
  return [
    { aspect: 'model', change: 'added', model: table.name, to: columnCount(table) },
    ...table.columns.map((c): SchemaChange => ({ aspect: aspectOf(c), change: 'added', model: table.name, name: c.name, to: c.declaration })),
    ...table.keys.map((k): SchemaChange => ({ aspect: 'index', change: 'added', model: table.name, name: k.text })),
  ];
}

/** How many columns of each changed table the PR leaves as they were, for the card's "unchanged" line. */
export function unchangedColumns(after: DataModel | undefined, changes: readonly SchemaChange[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const table of after?.tables ?? []) {
    if (isEnum(table)) continue;
    const own = changes.filter((c) => c.model === table.name);
    // A new table has no columns "left as they were".
    if (!own.length || own.some((c) => c.aspect === 'model' && c.change === 'added')) continue;
    const touched = new Set(own.filter((c) => c.aspect === 'field' || c.aspect === 'relation').map((c) => c.name));
    out[table.name] = table.columns.filter((c) => !touched.has(c.name)).length;
  }
  return out;
}

/** One step of a migration, as read from SQL, a Laravel migration or a Kysely one. */
export type Operation =
  | { op: 'create-table'; table: string; columns: Column[]; keys: Key[] }
  | { op: 'drop-table'; table: string }
  | { op: 'rename-table'; table: string; to: string }
  | { op: 'add-column'; table: string; column: Column }
  | { op: 'drop-column'; table: string; name: string }
  | { op: 'rename-column'; table: string; name: string; to: string }
  /** A column changed in place: a new type, required or not, a new default, or wholly redefined. */
  | { op: 'alter-column'; table: string; name: string; type?: string; required?: boolean; default?: string | null; redefined?: string }
  | { op: 'add-key'; table: string; key: Key }
  /** An index or constraint dropped by name; the table is unknown for a bare `DROP INDEX`. */
  | { op: 'drop-key'; table?: string; name: string }
  | { op: 'create-enum'; name: string; values: string[] }
  | { op: 'add-enum-value'; name: string; value: string }
  | { op: 'rename-enum-value'; name: string; value: string; to: string }
  | { op: 'drop-enum'; name: string }
  /** A view or a materialized view: it holds no rows of its own to lose. */
  | { op: 'create-view'; name: string }
  | { op: 'drop-view'; name: string }
  /** Rows written by the migration itself; `columns` are the ones an update sets. */
  | { op: 'data'; table: string; verb: 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE'; columns?: string[] }
  /** A statement PullSo does not turn into a change: a function, a trigger, a policy. */
  | { op: 'skipped'; text: string };

/** The table a dropped index belongs to, when the migration does not say. */
export const NO_TABLE = '';

/**
 * The changes a migration makes, from its steps alone: it does not say how the tables were
 * before, so a table it does not create is taken to hold rows. A column the migration fills
 * with an UPDATE before making it required is not flagged.
 */
export function migrationChanges(operations: readonly Operation[]): { changes: SchemaChange[]; skipped: string[] } {
  const changes: SchemaChange[] = [];
  const skipped: string[] = [];
  const created = new Map<string, Extract<Operation, { op: 'create-table' }>>();
  const dropped = new Set<string>();
  const droppedEnums = new Map<string, number>();
  const filledColumns = new Set<string>();
  // Columns this migration adds, by table, for the rules and keys it puts on them.
  const newColumns = new Map<string, Map<string, Column>>();
  const addedTo = (table: string) => newColumns.get(table) ?? new Map<string, Column>();
  const views = new Set<string>();
  const stored = (table: string) => !created.has(table) && !views.has(table);
  // SQLite's copies of tables being rebuilt, to the table each becomes.
  const copies = new Map<string, string>();
  for (const [index, operation] of operations.entries()) {
    switch (operation.op) {
      case 'create-table': {
        // SQLite changes a table by copying it: CREATE __new_x, INSERT … SELECT, DROP x, RENAME __new_x TO x.
        const rebuild = operations.slice(index + 1).find((o) => o.op === 'rename-table' && o.table === operation.table);
        if (rebuild?.op === 'rename-table' && (dropped.has(rebuild.to) || operations.slice(index + 1).some((o) => o.op === 'drop-table' && o.table === rebuild.to))) {
          created.set(operation.table, operation);
          copies.set(operation.table, rebuild.to);
          changes.push({ aspect: 'model', change: 'changed', model: rebuild.to, to: 'rebuilt' });
          continue;
        }
        created.set(operation.table, operation);
        const added = addedTable({ kind: 'table', name: operation.table, key: operation.table, columns: operation.columns, keys: operation.keys, values: [] });
        // A table dropped and created again starts empty: its rows are gone.
        const removed = changes.findIndex((c) => c.aspect === 'model' && c.change === 'removed' && c.model === operation.table);
        if (removed >= 0) {
          changes.splice(removed, 1, { aspect: 'model', change: 'changed', model: operation.table, to: 'recreated', risk: 'drops-data' });
          changes.push(...added.slice(1));
        } else changes.push(...added);
        continue;
      }
      case 'drop-table': {
        dropped.add(operation.table);
        const rebuilt = changes.some((c) => c.aspect === 'model' && c.model === operation.table && c.to === 'rebuilt');
        if (rebuilt || !stored(operation.table)) continue;
        changes.push({ aspect: 'model', change: 'removed', model: operation.table, risk: 'drops-data' });
        continue;
      }
      case 'rename-table': {
        const copy = created.get(operation.table);
        if (copy && changes.some((c) => c.aspect === 'model' && c.model === operation.to && c.to === 'rebuilt')) {
          created.delete(operation.table);
          continue;
        }
        if (copy) {
          // A table created and renamed in the same migration is simply new under its last name.
          for (const change of changes) if (change.model === operation.table) change.model = operation.to;
          created.delete(operation.table);
          created.set(operation.to, copy);
          continue;
        }
        changes.push({ aspect: 'model', change: 'changed', model: operation.to, from: operation.table, to: operation.to });
        continue;
      }
      case 'add-column': {
        const { table, column } = operation;
        if (!column.relation) newColumns.set(table, addedTo(table).set(column.name, column));
        const risk = stored(table) ? addedColumnRisk(column, addedTo(table)) : undefined;
        changes.push({ aspect: aspectOf(column), change: 'added', model: table, name: column.name, to: column.declaration, ...(risk ? { risk } : {}) });
        continue;
      }
      case 'drop-column':
        changes.push({ aspect: 'field', change: 'removed', model: operation.table, name: operation.name, ...(stored(operation.table) ? { risk: 'drops-data' as const } : {}) });
        continue;
      case 'rename-column':
        changes.push({ aspect: 'field', change: 'changed', model: operation.table, name: operation.to, from: operation.name, to: operation.to });
        continue;
      case 'alter-column': {
        const { table, name } = operation;
        const at = stored(table) && !addedTo(table).has(name);
        const parts: string[] = [];
        let risk: SchemaRisk | undefined;
        if (operation.redefined !== undefined) {
          parts.push(operation.redefined);
          if (at) risk = 'redefined';
        }
        if (operation.type !== undefined) {
          parts.push(`type ${operation.type}`);
          if (at) risk = 'type-changed';
        }
        if (operation.required !== undefined) {
          parts.push(operation.required ? 'NOT NULL' : 'NULL allowed');
          if (operation.required && at && !filledColumns.has(`${table}.${name}`)) risk ??= 'now-required';
        }
        if (operation.default !== undefined) parts.push(operation.default === null ? 'no default' : `DEFAULT ${operation.default}`);
        changes.push({ aspect: 'field', change: 'changed', model: table, name, to: parts.join(', '), ...(risk ? { risk } : {}) });
        continue;
      }
      case 'add-key': {
        const { table, key } = operation;
        // A rule on a new table, or on new columns that start empty, has no stored rows to break.
        const risk: SchemaRisk | undefined = !stored(table) || !mayBreakRows(key.columns, addedTo(table)) ? undefined : key.unique ? 'new-unique' : key.rule ? 'new-rule' : undefined;
        changes.push({ aspect: 'index', change: 'added', model: table, name: key.text, ...(risk ? { risk } : {}) });
        continue;
      }
      case 'drop-key':
        changes.push({ aspect: 'index', change: 'removed', model: operation.table ?? NO_TABLE, name: operation.name });
        continue;
      case 'create-enum': {
        // Removing a value from a Postgres enum means dropping the type and creating it again.
        const recreated = droppedEnums.get(operation.name);
        const before = recreated === undefined ? undefined : operations.slice(0, recreated).findLast((o) => o.op === 'create-enum' && o.name === operation.name);
        if (recreated !== undefined) {
          const at = changes.findIndex((c) => c.aspect === 'enum' && c.change === 'removed' && c.model === operation.name);
          if (at >= 0) changes.splice(at, 1);
          changes.push({ aspect: 'enum', change: 'changed', model: operation.name, to: operation.values.join(', ') });
          if (before?.op === 'create-enum') {
            for (const value of before.values) if (!operation.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'removed', model: operation.name, name: value, risk: 'enum-value-removed' });
            for (const value of operation.values) if (!before.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'added', model: operation.name, name: value });
          }
          continue;
        }
        changes.push({ aspect: 'enum', change: 'added', model: operation.name, to: operation.values.join(', ') });
        continue;
      }
      case 'add-enum-value':
        changes.push({ aspect: 'enum-value', change: 'added', model: operation.name, name: operation.value });
        continue;
      case 'rename-enum-value':
        changes.push({ aspect: 'enum-value', change: 'changed', model: operation.name, name: operation.to, from: operation.value, to: operation.to });
        continue;
      case 'drop-enum':
        droppedEnums.set(operation.name, index);
        changes.push({ aspect: 'enum', change: 'removed', model: operation.name });
        continue;
      case 'create-view':
        views.add(operation.name);
        changes.push({ aspect: 'model', change: 'added', model: operation.name, to: 'view' });
        continue;
      case 'drop-view':
        changes.push({ aspect: 'model', change: 'removed', model: operation.name, from: 'view' });
        continue;
      case 'data': {
        const { verb, columns } = operation;
        // Rows copied into a table being rebuilt are written to the table it becomes.
        const table = copies.get(operation.table) ?? operation.table;
        if (verb === 'UPDATE' || verb === 'INSERT') for (const column of columns ?? []) filledColumns.add(`${table}.${column}`);
        const risk = (verb === 'DELETE' || verb === 'TRUNCATE') && stored(table) ? ('drops-data' as const) : undefined;
        changes.push({ aspect: 'data', change: 'changed', model: table, name: verb, ...(columns?.length ? { to: columns.join(', ') } : {}), ...(risk ? { risk } : {}) });
        continue;
      }
      case 'skipped':
        skipped.push(operation.text);
        continue;
    }
  }
  return { changes, skipped };
}

/**
 * Puts what the migrations do next to the changes found by comparing the schema before and
 * after: the rows they write, and the tables they drop and create again (which lose every row,
 * so the risks of their columns no longer apply). A column the migration fills in for the rows
 * already stored, with an UPDATE or with the INSERT that copies a table being rebuilt, is not
 * flagged.
 */
export function withMigrations(compared: readonly SchemaChange[], fromMigrations: readonly SchemaChange[]): SchemaChange[] {
  const recreated = new Set(fromMigrations.filter((c) => c.aspect === 'model' && c.to === 'recreated').map((c) => c.model));
  const filled = new Set(fromMigrations.filter((c) => c.aspect === 'data' && (c.name === 'UPDATE' || c.name === 'INSERT') && c.to).flatMap((c) => c.to!.split(', ').map((column) => `${c.model}.${column}`)));
  const out: SchemaChange[] = [];
  for (const change of compared) {
    if (recreated.has(change.model) && !out.some((c) => c.model === change.model && c.to === 'recreated')) {
      out.push(fromMigrations.find((c) => c.model === change.model && c.to === 'recreated')!);
    }
    const credited = (change.risk === 'required-no-default' || change.risk === 'now-required') && filled.has(`${change.model}.${change.name}`);
    if ((recreated.has(change.model) && change.aspect !== 'model') || credited) {
      const { risk: _risk, ...rest } = change;
      out.push(rest);
    } else out.push(change);
  }
  return [...out, ...fromMigrations.filter((c) => c.aspect === 'data')];
}

/**
 * Applies a migration's steps to a data model, to compare two versions of a schema dump or of
 * an edited migration. A step on a table the model does not have yet adds the table.
 */
export function applyOperations(operations: readonly Operation[]): DataModel {
  const tables = new Map<string, Table>();
  const table = (name: string) => {
    let found = tables.get(`table:${name}`);
    if (!found) {
      found = { kind: 'table', name, key: name, columns: [], keys: [], values: [], partial: true };
      tables.set(`table:${name}`, found);
    }
    return found;
  };
  for (const operation of operations) {
    switch (operation.op) {
      case 'create-table':
        tables.set(`table:${operation.table}`, { kind: 'table', name: operation.table, key: operation.table, columns: [...operation.columns], keys: [...operation.keys], values: [] });
        break;
      case 'drop-table':
        tables.delete(`table:${operation.table}`);
        break;
      case 'rename-table': {
        const found = table(operation.table);
        tables.delete(`table:${operation.table}`);
        tables.set(`table:${operation.to}`, { ...found, name: operation.to, key: operation.to });
        break;
      }
      case 'add-column':
        table(operation.table).columns.push(operation.column);
        break;
      case 'drop-column': {
        const found = table(operation.table);
        found.columns = found.columns.filter((c) => c.name !== operation.name);
        break;
      }
      case 'rename-column': {
        const found = table(operation.table);
        found.columns = found.columns.map((c) => (c.name === operation.name ? { ...c, name: operation.to, key: operation.to } : c));
        break;
      }
      case 'alter-column': {
        const found = table(operation.table);
        found.columns = found.columns.map((c) => {
          if (c.name !== operation.name) return c;
          const next = { ...c };
          if (operation.type !== undefined) next.type = operation.type;
          if (operation.required !== undefined) next.optional = !operation.required;
          if (operation.default !== undefined) next.filled = operation.default !== null;
          const parts = [operation.redefined, operation.type && `type ${operation.type}`, operation.required !== undefined && (operation.required ? 'NOT NULL' : 'NULL allowed'), operation.default !== undefined && (operation.default === null ? 'no default' : `DEFAULT ${operation.default}`)];
          next.declaration = `${c.declaration}; ${parts.filter(Boolean).join(', ')}`;
          return next;
        });
        break;
      }
      case 'add-key':
        table(operation.table).keys.push(operation.key);
        break;
      case 'drop-key':
        for (const found of tables.values()) found.keys = found.keys.filter((k) => k.id !== operation.name);
        break;
      case 'create-enum':
        tables.set(`enum:${operation.name}`, { kind: 'enum', name: operation.name, key: operation.name, columns: [], keys: [], values: [...operation.values] });
        break;
      case 'add-enum-value': {
        const found = tables.get(`enum:${operation.name}`);
        if (found) found.values.push(operation.value);
        break;
      }
      case 'rename-enum-value': {
        const found = tables.get(`enum:${operation.name}`);
        if (found) found.values = found.values.map((v) => (v === operation.value ? operation.to : v));
        break;
      }
      case 'drop-enum':
        tables.delete(`enum:${operation.name}`);
        break;
      case 'create-view':
        tables.set(`table:${operation.name}`, { kind: 'view', name: operation.name, key: operation.name, columns: [], keys: [], values: [] });
        break;
      case 'drop-view':
        tables.delete(`table:${operation.name}`);
        break;
      case 'data':
      case 'skipped':
        break;
    }
  }
  return { tables: [...tables.values()] };
}
