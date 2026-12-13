// What the syntax analysis found, as the pages show it: the definitions a hunk changes (in its
// header), an outline of what a chapter changes, its API changes with the changed code that
// uses them, and the PR's API changes on the overview.
import { diffWordsWithSpace } from 'diff';
import { apiVerdict, type ApiLevel, type ApiVerdict } from '../core/api-levels.ts';
import type { Chapter, FileChange, HunkMeta, SymbolChange, SymbolKind, SymbolUse, Tour, TourSymbol } from '../core/types.ts';
import type { SignatureChange } from '../core/visuals.ts';
import { breakable, empty, html, rich, type Html } from './html.ts';
import type { TourLinks } from './layout.ts';
import type { Texts } from './texts.ts';

const MARK: Record<SymbolChange, string> = { added: '+', removed: '−', declaration: '±', body: '±', layout: '±', moved: '→', 'moved-edited': '→' };
const TONE: Record<SymbolChange, string> = { added: 'add', removed: 'del', declaration: 'edit', body: 'edit', layout: 'quiet', moved: 'move', 'moved-edited': 'move' };

/** Kinds whose changes are not code: a CSS rule or a JSON key is no one's API. */
const DATA_KINDS: ReadonlySet<SymbolKind> = new Set(['rule', 'key']);

/** A tour's symbols, indexed for the pages. */
export interface Symbols {
  byId: Map<string, TourSymbol>;
  files: Map<string, FileChange>;
  chapterOf: Map<string, Chapter>;
  /** The uses backed by an import, a class or the same file, by symbol id. */
  users: Map<string, SymbolUse[]>;
  /** The same uses, by the hunk that holds them. */
  usesIn: Map<string, SymbolUse[]>;
  fileOfHunk: Map<string, FileChange>;
  /** Each chapter's place in the tour. */
  chapterOrder: Map<string, number>;
  list: TourSymbol[];
}

const cache = new WeakMap<Tour, Symbols>();

/** The index of a tour's symbols, built once per tour object. */
export function symbolsOf(tour: Tour): Symbols {
  const hit = cache.get(tour);
  if (hit) return hit;
  const built = indexSymbols(tour);
  cache.set(tour, built);
  return built;
}

function indexSymbols(tour: Tour): Symbols {
  const users = new Map<string, SymbolUse[]>();
  const usesIn = new Map<string, SymbolUse[]>();
  for (const use of tour.uses ?? []) {
    if (use.doubtful) continue;
    users.set(use.symbol, [...(users.get(use.symbol) ?? []), use]);
    usesIn.set(use.hunkId, [...(usesIn.get(use.hunkId) ?? []), use]);
  }
  return {
    byId: new Map((tour.symbols ?? []).map((s) => [s.id, s])),
    files: new Map(tour.files.map((f) => [f.id, f])),
    chapterOf: new Map(tour.chapters.flatMap((c) => c.hunkIds.map((id) => [id, c] as const))),
    users,
    usesIn,
    fileOfHunk: new Map(tour.files.flatMap((f) => f.hunkIds.map((id) => [id, f] as const))),
    chapterOrder: new Map(tour.chapters.map((c, i) => [c.id, i])),
    list: tour.symbols ?? [],
  };
}

const fileName = (path: string) => path.split('/').at(-1) ?? path;

/** How a definition changed, in words: "declaration changed", "moved from cart.ts". */
export function changeText(texts: Texts, symbols: Symbols, symbol: TourSymbol): string {
  const { t } = texts;
  const other = symbol.movedFrom ?? symbol.movedTo;
  if (other) {
    const file = fileName(symbols.files.get(other)?.path ?? '');
    const edited = symbol.change === 'moved-edited';
    if (symbol.movedFrom) return t(edited ? 'symbol.movedFrom.edited' : 'symbol.movedFrom', { file });
    return t(edited ? 'symbol.movedTo.edited' : 'symbol.movedTo', { file });
  }
  return t(`symbol.change.${symbol.change}`);
}

export const kindText = (texts: Texts, kind: SymbolKind, count = 1) => texts.t(`symbol.kind.${kind}`, { count });

/** The +, −, ± or → before a definition; the words that say the same are next to it or read by screen readers. */
export const changeMark = (change: SymbolChange) => html`<span class="mark mark-${TONE[change]}" aria-hidden="true">${MARK[change]}</span>`;

