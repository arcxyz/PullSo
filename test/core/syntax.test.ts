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
  engine = await syntaxEngine(grammarsFor(['typescript', 'tsx', 'javascript', 'svelte', 'vue', 'python', 'php', 'css', 'json', 'yaml', 'toml', 'hcl', 'bash', 'go', 'rust', 'java', 'csharp', 'ruby', 'cpp', 'powershell'] satisfies SyntaxLanguage[]));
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
    expect(syntaxLanguageOf('.github/workflows/ci.yml')).toBe('yaml');
    expect(syntaxLanguageOf('charts/web/values.yaml')).toBe('yaml');
    expect(syntaxLanguageOf('Cargo.toml')).toBe('toml');
    expect(syntaxLanguageOf('infra/main.tf')).toBe('hcl');
    expect(syntaxLanguageOf('infra/prod.tfvars')).toBe('hcl');
    expect(syntaxLanguageOf('terragrunt.hcl')).toBe('hcl');
    expect(syntaxLanguageOf('install.sh')).toBe('bash');
    expect(syntaxLanguageOf('bin/release', '#!/usr/bin/env bash')).toBe('bash');
    expect(syntaxLanguageOf('dist/app.min.js')).toBeUndefined();
    expect(syntaxLanguageOf('cmd/app/main.go')).toBe('go');
    expect(syntaxLanguageOf('src/lib.rs')).toBe('rust');
    expect(syntaxLanguageOf('src/main/java/App.java')).toBe('java');
    expect(syntaxLanguageOf('src/Shop/Cart.cs')).toBe('csharp');
    expect(syntaxLanguageOf('app/models/cart.rb')).toBe('ruby');
    expect(syntaxLanguageOf('Rakefile')).toBe('ruby');
    expect(syntaxLanguageOf('bin/console', '#!/usr/bin/env ruby')).toBe('ruby');
    expect(syntaxLanguageOf('src/cart.cpp')).toBe('cpp');
    expect(syntaxLanguageOf('include/cart.hpp')).toBe('cpp');
    expect(syntaxLanguageOf('src/cart.h')).toBe('cpp');
    expect(syntaxLanguageOf('scripts/Shop.psm1')).toBe('powershell');
    expect(syntaxLanguageOf('tools/build', '#!/usr/bin/env pwsh')).toBe('powershell');
    expect(syntaxLanguageOf('app/Main.kt')).toBeUndefined();
    expect(syntaxLanguageOf('src/cart.c')).toBe('cpp');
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

