/**
 * What a PR does to the data model, read from its Prisma schema before and after: tables
 * (models), columns and relations (fields), indexes, enums and their values. A schema diff
 * read line by line hides what matters to the data already stored, so the risky changes are
 * found by code: a dropped table or column, a new required column with no default, a column
 * that becomes required, a changed type, a new unique rule, a removed enum value.
 */

import { fileVersions } from './patch.ts';
import type { SchemaChange, SchemaReport, SchemaRisk, Tour } from './types.ts';

/** One field of a model, as declared. */
interface Field {
  name: string;
  /** The column it is stored in: its `@map`, or its name. */
  column: string;
  /** The type without `?` and `[]`: `String`, `Int`, another model, `Unsupported("…")`. */
  type: string;
  optional: boolean;
  list: boolean;
  /** Its attributes, as written, in order: `@id`, `@default(now())`, `@db.VarChar(40)`. */
  attributes: string[];
}

/** One model (a table), view, composite type or enum. */
interface Block {
  kind: 'model' | 'view' | 'type' | 'enum';
  name: string;
  /** The table it is stored in: its `@@map`, or its name. */
  table: string;
  fields: Field[];
  /** Block attributes: `@@id([a, b])`, `@@unique([email])`, `@@index([createdAt])`. */
  attributes: string[];
  /** For an enum: its values. */
  values: string[];
}

export interface PrismaSchema {
  blocks: Block[];
}

export const MAX_SCHEMA_FILES = 4;
export const MAX_SCHEMA_BYTES = 2_000_000;

/** Prisma schema files: `schema.prisma`, or any `.prisma` file of a multi-file schema. */
export const isSchemaPath = (path: string) => /\.prisma$/i.test(path);

export function schemaFilesOf(tour: Pick<Tour, 'files'>) {
  return tour.files.filter((f) => !f.binary && isSchemaPath(f.path)).slice(0, MAX_SCHEMA_FILES);
}

/** Prisma's migrations: `migrations/<timestamp>_<name>/migration.sql`. */
const MIGRATION = /(^|\/)migrations\/[^/]+\/migration\.sql$/;

/** Drops `//` comments (and `///` documentation) outside strings. */
function stripComment(line: string): string {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

/** Splits a field's attributes, keeping parentheses and strings whole: `@default(dbgenerated("x y"))`. */
function splitAttributes(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      current += c;
      if (c === '\\') current += text[++i] ?? '';
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === '@' && depth === 0 && text[i - 1] !== '@' && current.trim()) {
      out.push(current.trim());
      current = '';
    }
    current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out.map((a) => a.replace(/\s+/g, ' ').replace(/\s*([(),[\]:])\s*/g, '$1').replace(/,(?=\S)/g, ', '));
}

/** The string argument of `@map("x")` or `@@map("x")`, if any. */
const mapped = (attributes: readonly string[], prefix: string) => {
  for (const attribute of attributes) {
    const match = new RegExp(`^${prefix}\\((?:name:\\s*)?"([^"]*)"`).exec(attribute);
    if (match) return match[1];
  }
  return undefined;
};

