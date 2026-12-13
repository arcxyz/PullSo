// What the syntax analysis adds to the pages: chapters cut by what the changes define and use,
// each hunk's head names what it changes, each chapter lists its definitions with who uses them,
// a definition moved with edits shows only the edits, files PullSo did not parse keep their
// line-based API list, the file list finds a definition by name, and a narrator's sequence
// says how the PR changes each participant and step.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HtmlValidate } from 'html-validate';
import { afterAll, describe, expect, it } from 'vitest';
import { TourStore } from '../../plugin/src/core/index.ts';
import { createApp } from '../../plugin/src/server/index.ts';
import { narrateApiChapter, symbolsTour } from '../fixtures/symbols-tour.ts';

const dir = mkdtempSync(join(tmpdir(), 'pullso-symbols-'));
const store = new TourStore(join(dir, 'tours.db'));
const prepared = await symbolsTour();
store.save(prepared);
const { tour } = prepared;
const app = createApp({ store });
const pr = '/acme/billing/pull/21';
/** A page without its diffs' shadow roots (pages.test.ts checks those). */
const get = async (path: string) => (await (await app.request(path)).text()).replace(/<template shadowrootmode="open">[\s\S]*?<\/template>/g, '');

afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const validator = new HtmlValidate({
  extends: ['html-validate:recommended'],
  rules: { 'doctype-style': 'off', 'void-style': 'off', 'no-trailing-whitespace': 'off', 'no-inline-style': ['error', { allowedProperties: ['width', 'left', 'top'] }] },
});
const validate = async (markup: string) =>
  (await validator.validateString(markup)).results.flatMap((result) => result.messages.map((m) => `${m.ruleId} at ${m.line}:${m.column}: ${m.message}`));

const symbol = (qname: string, moved?: 'from' | 'to') =>
  tour.symbols!.find((s) => s.qname === qname && (moved === 'from' ? s.movedFrom : moved === 'to' ? s.movedTo : !s.movedFrom && !s.movedTo))!;
const chapterOf = (hunkId: string) => tour.chapters.find((c) => c.hunkIds.includes(hunkId))!.id;
const taxRate = symbol('taxRate');
const tax = chapterOf(taxRate.hunkIds[0]!);
const cartTotal = symbol('cartTotal');
const cart = chapterOf(cartTotal.hunkIds[0]!);
const summaryLine = symbol('summaryLine');
const api = chapterOf(summaryLine.hunkIds[0]!);
/** The part of a page from an element with this opening text up to the next element of its tag. */
const part = (page: string, open: string, tag: string) => page.slice(page.indexOf(open), page.indexOf(`</${tag}>`, page.indexOf(open)) + tag.length + 3);
/** One hunk of a chapter page, up to the next one. */
const hunkPart = (page: string, id: string) => {
  const start = page.indexOf(`<div class="hunk" id="hunk-${id}">`);
  const next = page.indexOf('<div class="hunk" id=', start + 1);
  return page.slice(start, next < 0 ? undefined : next);
};

