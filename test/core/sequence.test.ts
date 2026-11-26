// What the code says about a narrator's sequence: the calls between the definitions a PR
// changes, before and after it; which definition each participant names; how each step relates
// to the PR; and what the narrator is told.
import { describe, expect, it } from 'vitest';
import { buildDiffIndex, validateChapterNarration } from '../../plugin/src/core/narration.ts';
import { renderChapter } from '../../plugin/src/core/render.ts';
import { chapterCalls, participantSymbols, sequenceFacts } from '../../plugin/src/core/sequence.ts';
import { grammarsFor, syntaxEngine, type SourcePair } from '../../plugin/src/core/syntax/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { SequenceVisual, Tour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';
import { symbolsTour } from '../fixtures/symbols-tour.ts';

// An order flow: `start` stops calling `legacyLog` and `notify`, calls the new `audit`, keeps
// calling `check` (whose body changes) and `format` (only re-indented), and calls `check` on a
// line of its own that changes.
const base = `export function start(order: Order): string {
  check(order);
  legacyLog(order);
  notify(order);
  return format(order);
}

export function check(order: Order): void {
  if (!order.id) throw new Error('no id');
}

export function legacyLog(order: Order): void {
  console.log(order.id);
}

export function notify(order: Order): void {
  mail(order.id);
}

export function format(order: Order): string {
  return order.id;
}
`;

const head = `export function start(order: Order): string {
  check(order);
  audit(order);
  return format(order);
}

export function check(order: Order): void {
  if (!order.id) throw new Error('an order needs an id');
}

export function audit(order: Order): void {
  record(order.id);
}

export function notify(order: Order): void {
  mail(order.id, 'orders');
}

export function format(order: Order): string {
    return order.id;
}
`;

const engine = await syntaxEngine(grammarsFor(['typescript']));
const prepared = buildTour(
  { pr: fakePr(), diff: diffOf({ 'src/flow.ts': base }, { 'src/flow.ts': head }), source: 'api' },
  undefined,
  { engine, texts: new Map<string, SourcePair>([['src/flow.ts', { base, head }]]) },
);
const { tour } = prepared;
const id = (qname: string) => tour.symbols!.find((s) => s.qname === qname)!.id;
const callOf = (from: string, to: string) => tour.calls!.find((c) => c.from === id(from) && c.to === id(to));

const sequence = (steps: Array<[string, string]>, participants = [...new Set(steps.flat())]): SequenceVisual => ({
  kind: 'sequence',
  caption: 'How an order starts',
  participants,
  steps: steps.map(([from, to]) => ({ from, to, text: 'Does it', cites: [tour.hunks[0]!.id] })),
});

describe('the calls between changed definitions', () => {
  it('finds each call a changed definition makes, on a changed line or not, and the ones the PR removes', () => {
    expect(tour.symbols!.map((s) => `${s.qname} ${s.change}`)).toEqual(
      expect.arrayContaining(['start body', 'check body', 'audit added', 'legacyLog removed', 'notify body', 'format layout']),
    );
    // Kept, on a line that does not change.
    expect(callOf('start', 'check')).toEqual({ from: id('start'), to: id('check'), kinds: ['call'], side: 'both' });
    expect(callOf('start', 'format')).toMatchObject({ side: 'both' });
    expect(callOf('start', 'format')?.edited).toBeUndefined();
    // Added, and removed: the PR's own lines.
    expect(callOf('start', 'audit')).toMatchObject({ side: 'head', edited: true });
    expect(callOf('start', 'notify')).toMatchObject({ side: 'base', edited: true, doubtful: true });
    expect(callOf('start', 'legacyLog')).toMatchObject({ side: 'base' });
    // Nothing calls `audit` but `start`, and `check` calls nothing that changes.
    expect(tour.calls!.filter((c) => c.from === id('check'))).toEqual([]);
  });

  it('records no calls for a tour read without the analysis, and an empty list for one with nothing to call', async () => {
    const plain = buildTour({ pr: fakePr(), diff: diffOf({ 'a.ts': 'export const a = 1;\n' }, { 'a.ts': 'export const a = 2;\n' }), source: 'api' });
    expect(plain.tour.calls).toBeUndefined();
    const lone = buildTour(
      { pr: fakePr(), diff: diffOf({ 'a.ts': 'export const a = 1;\n' }, { 'a.ts': 'export const a = 2;\n' }), source: 'api' },
      undefined,
      { engine, texts: new Map([['a.ts', { base: 'export const a = 1;\n', head: 'export const a = 2;\n' }]]) },
    );
    expect(lone.tour.calls).toEqual([]);
  });
});

