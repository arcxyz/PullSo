// The HTML that the server renders: valid markup, escaped text, and the parts the browser
// script relies on (declarative shadow DOM for diffs, notes in slots, live-update URL).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HtmlValidate } from 'html-validate';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTour, TourStore, UI_STRINGS } from '../../plugin/src/core/index.ts';
import { schemaReports } from '../../plugin/src/core/schema/index.ts';
import { createApp } from '../../plugin/src/server/index.ts';
import { demoTour, narrateFirstChapter } from '../fixtures/demo-tour.ts';
import { ciHeadFile, ciTour } from '../fixtures/ci-tour.ts';
import { docsFileBytes, docsHeadFile, docsTour } from '../fixtures/docs-tour.ts';
import { DRIZZLE_MIGRATION, drizzleTour } from '../fixtures/drizzle-tour.ts';
import { schemaTour } from '../fixtures/schema-tour.ts';
import { codeLines, diffOf, fakePr } from '../helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'pullso-pages-'));
const store = new TourStore(join(dir, 'tours.db'));
const prepared = demoTour();
store.save(prepared);
const { tour } = prepared;
narrateFirstChapter(store, tour);
const app = createApp({ store });
const pr = '/acme/shop/pull/7';
const get = async (path: string) => (await app.request(path)).text();
// A second PR with rendered Markdown, images and a package card.
const docs = docsTour();
store.save(docs);
const docsApp = createApp({ store, headFile: docsHeadFile, fileBytes: docsFileBytes });
// A third with a Prisma schema and its migration, a fourth with Drizzle tables and theirs.
const schema = await schemaTour();
store.save(schema);
const drizzle = await drizzleTour();
store.save(drizzle);
// And a fifth adds a Laravel migration, read from its statements alone.
const laravelPrepared = buildTour({
  pr: fakePr({ number: 54, url: 'https://github.com/acme/shop/pull/54', title: 'Add phone numbers' }),
  diff: diffOf(
    {},
    {
      'database/migrations/2026_12_01_add_phone.php': `<?php

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->string('phone', 20);
            $table->dropColumn('fax');
        });
        DB::statement('CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch()');
    }
};
`,
    },
  ),
  source: 'api',
});
laravelPrepared.tour.schemas = await schemaReports(laravelPrepared.tour, laravelPrepared.lines, async () => undefined);
store.save(laravelPrepared);
// A third that changes what CI and agents may do.
const ci = await ciTour();
store.save(ci);
const ciApp = createApp({ store, headFile: ciHeadFile });

afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const validator = new HtmlValidate({
  extends: ['html-validate:recommended'],
  rules: {
    // Formatting is not what these tests are about.
    'doctype-style': 'off',
    'void-style': 'off',
    'no-trailing-whitespace': 'off',
    // The attention budget bar sizes its parts inline.
    'no-inline-style': ['error', { allowedProperties: ['width', 'left', 'top'] }],
  },
});

/** Empties every shadow root's template, nested ones included (a rendered document holds code diffs). */
function withoutShadowRoots(markup: string): string {
  let out = '';
  let depth = 0;
  for (const part of markup.split(/(<template shadowrootmode="open">|<\/template>)/)) {
    if (part === '<template shadowrootmode="open">') {
      if (depth++ === 0) out += part;
    } else if (part === '</template>' && depth > 0) {
      if (--depth === 0) out += part;
    } else if (depth === 0) out += part;
  }
  return out;
}

/**
 * Validates our markup. A shadow root holds @pierre/diffs' markup or a rendered document
 * (tested in prose.test.ts), so it is left out.
 */
async function validate(markup: string) {
  const ours = withoutShadowRoots(markup);
  const report = await validator.validateString(ours);
  return report.results.flatMap((result) => result.messages.map((m) => `${m.ruleId} at ${m.line}:${m.column}: ${m.message}`));
}

