// Diagrams and tables beside the narration: how the chapters connect and the test coverage on
// the overview, and the narrator's sequence or table in a chapter. Both drawings are HTML. The
// chapters' structure is a few sentences, then cards that link to their chapters, placed on the
// server by ELK, with the arrows in an SVG that holds nothing but paths; a phone gets the
// sentences only. A sequence is a list of steps that wide screens lay out as lanes and arrows,
// with what the syntax analysis says of each participant and step; a phone reads it as a list.
import { partName, type ChapterShape } from '../core/parts.ts';
import { sequenceFacts, type StepChange } from '../core/sequence.ts';
import type { ChapterStructure, StructureLayout } from '../core/structure.ts';
import type { Coverage, MapEdge } from '../core/visuals.ts';
import type { SequenceVisual, TableVisual, Tour, UseKind, Visual } from '../core/types.ts';
import { empty, html, langAttr, rich, type Html } from './html.ts';
import type { TourLinks } from './layout.ts';
import { attentionOf, mainChapters } from './sidebar.ts';
import { changeMark, changeText, kindText, symbolsOf } from './symbols.ts';
import { chapterHeading, shortDir, type Texts } from './texts.ts';

const chips = (links: TourLinks, ids: readonly string[]) =>
  html`<span class="cites">${ids.map((id) => html`<a class="chip" href="${links.hunk(id)}">${id}</a>`)}</span>`;

/** Uses that only share a type or an import, which the structure lists but does not draw. */
const SHARES: ReadonlySet<UseKind> = new Set(['type', 'import']);
const sharesOnly = (edge: MapEdge) => !edge.guessed && Boolean(edge.kinds?.length) && edge.kinds!.every((k) => SHARES.has(k));

/** Joins pieces of markup as a list in the interface language: "1, 2 and 5". */
function joined(texts: Texts, items: Html[]): Html {
  const parts = new Intl.ListFormat(texts.locale, { type: 'conjunction' }).formatToParts(items.map((_, i) => `\u0000${i}\u0000`));
  return html`${parts.map((part) => (part.type === 'element' ? items[Number(part.value.slice(1, -1))]! : part.value))}`;
}

/**
 * An interface text with markup in some of its values: each such value goes in as a marker,
 * so the text is formatted (and translated) whole, then the markers become the markup.
 */
function withMarkup(texts: Texts, key: Parameters<Texts['t']>[0], params: Record<string, string | number>, slots: Record<string, Html>): Html {
  const names = Object.keys(slots);
  const text = texts.t(key, { ...params, ...Object.fromEntries(names.map((name, i) => [name, `\u0001${i}\u0001`])) });
  return html`${text.split(/\u0001(\d+)\u0001/).map((piece, i) => (i % 2 ? slots[names[Number(piece)]!]! : piece))}`;
}

/** What the sentences and the drawing need to tell about nodes: chapters, or a huge PR's parts. */
interface Nodes {
  structure: ChapterStructure;
  layout: StructureLayout | undefined;
  edges: readonly MapEdge[];
  /** The node in a sentence, as a link. */
  ref(id: string): Html;
  /** Its short label in text with no markup: an arrow's title, "used by 1, 3". */
  label(id: string): string;
  card(id: string, neighbours: readonly string[]): Html;
  /** Parts get bigger cards and their own interface texts. */
  parts: boolean;
  base: 'structure.base' | 'structure.partsBase';
  baseAll: 'structure.baseAll' | 'structure.partsBaseAll';
  usedByAll: 'structure.usedByAll' | 'structure.usedByAllParts';
}

