// What a PR does to the data model: a Prisma schema before and after, Drizzle's snapshots, and
// the statements of SQL, Laravel and Kysely migrations.
import { describe, expect, it } from 'vitest';
import { renderIndex } from '../../plugin/src/core/render.ts';
import { compareModels, describeSchema, migrationChanges, parsePrisma, prismaModel, schemaReports, sqlOperations } from '../../plugin/src/core/schema/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { SchemaChange } from '../../plugin/src/core/types.ts';
import { DRIZZLE_MIGRATION, drizzleTour } from '../fixtures/drizzle-tour.ts';
import { schemaTour } from '../fixtures/schema-tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

const compare = (before: string, after: string) => compareModels(prismaModel(parsePrisma(before)), prismaModel(parsePrisma(after)));
const brief = (changes: readonly SchemaChange[]) =>
  changes.map((c) => `${c.change} ${c.aspect} ${c.model}${c.name ? `.${c.name}` : ''}${c.risk ? ` [${c.risk}]` : ''}`);
const risky = (changes: readonly SchemaChange[]) => brief(changes).filter((c) => / \[[a-z-]+\]$/.test(c));
const migration = (sql: string) => migrationChanges(sqlOperations(sql));

/** The data model reports of a PR between two trees; files outside the diff are read from them. */
async function reportsOf(base: Record<string, string>, head: Record<string, string | null>) {
  const { tour, lines } = buildTour({ pr: fakePr(), diff: diffOf(base, head), source: 'api' });
  const all = { ...base, ...head };
  return schemaReports(tour, lines, async (path, side) => (side === 'head' ? (all[path] ?? undefined) : base[path]));
}

