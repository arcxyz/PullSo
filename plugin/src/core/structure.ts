// The shape of a PR's chapters, for the overview: which chapters to read first because most
// of the others use what they define (the base), how the rest use each other, and whether
// that fits a drawing small enough to help. Measured on 155 public PRs, a drawing of every
// link between chapters is rarely readable; base first, then only the links that carry
// behaviour, is.
import elkjs from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs/lib/elk-api.js';
import type { UseKind } from './types.ts';
import type { ChapterMap, MapEdge } from './visuals.ts';

/** At most this many chapters make the base. */
export const BASE_MAX = 3;
/** A drawing shows at most this many chapters with links, this many linked pairs, and cards in all. */
export const DRAW_MAX_LINKED = 9;
export const DRAW_MAX_PAIRS = 10;
export const DRAW_MAX_CARDS = 12;

/** Uses that carry behaviour: a link made only of types or imports is listed, not drawn. */
const BEHAVIOUR: ReadonlySet<UseKind> = new Set(['call', 'inheritance', 'reference']);

/** Whether a link is drawn: it carries behaviour, or it was matched line by line, whose kind nobody knows. */
export const drawnLink = (edge: MapEdge) => edge.guessed === true || !edge.kinds || edge.kinds.some((k) => BEHAVIOUR.has(k));

export type StructureVerdict = 'drawing' | 'tangle' | 'large';

export interface ChapterStructure {
  /** Chapters with at least one link, in reading order. */
  linked: string[];
  /** Chapters most of the others use, in reading order: read them first. */
  base: string[];
  /** The other linked chapters, in reading order. */
  rest: string[];
  /** Chapters of the rest that use something the base defines. */
  usesBase: string[];
  /** Links among the rest that the drawing shows. */
  drawn: MapEdge[];
  /** Links among the rest that share only types or imports: in the list, not the drawing. */
  typesOnly: MapEdge[];
  /** Pairs of the rest that use each other, through drawn links. */
  mutual: Array<[string, string]>;
  /** The biggest group of the rest whose chapters reach one another through drawn links. */
  cycle: string[];
  verdict: StructureVerdict;
}

/** Strongly connected groups of a directed graph (Tarjan), each in the order of `nodes`. */
function groups(nodes: readonly string[], next: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (v: string) => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    onStack.add(v);
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      found.push(nodes.filter((n) => group.includes(n)));
    }
  };
  for (const v of nodes) if (!index.has(v)) visit(v);
  return found;
}

/**
 * The base, the rest and what to draw. A chapter joins the base when at least two thirds of
 * the remaining chapters (and three or more) use what it defines; up to BASE_MAX of them, the
 * most used first. Types count for the base, since a shared type is read first too.
 */
export const chapterStructure = (map: ChapterMap): ChapterStructure =>
  structureOf(
    map.chapters.map((c) => c.id),
    map.edges,
  );