describe('a chapter read with the syntax analysis', () => {
  it('validates, with the tax, cart and API code in chapters of their own', async () => {
    expect(new Set([tax, cart, api]).size).toBe(3);
    for (const id of [tax, cart, api]) expect(await validate(await get(`${pr}/${id}`))).toEqual([]);
  });

  it('puts a moved function in the chapter of the code that calls it, and says why', async () => {
    const moved = symbol('roundCents', 'from');
    expect(chapterOf(moved.hunkIds[0]!)).toBe(cart);
    expect(await get(`${pr}/${cart}`)).toContain('Why these files are together: They define and use the same code: roundCents');
  });

  it("names what each hunk changes in its head, with the lines it covers", async () => {
    const page = await get(`${pr}/${tax}`);
    const hunk = taxRate.hunkIds[0]!;
    const head = part(hunkPart(page, hunk), '<div class="hunk-head">', 'details');
    expect(head).toContain('<span class="sr-only">declaration changed:</span>');
    expect(head).toContain('<code class="name">taxRate</code>');
    expect(head).toMatch(/<span class="range" title="@@ -\d+,\d+ \+\d+,\d+ @@">L\d+–\d+<\/span>/);
  });

  it('lists what the chapter changes, with each changed declaration and the changed code that uses it', async () => {
    const page = await get(`${pr}/${tax}`);
    const outline = part(page, '<section class="outline">', 'section');
    expect(outline).toContain('<code class="declaration">export function taxRate(country: string<ins>, region?: string</ins>): number</code>');
    expect(outline).toMatch(/<span class="kind">function<\/span>\s*<code>tax<wbr>Rate<\/code>/);
    // Users in other chapters link to their hunk, with the chapter's id; a test is named by its file.
    expect(outline).toContain(`<a href="${pr}/${api}#hunk-${summaryLine.hunkIds[0]}"><code>summaryLine</code></a> <a class="where" href="${pr}/${api}#hunk-${summaryLine.hunkIds[0]}">${api}</a>`);
    expect(outline).toContain(`<code>cartTotal</code></a> <a class="where" href="${pr}/${cart}#hunk-`);
    expect(outline).toMatch(/<a href="#hunk-H\d+">rates\.test\.ts<\/a>/);
    expect(outline).toContain('moved within the file');
    const moves = part(await get(`${pr}/${cart}`), '<section class="outline">', 'section');
    expect(moves).toContain('moved to round.ts and edited');
    expect(moves).toContain('moved from total.ts and edited');
  });

  it('opens what a hunk uses and what uses it from its head, closed at first', async () => {
    const page = await get(`${pr}/${tax}`);
    const hunk = taxRate.hunkIds[0]!;
    const usedBy = part(page, `<details class="used-by" id="used-by-${hunk}">`, 'details');
    expect(usedBy).toContain('<summary>used by 3</summary>');
    expect(usedBy).toContain('<code>summaryLine</code>');
    const uses = part(page, `<details class="used-by" id="uses-${hunk}">`, 'details');
    expect(uses).toContain('<summary>uses 1</summary>');
    expect(uses).toContain('<code>REGION_RATES</code>');
    expect(page).not.toMatch(/<details class="used-by" id="[^"]+" open/);
  });

  it("says which other chapters' changes a chapter uses, by chapter", async () => {
    const line = part(await get(`${pr}/${api}`), '<p class="builds-on">', 'p');
    expect(line).toContain('Uses what other chapters change:');
    expect(line).toContain(`<a class="chip" href="${pr}/${cart}">${cart}</a> <a href="${pr}/${cart}#hunk-${cartTotal.hunkIds[0]}"><code>cartTotal</code></a>`);
    expect(line).toContain(`<a class="chip" href="${pr}/${tax}">${tax}</a> <a href="${pr}/${tax}#hunk-${taxRate.hunkIds[0]}"><code>taxRate</code></a>`);
  });

  it('shows only the edits of a definition moved to another file, with the whole move folded', async () => {
    const page = await get(`${pr}/${cart}`);
    const moved = symbol('roundCents', 'from');
    const hunk = hunkPart(page, moved.hunkIds[0]!);
    expect(hunk).toContain('class="move-edits"');
    expect(hunk).toContain('Edits made while moving');
    expect(hunk).toContain(`<details class="moved-whole" id="moved-whole-${moved.hunkIds[0]}">`);
  });

  it("keeps declarations from a file it could not parse in their own list, and marks that file", async () => {
    const page = await get(`${pr}/${api}`);
    const section = part(page, '<section class="api">', 'section');
    expect(section).toContain('From files PullSo read line by line');
    expect(section).toContain('<code class="declaration">func ExportTotals(rows []Row<ins>, region string</ins>) error</code>');
    expect(section).not.toContain('summaryLine');
    expect(page).toMatch(/report\.go[\s\S]{0,400}class="lines-only"/);
    // The outline already lists the parsed API changes, so the facts keep only the Go one.
    const facts = part(page, '<section class="facts">', 'section');
    expect(facts).toContain('ExportTotals changed');
    expect(facts).not.toContain('summaryLine changed');
  });
});

