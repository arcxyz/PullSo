import { beforeAll, describe, expect, it } from 'vitest';
import { analyseFiles, grammarsFor, syntaxEngine, syntaxLanguageOf, type SourcePair, type SyntaxEngine } from '../../plugin/src/core/syntax/index.ts';
import { parseUnifiedDiff } from '../../plugin/src/core/diff-parse.ts';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { chapterMap } from '../../plugin/src/core/visuals.ts';
import type { Grouping, PreparedTour, SyntaxLanguage, TourSymbol } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

let engine: SyntaxEngine;
beforeAll(async () => {
  engine = await syntaxEngine(grammarsFor(['typescript', 'tsx', 'javascript', 'svelte', 'vue', 'python', 'php', 'css', 'json', 'bash'] satisfies SyntaxLanguage[]));
});

type Tree = Record<string, string>;

/** A tour of the change from `base` to `head`, with both versions of every file parsed. */
function tourOf(base: Tree, head: Record<string, string | null>, grouping?: Grouping): PreparedTour {
  const diff = diffOf(base, head);
  const texts = new Map<string, SourcePair>();
  for (const file of parseUnifiedDiff(diff)) {
    const before = base[file.oldPath ?? file.path];
    const after = head[file.path] === undefined ? base[file.path] : head[file.path];
    texts.set(file.path, { ...(before !== undefined && file.status !== 'added' ? { base: before } : {}), ...(after != null ? { head: after } : {}) });
  }
  return buildTour({ pr: fakePr(), source: 'api', diff }, undefined, { engine, texts, ...(grouping ? { grouping } : {}) });
}

const symbolNamed = (prepared: PreparedTour, qname: string): TourSymbol => {
  const symbol = prepared.tour.symbols?.find((s) => s.qname === qname);
  if (!symbol) throw new Error(`no symbol ${qname}: ${prepared.tour.symbols?.map((s) => s.qname).join(', ')}`);
  return symbol;
};
const hunkOf = (prepared: PreparedTour, symbol: TourSymbol) => prepared.tour.hunks.find((h) => h.id === symbol.hunkIds[0])!;
const usesOf = (prepared: PreparedTour, symbol: TourSymbol) => (prepared.tour.uses ?? []).filter((u) => u.symbol === symbol.id);

describe('syntax languages', () => {
  it('knows the parsed languages by extension, and shell scripts by their first line', () => {
    expect(syntaxLanguageOf('src/a.ts')).toBe('typescript');
    expect(syntaxLanguageOf('src/A.tsx')).toBe('tsx');
    expect(syntaxLanguageOf('lib/a.mjs')).toBe('javascript');
    expect(syntaxLanguageOf('src/A.svelte')).toBe('svelte');
    expect(syntaxLanguageOf('src/A.vue')).toBe('vue');
    expect(syntaxLanguageOf('app/models.py')).toBe('python');
    expect(syntaxLanguageOf('src/User.php')).toBe('php');
    expect(syntaxLanguageOf('web/site.css')).toBe('css');
    expect(syntaxLanguageOf('package.json')).toBe('json');
    expect(syntaxLanguageOf('install.sh')).toBe('bash');
    expect(syntaxLanguageOf('bin/release', '#!/usr/bin/env bash')).toBe('bash');
    expect(syntaxLanguageOf('dist/app.min.js')).toBeUndefined();
    expect(syntaxLanguageOf('main.go')).toBeUndefined();
  });
});

