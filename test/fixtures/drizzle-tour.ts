// A PR that changes Drizzle tables in TypeScript and adds the migration drizzle-kit generated
// for them, with its snapshot: a new table, a new foreign key, a required column with no
// default, a column that becomes unique, a dropped column, and an enum that loses a value.
import { schemaReports } from '../../plugin/src/core/schema/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { PreparedTour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

const SCHEMA = 'src/db/schema.ts';
export const DRIZZLE_MIGRATION = 'drizzle/0003_teams.sql';

/** A column as drizzle-kit 0.x writes it in a PostgreSQL snapshot. */
const column = (name: string, type: string, options: Record<string, unknown> = {}) => [name, { name, type, primaryKey: false, notNull: false, ...options }] as const;

const table = (name: string, columns: ReadonlyArray<readonly [string, Record<string, unknown>]>, extra: Record<string, unknown> = {}) => [
  `public.${name}`,
  { name, schema: '', columns: Object.fromEntries(columns), indexes: {}, foreignKeys: {}, compositePrimaryKeys: {}, uniqueConstraints: {}, policies: {}, checkConstraints: {}, isRLSEnabled: false, ...extra },
] as const;

const snapshot = (id: string, prevId: string, tables: ReadonlyArray<readonly [string, unknown]>, roles: string[]) =>
  `${JSON.stringify(
    {
      id,
      prevId,
      version: '7',
      dialect: 'postgresql',
      tables: Object.fromEntries(tables),
      enums: { 'public.role': { name: 'role', schema: 'public', values: roles } },
      schemas: {},
      sequences: {},
      roles: {},
      policies: {},
      views: {},
      _meta: { columns: {}, schemas: {}, tables: {} },
      internal: { tables: {} },
    },
    null,
    2,
  )}\n`;

const usersBefore = table('users', [
  column('id', 'serial', { primaryKey: true, notNull: true }),
  column('email', 'text', { notNull: true }),
  column('role', 'role', { typeSchema: 'public', notNull: true, default: "'member'" }),
  column('legacy_id', 'integer'),
  column('created_at', 'timestamp', { notNull: true, default: 'now()' }),
]);

const usersAfter = table(
  'users',
  [
    column('id', 'serial', { primaryKey: true, notNull: true }),
    column('email', 'text', { notNull: true }),
    column('role', 'role', { typeSchema: 'public', notNull: true, default: "'member'" }),
    column('team_id', 'integer'),
    column('locale', 'varchar(8)', { notNull: true }),
    column('created_at', 'timestamp', { notNull: true, default: 'now()' }),
  ],
  {
    foreignKeys: {
      users_team_id_teams_id_fk: { name: 'users_team_id_teams_id_fk', tableFrom: 'users', tableTo: 'teams', columnsFrom: ['team_id'], columnsTo: ['id'], onDelete: 'set null', onUpdate: 'no action' },
    },
    uniqueConstraints: { users_email_unique: { name: 'users_email_unique', nullsNotDistinct: false, columns: ['email'] } },
  },
);

const teams = table(
  'teams',
  [column('id', 'serial', { primaryKey: true, notNull: true }), column('name', 'varchar(80)', { notNull: true }), column('created_at', 'timestamp', { notNull: true, default: 'now()' })],
  { indexes: { teams_name_idx: { name: 'teams_name_idx', columns: [{ expression: 'name', isExpression: false, asc: true, nulls: 'last' }], isUnique: false, concurrently: false, method: 'btree', with: {} } } },
);

const journal = (entries: number) =>
  `${JSON.stringify(
    { version: '7', dialect: 'postgresql', entries: ['init', 'roles', 'legacy', 'teams'].slice(0, entries).map((tag, idx) => ({ idx, version: '7', when: 1764547200000 + idx, tag: `000${idx}_${tag}`, breakpoints: true })) },
    null,
    2,
  )}\n`;

const base: Record<string, string> = {
  [SCHEMA]: `import { integer, pgEnum, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const role = pgEnum('role', ['owner', 'member', 'guest']);

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull(),
  role: role('role').notNull().default('member'),
  legacyId: integer('legacy_id'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});
`,
  'drizzle/meta/0002_snapshot.json': snapshot('c2', 'c1', [usersBefore], ['owner', 'member', 'guest']),
  'drizzle/meta/_journal.json': journal(3),
  'src/users.ts': `import { eq } from 'drizzle-orm';
import { db } from './db/client';
import { users } from './db/schema';

export const findUser = (email: string) => db.select().from(users).where(eq(users.email, email));
`,
};

const head: Record<string, string> = {
  ...base,
  [SCHEMA]: `import { index, integer, pgEnum, pgTable, serial, text, timestamp, varchar } from 'drizzle-orm/pg-core';

export const role = pgEnum('role', ['owner', 'member']);

/** A group of users who share projects. */
export const teams = pgTable('teams', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 80 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('teams_name_idx').on(t.name)]);

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  role: role('role').notNull().default('member'),
  teamId: integer('team_id').references(() => teams.id, { onDelete: 'set null' }),
  locale: varchar('locale', { length: 8 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});
`,
  [DRIZZLE_MIGRATION]: `CREATE TABLE "teams" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(80) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."role";--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('owner', 'member');--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE "public"."role" USING "role"::"public"."role";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "team_id" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locale" varchar(8) NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "teams_name_idx" ON "teams" USING btree ("name");--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "legacy_id";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_unique" UNIQUE("email");
`,
  'drizzle/meta/0003_snapshot.json': snapshot('c3', 'c2', [teams, usersAfter], ['owner', 'member']),
  'drizzle/meta/_journal.json': journal(4),
  'src/teams.ts': `import { eq } from 'drizzle-orm';
import { db } from './db/client';
import { teams, users } from './db/schema';

/** The members of a team, newest first. */
export const teamMembers = (teamId: number) => db.select().from(users).where(eq(users.teamId, teamId));

export const createTeam = (name: string) => db.insert(teams).values({ name }).returning();
`,
};

export const DRIZZLE_PR = 53;

/** The Drizzle PR: built like prepare() does, with its data model compared from the snapshots. */
export async function drizzleTour(): Promise<PreparedTour> {
  const prepared = buildTour({
    pr: fakePr({
      number: DRIZZLE_PR,
      url: `https://github.com/acme/shop/pull/${DRIZZLE_PR}`,
      title: 'Add teams',
      body: 'Users can belong to a team. Adds a locale to users, makes emails unique, drops the legacy id and the guest role.',
      author: 'octo',
      additions: 120,
      deletions: 10,
      changedFiles: 6,
    }),
    diff: diffOf(base, head),
    source: 'api',
  });
  const schemas = await schemaReports(prepared.tour, prepared.lines, async (path, side) => (side === 'head' ? head : base)[path]);
  if (schemas.length) prepared.tour.schemas = schemas;
  return prepared;
}