describe('Prisma schemas', () => {
  it('reads models, fields with their attributes, block attributes and enums, and skips the rest', () => {
    const schema = parsePrisma(`
      datasource db { provider = "postgresql" }
      generator client {
        provider = "prisma-client-js"
      }
      /// A person who can sign in.
      model User {
        id    Int     @id @default(autoincrement()) // the key
        email String  @unique @db.VarChar(320)
        tags  String[]
        bio   Unsupported("tsvector")?
        note  String  @default("a // b")
        @@map("users")
        @@index([email(sort: Desc)], map: "users_email")
      }
      enum Role {
        USER  @map("user")
        ADMIN
      }
    `);
    expect(schema.blocks.map((b) => `${b.kind} ${b.name} ${b.table}`)).toEqual(['model User users', 'enum Role Role']);
    const user = schema.blocks[0]!;
    expect(user.fields.map((f) => [f.name, f.type, f.optional, f.list, f.attributes])).toEqual([
      ['id', 'Int', false, false, ['@id', '@default(autoincrement())']],
      ['email', 'String', false, false, ['@unique', '@db.VarChar(320)']],
      ['tags', 'String', false, true, []],
      ['bio', 'Unsupported("tsvector")', true, false, []],
      ['note', 'String', false, false, ['@default("a // b")']],
    ]);
    expect(user.attributes).toEqual(['@@map("users")', '@@index([email(sort:Desc)], map:"users_email")']);
    expect(schema.blocks[1]!.values).toEqual(['USER', 'ADMIN']);
  });

  it('marks the changes that put the rows already stored at risk', async () => {
    const { tour } = await schemaTour();
    expect(brief(tour.schemas![0]!.changes)).toEqual([
      'changed field User.name [now-required]',
      'added relation User.coupons',
      'removed field User.legacyId [drops-data]',
      'changed relation Order.user',
      'changed field Order.total [type-changed]',
      'added field Order.currency [required-no-default]',
      'added field Order.reference [new-unique]',
      'added index Order.@@index([userId, status])',
      'added model Coupon',
      'added field Coupon.id',
      'added field Coupon.code',
      'added field Coupon.userId',
      'added relation Coupon.user',
      'added enum-value OrderStatus.CANCELLED',
      'removed enum-value OrderStatus.REFUNDED [enum-value-removed]',
    ]);
    expect(tour.schemas![0]!.unchanged).toEqual({ User: 4, Order: 4 });
    expect(tour.schemas![0]!.migrations).toEqual(['prisma/migrations/20261201000000_coupons/migration.sql']);
  });

  it('flags a new required column only the Prisma client fills in, not one the database fills', () => {
    const before = 'model Post {\n  id Int @id\n}\n';
    const after = `model Post {
  id        Int      @id
  createdAt DateTime @default(now())
  views     Int      @default(0)
  updatedAt DateTime @updatedAt
  title     String?
  slug      String   @unique @default(cuid())
  code      String?  @unique
}
model Tag {
  id   Int    @id
  name String @unique
  @@unique([name])
}`;
    // @updatedAt and cuid() are filled in by the Prisma client: the migration adds the columns with no default.
    expect(risky(compare(before, after))).toEqual(['added field Post.updatedAt [required-no-default]', 'added field Post.slug [required-no-default]']);
  });

  it('follows a model renamed in code but kept on the same table', () => {
    const before = 'model Account {\n  id Int @id\n  @@map("accounts")\n}\n';
    const after = 'model Customer {\n  id Int @id\n  @@map("accounts")\n}\n';
    expect(compare(before, after)).toEqual([{ aspect: 'model', change: 'changed', model: 'Customer', from: 'Account (accounts)', to: 'Customer (accounts)' }]);
    // A field renamed in code that keeps its column is a change, not a dropped column.
    const field = compare('model A {\n  id Int @id\n  full String @map("name")\n}\n', 'model A {\n  id Int @id\n  name String\n}\n');
    expect(brief(field)).toEqual(['changed field A.name']);
  });

  it('drops a removed table, but not a removed view', () => {
    expect(brief(compare('model Log {\n  id Int @id\n}\nview Totals {\n  id Int @unique\n}\n', ''))).toEqual(['removed model Log [drops-data]', 'removed model Totals']);
  });

  it('flags a relation added on a column that was already there', () => {
    const before = 'model User {\n  id Int @id\n}\nmodel Post {\n  id Int @id\n  authorId Int\n}\n';
    const after = 'model User {\n  id Int @id\n  posts Post[]\n}\nmodel Post {\n  id Int @id\n  authorId Int\n  author User @relation(fields: [authorId], references: [id])\n}\n';
    expect(risky(compare(before, after))).toEqual(['added relation Post.author [new-rule]']);
  });

  it('tells the narrator what changed, with LOOK on what needs a careful look', async () => {
    const prepared = await schemaTour();
    const lines = describeSchema(prepared.tour.schemas![0]!);
    expect(lines[0]).toBe('- prisma/schema.prisma (Prisma): 15 changes; migrations added: prisma/migrations/20261201000000_coupons/migration.sql');
    expect(lines).toContain('  LOOK removed field User.legacyId: Int? (drops data already stored)');
    expect(lines).toContain('  added index Order.@@index([userId, status])');
    expect(renderIndex(prepared.tour).text).toContain('The data model, read by code from the changed schema files and migrations');
  });

  it('keeps the schema and its migration in one chapter, as a change to the data model', async () => {
    const { tour } = await schemaTour();
    const chapter = tour.chapters.find((c) => c.hunkIds.some((id) => tour.hunks.find((h) => h.id === id)!.path === 'prisma/schema.prisma'))!;
    const paths = new Set(chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!.path));
    expect(paths).toContain('prisma/migrations/20261201000000_coupons/migration.sql');
    expect(chapter.risk).toBe('high');
  });

  it('adds the rows a migration writes itself, credits the columns it fills, and lists what it does not read', async () => {
    const schema = 'model User {\n  id Int @id\n  name String?\n}\n';
    const [report] = await reportsOf(
      { 'prisma/schema.prisma': schema },
      {
        'prisma/schema.prisma': schema.replace('String?', 'String'),
        'prisma/migrations/2_name/migration.sql': `UPDATE "User" SET "name" = '' WHERE "name" IS NULL;\nALTER TABLE "User" ALTER COLUMN "name" SET NOT NULL;\nCREATE FUNCTION touch() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;\n`,
      },
    );
    // The UPDATE fills the empty names before the column becomes required.
    expect(brief(report!.changes)).toEqual(['changed field User.name', 'changed data User.UPDATE']);
    expect(report!.skipped).toEqual(['CREATE FUNCTION touch']);
  });
});

/** A drizzle-kit 0.x PostgreSQL snapshot with these tables. */
const snapshot = (tables: Record<string, unknown>, enums: Record<string, unknown> = {}, meta = { columns: {}, schemas: {}, tables: {} }) =>
  JSON.stringify({ id: 'x', prevId: 'y', version: '7', dialect: 'postgresql', tables, enums, schemas: {}, sequences: {}, roles: {}, policies: {}, views: {}, _meta: meta }, null, 2);

