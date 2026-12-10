import { languageOf } from './classify.ts';
import { riskOf } from './facts.ts';
import { DRIZZLE_SNAPSHOT } from './schema/drizzle.ts';
import type { Chapter, ChapterKind, FileCategory, FileChange, Grouping, Hunk, RiskLevel, SymbolUse, TourSymbol, UseKind } from './types.ts';
import { formatLabel, label, UI_STRINGS, type Label, type UiKey } from './ui-strings.ts';

/** Chapters aim for 200 to 400 changed lines: one effective review session each. */
export const CHAPTER_MAX = 400;
export const CHAPTER_MIN = 80;

const RISK_ORDER: RiskLevel[] = ['high', 'medium', 'normal', 'low'];
/** Title and reason of the chapters PullSo builds by kind (moved code, lockfiles…). */
function fixed(title: UiKey, reason: UiKey) {
  return { autoTitle: UI_STRINGS[title], autoLabel: label(title), reason: UI_STRINGS[reason], why: [label(reason)] };
}

interface Group {
  hunks: Hunk[];
  why: Label;
}

interface DirNode {
  path: string;
  dirs: Map<string, DirNode>;
  files: Map<string, Hunk[]>;
  lines: number;
}

const changedLines = (hunks: Hunk[]) => hunks.reduce((n, h) => n + h.additions + h.deletions, 0);

function newNode(path: string): DirNode {
  return { path, dirs: new Map(), files: new Map(), lines: 0 };
}

const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'unit', 'integration', 'e2e']);
/** Stems too common to pair across folders: "index.test.ts" only pairs with an index.ts next to it. */
const GENERIC_STEMS = new Set(['index', 'main', 'mod', 'lib', 'utils', 'util', 'types', 'helpers', 'app', 'server', 'client', 'init', '__init__']);

const dirOf = (path: string) => path.split('/').slice(0, -1).join('/');

function testStem(testPath: string): string {
  const name = testPath.split('/').pop() ?? '';
  return name
    .replace(/\.(test|spec|e2e)(?=\.)/, '')
    .replace(/^test_/, '')
    .replace(/_test(?=\.)/, '')
    .replace(/Tests?(?=\.)/, '')
    .replace(/\.[^.]+$/, '');
}

/**
 * The code file a test exercises, when it is part of the PR: same stem, preferring the
 * same folder, then the folder whose path best mirrors the test's ("tests/billing/x" ->
 * "src/billing/x").
 */
function testSubjectPath(testPath: string, codeByStem: Map<string, string[]>): string | undefined {
  const stem = testStem(testPath);
  const candidates = codeByStem.get(stem) ?? [];
  if (candidates.length === 0) return undefined;
  const dir = dirOf(testPath);
  const same = candidates.find((c) => dirOf(c) === dir);
  if (same) return same;
  if (GENERIC_STEMS.has(stem)) return undefined;
  const testParts = dir.split('/').filter((p) => p && !TEST_DIRS.has(p));
  let best: string | undefined;
  let bestScore = -1;
  let tie = false;
  for (const candidate of candidates) {
    const parts = dirOf(candidate).split('/').filter(Boolean);
    let score = 0;
    while (score < parts.length && score < testParts.length && parts[parts.length - 1 - score] === testParts[testParts.length - 1 - score]) score += 1;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
      tie = false;
    } else if (score === bestScore) tie = true;
  }
  return tie && bestScore === 0 && candidates.length > 1 ? undefined : best;
}

/** A Prisma migration, kept next to its schema: `prisma/migrations/<name>/migration.sql`. */
const PRISMA_MIGRATION = /^(.*?)\/?migrations\/[^/]+\/migration\.sql$/;

/**
 * Drizzle's migrations and the TypeScript tables they are generated from (the hunks flagged as
 * a database schema), as pairs of paths that read as one change of the data model.
 */