/** Reads the models, views, composite types and enums of a Prisma schema. Other blocks are skipped. */
export function parsePrisma(text: string): PrismaSchema {
  const blocks: Block[] = [];
  let current: Block | undefined;
  let skipping = false;
  for (const raw of text.split('\n')) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    if (!current && !skipping) {
      const open = /^(model|view|type|enum)\s+(\w+)\s*\{$/.exec(line);
      if (open) current = { kind: open[1] as Block['kind'], name: open[2]!, table: open[2]!, fields: [], attributes: [], values: [] };
      else if (/\{$/.test(line)) skipping = true;
      continue;
    }
    if (line === '}') {
      if (current) {
        current.table = mapped(current.attributes, '@@map') ?? current.name;
        blocks.push(current);
      }
      current = undefined;
      skipping = false;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('@@')) {
      current.attributes.push(...splitAttributes(line));
      continue;
    }
    if (current.kind === 'enum') {
      const value = /^(\w+)/.exec(line)?.[1];
      if (value) current.values.push(value);
      continue;
    }
    const field = /^(\w+)\s+(Unsupported\("(?:[^"\\]|\\.)*"\)|[\w.]+)(\[\])?(\?)?\s*(.*)$/.exec(line);
    if (!field) continue;
    const attributes = splitAttributes(field[5] ?? '');
    current.fields.push({
      name: field[1]!,
      column: mapped(attributes, '@map') ?? field[1]!,
      type: field[2]!,
      list: Boolean(field[3]),
      optional: Boolean(field[4]),
      attributes,
    });
  }
  return { blocks };
}

/** `String? @unique @default("")`: how a field reads in the schema, after its name. */
const declaration = (field: Field) => `${field.type}${field.list ? '[]' : ''}${field.optional ? '?' : ''}${field.attributes.length ? ` ${field.attributes.join(' ')}` : ''}`;

const has = (field: Field, name: string) => field.attributes.some((a) => a === name || a.startsWith(`${name}(`));
/** The native database type, `@db.VarChar(40)`, if the field names one. */
const nativeType = (field: Field) => field.attributes.find((a) => a.startsWith('@db.'));
/** A value the database fills in by itself for a new row: a default, `@updatedAt`, or an id it generates. */
const filled = (field: Field) => has(field, '@default') || has(field, '@updatedAt');

/** What a field is in the database: a relation to another model is not a column. */
const isRelation = (field: Field, models: ReadonlySet<string>) => models.has(field.type);

/** The fields of `@@unique([a, b])` or `@@id([a, b])`, as written. */
const blockKey = (attribute: string) => attribute.replace(/\s+/g, '');

/** Changes of one model that exists before and after. */
function compareModel(before: Block, after: Block, modelsBefore: ReadonlySet<string>, modelsAfter: ReadonlySet<string>): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const model = after.name;
  const relation = (field: Field, models: ReadonlySet<string>) => isRelation(field, models);
  const old = new Map(before.fields.map((f) => [relation(f, modelsBefore) ? `relation:${f.name}` : f.column, f]));
  const now = new Map(after.fields.map((f) => [relation(f, modelsAfter) ? `relation:${f.name}` : f.column, f]));
  // A stored model is a table; a view or a composite type holds no rows of its own to lose.
  const stored = after.kind === 'model';
  for (const [key, field] of now) {
    const was = old.get(key);
    const aspect = key.startsWith('relation:') ? 'relation' : 'field';
    if (!was) {
      const risk: SchemaRisk | undefined =
        stored && aspect === 'field' && !field.optional && !field.list && !filled(field) ? 'required-no-default' : stored && has(field, '@unique') ? 'new-unique' : undefined;
      changes.push({ aspect, change: 'added', model, name: field.name, to: declaration(field), ...(risk ? { risk } : {}) });
      continue;
    }
    if (declaration(was) === declaration(field) && was.name === field.name) continue;
    let risk: SchemaRisk | undefined;
    if (stored && aspect === 'field') {
      if (was.type !== field.type || was.list !== field.list || nativeType(was) !== nativeType(field)) risk = 'type-changed';
      else if (was.optional && !field.optional) risk = filled(field) ? undefined : 'now-required';
      else if (!has(was, '@unique') && has(field, '@unique')) risk = 'new-unique';
      if (risk === undefined && was.optional && !field.optional) risk = 'now-required';
    }
    changes.push({ aspect, change: 'changed', model, name: field.name, from: `${was.name === field.name ? '' : `${was.name} `}${declaration(was)}`, to: declaration(field), ...(risk ? { risk } : {}) });
  }
  for (const [key, field] of old) {
    if (now.has(key)) continue;
    const aspect = key.startsWith('relation:') ? 'relation' : 'field';
    changes.push({ aspect, change: 'removed', model, name: field.name, from: declaration(field), ...(stored && aspect === 'field' ? { risk: 'drops-data' as const } : {}) });
  }
  const oldKeys = new Set(before.attributes.filter((a) => !a.startsWith('@@map')).map(blockKey));
  const newKeys = new Set(after.attributes.filter((a) => !a.startsWith('@@map')).map(blockKey));
  for (const attribute of after.attributes) {
    if (attribute.startsWith('@@map') || oldKeys.has(blockKey(attribute))) continue;
    const unique = /^@@(unique|id)\b/.test(attribute);
    changes.push({ aspect: 'index', change: 'added', model, name: attribute, ...(stored && unique ? { risk: 'new-unique' as const } : {}) });
  }
  for (const attribute of before.attributes) {
    if (attribute.startsWith('@@map') || newKeys.has(blockKey(attribute))) continue;
    changes.push({ aspect: 'index', change: 'removed', model, name: attribute });
  }
  if (before.table !== after.table || before.name !== after.name) {
    changes.unshift({ aspect: 'model', change: 'changed', model, from: before.table === before.name ? before.name : `${before.name} (${before.table})`, to: after.table === after.name ? after.name : `${after.name} (${after.table})`, ...(before.table !== after.table && stored ? { risk: 'drops-data' as const } : {}) });
  }
  return changes;
}

