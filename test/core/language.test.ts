import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { languageLabel, resolveLanguage } from '../../plugin/src/core/language.ts';
import { renderIndex } from '../../plugin/src/core/render.ts';
import { TourService } from '../../plugin/src/core/service.ts';
import { codeLines, diffOf, fakePr } from '../helpers.ts';

describe('resolveLanguage', () => {
  it('accepts codes, English names and native names', () => {
    expect(resolveLanguage('es').code).toBe('es');
    expect(resolveLanguage('ES').code).toBe('es');
    expect(resolveLanguage('Spanish').code).toBe('es');
    expect(resolveLanguage('español').code).toBe('es');
    expect(resolveLanguage('pt-br').code).toBe('pt-BR');
    expect(resolveLanguage('Brazilian Portuguese').code).toBe('pt-BR');
    expect(resolveLanguage(' english ').code).toBe('en');
    expect(languageLabel('es')).toBe('Spanish (es, español)');
  });

  it('rejects things that are not languages', () => {
    expect(() => resolveLanguage('xx')).toThrow(/Unknown language "xx"/);
    expect(() => resolveLanguage('not a language')).toThrow(/Unknown language/);
  });
});

describe('TourService.prepare language', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function service(pr = fakePr({ changedFiles: 1, additions: 10, deletions: 10 })) {
    const dir = mkdtempSync(join(tmpdir(), 'pullso-lang-'));
    dirs.push(dir);
    const diff = diffOf({ 'src/cart.ts': codeLines('a', 10) }, { 'src/cart.ts': codeLines('b', 10) });
    const client = {
      auth: { source: 'test' },
      getPullRequest: async () => pr,
      getPullRequestDiff: async () => diff,
      getFileText: async () => undefined,
      getMergeBase: async () => pr.baseSha,
    } as unknown as GitHubClient;
    return new TourService({ cacheDir: dir, client });
  }

  const narrate = (svc: TourService, id: string) => {
    const tour = svc.get(id);
    const chapter = tour.chapters[0]!;
    const result = svc.submitChapter(id, chapter.id, {
      title: 'Rename the cart values',
      summary: 'Every value in the cart module gets a new name.',
      points: [{ text: 'Values are renamed.', cites: [chapter.hunkIds[0]] }],
      attention: 'skim',
    });
    expect(result.ok).toBe(true);
  };

  it('uses the setting, else the language Claude replies in, and a named language wins over both', async () => {
    const reply = await service().prepare('acme/shop#7', { fallbackLanguage: 'es' });
    expect(reply).toMatchObject({ languageSource: 'reply', tour: { language: 'es' } });
    expect(renderIndex(reply.tour).text).toContain('Narration language: Spanish (es, español)');

    const setting = await service().prepare('acme/shop#7', { configuredLanguage: 'German', fallbackLanguage: 'es' });
    expect(setting).toMatchObject({ languageSource: 'setting', tour: { language: 'de' } });

    const named = await service().prepare('acme/shop#7', { language: 'fr', configuredLanguage: 'de', fallbackLanguage: 'es' });
    expect(named).toMatchObject({ languageSource: 'argument', tour: { language: 'fr' } });
  });

  it('keeps a tour in its language until the user names another, even after new commits', async () => {
    const pr = fakePr({ changedFiles: 1, additions: 10, deletions: 10 });
    const svc = service(pr);
    const first = await svc.prepare('acme/shop#7', { configuredLanguage: 'es' });
    narrate(svc, first.tour.id);

    // The setting changed: the Spanish tour stays Spanish, with its narration.
    const kept = await svc.prepare('acme/shop#7', { configuredLanguage: 'en', fallbackLanguage: 'en' });
    expect(kept).toMatchObject({ reused: true, languageSource: 'tour', tour: { language: 'es' } });
    expect(kept.languageChanged).toBeUndefined();
    expect(Object.keys(kept.tour.narrations)).toHaveLength(1);

    // Same head, explicit English: the chapters stay, the Spanish narration goes.
    const english = await svc.prepare('acme/shop#7', { language: 'English', configuredLanguage: 'es' });
    expect(english).toMatchObject({ reused: true, languageChanged: { from: 'es' } });
    expect(english.tour.language).toBe('en');
    expect(english.tour.narrations).toEqual({});
    expect(english.tour.status).toBe('prepared');
    expect(english.tour.chapters).toEqual(first.tour.chapters);

    // New commits make a new tour, in the language of the one before.
    pr.headSha = 'c'.repeat(40);
    const next = await svc.prepare('acme/shop#7', { configuredLanguage: 'es' });
    expect(next).toMatchObject({ reused: false, languageSource: 'tour', tour: { language: 'en' } });
    expect(next.tour.id).not.toBe(first.tour.id);
  });

  it('does not make a named language the default for other pull requests', async () => {
    const svc = service();
    await svc.prepare('acme/shop#7', { language: 'en', fallbackLanguage: 'es' });
    const other = await svc.prepare('acme/shop#8', { fallbackLanguage: 'es' });
    expect(other).toMatchObject({ languageSource: 'reply', tour: { language: 'es' } });
    // The home page shows the language of the last tour.
    expect(svc.store.getSetting('language')).toBe('es');
  });

  it('ignores a setting that is empty, not set or not a language', async () => {
    for (const configuredLanguage of ['', '  ', '${user_config.language}']) {
      const result = await service().prepare('acme/shop#7', { configuredLanguage, fallbackLanguage: 'es' });
      expect(result).toMatchObject({ languageSource: 'reply', tour: { language: 'es' } });
      expect(result.invalidSetting).toBeUndefined();
    }
    const elvish = await service().prepare('acme/shop#7', { configuredLanguage: 'Elvish', fallbackLanguage: 'es' });
    expect(elvish).toMatchObject({ languageSource: 'reply', invalidSetting: 'Elvish', tour: { language: 'es' } });
    expect(elvish.settingHint).toBeUndefined();
  });

  it('asks once to tell the user about the setting when they have none', async () => {
    const svc = service();
    expect((await svc.prepare('acme/shop#7', { fallbackLanguage: 'es' })).settingHint).toBe(true);
    expect((await svc.prepare('acme/shop#7', { fallbackLanguage: 'es' })).settingHint).toBeUndefined();
    expect((await service().prepare('acme/shop#7', { configuredLanguage: 'es' })).settingHint).toBeUndefined();
  });

  it('keeps the narration when the language does not change', async () => {
    const svc = service();
    const { tour } = await svc.prepare('acme/shop#7', { language: 'es' });
    narrate(svc, tour.id);
    const same = await svc.prepare('acme/shop#7', { language: 'Spanish' });
    expect(same.languageChanged).toBeUndefined();
    expect(Object.keys(same.tour.narrations)).toHaveLength(1);
  });

  it('writes again a narration whose language was never recorded', async () => {
    const svc = service();
    const { tour } = await svc.prepare('acme/shop#7');
    expect(tour.language).toBeUndefined();
    narrate(svc, tour.id);
    const spanish = await svc.prepare('acme/shop#7', { fallbackLanguage: 'es' });
    expect(spanish).toMatchObject({ reused: true, languageChanged: {} });
    expect(spanish.languageChanged?.from).toBeUndefined();
    expect(spanish.tour).toMatchObject({ language: 'es', narrations: {}, status: 'prepared' });
    // From then on it is a Spanish tour, and asking again keeps it.
    narrate(svc, tour.id);
    const again = await svc.prepare('acme/shop#7', { fallbackLanguage: 'es' });
    expect(again.languageChanged).toBeUndefined();
    expect(Object.keys(again.tour.narrations)).toHaveLength(1);
  });

  it('builds again a tour stored by an older PullSo, dropping its narration', async () => {
    const svc = service();
    const { tour } = await svc.prepare('acme/shop#7', { language: 'en' });
    narrate(svc, tour.id);
    const { format: _format, ...old } = svc.get(tour.id);
    svc.store.update(old);
    const result = await svc.prepare('acme/shop#7', { fallbackLanguage: 'es' });
    expect(result).toMatchObject({ reused: false, rebuilt: true, languageSource: 'tour' });
    expect(result.tour.format).toBe(tour.format);
    expect(result.tour.narrations).toEqual({});
    expect(result.tour.language).toBe('en');
  });

  it('fails before fetching anything when the language is unknown', async () => {
    await expect(service().prepare('acme/shop#7', { language: 'Elvish' })).rejects.toThrow(/Unknown language "Elvish"/);
  });
});