describe('TypeScript', () => {
  const BASE = {
    'src/cart.ts': [
      'export interface Item {',
      '  price: number;',
      '}',
      '',
      '/** Sum of the prices. */',
      'export function total(items: Item[]): number {',
      '  return items.reduce((sum, item) => sum + item.price, 0);',
      '}',
      '',
      'export function legacyTotal(items: Item[]): number {',
      '  return total(items);',
      '}',
      '',
      'function round(value: number) {',
      '  return Math.round(value);',
      '}',
      '',
      'export class Cart {',
      '  private items: Item[] = [];',
      '',
      '  add(item: Item) {',
      '    this.items.push(item);',
      '  }',
      '',
      '  sum() {',
      '    return round(total(this.items));',
      '  }',
      '}',
      '',
    ].join('\n'),
    'src/checkout.ts': ["import { legacyTotal, type Item } from './cart';", '', 'export const pay = (items: Item[]) => legacyTotal(items);', ''].join('\n'),
  };
  const HEAD = {
    'src/cart.ts': [
      'export interface Item {',
      '  price: number;',
      '  quantity: number;',
      '}',
      '',
      '/** Sum of the prices, times the quantities. */',
      'export function total(items: Item[], discount = 0): number {',
      '  return items.reduce((sum, item) => sum + item.price * item.quantity, 0) - discount;',
      '}',
      '',
      'function round(value: number) {',
      '  return   Math.round(value);',
      '}',
      '',
      'export class Cart {',
      '  private items: Item[] = [];',
      '',
      '  add(item: Item) {',
      '    this.items.push(item);',
      '  }',
      '',
      '  sum() {',
      '    return round(total(this.items, 0));',
      '  }',
      '}',
      '',
    ].join('\n'),
    'src/checkout.ts': ["import { legacyTotal, total, type Item } from './cart';", '', 'export const pay = (items: Item[]) => total(items) + legacyTotal(items);', ''].join('\n'),
  };

  it('names each changed definition and how it changed', () => {
    const prepared = tourOf(BASE, HEAD);
    expect(symbolNamed(prepared, 'Item')).toMatchObject({ kind: 'interface', change: 'declaration', exported: true });
    expect(symbolNamed(prepared, 'total')).toMatchObject({
      kind: 'function',
      change: 'declaration',
      before: 'export function total(items: Item[]): number',
      after: 'export function total(items: Item[], discount = 0): number',
    });
    expect(symbolNamed(prepared, 'legacyTotal')).toMatchObject({ change: 'removed', exported: true });
    expect(symbolNamed(prepared, 'round')).toMatchObject({ change: 'layout', exported: false });
    // Only the method changed: the class itself is not reported.
    expect(symbolNamed(prepared, 'Cart.sum')).toMatchObject({ kind: 'method', change: 'body' });
    expect(prepared.tour.symbols!.some((s) => s.qname === 'Cart')).toBe(false);
    expect(prepared.tour.files.find((f) => f.path === 'src/cart.ts')!.syntax).toBe('typescript');
  });

  it('cuts a hunk between definitions, so each piece names one', () => {
    const prepared = tourOf(BASE, HEAD);
    const hunks = prepared.tour.hunks.filter((h) => h.path === 'src/cart.ts');
    for (const hunk of hunks) expect(hunk.symbols!.length).toBeGreaterThan(0);
    expect(hunkOf(prepared, symbolNamed(prepared, 'Item')).id).not.toBe(hunkOf(prepared, symbolNamed(prepared, 'total')).id);
  });

  it('flags the API it changes and removes, and a removal the PR still imports', () => {
    const prepared = tourOf(BASE, HEAD);
    const flags = prepared.tour.hunks.flatMap((h) => h.flags);
    // legacyTotal and total sit in one run of changes, so one hunk tells both.
    expect(flags.filter((f) => f.kind === 'api-change').map((f) => f.detail)).toEqual(['Item changed', 'legacyTotal removed; total changed']);
    const removed = hunkOf(prepared, symbolNamed(prepared, 'legacyTotal'));
    expect(removed.flags.map((f) => f.kind)).toContain('still-used');
    expect(removed.flags.find((f) => f.kind === 'still-used')!.detail).toBe('legacyTotal removed, still used in src/checkout.ts');
  });

  it('follows uses through imports, and never links a hunk to itself', () => {
    const prepared = tourOf(BASE, HEAD);
    const total = symbolNamed(prepared, 'total');
    const checkout = prepared.tour.hunks.find((h) => h.path === 'src/checkout.ts')!;
    const use = usesOf(prepared, total).find((u) => u.hunkId === checkout.id);
    expect(use).toMatchObject({ kinds: ['call', 'import'] });
    expect(use!.doubtful).toBeUndefined();
    // Cart.sum calls total in another hunk of the same file.
    expect(usesOf(prepared, total).some((u) => u.hunkId === hunkOf(prepared, symbolNamed(prepared, 'Cart.sum')).id)).toBe(true);
    for (const u of prepared.tour.uses!) expect(prepared.tour.symbols!.find((s) => s.id === u.symbol)!.hunkIds).not.toContain(u.hunkId);
  });

  it('tells imports apart from code at the top of a file', () => {
    const prepared = tourOf(BASE, HEAD);
    const checkout = prepared.tour.hunks.find((h) => h.path === 'src/checkout.ts')!;
    expect(checkout.scope).toBe('imports');
  });

  it('sees a definition moved to another file, with or without edits', () => {
    const prepared = tourOf(
      { 'src/a.ts': 'export function formatPrice(value: number) {\n  return `${value} EUR`;\n}\n\nexport const keep = 1;\n', 'src/b.ts': 'export const other = 2;\n' },
      { 'src/a.ts': 'export const keep = 1;\n', 'src/b.ts': 'export const other = 2;\n\nexport function formatPrice(value: number) {\n  return `${value} EUR`;\n}\n' },
    );
    const symbols = prepared.tour.symbols!.filter((s) => s.name === 'formatPrice');
    expect(symbols.map((s) => s.change)).toEqual(['moved', 'moved']);
    const [from, to] = [symbols.find((s) => s.movedTo)!, symbols.find((s) => s.movedFrom)!];
    expect(prepared.tour.files.find((f) => f.id === from.fileId)!.path).toBe('src/a.ts');
    expect(to.movedFrom).toBe(from.fileId);
  });

  it('keeps only the edits made to a definition while moving it, with the lines of the new file', () => {
    const body = (rounding: string) => `export function formatPrice(value: number) {\n  const shown = ${rounding};\n  const unit = 'EUR';\n  const space = ' ';\n  return shown + space + unit;\n}\n`;
    const prepared = tourOf(
      { 'src/a.ts': `${body('value.toFixed(2)')}\nexport const keep = 1;\n`, 'src/b.ts': 'export const other = 2;\n' },
      { 'src/a.ts': 'export const keep = 1;\n', 'src/b.ts': `export const other = 2;\n\n${body('Math.round(value * 100) / 100')}` },
    );
    const to = prepared.tour.symbols!.find((s) => s.name === 'formatPrice' && s.movedFrom)!;
    expect(to.change).toBe('moved-edited');
    expect(to.edits!.filter((l) => l[0] === '-' || l[0] === '+')).toEqual(['-  const shown = value.toFixed(2);', '+  const shown = Math.round(value * 100) / 100;']);
    // The header counts lines in the files, so the edits show the reader's line numbers.
    expect(to.edits![0]).toMatch(/^@@ -1,\d+ \+3,\d+ @@/);
  });

  it('folds a hunk that only changes the layout or comments of what it defines, unless a comment is a directive', () => {
    const base = 'export function area(w: number, h: number): number {\n  // width times height\n  return w * h;\n}\n';
    const relaid = 'export function area(\n  w: number,\n  h: number\n): number {\n  // Width times height, in square units.\n  return w * h;\n}\n';
    const relaidHunk = tourOf({ 'src/area.ts': base }, { 'src/area.ts': relaid }).tour.hunks[0]!;
    expect(relaidHunk.kind).toBe('comments');
    const directive = relaid.replace('  return w * h;', '  // @ts-expect-error\n  return w * h;');
    expect(tourOf({ 'src/area.ts': base }, { 'src/area.ts': directive }).tour.hunks[0]!.kind).toBe('change');
  });

  it('says which changed definition holds each use', () => {
    const prepared = tourOf(BASE, HEAD);
    const total = symbolNamed(prepared, 'total');
    const sum = symbolNamed(prepared, 'Cart.sum');
    expect(prepared.tour.uses).toContainEqual(expect.objectContaining({ symbol: total.id, by: sum.id }));
  });
});

