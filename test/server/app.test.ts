import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TourStore, type UiKey } from '../../plugin/src/core/index.ts';
import { codeHash, createApp, startServer } from '../../plugin/src/server/index.ts';
import { demoHeadFile, demoTour, narrateFirstChapter } from '../fixtures/demo-tour.ts';

const dir = mkdtempSync(join(tmpdir(), 'pullso-server-'));
const store = new TourStore(join(dir, 'tours.db'));
const prepared = demoTour();
store.save(prepared);
const { tour } = prepared;
const app = createApp({ store, headFile: demoHeadFile });
const pr = '/acme/shop/pull/7';
const sha = tour.id.split('/')[3]!;
const [c1, c2] = tour.chapters;

/** A form post from one of PullSo's own pages (the browser sends Origin). */
const post = (path: string, fields: Record<string, string>, origin: string | null = 'http://localhost') =>
  app.request(path, {
    method: 'POST',
    body: new URLSearchParams(fields),
    headers: origin ? { Origin: origin } : {},
    redirect: 'manual',
  });

afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('JSON API', () => {
  it('reports health so a second Claude Code session can reuse the server', async () => {
    const response = await app.request('/api/health');
    expect(await response.json()).toMatchObject({ ok: true, app: 'pullso' });
  });

  it('returns the latest tour for a PR, with or without the head SHA', async () => {
    const latest = (await (await app.request('/api/tours/acme/shop/7')).json()) as { tour: { id: string }; checks: string[] };
    expect(latest.tour.id).toBe(tour.id);
    expect(latest.checks.length).toBeGreaterThan(0);
    expect((await app.request(`/api/tours/acme/shop/7/${sha}`)).status).toBe(200);
    expect((await app.request('/api/tours/acme/shop/8')).status).toBe(404);
    expect((await app.request('/api/nothing')).status).toBe(404);
  });
});

describe('what the reader is looking at', () => {
  it('remembers the page and the change at the top of the window, for Claude', async () => {
    const view = () => store.view('acme/shop/7');
    const page = await (await app.request(`${pr}/${c1!.id}`)).text();
    expect(page).toContain(`data-view="${pr}/view"`);
    expect(page).toContain(`data-chapter="${c1!.id}"`);
    expect(view()).toMatchObject({ tourId: tour.id, page: c1!.id });
    expect(view()?.hunkId).toBeUndefined();

    const hunk = c1!.hunkIds.at(-1)!;
    expect((await post(`${pr}/view`, { chapter: c1!.id, hunk })).status).toBe(204);
    expect(view()).toMatchObject({ page: c1!.id, hunkId: hunk });
    // A live refresh of the same page keeps the change; another page forgets it.
    await app.request(`${pr}/${c1!.id}`);
    expect(view()?.hunkId).toBe(hunk);
    await app.request(`${pr}/summary`);
    expect(view()).toMatchObject({ page: 'summary' });
    expect(view()?.hunkId).toBeUndefined();

    // A change that is not in that chapter, or a post from another site, is dropped.
    expect((await post(`${pr}/view`, { chapter: c2!.id, hunk })).status).toBe(204);
    expect(view()?.hunkId).toBeUndefined();
    expect((await post(`${pr}/view`, { chapter: c1!.id, hunk }, 'https://example.com')).status).toBe(403);
    expect(view()).toMatchObject({ page: 'summary' });
  });
});