function dataModelPairs(files: readonly FileChange[], hunks: readonly Hunk[]): Array<[string, string]> {
  // Prisma keeps its migrations next to the schema.
  const prisma = files.filter((f) => /\.prisma$/i.test(f.path));
  const pairs = files.flatMap((f) => {
    const folder = PRISMA_MIGRATION.exec(f.path)?.[1];
    return folder === undefined ? [] : prisma.filter((p) => dirOf(p.path) === folder).map((p): [string, string] => [f.path, p.path]);
  });
  const folders = new Set(files.flatMap((f) => (f.status === 'added' || f.status === 'renamed' ? (DRIZZLE_SNAPSHOT.exec(f.path)?.slice(1, 2) ?? []) : [])));
  if (!folders.size) return pairs;
  const migrations = files.filter((f) => /\.sql$/i.test(f.path) && [...folders].some((dir) => f.path.startsWith(dir) && !f.path.slice(dir.length).includes('/'))).map((f) => f.path);
  const schemas = [...new Set(hunks.filter((h) => /\.(m|c)?[jt]sx?$/.test(h.path) && h.flags.some((f) => f.kind === 'migration')).map((h) => h.path))];
  return [...pairs, ...migrations.flatMap((migration) => schemas.map((schema): [string, string] => [migration, schema]))];
}

/**
 * Folder a file is packed in: its own; for a test, the folder of the code it tests; for a
 * migration, the folder of its schema, so the two read as one change of the data model.
 */
function packDir(file: FileChange, codeByStem: Map<string, string[]>, schemaDir: ReadonlyMap<string, string>): string {
  const migration = PRISMA_MIGRATION.exec(file.path);
  if (migration) return migration[1]!;
  const schema = schemaDir.get(file.path);
  if (schema !== undefined) return schema;
  if (file.category !== 'test') return dirOf(file.path);
  const subject = testSubjectPath(file.path, codeByStem);
  return subject ? dirOf(subject) : dirOf(file.path);
}

function insert(root: DirNode, dir: string, filePath: string, hunk: Hunk) {
  let node = root;
  node.lines += hunk.additions + hunk.deletions;
  for (const part of dir ? dir.split('/') : []) {
    const childPath = node.path ? `${node.path}/${part}` : part;
    let child = node.dirs.get(part);
    if (!child) node.dirs.set(part, (child = newNode(childPath)));
    child.lines += hunk.additions + hunk.deletions;
    node = child;
  }
  const list = node.files.get(filePath) ?? [];
  list.push(hunk);
  node.files.set(filePath, list);
}

function allHunks(node: DirNode): Hunk[] {
  const result: Hunk[] = [];
  for (const [, hunks] of [...node.files].sort(([a], [b]) => a.localeCompare(b))) result.push(...hunks);
  for (const [, child] of [...node.dirs].sort(([a], [b]) => a.localeCompare(b))) result.push(...allHunks(child));
  return result;
}

const groupRisk = (hunks: Hunk[]) => riskOf(hunks.flatMap((h) => h.flags));

/** Joins neighbouring small groups of the same risk, so a migration never hides among UI tweaks. */
function mergeTiny(groups: Group[], where: string): Group[] {
  const merged: Group[] = [];
  for (const group of groups) {
    const last = merged.at(-1);
    const lines = changedLines(group.hunks);
    if (
      last &&
      (lines < CHAPTER_MIN || changedLines(last.hunks) < CHAPTER_MIN) &&
      changedLines(last.hunks) + lines <= CHAPTER_MAX &&
      groupRisk(last.hunks) === groupRisk(group.hunks)
    ) {
      last.hunks.push(...group.hunks);
      last.why = where ? label('reason.smallRelated', { path: where }) : label('reason.smallRelatedRoot');
    } else {
      merged.push({ hunks: [...group.hunks], why: group.why });
    }
  }
  return merged;
}

const RISK_RANK: Record<RiskLevel, number> = { high: 3, medium: 2, normal: 1, low: 0 };

/**
 * Risk used for packing a file. A test placed next to its subject takes the subject's
 * risk when that is higher, so the pair stays together.
 */
type PackingRisk = (key: string, hunks: Hunk[]) => RiskLevel;

/** True when every file under the folder carries the same risk level. */
function uniformRisk(node: DirNode, packingRisk: PackingRisk): boolean {
  const levels = new Set<string>();
  const visit = (n: DirNode) => {
    for (const [key, hunks] of n.files) levels.add(packingRisk(key, hunks));
    for (const child of n.dirs.values()) visit(child);
  };
  visit(node);
  return levels.size <= 1;
}

