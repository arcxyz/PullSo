// The tour in a real browser: diffs in shadow roots, live updates while Claude narrates,
// in-place toggles, keyboard shortcuts, and the same pages with JavaScript turned off.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TourStore, type Tour } from '../../plugin/src/core/index.ts';
import { startServer, type RunningServer } from '../../plugin/src/server/index.ts';
import { demoHeadFile, demoTour, narrateFirstChapter } from '../fixtures/demo-tour.ts';
import { docsFileBytes, docsHeadFile, docsTour } from '../fixtures/docs-tour.ts';
import { mapTour } from '../fixtures/map-tour.ts';
import { partsTour } from '../fixtures/parts-tour.ts';
import { schemaTour } from '../fixtures/schema-tour.ts';
import { narrateApiChapter, symbolsHeadFile, symbolsTour } from '../fixtures/symbols-tour.ts';

let dir: string;
let store: TourStore;
let tour: Tour;
let docs: Tour;
let orders: Tour;
let billing: Tour;
let schema: Tour;
let server: RunningServer;
let browser: Browser;
let context: BrowserContext;
let errors: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pullso-e2e-'));
  store = new TourStore(join(dir, 'tours.db'));
  const prepared = demoTour();
  store.save(prepared);
  tour = prepared.tour;
  const docsPrepared = docsTour();
  store.save(docsPrepared);
  docs = docsPrepared.tour;
  const ordersPrepared = mapTour();
  store.save(ordersPrepared);
  orders = ordersPrepared.tour;
  store.save(partsTour());
  const schemaPrepared = await schemaTour();
  store.save(schemaPrepared);
  schema = schemaPrepared.tour;
  const billingPrepared = await symbolsTour();
  store.save(billingPrepared);
  billing = billingPrepared.tour;
  server = await startServer({
    store,
    port: 0,
    headFile: async (t, path) => (await docsHeadFile(t, path)) ?? (await symbolsHeadFile(t, path)) ?? demoHeadFile(t, path),
    fileBytes: docsFileBytes,
  });
  browser = await chromium.launch({ executablePath: process.env.PULLSO_CHROMIUM || undefined });
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
  store?.close();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  await context?.close();
  // Every page in a test must run without script errors or failed requests.
  expect(errors).toEqual([]);
  errors = [];
});

async function open(path: string, options: BrowserContextOptions = {}): Promise<Page> {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()}: ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    // Leaving a page cancels its requests (the event stream, the icon); that is not a failure.
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(`request: ${request.url()} ${request.failure()?.errorText}`);
  });
  await page.goto(`${server.url}${path}`);
  return page;
}

const pr = '/acme/shop/pull/7';
const lineCounts = (page: Page) =>
  page.$$eval('diffs-container', (hosts) => hosts.map((host) => host.shadowRoot?.querySelectorAll('[data-line]').length ?? 0));