/** Lines joined into a file. */
const file = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('Go', () => {
  const cart = (signature: string, body: string, add: string) =>
    file(
      'package shop',
      '',
      '// Item is one line of a cart.',
      'type Item struct {',
      '\tName  string',
      '\tPrice int',
      '}',
      '',
      '// Total sums the prices.',
      `func Total(${signature}) int {`,
      '\tsum := 0',
      '\tfor _, item := range items {',
      `\t\tsum += ${body}`,
      '\t}',
      '\treturn sum',
      '}',
      '',
      'type Cart struct {',
      '\titems []Item',
      '}',
      '',
      'func (c *Cart) Add(item Item) {',
      `\t${add}`,
      '}',
      '',
      'func (c *Cart) total() int {',
      '\treturn len(c.items)',
      '}',
    );
  const main = (call: string) => file('package main', '', 'import (', '\t"fmt"', '', '\t"example.com/shop/internal/shop"', ')', '', 'func main() {', `\tfmt.Println(${call})`, '}');

  it('reads functions, methods by receiver, struct fields and exported names, and follows package imports', () => {
    const prepared = tourOf(
      { 'internal/shop/cart.go': cart('items []Item', 'item.Price', 'c.items = append(c.items, item)'), 'cmd/app/main.go': main('"start"') },
      { 'internal/shop/cart.go': cart('items []Item, discount int', 'item.Price - discount', 'c.items = append(c.items, item)\n\tc.total()'), 'cmd/app/main.go': main('shop.Total(nil, 0)') },
    );
    const total = symbolNamed(prepared, 'Total');
    expect(total).toMatchObject({ kind: 'function', change: 'declaration', exported: true, before: 'func Total(items []Item) int', after: 'func Total(items []Item, discount int) int' });
    expect(symbolNamed(prepared, 'Cart.Add')).toMatchObject({ kind: 'method', change: 'body', exported: true });
    const main_ = prepared.tour.hunks.find((h) => h.path === 'cmd/app/main.go')!;
    expect(usesOf(prepared, total)).toEqual([expect.objectContaining({ hunkId: main_.id, kinds: ['call'] })]);
    expect(usesOf(prepared, total)[0]!.doubtful).toBeUndefined();
  });

  it('follows a call through the receiver, and to another file of the same package without an import', () => {
    const helpers = (n: string) => file('package shop', '', 'func Discount(price int) int {', `\treturn price - ${n}`, '}');
    const prepared = tourOf(
      { 'shop/discount.go': helpers('1'), 'shop/cart.go': file('package shop', '', 'type Cart struct{ total int }', '', 'func (c *Cart) Count() int {', '\treturn 0', '}', '', 'func (c *Cart) Pay() int {', '\treturn c.total', '}') },
      { 'shop/discount.go': helpers('2'), 'shop/cart.go': file('package shop', '', 'type Cart struct{ total int }', '', 'func (c *Cart) Count() int {', '\treturn 1', '}', '', 'func (c *Cart) Pay() int {', '\treturn Discount(c.total) + c.Count()', '}') },
    );
    const discount = symbolNamed(prepared, 'Discount');
    expect(usesOf(prepared, discount)).toEqual([expect.objectContaining({ kinds: ['call'], by: symbolNamed(prepared, 'Cart.Pay').id })]);
    expect(usesOf(prepared, discount)[0]!.doubtful).toBeUndefined();
    expect(usesOf(prepared, symbolNamed(prepared, 'Cart.Count'))[0]).toMatchObject({ kinds: ['call'] });
  });

  it('does not take a parameter for a definition of the same name', () => {
    const prepared = tourOf(
      { 'shop/limit.go': file('package shop', '', 'var Limit = 10', '', 'func Check(Limit int) bool {', '\treturn true', '}') },
      { 'shop/limit.go': file('package shop', '', 'var Limit = 20', '', 'func Check(Limit int) bool {', '\treturn Limit > 0', '}') },
    );
    expect(symbolNamed(prepared, 'Limit')).toMatchObject({ kind: 'variable', change: 'body' });
    expect(prepared.tour.uses ?? []).toEqual([]);
  });
});

describe('Rust', () => {
  const cart = (signature: string, sum: string, check: string) =>
    file(
      '/// One line of a cart.',
      '#[derive(Debug, Clone)]',
      'pub struct Item {',
      '    pub price: u32,',
      '}',
      '',
      `pub fn total(${signature}) -> u32 {`,
      '    items.iter().map(|item| item.price).sum()',
      '}',
      '',
      'pub struct Cart {',
      '    items: Vec<Item>,',
      '}',
      '',
      'impl Cart {',
      '    pub fn sum(&self) -> u32 {',
      `        ${sum}`,
      '    }',
      '',
      '    fn check(&self) -> bool {',
      `        ${check}`,
      '    }',
      '}',
    );
  const checkout = (body: string) => file('use crate::cart::{total, Item};', '', 'pub fn pay(items: &[Item]) -> u32 {', `    ${body}`, '}');

  it('reads items, impl blocks and pub, keeps attributes with their item, and follows use paths', () => {
    const prepared = tourOf(
      { 'src/lib.rs': 'pub mod cart;\npub mod checkout;\n', 'src/cart.rs': cart('items: &[Item]', 'total(&self.items)', 'true'), 'src/checkout.rs': checkout('0') },
      { 'src/lib.rs': 'pub mod cart;\npub mod checkout;\n', 'src/cart.rs': cart('items: &[Item], discount: u32', 'total(&self.items, 0)', '!self.items.is_empty()'), 'src/checkout.rs': checkout('total(items, 0)') },
    );
    const total = symbolNamed(prepared, 'total');
    expect(total).toMatchObject({ kind: 'function', change: 'declaration', exported: true, before: 'pub fn total(items: &[Item]) -> u32', after: 'pub fn total(items: &[Item], discount: u32) -> u32' });
    expect(symbolNamed(prepared, 'Cart.sum')).toMatchObject({ kind: 'method', change: 'body', exported: true });
    expect(symbolNamed(prepared, 'Cart.check')).toMatchObject({ kind: 'method', change: 'body', exported: false });
    const checkoutHunk = prepared.tour.hunks.find((h) => h.path === 'src/checkout.rs')!;
    const use = usesOf(prepared, total).find((u) => u.hunkId === checkoutHunk.id);
    expect(use).toMatchObject({ kinds: ['call'] });
    expect(use!.doubtful).toBeUndefined();
    // Cart.sum calls total in the same file.
    expect(prepared.tour.uses).toContainEqual(expect.objectContaining({ symbol: total.id, by: symbolNamed(prepared, 'Cart.sum').id }));
  });

  it('follows self. to a method of the impl', () => {
    const shop = (len: string, total: string) => file('pub struct Cart {', '    items: Vec<u32>,', '}', '', 'impl Cart {', '    fn count(&self) -> usize {', `        ${len}`, '    }', '', '    pub fn total(&self) -> usize {', `        ${total}`, '    }', '}');
    const prepared = tourOf({ 'src/shop.rs': shop('self.items.len()', '0') }, { 'src/shop.rs': shop('self.items.len() + 1', 'self.count()') });
    expect(usesOf(prepared, symbolNamed(prepared, 'Cart.count'))).toEqual([expect.objectContaining({ kinds: ['call'], by: symbolNamed(prepared, 'Cart.total').id })]);
  });
});

