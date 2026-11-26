// Renders diffs on the server with @pierre/diffs and Shiki. The browser receives finished
// HTML inside a declarative shadow root, so a diff shows without any JavaScript.
import { createHash } from 'node:crypto';
import { CORE_CSS_ATTRIBUTE, THEME_CSS_ATTRIBUTE } from '@pierre/diffs';
import { preloadPatchDiff } from '@pierre/diffs/ssr';
import { codePoint, hiddenAt, INVISIBLE } from '../core/facts.ts';

const OPTIONS = {
  // GitHub's themes. In light mode the high-contrast one: its token colors keep 4.5:1 on the
  // tinted backgrounds of added and removed lines (app.css lightens those a little too).
  theme: { dark: 'github-dark-default', light: 'github-light-high-contrast' },
  themeType: 'system',
  diffStyle: 'unified',
  disableFileHeader: true,
  overflow: 'wrap',
  lineDiffType: 'word',
  // One hunk per patch, so a separator only marks that code continues (or that comments were hidden).
  hunkSeparators: 'simple',
} as const;

/** A line where a note (such as what a test checks) is shown under the diff. */
export interface NoteAnchor {
  side: 'additions' | 'deletions';
  line: number;
}

/** The slot a note must use to appear under its line. */
export const noteSlot = (anchor: NoteAnchor) => `annotation-${anchor.side}-${anchor.line}`;

const STYLE = (attribute: string) => new RegExp(`<style ${attribute}="">([\\s\\S]*?)</style>`);
const CORE_STYLE = STYLE(CORE_CSS_ATTRIBUTE);
const THEME_STYLE = STYLE(THEME_CSS_ATTRIBUTE);

/**
 * Changed words inside a changed line are underlined. A darker background would be the usual
 * mark, but no tint dark enough to see keeps every token color at a 4.5:1 contrast, so the
 * page sets that tint to the line's own (app.css) and this underline marks the words.
 */
const CHANGED_WORDS = `[data-line-type=change-addition] [data-diff-span],
[data-line-type=change-deletion] [data-diff-span] {
  text-decoration: underline 2px;
  text-underline-offset: 3px;
}
[data-line-type=change-addition] [data-diff-span] { text-decoration-color: var(--diffs-addition-base); }
[data-line-type=change-deletion] [data-diff-span] { text-decoration-color: var(--diffs-deletion-base); }`;

const HAS_INVISIBLE = new RegExp(INVISIBLE.source, 'u');

/**
 * Invisible characters (zero-width, bidirectional controls, Unicode tags; see core/facts.ts)
 * written out as ‹U+200B›, so the source view hides none of them. A byte order mark that
 * opens a line is left alone.
 */
export function revealInvisible(patch: string): string {
  if (!HAS_INVISIBLE.test(patch)) return patch;
  return patch
    .split('\n')
    .map((line) => line.replace(INVISIBLE, (char: string, offset: number) => ((char === '\uFEFF' && offset === 1) || !hiddenAt(line, offset) ? char : `‹${codePoint(char)}›`)))
    .join('\n');
}

const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 12);

let styles: Promise<{ css: string; href: string }> | undefined;

/**
 * The stylesheet every diff shares (about 35 KB), served once from /static/diffs.css
 * instead of being repeated inside each diff. Its URL carries a hash of its contents.
 */
export function diffStyles(): Promise<{ css: string; href: string }> {
  styles ??= preloadPatchDiff({
    patch: 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n',
    options: OPTIONS,
  }).then(({ prerenderedHTML }) => {
    const css = `${CORE_STYLE.exec(prerenderedHTML)?.[1] ?? ''}\n${THEME_STYLE.exec(prerenderedHTML)?.[1] ?? ''}\n${CHANGED_WORDS}`;
    return { css, href: `/static/diffs.css?v=${hash(css)}` };
  });
  return styles;
}

export interface RenderedDiff {
  /** Changes whenever the rendered diff does, so the page can tell an old diff from a new one. */
  key: string;
  /** HTML for inside the diff's shadow root. */
  html: string;
}

const CACHE_LIMIT = 400;
const cache = new Map<string, Promise<RenderedDiff>>();

/**
 * Renders one file patch, with empty slots under the lines that get a note. A tour's diff
 * never changes, so results are kept (the least recently used are dropped first).
 */
export function renderPatch(patch: string, anchors: NoteAnchor[] = [], view: { split?: boolean } = {}): Promise<RenderedDiff> {
  const id = `${view.split ? 'split' : 'unified'}\0${patch}\0${anchors.map(noteSlot).join(',')}`;
  const hit = cache.get(id);
  if (hit) {
    cache.delete(id);
    cache.set(id, hit);
    return hit;
  }
  const rendered = diffStyles().then(async ({ href }) => {
    const { prerenderedHTML } = await preloadPatchDiff({
      patch,
      options: view.split ? { ...OPTIONS, diffStyle: 'split' } : OPTIONS,
      annotations: anchors.map((a) => ({ side: a.side, lineNumber: a.line, metadata: undefined })),
    });
    const html = prerenderedHTML.replace(CORE_STYLE, `<link rel="stylesheet" href="${href}">`).replace(THEME_STYLE, '');
    return { key: hash(id), html };
  });
  cache.set(id, rendered);
  // A failed render is not kept, so the next page load tries again.
  rendered.catch(() => cache.delete(id));
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return rendered;
}