describe('a tour in the browser', () => {
  it('renders diffs and updates the open page as Claude narrates', async () => {
    const c1 = tour.chapters[0]!;
    const page = await open(`${pr}/${c1.id}`);
    const before = await lineCounts(page);
    expect(before.length).toBe(c1.hunkIds.length);
    for (const count of before) expect(count).toBeGreaterThan(0);
    expect(await page.textContent('.chapter h1')).not.toContain('Discounts');

    await page.evaluate(() => scrollTo(0, 300));
    narrateFirstChapter(store, tour);
    await page.waitForFunction(() => document.querySelector('.chapter h1')?.textContent?.includes('Discounts come off before tax'), null, {
      timeout: 10_000,
    });
    // The narration adds text above; the page must not jump back to the top.
    expect(await page.evaluate(() => scrollY)).toBeGreaterThanOrEqual(300);
    expect(await lineCounts(page)).toEqual(before);
    const notes = await page.$$eval('.diff-note', (list) => list.map((note) => Boolean(note.assignedSlot)));
    expect(notes).toEqual([true, true]);
  });

  it('hides comment lines in place, keeping the reader where they were', async () => {
    const page = await open(`${pr}/${tour.chapters[0]!.id}`);
    const shown = (await lineCounts(page)).reduce((a, b) => a + b, 0);
    await page.evaluate(() => scrollTo(0, 400));
    await page.click('.toolbar form:has(input[name="hideComments"]) button.toggle');
    await page.waitForSelector('.toolbar form:has(input[name="hideComments"]) button.toggle[aria-pressed="true"]');
    expect(await page.evaluate(() => scrollY)).toBe(400);
    expect(await page.textContent('.hidden-note')).toContain('3 comment lines hidden');
    expect((await lineCounts(page)).reduce((a, b) => a + b, 0)).toBe(shown - 3);

    await page.click('.toolbar form:has(input[name="hideComments"]) button.toggle');
    await page.waitForSelector('.toolbar form:has(input[name="hideComments"]) button.toggle[aria-pressed="false"]');
    expect((await lineCounts(page)).reduce((a, b) => a + b, 0)).toBe(shown);
  });

  it("keeps a point's detail open when the page changes in place", async () => {
    const c1 = tour.chapters[0]!;
    if (!store.get(tour.id)!.narrations[c1.id]) narrateFirstChapter(store, tour);
    const page = await open(`${pr}/${c1.id}`);
    const isOpen = () => page.$eval('.points .detail', (details) => (details as HTMLDetailsElement).open);
    expect(await isOpen()).toBe(false);
    await page.click('.points .detail summary');
    expect(await page.textContent('.points .detail p')).toContain('every total that adds tax reads it');

    const split = '.toolbar form:has(input[name="split"]) button.toggle';
    await page.click(split);
    await page.waitForSelector(`${split}[aria-pressed="true"]`);
    expect(await isOpen()).toBe(true);
    await page.click(split);
    await page.waitForSelector(`${split}[aria-pressed="false"]`);
  });

  it('moves through the tour from the keyboard', async () => {
    const [c1, c2] = tour.chapters;
    const page = await open(pr);
    await page.keyboard.press('j');
    await page.waitForURL(`**${pr}/${c1!.id}`);
    await page.keyboard.press('k');
    await page.waitForURL(`**${pr}`);
    await page.keyboard.press('j');
    await page.waitForURL(`**${pr}/${c1!.id}`);
    await page.keyboard.press('r');
    await page.waitForURL(`**${pr}/${c2!.id}`);
    expect(await page.textContent('.sidebar .progress')).toContain('Reviewed 1 of 2 chapters');
    expect(await page.getAttribute(`.sidebar a[href="${pr}/${c1!.id}"]`, 'class')).toContain('reviewed');
    // Undo, from the chapter itself.
    await page.goto(`${server.url}${pr}/${c1!.id}`);
    await page.click('text=Mark as not reviewed');
    await page.waitForFunction(() => document.querySelector('.sidebar .progress')?.textContent?.includes('Reviewed 0 of 2'));
  });

  it('ends the tour on a summary once every chapter is reviewed', async () => {
    const [c1, c2] = tour.chapters;
    const page = await open(`${pr}/${c2!.id}`);
    await page.keyboard.press('u');
    await page.waitForURL(`**${pr}/${c1!.id}`);
    await page.keyboard.press('r');
    await page.waitForURL(`**${pr}/${c2!.id}`);
    await page.keyboard.press('r');
    await page.waitForURL(`**${pr}/summary`);
    expect(await page.textContent('.summary-page .lead')).toBe('You reviewed every chapter.');
    for (const chapter of [c1!, c2!]) store.setReviewed(tour, chapter.id, false);
  });

  it('marks a file seen in place and folds it', async () => {
    const c1 = tour.chapters[0]!;
    const page = await open(`${pr}/${c1.id}`);
    const files = await page.$$eval('.file', (list) => list.map((file) => file.id));
    await page.evaluate(() => scrollTo(0, 200));
    await page.click(`#${files[0]} .seen-toggle`);
    await page.waitForSelector(`#${files[0]}.seen`);
    expect(await page.$$(`#${files[0]} diffs-container`)).toHaveLength(0);
    expect(await page.textContent('.chapter-bar .seen-count')).toBe('1 of 2 files seen');
    // The next file is now at the top: `v` marks it, and the chapter counts as reviewed.
    await page.evaluate((id) => document.getElementById(id)?.scrollIntoView(), files[1]!);
    await page.keyboard.press('v');
    await page.waitForSelector(`#${files[1]}.seen`);
    expect(await page.textContent('.chapter-bar .done')).toContain('Reviewed');
    expect(await page.getAttribute(`.sidebar a[href="${pr}/${c1.id}"]`, 'class')).toContain('reviewed');
    store.setReviewed(tour, c1.id, false);
  });

  it('jumps between changes and opens the shortcut list from the keyboard', async () => {
    const page = await open(`${pr}/${tour.chapters[0]!.id}`);
    const top = (selector: string) =>
      page.$eval(selector, (element) => element.getBoundingClientRect().top - parseFloat(getComputedStyle(element).scrollMarginTop));
    const hunks = await page.$$eval('.hunk', (list) => list.map((hunk) => `#${hunk.id}`));
    // The demo chapter is short: room below, so the last change can reach the top.
    await page.evaluate(() => (document.body.style.paddingBottom = '100vh'));
    await page.keyboard.press('n');
    expect(Math.abs(await top(hunks[0]!))).toBeLessThan(2);
    await page.keyboard.press('n');
    expect(Math.abs(await top(hunks[1]!))).toBeLessThan(2);
    await page.keyboard.press('p');
    expect(Math.abs(await top(hunks[0]!))).toBeLessThan(2);
    // The header of the file stays visible under the chapter bar.
    const bar = await page.$eval('.chapter-bar', (element) => element.getBoundingClientRect().bottom);
    expect(await page.$eval('.file-head', (element) => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(bar - 1);

    await page.keyboard.press('?');
    expect(await page.$eval('#keys', (details) => (details as HTMLDetailsElement).open)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await page.$eval('#keys', (details) => (details as HTMLDetailsElement).open)).toBe(false);
  });

  it('tells the server which change is at the top of the window, for Claude', async () => {
    const chapter = tour.chapters[0]!;
    const page = await open(`${pr}/${chapter.id}`);
    const sent = () => page.waitForRequest((request) => request.url().endsWith(`${pr}/view`) && request.method() === 'POST');
    const hunks = await page.$$eval('.hunk', (list) => list.map((hunk) => hunk.id.replace('hunk-', '')));
    expect(hunks.length).toBeGreaterThan(1);
    await page.evaluate(() => (document.body.style.paddingBottom = '100vh'));
    const first = sent();
    await page.keyboard.press('n');
    await first;
    await expect.poll(() => store.view('acme/shop/7')).toMatchObject({ tourId: tour.id, page: chapter.id, hunkId: hunks[0] });
    const second = sent();
    await page.keyboard.press('n');
    await second;
    await expect.poll(() => store.view('acme/shop/7')?.hunkId).toBe(hunks[1]);
  });

  it('saves a note on a change in place, and shows it on the summary', async () => {
    const c1 = tour.chapters[0]!;
    const hunk = c1.hunkIds[0]!;
    const page = await open(`${pr}/${c1.id}`);
    await page.click(`#hunk-${hunk} .note-editor summary`);
    await page.fill(`#note-text-${hunk}`, 'Why 24.2 and not 24.20?');
    const save = page.locator(`#hunk-${hunk} .note-editor button.primary`);
    await save.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => scrollY);
    await save.click();
    await page.waitForSelector(`#hunk-${hunk} .hunk-note`);
    expect(await page.textContent(`#hunk-${hunk} .hunk-note p`)).toBe('Why 24.2 and not 24.20?');
    expect(await page.$$eval(`#hunk-${hunk} .note-editor`, (list) => list.map((details) => (details as HTMLDetailsElement).open))).toEqual([false]);
    expect(await page.evaluate(() => scrollY)).toBe(scrolled);
    await page.goto(`${server.url}${pr}/summary`);
    expect(await page.textContent('.notes .note-list p')).toBe('Why 24.2 and not 24.20?');
    store.setNote(tour, hunk, '');
  });

  it('shows more lines around a change, and both sides of it side by side', async () => {
    const c1 = tour.chapters[0]!;
    const hunk = tour.hunks.find((h) => h.path === 'src/cart.ts')!;
    const page = await open(`${pr}/${c1.id}`);
    const rows = () => page.$eval(`#hunk-${hunk.id} diffs-container`, (host) => host.shadowRoot!.querySelectorAll('[data-line]').length);
    const before = await rows();
    await page.click(`#hunk-${hunk.id} a:text("More context")`);
    await page.waitForURL(new RegExp(`more=${hunk.id}:20`));
    await page.waitForFunction((id) => document.querySelector(`#hunk-${id} code`)?.textContent?.startsWith('@@ -1,17'), hunk.id);
    expect(await rows()).toBe(before + 9);

    await page.click('.toolbar button.toggle:text("Side by side")');
    await page.waitForSelector('.toolbar button.toggle[aria-pressed="true"]:text("Side by side")');
    expect(await page.$eval(`#hunk-${hunk.id} diffs-container`, (host) => host.shadowRoot!.querySelector('[data-diff-type="split"]') !== null)).toBe(true);
    await page.click('.toolbar button.toggle:text("Side by side")');
    await page.waitForSelector('.toolbar button.toggle[aria-pressed="false"]:text("Side by side")');
  });

  it('filters the list of files as you type', async () => {
    const page = await open(`${pr}/files`);
    expect(await page.$$('#file-list li')).toHaveLength(tour.files.length);
    await page.fill('#file-filter', 'cart');
    await page.waitForURL(/files\?q=cart$/);
    await page.waitForFunction(() => document.querySelectorAll('#file-list li').length === 2);
    expect(await page.$eval('#file-filter', (input) => (input as HTMLInputElement).value)).toBe('cart');
  });

  it('opens a folded file on request', async () => {
    const folded = tour.chapters.find((c) => c.kind === 'noise')!;
    const page = await open(`${pr}/${folded.id}`);
    expect(await page.$$('diffs-container')).toHaveLength(0);
    await page.click('text=Show diff');
    await page.waitForURL(/\?open=F\d+#file-F\d+$/);
    expect((await lineCounts(page))[0]).toBeGreaterThan(0);
  });

  it('lets keyboard users skip the chapter list', async () => {
    const page = await open(`${pr}/${tour.chapters[0]!.id}`);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('skip');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('main')))).toBe(true);
  });

  it.each([pr, `${pr}/C1`])('fits %s on a phone screen without sideways scrolling', async (path) => {
    const page = await open(path, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  it('shows each test as a block on a phone: its name, then what it verifies', async () => {
    const c1 = tour.chapters[0]!;
    if (!store.get(tour.id)!.narrations[c1.id]) narrateFirstChapter(store, tour);
    const page = await open(`${pr}/${c1.id}`, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const [name, checks] = await page.$$eval('.test-table tbody tr:first-child > *', (cells) => cells.map((cell) => cell.getBoundingClientRect().toJSON() as DOMRect));
    expect(checks!.top).toBeGreaterThanOrEqual(name!.bottom - 1);
    expect(checks!.width).toBeGreaterThan(300);
    expect(await page.isVisible('.test-table thead')).toBe(false);
  });

  it('works with JavaScript turned off', async () => {
    const page = await open(`${pr}/${tour.chapters[0]!.id}`, { javaScriptEnabled: false });
    const shown = (await lineCounts(page)).reduce((a, b) => a + b, 0);
    expect(shown).toBeGreaterThan(0);
    // A plain form post and a redirect back to the same page.
    await page.click('.toolbar form:has(input[name="hideComments"]) button.toggle');
    await page.waitForSelector('.toolbar form:has(input[name="hideComments"]) button.toggle[aria-pressed="true"]');
    expect((await lineCounts(page)).reduce((a, b) => a + b, 0)).toBe(shown - 3);
    await page.click('.toolbar form:has(input[name="hideComments"]) button.toggle');
    await page.waitForSelector('.toolbar form:has(input[name="hideComments"]) button.toggle[aria-pressed="false"]');
    // "Seen" folds a file through the same kind of post.
    const file = await page.$eval('.file', (element) => element.id);
    await page.click(`#${file} .seen-toggle`);
    await page.waitForSelector(`#${file}.seen`);
    await page.click(`#${file} .seen-toggle`);
    await page.waitForSelector(`#${file}:not(.seen)`);
  });
});

describe('documents, images and packages in the browser', () => {
  const docsPr = '/acme/shop/pull/8';
  const chapterOf = (path: string) => {
    const file = docs.files.find((f) => f.path === path)!;
    return docs.chapters.find((c) => c.hunkIds.includes(file.hunkIds[0]!))!.id;
  };
  /** The rendered documents: their text, and how many code diffs inside them got their own shadow root. */
  const documents = (page: Page) =>
    page.$$eval('pullso-prose', (hosts) =>
      hosts.map((host) => ({
        text: host.shadowRoot?.textContent ?? '',
        diffs: [...(host.shadowRoot?.querySelectorAll('diffs-container') ?? [])].filter((diff) => diff.shadowRoot?.querySelector('[data-line]')).length,
      })),
    );
  const toggle = '.toolbar form:has(input[name="renderDocs"]) button.toggle';

  it('renders Markdown in a shadow root and switches to the source in place', async () => {
    const page = await open(`${docsPr}/${chapterOf('README.md')}`);
    const rendered = await documents(page);
    expect(rendered).toHaveLength(2);
    expect(rendered[1]!.text).toContain('Percentage discounts, applied before tax');
    // The install commands and the diagram's source, each a diff with its own shadow root.
    expect(rendered[1]!.diffs).toBe(2);
    // The page's styles stay out of the document: its headings are not the page's small caps.
    const transform = await page.$eval('pullso-prose >> nth=1', (host) => getComputedStyle(host.shadowRoot!.querySelector('h2')!).textTransform);
    expect(transform).toBe('none');

    await page.click(toggle);
    await page.waitForSelector(`${toggle}[aria-pressed="false"]`);
    expect(await documents(page)).toEqual([]);
    expect((await lineCounts(page)).reduce((a, b) => a + b, 0)).toBeGreaterThan(40);

    // Back to rendered, in place: shadow roots inside the new documents are attached too.
    await page.click(toggle);
    await page.waitForSelector(`${toggle}[aria-pressed="true"]`);
    const again = await documents(page);
    expect(again.map((d) => d.diffs)).toEqual([0, 2]);
  });

  it('loads repository images and diagrams under the page’s Content Security Policy', async () => {
    const page = await open(`${docsPr}/${chapterOf('README.md')}`);
    await page.waitForLoadState('networkidle');
    const images = await page.$$eval('pullso-prose', (hosts) =>
      hosts.flatMap((host) => [...(host.shadowRoot?.querySelectorAll('img') ?? [])].map((img) => ({ src: img.src.slice(0, 40), width: img.naturalWidth }))),
    );
    expect(images.length).toBeGreaterThanOrEqual(3);
    for (const image of images) expect(image.width, image.src).toBeGreaterThan(0);

    const svg = await open(`${docsPr}/${chapterOf('docs/logo.svg')}`);
    await svg.waitForLoadState('networkidle');
    expect(await svg.$$eval('.image-compare img', (imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([120, 120]);
  });

  it('renders Markdown and turns it off with JavaScript turned off', async () => {
    const page = await open(`${docsPr}/${chapterOf('README.md')}`, { javaScriptEnabled: false });
    expect((await documents(page))[1]!.diffs).toBe(2);
    await page.click(toggle);
    await page.waitForSelector(`${toggle}[aria-pressed="false"]`);
    expect(await documents(page)).toEqual([]);
    await page.click(toggle);
    await page.waitForSelector(`${toggle}[aria-pressed="true"]`);
  });

  it('fits documents and packages on a phone screen', async () => {
    for (const path of [`${docsPr}/${chapterOf('README.md')}`, `${docsPr}/${chapterOf('package-lock.json')}`]) {
      const page = await open(path, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
      await context.close();
    }
  });
});

describe('diagrams in the browser', () => {
  const ordersPr = '/acme/orders/pull/12';
  const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const narrated = () => {
    if (!store.get(tour.id)!.narrations['C1']) narrateFirstChapter(store, tour);
  };
  /** The middle of each participant's lane, and the box of each step's arrow. */
  const sequenceBoxes = (page: Page) =>
    page.$eval('.chapter-visual .sequence', (sequence) => ({
      lanes: [...sequence.querySelectorAll('.sequence-heads > li')].map((li) => {
        const box = li.getBoundingClientRect();
        return box.left + box.width / 2;
      }),
      arrows: [...sequence.querySelectorAll('.step-arrow')].map((arrow) => {
        const box = arrow.getBoundingClientRect();
        return { left: box.left, right: box.right, line: getComputedStyle(arrow).borderBottomWidth, color: getComputedStyle(arrow).borderBottomColor };
      }),
    }));

  it("draws the narrator's sequence on a wide screen as arrows from lane to lane, in both colour schemes", async () => {
    narrated();
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await open(`${pr}/C1`, { colorScheme });
      const { lanes, arrows } = await sequenceBoxes(page);
      expect(lanes).toHaveLength(3);
      // discounted() → subtotal(), back, discounted() → TAX, and a loop on discounted().
      const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(2);
      near(arrows[0]!.left, lanes[0]!);
      near(arrows[0]!.right, lanes[1]!);
      near(arrows[1]!.left, lanes[0]!);
      near(arrows[1]!.right, lanes[1]!);
      near(arrows[2]!.right, lanes[2]!);
      near(arrows[3]!.left, lanes[0]!);
      for (const arrow of arrows.slice(0, 3)) {
        expect(arrow.line).not.toBe('0px');
        expect(arrow.color).not.toBe('rgba(0, 0, 0, 0)');
      }
      // Who calls whom is there for screen readers only.
      expect(await page.$eval('.chapter-visual .step-actors', (actors) => actors.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
      await context.close();
    }
  });

  it('lists the steps on a phone, each saying who calls whom', async () => {
    narrated();
    const page = await open(`${pr}/C1`, phone);
    const { arrows } = await sequenceBoxes(page);
    expect(arrows.every((arrow) => arrow.line === '0px')).toBe(true);
    expect(await page.$eval('.chapter-visual .step-actors', (actors) => actors.textContent?.replace(/\s+/g, ' ').trim())).toBe('discounted() →to subtotal()');
    expect(await page.$eval('.chapter-visual .step-actors', (actors) => actors.getBoundingClientRect().width)).toBeGreaterThan(50);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  it('links each participant the PR changes to its definition, and says why a step is marked as not seen in the code', async () => {
    narrateApiChapter(store, store.get(billing.id)!);
    const api = billing.chapters.find((c) => c.hunkIds.some((id) => billing.hunks.find((h) => h.id === id)!.path === 'src/api/summary.ts'))!;
    const page = await open(`/acme/billing/pull/21/${api.id}`);
    expect(await page.$$eval('.chapter-visual .step-mark:not(.sequence-legend *)', (marks) => marks.map((mark) => mark.textContent))).toEqual(['changes', 'changes', 'new', 'changes', 'changes', 'changes']);
    expect(await page.getAttribute('.chapter-visual .sequence-step.is-unseen .step-unseen', 'title')).toContain('PullSo found no call between these two');
    const regions = billing.symbols!.find((s) => s.qname === 'REGION_RATES')!;
    await page.click('.chapter-visual .sequence-head:has-text("REGION_RATES")');
    await page.waitForURL(new RegExp(`#hunk-${regions.hunkIds[0]}$`));
    expect(await page.$eval(`#hunk-${regions.hunkIds[0]}`, (hunk) => hunk.getBoundingClientRect().top)).toBeLessThan(400);
  });

  it('draws how the chapters connect on the overview, and brings out a card’s links while it is pointed at', async () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await open(ordersPr, { colorScheme });
      expect(await page.isVisible('#structure .structure-drawing')).toBe(true);
      expect(await page.isVisible('#structure .map-list')).toBe(false);
      const stroke = await page.$eval('#structure .structure-links path[data-from]', (path) => getComputedStyle(path).stroke);
      expect(stroke).not.toBe('none');
      const pricing = orders.chapters.find((c) => c.hunkIds.some((id) => orders.hunks.find((h) => h.id === id)!.path === 'src/pricing/price.ts'))!;
      const stock = orders.chapters.find((c) => c.hunkIds.some((id) => orders.hunks.find((h) => h.id === id)!.path === 'src/inventory/stock.ts'))!;
      // Each card sits inside the drawing, and none covers another.
      const boxes = await page.$$eval('#structure .structure-graph .node-card', (cards) => cards.map((card) => card.getBoundingClientRect().toJSON() as DOMRect));
      expect(boxes).toHaveLength(4);
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);

      await page.hover(`#structure .node-card[data-node="${stock.id}"]`);
      expect(await page.$eval('#structure .structure-drawing', (figure) => figure.classList.contains('is-lit'))).toBe(true);
      const lit = await page.$$eval('#structure .node-card.hot', (cards) => cards.map((card) => (card as HTMLElement).dataset.node).sort());
      expect(lit).toEqual([pricing.id, stock.id].sort());
      expect(await page.$$eval('#structure path.hot', (paths) => paths.map((p) => `${p.getAttribute('data-from')}>${p.getAttribute('data-to')}`))).toEqual([`${stock.id}>${pricing.id}`]);
      await page.mouse.move(1, 1);
      expect(await page.$eval('#structure .structure-drawing', (figure) => figure.classList.contains('is-lit'))).toBe(false);
      // Keyboard focus does the same, and the card is a link to its chapter.
      await page.focus(`#structure .node-card[data-node="${pricing.id}"]`);
      expect(await page.$$eval('#structure .node-card.hot', (cards) => cards.length)).toBe(4);
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/${pricing.id}$`));
      await context.close();
    }
  });

  it('tells on a phone how the chapters connect without the drawing, and fits the overview and a chapter there', async () => {
    const page = await open(ordersPr, phone);
    expect(await page.isVisible('#structure .structure-facts')).toBe(true);
    expect(await page.isVisible('#structure .structure-drawing')).toBe(false);
    await page.click('#structure summary');
    expect(await page.isVisible('#structure .map-list')).toBe(true);
    expect(await page.$$eval('.coverage-table tbody tr', (rows) => rows.length)).toBe(orders.chapters.filter((c) => c.kind === 'change').length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await context.close();

    const pricing = orders.chapters.find((c) => c.hunkIds.some((id) => orders.hunks.find((h) => h.id === id)!.path === 'src/pricing/price.ts'))!;
    const small = await open(`${ordersPr}/${pricing.id}`, phone);
    expect(await small.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await context.close();
  });
});

describe('the parts of a huge PR in the browser', () => {
  const ledgerPr = '/acme/ledger/pull/31';

  it('draws the parts, brings out the links of the one pointed at, and leads from a card to its chapters', async () => {
    const page = await open(ledgerPr);
    expect(await page.isVisible('#structure .structure-drawing.parts')).toBe(true);
    const boxes = await page.$$eval('#structure .part-card', (cards) => cards.map((card) => card.getBoundingClientRect().toJSON() as DOMRect));
    expect(boxes).toHaveLength(3);
    for (const box of boxes) expect(box.width).toBe(230);
    await page.hover('#structure .part-card[data-node="P2"]');
    expect(await page.$$eval('#structure .node-card.hot', (cards) => cards.map((card) => (card as HTMLElement).dataset.node).sort())).toEqual(['P1', 'P2']);
    await page.click('#structure .part-card[data-node="P3"]');
    await page.waitForURL(/#part-3$/);
    expect(await page.$eval('#part-3', (item) => item.matches(':target'))).toBe(true);
    await page.click('#part-3 .part-chapters a >> nth=0');
    await page.waitForURL(/\/acme\/ledger\/pull\/31\/C\d+$/);
    await context.close();
  });

  it('lists the parts and their chapters on a phone, without the drawing', async () => {
    const page = await open(ledgerPr, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    expect(await page.isVisible('#structure .structure-drawing')).toBe(false);
    expect(await page.$$eval('#structure .parts-list > li', (items) => items.filter((item) => item.checkVisibility()).length)).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await context.close();
  });
});

describe('the syntax analysis in the browser', () => {
  const billingPr = '/acme/billing/pull/21';
  const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const taxRate = () => billing.symbols!.find((s) => s.qname === 'taxRate')!;
  const chapterOf = (hunkId: string) => billing.chapters.find((c) => c.hunkIds.includes(hunkId))!.id;

  it('opens who uses a definition from its hunk, and follows a user to its chapter', async () => {
    const hunk = taxRate().hunkIds[0]!;
    const page = await open(`${billingPr}/${chapterOf(hunk)}`);
    const usedBy = `#used-by-${hunk}`;
    expect(await page.isVisible(`${usedBy} ul`)).toBe(false);
    await page.click(`${usedBy} summary`);
    expect(await page.isVisible(`${usedBy} ul`)).toBe(true);
    const user = billing.symbols!.find((s) => s.qname === 'summaryLine')!.hunkIds[0]!;
    await page.click(`${usedBy} a:has(code:text-is("summaryLine"))`);
    await page.waitForURL(new RegExp(`/${chapterOf(user)}#hunk-${user}$`));
    await page.waitForFunction((id) => {
      const box = document.getElementById(`hunk-${id}`)?.getBoundingClientRect();
      return box !== undefined && box.top >= 0 && box.top < window.innerHeight;
    }, user);
  });

  it('keeps the list of users open when the page changes in place', async () => {
    const hunk = taxRate().hunkIds[0]!;
    const page = await open(`${billingPr}/${chapterOf(hunk)}`);
    await page.click(`#used-by-${hunk} summary`);
    const split = '.toolbar form:has(input[name="split"]) button.toggle';
    await page.click(split);
    await page.waitForSelector(`${split}[aria-pressed="true"]`);
    expect(await page.$eval(`#used-by-${hunk}`, (details) => (details as HTMLDetailsElement).open)).toBe(true);
    await page.click(split);
    await page.waitForSelector(`${split}[aria-pressed="false"]`);
  });

  it('finds a file by the name of a definition as you type', async () => {
    const page = await open(`${billingPr}/files`);
    await page.fill('#file-filter', 'regionsOf');
    await page.waitForURL(/files\?q=regionsOf$/);
    await page.waitForFunction(() => document.querySelectorAll('#file-list .symbol-hits li').length === 1);
    expect(await page.textContent('#file-list .symbol-hits')).toContain('regionsOf');
  });

  it('fits the outline, the hunk heads and the moved code on a phone, in light and dark', async () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const chapter of billing.chapters.filter((c) => c.kind === 'change')) {
        const page = await open(`${billingPr}/${chapter.id}`, { ...phone, colorScheme });
        await page.waitForLoadState('networkidle');
        for (const details of await page.$$('.hunk-head details.used-by')) await details.evaluate((d) => ((d as HTMLDetailsElement).open = true));
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${chapter.id} ${colorScheme}`).toBeLessThanOrEqual(390);
        await context.close();
      }
    }
  });

  it('wraps long definition names in the outline on a phone instead of widening the page', async () => {
    const chapter = chapterOf(taxRate().hunkIds[0]!);
    const page = await open(`${billingPr}/${chapter}`, phone);
    const long = 'GoogleCalendarCreateEventService.findFirstOccurrenceAsListedBySync';
    await page.evaluate((name) => {
      for (const code of document.querySelectorAll('.outline li > code:not(.declaration), .outline .users code')) code.textContent = name;
    }, long);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  it('opens who uses a definition with JavaScript turned off', async () => {
    const hunk = taxRate().hunkIds[0]!;
    const page = await open(`${billingPr}/${chapterOf(hunk)}`, { javaScriptEnabled: false });
    await page.click(`#used-by-${hunk} summary`);
    expect(await page.isVisible(`#used-by-${hunk} ul`)).toBe(true);
    expect(await page.isVisible('.outline .users')).toBe(true);
  });
});

describe('the data model in the browser', () => {
  it('shows the tables a schema change touches above the schema, on a phone and in dark mode', async () => {
    const chapter = schema.chapters.find((c) => c.hunkIds.some((id) => schema.hunks.find((h) => h.id === id)!.path === 'prisma/schema.prisma'))!;
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await open(`/acme/shop/pull/52/${chapter.id}`, { viewport: { width: 390, height: 800 }, colorScheme });
      const card = page.locator('.schema');
      await card.scrollIntoViewIfNeeded();
      expect(await card.isVisible()).toBe(true);
      expect(await page.locator('.schema-box').count()).toBe(4);
      expect(await card.locator('.tag-warn').allTextContents()).toContain('drops stored data');
      expect(await page.evaluate(() => document.documentElement.scrollWidth), colorScheme).toBeLessThanOrEqual(390);
      // The migration is in the same chapter, right there to check against the schema.
      expect(await page.locator('.file-head', { hasText: 'migration.sql' }).count()).toBe(1);
      await context.close();
    }
  });
});
