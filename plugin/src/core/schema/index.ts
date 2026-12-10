/**
 * What a PR does to the data model, read by code from what it changes: a Prisma schema before
 * and after, Drizzle's snapshots before and after its migrations, or the statements of a SQL,
 * Laravel or Kysely migration. A schema diff read line by line hides what matters to the rows
 * already stored, so every change that puts them at risk is marked.
 */
import { fileVersions } from '../patch.ts';
import type { FileChange, SchemaChange, SchemaReport, SchemaRisk, SchemaSource, Tour } from '../types.ts';
import { DRIZZLE_SNAPSHOT, drizzleModel, isDrizzleSnapshot, mergeRenames } from './drizzle.ts';
import { kyselyOperations, mentionsKysely } from './kysely.ts';
import { laravelOperations, mentionsSchema } from './laravel.ts';
import { applyOperations, compareModels, migrationChanges, unchangedColumns, withMigrations, type DataModel, type Operation } from './model.ts';
import { parsePrisma, prismaModel } from './prisma.ts';
import { sqlOperations } from './sql.ts';

export { compareModels, migrationChanges } from './model.ts';
export { parsePrisma, prismaModel } from './prisma.ts';
export { drizzleModel } from './drizzle.ts';
export { sqlOperations } from './sql.ts';

export const MAX_SCHEMA_FILES = 4;
/** Migrations read one by one: a PR adding more is a bulk import, read line by line. */
export const MAX_MIGRATIONS = 12;
/** A Drizzle snapshot holds the whole schema as JSON, a megabyte or more in big projects. */
export const MAX_SCHEMA_BYTES = 4_000_000;

/** Reads a file of the PR at its base or its head; undefined when it cannot. */
export type ReadFile = (path: string, side: 'base' | 'head') => Promise<string | undefined>;

/** Prisma schema files: `schema.prisma`, or any `.prisma` file of a multi-file schema. */
const PRISMA = /\.prisma$/i;
/** Prisma's migrations: `migrations/<timestamp>_<name>/migration.sql`. */
const PRISMA_MIGRATION = /(^|\/)migrations\/[^/]+\/migration\.sql$/;
/** Folders migrations live in, for any tool. */
const MIGRATION_DIR = /(^|\/)(migrations?|migrate|alembic|flyway|liquibase|changelogs?|drizzle|schema-migrations)\//i;
/** Names migrations have: Flyway's `V3__x.sql`, a number or date first, golang-migrate's `x.up.sql`. */
const MIGRATION_NAME = /(^|\/)(V\d+(?:[._]\d+)*__[^/]*|\d{3,}[^/]*|[^/]*\.up|up)\.sql$/i;
/** The other direction of a migration, which runs only to undo it. */
const DOWN = /(^|\/)(U\d+(?:[._]\d+)*__[^/]*|[^/]*[._-]down|down)\.sql$/i;
/** A whole schema kept as SQL: `schema.sql`, Rails' `structure.sql`. */
const SCHEMA_DUMP = /(^|\/)(schema|structure|init|database|db|tables)\.sql$/i;
const QUERIES = /(^|\/)quer(y|ies)\//i;
const LARAVEL = /(^|\/)migrations\/[^/]+\.php$/i;
const KYSELY = /(^|\/)migrations?\/.+\.(m|c)?[jt]s$/i;

const isSql = (file: FileChange) => /\.sql$/i.test(file.path) && !DOWN.test(file.path) && !QUERIES.test(file.path);
const isMigrationSql = (file: FileChange) => isSql(file) && (MIGRATION_DIR.test(file.path) || MIGRATION_NAME.test(file.path)) && !SCHEMA_DUMP.test(file.path);

/** Whether the PR changes a file PullSo reads for the data model; the contents decide in the end. */
export function touchesDataModel(tour: Pick<Tour, 'files'>): boolean {
  return tour.files.some(
    (f) => !f.binary && f.status !== 'removed' && f.category !== 'test' && (PRISMA.test(f.path) || DRIZZLE_SNAPSHOT.test(f.path) || isSql(f) || LARAVEL.test(f.path) || KYSELY.test(f.path)),
  );
}

