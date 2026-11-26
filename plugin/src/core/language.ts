/**
 * The language a tour is narrated in, as a BCP 47 code ("es", "en", "pt-BR"). Users may type
 * a code, an English name ("Spanish") or a native name ("español"); everything else in PullSo
 * stores and compares the canonical code.
 */
export interface Language {
  code: string;
  /** English name, e.g. "Spanish". */
  name: string;
  /** Name in the language itself, e.g. "español". */
  native: string;
}

/** Languages matched by name. Any valid code works too; names only resolve to these. */
const NAMED = [
  'en', 'en-GB', 'en-US', 'es', 'es-419', 'pt', 'pt-BR', 'pt-PT', 'fr', 'de', 'it', 'nl', 'ca', 'gl', 'eu', 'pl', 'cs', 'sk',
  'sv', 'da', 'nb', 'fi', 'is', 'ro', 'hu', 'el', 'bg', 'hr', 'sr', 'sl', 'lt', 'lv', 'et', 'tr', 'ru', 'uk', 'ar', 'he',
  'fa', 'hi', 'bn', 'ur', 'ta', 'id', 'ms', 'fil', 'vi', 'th', 'zh', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'sw',
];

const fold = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();

function describe(code: string): Language | undefined {
  const name = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(code);
  if (!name) return undefined;
  let native = name;
  try {
    native = new Intl.DisplayNames([code], { type: 'language', fallback: 'none' }).of(code) ?? name;
  } catch {
    // No locale data for the language itself: the English name will do.
  }
  return { code, name, native };
}

/** Resolves a code or a name to a language, or throws a message meant for the caller. */
export function resolveLanguage(input: string): Language {
  const value = input.trim();
  let canonical: string | undefined;
  try {
    canonical = Intl.getCanonicalLocales(value)[0];
  } catch {
    // Not a language tag; try it as a name below.
  }
  // A tag only counts when Intl knows its language ("spanish" is a well-formed tag but no language).
  const known = canonical && new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(new Intl.Locale(canonical).language);
  if (canonical && known) return describe(canonical)!;
  const wanted = fold(value);
  for (const code of NAMED) {
    const language = describe(code);
    if (language && (fold(language.name) === wanted || fold(language.native) === wanted)) return language;
  }
  throw new Error(`Unknown language "${value}". Use a language code such as "es", "en" or "pt-BR", or an English name such as "Spanish".`);
}

/** Like resolveLanguage, but undefined instead of an error. */
export function tryResolveLanguage(input: string | undefined): Language | undefined {
  if (!input?.trim()) return undefined;
  try {
    return resolveLanguage(input);
  } catch {
    return undefined;
  }
}

/** "Spanish (es, español)" for prompts and tool results. */
export function languageLabel(code: string): string {
  const language = describe(code);
  if (!language) return code;
  return language.native === language.name ? `${language.name} (${code})` : `${language.name} (${code}, ${language.native})`;
}