describe('Java', () => {
  const prices = (rounding: string) =>
    file('package com.acme.shop;', '', '/** Price helpers. */', 'public final class Prices {', '    public static int round(int cents) {', `        return ${rounding};`, '    }', '', '    static int tax(int cents) {', `        return cents / 5 + ${rounding.length};`, '    }', '}');
  const controller = (body: string) =>
    file('package com.acme.web;', '', 'import com.acme.shop.Prices;', '', 'public class CheckoutController {', '    public int pay(int cents) {', `        ${body}`, '    }', '}');

  it('reads classes and members with their visibility, and follows imports and the package', () => {
    const prepared = tourOf(
      {
        'src/main/java/com/acme/shop/Prices.java': prices('cents'),
        'src/main/java/com/acme/shop/Cart.java': file('package com.acme.shop;', '', 'public class Cart {', '    public int total(int cents) {', '        return cents;', '    }', '}'),
        'src/main/java/com/acme/web/CheckoutController.java': controller('return cents;'),
      },
      {
        'src/main/java/com/acme/shop/Prices.java': prices('Math.round(cents / 100f) * 100'),
        'src/main/java/com/acme/shop/Cart.java': file('package com.acme.shop;', '', 'public class Cart {', '    public int total(int cents) {', '        return Prices.round(cents);', '    }', '}'),
        'src/main/java/com/acme/web/CheckoutController.java': controller('return Prices.round(cents);'),
      },
    );
    const round = symbolNamed(prepared, 'Prices.round');
    expect(round).toMatchObject({ kind: 'method', change: 'body', exported: true });
    expect(symbolNamed(prepared, 'Prices.tax')).toMatchObject({ kind: 'method', exported: false });
    const paths = usesOf(prepared, round).map((u) => prepared.tour.hunks.find((h) => h.id === u.hunkId)!.path).sort();
    expect(paths).toEqual(['src/main/java/com/acme/shop/Cart.java', 'src/main/java/com/acme/web/CheckoutController.java']);
    for (const use of usesOf(prepared, round)) expect(use.doubtful).toBeUndefined();
  });

  it('takes a bare name inside a class for its member, unless a local hides it', () => {
    const cart = (count: string, total: string, twice: string) =>
      file('package shop;', '', 'class Cart {', '    int itemCount() {', `        return ${count};`, '    }', '', '    int total() {', '        int itemCount = 2;', `        return ${total};`, '    }', '', '    int twice() {', `        return ${twice};`, '    }', '}');
    const box = (body: string) => file('package shop;', '', 'class Box extends Cart {', '    int size() {', `        return ${body};`, '    }', '}');
    const prepared = tourOf({ 'Cart.java': cart('1', 'itemCount', '0'), 'Box.java': box('0') }, { 'Cart.java': cart('2', 'itemCount + 1', 'itemCount() * 2'), 'Box.java': box('itemCount()') });
    const count = symbolNamed(prepared, 'Cart.itemCount');
    // `itemCount` in total() is its local. What a class inherits is not followed: the call in the subclass is a match by name.
    expect(usesOf(prepared, count).map((u) => [u.by, u.doubtful])).toEqual([
      [symbolNamed(prepared, 'Box.size').id, true],
      [symbolNamed(prepared, 'Cart.twice').id, undefined],
    ]);
  });
});