/** Every change from one schema to the other, tables and enums in the order the new schema has them. */
export function compareSchemas(before: PrismaSchema | undefined, after: PrismaSchema | undefined): SchemaChange[] {
  const old = before?.blocks ?? [];
  const now = after?.blocks ?? [];
  const modelsBefore = new Set(old.filter((b) => b.kind !== 'enum').map((b) => b.name));
  const modelsAfter = new Set(now.filter((b) => b.kind !== 'enum').map((b) => b.name));
  // A renamed model keeps its table through `@@map`, so it is matched by table.
  const key = (block: Block) => `${block.kind === 'enum' ? 'enum' : 'model'}:${block.kind === 'enum' ? block.name : block.table}`;
  const oldByKey = new Map(old.map((b) => [key(b), b]));
  const newKeys = new Set(now.map(key));
  const changes: SchemaChange[] = [];
  for (const block of now) {
    const was = oldByKey.get(key(block));
    if (block.kind === 'enum') {
      if (!was) {
        changes.push({ aspect: 'enum', change: 'added', model: block.name, to: block.values.join(', ') });
        continue;
      }
      for (const value of block.values) if (!was.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'added', model: block.name, name: value });
      for (const value of was.values) if (!block.values.includes(value)) changes.push({ aspect: 'enum-value', change: 'removed', model: block.name, name: value, risk: 'enum-value-removed' });
      continue;
    }
    if (!was) {
      changes.push({ aspect: 'model', change: 'added', model: block.name, to: `${block.fields.length} fields` });
      for (const field of block.fields) changes.push({ aspect: isRelation(field, modelsAfter) ? 'relation' : 'field', change: 'added', model: block.name, name: field.name, to: declaration(field) });
      for (const attribute of block.attributes) if (!attribute.startsWith('@@map')) changes.push({ aspect: 'index', change: 'added', model: block.name, name: attribute });
      continue;
    }
    changes.push(...compareModel(was, block, modelsBefore, modelsAfter));
  }
  for (const block of old) {
    if (newKeys.has(key(block))) continue;
    if (block.kind === 'enum') changes.push({ aspect: 'enum', change: 'removed', model: block.name, from: block.values.join(', ') });
    else changes.push({ aspect: 'model', change: 'removed', model: block.name, from: `${block.fields.length} fields`, ...(block.kind === 'model' ? { risk: 'drops-data' as const } : {}) });
  }
  return changes;
}

