import { describe, expect, it } from 'vitest';
import { apiVerdict, describeVerdict } from '../../plugin/src/core/api-levels.ts';
import type { SymbolKind, SyntaxLanguage, TourSymbol } from '../../plugin/src/core/types.ts';

const symbol = (kind: SymbolKind, name: string, before: string, after: string, extra: Partial<TourSymbol> = {}): TourSymbol => ({
  id: 'S1',
  name,
  qname: name,
  kind,
  fileId: 'F1',
  change: 'declaration',
  exported: true,
  line: 1,
  hunkIds: ['H1'],
  before,
  after,
  ...extra,
});

const verdict = (language: SyntaxLanguage, kind: SymbolKind, name: string, before: string, after: string) => apiVerdict(symbol(kind, name, before, after), language);

describe('apiVerdict on functions', () => {
  it('tells required, optional and removed parameters apart', () => {
    const f = (params: string) => `export function total(${params}): number`;
    expect(verdict('typescript', 'function', 'total', f('cart: Cart'), f('cart: Cart, region: string'))).toEqual({ level: 'breaking', reason: 'param-added', names: ['region'] });
    expect(verdict('typescript', 'function', 'total', f('cart: Cart'), f('cart: Cart, region?: string'))).toEqual({ level: 'additive', reason: 'param-added-optional', names: ['region'] });
    expect(verdict('typescript', 'function', 'total', f('cart: Cart, rate = 0.2'), f('cart: Cart, ...rest: number[]'))).toMatchObject({ level: 'unknown', reason: 'param-changed' });
    expect(verdict('typescript', 'function', 'total', f('cart: Cart, region?: string'), f('cart: Cart'))).toEqual({ level: 'breaking', reason: 'param-removed', names: ['region'] });
    expect(verdict('typescript', 'function', 'total', f('cart: Cart, region?: string'), f('cart: Cart, region: string'))).toEqual({ level: 'breaking', reason: 'param-required', names: ['region'] });
  });

  it('keeps a renamed or re-destructured parameter compatible, and a wider one too', () => {
    const component = (pattern: string) => `export const Login = ({ ${pattern} }: PageProps): JSX.Element =>`;
    expect(verdict('tsx', 'component', 'Login', component('token'), component('token, isOutlookLoginEnabled'))).toEqual({ level: 'compatible', reason: 'same-signature' });
    expect(verdict('typescript', 'method', 'withId', 'withId(id: string)', 'withId(id?: string | null)')).toEqual({ level: 'compatible', reason: 'param-widened', names: ['id'] });
    expect(verdict('typescript', 'method', 'withId', 'withId(id: string | null)', 'withId(id: string)')).toMatchObject({ level: 'unknown', reason: 'param-changed' });
  });

  it('compares an object parameter written in place member by member', () => {
    const f = (members: string) => `async send({ to, subject }: { to: string; subject: string;${members} })`;
    expect(verdict('typescript', 'method', 'send', f(''), f(' locale?: string;'))).toEqual({ level: 'additive', reason: 'member-added-optional', names: ['locale'] });
    expect(verdict('typescript', 'method', 'send', f(''), f(' locale: string;'))).toEqual({ level: 'breaking', reason: 'member-added', names: ['locale'] });
  });

  it('flags a changed return type or modifiers as unknown, and a method that stops being static as breaking', () => {
    expect(verdict('typescript', 'method', 'build', 'build(): CalendarEvent | null', 'build(): BuiltCalendarEvent')).toEqual({ level: 'unknown', reason: 'return-changed' });
    expect(verdict('typescript', 'method', 'upsert', 'static async upsert(rows: Row[])', 'async upsert(rows: Row[])')).toEqual({ level: 'breaking', reason: 'static-changed' });
  });

  it('counts parameter names where callers can name arguments', () => {
    expect(verdict('python', 'method', 'total', 'def total(self, cart, rate=0.2)', 'def total(self, cart, tax_rate=0.2)')).toMatchObject({ level: 'unknown', reason: 'param-changed', names: ['tax_rate'] });
    expect(verdict('python', 'function', 'total', 'def total(cart)', 'def total(cart, *, region=None)')).toMatchObject({ level: 'additive', reason: 'param-added-optional' });
    expect(verdict('php', 'method', 'total', 'public function total(Cart $cart): int', 'public function total(Cart $cart, ?string $region = null): int')).toMatchObject({
      level: 'additive',
      names: ['$region'],
    });
  });

  it('reads Go parameters that share a type', () => {
    expect(verdict('go', 'function', 'Total', 'func Total(a, b int) int', 'func Total(x, y int) int')).toEqual({ level: 'compatible', reason: 'same-signature' });
    expect(verdict('go', 'function', 'Total', 'func Total(a, b int) int', 'func Total(a int, b string) int')).toMatchObject({ level: 'unknown', reason: 'param-changed' });
  });
});