/** How a change to an exported definition affects its callers, for the API lists. New definitions only add, so they show none. */
export function verdictOf(symbols: Symbols, symbol: TourSymbol): ApiVerdict | undefined {
  if (symbol.change === 'added') return undefined;
  return apiVerdict(symbol, symbols.files.get(symbol.fileId)?.syntax);
}

/** "Can break callers: new required parameter `region`". */
export function levelTag(texts: Texts, verdict: ApiVerdict | undefined): Html {
  if (!verdict) return empty;
  const names = (verdict.names ?? []).map((n) => `\`${n.replaceAll('`', '')}\``).join(', ');
  return html`<span class="api-level" data-level="${verdict.level}"><strong>${texts.t(`api.level.${verdict.level}`)}</strong> ${rich(texts.t(`api.reason.${verdict.reason}`, { names, count: verdict.names?.length ?? 0 }))}</span>`;
}

const exportedPill = (texts: Texts, symbol: TourSymbol) =>
  symbol.exported ? html`<span class="pill" title="${texts.t('symbol.exported.hint')}">${texts.t('symbol.exported')}</span>` : empty;

/** The symbols a hunk changes, without the members of one it also lists. */
function outermost(symbols: Symbols, ids: readonly string[]): TourSymbol[] {
  const list = ids.map((id) => symbols.byId.get(id)).filter((s) => s !== undefined);
  const inHunk = new Set(list.map((s) => s.id));
  return list.filter((s) => !s.parent || !inHunk.has(s.parent));
}

/**
 * What a hunk changes, for its header: its first definition with how it changed, how many
 * more it changes, and what its other changed lines are (imports, top-level code).
 */
export function hunkSummary(texts: Texts, symbols: Symbols, hunk: HunkMeta): Html {
  const { t } = texts;
  const top = outermost(symbols, hunk.symbols ?? []);
  const [first, ...rest] = top;
  const sameKind = rest.length > 0 && rest.every((s) => s.kind === rest[0]!.kind);
  return html`<span class="hunk-what">
    ${first
      ? html`<span class="hunk-symbol" title="${changeText(texts, symbols, first)}">${changeMark(first.change)}<span class="sr-only">${changeText(texts, symbols, first)}:</span>
          <span class="kind">${kindText(texts, first.kind)}</span>
          <code class="name">${first.qname}</code></span>${exportedPill(texts, first)}`
      : empty}
    ${rest.length
      ? html`<span class="others">${sameKind ? t('hunk.othersOfKind', { count: rest.length, kinds: kindText(texts, rest[0]!.kind, rest.length) }) : t('hunk.others', { count: rest.length })}</span>`
      : empty}
    ${hunk.scope ? html`<span class="scope">${first ? '· ' : ''}${t(`hunk.scope.${hunk.scope}`)}</span>` : empty}
  </span>`;
}

/** The lines a hunk covers in the new version (in the old one when it only deletes), with git's header as a tooltip. */
export function lineRange(texts: Texts, hunk: HunkMeta): Html {
  const [start, count] = hunk.newLines ? [hunk.newStart, hunk.newLines] : [hunk.oldStart, hunk.oldLines];
  const end = start + Math.max(count, 1) - 1;
  const text = start === end ? texts.t('hunk.line', { start: String(start) }) : texts.t('hunk.range', { start: String(start), end: String(end) });
  return html`<span class="range" title="${hunk.header}">${text}</span>`;
}

/** The changed symbols that are members of a definition added or removed whole, with that definition. */
function wholeParents(symbols: Symbols, list: readonly TourSymbol[]): Map<string, string> {
  const inList = new Set(list.map((s) => s.id));
  const owner = new Map<string, string>();
  for (const symbol of list) {
    let parent = symbol.parent ? symbols.byId.get(symbol.parent) : undefined;
    let found: TourSymbol | undefined;
    while (parent) {
      if (inList.has(parent.id) && (parent.change === 'added' || parent.change === 'removed') && parent.change === symbol.change) found = parent;
      parent = parent.parent ? symbols.byId.get(parent.parent) : undefined;
    }
    if (found) owner.set(symbol.id, found.id);
  }
  return owner;
}

/** Rows the outline shows before the rest fold away. */
const OUTLINE_SHOWN = 12;
/** This many alike definitions read as one line: "30 functions a … z". */
const RUN_MIN = 3;

export function chapterSymbols(symbols: Symbols, chapter: Chapter): TourSymbol[] {
  const ids = new Set(chapter.hunkIds);
  return symbols.list.filter((s) => s.hunkIds.some((id) => ids.has(id)));
}

interface OutlineRow {
  symbols: TourSymbol[];
  members: number;
}

/**
 * Everything a chapter changes, one definition per line, in the order of the files: what kind
 * of definition, its name, whether it is exported, how it changed, and its hunks. Members of a
 * definition added or removed whole go with it; alike definitions share a line.
 */
export function chapterOutline(texts: Texts, links: TourLinks, symbols: Symbols, chapter: Chapter): Html {
  const { t } = texts;
  const list = chapterSymbols(symbols, chapter);
  if (!list.length) return empty;
  const owner = wholeParents(symbols, list);
  const members = new Map<string, number>();
  for (const id of owner.values()) members.set(id, (members.get(id) ?? 0) + 1);
  const shown = list.filter((s) => !owner.has(s.id));
  const usedBy = (s: TourSymbol) => usersOf(symbols, s);
  const declared = (s: TourSymbol) => apiChange(s) && s.before !== undefined && s.after !== undefined && s.before !== s.after;
  // Alike definitions in a row share a line, across files too (`config` in ten route files).
  const key = (s: TourSymbol) =>
    usedBy(s).length || declared(s) ? s.id : [s.kind, s.change, s.exported, s.parent ? symbols.byId.get(s.parent)?.qname : '', s.movedFrom ?? '', s.movedTo ?? ''].join('\0');
  // A group sits where its first definition is; one with members of its own stays alone.
  const rows: OutlineRow[] = [];
  const groups = new Map<string, OutlineRow>();
  for (const symbol of shown) {
    const count = members.get(symbol.id) ?? 0;
    const group = count ? undefined : groups.get(key(symbol));
    if (group) group.symbols.push(symbol);
    else {
      const row = { symbols: [symbol], members: count };
      rows.push(row);
      if (!count) groups.set(key(symbol), row);
    }
  }
  const split = rows.flatMap((row) => (row.symbols.length >= RUN_MIN ? [row] : row.symbols.map((s) => ({ symbols: [s], members: row.members }))));
  const inChapter = new Set(chapter.hunkIds);

  const item = (row: OutlineRow) => {
    const first = row.symbols[0]!;
    const last = row.symbols.at(-1)!;
    const run = row.symbols.length > 1;
    const hunks = [...new Set(row.symbols.flatMap((s) => s.hunkIds.filter((id) => inChapter.has(id))))];
    return html`<li>
      ${changeMark(first.change)}
      <span class="kind">${kindText(texts, first.kind, row.symbols.length)}</span>
      ${!run
        ? html`<code>${breakable(first.qname)}</code>`
        : row.symbols.every((s) => s.qname === first.qname)
          ? html`<code>${breakable(first.qname)}</code> <span class="muted">${t('outline.inFiles', { count: new Set(row.symbols.map((s) => s.fileId)).size })}</span>`
          : html`<code>${breakable(first.qname)}</code> <span aria-hidden="true">…</span> <code>${breakable(last.qname)}</code>`}
      ${exportedPill(texts, first)}
      <span class="change">${changeText(texts, symbols, first)}</span>
      ${!run && apiChange(first) ? levelTag(texts, verdictOf(symbols, first)) : empty}
      ${row.members ? html`<span class="muted">${t('symbol.members', { count: row.members })}</span>` : empty}
      <span class="chips">${hunks.slice(0, 4).map((id) => html`<a class="chip" href="${links.hunk(id)}">${id}</a>`)}${hunks.length > 4 ? html`<span class="muted">…</span>` : empty}</span>
      ${!run && declared(first) ? html`<code class="declaration">${declarationDiff(first.before!, first.after!)}</code>` : empty}
      ${!run && usedBy(first).length ? html`<span class="users">${t('symbol.usedBy')} ${userList(links, usedBy(first), chapter.id)}</span>` : empty}
    </li>`;
  };
  const rest = split.slice(OUTLINE_SHOWN);
  return html`<section class="outline">
    <h2>${t('outline.title')}</h2>
    <ul>${split.slice(0, OUTLINE_SHOWN).map(item)}</ul>
    ${rest.length
      ? html`<details class="outline-more" id="outline-more-${chapter.id}">
          <summary>${t('outline.more', { count: rest.length })}</summary>
          <ul>${rest.map(item)}</ul>
        </details>`
      : empty}
  </section>`;
}

/** Whether a definition's change matters to the code that imports it. */
function apiChange(symbol: TourSymbol): boolean {
  if (!symbol.exported || DATA_KINDS.has(symbol.kind) || symbol.movedTo) return false;
  if (symbol.change === 'removed' || symbol.change === 'declaration' || symbol.change === 'added') return true;
  if (symbol.movedFrom) return true;
  return symbol.change === 'moved-edited' && symbol.before !== symbol.after;
}

/** Changes that can break callers come first; the rest keep the order of the tour. */
const LEVEL_ORDER: Record<ApiLevel, number> = { breaking: 0, unknown: 1, additive: 1, compatible: 1 };

const API_ORDER: Record<SymbolChange, number> = { removed: 0, declaration: 1, 'moved-edited': 2, moved: 2, added: 3, body: 4, layout: 4 };

/** Unchanged text longer than this is cut in the middle, so a long declaration still shows its changes. */
const KEEP = 36;

/** A declaration before and after, as one line with what was removed struck out and what was added marked. */
function declarationDiff(before: string, after: string): Html {
  const parts = diffWordsWithSpace(before, after);
  return html`${parts.map((part, i) => {
    if (part.added) return html`<ins>${part.value}</ins>`;
    if (part.removed) return html`<del>${part.value}</del>`;
    const value = part.value;
    if (value.length <= KEEP * 2 + 1) return value;
    const head = i === 0 ? '' : value.slice(0, KEEP);
    const tail = i === parts.length - 1 ? '' : value.slice(-KEEP);
    return `${head}…${tail}`;
  })}`;
}

/** Declarations the API section shows before the rest fold away. */
const API_SHOWN = 8;
/** Users listed for one definition before "+N". */
const USERS_SHOWN = 6;

/** Changed code that uses a symbol, by name: the definition around the use, or its file when there is none. */
export interface User {
  name: string;
  /** Names a definition (shown as code), not a file. */
  code: boolean;
  /** The hunks with the uses, and the chapter of each. */
  places: Array<{ hunkId: string; chapter?: string | undefined }>;
}

export function usersOf(symbols: Symbols, symbol: TourSymbol): User[] {
  const byName = new Map<string, User>();
  for (const use of symbols.users.get(symbol.id) ?? []) {
    const by = use.by ? symbols.byId.get(use.by) : undefined;
    const name = by?.qname ?? fileName(symbols.fileOfHunk.get(use.hunkId)?.path ?? use.hunkId);
    const user = byName.get(name) ?? { name, code: Boolean(by), places: [] };
    const chapter = symbols.chapterOf.get(use.hunkId)?.id;
    // One place per chapter: the first hunk there.
    if (!user.places.some((p) => p.chapter === chapter)) user.places.push({ hunkId: use.hunkId, chapter });
    byName.set(name, user);
  }
  return [...byName.values()];
}

/** "postHandler C3", "nvm.sh C3, C4": each user with the chapters it is in (the hunk, in this chapter), linked. */
export function userList(links: TourLinks, users: readonly User[], here: string | undefined, max = USERS_SHOWN): Html {
  return html`${users.slice(0, max).map(
    (user, i) => html`${i ? ', ' : ''}<a href="${links.hunk(user.places[0]!.hunkId)}">${user.code ? html`<code>${user.name}</code>` : user.name}</a>${user.places.map(
      (place, j) => html`${j ? ',' : ''} <a class="where" href="${links.hunk(place.hunkId)}">${place.chapter && place.chapter !== here ? place.chapter : place.hunkId}</a>`,
    )}`,
  )}${users.length > max ? html` <span class="muted">+${users.length - max}</span>` : empty}`;
}

/**
 * Exported declarations that changed in files the analysis did not parse, read from their lines,
 * each with what changed in it. Parsed definitions are in the outline, with what uses them;
 * `parsed` says the tour has some, so the section says why these are apart.
 */
export function unparsedApi(texts: Texts, links: TourLinks, chapter: Chapter, lines: readonly SignatureChange[], parsed: boolean): Html {
  const { t } = texts;
  if (!lines.length) return empty;
  const sorted = [...lines].sort((a, b) => Number(b.after === undefined) - Number(a.after === undefined));
  const item = (line: SignatureChange) => {
    const removed = line.after === undefined;
    return html`<li>
      ${changeMark(removed ? 'removed' : 'declaration')}
      <code class="declaration">${removed || line.before === line.after ? line.before : declarationDiff(line.before, line.after!)}</code>
      ${removed ? html`<span class="api-note removed">${t('symbol.change.removed')}</span>` : empty}
      <a class="chip" href="${links.hunk(line.hunkId)}">${line.hunkId}</a>
    </li>`;
  };
  const rest = sorted.slice(API_SHOWN);
  return html`<section class="api">
    <h2>${t('api.title')}</h2>
    ${parsed ? html`<p class="muted">${t('api.unparsed')}</p>` : empty}
    <ul>${sorted.slice(0, API_SHOWN).map(item)}</ul>
    ${rest.length
      ? html`<details class="api-more" id="api-more-${chapter.id}">
          <summary>${t('api.more', { count: rest.length })}</summary>
          <ul>${rest.map(item)}</ul>
        </details>`
      : empty}
  </section>`;
}

/** Items the overview lists before "+N more". */
const OVERVIEW_SHOWN = 12;

/**
 * The PR's API changes for the overview: exported definitions removed, declared differently or
 * moved to another file, the removed ones that changed code still uses first, then in the
 * order of the tour.
 */
export function overviewApi(texts: Texts, links: TourLinks, symbols: Symbols): Html {
  const { t } = texts;
  const owner = wholeParents(symbols, symbols.list);
  const files = (symbol: TourSymbol) => new Set((symbols.users.get(symbol.id) ?? []).map((u) => symbols.fileOfHunk.get(u.hunkId)?.id)).size;
  const place = (symbol: TourSymbol) => symbols.chapterOrder.get(symbols.chapterOf.get(symbol.hunkIds[0]!)?.id ?? '') ?? Infinity;
  const list = symbols.list
    .filter((s) => !owner.has(s.id) && apiChange(s) && s.change !== 'added')
    .map((symbol) => ({ symbol, stillUsed: symbol.change === 'removed' ? files(symbol) : 0 }))
    .sort(
      (a, b) =>
        Number(b.stillUsed > 0) - Number(a.stillUsed > 0) ||
        LEVEL_ORDER[verdictOf(symbols, a.symbol)?.level ?? 'compatible'] - LEVEL_ORDER[verdictOf(symbols, b.symbol)?.level ?? 'compatible'] ||
        API_ORDER[a.symbol.change] - API_ORDER[b.symbol.change] ||
        place(a.symbol) - place(b.symbol),
    );
  if (!list.length) return empty;
  const verdicts = new Map(list.map(({ symbol }) => [symbol.id, verdictOf(symbols, symbol)]));
  const count = (level: ApiLevel) => [...verdicts.values()].filter((v) => v?.level === level).length;
  const counts = (['breaking', 'unknown', 'additive', 'compatible'] as const).filter((level) => count(level));
  return html`<section class="api-overview">
    <h2>${t('overview.api')}</h2>
    <p class="muted">${t('overview.api.intro')}</p>
    ${counts.length
      ? html`<p class="api-levels">${counts.map((level, i) => html`${i ? ' · ' : ''}<span data-level="${level}">${t(`api.count.${level}`, { count: count(level) })}</span>`)}</p>`
      : empty}
    <ul>
      ${list.slice(0, OVERVIEW_SHOWN).map(({ symbol, stillUsed }) => {
        const hunk = symbol.hunkIds[0]!;
        const file = symbols.files.get(symbol.fileId);
        return html`<li>
          ${changeMark(symbol.change)}
          <span class="kind">${kindText(texts, symbol.kind)}</span>
          <code>${breakable(symbol.qname)}</code>
          <span class="change">${changeText(texts, symbols, symbol)}</span>
          ${levelTag(texts, verdicts.get(symbol.id))}
          ${stillUsed ? html`<span class="tag tag-flag">${t('overview.api.stillUsed', { count: stillUsed })}</span>` : empty}
          <span class="muted" title="${file?.path ?? ''}">${fileName(file?.path ?? '')}</span>
          <a class="chip" href="${links.hunk(hunk)}">${symbols.chapterOf.get(hunk)?.id ?? hunk}</a>
        </li>`;
      })}
      ${list.length > OVERVIEW_SHOWN ? html`<li class="muted">${t('overview.api.more', { count: list.length - OVERVIEW_SHOWN })}</li>` : empty}
    </ul>
  </section>`;
}

// ---- What a change uses and what uses it ----

/** Which other chapters' changed definitions a chapter's code uses, by chapter. */
export function usesFromOthers(symbols: Symbols, chapter: Chapter): Map<string, TourSymbol[]> {
  const ids = new Set(chapter.hunkIds);
  const out = new Map<string, TourSymbol[]>();
  for (const id of chapter.hunkIds) {
    for (const use of symbols.usesIn.get(id) ?? []) {
      const symbol = symbols.byId.get(use.symbol)!;
      if (symbol.hunkIds.some((h) => ids.has(h))) continue;
      const other = symbols.chapterOf.get(symbol.hunkIds[0]!)?.id;
      if (!other) continue;
      const list = out.get(other) ?? [];
      if (!list.includes(symbol)) list.push(symbol);
      out.set(other, list);
    }
  }
  return out;
}

/** One line under the outline: which other chapters' changes this one builds on. */
export function buildsOnLine(texts: Texts, links: TourLinks, symbols: Symbols, chapter: Chapter): Html {
  const uses = usesFromOthers(symbols, chapter);
  if (!uses.size) return empty;
  return html`<p class="builds-on">${texts.t('outline.buildsOn')} ${[...uses].map(
    ([id, list], i) => html`${i ? ' · ' : ''}<a class="chip" href="${links.chapter(id)}">${id}</a> ${list.slice(0, 4).map((s, j) => html`${j ? ', ' : ''}<a href="${links.hunk(s.hunkIds[0]!)}"><code>${s.qname}</code></a>`)}${list.length > 4 ? html` <span class="muted">+${list.length - 4}</span>` : empty}`,
  )}</p>`;
}

/** In the hunk header: how many changed definitions of other hunks this one uses, opening to the list. */
export function hunkUses(texts: Texts, links: TourLinks, symbols: Symbols, hunk: HunkMeta): Html {
  const here = symbols.chapterOf.get(hunk.id)?.id;
  const used = [...new Set((symbols.usesIn.get(hunk.id) ?? []).map((u) => u.symbol))].map((id) => symbols.byId.get(id)!);
  if (!used.length) return empty;
  return html`<details class="used-by" id="uses-${hunk.id}">
    <summary>${texts.t('hunk.uses', { count: used.length })}</summary>
    <ul>${used.map((s) => {
      const chapter = symbols.chapterOf.get(s.hunkIds[0]!)?.id;
      return html`<li>${changeMark(s.change)} <a href="${links.hunk(s.hunkIds[0]!)}"><code>${s.qname}</code></a> <span class="muted">${changeText(texts, symbols, s)} · ${chapter && chapter !== here ? chapter : s.hunkIds[0]}</span></li>`;
    })}</ul>
  </details>`;
}

/** In the hunk header, CodeLens style: how many other changes use what this hunk defines, opening to the list. */
export function hunkUsedBy(texts: Texts, links: TourLinks, symbols: Symbols, hunk: HunkMeta): Html {
  const here = symbols.chapterOf.get(hunk.id)?.id;
  const byName = new Map<string, User>();
  for (const user of outermost(symbols, hunk.symbols ?? []).flatMap((s) => usersOf(symbols, s))) {
    const known = byName.get(user.name);
    if (!known) byName.set(user.name, { ...user, places: [...user.places] });
    else for (const place of user.places) if (!known.places.some((p) => p.chapter === place.chapter)) known.places.push(place);
  }
  const users = [...byName.values()];
  if (!users.length) return empty;
  return html`<details class="used-by" id="used-by-${hunk.id}">
    <summary>${texts.t('hunk.usedBy', { count: users.length })}</summary>
    <ul>${users.map((u) => html`<li>${userList(links, [u], here)}</li>`)}</ul>
  </details>`;
}
