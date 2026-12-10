// The local web server: it renders every tour page as HTML, takes the reader's forms, and
// tells open pages over server-sent events when the tour changes. Nothing is compiled.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { csrf } from 'hono/csrf';
import { streamSSE } from 'hono/streaming';
import { readUiTranslation, renderChecks, uiTranslationUpdatedAt, type Tour, type TourStore } from '../core/index.ts';
import { fileVersions, widenHunk, type FileVersions, type WidenedHunk } from '../core/patch.ts';
import { chapterShape, type ChapterShape } from '../core/parts.ts';
import { chapterMap, codeChapters } from '../core/visuals.ts';
import { fileSeen, hunksToShow, IMAGE_TYPES, parseMore, type Prefs } from '../views/chapter.ts';
import { diffStyles } from '../views/diff.ts';
import type { Html } from '../views/html.ts';
import { tourLinks, type Assets, type PageContext } from '../views/layout.ts';
import { homePage, missingTourPage, tourPage, type TourView } from '../views/pages.ts';
import { isMarkdownPath, renderProseHunk, type ProseContext } from '../views/prose.ts';
import { nextUnreviewed, type ReviewState } from '../views/sidebar.ts';
import { makeTexts, type Texts } from '../views/texts.ts';

export interface AppOptions {
  store: TourStore;
  version?: string;
  /** Which code this server runs (see `codeHash`), so a second PullSo process can tell whether to reuse it. */
  code?: string;
  /**
   * Reads a changed file at the PR's head, for "More context" around a hunk and to render a
   * changed Markdown file. Without it the link is not shown and Markdown shows as source.
   */
  headFile?: (tour: Tour, path: string) => Promise<string | undefined>;
  /** Reads a file's bytes at the PR's base or head, to show images. Without it images are not shown. */
  fileBytes?: (tour: Tour, side: 'base' | 'head', path: string) => Promise<Uint8Array | undefined>;
}

interface StaticFile {
  body: string | Uint8Array;
  type: string;
  hash: string;
}

const hashOf = (body: string | Uint8Array) => createHash('sha256').update(body).digest('base64url').slice(0, 12);

/** Static files, read once: the page's CSS and script, the icon, and htmx from node_modules. */
async function loadStatic(): Promise<Map<string, StaticFile>> {
  const dir = new URL('../../static/', import.meta.url);
  const require = createRequire(import.meta.url);
  const files: Array<[string, string | Uint8Array, string]> = [
    ['app.css', readFileSync(new URL('app.css', dir), 'utf8'), 'text/css; charset=utf-8'],
    ['app.js', readFileSync(new URL('app.js', dir), 'utf8'), 'text/javascript; charset=utf-8'],
    ['favicon.svg', readFileSync(new URL('favicon.svg', dir), 'utf8'), 'image/svg+xml'],
    ['prose.css', readFileSync(new URL('prose.css', dir), 'utf8'), 'text/css; charset=utf-8'],
    ['htmx.js', readFileSync(require.resolve('htmx.org/dist/htmx.min.js'), 'utf8'), 'text/javascript; charset=utf-8'],
    ['diffs.css', (await diffStyles()).css, 'text/css; charset=utf-8'],
  ];
  return new Map(files.map(([name, body, type]) => [name, { body, type, hash: hashOf(body) }]));
}

const PREFS = { testsFirst: 'prefs.testsFirst', hideComments: 'prefs.hideComments', split: 'prefs.split', renderDocs: 'prefs.renderDocs' } as const;

/**
 * What a page may load: only PullSo's own scripts, styles and images (plus the data: images
 * of rendered diagrams). Text from a PR is escaped or sanitized before it reaches a page; this
 * is the second wall, should anything slip through.
 */
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** A repository file served as an image: never a page, and an SVG in it runs nothing. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** Rendered Markdown hunks kept, since a tour never changes (least recently used dropped first). */
const PROSE_CACHE = 300;
/** Markdown files bigger than this show as source: rendering them would hold up the page. */
const MAX_PROSE_BYTES = 512_000;

/** How the chapters connect, kept by tour and chapters (oldest dropped first). */
const SHAPE_CACHE = 20;

