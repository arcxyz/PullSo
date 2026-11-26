// Small helpers shared by every view. Views are plain functions that return Hono `html`
// templates: every interpolated value is escaped, and only HTML built here goes through raw().
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

export { html, raw };

/** What a view returns: escaped HTML, possibly still waiting for a diff to render. */
export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** Nothing to render. */
export const empty = html``;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Escapes text, then shows `code` as code and **text** in bold. */
export function rich(text: string): HtmlEscapedString {
  return raw(
    escapeHtml(text)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'),
  );
}

/** Like rich(), with backticked keys shown as keyboard keys. */
export function keys(text: string): HtmlEscapedString {
  return raw(escapeHtml(text).replace(/`([^`\n]+)`/g, '<kbd>$1</kbd>'));
}

/** A code name that may wrap between its words: `cart<wbr>Total`, `REGION_<wbr>RATES`, `Cart.<wbr>total`. */
export const breakable = (name: string): Html => {
  const pieces = name.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[._/-])(?=\w)/);
  return html`${pieces.map((piece, i) => (i ? html`<wbr>${piece}` : html`${piece}`))}`;
};

/** A `lang` attribute when the text is in a language other than the page's. */
export const langAttr = (lang: string | undefined) => (lang ? html` lang="${lang}"` : empty);

/**
 * Attributes that make a form or link update the page in place with htmx: the server
 * answers with the whole page and only #shell is morphed in, so scroll position and focus
 * stay. Without JavaScript the same form or link loads the page normally.
 */
export const inPlace = raw('hx-target="#shell" hx-select="#shell" hx-swap="outerMorph"');