describe('chapters by symbol', () => {
  /** Enough plain functions for a folder to make a chapter of its own. */
  const filler = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => `export function ${prefix}Step${i}(value: number): number {\n  return value + ${i};\n}\n`).join('\n');
  const head = {
    'src/lib/parse.ts': `export function parseAmount(text: string): number {\n  return Number(text);\n}\n\n${filler('lib', 30)}`,
    'src/api/handler.ts': `import { parseAmount } from '../lib/parse';\n\nexport function handle(body: string): number {\n  return parseAmount(body) * 2;\n}\n\n${filler('api', 30)}`,
    'src/ui/view.ts': filler('ui', 30),
    'src/billing/charge.ts': `import { parseAmount } from '../lib/parse';\n\nexport function chargeCard(text: string): number {\n  return parseAmount(text);\n}\n\n${filler('billing', 10)}`,
  };
  const chapterFiles = (prepared: PreparedTour) =>
    prepared.tour.chapters.map((c) => [...new Set(c.hunkIds.map((id) => prepared.tour.hunks.find((h) => h.id === id)!.path))].sort().join(' '));

  it('puts files that define and use each other in one chapter, whatever their folders', () => {
    expect(chapterFiles(tourOf({}, head, 'folders'))).toContain('src/api/handler.ts');
    const prepared = tourOf({}, head);
    expect(chapterFiles(prepared)).toContain('src/api/handler.ts src/lib/parse.ts');
    const joined = prepared.tour.chapters.find((c) => c.hunkIds.some((id) => prepared.tour.hunks.find((h) => h.id === id)!.path === 'src/lib/parse.ts'))!;
    expect(joined.reason).toBe('They define and use the same code: parseAmount');
  });

  it('cuts by folder when the user asks, keeps that for the PR, and goes back on request', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { TourService } = await import('../../plugin/src/core/service.ts');
    const pr = fakePr({ changedFiles: 4 });
    const client = {
      auth: { source: 'test' },
      getPullRequest: async () => pr,
      getPullRequestDiff: async () => diffOf({}, head),
      getFileText: async (_ref: unknown, path: string, sha: string) => (sha === pr.headSha ? head[path as keyof typeof head] : undefined),
      getMergeBase: async () => pr.baseSha,
    } as unknown as GitHubClient;
    const dir = mkdtempSync(join(tmpdir(), 'pullso-grouping-'));
    try {
      const service = new TourService({ cacheDir: dir, client });
      const together = 'src/api/handler.ts src/lib/parse.ts';
      const files = (result: { tour: PreparedTour['tour'] }) => chapterFiles({ tour: result.tour, lines: new Map() });
      expect(files(await service.prepare('acme/shop#7'))).toContain(together);
      const byFolder = await service.prepare('acme/shop#7', { grouping: 'folders' });
      expect(byFolder).toMatchObject({ reused: false, regrouped: 'folders', tour: { grouping: 'folders' } });
      expect(files(byFolder)).not.toContain(together);
      // Asked once, the PR's tour keeps it.
      const again = await service.prepare('acme/shop#7');
      expect(again.reused).toBe(true);
      expect(files(again)).not.toContain(together);
      const back = await service.prepare('acme/shop#7', { grouping: 'symbols' });
      expect(back.tour.grouping).toBeUndefined();
      expect(files(back)).toContain(together);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps a high-risk file apart from the code it uses', () => {
    const prepared = tourOf({}, head);
    expect(chapterFiles(prepared)).toContain('src/billing/charge.ts');
    expect(prepared.tour.chapters.find((c) => c.risk === 'high')!.hunkIds.every((id) => prepared.tour.hunks.find((h) => h.id === id)!.path === 'src/billing/charge.ts')).toBe(true);
  });

  it('puts first, of two chapters that use each other, the one that leaves fewer uses before their definition', () => {
    // z.ts uses one name from b.ts, and b.ts three from z.ts: by path alone, b.ts would come first.
    const prepared = tourOf({}, {
      'src/z/z.ts': `import { beta } from '../b/b';\n\nexport function alpha1(): number {\n  return beta() + 1;\n}\n\nexport function alpha2(): number {\n  return 2;\n}\n\nexport function alpha3(): number {\n  return 3;\n}\n\n${filler('z', 60)}`,
      'src/b/b.ts': `import { alpha1, alpha2, alpha3 } from '../z/z';\n\nexport function beta(): number {\n  return 1;\n}\n\nexport function gamma(): number {\n  return alpha1() + alpha2() + alpha3();\n}\n\n${filler('b', 60)}`,
    });
    const files = chapterFiles(prepared);
    expect(files).toContain('src/b/b.ts');
    expect(files.indexOf('src/z/z.ts')).toBeLessThan(files.indexOf('src/b/b.ts'));
  });

  it('joins a small chapter to one in its own language when two are as close by folder', () => {
    const php = (prefix: string, n: number) =>
      `<?php\n\n${Array.from({ length: n }, (_, i) => `function ${prefix}Step${i}($value) {\n  return $value + ${i};\n}\n`).join('\n')}`;
    const prepared = tourOf({}, {
      // Two TypeScript files that use each other make a chapter of their own.
      'app/src/components/item.ts': `export function formatItem(name: string): string {\n  return name.trim();\n}\n\n${filler('item', 25)}`,
      'app/src/components/list.ts': `import { formatItem } from './item';\n\nexport function formatList(names: string[]): string[] {\n  return names.map(formatItem);\n}\n\n${filler('list', 25)}`,
      // A migration between them keeps the two PHP folders from packing together.
      'app/forms/Settings.php': php('settings', 5),
      'app/migrations/0002_themes.sql': 'ALTER TABLE themes ADD COLUMN contrast TEXT;\n',
      'app/themes/Themes.php': php('theme', 60),
    });
    // The small PHP file is as far from the TypeScript chapter as from the PHP one, and joins the PHP.
    expect(chapterFiles(prepared)).toContain('app/forms/Settings.php app/themes/Themes.php');
  });
});

