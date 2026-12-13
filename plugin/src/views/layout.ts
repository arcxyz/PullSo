// The page shell every view renders into, and the links between tour pages.
import { createHash } from 'node:crypto';
import type { Tour } from '../core/types.ts';
import { empty, html, type Html } from './html.ts';
import type { Texts } from './texts.ts';

/** URLs of the static files, each with a hash of its contents so browsers can cache it for good. */
export interface Assets {
  css: string;
  js: string;
  htmx: string;
  icon: string;
  /** The stylesheet inside each rendered Markdown document's shadow root. */
  prose: string;
}

/** What every view needs besides its data. */
export interface PageContext {
  texts: Texts;
  assets: Assets;
}

// Morphing keeps what the reader opened (a <details>) when the page refreshes itself.
const HTMX_CONFIG = JSON.stringify({ morphIgnore: ['data-htmx-powered', 'open'] });

export function page(
  ctx: PageContext,
  options: { title: string; body: Html; head?: Html; live?: string | undefined; view?: string | undefined },
): Html {
  return html`<!doctype html>
<html lang="${ctx.texts.locale}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="htmx-config" content="${HTMX_CONFIG}" />
    <title>${options.title}</title>
    <link rel="icon" href="${ctx.assets.icon}" type="image/svg+xml" />
    <link rel="stylesheet" href="${ctx.assets.css}" />
    <script src="${ctx.assets.htmx}" defer></script>
    <script src="${ctx.assets.js}" type="module"></script>
    ${options.head ?? empty}
  </head>
  <body${options.live ? html` data-live="${options.live}"` : empty}${options.view ? html` data-view="${options.view}"` : empty}>
    <a class="skip" href="#content">${ctx.texts.t('app.skip')}</a>
    ${options.body}
  </body>
</html>`;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Links inside one tour. Hunk links open the chapter that holds the hunk, scrolled to it. */
export function tourLinks(tour: Tour, current?: string) {
  const base = `/${tour.pr.owner}/${tour.pr.repo}/pull/${tour.pr.number}`;
  const chapterOf = new Map(tour.chapters.flatMap((c) => c.hunkIds.map((h) => [h, c.id] as const)));
  return {
    base,
    events: `${base}/events`,
    view: `${base}/view`,
    summary: `${base}/summary`,
    files: `${base}/files`,
    chapter: (id: string) => `${base}/${id}`,
    chapterOf: (hunkId: string) => chapterOf.get(hunkId),
    hunk(hunkId: string) {
      const chapter = chapterOf.get(hunkId);
      if (!chapter) return `${base}#hunk-${hunkId}`;
      return chapter === current ? `#hunk-${hunkId}` : `${base}/${chapter}#hunk-${hunkId}`;
    },
    /** GitHub anchors a file in the PR's "Files changed" tab by the SHA-256 of its path. */
    github: (path: string) => `${tour.pr.url}/files#diff-${createHash('sha256').update(path).digest('hex')}`,
    /** A repository file on GitHub at the PR's head. */
    blob: (path: string) => `https://github.com/${tour.pr.owner}/${tour.pr.repo}/blob/${tour.pr.headSha}/${encodePath(path)}`,
    /** An image of the repository at the PR's base or head, served by PullSo (see the server's raw route). */
    file: (side: 'base' | 'head', path: string) => `${base}/raw/${side}/${encodePath(path)}?v=${tour.pr.headSha.slice(0, 12)}`,
  };
}

export type TourLinks = ReturnType<typeof tourLinks>;

/** A short page with one message, such as "No tour yet". */
export function messagePage(ctx: PageContext, options: { title: string; heading?: string; body: Html; live?: string | undefined }): Html {
  return page(ctx, {
    title: `${options.title} · PullSo`,
    live: options.live,
    body: html`<div id="shell">
      <main class="message" id="content">
        ${options.heading ? html`<h1>${options.heading}</h1>` : empty}
        ${options.body}
      </main>
    </div>`,
  });
}