describe('apiVerdict on types', () => {
  it('tells required, optional, removed and changed members apart', () => {
    const t = (members: string) => `export interface Calendar { list(): Promise<Item[]>;${members} }`;
    expect(verdict('typescript', 'interface', 'Calendar', t(''), t(' sync?(): Promise<void>;'))).toEqual({ level: 'additive', reason: 'member-added-optional', names: ['sync'] });
    expect(verdict('typescript', 'interface', 'Calendar', t(''), t(' sync(): Promise<void>;'))).toEqual({ level: 'breaking', reason: 'member-added', names: ['sync'] });
    expect(verdict('typescript', 'interface', 'Calendar', t(' sync(): Promise<void>;'), t(''))).toEqual({ level: 'breaking', reason: 'member-removed', names: ['sync'] });
    expect(verdict('typescript', 'interface', 'Calendar', t(''), 'export interface Calendar { list(): Promise<Item[] | null>; }')).toEqual({ level: 'unknown', reason: 'member-changed', names: ['list'] });
  });

  it('lets an enum grow, and reads quoted keys', () => {
    expect(verdict('typescript', 'enum', 'Status', 'export enum Status { Open, Closed }', 'export enum Status { Open, Closed, Draft }')).toEqual({ level: 'additive', reason: 'member-added-optional', names: ['Draft'] });
    expect(verdict('typescript', 'type', 'Flags', 'export type Flags = { "a-b": boolean; };', 'export type Flags = { "a-b": boolean; "c-d"?: boolean; };')).toMatchObject({ level: 'additive', names: ['c-d'] });
  });

  it('cannot judge a type whose shape changed around its members', () => {
    expect(verdict('typescript', 'type', 'Args', 'export type Args = Base & { a: string };', 'export type Args = Other & { a: string };')).toEqual({ level: 'unknown', reason: 'other' });
  });
});

describe('apiVerdict on whole definitions', () => {
  it('reads removed, added and moved exports, and leaves the rest out', () => {
    expect(apiVerdict(symbol('function', 'f', 'function f()', 'function f()', { change: 'removed', after: undefined }), 'typescript')).toEqual({ level: 'breaking', reason: 'removed' });
    expect(apiVerdict(symbol('function', 'f', '', 'function f()', { change: 'added' }), 'typescript')).toEqual({ level: 'additive', reason: 'added' });
    expect(apiVerdict(symbol('function', 'f', 'function f()', 'function f()', { change: 'moved', movedFrom: 'F2' }), 'typescript')).toEqual({ level: 'unknown', reason: 'moved' });
    expect(apiVerdict(symbol('function', 'f', 'function f()', 'function f()', { change: 'body' }), 'typescript')).toBeUndefined();
    expect(apiVerdict(symbol('function', 'f', 'function f(a)', 'function f(a, b)', { exported: false }), 'typescript')).toBeUndefined();
  });

  it('describes a verdict for the narrator', () => {
    expect(describeVerdict({ level: 'breaking', reason: 'param-added', names: ['region'] })).toBe('breaking: new required parameter `region`');
  });
});