describe('a sequence read against the code', () => {
  it('names a changed definition by its name, its qualified name or with call parentheses, and only when one fits', () => {
    const visual = sequence([['`start()`', 'check']], ['`start()`', 'check']);
    const found = participantSymbols(tour, visual);
    expect(found.get('`start()`')?.qname).toBe('start');
    expect(found.get('check')?.qname).toBe('check');
    expect(participantSymbols(tour, sequence([['Order API', 'check']])).has('Order API')).toBe(false);
  });

  it('marks a step new, changed, removed or already there, from the call behind it', () => {
    const facts = sequenceFacts(
      tour,
      sequence([
        ['start', 'audit'],
        ['start', 'check'],
        ['start', 'legacyLog'],
        ['start', 'notify'],
        ['start', 'format'],
        ['check', 'start'],
        ['check', 'check'],
        ['audit', 'audit'],
      ]),
    );
    expect(facts.steps).toEqual([
      // A call to a new definition.
      { change: 'new' },
      // The same call, to a definition whose body changes.
      { change: 'changed' },
      // A call to a removed definition, and one the PR takes out.
      { change: 'removed' },
      { change: 'removed' },
      // The same call to a definition that is only re-indented.
      { change: 'same' },
      // An answer to a call goes the other way, and the same call backs it.
      { change: 'changed' },
      // A step inside one definition takes its mark.
      { change: 'changed' },
      { change: 'new' },
    ]);
  });

  it('marks a step between two changed definitions that never call each other as not seen in the code', () => {
    const facts = sequenceFacts(tour, sequence([['check', 'format'], ['Order API', 'check'], ['audit', 'notify'], ['check', 'audit']]));
    expect(facts.steps[0]).toEqual({ change: 'same', unseen: true });
    // A new definition that the other never calls is not seen either.
    expect(facts.steps[3]).toEqual({ change: 'new', unseen: true });
    // A participant that names nothing the PR changes says nothing about the step but its target.
    expect(facts.steps[1]).toEqual({ change: 'changed' });
    // Everything a new definition does is new.
    expect(facts.steps[2]).toEqual({ change: 'new' });
  });

  it('says nothing about a sequence in a tour read without the analysis', () => {
    const plain = { ...tour, symbols: undefined, calls: undefined } as Tour;
    expect(sequenceFacts(plain, sequence([['start', 'audit']]))).toEqual({ participants: new Map(), steps: [{}] });
  });

  it('warns the narrator about a step not seen in the code, and keeps it', () => {
    const chapter = tour.chapters.find((c) => c.kind !== 'noise')!;
    const visual = sequence([['start', 'check'], ['check', 'format']]);
    const result = validateChapterNarration(
      tour,
      chapter.id,
      { title: 'Orders start with an audit', summary: 'Every order is audited when it starts.', points: [{ text: 'Starting audits the order.', cites: [chapter.hunkIds[0]] }], reviewFocus: [], attention: 'normal', visual },
      buildDiffIndex(tour, prepared.lines),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.visual).toEqual(visual);
    const warnings = result.warnings.filter((w) => w.startsWith('visual.steps'));
    expect(warnings).toEqual([expect.stringMatching(/^visual\.steps\.1: PullSo found no call between `check` and `format` in the code/)]);
  });
});

describe('what the narrator is told', () => {
  it('lists the calls a chapter makes or receives, those the PR adds marked as new', async () => {
    const billing = (await symbolsTour()).tour;
    const api = billing.chapters.find((c) => c.hunkIds.some((h) => billing.hunks.find((x) => x.id === h)!.path === 'src/api/summary.ts'))!;
    expect(chapterCalls(billing, api).map(({ caller, callee }) => `${caller.qname} > ${callee.qname}`)).toEqual([
      'summaryLine > cartTotal',
      'summaryLine > taxRate',
      'summaryLine > formatRate',
    ]);
    const chapter = tour.chapters.find((c) => c.hunkIds.includes(tour.symbols!.find((s) => s.qname === 'start')!.hunkIds[0]!))!;
    const text = renderChapter(tour, chapter, prepared.lines).text;
    expect(text).toContain('Calls between changed definitions, found by parsing the code');
    // `format` is only re-indented, so it is in the chapter of whitespace changes.
    expect(text).toMatch(/^- `start` calls `check`, `audit` \(new call\), `format` \(C\d+\)$/m);
    // A call the PR removes is matched by name only, so the narrator does not get it as a fact.
    expect(text).not.toMatch(/calls[^\n]*`notify`/);
  });
});
