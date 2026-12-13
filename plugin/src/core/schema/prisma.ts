/**
 * Prisma schemas: models (tables), fields (columns and relations), `@@` attributes (indexes
 * and keys), enums and their values, read line by line. Other blocks are skipped.
 */

import type { Column, DataModel, Key, Table } from './model.ts';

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

/**
 * Whether the database fills the field in for a row that has none: `@default(now())`,
 * `@default(autoincrement())`, a literal. `cuid()`, `uuid()`, `nanoid()`, `ulid()` and
 * `@updatedAt` are filled in by the Prisma client, so the column gets no default.
 */
const filledByDatabase = (field: Field) => {
  const value = field.attributes.find((a) => a.startsWith('@default('));
  return value !== undefined && !/^@default\((cuid|uuid|nanoid|ulid)\(/.test(value);
};

/** The fields a relation is stored in: `@relation(fields: [userId], references: [id])`. */
const relationFields = (field: Field) => {
  const relation = field.attributes.find((a) => a.startsWith('@relation('));
  const fields = relation && /fields:\[([^\]]*)\]/.exec(relation)?.[1];
  return fields ? fields.split(',').map((f) => f.trim()).filter(Boolean) : undefined;
};

/** The schema as a data model: models are tables, relation fields link them, `@@` attributes are keys. */
export function prismaModel(schema: PrismaSchema): DataModel {
  const models = new Set(schema.blocks.filter((b) => b.kind !== 'enum').map((b) => b.name));
  const kinds = { model: 'table', view: 'view', type: 'type', enum: 'enum' } as const;
  return {
    tables: schema.blocks.map((block): Table => ({
      kind: kinds[block.kind],
      name: block.name,
      key: block.table,
      label: block.table === block.name ? block.name : `${block.name} (${block.table})`,
      columns: block.fields.map((field): Column => {
        const relation = models.has(field.type);
        const columns = relation ? relationFields(field) : undefined;
        return {
          name: field.name,
          key: relation ? `relation:${field.name}` : field.column,
          type: `${field.type}${field.list ? '[]' : ''} ${field.attributes.find((a) => a.startsWith('@db.')) ?? ''}`.trim(),
          // A list is stored as an array column, which may be empty.
          optional: field.optional || field.list,
          filled: filledByDatabase(field),
          unique: has(field, '@unique'),
          ...(relation ? { relation: true } : {}),
          ...(columns ? { columns } : {}),
          declaration: declaration(field),
        };
      }),
      keys: block.attributes.filter((a) => !a.startsWith('@@map')).map((text): Key => ({ text, unique: /^@@(unique|id)\b/.test(text) })),
      values: block.values,
    })),
  };
}
