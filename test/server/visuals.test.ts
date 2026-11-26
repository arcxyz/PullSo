// Diagrams and tables on the pages: how the chapters connect and the test coverage on the
// overview, the narrator's sequence or table in a chapter, and exported signatures. Every
// drawing is HTML: no route draws an image.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HtmlValidate } from 'html-validate';
import { afterAll, describe, expect, it } from 'vitest';
import { TourStore, type ChapterNarration, type Tour } from '../../plugin/src/core/index.ts';
import { chapterShape } from '../../plugin/src/core/parts.ts';
import { chapterStructure } from '../../plugin/src/core/structure.ts';
import { chapterMap, type ChapterMap } from '../../plugin/src/core/visuals.ts';
import { createApp } from '../../plugin/src/server/index.ts';
import { tourLinks } from '../../plugin/src/views/layout.ts';
import { makeTexts } from '../../plugin/src/views/texts.ts';
import { structureFigure } from '../../plugin/src/views/visual.ts';
import { demoTour, narrateFirstChapter } from '../fixtures/demo-tour.ts';
import { mapTour } from '../fixtures/map-tour.ts';
import { partsTour } from '../fixtures/parts-tour.ts';

const dir = mkdtempSync(join(tmpdir(), 'pullso-visuals-'));
const store = new TourStore(join(dir, 'tours.db'));
const demo = demoTour();
store.save(demo);
narrateFirstChapter(store, demo.tour);
const orders = mapTour();
store.save(orders);
const ledger = partsTour();
store.save(ledger);
const app = createApp({ store });
const get = async (path: string) => (await app.request(path)).text();
const shop = '/acme/shop/pull/7';
const pr = '/acme/orders/pull/12';
const chapterWith = (path: string) => orders.tour.chapters.find((c) => c.hunkIds.some((id) => orders.tour.hunks.find((h) => h.id === id)!.path === path))!;
const pricing = chapterWith('src/pricing/price.ts');
const stock = chapterWith('src/inventory/stock.ts');

/** Gives a chapter of the orders PR a narration, as the narrator would. */
function narrate(chapterId: string, narration: Partial<ChapterNarration>) {
  const tour = store.latest('acme/orders/12')!;
  const hunk = tour.chapters.find((c) => c.id === chapterId)!.hunkIds[0]!;
  const next: Tour = {
    ...tour,
    narrations: {
      ...tour.narrations,
      [chapterId]: { title: 'Prices take rules', summary: 'Every price now goes through the rules.', points: [{ text: 'Rules apply in order.', cites: [hunk] }], reviewFocus: [], attention: 'normal', narratedAt: new Date().toISOString(), ...narration },
    },
  };
  store.update(next);
  return hunk;
}

afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const validator = new HtmlValidate({
  extends: ['html-validate:recommended'],
  rules: { 'doctype-style': 'off', 'void-style': 'off', 'no-trailing-whitespace': 'off', 'no-inline-style': ['error', { allowedProperties: ['width', 'left', 'top'] }] },
});

/** Our markup, with the diffs' shadow roots left out (pages.test.ts checks those). */
async function validate(markup: string) {
  const ours = markup.replace(/<template shadowrootmode="open">[\s\S]*?<\/template>/g, '');
  const report = await validator.validateString(ours);
  return report.results.flatMap((result) => result.messages.map((m) => `${m.ruleId} at ${m.line}:${m.column}: ${m.message}`));
}