/** Only pages served to this machine: a page on another site must not read tours through DNS tricks. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function createApp(options: AppOptions): Hono {
  const { store } = options;
  const app = new Hono();
  const statics = loadStatic();

  app.use('*', async (c, next) => {
    const host = new URL(c.req.url).hostname;
    if (!LOCAL_HOSTS.has(host)) return c.text('PullSo only answers on 127.0.0.1.', 403);
    await next();
  });
  // Forms only from PullSo's own pages.
  app.use('*', csrf());
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('Referrer-Policy', 'no-referrer');
    if (c.res.headers.get('Content-Type')?.startsWith('text/html')) c.res.headers.set('Content-Security-Policy', PAGE_CSP);
  });

  const context = async (language: string | undefined): Promise<PageContext> => {
    const files = await statics;
    const url = (name: string) => `/static/${name}?v=${files.get(name)!.hash}`;
    const assets: Assets = { css: url('app.css'), js: url('app.js'), htmx: url('htmx.js'), icon: url('favicon.svg'), prose: url('prose.css') };
    return { texts: makeTexts(language, language ? readUiTranslation(store, language).strings : {}), assets };
  };
  const prefs = (): Prefs => ({
    testsFirst: store.getSetting(PREFS.testsFirst) === '1',
    hideComments: store.getSetting(PREFS.hideComments) === '1',
    split: store.getSetting(PREFS.split) === '1',
    // Markdown shows rendered unless the reader turned it off.
    renderDocs: store.getSetting(PREFS.renderDocs) !== '0',
  });
  const send = async (c: Context, view: Html, status: 200 | 404 = 200) => c.html(await view, status);

  /** Changes whenever an open page of this PR should refresh: new tour, narration, or UI texts. */
  const stamp = (prKey: string) => {
    const tour = store.latest(prKey);
    if (!tour) return 'none';
    return `${tour.id}|${store.updatedAt(tour.id) ?? ''}|${tour.language ? (uiTranslationUpdatedAt(store, tour.language) ?? '') : ''}`;
  };
  const live = (prKey: string, events: string) => `${events}?since=${encodeURIComponent(stamp(prKey))}`;

  app.get('/static/:file', async (c) => {
    const file = (await statics).get(c.req.param('file'));
    if (!file) return c.notFound();
    const fresh = c.req.query('v') === file.hash;
    c.header('Content-Type', file.type);
    c.header('Cache-Control', fresh ? 'public, max-age=31536000, immutable' : 'no-cache');
    return c.body(file.body as string);
  });

  // A small JSON API, for scripts and for a second PullSo process checking this one.
  app.get('/api/health', (c) => c.json({ ok: true, app: 'pullso', version: options.version ?? 'dev', code: options.code ?? 'dev', pid: process.pid }));
  app.get('/api/tours', (c) => c.json(store.list()));
  for (const route of ['/api/tours/:owner/:repo/:number', '/api/tours/:owner/:repo/:number/:sha'] as const) {
    app.get(route, (c) => {
      const { owner, repo, number, sha } = c.req.param() as { owner: string; repo: string; number: string; sha?: string };
      const tour = sha ? store.get(`${owner}/${repo}/${number}/${sha}`) : store.latest(`${owner}/${repo}/${number}`);
      if (!tour) return c.json({ error: 'No tour for this PR yet. Run /pullso:tour with its URL in Claude Code.' }, 404);
      return c.json({ tour, progress: store.progress(tour), checks: renderChecks(tour), updatedAt: store.updatedAt(tour.id) });
    });
  }
  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  app.get('/', async (c) => send(c, homePage(await context(store.getSetting('language')), store.list())));

  // Reader preferences, from the toggles above a chapter's diff.
  app.post('/settings', async (c) => {
    const form = await c.req.parseBody();
    for (const [field, key] of Object.entries(PREFS)) {
      if (form[field] === '1' || form[field] === '0') store.setSetting(key, form[field]);
    }
    const back = typeof form.back === 'string' && form.back.startsWith('/') && !form.back.startsWith('//') ? form.back : '/';
    return c.redirect(back, 303);
  });

  const PR = '/:owner/:repo/pull/:number{[0-9]+}';
  const prKeyOf = (c: Context) => `${c.req.param('owner')}/${c.req.param('repo')}/${c.req.param('number')}`;
  const base = (c: Context) => `/${prKeyOf(c).replace(/\/(\d+)$/, '/pull/$1')}`;
  const reviewState = (tour: Tour): ReviewState => {
    const marks = store.marks(tour);
    return { marks, progress: store.progress(tour, marks), notes: store.notes(tour) };
  };
  const show = async (c: Context, tour: Tour, view: TourView, state = reviewState(tour)) => {
    // So Claude can tell which page the reader has open (the current_view tool).
    store.viewPage(tour, view.kind === 'chapter' ? view.data.chapter.id : view.kind);
    return send(c, tourPage(await context(tour.language), tour, state, view, live(prKeyOf(c), tourLinks(tour).events)));
  };
  /** A path on this PR's pages to come back to after a form, or the overview. */
  const backTo = (c: Context, back: unknown) => (typeof back === 'string' && back.startsWith(`${base(c)}/`) && !back.includes('//') ? back : base(c));

  // Which chapter uses what another defines, the shape that makes and where its drawing goes:
  // worked out from the code chapters' lines, again only when the tour's chapters change
  // (arranging moves hunks). ELK lays the drawing out in a promise; pages share it.
  const shapes = new Map<string, Promise<ChapterShape>>();
  const shapeOf = (tour: Tour): Promise<ChapterShape> => {
    const key = createHash('sha256')
      .update(`${tour.id}|${tour.chapters.map((c) => `${c.id}:${c.kind}:${c.hunkIds.join(',')}`).join(';')}`)
      .digest('base64url');
    const cached = shapes.get(key);
    if (cached) return cached;
    const shape = chapterShape(tour, chapterMap(tour, store.lines(tour.id, codeChapters(tour).flatMap((c) => c.hunkIds))));
    shapes.set(key, shape);
    if (shapes.size > SHAPE_CACHE) shapes.delete(shapes.keys().next().value!);
    return shape;
  };

  app.get(PR, async (c) => {
    const tour = store.latest(prKeyOf(c));
    if (!tour) {
      const ctx = await context(store.getSetting('language'));
      const prUrl = `https://github.com/${c.req.param('owner')}/${c.req.param('repo')}/pull/${c.req.param('number')}`;
      return send(c, missingTourPage(ctx, live(prKeyOf(c), `${base(c)}/events`), prUrl), 404);
    }
    return show(c, tour, { kind: 'overview', shape: await shapeOf(tour) });
  });

  app.get(`${PR}/files`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    if (!tour) return c.redirect(base(c), 303);
    return show(c, tour, { kind: 'files', query: (c.req.query('q') ?? '').slice(0, 200) });
  });

  app.get(`${PR}/summary`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    if (!tour) return c.redirect(base(c), 303);
    return show(c, tour, { kind: 'summary' });
  });

  // Live updates while Claude writes the narration. Polls the shared store, so it also sees
  // tours written by another Claude Code session's PullSo process.
  app.get(`${PR}/events`, (c) => {
    const prKey = prKeyOf(c);
    const since = c.req.header('Last-Event-ID') ?? c.req.query('since');
    return streamSSE(c, async (stream) => {
      let alive = true;
      stream.onAbort(() => {
        alive = false;
      });
      let last = since ?? stamp(prKey);
      while (alive) {
        const now = stamp(prKey);
        if (now !== last) {
          last = now;
          await stream.writeSSE({ event: 'updated', id: now, data: now });
        }
        await stream.sleep(1000);
      }
    });
  });

  // H12 links straight to the chapter that holds hunk H12.
  app.get(`${PR}/:hunk{H[0-9]+}`, (c) => {
    const tour = store.latest(prKeyOf(c));
    const hunk = c.req.param('hunk');
    const chapter = tour?.chapters.find((ch) => ch.hunkIds.includes(hunk));
    return c.redirect(chapter ? `${base(c)}/${chapter.id}#hunk-${hunk}` : base(c), 302);
  });

  app.get(`${PR}/:chapter{C[0-9]+}`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const chapter = tour?.chapters.find((ch) => ch.id === c.req.param('chapter'));
    // A tour rebuilt for new commits can have other chapters: start again from its overview.
    if (!tour || !chapter) return c.redirect(base(c), 303);
    const open = new Set((c.req.query('open') ?? '').split(',').filter((id) => /^F\d+$/.test(id)));
    const state = reviewState(tour);
    const { ids, missing } = hunksToShow(tour, chapter, open, state.marks);
    const url = new URL(c.req.url);
    const lines = store.lines(tour.id, ids);
    const more = parseMore(c.req.query('more'));
    const widened = await widen(tour, ids, lines, more);
    const reader = prefs();
    const docs = reader.renderDocs ? await prose(tour, ids, (await context(tour.language)).texts) : new Map<string, string>();
    return show(
      c,
      tour,
      {
        kind: 'chapter',
        data: {
          chapter,
          lines,
          missing,
          prefs: reader,
          open,
          url: `${url.pathname}${url.search}`,
          more,
          widened,
          canWiden: Boolean(options.headFile),
          docs,
          canShowImages: Boolean(options.fileBytes),
        },
      },
      state,
    );
  });

  // The change at the top of the reader's window, sent by app.js as they scroll a chapter, so
  // Claude can answer about "this change" (the current_view tool). Not a form: one from a page
  // of an older tour is dropped.
  app.post(`${PR}/view`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const form = await c.req.parseBody();
    const chapter = tour?.chapters.find((ch) => ch.id === form.chapter);
    if (tour && chapter && typeof form.hunk === 'string' && chapter.hunkIds.includes(form.hunk)) store.viewHunk(tour, chapter.id, form.hunk);
    return c.body(null, 204);
  });

  // "Mark reviewed and continue" goes on to the next chapter not reviewed yet, or to the
  // summary once every chapter is; "not reviewed" stays.
  app.post(`${PR}/:chapter{C[0-9]+}/reviewed`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const id = c.req.param('chapter');
    if (!tour?.chapters.some((ch) => ch.id === id)) return c.redirect(base(c), 303);
    const form = await c.req.parseBody();
    store.setReviewed(tour, id, form.reviewed !== '0');
    if (form.next !== '1') return c.redirect(`${base(c)}/${id}`, 303);
    const next = nextUnreviewed(tour, store.progress(tour), id);
    return c.redirect(next ? `${base(c)}/${next.id}` : `${base(c)}/summary`, 303);
  });

  /** Hunks shown with the extra unchanged lines the reader asked for, read from the head file. */
  const widen = async (tour: Tour, ids: string[], lines: Map<string, string[]>, more: Map<string, number>) => {
    const widened = new Map<string, WidenedHunk>();
    if (!options.headFile) return widened;
    for (const [hunkId, count] of more) {
      const hunk = tour.hunks.find((h) => h.id === hunkId);
      const file = hunk && tour.files.find((f) => f.id === hunk.fileId);
      const body = lines.get(hunkId);
      if (!hunk || !file || !body || !ids.includes(hunkId) || (file.status !== 'modified' && file.status !== 'renamed')) continue;
      const head = await options.headFile(tour, file.path);
      if (head === undefined) continue;
      const neighbours = tour.hunks.filter((h) => h.fileId === hunk.fileId && h.id !== hunk.id);
      widened.set(hunkId, widenHunk(hunk, body, head, count, neighbours));
    }
    return widened;
  };

  const proseCache = new Map<string, Promise<string | undefined>>();

  /**
   * The Markdown hunks among `ids`, rendered (see views/prose.ts), by hunk id. Both versions
   * of the file come from its head and the diff, so no base is read; a file that cannot be
   * read, or whose diff does not fit its head, is left out and shows as source.
   */
  const prose = async (tour: Tour, ids: string[], texts: Texts) => {
    const docs = new Map<string, string>();
    const links = tourLinks(tour);
    const labels: ProseContext['labels'] = {
      before: texts.t('prose.before'),
      after: texts.t('prose.after'),
      diagram: texts.t('prose.diagram'),
      diagramSource: texts.t('prose.diagramSource'),
      comment: texts.t('prose.comment'),
      invisible: texts.t('prose.invisible'),
      removedHtml: texts.t('prose.removedHtml'),
      remoteImage: (alt, host) => texts.t('prose.remoteImage', { alt, host }),
    };
    const changed = new Set(tour.files.map((f) => f.path));
    const shown = new Set(ids);
    for (const file of tour.files) {
      if (file.binary || !isMarkdownPath(file.path) || !file.hunkIds.some((id) => shown.has(id))) continue;
      let versions: Promise<FileVersions | undefined> | undefined;
      const read = () =>
        (versions ??= (async () => {
          const head = file.status === 'added' || file.status === 'removed' ? undefined : await options.headFile?.(tour, file.path);
          if (head === undefined && file.status !== 'added' && file.status !== 'removed') return undefined;
          const all = store.lines(tour.id, file.hunkIds);
          const hunks = tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: all.get(h.id) ?? [] }));
          const versions = fileVersions(file, hunks, head);
          return (versions?.base?.length ?? 0) > MAX_PROSE_BYTES || (versions?.head?.length ?? 0) > MAX_PROSE_BYTES ? undefined : versions;
        })());
      const ctx: ProseContext = { path: file.path, blobUrl: links.blob, rawUrl: (path, side) => links.file(side, path), changed, labels };
      for (const hunk of tour.hunks.filter((h) => h.fileId === file.id && shown.has(h.id))) {
        const key = `${tour.id}\0${hunk.id}\0${JSON.stringify({ ...labels, remoteImage: labels.remoteImage('{alt}', '{host}') })}`;
        let rendered = proseCache.get(key);
        if (rendered) proseCache.delete(key);
        else {
          rendered = read().then((v) => (v ? renderProseHunk(v.base, v.head, hunk, ctx) : undefined));
          // A failure is not kept, so the next page load tries again.
          rendered.catch(() => proseCache.delete(key));
        }
        proseCache.set(key, rendered);
        if (proseCache.size > PROSE_CACHE) proseCache.delete(proseCache.keys().next().value!);
        const html = await rendered.catch(() => undefined);
        if (html !== undefined) docs.set(hunk.id, html);
      }
    }
    return docs;
  };

  // An image from the repository at the PR's base or head, for rendered Markdown and for
  // changed images. Only image types, and never as a page.
  app.get(`${PR}/raw/:side{base|head}/*`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const prefix = `${base(c)}/raw/${c.req.param('side')}/`;
    let path: string;
    try {
      path = decodeURIComponent(c.req.path.slice(prefix.length));
    } catch {
      return c.notFound();
    }
    const type = IMAGE_TYPES.get(/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '');
    if (!tour || !options.fileBytes || !type || path.split('/').some((part) => part === '..' || part === '')) return c.notFound();
    const bytes = await options.fileBytes(tour, c.req.param('side') as 'base' | 'head', path);
    if (!bytes) return c.notFound();
    c.header('Content-Type', type);
    c.header('Content-Security-Policy', FILE_CSP);
    // The URL carries the head commit, so a newer push gets a new URL.
    c.header('Cache-Control', 'private, max-age=86400');
    return c.body(bytes as Uint8Array<ArrayBuffer>);
  });

  // A note on one hunk; saving an empty note, or "Delete", removes it.
  app.post(`${PR}/:chapter{C[0-9]+}/note`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const chapter = tour?.chapters.find((ch) => ch.id === c.req.param('chapter'));
    if (!tour || !chapter) return c.redirect(base(c), 303);
    const form = await c.req.parseBody();
    const back = backTo(c, form.back);
    const hunk = typeof form.hunk === 'string' && chapter.hunkIds.includes(form.hunk) ? form.hunk : undefined;
    if (!hunk) return c.redirect(back, 303);
    const text = form.delete === '1' || typeof form.text !== 'string' ? '' : form.text.slice(0, 4000);
    store.setNote(tour, hunk, text);
    return c.redirect(`${back.split('#')[0]}#hunk-${hunk}`, 303);
  });

  // "Seen" on one file marks its hunks in this chapter and folds it; again, unmarks them.
  app.post(`${PR}/:chapter{C[0-9]+}/seen`, async (c) => {
    const tour = store.latest(prKeyOf(c));
    const chapter = tour?.chapters.find((ch) => ch.id === c.req.param('chapter'));
    if (!tour || !chapter) return c.redirect(base(c), 303);
    const form = await c.req.parseBody();
    const hunks = tour.hunks.filter((h) => h.fileId === form.file && chapter.hunkIds.includes(h.id));
    const back = backTo(c, form.back);
    if (!hunks.length) return c.redirect(back, 303);
    const marked = form.seen !== '0';
    // Already in that state (a second click before the page refreshed): nothing to do.
    if (fileSeen(hunks, store.marks(tour)) !== marked) store.markHunks(tour, hunks.map((h) => h.id), marked);
    // Reopening a folded file drops it from ?open, so "seen" folds it right away.
    const url = new URL(back, 'http://localhost');
    const open = (url.searchParams.get('open') ?? '').split(',').filter((id) => id && id !== form.file);
    if (open.length) url.searchParams.set('open', open.join(','));
    else url.searchParams.delete('open');
    return c.redirect(`${url.pathname}${url.search}#file-${hunks[0]!.fileId}`, 303);
  });

  return app;
}