/** Recursive packing over the folder tree: a folder that fits becomes one chapter, otherwise it splits. */
function pack(node: DirNode, packingRisk: PackingRisk): Group[] {
  if (node.lines <= CHAPTER_MAX && uniformRisk(node, packingRisk)) {
    const hunks = allHunks(node);
    const paths = [...new Set(hunks.map((h) => h.path))];
    // The folder the files share, which can be deeper than the node (the root of a small PR).
    return [{ hunks, why: paths.length > 1 ? sameFolder(commonDir(paths)) : label('reason.oneFile') }];
  }

  const groups: Group[] = [];
  // Files directly in this folder first, so a folder's entry point precedes its subfolders.
  // Small files are packed together, one bin per risk level.
  const bins = new Map<string, Hunk[]>();
  const flushBin = (risk?: string) => {
    for (const [level, bin] of bins) {
      if (risk !== undefined && level !== risk) continue;
      if (bin.length) groups.push({ hunks: bin, why: sameFolder(node.path) });
      bins.delete(level);
    }
  };
  for (const [path, hunks] of [...node.files].sort(([a], [b]) => a.localeCompare(b))) {
    const lines = changedLines(hunks);
    const risk = packingRisk(path, hunks);
    if (lines > CHAPTER_MAX) {
      // One big file: consecutive hunks in parts of at most CHAPTER_MAX lines.
      const parts: Hunk[][] = [];
      let current: Hunk[] = [];
      for (const hunk of hunks) {
        if (current.length && changedLines(current) + hunk.additions + hunk.deletions > CHAPTER_MAX) {
          parts.push(current);
          current = [];
        }
        current.push(hunk);
      }
      if (current.length) parts.push(current);
      parts.forEach((part, i) =>
        groups.push({
          hunks: part,
          why: parts.length > 1 ? label('reason.largeFile', { path, part: i + 1, parts: parts.length }) : label('reason.oneFile'),
        }),
      );
    } else {
      const bin = bins.get(risk) ?? [];
      if (bin.length && changedLines(bin) + lines > CHAPTER_MAX) flushBin(risk);
      bins.set(risk, [...(bins.get(risk) ?? []), ...hunks]);
    }
  }
  flushBin();
  for (const [, child] of [...node.dirs].sort(([a], [b]) => a.localeCompare(b))) groups.push(...pack(child, packingRisk));
  return mergeTiny(groups, node.path);
}

function commonDir(paths: string[]): string {
  if (paths.length === 0) return '';
  const split = paths.map((p) => p.split('/').slice(0, -1));
  const first = split[0]!;
  let length = first.length;
  for (const parts of split) {
    let i = 0;
    while (i < length && parts[i] === first[i]) i += 1;
    length = i;
  }
  return first.slice(0, length).join('/');
}

function sharedSegments(a: string, b: string): number {
  const left = a ? a.split('/') : [];
  const right = b ? b.split('/') : [];
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
  return i + (a === b ? 0.5 : 0);
}

/** Languages of one stack: a small Vue change rather joins TypeScript than PHP at the same distance. */
const WEB = new Set(['tsx', 'typescript', 'jsx', 'javascript', 'svelte', 'vue', 'astro', 'css', 'scss']);
/** Data and docs go with any code. */
const ANY_STACK = new Set(['json', 'yaml', 'toml', 'markdown']);

function stacksOf(hunks: Hunk[]): Set<string> {
  const stacks = new Set<string>();
  for (const hunk of hunks) {
    const language = languageOf(hunk.path);
    if (language && !ANY_STACK.has(language)) stacks.add(WEB.has(language) ? 'web' : language);
  }
  return stacks;
}

/**
 * Second pass over the whole tree: a chapter under CHAPTER_MIN lines joins the closest
 * chapter (by folder) with the same risk, if the result still fits in CHAPTER_MAX. Between
 * chapters at the same distance, it joins one written in the same stack.
 */
