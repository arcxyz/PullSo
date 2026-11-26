import { describe, expect, it } from 'vitest';
import { chapterStyleWarnings, overviewStyleWarnings, wordCount, WORD_BUDGET } from '../../plugin/src/core/style.ts';

const chapter = (summary: string, points: string[], attention: 'skim' | 'normal' | 'careful' = 'normal') => ({
  summary,
  points: points.map((text) => ({ text })),
  reviewFocus: [],
  attention,
  tests: [],
});

describe('wordCount', () => {
  it('counts a backticked identifier as one word, whatever it holds', () => {
    expect(wordCount('Calls `client.get(url, { retry: true })` before the loop.')).toBe(5);
  });

  it('counts words in languages written without spaces', () => {
    expect(wordCount('東京は日本の首都です。', 'ja')).toBeGreaterThan(2);
  });
});

describe('chapterStyleWarnings', () => {
  it('says nothing about short, plain sentences', () => {
    expect(chapterStyleWarnings(chapter('Every total changes: tax rises to 21%.', ['The tax rate goes from 20% to 21%.', '`discounted()` takes a percentage off first.']))).toEqual([]);
  });

  it('keeps code with dots whole when it splits sentences', () => {
    const text = 'It calls `client.get()` and `limiter.acquire()` first. Then it waits for `cooldownUntil`.';
    expect(chapterStyleWarnings(chapter('Requests wait for the limiter.', [text]))).toEqual([]);
  });

  it('flags long sentences, identifier-heavy sentences and a long summary, in Spanish too', () => {
    const long = 'El comando recorre todas las filas sin clave, les asigna una clave nueva de archivo, sube cada objeto pendiente y además registra una entrada por lote en el registro de operaciones.';
    const warnings = chapterStyleWarnings(chapter(long, ['Llama a `write`, `beforeBatch` y `stageStockBatch` en cada lote.']), 'es-ES');
    expect(warnings).toEqual([
      'summary: 31 words; keep it to 25 or fewer',
      'summary: a sentence has more than 30 words; one idea per sentence, 20 words or fewer',
      'points.0.text: a sentence names more than 2 identifiers; keep the ones the reader needs, or say it without code',
    ]);
  });

  it('holds the summary, points and review focus to a budget by attention, leaving details and tests out', () => {
    const sentence = 'The worker retries the upload once and then reports the failure.';
    const points = Array.from({ length: 6 }, () => sentence);
    const words = wordCount(sentence) * 7;
    expect(words).toBeGreaterThan(WORD_BUDGET.skim);
    expect(words).toBeLessThan(WORD_BUDGET.normal);
    expect(chapterStyleWarnings(chapter(sentence, points, 'skim')).at(-1)).toMatch(new RegExp(`have ${words} words; the budget for a skim chapter is 60`));
    const withDetail = { ...chapter(sentence, points, 'normal'), points: points.map((text) => ({ text, detail: sentence })), tests: [{ checks: sentence }] };
    expect(chapterStyleWarnings(withDetail)).toEqual([]);
  });

  it('keeps folded details and test notes short', () => {
    const detail = Array.from({ length: 8 }, () => 'It reads the head file and keeps it.').join(' ');
    const warnings = chapterStyleWarnings({ ...chapter('Short.', ['Short point.']), points: [{ text: 'Short point.', detail }], tests: [{ checks: `${detail}` }] });
    expect(warnings).toEqual(['points.0.detail: 64 words; keep it to 60 or fewer', 'tests.0.checks: 64 words; keep it to 25 or fewer']);
  });
});

describe('overviewStyleWarnings', () => {
  it('asks for a short intent', () => {
    const intent = Array.from({ length: 9 }, () => 'This change makes the client wait.').join(' ');
    expect(overviewStyleWarnings({ intent, behaviorChanges: [{ text: 'Calls fail fast during the cooldown.' }], mayBreak: [], notVerified: ['Tests were not run.'] })).toEqual([
      'intent: 54 words; keep it to 50 or fewer',
    ]);
  });
});
