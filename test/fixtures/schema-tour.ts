// A PR that changes a Prisma schema and adds its migration: a new table, a dropped column, a
// column that becomes required, a new required column with no default, a changed type, a new
// unique column, a changed relation, a new index and an enum that loses a value.
import { schemaReports } from '../../plugin/src/core/schema/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { PreparedTour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

const SCHEMA = 'prisma/schema.prisma';
const MIGRATION = 'prisma/migrations/20261201000000_coupons/migration.sql';

const header = `// The shop's database.
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}
`;

const base: Record<string, string> = {
  [SCHEMA]: `${header}
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  name      String?
  legacyId  Int?
  orders    Order[]
  createdAt DateTime @default(now())
}

model Order {
  id     Int         @id @default(autoincrement())
  userId Int
  user   User        @relation(fields: [userId], references: [id])
  status OrderStatus @default(PENDING)
  total  Int
  note   String?
}

enum OrderStatus {
  PENDING
  PAID
  REFUNDED
}
`,
  'src/coupons.ts': `export const COUPON_PREFIX = 'SHOP';\n`,
};

const head: Record<string, string> = {
  [SCHEMA]: `${header}
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  name      String
  orders    Order[]
  coupons   Coupon[]
  createdAt DateTime @default(now())
}

model Order {
  id        Int         @id @default(autoincrement())
  userId    Int
  user      User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  status    OrderStatus @default(PENDING)
  total     Decimal
  note      String?
  currency  String
  reference String      @unique @default("")

  @@index([userId, status])
}

/// A discount code a user can apply once.
model Coupon {
  id     Int    @id @default(autoincrement())
  code   String @unique
  userId Int
  user   User   @relation(fields: [userId], references: [id])
}

enum OrderStatus {
  PENDING
  PAID
  CANCELLED
}
`,
  [MIGRATION]: `-- AlterTable
ALTER TABLE "User" DROP COLUMN "legacyId",
ALTER COLUMN "name" SET NOT NULL;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "currency" TEXT NOT NULL,
ADD COLUMN "reference" TEXT NOT NULL DEFAULT '',
ALTER COLUMN "total" SET DATA TYPE DECIMAL(65,30);

-- CreateTable
CREATE TABLE "Coupon" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_reference_key" ON "Order"("reference");
CREATE INDEX "Order_userId_status_idx" ON "Order"("userId", "status");
CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code");
`,
  'src/coupons.ts': `export const COUPON_PREFIX = 'SHOP';

/** Finds a coupon by its code, for checkout. */
export function findCoupon(db: { coupon: { findUnique(args: unknown): Promise<unknown> } }, code: string) {
  return db.coupon.findUnique({ where: { code: code.startsWith(COUPON_PREFIX) ? code : \`\${COUPON_PREFIX}-\${code}\` } });
}
`,
};

export const SCHEMA_PR = 52;

/** The schema PR: built like prepare() does, with its data model compared. */
export async function schemaTour(): Promise<PreparedTour> {
  const prepared = buildTour({
    pr: fakePr({
      number: SCHEMA_PR,
      url: `https://github.com/acme/shop/pull/${SCHEMA_PR}`,
      title: 'Add coupons and store order totals as decimals',
      body: 'Adds a Coupon table, a currency on orders and decimal totals. Drops the legacy user id.',
      author: 'octo',
      additions: 70,
      deletions: 8,
      changedFiles: 3,
    }),
    diff: diffOf(base, head),
    source: 'api',
  });
  const schemas = await schemaReports(prepared.tour, prepared.lines, async (path, side) => (side === 'head' ? head : base)[path]);
  if (schemas.length) prepared.tour.schemas = schemas;
  return prepared;
}
