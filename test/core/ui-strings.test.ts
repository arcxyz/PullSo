import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { TourService } from '../../plugin/src/core/service.ts';
import { TourStore } from '../../plugin/src/core/store.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { checkUiTranslation, formatText, placeholders, UI_STRINGS, type UiKey } from '../../plugin/src/core/ui-strings.ts';
import { codeLines, diffOf, fakePr } from '../helpers.ts';

const KEYS = Object.keys(UI_STRINGS) as UiKey[];
/** A stand-in translation that keeps every value, plural form and code span. */
const pseudo = (keys: readonly UiKey[]) => Object.fromEntries(keys.map((key) => [key, `[xx] ${UI_STRINGS[key]}`]));

describe('formatText', () => {
  it('fills values and picks plural forms by locale', () => {
    const files = '{count, plural, =0 {no files} one {# file} other {# files}}';
    expect(formatText(files, { count: 0 })).toBe('no files');
    expect(formatText(files, { count: 1 })).toBe('1 file');
    expect(formatText(files, { count: 1234 })).toBe('1,234 files');
    expect(formatText('{dir} ({count, plural, one {# file} other {# files}})', { dir: 'src', count: 2 })).toBe('src (2 files)');
    // Polish has a "few" form; values inside a form are filled too.
    const pl = '{n, plural, one {# plik w {dir}} few {# pliki w {dir}} many {# plików w {dir}} other {# pliku w {dir}}}';
    expect(formatText(pl, { n: 3, dir: 'src' }, 'pl')).toBe('3 pliki w src');
    expect(formatText(pl, { n: 5, dir: 'src' }, 'pl')).toBe('5 plików w src');
    expect(formatText('{missing} stays', {})).toBe('{missing} stays');
  });

  it('agrees in number with the counts it shows', () => {
    expect(formatText(UI_STRINGS['overview.folded'], { noise: 1, mechanical: 2 })).toMatch(/^1 line is in generated.* and 2 are moved/);
    expect(formatText(UI_STRINGS['overview.folded'], { noise: 1200, mechanical: 1 })).toMatch(/^1,200 lines are in generated.* and 1 is moved/);
  });

  it('lists the values a template uses, inside plural forms too', () => {
    expect([...placeholders(UI_STRINGS['sidebar.progress'])].sort()).toEqual(['done', 'doneLines', 'total', 'totalLines']);
  });
});

describe('the English catalog', () => {
  it('is a valid translation of itself', () => {
    expect(checkUiTranslation(KEYS, UI_STRINGS)).toEqual([]);
  });
});

describe('checkUiTranslation', () => {
  it('rejects lost values, broken plurals, changed code and unknown keys', () => {
    const errors = checkUiTranslation(['chapter.size', 'sidebar.writing', 'app.tagline'], {
      'chapter.size': '{lines} líneas',
      'sidebar.writing': 'Escribiendo',
      'app.tagline': 'Empieza con `/pullso:recorrido`.',
      'made.up': 'x',
    });
    expect(errors.join('\n')).toMatch(/chapter\.size: must use exactly the values \{files, lines\}, found \{lines\}/);
    expect(errors.join('\n')).toMatch(/chapter\.size: keep the plural form/);
    expect(errors.join('\n')).toMatch(/sidebar\.writing: must use exactly the values \{done, total\}/);
    expect(errors.join('\n')).toMatch(/app\.tagline: keep the text between backticks unchanged/);
    expect(errors.join('\n')).toMatch(/made\.up: not a PullSo string/);
  });
});

describe('TourService UI translation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pullso-ui-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const service = new TourService({ cacheDir: dir });
  const save = (language?: string) => {
    const prepared = buildTour({
      pr: fakePr({ number: language === 'es' ? 8 : 9 }),
      diff: diffOf({ 'src/a.ts': codeLines('a', 5) }, { 'src/a.ts': codeLines('b', 5) }),
      source: 'api',
    });
    if (language) prepared.tour.language = language;
    service.store.save(prepared);
    return prepared.tour.id;
  };

  it('stores a complete translation and reports nothing missing', () => {
    const id = save('es');
    expect(service.uiTranslation('es').missing).toHaveLength(KEYS.length);
    const half = KEYS.slice(0, 10);
    const rejected = service.submitUiTranslation(id, pseudo(half));
    expect(rejected.ok).toBe(false);
    const accepted = service.submitUiTranslation(id, pseudo(KEYS));
    expect(accepted).toMatchObject({ ok: true, value: { language: 'es', missing: [] } });
    expect(service.uiTranslation('es').strings['sidebar.ready']).toBe('[xx] Tour ready');
  });

  it('needs no translation for English tours', () => {
    const id = save('en-GB');
    expect(service.uiTranslation('en-GB').missing).toEqual([]);
    expect(service.submitUiTranslation(id, {}).ok).toBe(false);
  });

  it('upgrades a settings table that an older PullSo created', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'pullso-old-')), 'tours.db');
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO settings VALUES ('language', 'es')");
    old.close();
    const store = new TourStore(path);
    try {
      expect(store.getSetting('language')).toBe('es');
      store.setSetting('ui:es', '{}');
      expect(store.settingUpdatedAt('ui:es')).toMatch(/^\d{4}-/);
    } finally {
      store.close();
      rmSync(join(path, '..'), { recursive: true, force: true });
    }
  });
});