function mergeAcross(groups: Group[]): Group[] {
  const result: Array<Group | undefined> = groups.map((g) => ({ hunks: [...g.hunks], why: g.why }));
  const dirOfGroup = (g: Group) => commonDir([...new Set(g.hunks.map((h) => h.path))]);
  let changed = true;
  while (changed) {
    changed = false;
    const bySize = result
      .map((g, i) => ({ g, i }))
      .filter((x): x is { g: Group; i: number } => x.g !== undefined && changedLines(x.g.hunks) < CHAPTER_MIN)
      .sort((a, b) => changedLines(a.g.hunks) - changedLines(b.g.hunks));
    for (const { g, i } of bySize) {
      const risk = groupRisk(g.hunks);
      const dir = dirOfGroup(g);
      const stacks = stacksOf(g.hunks);
      let best = -1;
      let bestScore = 0;
      result.forEach((other, j) => {
        if (!other || j === i || groupRisk(other.hunks) !== risk) return;
        if (changedLines(other.hunks) + changedLines(g.hunks) > CHAPTER_MAX) return;
        const shared = sharedSegments(dir, dirOfGroup(other));
        // Less than one folder level, so the stack only breaks ties, and never joins unrelated folders.
        const sameStack = [...stacksOf(other.hunks)].some((stack) => stacks.has(stack));
        const score = shared > 0 && sameStack ? shared + 0.25 : shared;
        if (score > bestScore) {
          best = j;
          bestScore = score;
        }
      });
      if (best < 0) continue;
      const target = result[best]!;
      target.hunks.push(...g.hunks);
      const where = dirOfGroup(target);
      target.why = where ? label('reason.smallRelated', { path: where }) : label('reason.smallRelatedRoot');
      result[i] = undefined;
      changed = true;
      break;
    }
  }
  return result.filter((g): g is Group => g !== undefined);
}

/** How strongly a use ties the file that uses a definition to the file that defines it. */
const USE_WEIGHT: Record<UseKind, number> = { inheritance: 3, call: 2, type: 1.5, reference: 1, import: 0.5 };

/**
 * The default grouping of parsed code: files whose changes define and use each other share a
 * chapter, whatever their folders (after ClusterChanges, Barnett et al. 2015). Each link between two files
 * is weighed by how one uses what the other defines, and damped for definitions that many files
 * use. Links join files strongest first while the chapter fits in CHAPTER_MAX, and high-risk
 * files only join each other. Files no link joins are packed by folder, as usual.
 */
