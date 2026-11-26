// What the code says about a narrator's sequence. A participant that names a definition this PR
// changes gets it: the page marks how it changed and links to it. Each step then gets a mark of
// its own, from the definition it calls and from whether the call is new, and a step between
// two such definitions that the analysis finds no call for is marked as not seen in the code.
import type { Chapter, SequenceVisual, SymbolCall, Tour, TourSymbol } from './types.ts';

/** How a step relates to this PR: it adds it, changes what it does, removes it, or it was already there. */
export type StepChange = 'new' | 'changed' | 'removed' | 'same';

export interface StepFacts {
  /** Undefined when no participant of the step names a changed definition that tells. */
  change?: StepChange;
  /** Both sides name changed definitions, and the analysis found no call between them. */
  unseen?: boolean;
}

export interface SequenceFacts {
  /** The changed definition each participant names, when exactly one fits. */
  participants: Map<string, TourSymbol>;
  steps: StepFacts[];
}

type Step = SequenceVisual['steps'][number];

/** "`Cart.total()`", "Cart::total" and "Cart#total" name the same definition as "Cart.total". */
const normal = (name: string) =>
  name
    .trim()
    .replace(/^`|`$/g, '')
    .replace(/\(\)$/, '')
    .replace(/::|#|->/g, '.');

/**
 * The changed definition each participant names, when exactly one fits: its qualified name, or
 * its own name or the end of its qualified name. Of several that fit, the ones in the hunks its
 * steps cite win; when that still leaves more than one, the participant gets none.
 */
export function participantSymbols(tour: Tour, visual: SequenceVisual): Map<string, TourSymbol> {
  const symbols = tour.symbols ?? [];
  const found = new Map<string, TourSymbol>();
  for (const participant of visual.participants) {
    const name = normal(participant);
    if (!name) continue;
    let fits = symbols.filter((s) => s.qname === name);
    if (!fits.length) fits = symbols.filter((s) => s.name === name || s.qname.endsWith(`.${name}`));
    // A definition moved to another file is two symbols: the side in the head is the one to show.
    const arrived = new Set(fits.filter((s) => s.movedFrom).map((s) => s.qname));
    fits = fits.filter((s) => !(s.movedTo && arrived.has(s.qname)));
    if (fits.length > 1) {
      const cited = new Set(visual.steps.filter((step) => step.from === participant || step.to === participant).flatMap((step) => step.cites));
      const near = fits.filter((s) => s.hunkIds.some((id) => cited.has(id)));
      if (near.length) fits = near;
    }
    if (fits.length === 1) found.set(participant, fits[0]!);
  }
  return found;
}

/** What the PR does to a definition, as a step that runs it. */
function changeOf(symbol: TourSymbol): StepChange {
  switch (symbol.change) {
    case 'added':
      return 'new';
    case 'removed':
      return 'removed';
    case 'layout':
    case 'moved':
      return 'same';
    default:
      return 'changed';
  }
}

/** Whether `symbol` is `outer` or sits inside it, such as a method of a class. */
function within(byId: ReadonlyMap<string, TourSymbol>, symbol: TourSymbol, outer: TourSymbol): boolean {
  for (let s: TourSymbol | undefined = symbol; s; s = s.parent ? byId.get(s.parent) : undefined) if (s.id === outer.id) return true;
  return false;
}

/** The calls from `caller` (or code inside it) to `callee` (or code inside it). */
const callsFrom = (byId: ReadonlyMap<string, TourSymbol>, calls: readonly SymbolCall[], caller: TourSymbol, callee: TourSymbol) =>
  calls.filter((call) => {
    const from = byId.get(call.from);
    const to = byId.get(call.to);
    return from !== undefined && to !== undefined && within(byId, from, caller) && within(byId, to, callee);
  });

/**
 * A step's mark and whether the analysis backs it. A step inside one participant takes the
 * mark of that participant, and so does any step from a new or removed one. A step to a new or
 * removed definition is new or removed. Otherwise the call behind the step tells: one the PR
 * adds is new, one it removes is removed, and one that stays changes when its line or what it
 * calls changes. A step that answers a call (a return) goes the other way, and the same call
 * backs it.
 */
function stepFacts(tour: Tour, byId: ReadonlyMap<string, TourSymbol>, participants: ReadonlyMap<string, TourSymbol>, step: Step): StepFacts {
  const from = participants.get(step.from);
  const to = participants.get(step.to);
  if (step.from === step.to || (from && to && from.id === to.id)) return from ? { change: changeOf(from) } : {};
  if (from && (from.change === 'added' || from.change === 'removed')) return { change: changeOf(from) };
  if (!to) return {};
  const calls = tour.calls;
  if (!from || !calls) return { change: changeOf(to) };
  const call = callsFrom(byId, calls, from, to)[0] ?? callsFrom(byId, calls, to, from)[0];
  // A call to removed code is found by name only, so its absence proves nothing.
  if (!call) return { change: changeOf(to), ...(to.change === 'removed' ? {} : { unseen: true }) };
  if (to.change === 'added' || to.change === 'removed') return { change: changeOf(to) };
  if (call.side === 'head') return { change: 'new' };
  if (call.side === 'base') return { change: 'removed' };
  const callee = byId.get(call.to)!;
  return { change: call.edited || changeOf(callee) === 'changed' ? 'changed' : 'same' };
}

/** What the code says about each participant and step of a sequence; nothing for a tour without the syntax analysis. */
export function sequenceFacts(tour: Tour, visual: SequenceVisual): SequenceFacts {
  if (!tour.symbols?.length) return { participants: new Map(), steps: visual.steps.map(() => ({})) };
  const byId = new Map(tour.symbols.map((s) => [s.id, s]));
  const participants = participantSymbols(tour, visual);
  return { participants, steps: visual.steps.map((step) => stepFacts(tour, byId, participants, step)) };
}

/**
 * The calls between changed definitions to tell the narrator of a chapter: those that the
 * chapter's definitions make, or that reach them. Calls matched by name alone are left out.
 */
export function chapterCalls(tour: Tour, chapter: Chapter): Array<{ caller: TourSymbol; callee: TourSymbol; added: boolean }> {
  const byId = new Map((tour.symbols ?? []).map((s) => [s.id, s]));
  const hunks = new Set(chapter.hunkIds);
  const here = (symbol: TourSymbol) => symbol.hunkIds.some((id) => hunks.has(id));
  const out: Array<{ caller: TourSymbol; callee: TourSymbol; added: boolean }> = [];
  for (const call of tour.calls ?? []) {
    if (call.doubtful || call.side === 'base' || !call.kinds.includes('call')) continue;
    const caller = byId.get(call.from);
    const callee = byId.get(call.to);
    if (caller && callee && (here(caller) || here(callee))) out.push({ caller, callee, added: call.side === 'head' && caller.change !== 'added' });
  }
  return out;
}
