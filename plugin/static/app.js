// @ts-check
// The only JavaScript PullSo writes for the browser. The server renders every page; this
// file adds keyboard shortcuts, refreshes the page in place while Claude writes the tour, and
// tells the server which change the reader is at, for Claude.
// htmx (loaded before this file) does the in-place updates. Checked by `npm run typecheck`.

/** @type {import('htmx.org').Htmx} */
const htmx = /** @type {any} */ (window).htmx;

/**
 * Attaches shadow roots that came in a <template shadowrootmode>, for HTML parsed without
 * them (an in-place update). A rendered document holds code diffs with their own, so this
 * goes on inside each new shadow root.
 * @param {Document | ShadowRoot} [root]
 */
function attachShadowRoots(root = document) {
  for (const template of root.querySelectorAll('template[shadowrootmode]')) {
    const host = template.parentElement;
    if (host && !host.shadowRoot) {
      const mode = template.getAttribute('shadowrootmode') === 'closed' ? 'closed' : 'open';
      const shadow = host.attachShadow({ mode });
      shadow.append(/** @type {HTMLTemplateElement} */ (template).content);
      attachShadowRoots(shadow);
    }
    template.remove();
  }
}

/** Keeps the current chapter visible in a long chapter list. */
function revealCurrentChapter() {
  document.querySelector('.sidebar [aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
}

/** Asks the server for this page again and morphs it in: scroll position and open sections stay. */
function refresh() {
  void htmx.ajax('GET', location.pathname + location.search, { target: '#shell', select: '#shell', swap: 'outerMorph' });
}

/** The server says when the tour changed (narration written, interface translated, new commits). */
function listen() {
  const url = document.body.dataset.live;
  if (!url) return;
  const source = new EventSource(url);
  source.addEventListener('updated', refresh);
  addEventListener('pagehide', () => source.close());
}

/** @param {'next' | 'prev'} rel */
function follow(rel) {
  const link = /** @type {HTMLLinkElement | null} */ (document.querySelector(`link[rel="${rel}"]`));
  if (link) location.assign(link.href);
}

/** Distance from the top of the window to an element, less the space its scroll-margin keeps clear (the sticky bars). @param {Element} element */
function offset(element) {
  return element.getBoundingClientRect().top - parseFloat(getComputedStyle(element).scrollMarginTop || '0');
}

/**
 * Scrolls to the next or previous element of a kind (a change, a file) below the sticky bars.
 * @param {string} selector
 * @param {1 | -1} direction
 */
function step(selector, direction) {
  const items = [...document.querySelectorAll(selector)];
  const target = direction > 0 ? items.find((item) => offset(item) > 2) : items.findLast((item) => offset(item) < -2);
  target?.scrollIntoView({ block: 'start' });
}

/** The file whose header is pinned under the chapter bar: the one being read. */
function currentFile() {
  const bar = document.querySelector('.chapter-bar')?.getBoundingClientRect().bottom ?? 0;
  return [...document.querySelectorAll('.file')].find((file) => file.getBoundingClientRect().bottom > bar + 1);
}

/** The chapter and change last sent to the server, so scrolling within one change sends nothing. */
let reported = '';
/** @type {ReturnType<typeof setTimeout> | undefined} */
let reportTimer;

/**
 * Tells PullSo which change is at the top of the window on a chapter page, so Claude can
 * answer about "this change" without the reader naming it (the current_view tool).
 * @param {boolean} [again] send even if it has not changed, after the page was loaded or shown again
 */
function reportView(again = false) {
  const url = document.body.dataset.view;
  const chapter = document.getElementById('shell')?.dataset.chapter;
  if (!url || !chapter) return;
  const bar = document.querySelector('.chapter-bar')?.getBoundingClientRect().bottom ?? 0;
  const hunk = [...document.querySelectorAll('.hunk')].find((item) => item.getBoundingClientRect().bottom > bar + 1)?.id.replace(/^hunk-/, '');
  if (!hunk || (!again && `${chapter} ${hunk}` === reported)) return;
  reported = `${chapter} ${hunk}`;
  fetch(url, { method: 'POST', body: new URLSearchParams({ chapter, hunk }), keepalive: true }).catch(() => {});
}

/** Reports the view once scrolling or a page change settles. @param {boolean} [again] */
function scheduleReport(again = false) {
  clearTimeout(reportTimer);
  reportTimer = setTimeout(() => reportView(again), 400);
}

/** Opens or closes the list of shortcuts in the chapter list. @param {boolean} [open] */
function toggleKeys(open) {
  const keys = /** @type {HTMLDetailsElement | null} */ (document.getElementById('keys'));
  if (!keys) return;
  keys.open = open ?? !keys.open;
  if (keys.open) keys.scrollIntoView({ block: 'nearest' });
}

/**
 * Pointing at a chapter card in the overview's drawing brings out the chapters it is linked
 * to and their arrows, and fades the rest. The list under the drawing says the same in words.
 * @param {Event} event
 */
function lightLinks(event) {
  const target = event.target instanceof Element ? event.target : null;
  const card = /** @type {HTMLElement | null | undefined} */ (target?.closest('.structure-drawing .node-card'));
  const drawing = target?.closest('.structure-drawing');
  // Between two cards the light stays, so moving from one to the next does not flicker.
  if (drawing && !card) return;
  for (const lit of document.querySelectorAll('.structure-drawing.is-lit')) if (lit !== drawing) lit.classList.remove('is-lit');
  if (!card || !drawing) return;
  const id = card.dataset.node ?? '';
  const near = new Set([id, ...(card.dataset.links ?? '').split(' ')]);
  drawing.classList.add('is-lit');
  for (const other of drawing.querySelectorAll('.node-card')) other.classList.toggle('hot', near.has(/** @type {HTMLElement} */ (other).dataset.node ?? ''));
  for (const path of drawing.querySelectorAll('path[data-from]')) {
    path.classList.toggle('hot', path.getAttribute('data-from') === id || path.getAttribute('data-to') === id);
  }
}

/** @param {KeyboardEvent} event */
function onKey(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
  const unreviewed = document.getElementById('shell')?.dataset.unreviewed;
  if (event.key === 'j') follow('next');
  else if (event.key === 'k') follow('prev');
  else if (event.key === 'r') document.getElementById('reviewed-next')?.click();
  else if (event.key === 'u' && unreviewed) location.assign(unreviewed);
  else if (event.key === 'n') step('.hunk', 1);
  else if (event.key === 'p') step('.hunk', -1);
  else if (event.key === 'N') step('.file', 1);
  else if (event.key === 'P') step('.file', -1);
  else if (event.key === 'v') /** @type {HTMLElement | null | undefined} */ (currentFile()?.querySelector('.seen-toggle'))?.click();
  else if (event.key === '?') toggleKeys();
  else if (event.key === 'Escape') toggleKeys(false);
  else return;
  event.preventDefault();
}

attachShadowRoots();
revealCurrentChapter();
listen();
document.addEventListener('keydown', onKey);
document.addEventListener('pointerover', lightLinks);
document.addEventListener('focusin', lightLinks);
document.addEventListener('htmx:after:swap', () => {
  attachShadowRoots();
  // Opening a page in place tells the server which page it is, which forgets the change.
  scheduleReport(true);
});
addEventListener('scroll', () => scheduleReport(), { passive: true });
addEventListener('load', () => scheduleReport(true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') scheduleReport(true);
});