function symbolGroups(
  entries: ReadonlyArray<{ hunk: Hunk; dir: string }>,
  uses: readonly SymbolUse[],
  symbols: readonly TourSymbol[],
  packingRisk: PackingRisk,
  pairs: ReadonlyArray<readonly [string, string]> = [],
): Group[] {
  const byFile = new Map<string, { dir: string; hunks: Hunk[] }>();
  for (const { hunk, dir } of entries) {
    const file = byFile.get(hunk.path) ?? { dir, hunks: [] };
    file.hunks.push(hunk);
    byFile.set(hunk.path, file);
  }
  const pathOf = new Map(entries.map(({ hunk }) => [hunk.id, hunk.path]));
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  const sure = uses.filter((use) => !use.doubtful && pathOf.has(use.hunkId) && symbolById.has(use.symbol));
  const usedFrom = new Map<string, Set<string>>();
  for (const use of sure) usedFrom.set(use.symbol, (usedFrom.get(use.symbol) ?? new Set()).add(pathOf.get(use.hunkId)!));

  type Link = { a: string; b: string; weight: number; names: Map<string, number> };
  const links = new Map<string, Link>();
  for (const use of sure) {
    const from = pathOf.get(use.hunkId)!;
    const symbol = symbolById.get(use.symbol)!;
    const weight = USE_WEIGHT[use.kinds[0]!] / Math.log2(2 + usedFrom.get(symbol.id)!.size);
    for (const to of new Set(symbol.hunkIds.map((id) => pathOf.get(id)))) {
      if (to === undefined || to === from) continue;
      const [a, b] = from < to ? [from, to] : [to, from];
      const link = links.get(`${a}\0${b}`) ?? { a, b, weight: 0, names: new Map() };
      link.weight += weight;
      link.names.set(symbol.name, (link.names.get(symbol.name) ?? 0) + weight);
      links.set(`${a}\0${b}`, link);
    }
  }

  // Union-find over files, each set with its changed lines and the names that joined it.
  const parent = new Map([...byFile.keys()].map((path) => [path, path]));
  const find = (path: string): string => {
    let root = path;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(path, root);
    return root;
  };
  const lines = new Map([...byFile].map(([path, file]) => [path, changedLines(file.hunks)]));
  const risk = new Map([...byFile].map(([path, file]) => [path, packingRisk(path, file.hunks)]));
  const names = new Map<string, Map<string, number>>();
  const credit = (root: string, link: Link) => {
    const own = names.get(root) ?? new Map<string, number>();
    for (const [name, weight] of link.names) own.set(name, (own.get(name) ?? 0) + weight);
    names.set(root, own);
  };
  // A schema and its migration first: one change of the data model, whatever else uses the tables.
  for (const [a, b] of pairs) {
    if (!byFile.has(a) || !byFile.has(b)) continue;
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb || lines.get(ra)! + lines.get(rb)! > CHAPTER_MAX) continue;
    parent.set(rb, ra);
    risk.set(ra, RISK_RANK[risk.get(rb)!] > RISK_RANK[risk.get(ra)!] ? risk.get(rb)! : risk.get(ra)!);
    lines.set(ra, lines.get(ra)! + lines.get(rb)!);
  }
  for (const link of [...links.values()].sort((x, y) => y.weight - x.weight || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))) {
    const [a, b] = [find(link.a), find(link.b)];
    if (a === b) {
      credit(a, link);
      continue;
    }
    // High-risk files join only each other, so security, data or money changes never hide in a
    // bigger chapter. Other levels mix: a changed API (medium) belongs with the code that calls it.
    const [ra, rb] = [risk.get(a)!, risk.get(b)!];
    if ((ra !== rb && (ra === 'high' || rb === 'high')) || lines.get(a)! + lines.get(b)! > CHAPTER_MAX) continue;
    parent.set(b, a);
    risk.set(a, RISK_RANK[rb] > RISK_RANK[ra] ? rb : ra);
    lines.set(a, lines.get(a)! + lines.get(b)!);
    for (const [name, weight] of names.get(b) ?? []) link.names.set(name, (link.names.get(name) ?? 0) + weight);
    credit(a, link);
  }

  const sets = new Map<string, string[]>();
  for (const path of byFile.keys()) sets.set(find(path), [...(sets.get(find(path)) ?? []), path]);
  const groups: Group[] = [];
  const alone = newNode('');
  for (const [root, paths] of sets) {
    if (paths.length > 1) {
      const top = [...(names.get(root) ?? [])].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 3);
      groups.push({ hunks: paths.flatMap((path) => byFile.get(path)!.hunks), why: label('reason.symbols', { names: top.map(([name]) => name).join(', ') }) });
    } else {
      const file = byFile.get(paths[0]!)!;
      for (const hunk of file.hunks) insert(alone, file.dir, paths[0]!, hunk);
    }
  }
  if (alone.lines > 0) groups.push(...pack(alone, packingRisk));
  return mergeAcross(groups);
}

/** A first title from the files alone; the narrator replaces it with what the chapter does. */
function autoTitle(hunks: Hunk[]): { text: string; label?: Label } {
  const paths = [...new Set(hunks.map((h) => h.path))];
  if (paths.length === 1) {
    const segments = [...new Set(hunks.map((h) => h.segment).filter((s) => s !== undefined))];
    return segments.length ? titled(label('title.filePart', { path: paths[0]! })) : { text: paths[0]! };
  }
  const dir = commonDir(paths);
  return titled(dir ? label('title.files', { dir, count: paths.length }) : label('title.repoRoot', { count: paths.length }));
}

const titled = (value: Label) => ({ text: formatLabel(value), label: value });
const sameFolder = (path: string) => (path ? label('reason.sameFolder', { path }) : label('reason.sameRoot'));

function chapterKind(hunks: Hunk[], filesById: Map<string, FileChange>): ChapterKind {
  const categories = new Set(hunks.map((h) => filesById.get(h.fileId)?.category));
  if (categories.size === 1 && categories.has('test')) return 'tests';
  if (categories.size === 1 && categories.has('docs')) return 'docs';
  return 'change';
}

function chapterRisk(kind: ChapterKind, hunks: Hunk[]): RiskLevel {
  const risk = riskOf(hunks.flatMap((h) => h.flags));
  if (risk === 'normal' && (kind === 'tests' || kind === 'docs')) return 'low';
  return risk;
}

const IDENT = /[A-Za-z_$][\w$]{2,}/g;

