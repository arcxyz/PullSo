// What a PR does to the data model, read from its Prisma schema before and after.
import { describe, expect, it } from 'vitest';
import { compareSchemas, describeSchema, parsePrisma } from '../../plugin/src/core/schema.ts';
import { renderIndex } from '../../plugin/src/core/render.ts';
import { schemaTour } from '../fixtures/schema-tour.ts';

const compare = (before: string, after: string) => compareSchemas(parsePrisma(before), parsePrisma(after));
const brief = (changes: ReturnType<typeof compare>) =>
  changes.map((c) => `${c.change} ${c.aspect} ${c.model}${c.name ? `.${c.name}` : ''}${c.risk ? ` [${c.risk}]` : ''}`);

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

  it('marks the changes that put the rows already stored at risk', () => {
    const { tour } = schemaTour();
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

  it('does not flag what the database fills in by itself, or a table the PR adds', () => {
    const before = 'model Post {\n  id Int @id\n}\n';
    const after = `model Post {
  id        Int      @id
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  title     String?
  slug      String   @unique @default(cuid())
}
model Tag {
  id   Int    @id
  name String @unique
  @@unique([name])
}`;
    expect(brief(compare(before, after)).filter((c) => / \[[a-z-]+\]$/.test(c))).toEqual(['added field Post.slug [new-unique]']);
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

  it('tells the narrator what changed, with LOOK on what needs a careful look', () => {
    const prepared = schemaTour();
    const lines = describeSchema(prepared.tour.schemas![0]!);
    expect(lines[0]).toBe('- prisma/schema.prisma (Prisma): 15 changes; migrations added: prisma/migrations/20261201000000_coupons/migration.sql');
    expect(lines).toContain('  LOOK removed field User.legacyId: Int? (drops data already stored)');
    expect(lines).toContain('  added index Order.@@index([userId, status])');
    expect(renderIndex(prepared.tour).text).toContain('The data model, read from the changed schema files by code');
  });

  it('keeps the schema and its migration in one chapter, as a change to the data model', () => {
    const { tour } = schemaTour();
    const chapter = tour.chapters.find((c) => c.hunkIds.some((id) => tour.hunks.find((h) => h.id === id)!.path === 'prisma/schema.prisma'))!;
    const paths = new Set(chapter.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!.path));
    expect(paths).toContain('prisma/migrations/20261201000000_coupons/migration.sql');
    expect(chapter.risk).toBe('high');
  });
});