describe('the overview of a PR whose chapters use each other', () => {
  const routes = chapterWith('src/api/routes.ts');
  const receipts = chapterWith('src/receipts/send.ts');
  const number = (id: string) => orders.tour.chapters.findIndex((c) => c.id === id) + 1;
  const section = (page: string) => page.match(/<section class="chapter-map" id="structure">[\s\S]*?<\/section>/)?.[0] ?? '';

  it('draws which chapter uses what another defines as cards linked to their chapters, with the same links as a list', async () => {
    const page = await get(pr);
    expect(await validate(page)).toEqual([]);
    const map = section(page);
    expect(map).toContain('<h2>How the chapters connect</h2>');
    // Stock is used by pricing, which the API and the receipts use: nothing is used by enough
    // of the others to read first, so every link is drawn.
    expect(map).not.toContain('structure-base');
    expect(map).toMatch(new RegExp(`<dt>Links</dt><dd><a class="num" href="${pr}/${pricing.id}">${number(pricing.id)}</a> uses <a class="num" href="${pr}/${stock.id}">${number(stock.id)}</a>;`));
    const cards = [...map.matchAll(/<a class="node-card" href="([^"]+)" data-node="(C\d+)" data-links="([^"]*)">/g)].map((m) => ({ href: m[1], id: m[2], links: m[3]!.split(' ').sort() }));
    expect(cards.map((c) => c.id).sort()).toEqual([pricing.id, receipts.id, routes.id, stock.id].sort());
    expect(cards.find((c) => c.id === pricing.id)).toEqual({ href: `${pr}/${pricing.id}`, id: pricing.id, links: [receipts.id, routes.id, stock.id].sort() });
    const arrows = [...map.matchAll(/<path data-from="(C\d+)" data-to="(C\d+)" d="M[\d, L]+" marker-end="url\(#structure-arrow\)"><title>([^<]*)<\/title>/g)].map((m) => [m[1], m[2], m[3]]);
    expect(arrows).toContainEqual([stock.id, pricing.id, `${number(pricing.id)} uses from ${number(stock.id)}: reserveStock`]);
    expect(arrows).toHaveLength(3);
    // The SVG holds paths only, hidden from screen readers, which read the list.
    expect(map).toContain('aria-hidden="true" focusable="false"');
    expect(map).toContain('<summary>All 3 links, with their names</summary>');
    expect(map).toContain('<code>reserveStock</code>');
    expect(map).not.toContain('<img');
  });

  it('puts in a band to read first the chapter most of the others use', async () => {
    const map: ChapterMap = {
      chapters: chapterMap(orders.tour, orders.lines).chapters,
      edges: [
        { from: stock.id, to: pricing.id, symbols: ['reserveStock'], kinds: ['call'] },
        { from: stock.id, to: routes.id, symbols: ['StockLevel'], kinds: ['type'] },
        { from: stock.id, to: receipts.id, symbols: ['reserveStock'], kinds: ['call'] },
        { from: pricing.id, to: routes.id, symbols: ['placeOrder'], kinds: ['call'] },
        { from: pricing.id, to: receipts.id, symbols: ['Order'], kinds: ['type'] },
      ],
    };
    const markup = String(structureFigure(makeTexts('en'), tourLinks(orders.tour), orders.tour, await chapterShape(orders.tour, map)));
    expect(await validate(`<!doctype html><html lang="en"><head><title>x</title></head><body>${markup}</body></html>`)).toEqual([]);
    expect(markup).toMatch(new RegExp(`<dt>Read first</dt><dd>Chapter <a class="num" href="${pr}/${stock.id}">${number(stock.id)}</a>: every other chapter uses what it defines.</dd>`));
    expect(markup).toMatch(/<div class="structure-base">\s*<div class="structure-band-label">Read first<\/div>/);
    expect(markup).toContain('<span>used by every chapter below</span>');
    // Among the rest, the call is drawn and the shared type only listed.
    expect(markup.match(/<path data-from/g)).toHaveLength(1);
    expect(markup).toContain('<dt>Types only</dt><dd>1 link shares only types or imports');
    expect(markup).toMatch(/<code>Order<\/code> <\/span> <span class="muted">types only<\/span>/);
  });

  it('says why it does not draw a tangle, and keeps every link in the list', async () => {
    const map = chapterMap(orders.tour, orders.lines);
    const shape = await chapterShape(orders.tour, map);
    const tangle = { ...shape, structure: { ...chapterStructure(map), verdict: 'tangle' as const, cycle: [pricing.id, routes.id, receipts.id] } };
    const markup = String(structureFigure(makeTexts('en'), tourLinks(orders.tour), orders.tour, tangle));
    expect(markup).not.toContain('structure-drawing');
    expect(markup).toContain('use one another in a loop, so no reading order puts each after what it uses.');
    expect(markup).toContain('<code>reserveStock</code>');
  });

  it('lists which tests of the PR reach each chapter, and the chapters none reaches', async () => {
    const page = await get(pr);
    const table = page.match(/<table class="coverage-table">[\s\S]*?<\/table>/)?.[0] ?? '';
    const row = (chapterId: string) => table.match(new RegExp(`<tr[^>]*>\\s*<th scope="row"><a href="${pr}/${chapterId}">[\\s\\S]*?</tr>`))?.[0] ?? '';
    expect(row(pricing.id)).toMatch(/class="chip" href="[^"]*#test-T1" title="places an order">T1</);
    expect(row(stock.id)).toContain('class="uncovered"');
    expect(row(stock.id)).toContain('No test in this PR names it');
  });

  it('leaves the map out when the chapters are too few to need one, and draws no map as an image', async () => {
    const page = await get(shop);
    expect(page).not.toContain('chapter-map');
    expect((await app.request(`${shop}/diagram/map`)).status).toBe(404);
    expect((await app.request(`${pr}/diagram/map`)).status).toBe(404);
  });
});

