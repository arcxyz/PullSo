// Checks every page of every fixture tour must pass, whatever a change was about: nothing
// axe-core finds against WCAG 2.2 AA and its best practices, in light and dark; no sideways
// scrolling at phone, tablet or desktop width; no text cut off; and a visible keyboard focus
// on every stop. A new fixture's pages are checked as soon as it is saved below.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AxeResults, RunOptions } from 'axe-core';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TourStore, type Tour } from '../../plugin/src/core/index.ts';
import { startServer, type RunningServer } from '../../plugin/src/server/index.ts';
import { demoHeadFile, demoTour, narrateFirstChapter } from '../fixtures/demo-tour.ts';
import { ciHeadFile, ciTour } from '../fixtures/ci-tour.ts';
import { docsFileBytes, docsHeadFile, docsTour } from '../fixtures/docs-tour.ts';
import { drizzleTour } from '../fixtures/drizzle-tour.ts';
import { mapTour } from '../fixtures/map-tour.ts';
import { partsTour } from '../fixtures/parts-tour.ts';
import { schemaTour } from '../fixtures/schema-tour.ts';
import { narrateApiChapter, symbolsHeadFile, symbolsTour } from '../fixtures/symbols-tour.ts';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const AXE_OPTIONS: RunOptions = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] };
const PHONE = 390;
const TABLET = 748;
const DESKTOP = 1280;
/** Pages checked at once, each in its own browser context. */
const WORKERS = 4;
/** A page for a PR with no tour: it answers 404 on purpose. */
const MISSING = '/acme/none/pull/1';

let dir: string;
let store: TourStore;
let server: RunningServer;
let browser: Browser;
const paths = ['/', MISSING];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pullso-checks-'));
  store = new TourStore(join(dir, 'tours.db'));
  const tours: Tour[] = [];
  for (const prepared of [demoTour(), docsTour(), mapTour(), partsTour(), await symbolsTour(), await ciTour(), await schemaTour(), await drizzleTour()]) {
    store.save(prepared);
    tours.push(prepared.tour);
  }
  // Narrated chapters too, with their points, tests and diagrams.
  narrateFirstChapter(store, tours[0]!);
  narrateApiChapter(store, tours[4]!);
  for (const tour of tours) {
    const base = `/${tour.pr.owner}/${tour.pr.repo}/pull/${tour.pr.number}`;
    paths.push(base, `${base}/files`, `${base}/summary`, ...tour.chapters.map((c) => `${base}/${c.id}`));
  }
  server = await startServer({
    store,
    port: 0,
    headFile: async (t, path) => (await docsHeadFile(t, path)) ?? (await symbolsHeadFile(t, path)) ?? (await ciHeadFile(t, path)) ?? demoHeadFile(t, path),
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

/**
 * Opens every page in turn, a few at a time, and gathers what `check` reports for each, along
 * with script errors and failed requests. A problem found on many pages, like one in the
 * chapter list, is reported once with how many pages have it.
 */
async function eachPage(options: BrowserContextOptions, check: (page: Page, path: string) => Promise<string[]>): Promise<string[]> {
  const queue = [...paths];
  const found = new Map<string, string[]>();
  const problems = {
    push: (...lines: string[]) => {
      for (const line of lines) {
        const [path, problem] = [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)];
        found.set(problem, [...(found.get(problem) ?? []), path]);
      }
    },
  };
  await Promise.all(
    Array.from({ length: WORKERS }, async () => {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      let path = '';
      page.on('pageerror', (error) => problems.push(`${path}: script error ${error.message}`));
      page.on('response', (response) => {
        const missing = response.status() === 404 && new URL(response.url()).pathname === MISSING;
        if (response.status() >= 400 && !missing) problems.push(`${path}: ${response.status()} ${response.url()}`);
      });
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        path = next;
        await page.goto(`${server.url}${path}`);
        problems.push(...(await check(page, path)).map((problem) => `${path}: ${problem}`));
      }
      await context.close();
    }),
  );
  return [...found]
    .map(([problem, pages]) => `${problem}, on ${pages.length === 1 ? pages[0] : `${pages.length} pages like ${pages.sort()[0]}`}`)
    .sort();
}