describe('pages', () => {
  it('renders the overview and every chapter as HTML', async () => {
    const overview = await app.request(pr);
    expect(overview.status).toBe(200);
    expect(overview.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await overview.text()).toContain('Apply discounts before tax');
    for (const chapter of tour.chapters) {
      const response = await app.request(`${pr}/${chapter.id}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(`<link rel="prev"`);
    }
  });

  it('sends an unknown chapter back to the overview', async () => {
    const response = await app.request(`${pr}/C99`, { redirect: 'manual' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(pr);
  });

  it('links a hunk id to the chapter that holds it', async () => {
    const hunk = c1!.hunkIds[0]!;
    const response = await app.request(`${pr}/${hunk}`, { redirect: 'manual' });
    expect(response.headers.get('location')).toBe(`${pr}/${c1!.id}#hunk-${hunk}`);
  });

  it('answers a PR without a tour with a page that waits for one', async () => {
    const response = await app.request('/acme/shop/pull/8');
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('data-live="/acme/shop/pull/8/events?since=none"');
  });

  it('shows a text another version of PullSo wrote into the tour as its key, instead of failing the page', async () => {
    // A Claude Code session started before an update keeps serving pages with its old views,
    // and the store it reads is shared with newer PullSo processes.
    const other = new TourStore(join(dir, 'newer.db'));
    const newer = { key: 'reason.fromANewerPullSo' as UiKey, params: { count: 2 } };
    const chapters = tour.chapters.map((chapter, i) => (i ? chapter : { ...chapter, autoLabel: newer, why: [newer] }));
    other.save({ ...prepared, tour: { ...tour, chapters } });
    try {
      for (const path of [pr, `${pr}/${c1!.id}`]) {
        const response = await createApp({ store: other }).request(path);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('reason.fromANewerPullSo');
      }
    } finally {
      other.close();
    }
  });

  it('lists recent tours on the home page', async () => {
    expect(await (await app.request('/')).text()).toContain(`href="${pr}"`);
  });
});

describe('static files', () => {
  it('caches a file for good only when the link carries its current hash', async () => {
    const page = await (await app.request(pr)).text();
    const href = /href="(\/static\/app\.css\?v=[^"]+)"/.exec(page)?.[1];
    expect(href).toBeDefined();
    const pinned = await app.request(href!);
    expect(pinned.headers.get('cache-control')).toContain('immutable');
    expect(pinned.headers.get('content-type')).toMatch(/^text\/css/);
    expect((await app.request('/static/app.css?v=old')).headers.get('cache-control')).toBe('no-cache');
    expect((await app.request('/static/nope.js')).status).toBe(404);
  });

  it('serves htmx and the diff styles from the installed packages', async () => {
    const page = await (await app.request(`${pr}/${c1!.id}`)).text();
    for (const name of ['htmx.js', 'diffs.css']) {
      const href = new RegExp(`(/static/${name.replace('.', '\\.')}\\?v=[^"]+)"`).exec(page)?.[1];
      expect(href, name).toBeDefined();
      const response = await app.request(href!);
      expect(response.status).toBe(200);
      expect((await response.text()).length).toBeGreaterThan(1000);
    }
  });
});