describe('markup', () => {
  const pages = ['/', pr, ...tour.chapters.map((c) => `${pr}/${c.id}`), `${pr}/C3?open=F3`, `${pr}/summary`, `${pr}/files?q=cart`, '/acme/shop/pull/99'];
  it.each(pages)('%s is valid HTML', async (path) => {
    expect(await validate(await get(path))).toEqual([]);
  });

  const docsPr = '/acme/shop/pull/8';
  const folded = docs.tour.chapters.filter((c) => c.kind === 'noise').map((c) => {
    const files = [...new Set(c.hunkIds.map((id) => docs.tour.hunks.find((h) => h.id === id)!.fileId))];
    return `${docsPr}/${c.id}?open=${files.join(',')}`;
  });
  const docsPages = [docsPr, ...docs.tour.chapters.map((c) => `${docsPr}/${c.id}`), ...folded];
  it.each(docsPages)('%s, with documents, images and packages, is valid HTML', async (path) => {
    expect(await validate(await (await docsApp.request(path)).text())).toEqual([]);
  });
});

describe('the data model', () => {
  const schemaPr = '/acme/shop/pull/52';
  const chapter = schema.tour.chapters.find((c) => c.hunkIds.some((id) => schema.tour.hunks.find((h) => h.id === id)!.path === 'prisma/schema.prisma'))!;
  const file = schema.tour.files.find((f) => f.path === 'prisma/schema.prisma')!;

  it.each([schemaPr, ...schema.tour.chapters.map((c) => `${schemaPr}/${c.id}`)])('%s is valid HTML', async (path) => {
    expect(await validate(await get(path))).toEqual([]);
  });

  it('shows above the schema the tables and enums the PR touches, with what puts stored rows at risk', async () => {
    const page = await get(`${schemaPr}/${chapter.id}`);
    const card = page.slice(page.indexOf('<div class="deps schema">'), page.indexOf('</div>\n    \n', page.indexOf('<div class="deps schema">')));
    expect(card).toContain('1 new table · 2 tables changed · 1 enum changed');
    expect(card).toContain('6 changes need a careful look for the rows already stored');
    expect(card).toContain('Migration added: <code>20261201000000_coupons/migration.sql</code>');
    expect(card).toMatch(/<code>Order<\/code> <span class="deps-kind">table changed/);
    expect(card).toMatch(/<code class="deps-name">legacyId<\/code>\s*<code class="deps-versions">Int\?<\/code>\s*<span class="deps-kind">removed<\/span>\s*<span class="tag tag-warn">drops stored data<\/span>/);
    expect(card).toMatch(/<code class="deps-name">coupons<\/code>\s*<code class="deps-versions">→ Coupon\[\]<\/code>/);
    expect(card).toContain('4 fields unchanged');
    expect(card).toContain('<span class="tag tag-warn">value may be in use</span>');
  });

  it('lists each schema file in the overview, linked to its card', async () => {
    const page = await get(schemaPr);
    expect(page).toContain(`<a href="${schemaPr}/${chapter.id}#file-${file.id}"><code>prisma/schema.prisma</code></a>`);
    expect(page).toContain('<h2>Data model</h2>');
  });

  const drizzlePr = '/acme/shop/pull/53';
  const drizzleChapter = drizzle.tour.chapters.find((c) => c.hunkIds.some((id) => drizzle.tour.hunks.find((h) => h.id === id)!.path === DRIZZLE_MIGRATION))!;
  const laravelPr = '/acme/shop/pull/54';

  it.each([drizzlePr, `${drizzlePr}/${drizzleChapter.id}`, laravelPr, `${laravelPr}/C1`])('%s is valid HTML', async (path) => {
    expect(await validate(await get(path))).toEqual([]);
  });

  /** The data model card of a page. */
  const cardOf = (page: string) => page.slice(page.indexOf('<div class="deps schema">'), page.indexOf('</div>\n    \n', page.indexOf('<div class="deps schema">')));

  it('shows above a Drizzle migration what its snapshots say changed', async () => {
    const card = cardOf(await get(`${drizzlePr}/${drizzleChapter.id}`));
    expect(card).toContain('<span class="muted">0003_teams.sql</span>');
    expect(card).toContain('1 new table · 1 table changed · 1 enum changed');
    expect(card).toContain('Compared from Drizzle’s snapshots before and after the migration <code>0003_teams.sql</code>');
    expect(card).toMatch(/<code class="deps-name">team_id<\/code>\s*<code class="deps-versions">→ teams\(id\)<\/code>\s*<span class="deps-kind">relation · new<\/span>/);
    expect(card).toMatch(/<code class="deps-versions">UNIQUE users_email_unique \(email\)<\/code>\s*<span class="deps-kind">index · new<\/span>\s*<span class="tag tag-warn">new unique rule<\/span>/);
  });

  it('says when a migration was read from its statements alone, and what it did not read', async () => {
    const page = await get(`${laravelPr}/C1`);
    const card = cardOf(page);
    expect(card).toContain('Read from the migration’s statements alone: PullSo takes every table it does not create to hold rows already.');
    expect(card).toMatch(/<code class="deps-name">phone<\/code>\s*<code class="deps-versions">string\(&#39;phone&#39;, 20\)<\/code>\s*<span class="deps-kind">new<\/span>\s*<span class="tag tag-warn">required, no default<\/span>/);
    expect(page).toContain('Not read by PullSo: <code>CREATE TRIGGER users_touch BEFORE UPDATE</code>');
    expect(card).not.toContain('fields unchanged');
  });
});

describe('chapter pages', () => {
  const c1 = tour.chapters[0]!;

  it('renders each hunk as a diff in a declarative shadow root, with test notes slotted into it', async () => {
    const page = await get(`${pr}/${c1.id}`);
    for (const hunk of c1.hunkIds) {
      expect(page).toMatch(new RegExp(`<diffs-container id="diff-${hunk}-[\\w-]+"><template shadowrootmode="open">`));
    }
    const notes = [...page.matchAll(/<div class="diff-note" slot="(annotation-(?:additions|deletions)-\d+)"/g)].map((m) => m[1]);
    expect(notes).toHaveLength(2);
    for (const slot of notes) expect(page).toContain(`name="${slot}"`);
  });

  it('hides comment-only lines when the reader asks to', async () => {
    const lines = (page: string) => (page.match(/data-line="/g) ?? []).length;
    const shown = await get(`${pr}/${c1.id}`);
    store.setSetting('prefs.hideComments', '1');
    try {
      const hidden = await get(`${pr}/${c1.id}`);
      expect(hidden).toContain('3 comment lines hidden');
      expect(lines(hidden)).toBe(lines(shown) - 3);
    } finally {
      store.setSetting('prefs.hideComments', '0');
    }
  });

  it('puts tests before code when the reader asks to', async () => {
    const order = (page: string) => [...page.matchAll(/<h2 class="part-head">\s*(\w+)/g)].map((m) => m[1]);
    expect(order(await get(`${pr}/${c1.id}`))).toEqual(['Code', 'Tests']);
    store.setSetting('prefs.testsFirst', '1');
    try {
      expect(order(await get(`${pr}/${c1.id}`))).toEqual(['Tests', 'Code']);
    } finally {
      store.setSetting('prefs.testsFirst', '0');
    }
  });

  it('keeps a folded file closed until the reader opens it', async () => {
    const folded = tour.chapters.find((c) => c.kind === 'noise')!;
    const file = tour.files.find((f) => f.path === 'package-lock.json')!;
    const closed = await get(`${pr}/${folded.id}`);
    expect(closed).not.toContain('<diffs-container');
    expect(closed).toContain(`href="${pr}/${folded.id}?open=${file.id}#file-${file.id}"`);
    expect(await get(`${pr}/${folded.id}?open=${file.id}`)).toContain('<diffs-container');
  });

  it('marks the chapter being read in the chapter list', async () => {
    expect(await get(`${pr}/${c1.id}`)).toMatch(new RegExp(`<a class="item active" href="${pr}/${c1.id}" aria-current="page">`));
  });
});

describe('finding your way', () => {
  const [c1, c2] = tour.chapters;

  it('keeps the position, the way on and "Mark reviewed" in a bar above the chapter', async () => {
    const page = await get(`${pr}/${c1!.id}`);
    const bar = /<div class="chapter-bar">([\s\S]*?)<header>/.exec(page)?.[1] ?? '';
    expect(bar).toContain('Chapter 1 of 2');
    expect(bar).toContain('0 of 2 files seen');
    expect(bar).toContain(`href="${pr}" rel="prev"`);
    expect(bar).toContain(`href="${pr}/${c2!.id}" rel="next"`);
    expect(bar).toMatch(new RegExp(`<form method="post" action="${pr}/${c1!.id}/reviewed">[\\s\\S]*id="reviewed-next"`));
    expect(page).toContain(`data-unreviewed="${pr}/${c2!.id}"`);
  });

  it('offers "Seen" on every file of a chapter, as a form that works without JavaScript', async () => {
    const page = await get(`${pr}/${c1!.id}`);
    for (const fileId of new Set(c1!.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!.fileId))) {
      expect(page).toMatch(
        new RegExp(`<form method="post" action="${pr}/${c1!.id}/seen"[^>]*>\\s*<input type="hidden" name="file" value="${fileId}" />`),
      );
    }
  });

  it('lists the chapters to read carefully on the overview', async () => {
    const page = await get(pr);
    expect(page).toMatch(/<h2>Read these carefully<\/h2>\s*<ol class="chapter-list">[\s\S]*?Discounts come off before tax/);
  });

  it('ends with a summary: what is left, what to look at, and the way to GitHub', async () => {
    const page = await get(`${pr}/summary`);
    expect(page).toContain('<title>Review summary · Add discounts · PullSo</title>'.replace('Add discounts', tour.pr.title));
    expect(page).toContain('You reviewed 0 of 2 chapters.');
    expect(page).toContain('Check that <code>discounted()</code> clamps at zero after rounding.');
    expect(page).toContain(`<a class="button primary" href="${tour.pr.url}/files" target="_blank" rel="noopener">Leave your review on GitHub</a>`);
  });

  it('offers a note on every hunk, as a form inside a details element', async () => {
    const page = await get(`${pr}/${c1!.id}`);
    for (const hunk of c1!.hunkIds) {
      expect(page).toMatch(
        new RegExp(`<details class="note-editor" id="note-editor-${hunk}-new">\\s*<summary>Add a note</summary>\\s*<form method="post" action="${pr}/${c1!.id}/note"[^>]*>\\s*<input type="hidden" name="hunk" value="${hunk}" />`),
      );
    }
  });

  it('tells which files new commits changed after the reader had seen them', async () => {
    const files = (b: string) => ({ 'src/a.ts': `${codeLines('a', 20)}export const added = 1;\n`, 'src/b.ts': `${codeLines('b', 20)}${b}` });
    const base = { 'src/a.ts': codeLines('a', 20), 'src/b.ts': codeLines('b', 20) };
    const build = (sha: string, b: string) => buildTour({ pr: fakePr({ number: 14, headSha: sha.repeat(40) }), diff: diffOf(base, files(b)), source: 'api' });
    const first = build('1', 'export const b = 1;\n');
    store.save(first);
    store.markHunks(first.tour, first.tour.hunks.map((h) => h.id), true);
    const second = build('2', 'export const b = 2;\n');
    store.save(second);
    const overview = await get('/acme/shop/pull/14');
    expect(overview).toMatch(/New commits changed 1 file you had already seen\.[\s\S]*?<code>src\/b\.ts<\/code>/);
    expect(overview).toContain('aria-label="Changed since you reviewed it"');
    const chapter = second.tour.chapters.find((c) => c.hunkIds.some((id) => second.tour.hunks.find((h) => h.id === id)!.path === 'src/b.ts'))!;
    const page = await get(`/acme/shop/pull/14/${chapter.id}`);
    expect(page).toMatch(/<span class="path">src\/b\.ts<\/span>\s*<span class="tag tag-changed">Changed since you saw it<\/span>/);
    expect(await validate(page)).toEqual([]);
  });

  it('marks the explanations that are new since the previous tour of the PR', async () => {
    const built = buildTour({
      pr: fakePr({ number: 15, headSha: '3'.repeat(40) }),
      diff: diffOf({ 'src/a.ts': codeLines('a', 20) }, { 'src/a.ts': `${codeLines('a', 20)}export const added = 1;\n` }),
      source: 'api',
    });
    const chapter = built.tour.chapters[0]!;
    const hunk = chapter.hunkIds[0]!;
    built.tour.previous = { id: 'acme/shop/15/222222222222', headSha: '2'.repeat(40) };
    built.tour.narrations[chapter.id] = {
      title: 'Export a new constant',
      summary: 'Callers can read `added`.',
      points: [
        { text: 'The module exports `added`.', cites: [hunk] },
        { text: 'Nothing reads it yet.', cites: [hunk] },
      ],
      reviewFocus: [],
      attention: 'normal',
      narratedAt: new Date().toISOString(),
      news: { points: [1], reviewFocus: [], tests: [] },
    };
    store.save(built);
    const overview = await get('/acme/shop/pull/15');
    expect(overview).toMatch(/Since the previous tour, at commit <code>2222222<\/code>, Claude wrote new explanations for 1 chapter\./);
    expect(overview).toContain('Updated since 2222222');
    const page = await get(`/acme/shop/pull/15/${chapter.id}`);
    expect(page).toContain('<span class="news">Updated since 2222222</span>');
    // Only the reworded point carries the mark.
    expect(page.match(/class="news-badge"/g)).toHaveLength(1);
    expect(page).toMatch(/<span class="news-badge" title="New or reworded since commit 2222222">Updated<\/span> Nothing reads it yet\./);
    expect(await validate(page)).toEqual([]);
    expect(await validate(overview)).toEqual([]);
  });

  it('links the parts of a file split across chapters', async () => {
    const split = buildTour({ pr: fakePr({ number: 13 }), diff: diffOf({}, { 'src/big/module.ts': codeLines('big', 1000) }), source: 'api' });
    store.save(split);
    const parts = split.tour.chapters.filter((c) => c.kind !== 'noise');
    expect(parts.length).toBeGreaterThan(1);
    const file = split.tour.files[0]!;
    const first = await get(`/acme/shop/pull/13/${parts[0]!.id}`);
    expect(first).toContain(`<a class="file-part" href="/acme/shop/pull/13/${parts[1]!.id}#file-${file.id}">This file continues in ${parts[1]!.id}`);
    expect(first).toMatch(/<h1>module\.ts, part 1 of \d+<\/h1>\s*<p class="where">src\/big<\/p>/);
    const second = await get(`/acme/shop/pull/13/${parts[1]!.id}`);
    expect(second).toContain(`<a class="file-part" href="/acme/shop/pull/13/${parts[0]!.id}#file-${file.id}"><span aria-hidden="true">← </span>The part before is in ${parts[0]!.id}`);
    expect(await validate(second)).toEqual([]);
  });
});

describe('every page', () => {
  it.each(['/', pr, `${pr}/${tour.chapters[0]!.id}`, '/acme/shop/pull/99'])('%s starts with a link that skips to its content', async (path) => {
    const page = await get(path);
    expect(page).toMatch(/<body[^>]*>\s*<a class="skip" href="#content">Skip to content<\/a>/);
    expect(page).toMatch(/<main[^>]* id="content"/);
  });
});

describe('accessible names', () => {
  it('names the tab after the chapter, so open tabs can be told apart', async () => {
    const c1 = tour.chapters[0]!;
    expect(await get(`${pr}/${c1.id}`)).toContain(`<title>Discounts come off before tax · ${c1.id} · PullSo</title>`);
  });

  it("gives each chapter's attention and size in words, not only as a shape and a number", async () => {
    const page = await get(pr);
    const c1 = tour.chapters[0]!;
    const attention = tour.narrations[c1.id]?.attention ?? store.get(tour.id)!.narrations[c1.id]!.attention;
    expect(page).toContain(`<span class="sr-only">${UI_STRINGS[`attention.${attention}`]}, ${c1.lines} lines</span>`);
  });

  it("shows the narrator's concern about a test under the test's line", async () => {
    const page = await get(`${pr}/${tour.chapters[0]!.id}`);
    expect(page).toMatch(/<div class="diff-note" slot="annotation-[^"]+" id="note-T\d+">[\s\S]*?<span class="concern-label">Concern<\/span> <span>Its expected total changed/);
  });

  it('folds how a point works under it', async () => {
    const page = await get(`${pr}/${tour.chapters[0]!.id}`);
    expect(page).toMatch(/<details class="detail"><summary>How it works<\/summary><p>Only <code>TAX<\/code> changes; every total that adds tax reads it\.<\/p><\/details>/);
  });

  it("lists the chapter's tests in one table, with what each verifies and the narrator's concern", async () => {
    const page = await get(`${pr}/${tour.chapters[0]!.id}`);
    const table = page.match(/<table class="test-table">[\s\S]*?<\/table>/)?.[0] ?? '';
    expect(table).toMatch(/<th scope="col">Test<\/th><th scope="col">What it verifies<\/th>/);
    const rows = [...table.matchAll(/<tr class="test" id="test-(T\d+)">/g)].map((m) => m[1]);
    expect(rows).toHaveLength(2);
    // The changed test carries a concern, so it comes first.
    expect(table).toMatch(/<tr class="test" id="test-T\d+">\s*<th scope="row">[\s\S]*?status-changed[\s\S]*?<span class="concern-label">Concern<\/span> Its expected total changed/);
    expect(table.indexOf('status-changed')).toBeLessThan(table.indexOf('status-added'));
  });

  it('tells how to start a tour for a PR that has none, with the command ready to copy', async () => {
    const page = await get('/acme/shop/pull/99');
    expect(page).toContain('<code>/pullso:tour https://github.com/acme/shop/pull/99</code>');
    expect(page).toContain('<a href="/">All tours</a>');
  });
});

describe('what CI and agents can do', () => {
  const ciPr = `/acme/shop/pull/${ci.tour.pr.number}`;
  const chapter = ci.tour.chapters[0]!;

  it('puts a card above each workflow and agent file, with the changes to look at first', async () => {
    const page = await (await ciApp.request(`${ciPr}/${chapter.id}`)).text();
    expect(await validate(page)).toEqual([]);
    expect(page).toContain('<strong>What this workflow can do</strong> <span class="muted">preview.yml</span>');
    expect(page).toContain('<strong>What Claude Code may do in this repository</strong>');
    expect(page).toMatch(/9 changes to look at carefully/);
    expect(page).toMatch(
      /<span class="caps-aspect">Runs on<\/span>\s*<code class="deps-name">pull_request_target<\/code>\s*<span class="deps-versions">opened, synchronize<\/span>\s*<span class="deps-kind">new<\/span>\s*<span class="tag tag-warn">Runs with the repository&#39;s secrets/,
    );
    expect(page).toMatch(/<span class="caps-aspect">Denied<\/span>\s*<code class="deps-name">Bash\(git push:\*\)<\/code>\s*<span class="deps-kind">removed<\/span>/);
    // `*` reads as a word.
    expect(page).toMatch(/<span class="caps-aspect">MCP server<\/span>\s*<span class="deps-name">every server in \.mcp\.json<\/span>/);
  });

  it('lists each file on the overview with how many changes to look at', async () => {
    const page = await (await ciApp.request(ciPr)).text();
    expect(await validate(page)).toEqual([]);
    expect(page).toMatch(/<h2>CI and agents<\/h2>[\s\S]*?<code>\.github\/workflows\/preview\.yml<\/code><\/a>\s*<span>9 new · 1 removed · 3 changed<\/span>\s*<span class="deps-risky">9 changes to look at carefully<\/span>/);
  });
});

describe('a chapter with many tests', () => {
  const cases = Array.from({ length: 7 }, (_, i) => `it('adds ${i} and 1', () => {\n  expect(add(${i}, 1)).toBe(${i + 1});\n});\n`);
  cases[5] = "it.only('adds 5 and 1', () => {\n  expect(add(5, 1)).toBe(6);\n});\n";
  const many = buildTour({
    pr: fakePr({ number: 9, url: 'https://github.com/acme/shop/pull/9', title: 'Add numbers' }),
    source: 'api',
    diff: diffOf(
      { 'src/add.ts': '' },
      { 'src/add.ts': 'export const add = (a: number, b: number) => a + b;\n', 'src/add.test.ts': `import { expect, it } from 'vitest';\nimport { add } from './add';\n\n${cases.join('\n')}` },
    ),
  });
  store.save(many);
  const focused = many.tour.tests!.find((test) => test.warnings.some((w) => w.kind === 'focused'))!;
  const chapter = many.tour.chapters.find((c) => c.hunkIds.includes(focused.hunkIds[0]!))!;

  it('puts the tests with a warning first and folds the ones past five', async () => {
    const page = await get(`/acme/shop/pull/9/${chapter.id}`);
    const rows = [...page.matchAll(/<tr class="test" id="test-(T\d+)">/g)].map((m) => m[1]);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toBe(focused.id);
    expect(page).toMatch(/<\/table>\s*<details class="more-tests" id="more-tests-T1">\s*<summary>Show 2 more tests<\/summary>\s*<table class="test-table">/);
    expect(await validate(page)).toEqual([]);
  });
});

describe('text from the PR and from Claude', () => {
  it('is escaped, while backticks and bold in narrated prose become markup', async () => {
    const hostile = buildTour({
      pr: fakePr({ number: 12, title: '<img src=x onerror=alert(1)>', body: '</pre><script>alert(2)</script>' }),
      diff: diffOf({ 'a.ts': 'const a = 1;\n' }, { 'a.ts': 'const a = "<b>";\n' }),
      source: 'api',
    });
    store.save(hostile);
    const chapter = hostile.tour.chapters[0]!;
    store.update({
      ...hostile.tour,
      narrations: {
        [chapter.id]: {
          title: 'Uses <b> & `x<y`',
          summary: '**Bold** with <i>tags</i>',
          points: [],
          reviewFocus: [],
          attention: 'normal',
          narratedAt: new Date().toISOString(),
        },
      },
    });
    const overview = await get('/acme/shop/pull/12');
    expect(overview).not.toContain('<img src=x');
    expect(overview).not.toContain('<script>alert(2)');
    expect(overview).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const page = await get(`/acme/shop/pull/12/${chapter.id}`);
    expect(page).toContain('<h1>Uses &lt;b&gt; &amp; `x&lt;y`</h1>');
    expect(page).toContain('<strong>Bold</strong> with &lt;i&gt;tags&lt;/i&gt;');
    expect(await validate(page)).toEqual([]);
  });
});

describe('language', () => {
  const spanish = buildTour({ pr: fakePr({ number: 11 }), diff: diffOf({ 'a.ts': 'a\n' }, { 'a.ts': 'b\n' }), source: 'api' });
  spanish.tour.language = 'es';
  store.save(spanish);

  it('keeps the interface in English until Claude translates it', async () => {
    const page = await get('/acme/shop/pull/11');
    expect(page).toContain('<html lang="en">');
    expect(page).toContain(UI_STRINGS['overview.start']);
  });

  it('shows translated interface texts once they are stored', async () => {
    store.setSetting('ui:es', JSON.stringify({ strings: { 'overview.start': 'Empezar' }, source: { 'overview.start': UI_STRINGS['overview.start'] } }));
    const page = await get('/acme/shop/pull/11');
    expect(page).toContain('<html lang="es">');
    expect(page).toContain('Empezar <kbd>j</kbd>');
  });
});