describe('React', () => {
  it('knows components and follows JSX to them', () => {
    const prepared = tourOf(
      {
        'src/Button.tsx': 'export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n',
        'src/Page.tsx': "import { Button } from './Button';\n\nexport default function Page() {\n  return <main />;\n}\n",
      },
      {
        'src/Button.tsx': 'export function Button({ label, onClick }: { label: string; onClick(): void }) {\n  return <button onClick={onClick}>{label}</button>;\n}\n',
        'src/Page.tsx': "import { Button } from './Button';\n\nexport default function Page() {\n  return <main><Button label=\"Pay\" onClick={() => {}} /></main>;\n}\n",
      },
    );
    const button = symbolNamed(prepared, 'Button');
    expect(button).toMatchObject({ kind: 'component', change: 'declaration' });
    expect(symbolNamed(prepared, 'Page')).toMatchObject({ kind: 'component', change: 'body' });
    expect(usesOf(prepared, button)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
  });
});

describe('JavaScript', () => {
  it('follows a default import to the default export', () => {
    const prepared = tourOf(
      { 'lib/router.js': 'export default function route(path) {\n  return path;\n}\n', 'lib/app.js': "import route from './router.js';\n\nexport const app = {};\n" },
      { 'lib/router.js': 'export default function route(path, options) {\n  return options ? path : path.toLowerCase();\n}\n', 'lib/app.js': "import route from './router.js';\n\nexport const app = { home: route('/') };\n" },
    );
    const route = symbolNamed(prepared, 'route');
    expect(route).toMatchObject({ change: 'declaration', exported: true });
    expect(usesOf(prepared, route).map((u) => u.kinds)).toEqual([['call']]);
  });
});

describe('Svelte', () => {
  const BUTTON = (props: string) => `<script lang="ts">\n  let { ${props} } = $props();\n</script>\n\n<button>{label}</button>\n\n<style>\n  button { color: var(--accent); }\n</style>\n`;
  it('reads props, template and style, and follows component tags', () => {
    const prepared = tourOf(
      {
        'src/lib/Button.svelte': BUTTON('label'),
        'src/routes/+page.svelte': "<script>\n  import Button from '$lib/Button.svelte';\n</script>\n\n<h1>Shop</h1>\n",
      },
      {
        'src/lib/Button.svelte': BUTTON('label, disabled = false').replace('<button>', '<button {disabled}>'),
        'src/routes/+page.svelte': "<script>\n  import Button from '$lib/Button.svelte';\n</script>\n\n<h1>Shop</h1>\n<Button label=\"Pay\" />\n",
      },
    );
    expect(symbolNamed(prepared, 'Button.props')).toMatchObject({ kind: 'props', change: 'declaration', exported: true });
    expect(symbolNamed(prepared, 'Button')).toMatchObject({ kind: 'component', change: 'body' });
    expect(symbolNamed(prepared, '+page')).toMatchObject({ kind: 'component', change: 'body' });
    const page = prepared.tour.hunks.find((h) => h.path === 'src/routes/+page.svelte')!;
    expect((prepared.tour.uses ?? []).filter((u) => u.hunkId === page.id).map((u) => prepared.tour.symbols!.find((s) => s.id === u.symbol)!.qname)).toEqual(['Button']);
  });
});

describe('Vue', () => {
  it('reads defineProps, the template bindings and kebab-case component tags', () => {
    const prepared = tourOf(
      {
        'src/MyButton.vue': '<template>\n  <button>{{ label }}</button>\n</template>\n\n<script setup lang="ts">\nconst props = defineProps<{ label: string }>()\n</script>\n',
        'src/App.vue': "<template>\n  <main />\n</template>\n\n<script setup lang=\"ts\">\nimport MyButton from './MyButton.vue'\nimport { ref } from 'vue'\nconst count = ref(0)\n</script>\n",
      },
      {
        'src/MyButton.vue': '<template>\n  <button :disabled="busy">{{ label }}</button>\n</template>\n\n<script setup lang="ts">\nconst props = defineProps<{ label: string; busy: boolean }>()\n</script>\n',
        'src/App.vue': "<template>\n  <main><my-button label=\"Pay\" :busy=\"count > 0\" /></main>\n</template>\n\n<script setup lang=\"ts\">\nimport MyButton from './MyButton.vue'\nimport { ref } from 'vue'\nconst count = ref(0)\n</script>\n",
      },
    );
    expect(symbolNamed(prepared, 'MyButton.props')).toMatchObject({ kind: 'props', change: 'declaration' });
    const app = prepared.tour.hunks.find((h) => h.path === 'src/App.vue')!;
    const used = (prepared.tour.uses ?? []).filter((u) => u.hunkId === app.id).map((u) => prepared.tour.symbols!.find((s) => s.id === u.symbol)!.qname);
    expect(used).toEqual(['MyButton']);
  });
});

describe('Python', () => {
  it('reads classes, methods and decorators, and follows relative imports', () => {
    const prepared = tourOf(
      {
        'shop/models.py': 'class User:\n    """A customer."""\n\n    def __init__(self, name):\n        self.name = name\n\n    @property\n    def label(self):\n        return self.name\n',
        'shop/views.py': 'from .models import User\n\n\ndef show(name):\n    return name\n',
      },
      {
        'shop/models.py': 'class User:\n    """A customer."""\n\n    def __init__(self, name, email=None):\n        self.name = name\n        self.email = email\n\n    @property\n    def label(self):\n        return self.name\n',
        'shop/views.py': 'from .models import User\n\n\ndef show(name):\n    return User(name).label\n',
      },
    );
    expect(symbolNamed(prepared, 'User.__init__')).toMatchObject({ kind: 'method', change: 'declaration', before: 'def __init__(self, name)', after: 'def __init__(self, name, email=None)' });
    expect(symbolNamed(prepared, 'show')).toMatchObject({ kind: 'function', change: 'body' });
    // User itself did not change (only a method did), so the call has nothing to link to.
    expect(prepared.tour.uses ?? []).toEqual([]);
  });
});

describe('PHP', () => {
  it('reads namespaces, members and visibility, and follows use statements', () => {
    const prepared = tourOf(
      {
        'src/Billing/Invoice.php': '<?php\n\nnamespace App\\Billing;\n\nclass Invoice\n{\n    public $total;\n\n    public function pay(int $amount): bool\n    {\n        return true;\n    }\n\n    private function log() {}\n}\n',
        'src/Http/Controller.php': '<?php\n\nnamespace App\\Http;\n\nuse App\\Billing\\Invoice;\n\nclass Controller\n{\n    public function show() {}\n}\n',
      },
      {
        'src/Billing/Invoice.php': '<?php\n\nnamespace App\\Billing;\n\nclass Invoice\n{\n    public $total;\n\n    public function pay(int $amount, string $currency): bool\n    {\n        return true;\n    }\n\n    private function log() { error_log("paid"); }\n}\n',
        'src/Http/Controller.php': '<?php\n\nnamespace App\\Http;\n\nuse App\\Billing\\Invoice;\n\nclass Controller\n{\n    public function show() { return new Invoice(); }\n}\n',
      },
    );
    expect(symbolNamed(prepared, 'Invoice.pay')).toMatchObject({ kind: 'method', change: 'declaration', exported: true });
    expect(symbolNamed(prepared, 'Invoice.log')).toMatchObject({ change: 'body', exported: false });
    const flags = prepared.tour.hunks.flatMap((h) => h.flags).filter((f) => f.kind === 'api-change');
    expect(flags.map((f) => f.detail)).toEqual(['Invoice.pay changed']);
  });
});

describe('CSS', () => {
  it('reads rules and custom properties, which any file may use', () => {
    const prepared = tourOf(
      { 'web/theme.css': ':root {\n  --accent: blue;\n}\n', 'web/button.css': '.button {\n  color: black;\n}\n' },
      { 'web/theme.css': ':root {\n  --accent: teal;\n}\n', 'web/button.css': '.button {\n  color: var(--accent);\n}\n' },
    );
    const accent = symbolNamed(prepared, '--accent');
    expect(accent).toMatchObject({ kind: 'variable', change: 'body' });
    expect(symbolNamed(prepared, '.button')).toMatchObject({ kind: 'rule', change: 'body' });
    expect(usesOf(prepared, accent)).toEqual([expect.objectContaining({ kinds: ['reference'] })]);
    expect(usesOf(prepared, accent)[0]!.doubtful).toBeUndefined();
  });
});

describe('JSON', () => {
  it('names keys by their path and keeps neighbouring keys in one hunk', () => {
    const base = '{\n  "name": "shop",\n  "scripts": {\n    "build": "vite build",\n    "test": "vitest"\n  }\n}\n';
    const head = '{\n  "name": "shop",\n  "scripts": {\n    "build": "vite build --mode production",\n    "test": "vitest run"\n  }\n}\n';
    const prepared = tourOf({ 'package.json': base }, { 'package.json': head });
    expect(prepared.tour.symbols!.map((s) => `${s.qname}:${s.change}`)).toEqual(['scripts.build:body', 'scripts.test:body']);
    expect(prepared.tour.hunks).toHaveLength(1);
  });
});

describe('Bash', () => {
  it('reads functions and follows calls between them', () => {
    const prepared = tourOf(
      { 'install.sh': 'download() {\n  curl -fsSL "$1"\n}\n\nmain() {\n  echo start\n}\n' },
      { 'install.sh': 'download() {\n  curl -fsSL --retry 3 "$1"\n}\n\nmain() {\n  echo start\n  download "$URL"\n}\n' },
    );
    const download = symbolNamed(prepared, 'download');
    expect(download).toMatchObject({ kind: 'function', change: 'body' });
    expect(usesOf(prepared, download).map((u) => u.kinds)).toEqual([['call']]);
  });
});

describe('what the parser cannot read', () => {
  it('marks hunks whose changed lines it stumbled on', () => {
    const prepared = tourOf({ 'src/a.ts': 'export function a() {\n  return 1;\n}\n' }, { 'src/a.ts': 'export function a() {\n  return (1;\n}\n' });
    expect(prepared.tour.hunks[0]!.uncertain).toBe(true);
  });

  it('leaves out a file it has only one side of, which is then read line by line', () => {
    const diff = diffOf({ 'src/a.ts': 'export const a = 1;\n' }, { 'src/a.ts': 'export const a = 2;\n' });
    const analysed = analyseFiles(engine, parseUnifiedDiff(diff), new Map([['src/a.ts', { head: 'export const a = 2;\n' }]]));
    expect(analysed.size).toBe(0);
  });
});

describe('matches by name alone', () => {
  it('are kept as doubtful only for distinctive names, and draw no map arrows', () => {
    const prepared = tourOf(
      { 'src/report.ts': 'export function buildQuarterlyReport() {\n  return 1;\n}\n', 'src/job.ts': 'export function run(api: any) {\n  return 0;\n}\n' },
      { 'src/report.ts': 'export function buildQuarterlyReport() {\n  return 2;\n}\n', 'src/job.ts': 'export function run(api: any) {\n  return buildQuarterlyReport();\n}\n' },
    );
    const report = symbolNamed(prepared, 'buildQuarterlyReport');
    expect(usesOf(prepared, report)).toEqual([expect.objectContaining({ doubtful: true })]);
    expect(chapterMap(prepared.tour, prepared.lines).edges).toEqual([]);
  });
});

describe('reading both versions', () => {
  it('reads many files in a few GraphQL queries: sizes first, then contents', async () => {
    const { GitHubClient } = await import('../../plugin/src/core/github.ts');
    const files: Record<string, string | null> = { 'base:src/a.ts': 'export const a = 1;\n', 'head:src/a.ts': 'export const a = 2;\n', 'head:big.json': 'x'.repeat(5000), 'head:gone.ts': null };
    const queries: string[] = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      const { query, variables } = JSON.parse(init.body) as { query: string; variables: Record<string, string> };
      queries.push(query.includes('byteSize') ? 'sizes' : 'texts');
      const repository: Record<string, unknown> = {};
      for (const [name, key] of Object.entries(variables)) {
        if (!name.startsWith('e')) continue;
        const text = files[key];
        repository[`f${name.slice(1)}`] = text == null ? null : query.includes('byteSize') ? { byteSize: text.length, isBinary: false } : { text, isTruncated: false };
      }
      return new Response(JSON.stringify({ data: { repository } }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new GitHubClient({ token: 't', source: 'test' }, fetchImpl);
    const texts = await client.getFileTexts({ owner: 'acme', repo: 'shop', number: 7 }, [
      { sha: 'base', path: 'src/a.ts' },
      { sha: 'head', path: 'src/a.ts' },
      { sha: 'head', path: 'big.json' },
      { sha: 'head', path: 'gone.ts' },
    ], 1000);
    expect(queries).toEqual(['sizes', 'texts']);
    expect([...texts]).toEqual([
      ['base:src/a.ts', 'export const a = 1;\n'],
      ['head:src/a.ts', 'export const a = 2;\n'],
    ]);
  });

  it('reads many files from the local git cache with one git process', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { gitShowMany } = await import('../../plugin/src/core/git.ts');
    const cache = mkdtempSync(join(tmpdir(), 'pullso-cat-'));
    try {
      const dir = join(cache, 'git', 'acme', 'shop.git');
      mkdirSync(dir, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
      git('init', '--quiet');
      writeFileSync(join(dir, 'a.ts'), 'export const a = 1;\n');
      writeFileSync(join(dir, 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 1]));
      git('add', '-A');
      git('commit', '--quiet', '-m', 'one');
      const sha = git('rev-parse', 'HEAD');
      const texts = await gitShowMany(cache, 'acme', 'shop', [
        { sha, path: 'a.ts' },
        { sha, path: 'logo.png' },
        { sha, path: 'missing.ts' },
      ], 1000);
      expect([...texts]).toEqual([[`${sha}:a.ts`, 'export const a = 1;\n']]);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
});