const axeProblems = async (page: Page): Promise<string[]> => {
  await page.evaluate(AXE);
  const results = await page.evaluate((options) => (window as unknown as { axe: { run: (context: Document, options: RunOptions) => Promise<AxeResults> } }).axe.run(document, options), AXE_OPTIONS);
  return results.violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} (${violation.help}) at ${node.target.join(' ')}`));
};

describe('every page', () => {
  it('has nothing axe-core finds against WCAG 2.2 AA, in light and dark and on a phone', async () => {
    const problems = [
      ...(await eachPage({ viewport: { width: DESKTOP, height: 900 }, colorScheme: 'light' }, axeProblems)).map((p) => `light ${p}`),
      ...(await eachPage({ viewport: { width: DESKTOP, height: 900 }, colorScheme: 'dark' }, axeProblems)).map((p) => `dark ${p}`),
      ...(await eachPage({ viewport: { width: PHONE, height: 800 }, colorScheme: 'light' }, axeProblems)).map((p) => `phone ${p}`),
    ];
    expect(problems).toEqual([]);
  }, 180_000);

  it('never scrolls sideways at phone, tablet or desktop width', async () => {
    const problems: string[] = [];
    for (const width of [PHONE, TABLET, DESKTOP]) {
      problems.push(
        ...(await eachPage({ viewport: { width, height: 900 } }, async (page) => {
          const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
          return scroll > width ? [`${scroll} px wide at ${width} px`] : [];
        })),
      );
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('cuts no text off, on a phone or a desktop', async () => {
    const problems: string[] = [];
    for (const width of [PHONE, DESKTOP]) {
      problems.push(
        ...(await eachPage({ viewport: { width, height: 900 } }, (page) =>
          page.evaluate((width) => {
            const cut: string[] = [];
            const walk = (root: Document | ShadowRoot) => {
              for (const element of root.querySelectorAll('*')) {
                if (element.shadowRoot) walk(element.shadowRoot);
                // Text hidden for screen readers only sits in a 1 px box on purpose.
                if (element.clientWidth <= 1 || element.clientHeight <= 1 || !element.textContent?.trim()) continue;
                const style = getComputedStyle(element);
                const hides = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
                const wide = hides(style.overflowX) && element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== 'ellipsis';
                const tall = hides(style.overflowY) && element.scrollHeight > element.clientHeight + 1 && style.webkitLineClamp === 'none';
                if (wide || tall) cut.push(`"${element.textContent.trim().slice(0, 40)}" cut off in <${element.tagName.toLowerCase()} class="${element.className}"> at ${width} px`);
              }
            };
            walk(document);
            return cut;
          }, width),
        )),
      );
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('shows where the keyboard focus is on every stop', async () => {
    const problems = await eachPage({ viewport: { width: DESKTOP, height: 900 } }, async (page) => {
      const hidden: string[] = [];
      const seen = new Set<string>();
      // Tab until the focus comes back to a stop it has been on, or leaves the page.
      for (let stop = 0; stop < 200; stop++) {
        await page.keyboard.press('Tab');
        const focus = await page.evaluate(() => {
          let element = document.activeElement;
          while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
          if (!element || element === document.body) return undefined;
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          return {
            name: `<${element.tagName.toLowerCase()} class="${element.className}">${(element.textContent ?? '').trim().slice(0, 30)}`,
            at: `${Math.round(box.left)},${Math.round(box.top + scrollY)}`,
            shown: box.width > 0 && box.height > 0 && ((style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none'),
          };
        });
        if (!focus || seen.has(`${focus.name}@${focus.at}`)) break;
        seen.add(`${focus.name}@${focus.at}`);
        if (!focus.shown) hidden.push(`no visible focus on ${focus.name}`);
      }
      return hidden;
    });
    expect(problems).toEqual([]);
  }, 120_000);
});