describe('the rest of a tour read with the syntax analysis', () => {
  it("lists the PR's API changes on the overview, in the order of the tour", async () => {
    const page = await get(pr);
    expect(await validate(page)).toEqual([]);
    const list = part(page, '<section class="api-overview">', 'section');
    // Each name may wrap between its words, so a long one does not widen the page on a phone.
    expect(list).toContain('<code>tax<wbr>Rate</code>');
    const rows = list.replace(/<span class="api-level"[\s\S]*?<\/span>/g, '');
    const names = [...rows.matchAll(/<code>([\w<>]+)<\/code>/g)].map((m) => m[1]!.replaceAll('<wbr>', ''));
    expect(names).toEqual(['taxRate', 'cartTotal', 'summaryLine', 'roundCents']);
  });

  it('says how each API change affects its callers, found from the declarations', async () => {
    const list = part(await get(pr), '<section class="api-overview">', 'section');
    expect(list).toContain('<p class="api-levels"><span data-level="unknown">1 PullSo cannot judge</span> · <span data-level="additive">3 only add</span></p>');
    expect(list).toContain('<span class="api-level" data-level="additive"><strong>Adds:</strong> new optional parameter <code>region</code></span>');
    expect(list).toMatch(/<span class="api-level" data-level="unknown"><strong>Cannot tell:<\/strong> moved from another file/);
  });

  it('finds a file by the name of a definition it changes', async () => {
    const page = await get(`${pr}/files?q=regions`);
    expect(await validate(page)).toEqual([]);
    expect(page).toContain('<p class="muted" role="status">1 of 6 files</p>');
    const hits = part(page, '<ul class="symbol-hits">', 'ul');
    expect(hits).toContain('<code>regionsOf</code>');
    expect(hits).not.toContain('REGION_RATES');
  });
});

describe("a narrator's sequence read against the code", () => {
  it('links each participant the PR changes to its definition, with how it changed', async () => {
    narrateApiChapter(store, store.latest('acme/billing/21')!);
    const page = await get(`${pr}/${api}`);
    expect(await validate(page)).toEqual([]);
    const heads = part(page, '<ul class="sequence-heads"', 'ul');
    expect(heads).toContain(
      `<li class="lane-1">\n      <a class="sequence-head" href="#hunk-${summaryLine.hunkIds[0]}" title="function summaryLine: declaration changed"><span class="mark mark-edit" aria-hidden="true">±</span><span>summary<wbr>Line</span><span class="sr-only">, declaration changed</span></a>`,
    );
    // A long name may wrap between its words, never inside one.
    expect(heads).toContain('<span>REGION_<wbr>RATES</span>');
    const regions = symbol('REGION_RATES');
    expect(heads).toContain(`href="${`/acme/billing/pull/21/${chapterOf(regions.hunkIds[0]!)}`}#hunk-${regions.hunkIds[0]}" title="variable REGION_RATES: new"><span class="mark mark-add" aria-hidden="true">+</span>`);
  });

  it('marks each step from the call behind it, and the step no call backs as not seen in the code', async () => {
    const page = await get(`${pr}/${api}`);
    const steps = [...part(page, '<ol class="sequence-steps"', 'ol').matchAll(/<li class="sequence-step([^"]*)">[\s\S]*?<span class="step-meta">([\s\S]*?)<\/li>/g)].map((m) => ({
      classes: m[1]!.trim(),
      marks: [...m[2]!.matchAll(/<span class="(step-mark is-\w+|step-unseen)"[^>]*>([^<]*)<\/span>/g)].map((n) => n[2]),
    }));
    expect(steps).toEqual([
      { classes: 'is-changed', marks: ['changes'] },
      { classes: 'is-changed', marks: ['changes'] },
      { classes: 'is-new', marks: ['new'] },
      { classes: 'is-changed', marks: ['changes'] },
      { classes: 'is-changed', marks: ['changes'] },
      { classes: 'is-changed is-unseen', marks: ['changes', 'not seen in the code'] },
    ]);
    const legend = part(page, '<ul class="sequence-legend"', 'ul');
    expect(legend).toContain('<span class="step-mark is-new">new</span> the PR adds this step');
    expect(legend).toContain('<span class="step-mark is-changed">changes</span> the step was there; what it does changes');
    expect(legend).toContain('not seen in the code</span> PullSo found no call between these two in the code');
    expect(legend).not.toContain('already there');
  });
});