/**
 * Orders chapters: risk first, then definitions before their uses, then by path. When chapters
 * use each other, the one that leaves the fewest uses before their definition goes first.
 * Grouping always wins over ordering: chapters are never split to fix the order.
 */
function orderChapters(groups: Array<{ hunks: Hunk[]; risk: RiskLevel; title: { text: string } }>, uses: readonly SymbolUse[], symbols: readonly TourSymbol[]): number[] {
  const definedIn = new Map<string, number>();
  const groupOf = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const hunk of group.hunks) {
      groupOf.set(hunk.id, index);
      for (const name of hunk.defines) if (!definedIn.has(name)) definedIn.set(name, index);
    }
  });
  // For each chapter, how many uses tie it to each chapter of the same risk whose definitions it uses.
  const deps = groups.map(() => new Map<number, number>());
  const depend = (index: number, owner: number | undefined) => {
    if (owner !== undefined && owner !== index && groups[owner]!.risk === groups[index]!.risk) deps[index]!.set(owner, (deps[index]!.get(owner) ?? 0) + 1);
  };
  // Parsed files: what each hunk really uses. Doubtful matches by name do not reorder chapters.
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  for (const use of uses) {
    const index = groupOf.get(use.hunkId);
    const first = symbolById.get(use.symbol)?.hunkIds[0];
    if (index !== undefined && first && !use.doubtful) depend(index, groupOf.get(first));
  }
  groups.forEach((group, index) => {
    for (const hunk of group.hunks) {
      if (hunk.symbols) continue;
      for (const line of hunk.lines) {
        if (line[0] !== '+') continue;
        for (const match of line.matchAll(IDENT)) {
          depend(index, definedIn.get(match[0]));
        }
      }
    }
  });

  const order: number[] = [];
  const done = new Set<number>();
  // Uses whose definition is not placed yet: none for a chapter that is ready.
  const unmet = (i: number) => [...deps[i]!].reduce((n, [owner, count]) => n + (done.has(owner) ? 0 : count), 0);
  for (const risk of RISK_ORDER) {
    const tier = groups.map((g, i) => ({ g, i })).filter(({ g }) => g.risk === risk);
    while (tier.some(({ i }) => !done.has(i))) {
      const pending = tier.filter(({ i }) => !done.has(i)).map(({ g, i }) => ({ g, i, unmet: unmet(i) }));
      const pick = pending.sort((a, b) => a.unmet - b.unmet || a.g.title.text.localeCompare(b.g.title.text))[0]!;
      order.push(pick.i);
      done.add(pick.i);
    }
  }
  return order;
}