const table = (name: string, columns: Record<string, Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  [`public.${name}`]: {
    name,
    schema: '',
    columns: Object.fromEntries(Object.entries(columns).map(([column, options]) => [column, { name: column, primaryKey: false, notNull: false, ...options }])),
    indexes: {},
    foreignKeys: {},
    compositePrimaryKeys: {},
    uniqueConstraints: {},
    policies: {},
    checkConstraints: {},
    isRLSEnabled: false,
    ...extra,
  },
});

describe('Drizzle snapshots', () => {
  const users = table('users', { id: { type: 'serial', primaryKey: true, notNull: true }, email: { type: 'text', notNull: true }, nickname: { type: 'text' } });
  const before = snapshot(users, { 'public.role': { name: 'role', schema: 'public', values: ['admin', 'user', 'guest'] } });

  it('compares the snapshot before the first new migration with the last one, and stands above the first migration', async () => {
    const after = snapshot(
      {
        ...table('users', { id: { type: 'serial', primaryKey: true, notNull: true }, email: { type: 'varchar(320)', notNull: true }, plan: { type: 'text', notNull: true }, org_id: { type: 'integer' } }, {
          foreignKeys: { users_org_id_orgs_id_fk: { name: 'users_org_id_orgs_id_fk', tableFrom: 'users', tableTo: 'orgs', columnsFrom: ['org_id'], columnsTo: ['id'], onDelete: 'cascade', onUpdate: 'no action' } },
          uniqueConstraints: { users_email_unique: { name: 'users_email_unique', nullsNotDistinct: false, columns: ['email'] } },
        }),
        ...table('orgs', { id: { type: 'serial', primaryKey: true, notNull: true }, name: { type: 'text', notNull: true } }),
      },
      { 'public.role': { name: 'role', schema: 'public', values: ['admin', 'user'] } },
    );
    const reports = await reportsOf(
      { 'drizzle/0003_old.sql': 'CREATE TABLE "users" ();\n', 'drizzle/meta/0003_snapshot.json': before },
      {
        'drizzle/0004_orgs.sql': 'CREATE TABLE "orgs" ("id" serial PRIMARY KEY NOT NULL, "name" text NOT NULL);\n--> statement-breakpoint\nDELETE FROM "users" WHERE "nickname" IS NULL;\n',
        'drizzle/0005_users.sql': 'ALTER TABLE "users" ADD COLUMN "plan" text NOT NULL;\n',
        'drizzle/meta/0004_snapshot.json': after,
        'drizzle/meta/0005_snapshot.json': after,
      },
    );
    expect(reports.map((r) => [r.kind, r.basis, r.path])).toEqual([['drizzle', 'versions', 'drizzle/0004_orgs.sql']]);
    expect(reports[0]!.migrations).toEqual(['drizzle/0004_orgs.sql', 'drizzle/0005_users.sql']);
    expect(brief(reports[0]!.changes)).toEqual([
      'changed field users.email [type-changed]',
      'added field users.plan [required-no-default]',
      'added field users.org_id',
      'added relation users.org_id',
      'removed field users.nickname [drops-data]',
      'added index users.UNIQUE users_email_unique (email) [new-unique]',
      'added model orgs',
      'added field orgs.id',
      'added field orgs.name',
      'removed enum-value role.guest [enum-value-removed]',
      'changed data users.DELETE [drops-data]',
    ]);
    expect(reports[0]!.unchanged).toEqual({ users: 1 });
  });

  it('follows the renames drizzle-kit was told about', async () => {
    const after = snapshot(table('members', { id: { type: 'serial', primaryKey: true, notNull: true }, email: { type: 'text', notNull: true }, nick: { type: 'text' } }), {}, {
      schemas: {},
      tables: { '"public"."users"': '"public"."members"' },
      columns: { '"public"."users"."nickname"': '"public"."users"."nick"' },
    });
    const [report] = await reportsOf({ 'drizzle/meta/0000_snapshot.json': before }, { 'drizzle/0001_rename.sql': 'ALTER TABLE "users" RENAME TO "members";\n', 'drizzle/meta/0001_snapshot.json': after });
    expect(brief(report!.changes)).toEqual(['changed model members', 'changed field members.nick', 'removed enum role']);
  });

  it('reads the migrations statement by statement when the snapshot before is missing', async () => {
    const reports = await reportsOf({}, { 'drizzle/0007_x.sql': 'ALTER TABLE "users" DROP COLUMN "nickname";\n', 'drizzle/meta/0007_snapshot.json': before });
    expect(reports.map((r) => [r.kind, r.basis])).toEqual([['sql', 'statements']]);
    expect(brief(reports[0]!.changes)).toEqual(['removed field users.nickname [drops-data]']);
  });
});

