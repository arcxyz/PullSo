// Starts PullSo's web server on a throwaway store with a demo tour, to look at the pages
// without GitHub or Claude: `npm run demo`, then open the printed link. A few seconds
// later "Claude" writes the first chapter, so the page updates itself.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TourStore } from '../plugin/src/core/store.ts';
import { startServer, tourUrl } from '../plugin/src/server/index.ts';
import { demoHeadFile, demoTour, narrateFirstChapter } from '../test/fixtures/demo-tour.ts';
import { ciHeadFile, ciTour } from '../test/fixtures/ci-tour.ts';
import { docsFileBytes, docsHeadFile, docsTour } from '../test/fixtures/docs-tour.ts';
import { drizzleTour } from '../test/fixtures/drizzle-tour.ts';
import { mapTour } from '../test/fixtures/map-tour.ts';
import { partsTour } from '../test/fixtures/parts-tour.ts';
import { schemaTour } from '../test/fixtures/schema-tour.ts';
import { narrateApiChapter, symbolsHeadFile, symbolsTour } from '../test/fixtures/symbols-tour.ts';

const store = new TourStore(join(mkdtempSync(join(tmpdir(), 'pullso-demo-')), 'pullso.db'));
const prepared = demoTour();
store.save(prepared);
// A second PR shows rendered Markdown, images and package changes.
const docs = docsTour();
store.save(docs);
// A third shows the chapter map, test coverage and an exported signature that changed.
const linked = mapTour();
store.save(linked);
// A PR too big to draw chapter by chapter shows its parts.
const huge = partsTour();
store.save(huge);
// Another is read with the syntax analysis: what each hunk changes by name, and who uses it.
// Its API chapter has a sequence that says how the PR changes each step.
const parsed = await symbolsTour();
store.save(parsed);
const narrated = narrateApiChapter(store, parsed.tour);
// As if the PR had new commits since an earlier tour: the page marks what is new in the narration.
const api = Object.keys(narrated.narrations)[0]!;
store.update({
  ...narrated,
  previous: { id: `${narrated.id.split('/').slice(0, 3).join('/')}/1a2b3c4d5e6f`, headSha: '1a2b3c4d5e6f'.padEnd(40, '0') },
  narrations: { ...narrated.narrations, [api]: { ...narrated.narrations[api]!, news: { points: [0], reviewFocus: [], tests: [], visual: true } } },
});
// Another changes what CI and agents may do.
const ci = await ciTour();
store.save(ci);
// And two change the data model, shown as tables: a Prisma schema with its migration, and
// Drizzle tables with the migration and snapshot drizzle-kit generated.
const schema = await schemaTour();
store.save(schema);
const drizzle = await drizzleTour();
store.save(drizzle);
const server = await startServer({
  store,
  version: 'demo',
  port: Number(process.env.PULLSO_PORT ?? 4410),
  headFile: async (tour, path) => (await docsHeadFile(tour, path)) ?? (await symbolsHeadFile(tour, path)) ?? (await ciHeadFile(tour, path)) ?? demoHeadFile(tour, path),
  fileBytes: docsFileBytes,
});
console.log(`PullSo demo: ${tourUrl(server.url, prepared.tour)}`);
console.log(`Documents, images and packages: ${tourUrl(server.url, docs.tour)}`);
console.log(`Chapter map and test coverage: ${tourUrl(server.url, linked.tour)}`);
console.log(`Read with the syntax analysis: ${tourUrl(server.url, parsed.tour)}`);
console.log(`The parts of a huge PR: ${tourUrl(server.url, huge.tour)}`);
console.log(`The data model: ${tourUrl(server.url, schema.tour)}`);
console.log(`The data model with Drizzle: ${tourUrl(server.url, drizzle.tour)}`);
console.log(`What CI and agents can do: ${tourUrl(server.url, ci.tour)}`);

const delay = Number(process.env.DEMO_NARRATE_AFTER_MS ?? 4000);
setTimeout(() => {
  narrateFirstChapter(store, prepared.tour);
  console.log('Wrote the narration of C1.');
}, delay);