describe('forms', () => {
  it('marks a chapter reviewed and moves on, or clears it and stays', async () => {
    const done = await post(`${pr}/${c1!.id}/reviewed`, { reviewed: '1', next: '1' });
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe(`${pr}/${c2!.id}`);
    expect(Object.keys(store.progress(tour))).toEqual([c1!.id]);

    const undone = await post(`${pr}/${c1!.id}/reviewed`, { reviewed: '0' });
    expect(undone.headers.get('location')).toBe(`${pr}/${c1!.id}`);
    expect(store.progress(tour)).toEqual({});
  });

  it('goes to the next chapter not reviewed yet, and to the summary once all are', async () => {
    await post(`${pr}/${c2!.id}/reviewed`, { reviewed: '1' });
    const skipped = await post(`${pr}/${c1!.id}/reviewed`, { reviewed: '1', next: '1' });
    expect(skipped.headers.get('location')).toBe(`${pr}/summary`);
    const summary = await (await app.request(`${pr}/summary`)).text();
    expect(summary).toContain('You reviewed every chapter.');
    for (const chapter of [c1!, c2!]) await post(`${pr}/${chapter.id}/reviewed`, { reviewed: '0' });
    expect(store.progress(tour)).toEqual({});
  });

  it('folds a file marked seen, and reviews the chapter once every file is seen', async () => {
    const files = [...new Set(c1!.hunkIds.map((id) => tour.hunks.find((h) => h.id === id)!.fileId))];
    const first = await post(`${pr}/${c1!.id}/seen`, { file: files[0]!, seen: '1', back: `${pr}/${c1!.id}` });
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe(`${pr}/${c1!.id}#file-${files[0]}`);
    const page = await (await app.request(`${pr}/${c1!.id}`)).text();
    expect(page).toContain(`<div class="file seen" id="file-${files[0]}">`);
    expect(page).toContain('1 of 2 files seen');
    expect(store.progress(tour)).toEqual({});

    await post(`${pr}/${c1!.id}/seen`, { file: files[1]!, seen: '1', back: `${pr}/${c1!.id}` });
    expect(Object.keys(store.progress(tour))).toEqual([c1!.id]);

    for (const file of files) await post(`${pr}/${c1!.id}/seen`, { file, seen: '0', back: `${pr}/${c1!.id}` });
    expect(store.progress(tour)).toEqual({});
    expect(store.marks(tour).hunks.size).toBe(0);
  });

  it('keeps a note on a hunk, and deletes it', async () => {
    const hunk = c1!.hunkIds[0]!;
    const saved = await post(`${pr}/${c1!.id}/note`, { hunk, text: 'Is <24.2> right?', back: `${pr}/${c1!.id}?open=F2` });
    expect(saved.headers.get('location')).toBe(`${pr}/${c1!.id}?open=F2#hunk-${hunk}`);
    const page = await (await app.request(`${pr}/${c1!.id}`)).text();
    expect(page).toContain('<div class="hunk-note"><strong>Your note</strong><p>Is &lt;24.2&gt; right?</p></div>');
    expect(await (await app.request(`${pr}/summary`)).text()).toContain('<p>Is &lt;24.2&gt; right?</p>');

    // A hunk of another chapter is refused.
    await post(`${pr}/${c1!.id}/note`, { hunk: c2!.hunkIds[0]!, text: 'x', back: pr });
    expect(store.notes(tour).byHunk.size).toBe(1);

    await post(`${pr}/${c1!.id}/note`, { hunk, text: 'Is <24.2> right?', delete: '1', back: `${pr}/${c1!.id}` });
    expect(store.notes(tour).byHunk.size).toBe(0);
  });

  it('shows more unchanged lines around a hunk when asked', async () => {
    const hunk = tour.hunks.find((h) => h.path === 'src/cart.ts')!;
    const before = await (await app.request(`${pr}/${c1!.id}`)).text();
    expect(before).toContain(`href="${pr}/${c1!.id}?more=${hunk.id}:20#hunk-${hunk.id}"`);
    const after = await (await app.request(`${pr}/${c1!.id}?more=${hunk.id}:20`)).text();
    expect(after).toContain('<code>@@ -1,17 +1,24 @@ export function subtotal(lines: Line[]): number {</code>');
    // The whole file is shown now, so there is nothing more to ask for.
    expect(after).not.toContain(`?more=${hunk.id}:40`);
  });

  it('lists and filters every file of the PR', async () => {
    const all = await (await app.request(`${pr}/files`)).text();
    expect(all).toContain(`${tour.files.length} of ${tour.files.length} files`);
    const some = await (await app.request(`${pr}/files?q=CART`)).text();
    expect(some).toContain(`2 of ${tour.files.length} files`);
    expect(some).toContain('value="CART"');
    expect(some).not.toContain('package-lock.json</a>');
  });

  it('ignores a file that is not in the chapter, and never sends the reader off this PR', async () => {
    const other = tour.files.find((f) => !c1!.hunkIds.some((id) => f.hunkIds.includes(id)))!;
    const response = await post(`${pr}/${c1!.id}/seen`, { file: other.id, seen: '1', back: 'https://evil.example/' });
    expect(response.headers.get('location')).toBe(pr);
    expect(store.marks(tour).hunks.size).toBe(0);
  });

  it('stores reader preferences and returns to the page', async () => {
    const response = await post('/settings', { hideComments: '1', back: `${pr}/${c1!.id}?open=F2` });
    expect(response.headers.get('location')).toBe(`${pr}/${c1!.id}?open=F2`);
    expect(store.getSetting('prefs.hideComments')).toBe('1');
    expect(await (await app.request(`${pr}/${c1!.id}`)).text()).toContain('aria-pressed="true"');
    await post('/settings', { hideComments: '0', back: '/' });
    expect(store.getSetting('prefs.hideComments')).toBe('0');
  });

  it('never redirects to another site after a form', async () => {
    const response = await post('/settings', { testsFirst: '1', back: '//evil.example/' });
    expect(response.headers.get('location')).toBe('/');
    await post('/settings', { testsFirst: '0', back: '/' });
  });

  it('refuses forms posted from another site', async () => {
    expect((await post(`${pr}/${c1!.id}/reviewed`, { reviewed: '1' }, 'https://evil.example')).status).toBe(403);
    expect((await post('/settings', { hideComments: '1' }, null)).status).toBe(403);
    expect(store.progress(tour)).toEqual({});
    expect(store.getSetting('prefs.hideComments')).toBe('0');
  });
});