export interface RunningServer {
  url: string;
  port: number;
  /** False when another PullSo process already served this port and we reuse it. */
  owned: boolean;
  close(): Promise<void>;
}

/** The code a PullSo server at `url` runs, or undefined when it is not PullSo or does not say. */
async function runningCode(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { app?: string; code?: string };
    return body.app === 'pullso' ? body.code : undefined;
  } catch {
    return undefined;
  }
}

const PLUGIN_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * A hash of the code this PullSo runs: its sources, its browser files and the package versions
 * it locks. The version in plugin.json does not change between commits, so it cannot tell.
 */
export function codeHash(root = PLUGIN_ROOT): string {
  const hash = createHash('sha256');
  for (const dir of ['src', 'static']) {
    const files = readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    for (const file of files) hash.update(relative(root, file)).update('\0').update(readFileSync(file)).update('\0');
  }
  hash.update(readFileSync(join(root, 'package-lock.json')));
  return hash.digest('base64url').slice(0, 16);
}

function listen(app: Hono, port: number, hostname: string): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port, hostname });
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

/** Ports tried after the preferred one, when other programs or other versions of PullSo hold it. */
const SPARE_PORTS = 9;

/**
 * Starts the local server on 127.0.0.1. Prefers port 4317 (or PULLSO_PORT) so links stay
 * stable. Every PullSo process reads the same store, so when a PullSo running the same code
 * already listens there it is reused. One running other code is not: a Claude Code session
 * started before an update keeps its old PullSo, whose pages do not know what newer tours
 * hold. This one then takes the next free port, which stays the same for its version. Port 0
 * picks any free port.
 */
