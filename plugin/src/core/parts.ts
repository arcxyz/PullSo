// The parts of a huge PR. When the chapters with links are too many to draw, PullSo groups them
// by what they use of each other: communities of the chapter links (Louvain, weighted by the
// names each link carries), not folders, which on real PRs leave one part with nearly every
// chapter. The base-and-rest rule then applies to the parts. Claude names the parts when it
// writes the overview; until then each goes by its main folder and the names other parts use.
import { chapterStructure, DRAW_MAX_CARDS, layoutStructure, PART_HEIGHT, PART_WIDTH, structureOf, type ChapterStructure, type StructureLayout } from './structure.ts';
import type { Tour, UseKind } from './types.ts';
import type { ChapterMap, MapEdge } from './visuals.ts';

export interface Part {
  /** "P1", numbered by the part's first chapter in reading order. */
  id: string;
  /** Its chapters, in reading order. */
  chapters: string[];
  /** Changed lines in its chapters. */
  lines: number;
  /** The folder its files share, or the one with most of its changed lines when that says more. */
  folder: string;
  /** Names the part defines that other parts use, the most used first (at most three). */
  names: string[];
}

export interface ChapterParts {
  parts: Part[];
  /** Links between parts, from the part that defines names to the part that uses them. */
  edges: MapEdge[];
  /** Base, rest and verdict of the parts themselves. */
  structure: ChapterStructure;
  /** Chapters with no link to any other, in reading order. */
  unlinked: string[];
}

/** Fewer parts than this say nothing a list would not; more cannot be told apart. */
export const PARTS_MIN = 2;
export const PARTS_MAX = 8;

const USE_ORDER: readonly UseKind[] = ['inheritance', 'call', 'type', 'import', 'reference'];

/**
 * Louvain communities (modularity, resolution 1) of an undirected weighted graph. Nodes are
 * visited in the order given, never shuffled, so the same PR always gets the same parts.
 * `weights` holds each pair once, as "a>b" with a before b.
 */
export function communities(nodes: readonly string[], weights: ReadonlyMap<string, number>): string[][] {
  // The graph of the current level: node i of `level` stands for the original nodes in members[i].
  let members = nodes.map((n) => [n]);
  let adjacency = nodes.map(() => new Map<number, number>());
  const index = new Map(nodes.map((n, i) => [n, i]));
  for (const [key, weight] of weights) {
    const [a, b] = key.split('>').map((n) => index.get(n)!);
    adjacency[a!]!.set(b!, (adjacency[a!]!.get(b!) ?? 0) + weight);
    adjacency[b!]!.set(a!, (adjacency[b!]!.get(a!) ?? 0) + weight);
  }
  let loops = nodes.map(() => 0);
  const total = [...weights.values()].reduce((sum, w) => sum + w, 0);
  if (total === 0) return nodes.map((n) => [n]);

  for (;;) {
    const size = members.length;
    // A node's degree counts its own loop twice, as the aggregated edges inside it.
    const degree = adjacency.map((edges, i) => [...edges.values()].reduce((sum, w) => sum + w, 0) + 2 * loops[i]!);
    const community = members.map((_, i) => i);
    const sum = [...degree];
    let moved = false;
    for (let improved = true; improved; ) {
      improved = false;
      for (let u = 0; u < size; u++) {
        const toCommunity = new Map<number, number>();
        for (const [v, w] of adjacency[u]!) toCommunity.set(community[v]!, (toCommunity.get(community[v]!) ?? 0) + w);
        const own = community[u]!;
        sum[own]! -= degree[u]!;
        const gainOf = (c: number) => (toCommunity.get(c) ?? 0) / total - (sum[c]! * degree[u]!) / (2 * total * total);
        let best = own;
        let bestGain = gainOf(own);
        for (const c of toCommunity.keys()) {
          const gain = gainOf(c);
          if (gain > bestGain + 1e-12) {
            best = c;
            bestGain = gain;
          }
        }
        sum[best]! += degree[u]!;
        if (best !== own) {
          community[u] = best;
          improved = moved = true;
        }
      }
    }
    if (!moved) break;
    // Fold each community into one node of the next level, in the order of its first node.
    const renumber = new Map<number, number>();
    for (const c of community) if (!renumber.has(c)) renumber.set(c, renumber.size);
    const nextMembers: string[][] = [...renumber.keys()].map(() => []);
    const nextAdjacency = nextMembers.map(() => new Map<number, number>());
    const nextLoops = nextMembers.map(() => 0);
    for (let u = 0; u < size; u++) {
      const cu = renumber.get(community[u]!)!;
      nextMembers[cu]!.push(...members[u]!);
      nextLoops[cu]! += loops[u]!;
      for (const [v, w] of adjacency[u]!) {
        const cv = renumber.get(community[v]!)!;
        if (cu === cv) nextLoops[cu]! += w / 2;
        else nextAdjacency[cu]!.set(cv, (nextAdjacency[cu]!.get(cv) ?? 0) + w);
      }
    }
    members = nextMembers;
    adjacency = nextAdjacency;
    loops = nextLoops;
    if (members.length === size) break;
  }
  const order = new Map(nodes.map((n, i) => [n, i]));
  return members.map((group) => group.sort((a, b) => order.get(a)! - order.get(b)!)).sort((a, b) => order.get(a[0]!)! - order.get(b[0]!)!);
}

const dirOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** The folder all these paths are in ("" when none). */
function commonFolder(paths: Iterable<string>): string[] {
  let common: string[] | undefined;
  for (const path of paths) {
    const dir = dirOf(path).split('/').filter(Boolean);
    if (!common) common = dir;
    let i = 0;
    while (i < common.length && i < dir.length && common[i] === dir[i]) i++;
    common = common.slice(0, i);
  }
  return common ?? [];
}

/**
 * A part's folder: the one all its files share when that says more than the PR's own (in a
 * monorepo every part shares `packages`), else the folder with most of its changed lines.
 */
function folderOf(files: ReadonlyMap<string, number>, prFolder: readonly string[]): string {
  const common = commonFolder(files.keys());
  if (common.length > prFolder.length) return common.join('/');
  const lines = new Map<string, number>();
  for (const [path, count] of files) lines.set(dirOf(path), (lines.get(dirOf(path)) ?? 0) + count);
  return [...lines].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/**
 * The parts of a PR whose chapters with links are too many to draw, or undefined when they
 * are few enough, or when grouping them by their links gives one part (or nothing but pairs).
 */
export function chapterParts(tour: Tour, map: ChapterMap, structure = structureOf(map.chapters.map((c) => c.id), map.edges)): ChapterParts | undefined {
  if (structure.linked.length <= DRAW_MAX_CARDS) return undefined;
  const order = new Map(map.chapters.map((c, i) => [c.id, i]));
  const weights = new Map<string, number>();
  for (const edge of map.edges) {
    const key = [edge.from, edge.to].sort((a, b) => order.get(a)! - order.get(b)!).join('>');
    weights.set(key, (weights.get(key) ?? 0) + edge.symbols.length);
  }
  const groups = communities(structure.linked, weights);
  if (groups.length < PARTS_MIN || groups.length > PARTS_MAX) return undefined;

  const partOf = new Map(groups.flatMap((group, i) => group.map((id) => [id, `P${i + 1}`] as const)));
  const chapters = new Map(map.chapters.map((c) => [c.id, c]));
  const hunks = new Map(tour.hunks.map((h) => [h.id, h]));
  const edges = new Map<string, MapEdge>();
  const used = new Map<string, Map<string, number>>();
  for (const edge of map.edges) {
    const from = partOf.get(edge.from)!;
    const to = partOf.get(edge.to)!;
    if (from === to) continue;
    const key = `${from}>${to}`;
    const link = edges.get(key) ?? { from, to, symbols: [] };
    for (const name of edge.symbols) {
      if (!link.symbols.includes(name)) link.symbols.push(name);
      const counts = used.get(from) ?? new Map<string, number>();
      counts.set(name, (counts.get(name) ?? 0) + 1);
      used.set(from, counts);
    }
    if (edge.kinds) link.kinds = USE_ORDER.filter((k) => edge.kinds!.includes(k) || link.kinds?.includes(k));
    if (edge.guessed || !edge.kinds) link.guessed = true;
    edges.set(key, link);
  }

  const prFolder = commonFolder(map.chapters.flatMap((c) => c.hunkIds.map((id) => hunks.get(id)?.path ?? '')));
  const parts: Part[] = groups.map((group, i) => {
    const id = `P${i + 1}`;
    const files = new Map<string, number>();
    for (const chapterId of group) {
      for (const hunkId of chapters.get(chapterId)!.hunkIds) {
        const hunk = hunks.get(hunkId);
        if (hunk) files.set(hunk.path, (files.get(hunk.path) ?? 0) + hunk.additions + hunk.deletions);
      }
    }
    const names = [...(used.get(id) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    return {
      id,
      chapters: group,
      lines: group.reduce((sum, chapterId) => sum + chapters.get(chapterId)!.lines, 0),
      folder: folderOf(files, prFolder),
      names: names.slice(0, 3),
    };
  });
  const partEdges = [...edges.values()].sort((a, b) => Number(a.to.slice(1)) - Number(b.to.slice(1)) || Number(a.from.slice(1)) - Number(b.from.slice(1)));
  return {
    parts,
    edges: partEdges,
    structure: structureOf(
      parts.map((p) => p.id),
      partEdges,
    ),
    unlinked: map.chapters.filter((c) => !partOf.has(c.id)).map((c) => c.id),
  };
}

/** Claude's name for a part, when the overview gave one to these same chapters. */
export function partName(tour: Tour, part: Part): string | undefined {
  const key = part.chapters.join(',');
  return tour.overview?.parts?.find((name) => name.chapters.join(',') === key)?.title;
}

/** What the overview shows of how the chapters connect: the links, their shape and, when it is drawn, where everything goes. */
export interface ChapterShape {
  map: ChapterMap;
  structure: ChapterStructure;
  layout?: StructureLayout;
  /** A huge PR's parts, and where their drawing puts them. */
  parts?: ChapterParts;
  partsLayout?: StructureLayout;
}

/**
 * The structure of a map, a huge PR's parts and, for what is drawn, its layout. A layout that
 * fails leaves its drawing out, not the rest.
 */
export async function chapterShape(tour: Tour, map: ChapterMap): Promise<ChapterShape> {
  const structure = chapterStructure(map);
  const parts = structure.verdict === 'drawing' ? undefined : chapterParts(tour, map, structure);
  const [layout, partsLayout] = await Promise.all([
    layoutStructure(structure).catch(() => undefined),
    parts ? layoutStructure(parts.structure, { width: PART_WIDTH, height: PART_HEIGHT }).catch(() => undefined) : undefined,
  ]);
  return { map, structure, ...(layout ? { layout } : {}), ...(parts ? { parts } : {}), ...(partsLayout ? { partsLayout } : {}) };
}