describe('SQL migrations', () => {
  it('reads tables, columns, keys and enums, and takes tables it does not create to hold rows', () => {
    const { changes, skipped } = migration(`
      -- Postgres, as people and tools write it.
      CREATE TYPE "public"."plan" AS ENUM('free', 'pro');
      CREATE TABLE IF NOT EXISTS "teams" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "name" varchar(80) NOT NULL,
        "owner_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "teams_name_unique" UNIQUE("name")
      );
      ALTER TABLE "users" ADD COLUMN "team_id" uuid;
      ALTER TABLE "users" ADD CONSTRAINT "users_team_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id");
      ALTER TABLE "users" ADD COLUMN "plan" "plan" NOT NULL, ADD COLUMN "seats" int DEFAULT 1 NOT NULL;
      ALTER TABLE "users" ALTER COLUMN "age" SET DATA TYPE bigint USING age::bigint;
      ALTER TABLE "users" ALTER COLUMN "email" SET NOT NULL;
      ALTER TABLE "users" RENAME COLUMN "fullname" TO "name";
      ALTER TABLE ONLY public.users DROP COLUMN IF EXISTS legacy CASCADE;
      CREATE UNIQUE INDEX CONCURRENTLY "users_email_idx" ON "users" USING btree ("email");
      ALTER TABLE "orders" ADD CONSTRAINT "orders_total_check" CHECK (total >= 0);
      DROP INDEX IF EXISTS "users_old_idx";
      DROP TABLE "sessions", "tokens" CASCADE;
      ALTER TYPE "status" ADD VALUE 'archived' BEFORE 'deleted';
      ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "own rows" ON "users" USING (id = auth.uid());
      TRUNCATE TABLE audit_log;
    `);
    expect(brief(changes)).toEqual([
      'added enum plan',
      'added model teams',
      'added field teams.id',
      'added field teams.name',
      'added field teams.owner_id',
      'added relation teams.owner_id',
      'added field teams.created_at',
      'added index teams.UNIQUE teams_name_unique (name)',
      'added field users.team_id',
      'added relation users.team_id',
      'added field users.plan [required-no-default]',
      'added field users.seats',
      'changed field users.age [type-changed]',
      'changed field users.email [now-required]',
      'changed field users.name',
      'removed field users.legacy [drops-data]',
      'added index users.UNIQUE users_email_idx (email) [new-unique]',
      'added index orders.CHECK orders_total_check (total >= 0) [new-rule]',
      'removed index .users_old_idx',
      'removed model sessions [drops-data]',
      'removed model tokens [drops-data]',
      'added enum-value status.archived',
      'changed data audit_log.TRUNCATE [drops-data]',
    ]);
    expect(skipped).toEqual(['ALTER TABLE users ENABLE ROW LEVEL SECURITY', 'CREATE POLICY "own rows" ON "users"']);
    expect(changes.find((c) => c.name === 'owner_id' && c.aspect === 'relation')?.to).toBe('users(id) ON DELETE CASCADE');
    expect(changes.find((c) => c.name === 'created_at')?.to).toBe('timestamp with time zone DEFAULT now() NOT NULL');
  });

  it('reads MySQL and SQLite', () => {
    const { changes } = migration(`
      CREATE TABLE \`posts\` (
        \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
        \`title\` varchar(255) CHARACTER SET utf8mb4 NOT NULL,
        \`body\` text,
        PRIMARY KEY (\`id\`),
        KEY \`posts_title_index\` (\`title\`),
        UNIQUE KEY \`posts_slug\` (\`title\`, \`body\`(20))
      ) ENGINE=InnoDB;
      ALTER TABLE \`users\` MODIFY COLUMN \`bio\` text NOT NULL, CHANGE \`nick\` \`nickname\` varchar(40) NULL;
      RENAME TABLE \`old_logs\` TO \`logs\`;
      CREATE TABLE \`__new_tags\` (\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL, \`name\` text NOT NULL);
      INSERT INTO \`__new_tags\`("id", "name") SELECT "id", "name" FROM \`tags\`;
      DROP TABLE \`tags\`;
      ALTER TABLE \`__new_tags\` RENAME TO \`tags\`;
    `);
    expect(brief(changes)).toEqual([
      'added model posts',
      'added field posts.id',
      'added field posts.title',
      'added field posts.body',
      'added index posts.PRIMARY KEY (id)',
      'added index posts.INDEX posts_title_index (title)',
      'added index posts.UNIQUE posts_slug (title, `body`(20))',
      'changed field users.bio [redefined]',
      'changed field users.nickname',
      'changed field users.nickname [redefined]',
      'changed model logs',
      'changed model tags',
      'changed data tags.INSERT',
    ]);
    expect(changes.find((c) => c.model === 'tags')?.to).toBe('rebuilt');
    // The rows copied into the new table count as written to the table it becomes.
    expect(changes.at(-1)?.to).toBe('id, name');
  });

  it('does not flag a column the migration fills before making it required, nor rules on new empty columns', () => {
    expect(risky(migration(`ALTER TABLE t ADD COLUMN slug text; UPDATE t SET slug = id::text; ALTER TABLE t ALTER COLUMN slug SET NOT NULL;`).changes)).toEqual([]);
    expect(risky(migration(`ALTER TABLE t ADD COLUMN code text UNIQUE; CREATE UNIQUE INDEX t_ref ON t (ref);`).changes)).toEqual(['added index t.UNIQUE t_ref (ref) [new-unique]']);
    expect(risky(migration(`ALTER TABLE t ADD COLUMN kind text NOT NULL DEFAULT 'a' UNIQUE;`).changes)).toEqual(['added field t.kind [new-unique]']);
  });

  it('notices an enum dropped and created again without a value', () => {
    const { changes } = migration(`
      ALTER TABLE "t" ALTER COLUMN "s" SET DATA TYPE text;
      DROP TYPE "public"."state";
      CREATE TYPE "public"."state" AS ENUM('a', 'b');
      ALTER TABLE "t" ALTER COLUMN "s" SET DATA TYPE "public"."state" USING "s"::"public"."state";
    `);
    expect(brief(changes)).toEqual(['changed field t.s [type-changed]', 'changed enum state', 'changed field t.s [type-changed]']);
    const recreated = migrationChanges([...sqlOperations(`CREATE TYPE state AS ENUM ('a', 'b', 'c');`), ...sqlOperations(`DROP TYPE state; CREATE TYPE state AS ENUM ('a', 'b');`)]);
    expect(brief(recreated.changes)).toEqual(['added enum state', 'changed enum state', 'removed enum-value state.c [enum-value-removed]']);
  });

  it('reads a migration only once it looks like one, and compares a schema kept as SQL', async () => {
    const reports = await reportsOf(
      { 'db/schema.sql': 'CREATE TABLE users (id int PRIMARY KEY, name text);\n', 'migrations/001_init.sql': 'CREATE TABLE a (id int);\n' },
      {
        'db/schema.sql': 'CREATE TABLE users (id int PRIMARY KEY, name text NOT NULL, email text);\n',
        'migrations/001_init.sql': 'CREATE TABLE a (id int, b text);\n',
        'migrations/002_more.down.sql': 'DROP TABLE b;\n',
        'queries/users.sql': 'UPDATE users SET name = $1;\n',
        'scripts/report.sql': 'SELECT 1;\n',
      },
    );
    expect(reports.map((r) => [r.path, r.basis, r.edited ?? false, brief(r.changes)])).toEqual([
      ['db/schema.sql', 'versions', false, ['changed field users.name [now-required]', 'added field users.email']],
      ['migrations/001_init.sql', 'versions', true, ['added field a.b']],
    ]);
    expect(describeSchema(reports[1]!)[0]).toContain('AN EXISTING MIGRATION WAS EDITED');
  });

  it('lists what it cannot read instead of guessing, and leaves out what changes no data', () => {
    expect(migration(`DO $$ BEGIN PERFORM 1; END $$; GRANT SELECT ON users TO app; COMMENT ON TABLE users IS 'x'; ALTER INDEX a RENAME TO b; BEGIN; COMMIT;`).skipped).toEqual(['DO', 'GRANT SELECT ON users TO']);
  });

  it('reads the statements a DO block runs once, or with an error ignored', () => {
    const { changes, skipped } = migration(`
      DO $$ BEGIN
       CREATE TYPE "public"."role" AS ENUM('a', 'b');
      EXCEPTION
       WHEN duplicate_object THEN null;
      END $$;
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'topics' AND data_type = 'integer') THEN
          ALTER TABLE "topics" ALTER COLUMN "total" SET DATA TYPE bigint;
        END IF;
      END $$;
      DO $$ BEGIN
       ALTER TABLE "posts" ADD CONSTRAINT "posts_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
      EXCEPTION
       WHEN duplicate_object THEN null;
      END $$;
    `);
    expect(brief(changes)).toEqual(['added enum role', 'changed field topics.total [type-changed]', 'added relation posts.user_id [new-rule]']);
    expect(changes.at(-1)?.to).toBe('users(id) ON DELETE cascade ON UPDATE no action');
    expect(skipped).toEqual([]);
  });

  it('knows a table dropped and created again loses its rows, and a view holds none', () => {
    const { changes } = migration(`
      DROP TABLE "session";
      CREATE TABLE "session" ("id" text PRIMARY KEY NOT NULL, "token" text NOT NULL);
      CREATE MATERIALIZED VIEW stats AS SELECT 1;
      CREATE UNIQUE INDEX stats_idx ON stats (id);
      DROP VIEW IF EXISTS old_stats;
      ALTER TABLE t ADD CONSTRAINT t_key UNIQUE USING INDEX t_key_idx;
    `);
    expect(brief(changes)).toEqual([
      'changed model session [drops-data]',
      'added field session.id',
      'added field session.token',
      'added model stats',
      'added index stats.UNIQUE stats_idx (id)',
      'removed model old_stats',
      'added index t.UNIQUE t_key USING INDEX t_key_idx',
    ]);
  });
});

