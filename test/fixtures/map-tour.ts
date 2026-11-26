// A PR spread over five folders that use each other, for the chapter map, the test coverage
// table and exported signatures: pricing and inventory are used by orders, which the API and
// the receipts use. Tests name orders and pricing, not the others.
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { PreparedTour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

/** Enough plain lines for a folder to make a chapter of its own (CHAPTER_MIN is 80). */
const filler = (prefix: string, n = 30) =>
  Array.from({ length: n }, (_, i) => `function ${prefix}Step${i}(value: number): number {\n  return value + ${i};\n}\n`).join('\n');

const pricing = (signature: string) => `export interface PriceRule {
  percent: number;
}

export interface Order {
  lines: Array<{ price: number; quantity: number }>;
}

${signature}
  const base = order.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  return Math.round(base * 100) / 100;
}

${filler('pricing')}`;

const inventory = `export function reserveStock(sku: string, quantity: number): boolean {
  return quantity > 0 && sku.length > 0;
}

${filler('inventory')}`;

const orders = `import { computePrice, type Order } from '../pricing/price';
import { reserveStock } from '../inventory/stock';

export function placeOrder(order: Order, sku: string): number {
  if (!reserveStock(sku, order.lines.length)) throw new Error('out of stock');
  return computePrice(order, []);
}

${filler('orders')}`;

const api = `import { placeOrder } from '../orders/place';

export function orderRoutes(): string[] {
  return [String(placeOrder({ lines: [] }, 'sku-1'))];
}

${filler('api')}`;

const receipts = `import { placeOrder } from '../orders/place';

export function sendReceipt(email: string): string {
  return email + placeOrder.name;
}

${filler('receipts')}`;

const ordersTest = `import { expect, it } from 'vitest';
import { placeOrder } from '../src/orders/place';
import { computePrice } from '../src/pricing/price';

it('places an order', () => {
  expect(placeOrder({ lines: [{ price: 2, quantity: 1 }] }, 'sku')).toBe(2);
});

it('prices an empty order at zero', () => {
  expect(computePrice({ lines: [] }, [])).toBe(0);
});
`;

export function mapTour(): PreparedTour {
  return buildTour({
    pr: fakePr({ owner: 'acme', repo: 'orders', number: 12, title: 'Place orders through the API', body: 'Adds orders, stock and receipts.' }),
    diff: diffOf(
      { 'src/pricing/price.ts': pricing('export function computePrice(order: Order): number {') },
      {
        'src/pricing/price.ts': pricing('export function computePrice(order: Order, rules: PriceRule[]): number {'),
        'src/inventory/stock.ts': inventory,
        'src/orders/place.ts': orders,
        'src/api/routes.ts': api,
        'src/receipts/send.ts': receipts,
        'test/orders.test.ts': ordersTest,
      },
    ),
    source: 'api',
  });
}