/**
 * The data model reports of a tour. The text of an added file comes from the diff; anything
 * else (the head of a schema, the snapshot before the PR's first migration) through `read`.
 */
export async function schemaReports(tour: Pick<Tour, 'files' | 'hunks'>, lines: ReadonlyMap<string, readonly string[]>, read: ReadFile): Promise<SchemaReport[]> {
  const files = tour.files.filter((f) => !f.binary && f.category !== 'test');
  const reports: SchemaReport[] = [];
  const claimed = new Set<string>();

  /** A file's two versions: from the diff when it can, else read. */
  const versions = async (file: FileChange): Promise<{ base?: string; head?: string } | undefined> => {
    const hunks = tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: lines.get(h.id) ?? [] }));
    // A diff GitHub left out for its size says nothing about the text.
    const complete = hunks.length > 0 || file.additions + file.deletions === 0;
    if (file.status === 'added') return complete ? fileVersions(file, hunks) : { head: await read(file.path, 'head') };
    if (file.status === 'removed') return complete ? fileVersions(file, hunks) : { base: await read(file.oldPath ?? file.path, 'base') };
    const head = await read(file.path, 'head');
    if (head === undefined) return undefined;
    const fromDiff = complete ? fileVersions(file, hunks, head) : undefined;
    const base = fromDiff?.base ?? (await read(file.oldPath ?? file.path, 'base'));
    return base === undefined ? undefined : { base, head };
  };

  const report = (file: FileChange, kind: SchemaSource, basis: SchemaReport['basis']): SchemaReport => ({ fileId: file.id, path: file.path, kind, basis, changes: [], unchanged: {}, migrations: [] });

  /** Rows a schema's migrations write themselves, tables they create again, and statements that are not read. */
  const migrationExtras = async (paths: readonly string[]) => {
    const changes: SchemaChange[] = [];
    const skipped: string[] = [];
    for (const path of paths) {
      const file = files.find((f) => f.path === path);
      const text = file && (await versions(file))?.head;
      if (text === undefined) continue;
      const read = migrationChanges(sqlOperations(text));
      changes.push(...read.changes.filter((c) => c.aspect === 'data' || (c.aspect === 'model' && c.to === 'recreated')));
      skipped.push(...read.skipped);
    }
    return { changes, ...(skipped.length ? { skipped } : {}) };
  };

  // Prisma: the schema before and after, with the migrations Prisma keeps next to it.
  for (const file of files.filter((f) => PRISMA.test(f.path)).slice(0, MAX_SCHEMA_FILES)) {
    const folder = file.path.replace(/[^/]*$/, '');
    const migrations = files.filter((f) => f.status === 'added' && PRISMA_MIGRATION.test(f.path) && f.path.startsWith(folder)).map((f) => f.path);
    for (const path of migrations) claimed.add(path);
    const out = { ...report(file, 'prisma', 'versions'), migrations };
    const text = await versions(file);
    if (!text || (file.status !== 'added' && text.base === undefined) || (file.status !== 'removed' && text.head === undefined)) {
      reports.push({ ...out, error: 'the file could not be read' });
      continue;
    }
    const after = text.head === undefined ? undefined : prismaModel(parsePrisma(text.head));
    const changes = compareModels(text.base === undefined ? undefined : prismaModel(parsePrisma(text.base)), after);
    const extras = await migrationExtras(migrations);
    reports.push({ ...out, changes: withMigrations(changes, extras.changes), unchanged: unchangedColumns(after, changes), ...(extras.skipped ? { skipped: extras.skipped } : {}) });
  }

  // Drizzle: the snapshot before the PR's first migration and the one after its last.
  const snapshots = new Map<string, Array<{ file: FileChange; number: number; digits: number }>>();
  for (const file of files) {
    // A snapshot can show up as a rename of an older one that a project prunes.
    const match = file.status === 'added' || file.status === 'renamed' ? DRIZZLE_SNAPSHOT.exec(file.path) : null;
    if (!match) continue;
    const list = snapshots.get(match[1]!) ?? [];
    list.push({ file, number: Number(match[2]), digits: match[2]!.length });
    snapshots.set(match[1]!, list);
  }
  for (const [folder, added] of [...snapshots].slice(0, MAX_SCHEMA_FILES)) {
    added.sort((a, b) => a.number - b.number);
    const migrations = files.filter((f) => f.status === 'added' && isSql(f) && f.path.startsWith(folder) && !f.path.slice(folder.length).includes('/')).map((f) => f.path).sort();
    for (const path of migrations) claimed.add(path);
    const anchor = files.find((f) => f.path === migrations[0]) ?? added[0]!.file;
    const out = { ...report(anchor, 'drizzle', 'versions'), migrations };
    const parse = (text: string | undefined) => {
      if (text === undefined || text.length > MAX_SCHEMA_BYTES) return undefined;
      try {
        const json: unknown = JSON.parse(text);
        return isDrizzleSnapshot(json) ? drizzleModel(json) : undefined;
      } catch {
        return undefined;
      }
    };
    const models: DataModel[] = [];
    for (const { file } of added) {
      const model = parse((await versions(file))?.head);
      if (model) models.push(model);
    }
    const first = added[0]!;
    const previous = first.number > 0 ? `${folder}meta/${String(first.number - 1).padStart(first.digits, '0')}_snapshot.json` : undefined;
    const before = previous ? parse(await read(previous, 'head')) : { tables: [] };
    const after = models.at(-1);
    if (models.length !== added.length || !after || !before) {
      // Without both snapshots, the migrations are read statement by statement below.
      for (const path of migrations) claimed.delete(path);
      continue;
    }
    const renamed = mergeRenames(models);
    const changes = compareModels(before, { ...after, ...(renamed ? { renamed } : {}) });
    const extras = await migrationExtras(migrations);
    reports.push({ ...out, changes: withMigrations(changes, extras.changes), unchanged: unchangedColumns(after, changes), ...(extras.skipped ? { skipped: extras.skipped } : {}) });
  }

  // Migrations read statement by statement: SQL, Laravel, Kysely.
  let migrations = 0;
  for (const file of files) {
    if (migrations >= MAX_MIGRATIONS) break;
    if (claimed.has(file.path) || file.status === 'removed') continue;
    const kind: SchemaSource | undefined = isSql(file) ? 'sql' : LARAVEL.test(file.path) ? 'laravel' : KYSELY.test(file.path) ? 'kysely' : undefined;
    if (!kind) continue;
    const text = await versions(file);
    if (!text?.head) continue;
    const operations = async (source: string): Promise<Operation[] | undefined> => {
      if (kind === 'sql') return sqlOperations(source);
      if (kind === 'laravel') return mentionsSchema(source) ? laravelOperations(source) : undefined;
      return mentionsKysely(source) ? kyselyOperations(source) : undefined;
    };
    const head = await operations(text.head);
    if (!head) continue;
    const migration = kind !== 'sql' || isMigrationSql(file);
    if (file.status === 'added' && migration) {
      const { changes, skipped } = migrationChanges(head);
      if (!changes.length && (kind !== 'sql' || !MIGRATION_DIR.test(file.path))) continue;
      migrations++;
      reports.push({ ...report(file, kind, 'statements'), changes, ...(skipped.length ? { skipped } : {}) });
      continue;
    }
    // A schema kept as SQL, or a migration edited after the fact: the tables of both versions, compared.
    const base = text.base === undefined ? undefined : await operations(text.base);
    if (!base) continue;
    const [before, after] = [applyOperations(base), applyOperations(head)];
    if (!before.tables.length && !after.tables.length) continue;
    const compared = compareModels(before, after);
    if (!compared.length) continue;
    // An edited migration changes only databases that have not run it yet: the edit is the risk, not the rows.
    const changes = migration ? compared.map(({ risk: _risk, ...rest }) => rest) : compared;
    migrations++;
    reports.push({ ...report(file, kind, 'versions'), changes, unchanged: unchangedColumns(after, changes), ...(migration ? { edited: true } : {}) });
  }
  return reports.map((r) => ({ ...r, changes: tidy(r.changes) }));
}