describe('the overview of a PR too big to draw chapter by chapter', () => {
  const ledgerPr = '/acme/ledger/pull/31';
  const section = (page: string) => page.match(/<section class="chapter-map" id="structure">[\s\S]*?<\/section>/)?.[0] ?? '';

  it('draws its parts, each a card that leads to the list of its chapters', async () => {
    const page = await get(ledgerPr);
    expect(await validate(page)).toEqual([]);
    const map = section(page);
    expect(map).toContain('<dt>Parts</dt><dd>The 15 chapters with links make 3 parts, grouped by what they use of each other');
    expect(map).toContain('<dt>Links</dt><dd><a href="#part-1">Part 1</a> uses <a href="#part-2">Part 2</a>; <a href="#part-3">Part 3</a> uses <a href="#part-1">Part 1</a>.</dd>');
    expect(map).toContain('<figure class="structure-drawing parts">');
    const cards = [...map.matchAll(/<a class="node-card part-card" href="(#part-\d)" data-node="(P\d)" data-links="([^"]*)">/g)].map((m) => [m[1], m[2], m[3]]);
    expect(cards).toEqual([
      ['#part-1', 'P1', 'P2 P3'],
      ['#part-2', 'P2', 'P1'],
      ['#part-3', 'P3', 'P1'],
    ]);
    // Until Claude names it, a part shows its folder.
    expect(map).toMatch(/<span class="node-title"><code>src\/billing<\/code><\/span>\s*<span class="part-meta">5 chapters, 615 lines<\/span>/);
    expect(map.match(/<path data-from="P\d" data-to="P\d"/g)).toHaveLength(2);
    const part = map.match(/<li id="part-1">[\s\S]*?<\/ul>\s*<\/li>/)?.[0] ?? '';
    expect(part).toContain('most of them in <code>src/billing</code>.');
    expect(part).toContain('Other parts use its <code>billingLoadEntry</code>.');
    expect(part).toContain('It uses <a href="#part-2">Part 2</a>.');
    expect(part.match(/<a href="\/acme\/ledger\/pull\/31\/C\d+">/g)).toHaveLength(5);
    expect(map).toContain('<summary>All 32 links, with their names</summary>');
  });

  it("shows Claude's names for the parts", async () => {
    const tour = store.latest('acme/ledger/31')!;
    const titles = ['Bill accounts', 'Load accounts', 'Report on bills'];
    const parts = ledger.tour.chapters.filter((c) => c.kind === 'change').reduce<string[][]>((all, c, i) => (i % 5 ? (all.at(-1)!.push(c.id), all) : [...all, [c.id]]), []);
    store.update({ ...tour, language: 'en', overview: { intent: 'Three features.', behaviorChanges: [], mayBreak: [], notVerified: ['Not run.'], parts: parts.map((chapters, i) => ({ chapters, title: titles[i]! })), writtenAt: '' } });
    const map = section(await get(ledgerPr));
    expect(map).toContain('<a href="#part-1"><span lang="en">Bill accounts</span></a> uses <a href="#part-2"><span lang="en">Load accounts</span></a>;');
    expect(map).toContain('<span class="node-title"><span lang="en">Bill accounts</span></span>');
    expect(map).toContain('<h3><span class="num">Part 3</span> <span lang="en">Report on bills</span></h3>');
    store.update(tour);
  });
});