/** How many fields of each model the PR leaves as they were, for the card's "unchanged" line. */
export function unchangedFields(after: PrismaSchema | undefined, changes: readonly SchemaChange[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const block of after?.blocks ?? []) {
    if (block.kind === 'enum') continue;
    const touched = new Set(changes.filter((c) => c.model === block.name && (c.aspect === 'field' || c.aspect === 'relation')).map((c) => c.name));
    // A new table has no fields "left as they were".
    if (!changes.some((c) => c.model === block.name) || changes.some((c) => c.model === block.name && c.aspect === 'model' && c.change === 'added')) continue;
    out[block.name] = block.fields.filter((f) => !touched.has(f.name)).length;
  }
  return out;
}

/**
 * The data model reports of a tour's changed Prisma schema files. A modified file's base comes
 * from its head and the diff, or from `bases` when the diff does not fit the head.
 */
export function schemaReports(
  tour: Pick<Tour, 'files' | 'hunks'>,
  lines: ReadonlyMap<string, readonly string[]>,
  heads: ReadonlyMap<string, string>,
  bases: ReadonlyMap<string, string> = new Map(),
): SchemaReport[] {
  const migrations = tour.files.filter((f) => f.status === 'added' && MIGRATION.test(f.path));
  return schemaFilesOf(tour).map((file) => {
    const folder = file.path.replace(/[^/]*$/, '');
    // Prisma keeps migrations next to the schema: prisma/schema.prisma and prisma/migrations/.
    const own = migrations.filter((m) => m.path.startsWith(folder)).map((m) => m.path);
    const report: SchemaReport = { fileId: file.id, path: file.path, kind: 'prisma', changes: [], unchanged: {}, migrations: own };
    const hunks = tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: lines.get(h.id) ?? [] }));
    const head = heads.get(file.path);
    const versions = fileVersions(file, hunks, head);
    const base = bases.get(file.oldPath ?? file.path) ?? versions?.base;
    const after = head ?? versions?.head;
    if ((file.status !== 'added' && base === undefined) || (file.status !== 'removed' && after === undefined)) return { ...report, error: 'the file could not be read' };
    const parsedAfter = file.status === 'removed' || after === undefined ? undefined : parsePrisma(after);
    const changes = compareSchemas(file.status === 'added' || base === undefined ? undefined : parsePrisma(base), parsedAfter);
    return { ...report, changes, unchanged: unchangedFields(parsedAfter, changes) };
  });
}

const RISK_WORDS: Record<SchemaRisk, string> = {
  'drops-data': 'drops data already stored',
  'required-no-default': 'required, with no default, in a table that may already have rows',
  'now-required': 'becomes required, so existing empty values need filling first',
  'type-changed': 'changes type, so existing values must convert',
  'new-unique': 'new unique rule, which existing duplicates break',
  'enum-value-removed': 'removed value that existing rows may still hold',
};

/** The report as lines for the narrator's index: changes that need a look are marked LOOK. */
export function describeSchema(report: SchemaReport): string[] {
  if (report.error) return [`- ${report.path}: ${report.error}`];
  const out = [`- ${report.path} (Prisma): ${report.changes.length ? `${report.changes.length} changes` : 'no change to the data model'}; ${report.migrations.length ? `migrations added: ${report.migrations.join(', ')}` : 'the PR adds no migration next to it'}`];
  for (const change of report.changes.slice(0, 40)) {
    const what = change.name ? `${change.model}.${change.name}` : change.model;
    const value = change.change === 'changed' ? `${change.from} -> ${change.to}` : (change.to ?? change.from ?? '');
    out.push(`  ${change.risk ? 'LOOK ' : ''}${change.change} ${change.aspect} ${what}${value ? `: ${value}` : ''}${change.risk ? ` (${RISK_WORDS[change.risk]})` : ''}`);
  }
  if (report.changes.length > 40) out.push(`  … and ${report.changes.length - 40} more`);
  return out;
}