/** The sentences on how nodes use each other, and their drawing when it is small enough to help. */
function structureOf(texts: Texts, nodes: Nodes): { facts: Html[]; drawing: Html } {
  const { t } = texts;
  const { structure, layout, edges } = nodes;
  const { base, rest, drawn, typesOnly, mutual } = structure;
  const refs = (ids: readonly string[]) => joined(texts, ids.map(nodes.ref));

  const facts: Html[] = [];
  if (base.length) {
    const all = structure.usesBase.length === rest.length;
    facts.push(html`<div><dt>${t('structure.factBase')}</dt><dd>${withMarkup(texts, all ? nodes.baseAll : nodes.base, { users: structure.usesBase.length, others: rest.length, count: base.length }, { chapters: refs(base) })}</dd></div>`);
  }
  if (rest.length) {
    const oneWay = drawn.filter((e) => !mutual.some(([a, b]) => (a === e.from && b === e.to) || (a === e.to && b === e.from)));
    const sentences: Html[] = [];
    if (!drawn.length) {
      sentences.push(withMarkup(texts, 'structure.independent', {}, { chapters: refs(rest) }));
    } else if (structure.verdict === 'drawing') {
      // One sentence per node that uses others, in reading order: "8 uses 2, 3 and 4".
      const byUser = new Map<string, string[]>();
      for (const e of oneWay) byUser.set(e.to, [...(byUser.get(e.to) ?? []), e.from]);
      const told = [...byUser].slice(0, 4);
      const more = [...byUser].slice(4).reduce((n, [, definers]) => n + definers.length, 0);
      const uses = told.map(([user, definers]) => withMarkup(texts, 'structure.uses', {}, { user: nodes.ref(user), definers: refs(definers) }));
      if (uses.length) sentences.push(html`${uses.map((u, i) => html`${i ? '; ' : ''}${u}`)}${more ? html` ${t('structure.moreLinks', { count: more })}` : '.'}`);
      for (const [a, b] of mutual) sentences.push(withMarkup(texts, 'structure.mutual', {}, { a: nodes.ref(a), b: nodes.ref(b) }));
    } else if (structure.verdict === 'tangle') {
      sentences.push(withMarkup(texts, 'structure.tangle', {}, { chapters: refs(structure.cycle) }));
    } else {
      sentences.push(html`${t('structure.large', { count: rest.length })}`);
    }
    facts.push(html`<div><dt>${t('structure.factLinks')}</dt><dd>${sentences.map((s, i) => html`${i ? ' ' : ''}${s}`)}</dd></div>`);
  }
  if (typesOnly.length) facts.push(html`<div><dt>${t('structure.factTypes')}</dt><dd>${t('structure.typesOnly', { count: typesOnly.length })}</dd></div>`);

  if (structure.verdict !== 'drawing' || !(base.length || drawn.length) || (drawn.length && !layout)) return { facts, drawing: empty };
  // Lit together when a card is pointed at: what the drawing links it to, and the base it uses or that uses it.
  const shown = edges.filter((e) => drawn.includes(e) || base.includes(e.from) || base.includes(e.to));
  const neighbours = (id: string) => [...new Set(shown.flatMap((e) => (e.from === id ? [e.to] : e.to === id ? [e.from] : [])))];
  const arrow = (from: string, to: string) => {
    const edge = drawn.find((e) => e.from === from && e.to === to);
    return t('structure.arrow', { user: nodes.label(to), definer: nodes.label(from), names: (edge?.symbols ?? []).slice(0, 6).join(', ') });
  };
  const restCards = layout
    ? html`<div class="structure-graph">
        <svg class="structure-links" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" aria-hidden="true" focusable="false">
          <defs>${['structure-arrow', 'structure-arrow-hot'].map((id) => html`<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"></path></marker>`)}</defs>
          ${layout.links.map((l) => html`<path data-from="${l.from}" data-to="${l.to}" d="M${l.points.map(([x, y]) => `${x},${y}`).join(' L')}" marker-end="url(#structure-arrow)"><title>${arrow(l.from, l.to)}</title></path>`)}
        </svg>
        ${layout.cards.map((c) => html`<div class="structure-pos" style="left:${c.x}px;top:${c.y}px">${nodes.card(c.id, neighbours(c.id))}</div>`)}
      </div>`
    : rest.length
      ? html`<div class="structure-row">${rest.map((id) => nodes.card(id, neighbours(id)))}</div>`
      : empty;
  const usedBy = structure.usesBase.length === rest.length ? t(nodes.usedByAll) : t('structure.usedBy', { chapters: structure.usesBase.map(nodes.label).join(', ') });
  const drawing = html`<figure class="structure-drawing${nodes.parts ? ' parts' : ''}">
    ${base.length
      ? html`<div class="structure-base">
          <div class="structure-band-label">${t('structure.baseBand')}</div>
          <div class="structure-row">${base.map((id) => nodes.card(id, neighbours(id)))}</div>
        </div>
        ${rest.length ? html`<div class="structure-down" aria-hidden="true"><span>${usedBy}</span></div>` : empty}`
      : empty}
    ${restCards}
    <figcaption class="muted">${t('structure.caption')}</figcaption>
  </figure>`;
  return { facts, drawing };
}

/**
 * How the chapters connect: which to read first because most others use what they define,
 * how the rest use each other, and a drawing of that when it is small enough to help (not on a
 * phone, where the sentences say the same). A PR with too many chapters to draw gets the same
 * for its parts, and the chapters of each part. Every link between chapters, with the names
 * it carries, is in the folded list at the end.
 */
export function structureFigure(texts: Texts, links: TourLinks, tour: Tour, shape: ChapterShape) {
  const { t, fmt } = texts;
  const { map } = shape;
  const number = new Map(mainChapters(tour).map((c, i) => [c.id, i + 1]));
  const byId = new Map(map.chapters.map((c) => [c.id, c]));
  const num = (id: string) => html`<a class="num" href="${links.chapter(id)}">${number.get(id) ?? id}</a>`;
  const nums = (ids: readonly string[]) => joined(texts, ids.map(num));
  const title = (id: string) => {
    const chapter = byId.get(id)!;
    return html`<span${langAttr(tour.narrations[id] ? tour.language : undefined)}>${chapterHeading(tour, chapter, texts).main}</span>`;
  };
  const name = (id: string) => html`<a href="${links.chapter(id)}"><span class="num">${number.get(id) ?? id}</span> ${title(id)}</a>`;
  const careful = (id: string) => attentionOf(tour, byId.get(id)!) === 'careful';

  const users = map.chapters.filter((c) => map.edges.some((e) => e.to === c.id));
  const list = () => html`<ul class="map-list">
    ${users.map(
      (chapter) => html`<li>
        ${name(chapter.id)}
        <span class="muted">${t('map.uses')}</span>
        <ul>
          ${map.edges
            .filter((e) => e.to === chapter.id)
            .map(
              (e) =>
                html`<li>${name(e.from)} <span class="symbols">${e.symbols.slice(0, 4).map((s) => html`<code>${s}</code> `)}${e.symbols.length > 4 ? html`<span class="muted">+${fmt(e.symbols.length - 4)}</span>` : empty}</span>${sharesOnly(e) ? html` <span class="muted">${t('structure.typesTag')}</span>` : empty}</li>`,
            )}
        </ul>
      </li>`,
    )}
  </ul>`;
  const allLinks = html`<details class="visual-fold"><summary>${t('structure.allLinks', { count: map.edges.length })}</summary>${list()}</details>`;

  const chapterCard = (id: string, neighbours: readonly string[]) => {
    const attention = attentionOf(tour, byId.get(id)!);
    return html`<a class="node-card" href="${links.chapter(id)}" data-node="${id}" data-links="${neighbours.join(' ')}">
      <span class="node-head"><span class="dot attention-${attention}" aria-hidden="true"></span><span class="num">${number.get(id) ?? id}</span>${attention === 'careful' ? html`<span class="node-careful">${t('attention.careful')}</span>` : html`<span class="sr-only">${t(`attention.${attention}`)}</span>`}</span>
      <span class="node-title">${title(id)}</span>
    </a>`;
  };

  const { parts } = shape;
  if (!parts) {
    const { facts, drawing } = structureOf(texts, {
      structure: shape.structure,
      layout: shape.layout,
      edges: map.edges,
      ref: num,
      label: (id) => String(number.get(id) ?? id),
      card: chapterCard,
      parts: false,
      base: 'structure.base',
      baseAll: 'structure.baseAll',
      usedByAll: 'structure.usedByAll',
    });
    const unlinked = map.chapters.filter((c) => !shape.structure.linked.includes(c.id)).map((c) => c.id);
    if (unlinked.length) facts.push(html`<div><dt>${t('structure.factUnlinked')}</dt><dd>${nums(unlinked)}</dd></div>`);
    return html`<section class="chapter-map" id="structure">
      <h2>${t('map.title')}</h2>
      <dl class="structure-facts">${facts}</dl>
      ${drawing}
      ${allLinks}
    </section>`;
  }

  // A huge PR: the same for its parts, then the chapters of each part.
  const byPart = new Map(parts.parts.map((p, i) => [p.id, { part: p, n: i + 1, name: partName(tour, p) }]));
  const partTitle = (id: string) => {
    const { n, name: named } = byPart.get(id)!;
    return named ? html`<span${langAttr(tour.language)}>${named}</span>` : html`${t('structure.part', { n })}`;
  };
  const partRef = (id: string) => html`<a href="#part-${byPart.get(id)!.n}">${partTitle(id)}</a>`;
  const partLabel = (id: string) => byPart.get(id)!.name ?? t('structure.part', { n: byPart.get(id)!.n });
  const partCard = (id: string, neighbours: readonly string[]) => {
    const { part, n, name: named } = byPart.get(id)!;
    const risky = part.chapters.filter(careful).length;
    return html`<a class="node-card part-card" href="#part-${n}" data-node="${id}" data-links="${neighbours.join(' ')}">
      <span class="node-head"><span class="num">${t('structure.part', { n })}</span>${risky ? html`<span class="node-careful"><span class="dot attention-careful" aria-hidden="true"></span> ${t('structure.partCareful', { count: risky })}</span>` : empty}</span>
      <span class="node-title">${named ? html`<span${langAttr(tour.language)}>${named}</span>` : html`<code>${shortDir(part.folder) || '/'}</code>`}</span>
      <span class="part-meta">${t('structure.partSize', { chapters: part.chapters.length, lines: part.lines })}</span>
    </a>`;
  };
  const { facts, drawing } = structureOf(texts, {
    structure: parts.structure,
    layout: shape.partsLayout,
    edges: parts.edges,
    ref: partRef,
    label: partLabel,
    card: partCard,
    parts: true,
    base: 'structure.partsBase',
    baseAll: 'structure.partsBaseAll',
    usedByAll: 'structure.usedByAllParts',
  });
  facts.unshift(html`<div><dt>${t('structure.factParts')}</dt><dd>${t('structure.parts', { chapters: shape.structure.linked.length, count: parts.parts.length })}</dd></div>`);
  if (parts.unlinked.length) facts.push(html`<div><dt>${t('structure.factUnlinked')}</dt><dd>${nums(parts.unlinked)}</dd></div>`);

  const partList = html`<ol class="parts-list">
    ${parts.parts.map((part) => {
      const { n } = byPart.get(part.id)!;
      const uses = parts.edges.filter((e) => e.to === part.id).map((e) => e.from);
      return html`<li id="part-${n}">
        <h3><span class="num">${t('structure.part', { n })}</span> ${byPart.get(part.id)!.name ? partTitle(part.id) : empty}</h3>
        <p class="muted">
          ${withMarkup(texts, 'structure.partWhere', { chapters: part.chapters.length, lines: part.lines }, { folder: html`<code>${shortDir(part.folder) || '/'}</code>` })}
          ${part.names.length ? withMarkup(texts, 'structure.partNames', {}, { names: joined(texts, part.names.map((s) => html`<code>${s}</code>`)) }) : empty}
          ${uses.length ? withMarkup(texts, 'structure.partUses', {}, { parts: joined(texts, uses.map(partRef)) }) : empty}
        </p>
        <ul class="part-chapters">
          ${part.chapters.map((id) => {
            const attention = attentionOf(tour, byId.get(id)!);
            return html`<li><a href="${links.chapter(id)}"><span class="dot attention-${attention}" aria-hidden="true"></span><span class="num">${number.get(id) ?? id}</span> ${title(id)}<span class="sr-only">, ${t(`attention.${attention}`)}</span></a></li>`;
          })}
        </ul>
      </li>`;
    })}
  </ol>`;

  return html`<section class="chapter-map" id="structure">
    <h2>${t('map.title')}</h2>
    <dl class="structure-facts">${facts}</dl>
    ${drawing}
    ${partList}
    ${allLinks}
  </section>`;
}

/** Which code chapter the PR's tests reach, and which none does. */
export function coverageTable(texts: Texts, links: TourLinks, tour: Tour, coverage: Coverage[]) {
  const { t } = texts;
  const number = new Map(mainChapters(tour).map((c, i) => [c.id, i + 1]));
  const testChapter = (hunkId: string) => links.chapterOf(hunkId);
  return html`<table class="coverage-table">
    <caption>${t('coverage.caption')}</caption>
    <thead><tr><th scope="col">${t('coverage.chapter')}</th><th scope="col">${t('coverage.tests')}</th></tr></thead>
    <tbody>
      ${coverage.map(
        ({ chapter, tests }) => html`<tr${tests.length ? empty : html` class="uncovered"`}>
          <th scope="row"><a href="${links.chapter(chapter.id)}"><span class="num">${number.get(chapter.id) ?? chapter.id}</span> <span${langAttr(tour.narrations[chapter.id] ? tour.language : undefined)}>${chapterHeading(tour, chapter, texts).main}</span></a></th>
          <td>
            ${tests.length
              ? html`${tests.slice(0, 8).map((test) => {
                  const where = testChapter(test.hunkIds[0]!);
                  return html`<a class="chip" href="${where ? `${links.chapter(where)}#test-${test.id}` : links.hunk(test.hunkIds[0]!)}" title="${test.name}">${test.id}</a> `;
                })}${tests.length > 8 ? html`<span class="muted">+${tests.length - 8}</span>` : empty}`
              : html`<span class="no-tests">${t('coverage.none')}</span>`}
          </td>
        </tr>`,
      )}
    </tbody>
  </table>`;
}

function caseTable(texts: Texts, links: TourLinks, visual: TableVisual, lang: string | undefined) {
  return html`<figure class="visual visual-table">
    <figcaption${langAttr(lang)}>${visual.caption}</figcaption>
    <table class="case-table"${langAttr(lang)}>
      <thead><tr>${visual.columns.map((column) => html`<th scope="col">${column}</th>`)}<th scope="col" class="cites-col"><span class="sr-only">${texts.t('visual.cites')}</span></th></tr></thead>
      <tbody>
        ${visual.rows.map(
          (row) => html`<tr>
            ${row.cells.map((cell, i) => (i === 0 ? html`<th scope="row" data-label="${visual.columns[i]}">${rich(cell)}</th>` : html`<td data-label="${visual.columns[i]}">${rich(cell)}</td>`))}
            <td class="cites-col">${chips(links, row.cites)}</td>
          </tr>`,
        )}
      </tbody>
    </table>
  </figure>`;
}

const STEP_CHANGES: readonly StepChange[] = ['new', 'changed', 'removed', 'same'];

/** A code name that may wrap between its words: `cart<wbr>Total`, `REGION_<wbr>RATES`, `Cart.<wbr>total`. */
const breakable = (name: string): Html => {
  const pieces = name.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[._/-])(?=\w)/);
  return html`${pieces.map((piece, i) => (i ? html`<wbr>${piece}` : html`${piece}`))}`;
};

/**
 * A narrator's sequence: the participants, each linked to the definition it names when the
 * syntax analysis found one, then the steps. On a wide screen each step is an arrow between
 * lanes; on a narrow one, a line of the list. A step says whether the PR adds it, changes it,
 * removes it or leaves it as it was, when the code tells, and when no call backs it.
 */
function sequenceFigure(texts: Texts, links: TourLinks, tour: Tour, chapterId: string, visual: SequenceVisual): Html {
  const { t } = texts;
  const lang = tour.language;
  const facts = sequenceFacts(tour, visual);
  const symbols = symbolsOf(tour);
  const lane = new Map(visual.participants.map((name, i) => [name, i + 1]));
  const lanes = visual.participants.length;
  // When every step is new, the marks say nothing the chapter does not.
  const shown = new Set(facts.steps.map((step) => step.change).filter((change) => change !== undefined));
  const marks = !(shown.size === 1 && shown.has('new'));
  const unseen = facts.steps.some((step) => step.unseen);

  const heads = visual.participants.map((name, i) => {
    const symbol = facts.participants.get(name);
    if (!symbol) return html`<li class="lane-${i + 1}"><span class="sequence-head">${breakable(name)}</span></li>`;
    const change = changeText(texts, symbols, symbol);
    return html`<li class="lane-${i + 1}">
      <a class="sequence-head" href="${links.hunk(symbol.hunkIds[0]!)}" title="${kindText(texts, symbol.kind)} ${symbol.qname}: ${change}">${changeMark(symbol.change)}<span>${breakable(name)}</span><span class="sr-only">, ${change}</span></a>
    </li>`;
  });

  const steps = visual.steps.map((step, i) => {
    const fact = facts.steps[i]!;
    const from = lane.get(step.from)!;
    const to = lane.get(step.to)!;
    // A step inside one participant loops on its lane, with its text towards the free side.
    const self = from === to;
    const end = self && from === lanes && lanes > 1;
    const start = self ? (end ? 1 : from) : Math.min(from, to);
    const span = self ? (end ? lanes : lanes - from + 1) : Math.abs(to - from) + 1;
    const way = self ? (end ? 'self self-end' : 'self') : to > from ? 'to-right' : 'to-left';
    const change = marks ? fact.change : undefined;
    return html`<li class="sequence-step${change ? html` is-${change}` : empty}${fact.unseen ? html` is-unseen` : empty}">
      <span class="step-actors">${step.from}${self ? empty : html` <span aria-hidden="true">→</span><span class="sr-only">${t('visual.to')}</span> ${step.to}`}</span>
      <span class="step-arrow lane-${start} span-${span} ${way}"><span class="step-label"><span class="step-n" aria-hidden="true">${i + 1}</span> <span${langAttr(lang)}>${rich(step.text)}</span></span></span>
      <span class="step-meta">${change ? html`<span class="step-mark is-${change}">${t(`sequence.${change}`)}</span>` : empty}${fact.unseen
        ? html`<span class="step-unseen" title="${t('sequence.unseenHint')}">${t('sequence.unseen')}</span>`
        : empty}${chips(links, step.cites)}</span>
    </li>`;
  });

  const legend = [
    ...(marks ? STEP_CHANGES.filter((change) => shown.has(change)).map((change) => html`<li><span class="step-mark is-${change}">${t(`sequence.${change}`)}</span> ${t(`sequence.legend.${change}`)}</li>`) : []),
    ...(unseen ? [html`<li><span class="step-unseen">${t('sequence.unseen')}</span> ${t('sequence.unseenHint')}</li>`] : []),
  ];

  return html`<figure class="visual sequence-figure" id="visual-${chapterId}">
    <figcaption${langAttr(lang)}>${visual.caption}</figcaption>
    ${legend.length ? html`<ul class="sequence-legend">${legend}</ul>` : empty}
    <div class="sequence lanes-${lanes}">
      <ul class="sequence-heads" aria-label="${t('sequence.participants')}">${heads}</ul>
      <ol class="sequence-steps">${steps}</ol>
    </div>
  </figure>`;
}

/** The narrator's visual of one chapter: a sequence of steps, or a table of cases. */
export function chapterVisual(texts: Texts, links: TourLinks, tour: Tour, chapterId: string, visual: Visual): Html {
  if (visual.kind === 'table') return caseTable(texts, links, visual, tour.language);
  return sequenceFigure(texts, links, tour, chapterId, visual);
}