describe('security', () => {
  it('only answers requests addressed to this machine', async () => {
    const response = await app.request('http://evil.example/api/tours');
    expect(response.status).toBe(403);
    expect((await app.request('http://127.0.0.1:4317/api/health')).status).toBe(200);
  });
});

describe('live updates', () => {
  /** Reads the event stream until the first event, then hangs up. */
  async function firstEvent(path: string): Promise<string> {
    const controller = new AbortController();
    const response = await app.request(path, { signal: controller.signal });
    expect(response.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    try {
      while (!text.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
      }
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
    return text;
  }

  it('tells an open page when the narration changes the tour', async () => {
    const page = await (await app.request(pr)).text();
    const live = /data-live="([^"]+)"/.exec(page)?.[1]?.replaceAll('&amp;', '&');
    expect(live).toMatch(/^\/acme\/shop\/pull\/7\/events\?since=/);
    const waiting = firstEvent(live!);
    narrateFirstChapter(store, store.latest('acme/shop/7')!);
    const event = await waiting;
    expect(event).toContain('event: updated');
    expect(await (await app.request(`${pr}/${c1!.id}`)).text()).toContain('Discounts come off before tax');
  });

  it('tells a page that waits for a tour once the tour exists', async () => {
    expect(await firstEvent('/acme/shop/pull/7/events?since=none')).toContain('event: updated');
  });
});

describe('startServer', () => {
  it('reuses a PullSo server that already listens on the port, so links stay stable', async () => {
    const first = await startServer({ store, port: 0 });
    const second = await startServer({ store, port: first.port });
    try {
      expect(first.owned).toBe(true);
      expect(first.port).toBeGreaterThan(0);
      expect(second).toMatchObject({ owned: false, url: first.url });
      const health = (await (await fetch(`${second.url}/api/health`)).json()) as { app: string; code: string };
      expect(health).toMatchObject({ app: 'pullso', code: codeHash() });
    } finally {
      await second.close();
      await first.close();
    }
  });

  it('leaves a PullSo that runs other code alone, and takes a port of its own that its version keeps', async () => {
    const first = await startServer({ store, port: 0, code: 'old' });
    const second = await startServer({ store, port: first.port, code: 'new' });
    const third = await startServer({ store, port: first.port, code: 'new' });
    try {
      expect(second.owned).toBe(true);
      expect(second.port).not.toBe(first.port);
      expect(third).toMatchObject({ owned: false, url: second.url });
    } finally {
      await Promise.all([third.close(), second.close(), first.close()]);
    }
  });

  it('leaves a PullSo from before servers told their code alone', async () => {
    // What /api/health answered until now: no hash of the code.
    const old: Server = createServer((_, res) => res.end(JSON.stringify({ ok: true, app: 'pullso', version: '0.1.0', pid: 1 })));
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve));
    const port = (old.address() as { port: number }).port;
    const started = await startServer({ store, port });
    try {
      expect(started.owned).toBe(true);
      expect(started.port).not.toBe(port);
    } finally {
      await started.close();
      await new Promise((resolve) => old.close(resolve));
    }
  });
});

describe('codeHash', () => {
  it('changes with any source, browser file or locked package, and only then', () => {
    const root = join(dir, 'plugin');
    mkdirSync(join(root, 'src/views'), { recursive: true });
    mkdirSync(join(root, 'static'), { recursive: true });
    writeFileSync(join(root, 'src/views/page.ts'), 'export const page = 1;\n');
    writeFileSync(join(root, 'static/app.css'), 'body {}\n');
    writeFileSync(join(root, 'package-lock.json'), '{}\n');
    const before = codeHash(root);
    expect(codeHash(root)).toBe(before);
    writeFileSync(join(root, 'src/views/page.ts'), 'export const page = 2;\n');
    const edited = codeHash(root);
    expect(edited).not.toBe(before);
    writeFileSync(join(root, 'static/app.css'), 'body { margin: 0 }\n');
    const styled = codeHash(root);
    expect(styled).not.toBe(edited);
    writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3}\n');
    expect(codeHash(root)).not.toBe(styled);
    expect(codeHash()).toMatch(/^[\w-]{16}$/);
  });
});