describe('a chapter page', () => {
  it("draws the narrator's sequence in HTML, its steps a numbered list of arrows between lanes, each linked to its hunks", async () => {
    const page = await get(`${shop}/C1`);
    expect(await validate(page)).toEqual([]);
    const figure = page.match(/<figure class="visual sequence-figure" id="visual-C1">[\s\S]*?<\/figure>/)?.[0] ?? '';
    expect(figure).toContain('<figcaption>How a discounted total is worked out</figcaption>');
    expect(figure).toMatch(/<div class="sequence lanes-3">/);
    // Participants head their lanes; without the syntax analysis, none links anywhere.
    expect([...figure.matchAll(/<li class="lane-(\d)"><span class="sequence-head">([^<]*)<\/span><\/li>/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['1 discounted()', '2 subtotal()', '3 TAX']);
    const steps = [...figure.matchAll(/<span class="step-arrow ([^"]+)">/g)].map((m) => m[1]);
    expect(steps).toEqual(['lane-1 span-2 to-right', 'lane-1 span-2 to-left', 'lane-1 span-3 to-right', 'lane-1 span-3 self']);
    // Who calls whom is written out, for screen readers and for a phone.
    expect(figure).toContain('<span class="step-actors">subtotal() <span aria-hidden="true">→</span><span class="sr-only">to</span> discounted()</span>');
    expect(figure).toContain('<span class="step-n" aria-hidden="true">4</span> <span>Rounds to cents, never below zero</span>');
    expect(figure).toMatch(/<a class="chip" href="#hunk-H\d+">H\d+<\/a>/);
    // Without the analysis the code says nothing about the steps: no marks and no legend.
    expect(figure).not.toMatch(/step-mark|step-unseen|sequence-legend/);
    expect(figure).not.toMatch(/<img|<picture/);
    expect((await app.request(`${shop}/diagram/C1`)).status).toBe(404);
  });

  it('draws text from the narration as text, never as markup', async () => {
    narrate(stock.id, {
      visual: {
        kind: 'sequence',
        caption: 'Stock <b>check</b>',
        participants: ['<img src=x onerror=alert(1)>', 'stock'],
        steps: [
          { from: '<img src=x onerror=alert(1)>', to: 'stock', text: 'Asks "how many?" </span><script>alert(1)</script>', cites: [stock.hunkIds[0]!] },
          { from: 'stock', to: '<img src=x onerror=alert(1)>', text: 'Answers', cites: [stock.hunkIds[0]!] },
        ],
      },
    });
    const page = await get(`${pr}/${stock.id}`);
    expect(await validate(page)).toEqual([]);
    expect(page).not.toMatch(/<img src=x|<script>alert|<b>check/);
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page).toContain('Stock &lt;b&gt;check&lt;/b&gt;');
  });

  it('shows a table of cases with each row linked to its hunks', async () => {
    const hunk = narrate(pricing.id, {
      visual: {
        kind: 'table',
        caption: 'What a price is made of',
        columns: ['Rule', 'Effect'],
        rows: [
          { cells: ['None', 'The base price, rounded to cents'], cites: [pricing.hunkIds[0]!] },
          { cells: ['`PriceRule`', 'Takes `percent` off <b>first</b>'], cites: [pricing.hunkIds.at(-1)!] },
        ],
      },
    });
    const page = await get(`${pr}/${pricing.id}`);
    expect(await validate(page)).toEqual([]);
    const table = page.match(/<figure class="visual visual-table">[\s\S]*?<\/figure>/)?.[0] ?? '';
    expect(table).toContain('<th scope="row" data-label="Rule"><code>PriceRule</code></th>');
    expect(table).toContain('<td data-label="Effect">Takes <code>percent</code> off &lt;b&gt;first&lt;/b&gt;</td>');
    expect(table).toContain(`href="#hunk-${hunk}"`);
  });

  it('shows how an exported declaration changed, word by word', async () => {
    const page = await get(`${pr}/${pricing.id}`);
    expect(await validate(page)).toEqual([]);
    const section = page.match(/<section class="api">[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(section).toContain('<code class="declaration">export function computePrice(order: Order<ins>, rules: PriceRule[]</ins>): number</code>');
    expect(await get(`${pr}/${stock.id}`)).not.toContain('class="api"');
  });
});