export async function startServer(options: AppOptions & { port?: number; hostname?: string }): Promise<RunningServer> {
  const hostname = options.hostname ?? '127.0.0.1';
  const preferred = options.port ?? Number(process.env.PULLSO_PORT ?? 4317);
  const code = options.code ?? codeHash();
  const app = createApp({ ...options, code });
  // Load Shiki now, so the first page does not wait for it.
  void diffStyles();
  const running = (server: ServerType): RunningServer => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : preferred;
    return { url: `http://${hostname}:${port}`, port, owned: true, close: () => closeServer(server) };
  };
  const ports = preferred ? Array.from({ length: SPARE_PORTS + 1 }, (_, i) => preferred + i).filter((port) => port <= 65535) : [];
  for (const port of ports) {
    try {
      return running(await listen(app, port, hostname));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
    const existing = `http://${hostname}:${port}`;
    if ((await runningCode(existing)) === code) return { url: existing, port, owned: false, close: async () => {} };
  }
  return running(await listen(app, 0, hostname));
}

function closeServer(server: ServerType): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // Open pages keep a live-update stream; end those too instead of waiting for them.
    if ('closeAllConnections' in server) server.closeAllConnections();
  });
}

export function tourUrl(baseUrl: string, tour: Pick<Tour, 'pr'>): string {
  return `${baseUrl}/${tour.pr.owner}/${tour.pr.repo}/pull/${tour.pr.number}`;
}