/** Deterministic first cut of the tour. The LLM may later rename, reorder and move hunks. */
export function buildChapters(files: FileChange[], hunks: Hunk[], uses: readonly SymbolUse[] = [], symbols: readonly TourSymbol[] = [], grouping: Grouping = 'symbols'): Chapter[] {
  const filesById = new Map(files.map((f) => [f.id, f]));
  const codeByStem = new Map<string, string[]>();
  for (const file of files) {
    if (file.category !== 'code') continue;
    const stem = (file.path.split('/').pop() ?? '').replace(/\.[^.]+$/, '');
    codeByStem.set(stem, [...(codeByStem.get(stem) ?? []), file.path]);
  }

  const hunksById = new Map(hunks.map((h) => [h.id, h]));
  const fileRisk = new Map<string, RiskLevel>();
  for (const file of files) fileRisk.set(file.path, riskOf(file.hunkIds.flatMap((id) => hunksById.get(id)?.flags ?? [])));
  const subjectOf = new Map<string, string>();
  for (const file of files) {
    if (file.category !== 'test') continue;
    const subject = testSubjectPath(file.path, codeByStem);
    if (subject) subjectOf.set(file.path, subject);
  }
  const packingRisk: PackingRisk = (path, fileHunks) => {
    const own = groupRisk(fileHunks);
    const subject = subjectOf.get(path);
    const theirs = subject ? fileRisk.get(subject) : undefined;
    return theirs && RISK_RANK[theirs] > RISK_RANK[own] ? theirs : own;
  };

  const pairs = dataModelPairs(files, hunks);
  // In folders, a migration goes where its schema is.
  const schemaDir = new Map(pairs.map(([migration, schema]) => [migration, dirOf(schema)]));
  const root = newNode('');
  const mechanical: Hunk[] = [];
  const whitespace: Hunk[] = [];
  const commentOnly: Hunk[] = [];
  const noise = new Map<FileCategory, Hunk[]>();
  const changes: Array<{ hunk: Hunk; dir: string }> = [];
  for (const hunk of hunks) {
    const file = filesById.get(hunk.fileId)!;
    if (hunk.kind === 'noise') {
      const list = noise.get(file.category) ?? [];
      list.push(hunk);
      noise.set(file.category, list);
    } else if (hunk.kind === 'moved') mechanical.push(hunk);
    else if (hunk.kind === 'whitespace') whitespace.push(hunk);
    else if (hunk.kind === 'comments') commentOnly.push(hunk);
    else {
      const dir = packDir(file, codeByStem, schemaDir);
      insert(root, dir, file.path, hunk);
      changes.push({ hunk, dir });
    }
  }

  const changeGroups =
    root.lines === 0 ? [] : grouping === 'symbols' && uses.length ? symbolGroups(changes, uses, symbols, packingRisk, pairs) : mergeAcross(pack(root, packingRisk));
  const ranked = changeGroups.map((group) => {
    const kind = chapterKind(group.hunks, filesById);
    return { ...group, kind, risk: chapterRisk(kind, group.hunks), title: autoTitle(group.hunks) };
  });
  const order = orderChapters(ranked, uses, symbols);
  // A tests-only chapter split from its subject by size reads best right after it.
  for (const index of [...order]) {
    if (ranked[index]!.kind !== 'tests') continue;
    const subjects = new Set(ranked[index]!.hunks.map((h) => subjectOf.get(h.path)).filter((p) => p !== undefined));
    const host = ranked.findIndex((g, j) => j !== index && g.hunks.some((h) => subjects.has(h.path)));
    if (host < 0) continue;
    order.splice(order.indexOf(index), 1);
    order.splice(order.indexOf(host) + 1, 0, index);
  }

  const drafts: Array<Omit<Chapter, 'id'>> = order.map((index) => {
    const group = ranked[index]!;
    const paired = group.hunks.some((h) => filesById.get(h.fileId)?.category === 'test') && group.kind === 'change';
    // A schema with its migration reads as one change of the data model, however it was grouped.
    const paths = new Set(group.hunks.map((h) => h.path));
    const dataModel = pairs.some(([migration, schema]) => paths.has(migration) && paths.has(schema));
    const first = dataModel ? label('reason.dataModel') : group.why;
    const why = paired ? [first, label('reason.testsPaired')] : [first];
    return {
      kind: group.kind,
      autoTitle: group.title.text,
      ...(group.title.label ? { autoLabel: group.title.label } : {}),
      reason: why.map((l) => formatLabel(l)).join('; '),
      why,
      risk: group.risk,
      hunkIds: group.hunks.map((h) => h.id),
      lines: changedLines(group.hunks),
    };
  });

  if (mechanical.length) {
    drafts.push({
      kind: 'mechanical',
      ...fixed('title.moved', 'reason.moved'),
      risk: 'low',
      hunkIds: mechanical.map((h) => h.id),
      lines: changedLines(mechanical),
    });
  }
  if (whitespace.length) {
    drafts.push({
      kind: 'mechanical',
      ...fixed('title.whitespace', 'reason.whitespace'),
      risk: 'low',
      hunkIds: whitespace.map((h) => h.id),
      lines: changedLines(whitespace),
    });
  }
  if (commentOnly.length) {
    drafts.push({
      kind: 'mechanical',
      ...fixed('title.comments', 'reason.comments'),
      risk: 'low',
      hunkIds: commentOnly.map((h) => h.id),
      lines: changedLines(commentOnly),
    });
  }
  for (const category of ['generated', 'lockfile', 'vendored', 'binary'] as const) {
    const list = noise.get(category);
    if (!list?.length) continue;
    drafts.push({
      kind: 'noise',
      ...fixed(`title.${category}` as UiKey, 'reason.folded'),
      risk: 'low',
      hunkIds: list.map((h) => h.id),
      lines: changedLines(list),
    });
  }

  return drafts.map((draft, i) => ({ id: `C${i + 1}`, ...draft }));
}