describe('Laravel migrations', () => {
  const file = (up: string) => `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
${up}
    }

    public function down(): void
    {
        Schema::dropIfExists('flights');
    }
};
`;

  it('reads Schema::create, Schema::table and their columns, keys and foreign keys from up()', async () => {
    const reports = await reportsOf(
      {},
      {
        'database/migrations/2026_12_01_000000_create_flights_table.php': file(`
        Schema::create('flights', function (Blueprint $table) {
            $table->id();
            $table->string('name', 100);
            $table->foreignId('airline_id')->constrained()->cascadeOnDelete();
            $table->decimal('price', 8, 2)->default(0);
            $table->timestamps();
            $table->unique(['name', 'airline_id']);
        });
        Schema::table('users', function (Blueprint $table) {
            $table->string('phone')->nullable()->after('email');
            $table->boolean('is_admin');
            $table->string('email', 320)->change();
            $table->foreignIdFor(Team::class)->nullable()->constrained();
            $table->dropColumn(['legacy', 'old_name']);
            $table->renameColumn('nick', 'nickname');
            $table->index('created_at');
            $table->dropUnique(['username']);
        });
        DB::table('users')->whereNull('phone')->update(['phone' => '']);
        DB::statement('ALTER TABLE users ALTER COLUMN phone SET NOT NULL');
        Schema::dropIfExists('password_resets');`),
      },
    );
    expect(reports.map((r) => [r.kind, r.basis])).toEqual([['laravel', 'statements']]);
    expect(brief(reports[0]!.changes)).toEqual([
      'added model flights',
      'added field flights.id',
      'added field flights.name',
      'added field flights.airline_id',
      'added relation flights.airline_id',
      'added field flights.price',
      'added field flights.created_at',
      'added field flights.updated_at',
      'added index flights.UNIQUE flights_name_airline_id_unique (name, airline_id)',
      'added field users.phone',
      'added field users.is_admin [required-no-default]',
      'changed field users.email [redefined]',
      'added field users.team_id',
      'added relation users.team_id',
      'removed field users.legacy [drops-data]',
      'removed field users.old_name [drops-data]',
      'changed field users.nickname',
      'added index users.INDEX users_created_at_index (created_at)',
      'removed index users.users_username_unique',
      'changed data users.UPDATE',
      'changed field users.phone',
      'removed model password_resets [drops-data]',
    ]);
    const relation = reports[0]!.changes.find((c) => c.aspect === 'relation' && c.model === 'flights');
    expect(relation?.to).toBe('airlines(id) cascadeOnDelete()');
    expect(reports[0]!.changes.find((c) => c.name === 'price')?.to).toBe("decimal('price', 8, 2)->default(0)");
    expect(reports[0]!.changes.find((c) => c.model === 'users' && c.name === 'team_id' && c.aspect === 'relation')?.to).toBe('teams(id)');
  });

  it('skips PHP files that are not migrations', async () => {
    const reports = await reportsOf({}, { 'app/Migrations/Helper.php': '<?php\nclass Helper {}\n', 'database/migrations/readme.php': '<?php\n// nothing\n' });
    expect(reports).toEqual([]);
  });
});

