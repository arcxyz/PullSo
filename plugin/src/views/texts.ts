// Interface texts for one page, in the tour's language when Claude has translated them.
import type { Chapter, Tour } from '../core/types.ts';
import { formatText, UI_STRINGS, type Label, type LabelParams, type UiKey } from '../core/ui-strings.ts';

export interface Texts {
  /** Language the interface is shown in: the translation's, or English while there is none. */
  locale: string;
  t(key: UiKey, params?: LabelParams): string;
  /** A deterministic text from the core (chapter title, reason, fact). */
  tl(value: Label): string;
  fmt(n: number): string;
  /** "Spanish" for "es", named in the interface language. */
  languageName(code: string): string;
  date(iso: string): string;
}

export function makeTexts(language: string | undefined, strings: Partial<Record<UiKey, string>> = {}): Texts {
  // Numbers and plural forms follow the language once its texts are translated.
  const locale = language && Object.keys(strings).length ? language : 'en';
  const numbers = new Intl.NumberFormat(locale);
  // A tour keeps its texts as keys, and another version of PullSo may have written keys this one
  // does not know: those show as the key, not as a page that fails.
  const t = (key: UiKey, params?: LabelParams) => formatText(strings[key] ?? (Object.hasOwn(UI_STRINGS, key) ? UI_STRINGS[key] : key), params, locale);
  return {
    locale,
    t,
    tl: (value) => t(value.key, value.params),
    fmt: (n) => numbers.format(n),
    languageName(code) {
      try {
        return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
      } catch {
        return code;
      }
    },
    date: (iso) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)),
  };
}

/** A chapter's title: the narrator's, else PullSo's own, in the interface language. */
export function chapterTitle(tour: Tour, chapter: Chapter, texts: Texts): string {
  return tour.narrations[chapter.id]?.title ?? (chapter.autoLabel ? texts.tl(chapter.autoLabel) : chapter.autoTitle);
}

/** "…/metadata/generated" for a long folder: the end of a path is what tells chapters apart. */
export function shortDir(dir: string): string {
  const parts = dir.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
}

const dirOf = (path: string) => path.split('/').slice(0, -1).join('/');
const nameOf = (path: string) => path.split('/').at(-1) ?? path;

/**
 * A chapter's title split for display: the part that names it (a file or folder name, or the
 * narrator's title) and, until Claude names it, where it lives.
 */
export function chapterHeading(tour: Tour, chapter: Chapter, texts: Texts): { main: string; where?: string; full?: string } {
  const narrated = tour.narrations[chapter.id]?.title;
  if (narrated) return { main: narrated };
  const label = chapter.autoLabel;
  const part = chapter.why?.find((l) => l.key === 'reason.largeFile')?.params;
  const located = (main: string, dir: string) => (dir ? { main, where: shortDir(dir), full: dir } : { main });
  if (!label) return located(nameOf(chapter.autoTitle), dirOf(chapter.autoTitle));
  const params = label.params ?? {};
  if (label.key === 'title.filePart') {
    const path = String(params.path ?? '');
    const main = part ? texts.t('title.part', { name: nameOf(path), part: Number(part.part), parts: Number(part.parts) }) : texts.t('title.filePart', { path: nameOf(path) });
    return located(main, dirOf(path));
  }
  if (label.key === 'title.files') {
    const dir = String(params.dir ?? '');
    return located(texts.t('title.files', { dir: nameOf(dir), count: Number(params.count ?? 0) }), dirOf(dir));
  }
  return { main: texts.tl(label) };
}