/** The same for any nodes in reading order (chapters, or the parts of a huge PR) and the links between them. */
export function structureOf(ids: readonly string[], edges: readonly MapEdge[]): ChapterStructure {
  const order = new Map(ids.map((id, i) => [id, i]));
  const byOrder = (a: string, b: string) => order.get(a)! - order.get(b)!;
  const linked = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort(byOrder);
  const users = new Map<string, Set<string>>(linked.map((id) => [id, new Set()]));
  for (const edge of edges) users.get(edge.from)!.add(edge.to);

  const base: string[] = [];
  const rest = new Set(linked);
  const usersIn = (id: string) => [...users.get(id)!].filter((u) => rest.has(u)).length;
  while (base.length < BASE_MAX && rest.size >= 4) {
    const candidate = [...rest].sort((a, b) => usersIn(b) - usersIn(a) || byOrder(a, b))[0]!;
    if (usersIn(candidate) < Math.max(3, Math.ceil((2 * (rest.size - 1)) / 3))) break;
    base.push(candidate);
    rest.delete(candidate);
  }
  base.sort(byOrder);

  const among = edges.filter((e) => rest.has(e.from) && rest.has(e.to));
  const drawn = among.filter(drawnLink);
  const typesOnly = among.filter((e) => !drawnLink(e));
  const next = new Map<string, Set<string>>();
  for (const edge of drawn) next.set(edge.from, (next.get(edge.from) ?? new Set()).add(edge.to));
  const inDrawing = [...new Set(drawn.flatMap((e) => [e.from, e.to]))].sort(byOrder);
  const cycle = groups(inDrawing, next).sort((a, b) => b.length - a.length)[0] ?? [];
  const pairs = new Set(drawn.map((e) => [e.from, e.to].sort(byOrder).join('>')));
  const mutual = drawn
    .filter((e) => byOrder(e.from, e.to) < 0 && drawn.some((f) => f.from === e.to && f.to === e.from))
    .map((e): [string, string] => [e.from, e.to]);
  const restList = [...rest].sort(byOrder);

  let verdict: StructureVerdict = 'large';
  if (inDrawing.length <= DRAW_MAX_LINKED && pairs.size <= DRAW_MAX_PAIRS && base.length + restList.length <= DRAW_MAX_CARDS) verdict = 'drawing';
  else if (cycle.length >= Math.max(3, Math.floor(restList.length / 2)) && restList.length >= 4) verdict = 'tangle';

  return {
    linked,
    base,
    rest: restList,
    usesBase: restList.filter((id) => base.some((b) => users.get(b)!.has(id))),
    drawn,
    typesOnly,
    mutual,
    cycle: cycle.length > 1 ? cycle : [],
    verdict,
  };
}

/** Where the drawing puts each card of the rest and how each drawn link runs, in CSS pixels. */
export interface StructureLayout {
  width: number;
  height: number;
  cards: Array<{ id: string; x: number; y: number }>;
  links: Array<{ from: string; to: string; points: Array<[number, number]> }>;
}

/** Size of a chapter card in the drawing, and of a part's; app.css gives the cards the same size. */
export const CARD_WIDTH = 180;
export const CARD_HEIGHT = 72;
export const PART_WIDTH = 230;
export const PART_HEIGHT = 92;

// elkjs is CommonJS: Node hands over its module.exports, whose `default` is the same constructor.
const elk = new elkjs.default();

/**
 * Lays out the rest of a drawable structure top-down, definitions above their uses, with
 * ELK's layered algorithm on the server. Undefined when there is nothing to lay out.
 */
export async function layoutStructure(structure: ChapterStructure, card = { width: CARD_WIDTH, height: CARD_HEIGHT }): Promise<StructureLayout | undefined> {
  if (structure.verdict !== 'drawing' || !structure.drawn.length) return undefined;
  const input: ElkNode = {
    id: 'rest',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.spacing.nodeNode': '16',
      'elk.layered.spacing.nodeNodeBetweenLayers': '36',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.separateConnectedComponents': 'false',
      'elk.padding': '[top=0,left=0,bottom=0,right=0]',
    },
    children: structure.rest.map((id) => ({ id, width: card.width, height: card.height })),
    edges: structure.drawn.map((e, i) => ({ id: `e${i}`, sources: [e.from], targets: [e.to] })),
  };
  const graph = await elk.layout(input);
  const cards = (graph.children ?? []).map((n) => ({ id: n.id, x: Math.round(n.x ?? 0), y: Math.round(n.y ?? 0) }));
  const links = (graph.edges ?? []).map((edge, i) => {
    const section = edge.sections?.[0];
    const points = section ? [section.startPoint, ...(section.bendPoints ?? []), section.endPoint] : [];
    return { from: structure.drawn[i]!.from, to: structure.drawn[i]!.to, points: points.map((p): [number, number] => [Math.round(p.x), Math.round(p.y)]) };
  });
  return {
    width: Math.max(0, ...cards.map((c) => c.x + card.width)) + 2,
    height: Math.max(0, ...cards.map((c) => c.y + card.height)) + 2,
    cards,
    links,
  };
}