describe('Kysely migrations', () => {
  it('reads the schema builder, raw SQL and rows written in up()', async () => {
    const reports = await reportsOf(
      {},
      {
        'src/migrations/2026-12-01-pets.ts': `import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('pet')
    .addColumn('id', 'serial', (col) => col.primaryKey())
    .addColumn('name', 'varchar(50)', (col) => col.notNull().unique())
    .addColumn('owner_id', 'integer', (col) => col.references('person.id').onDelete('cascade').notNull())
    .addColumn('created_at', 'timestamp', (col) => col.defaultTo(sql\`now()\`).notNull())
    .execute();
  await db.schema.createIndex('pet_owner_id_index').on('pet').column('owner_id').execute();
  await db.schema
    .alterTable('person')
    .addColumn('nickname', 'text')
    .addColumn('age', 'integer', (col) => col.notNull())
    .dropColumn('legacy')
    .alterColumn('email', (col) => col.setNotNull())
    .execute();
  await db.updateTable('person').set({ nickname: 'x' }).where('nickname', 'is', null).execute();
  await db.schema.createType('species').asEnum(['cat', 'dog']).execute();
  await sql\`ALTER TABLE person RENAME COLUMN first_name TO given_name\`.execute(db);
  await db.schema.dropTable('toy').ifExists().execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('pet').execute();
}
`,
      },
    );
    expect(reports.map((r) => [r.kind, r.basis])).toEqual([['kysely', 'statements']]);
    expect(brief(reports[0]!.changes)).toEqual([
      'added model pet',
      'added field pet.id',
      'added field pet.name',
      'added field pet.owner_id',
      'added relation pet.owner_id',
      'added field pet.created_at',
      'added index pet.INDEX pet_owner_id_index (owner_id)',
      'added field person.nickname',
      'added field person.age [required-no-default]',
      'removed field person.legacy [drops-data]',
      'changed field person.email [now-required]',
      'changed data person.UPDATE',
      'added enum species',
      'changed field person.given_name',
      'removed model toy [drops-data]',
    ]);
    expect(reports[0]!.changes.find((c) => c.name === 'owner_id' && c.aspect === 'relation')?.to).toBe('person(id) ON DELETE CASCADE');
    expect(reports[0]!.changes.find((c) => c.name === 'name')?.to).toBe('varchar(50) notNull().unique()');
  });

  it('skips scripts in a migrations folder that do not use Kysely', async () => {
    expect(await reportsOf({}, { 'migrations/1-knex.js': 'exports.up = (knex) => knex.schema.createTable("a", () => {});\n' })).toEqual([]);
  });
});

describe('a Drizzle pull request', () => {
  it('reads the data model from the snapshots, and keeps the tables and their migration in one chapter', async () => {
    const { tour } = await drizzleTour();
    expect(tour.schemas!.map((r) => [r.kind, r.path, r.migrations])).toEqual([['drizzle', DRIZZLE_MIGRATION, [DRIZZLE_MIGRATION]]]);
    expect(risky(tour.schemas![0]!.changes)).toEqual([
      'added field users.locale [required-no-default]',
      'removed field users.legacy_id [drops-data]',
      'added index users.UNIQUE users_email_unique (email) [new-unique]',
      'removed enum-value role.guest [enum-value-removed]',
    ]);
    const chapter = tour.chapters.find((c) => c.hunkIds.some((id) => tour.hunks.find((h) => h.id === id)!.path === DRIZZLE_MIGRATION))!;
    expect(new Set(chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!.path))).toEqual(new Set([DRIZZLE_MIGRATION, 'src/db/schema.ts']));
    expect(chapter.reason).toBe('The tables and the migration that applies them: one change of the data model');
    expect(chapter.risk).toBe('high');
  });
});