/** Longest declaration kept: a JSON default can run to a page. */
const MAX_DECLARATION = 160;
const clip = (text: string | undefined) => (text !== undefined && text.length > MAX_DECLARATION ? `${text.slice(0, MAX_DECLARATION - 1)}…` : text);

/** Long declarations clipped, and the same write of rows listed once. */
function tidy(changes: readonly SchemaChange[]): SchemaChange[] {
  const seen = new Set<string>();
  const out: SchemaChange[] = [];
  for (const change of changes) {
    if (change.aspect === 'data') {
      const key = `${change.model}\0${change.name}\0${change.to ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const from = clip(change.from);
    const to = clip(change.to);
    out.push({ ...change, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) });
  }
  return out;
}

const RISK_WORDS: Record<SchemaRisk, string> = {
  'drops-data': 'drops data already stored',
  'required-no-default': 'required, with no default, in a table that may already have rows',
  'now-required': 'becomes required, so existing empty values need filling first',
  'type-changed': 'changes type, so existing values must convert',
  redefined: 'redefined as a whole, so existing values must fit the new definition',
  'new-unique': 'new unique rule, which existing duplicates break',
  'new-rule': 'new rule (check or foreign key) that existing rows must already follow',
  'enum-value-removed': 'removed value that existing rows may still hold',
};

const SOURCE_WORDS: Record<SchemaSource, string> = {
  prisma: 'Prisma',
  drizzle: 'Drizzle snapshots',
  sql: 'SQL',
  laravel: 'Laravel migration',
  kysely: 'Kysely migration',
};

/** The report as lines for the narrator's index: changes that need a look are marked LOOK. */
export function describeSchema(report: SchemaReport): string[] {
  if (report.error) return [`- ${report.path}: ${report.error}`];
  const count = report.changes.length ? `${report.changes.length} changes` : 'no change to the data model';
  const basis =
    report.basis === 'statements'
      ? 'read from its statements alone, so tables it does not create are taken to hold rows'
      : report.edited
        ? 'AN EXISTING MIGRATION WAS EDITED: databases that already ran it will not get this change'
        : report.kind === 'drizzle'
          ? `compared from the snapshots before and after; migrations: ${report.migrations.join(', ')}`
          : report.kind === 'prisma'
            ? report.migrations.length
              ? `migrations added: ${report.migrations.join(', ')}`
              : 'the PR adds no migration next to it'
            : 'compared before and after';
  const out = [`- ${report.path} (${SOURCE_WORDS[report.kind]}): ${count}; ${basis}`];
  for (const change of report.changes.slice(0, 40)) {
    const what = change.name ? (change.model ? `${change.model}.${change.name}` : change.name) : change.model;
    const value = change.change === 'changed' && change.from !== undefined ? `${change.from} -> ${change.to}` : (change.to ?? change.from ?? '');
    const verb = change.aspect === 'data' ? 'writes rows' : `${change.change} ${change.aspect}`;
    out.push(`  ${change.risk ? 'LOOK ' : ''}${verb} ${what}${value ? `: ${value}` : ''}${change.risk ? ` (${RISK_WORDS[change.risk]})` : ''}`);
  }
  if (report.changes.length > 40) out.push(`  … and ${report.changes.length - 40} more`);
  if (report.skipped?.length) out.push(`  not read: ${report.skipped.slice(0, 10).join('; ')}${report.skipped.length > 10 ? `; … and ${report.skipped.length - 10} more` : ''}`);
  return out;
}