describe('C#', () => {
  const cart = (add: string, round: string) =>
    file(
      'namespace Acme.Shop;',
      '',
      'public class Cart',
      '{',
      '    private readonly List<decimal> prices = new();',
      '',
      `    public void Add(${add})`,
      '    {',
      '        prices.Add(price);',
      '    }',
      '',
      `    internal static decimal Round(decimal value) => ${round};`,
      '}',
    );
  const controller = (body: string) => file('using Acme.Shop;', '', 'namespace Acme.Web;', '', 'public class CheckoutController', '{', `    public decimal Pay(decimal amount) => ${body};`, '}');

  it('reads members with their visibility, and follows using directives', () => {
    const prepared = tourOf(
      { 'src/Shop/Cart.cs': cart('decimal price', 'value'), 'src/Web/CheckoutController.cs': controller('amount') },
      { 'src/Shop/Cart.cs': cart('decimal price, int quantity', 'Math.Round(value, 2)'), 'src/Web/CheckoutController.cs': controller('Cart.Round(amount)') },
    );
    expect(symbolNamed(prepared, 'Cart.Add')).toMatchObject({ kind: 'method', change: 'declaration', exported: true, before: 'public void Add(decimal price)', after: 'public void Add(decimal price, int quantity)' });
    const round = symbolNamed(prepared, 'Cart.Round');
    expect(round).toMatchObject({ kind: 'method', change: 'body', exported: false });
    expect(usesOf(prepared, round)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
    expect(usesOf(prepared, round)[0]!.doubtful).toBeUndefined();
  });

  it('reads records and properties, and follows a type to another namespace', () => {
    const item = (parameters: string, price: string) => file('namespace Acme.Shop.Items', '{', `    public record Item(${parameters})`, '    {', `        public decimal Price { get; init; } = ${price};`, '    }', '}');
    const page = (body: string) => file('using Acme.Shop.Items;', '', 'namespace Acme.Web', '{', '    public class Page', '    {', `        public object Show() => ${body};`, '    }', '}');
    const prepared = tourOf({ 'Items/Item.cs': item('string Name', '0'), 'Web/Page.cs': page('null') }, { 'Items/Item.cs': item('string Name, int Stock', '1'), 'Web/Page.cs': page('new Item("a", 1)') });
    const record = symbolNamed(prepared, 'Item');
    expect(record).toMatchObject({ kind: 'class', change: 'declaration', after: 'public record Item(string Name, int Stock)' });
    expect(symbolNamed(prepared, 'Item.Price')).toMatchObject({ kind: 'field', change: 'body' });
    expect(usesOf(prepared, record)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
    expect(usesOf(prepared, record)[0]!.doubtful).toBeUndefined();
  });
});

describe('Ruby', () => {
  const cart = (total: string, log: string) =>
    file('class Cart', '  attr_reader :items', '', '  def initialize', '    @items = []', '  end', '', `  def total${total}`, '    items.sum(&:price)', '  end', '', '  private', '', '  def log(message)', `    ${log}`, '  end', 'end');
  const pricing = (n: string) => file('module Pricing', '  def self.round(value)', `    value.round(${n})`, '  end', 'end');
  const checkout = (body: string) => file("require_relative '../models/pricing'", '', 'class Checkout', '  def call(amount)', `    ${body}`, '  end', 'end');

  it('reads classes, methods and private, and follows constants to their module', () => {
    const prepared = tourOf(
      { 'app/models/cart.rb': cart('', 'puts message'), 'app/models/pricing.rb': pricing('2'), 'app/services/checkout.rb': checkout('amount') },
      { 'app/models/cart.rb': cart('(discount = 0)', 'warn message'), 'app/models/pricing.rb': pricing('0'), 'app/services/checkout.rb': checkout('Pricing.round(amount)') },
    );
    expect(symbolNamed(prepared, 'Cart.total')).toMatchObject({ kind: 'method', change: 'declaration', exported: true, before: 'def total', after: 'def total(discount = 0)' });
    expect(symbolNamed(prepared, 'Cart.log')).toMatchObject({ kind: 'method', change: 'body', exported: false });
    const round = symbolNamed(prepared, 'Pricing.round');
    expect(usesOf(prepared, round)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
    expect(usesOf(prepared, round)[0]!.doubtful).toBeUndefined();
  });

  it('takes a bare name for a method of the class, unless it is a local variable', () => {
    const shop = (count: string, body: string[]) => file('class Shop', '  def count', `    ${count}`, '  end', '', '  def report', ...body.map((l) => `    ${l}`), '  end', 'end');
    const local = tourOf({ 'shop.rb': shop('1', ['count = 2', 'count']) }, { 'shop.rb': shop('3', ['count = 2', 'count']) });
    expect(local.tour.uses ?? []).toEqual([]);
    const call = tourOf({ 'shop.rb': shop('1', ['0']) }, { 'shop.rb': shop('3', ['count + 1']) });
    expect(usesOf(call, symbolNamed(call, 'Shop.count'))).toEqual([expect.objectContaining({ kinds: ['call'] })]);
  });
});

describe('C++', () => {
  const header = (signature: string) =>
    file('#pragma once', '#include <vector>', '', 'namespace shop {', '', 'int round_price(int cents);', '', 'class Cart {', ' public:', `  int total(${signature}) const;`, '', ' private:', '  int count() const;', '  std::vector<int> prices_;', '};', '', '}  // namespace shop');
  const source = (signature: string, body: string) =>
    file('#include "cart.h"', '', 'namespace shop {', '', 'int round_price(int cents) {', `  return ${body};`, '}', '', `int Cart::total(${signature}) const {`, '  int sum = 0;', '  for (int price : prices_) sum += round_price(price);', '  return sum;', '}', '', '}  // namespace shop');
  const main = (body: string) => file('#include "cart.h"', '', 'int main() {', `  return ${body};`, '}');

  it('reads declarations in headers and definitions out of line, with access, and follows includes', () => {
    const prepared = tourOf(
      { 'src/cart.h': header(''), 'src/cart.cpp': source('', 'cents'), 'src/main.cpp': main('0') },
      { 'src/cart.h': header('int discount'), 'src/cart.cpp': source('int discount', 'cents / 100 * 100'), 'src/main.cpp': main('shop::round_price(5)') },
    );
    const totals = prepared.tour.symbols!.filter((s) => s.qname.endsWith('Cart.total'));
    expect(totals.map((s) => [s.kind, s.change, s.exported])).toEqual([['method', 'declaration', true], ['method', 'declaration', true]]);
    const round = prepared.tour.symbols!.find((s) => s.name === 'round_price' && s.change === 'body')!;
    const paths = usesOf(prepared, round).map((u) => prepared.tour.hunks.find((h) => h.id === u.hunkId)!.path);
    expect(paths).toContain('src/main.cpp');
    for (const use of usesOf(prepared, round)) expect(use.doubtful).toBeUndefined();
  });

  it('reads past macros that stand for keywords and attributes', () => {
    const header = (value: string) =>
      file('#pragma once', '', 'FMT_BEGIN_NAMESPACE', '', 'FMT_CONSTEXPR inline int limit() {', `  return ${value};`, '}', '', 'class Store {', ' public:', '  const Item& First() const LIFETIMEBOUND { return items_[0]; }', '  void Add(Item item) EXCLUSIVE_LOCKS_REQUIRED(mutex_);', '};', '', 'FMT_END_NAMESPACE');
    const prepared = tourOf({ 'include/store.h': header('1') }, { 'include/store.h': header('2') });
    expect(symbolNamed(prepared, 'limit')).toMatchObject({ kind: 'function', change: 'body', after: 'FMT_CONSTEXPR inline int limit()' });
    expect(prepared.tour.hunks[0]!.uncertain).toBeFalsy();
    const unchanged = analyseFiles(engine, parseUnifiedDiff(diffOf({ 'include/store.h': header('1') }, { 'include/store.h': header('2') })), new Map([['include/store.h', { base: header('1'), head: header('2') }]]));
    expect(unchanged.get('include/store.h')!.head!.definitions.map((d) => d.qname)).toEqual(['limit', 'Store', 'Store.First', 'Store.Add']);
  });

  it('reads C files with the same grammar', () => {
    const list = (body: string) => file('#include "list.h"', '', 'size_t listLength(const list *l) {', `  return ${body};`, '}');
    const main = (body: string) => file('#include "list.h"', '', 'int main(void) {', `  ${body}`, '  return 0;', '}');
    const header = file('#ifndef LIST_H', '#define LIST_H', '', '#include <stddef.h>', '', 'typedef struct list {', '  size_t len;', '} list;', '', 'size_t listLength(const list *l);', '', '#endif');
    const prepared = tourOf({ 'src/list.h': header, 'src/list.c': list('l->len'), 'src/main.c': main('puts("hi");') }, { 'src/list.h': header, 'src/list.c': list('l ? l->len : 0'), 'src/main.c': main('listLength(NULL);') });
    const length = symbolNamed(prepared, 'listLength');
    expect(length).toMatchObject({ kind: 'function', change: 'body', exported: true });
    expect(usesOf(prepared, length)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
    expect(usesOf(prepared, length)[0]!.doubtful).toBeUndefined();
  });

  it('reads macros, and leaves an Objective-C header to be read line by line', () => {
    const prepared = tourOf({ 'src/limits.h': '#define MAX_ITEMS 10\n\nint limit();\n' }, { 'src/limits.h': '#define MAX_ITEMS 20\n\nint limit();\n' });
    expect(symbolNamed(prepared, 'MAX_ITEMS')).toMatchObject({ kind: 'macro', change: 'body', exported: true });
    const objc = '#import <Foundation/Foundation.h>\n\n@interface Cart : NSObject\n@property int total;\n@end\n';
    const diff = diffOf({ 'Cart.h': objc }, { 'Cart.h': objc.replace('int total', 'NSInteger total') });
    expect(analyseFiles(engine, parseUnifiedDiff(diff), new Map([['Cart.h', { base: objc, head: objc.replace('int total', 'NSInteger total') }]])).size).toBe(0);
  });
});

describe('PowerShell', () => {
  const module = (param: string, write: string) =>
    file('function Get-Total {', `    param(${param})`, '    ($Prices | Measure-Object -Sum).Sum', '}', '', 'function Write-Receipt {', '    param($Total)', `    ${write}`, '}', '', 'Export-ModuleMember -Function Get-Total');
  const script = (line: string) => file('Import-Module "$PSScriptRoot/Shop.psm1"', '', '$prices = @(1, 2)', line);

  it('reads functions and their parameters, honours Export-ModuleMember, and follows calls in any case', () => {
    const prepared = tourOf(
      { 'scripts/Shop.psm1': module('[int[]]$Prices', 'Write-Host "Total: $Total"'), 'scripts/checkout.ps1': script("Write-Host 'start'") },
      { 'scripts/Shop.psm1': module('[int[]]$Prices, [int]$Discount', 'Write-Output "Total: $Total"'), 'scripts/checkout.ps1': script('get-total -Prices $prices') },
    );
    const total = symbolNamed(prepared, 'Get-Total');
    expect(total).toMatchObject({ kind: 'function', change: 'declaration', exported: true });
    expect(total.after).toContain('[int]$Discount');
    expect(symbolNamed(prepared, 'Write-Receipt')).toMatchObject({ change: 'body', exported: false });
    expect(usesOf(prepared, total)).toEqual([expect.objectContaining({ kinds: ['call'] })]);
    expect(usesOf(prepared, total)[0]!.doubtful).toBeUndefined();
  });
});

describe('YAML', () => {
  it('names keys by their path, and each Kubernetes object by its kind and name', () => {
    const base = 'kind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 2\n---\nkind: Service\nmetadata:\n  name: web\nspec:\n  port: 80\n';
    const head = 'kind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 3\n---\nkind: Service\nmetadata:\n  name: web\nspec:\n  port: 8080\n';
    const prepared = tourOf({ 'deploy/web.yaml': base }, { 'deploy/web.yaml': head });
    expect(prepared.tour.symbols!.map((s) => `${s.kind} ${s.qname}:${s.change}`)).toEqual(['key Deployment/web spec.replicas:body', 'key Service/web spec.port:body']);
  });

  it('reads a Helm template line by line, and a template inside a block of text as YAML', () => {
    const template = (n: number) => `{{- if .Values.enabled }}\napiVersion: v1\nkind: ConfigMap\ndata:\n  size: "${n}"\n{{- end }}\n`;
    const values = (n: number) => `size: ${n}\nnotes: |\n  {{ .Release.Name }} is ready\n`;
    const prepared = tourOf({ 'chart/templates/config.yaml': template(1), 'chart/values.yaml': values(1) }, { 'chart/templates/config.yaml': template(2), 'chart/values.yaml': values(2) });
    const file = (path: string) => prepared.tour.files.find((f) => f.path === path)!;
    expect(file('chart/templates/config.yaml').syntax).toBeUndefined();
    expect(file('chart/values.yaml').syntax).toBe('yaml');
    expect(prepared.tour.symbols!.map((s) => s.qname)).toEqual(['size']);
    expect(prepared.tour.hunks.some((h) => h.uncertain)).toBe(false);
  });
});

describe('TOML', () => {
  it('reads tables and the keys in them', () => {
    const base = 'name = "shop"\n\n[package]\nversion = "1.0.0"\nedition = "2021"\n\n[dependencies]\nserde = "1"\n';
    const head = 'name = "shop"\n\n[package]\nversion = "1.1.0"\nedition = "2021"\n\n[dependencies]\nserde = "1"\ntokio = { version = "1", features = ["full"] }\n';
    const prepared = tourOf({ 'Cargo.toml': base }, { 'Cargo.toml': head });
    expect(prepared.tour.symbols!.map((s) => `${s.qname}:${s.change}`)).toEqual(['package.version:body', 'dependencies.tokio:added']);
  });
});

describe('Terraform', () => {
  const base = {
    'main.tf': 'module "storage" {\n  source = "./modules/storage"\n}\n',
    'variables.tf': 'variable "bucket_name" {\n  type = string\n}\n',
    'outputs.tf': 'output "name" {\n  value = var.bucket_name\n}\n',
    'modules/storage/main.tf': 'resource "aws_s3_bucket" "this" {\n  bucket = "logs"\n}\n',
    'modules/storage/outputs.tf': 'output "id" {\n  value = aws_s3_bucket.this.id\n}\n',
  };
  const head = {
    'main.tf': 'module "storage" {\n  source      = "./modules/storage"\n  bucket_name = var.bucket_name\n}\n',
    'variables.tf': 'variable "bucket_name" {\n  type    = string\n  default = "logs"\n}\n',
    'outputs.tf': 'output "name" {\n  value = var.bucket_name\n}\n\noutput "arn" {\n  value = module.storage.arn\n}\n',
    'modules/storage/main.tf': 'resource "aws_s3_bucket" "this" {\n  bucket = var.bucket_name\n}\n',
    'modules/storage/variables.tf': 'variable "bucket_name" {\n  type = string\n}\n',
    'modules/storage/outputs.tf': 'output "id" {\n  value = aws_s3_bucket.this.id\n}\n\noutput "arn" {\n  value = aws_s3_bucket.this.arn\n}\n',
  };

  it('reads variables, outputs, modules and resources', () => {
    const prepared = tourOf(base, head);
    const where = (s: TourSymbol) => prepared.tour.files.find((f) => f.id === s.fileId)!.path;
    expect(prepared.tour.symbols!.map((s) => `${s.kind} ${s.qname} ${where(s)}:${s.change}`).sort()).toEqual([
      'module module.storage main.tf:body',
      'output output.arn modules/storage/outputs.tf:added',
      'output output.arn outputs.tf:added',
      'resource aws_s3_bucket.this modules/storage/main.tf:body',
      'variable var.bucket_name modules/storage/variables.tf:added',
      'variable var.bucket_name variables.tf:body',
    ]);
  });

  it('links names within a folder, and through a module to the folder its source names', () => {
    const prepared = tourOf(base, head);
    const named = (qname: string, path: string) => prepared.tour.symbols!.find((s) => s.qname === qname && prepared.tour.files.find((f) => f.id === s.fileId)!.path === path)!;
    const usedFrom = (symbol: TourSymbol) => usesOf(prepared, symbol).map((u) => `${prepared.tour.files.find((f) => f.id === prepared.tour.hunks.find((h) => h.id === u.hunkId)!.fileId)!.path}${u.doubtful ? ' doubtful' : ''}`).sort();
    // The module's argument sets the child's variable; its value reads the root's own.
    expect(usedFrom(named('var.bucket_name', 'variables.tf'))).toEqual(['main.tf']);
    expect(usedFrom(named('var.bucket_name', 'modules/storage/variables.tf'))).toEqual(['main.tf', 'modules/storage/main.tf']);
    // module.storage.arn reads the child's output.
    expect(usedFrom(named('output.arn', 'modules/storage/outputs.tf'))).toEqual(['outputs.tf']);
    expect(usedFrom(named('output.arn', 'outputs.tf'))).toEqual([]);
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
