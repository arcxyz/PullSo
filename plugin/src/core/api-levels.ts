// How an exported definition's change affects code that uses it, read from its declaration before
// and after: it can break callers, it only adds, it keeps the same signature, or PullSo cannot
// tell. Like a compiler's view and never a guess: whatever these rules cannot prove is "unknown".
import type { SymbolKind, SyntaxLanguage, TourSymbol } from './types.ts';

export type ApiLevel = 'breaking' | 'additive' | 'compatible' | 'unknown';

/** Why a change got its level. */
export type ApiReason =
  | 'removed'
  | 'added'
  | 'moved'
  | 'param-added'
  | 'param-added-optional'
  | 'param-removed'
  | 'param-required'
  | 'param-changed'
  | 'param-widened'
  | 'static-changed'
  | 'return-changed'
  | 'member-added'
  | 'member-added-optional'
  | 'member-removed'
  | 'member-required'
  | 'member-changed'
  | 'same-signature'
  | 'other';

export interface ApiVerdict {
  level: ApiLevel;
  reason: ApiReason;
  /** The parameters or members the reason is about. */
  names?: string[];
}

const RANK: Record<ApiLevel, number> = { breaking: 3, unknown: 2, additive: 1, compatible: 0 };

const FUNCTIONS: ReadonlySet<SymbolKind> = new Set(['function', 'component', 'method']);
const SHAPES: ReadonlySet<SymbolKind> = new Set(['interface', 'type', 'enum', 'struct', 'props']);
/** Languages where callers can pass arguments by name, so a parameter's name is part of the API. */
const NAMED_ARGUMENTS: ReadonlySet<SyntaxLanguage> = new Set(['python', 'php', 'csharp', 'ruby']);
const TS_LIKE: ReadonlySet<SyntaxLanguage> = new Set(['typescript', 'tsx', 'javascript', 'svelte', 'vue']);

const squeeze = (text: string) => text.replace(/\s+/g, ' ').replace(/\s*([(){}[\]<>,;:=?|&])\s*/g, '$1').replace(/[,;]([)}\]])/g, '$1').trim();

const OPEN = '([{<';
const CLOSE = ')]}>';

/** Splits at `separators` outside brackets and quotes. `=>` and `->` do not close an angle bracket. */
function splitTop(text: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      current += ch;
      if (ch === '\\') current += text[++i] ?? '';
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch) && !(ch === '>' && (text[i - 1] === '=' || text[i - 1] === '-'))) depth = Math.max(0, depth - 1);
    else if (depth === 0 && separators.includes(ch)) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The text inside the first top-level `open` at or after `from`, with what comes before and after it. */
function enclosed(text: string, open: '(' | '{', from: number): { before: string; inner: string; after: string } | undefined {
  const close = open === '(' ? ')' : '}';
  const start = text.indexOf(open, from);
  if (start < 0) return undefined;
  let depth = 0;
  let quote = '';
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return { before: text.slice(0, start), inner: text.slice(start + 1, i), after: text.slice(i + 1) };
  }
  return undefined;
}

/** Where a declaration names the definition: the first whole-word match of its name. */
function nameAt(text: string, name: string): number {
  const match = new RegExp(`(^|[^\\w$])${name.replace(/[$^.*+?()[\]{}|\\]/g, '\\$&')}(?![\\w$])`).exec(text);
  return match ? match.index + match[1]!.length : -1;
}

/** Where a top-level `=` assigns a default (not `=>`, `==`, `<=`, `>=` or `!=`), or -1. */
function defaultAt(text: string): number {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch) && !(ch === '>' && (text[i - 1] === '=' || text[i - 1] === '-'))) depth = Math.max(0, depth - 1);
    else if (ch === '=' && depth === 0 && !'=>'.includes(text[i + 1] ?? '') && !'<>!='.includes(text[i - 1] ?? '')) return i;
  }
  return -1;
}

interface Param {
  name: string;
  optional: boolean;
  /** What callers depend on: the type, plus the name where arguments can be named. */
  key: string;
  /** The type alone, when the language writes one. */
  type?: string;
}

function readParam(language: SyntaxLanguage, raw: string): Param | undefined {
  let text = raw.trim();
  const eq = defaultAt(text);
  const hasDefault = eq >= 0;
  if (hasDefault) text = text.slice(0, eq).trim();
  if (TS_LIKE.has(language)) {
    text = text.replace(/^(?:(?:public|private|protected|readonly|override)\s+)+/, '');
    const [decl = '', ...types] = splitTop(text, ':');
    const type = types.join(':');
    const rest = decl.startsWith('...');
    const optional = hasDefault || rest || decl.trimEnd().endsWith('?');
    const name = decl.replace(/^\.\.\./, '').replace(/\?$/, '').trim();
    if (name === 'this') return undefined;
    return { name, optional, key: `${rest ? '...' : ''}${optional ? '?' : ''}${squeeze(type)}`, type: type.trim() };
  }
  if (language === 'python') {
    if (text === '*' || text === '/') return { name: text, optional: true, key: text };
    const [decl = '', ...types] = splitTop(text, ':');
    const name = decl.trim();
    const optional = hasDefault || name.startsWith('*');
    return { name, optional, key: `${name}${optional ? '?' : ''}:${squeeze(types.join(':'))}`, type: types.join(':').trim() };
  }
  const rest = /\.\.\.|^\*|^&|^params\s/.test(text);
  const keyword = language === 'ruby' && /^\w+:/.test(text);
  const words = text.split(/\s+/);
  const name = (words.at(-1) ?? text).replace(/^[*&]+|[:,]$/g, '');
  const optional = hasDefault || rest || (keyword && /:\s*\S/.test(raw));
  const type = NAMED_ARGUMENTS.has(language) ? squeeze(text) : squeeze(words.length > 1 ? words.slice(0, -1).join(' ') : text);
  return { name, optional, key: `${optional ? '?' : ''}${type}` };
}

/** Go writes `a, b int`: a name without a type takes the type of the next one. */
function goTypes(parts: string[]): Param[] {
  const params: Param[] = [];
  let type = '';
  for (const part of [...parts].reverse()) {
    const space = part.indexOf(' ');
    if (space > 0) type = part.slice(space + 1).trim();
    const name = space > 0 ? part.slice(0, space) : part;
    params.unshift({ name, optional: type.startsWith('...'), key: squeeze(type || part) });
  }
  return params;
}

function paramsOf(language: SyntaxLanguage, inner: string): Param[] {
  const parts = splitTop(inner, ',');
  if (language === 'go') return goTypes(parts);
  const params = parts.map((p) => readParam(language, p)).filter((p) => p !== undefined);
  // A method's own receiver is not something callers pass.
  if ((language === 'python' && /^(self|cls)$/.test(params[0]?.name ?? '')) || (language === 'rust' && /self$/.test(parts[0] ?? ''))) params.shift();
  return params;
}

const worst = (verdicts: ApiVerdict[]): ApiVerdict => verdicts.reduce((a, b) => (RANK[b.level] > RANK[a.level] ? b : a));

/** The parts of a union type, as a set: `string | null` → {string, null}. */
const unionOf = (type: string) => new Set(splitTop(type, '|').map(squeeze));

/** An object type written in place, `{ a: string; b?: number }`: its members' text. */
const inlineObject = (type: string | undefined) => {
  const t = type?.trim() ?? '';
  return t.startsWith('{') && t.endsWith('}') ? t.slice(1, -1) : undefined;
};

/** How one parameter that is still there changed, for its callers. */
function compareParam(was: Param, is: Param): ApiVerdict | undefined {
  if (was.key === is.key) return undefined;
  const sameType = squeeze(was.type ?? '') === squeeze(is.type ?? '');
  if (was.optional && !is.optional && sameType) return { level: 'breaking', reason: 'param-required', names: [is.name] };
  // Callers pass an object written in place: compare its members as those of a type.
  const old = inlineObject(was.type);
  const now = inlineObject(is.type);
  if (old !== undefined && now !== undefined && was.optional === is.optional) {
    const verdict = compareMembers('type', old, now);
    // A destructured parameter has no name of its own to put before its members'.
    const prefix = /^[{[]/.test(is.name) ? '' : `${is.name}.`;
    return verdict.level === 'compatible' ? undefined : { ...verdict, names: verdict.names?.map((n) => `${prefix}${n}`) };
  }
  // A parameter that accepts more than before, and is no less optional, keeps every call working.
  if (was.type && is.type && (is.optional || !was.optional)) {
    const before = unionOf(was.type);
    const after = unionOf(is.type);
    if ([...before].every((part) => after.has(part)) && (after.size > before.size || is.optional !== was.optional)) return { level: 'compatible', reason: 'param-widened', names: [is.name] };
  }
  return { level: 'unknown', reason: 'param-changed', names: [is.name] };
}

/** A function's parameters and return before and after. */
function compareFunction(language: SyntaxLanguage, name: string, before: string, after: string): ApiVerdict {
  const a = enclosed(before, '(', Math.max(0, nameAt(before, name)));
  const b = enclosed(after, '(', Math.max(0, nameAt(after, name)));
  if (!a || !b) return { level: 'unknown', reason: 'other' };
  const verdicts: ApiVerdict[] = [];
  const old = paramsOf(language, a.inner);
  const now = paramsOf(language, b.inner);
  const shared = Math.min(old.length, now.length);
  for (let i = 0; i < shared; i++) {
    const verdict = compareParam(old[i]!, now[i]!);
    if (verdict) verdicts.push(verdict);
  }
  const added = now.slice(shared);
  const required = added.filter((p) => !p.optional);
  if (required.length) verdicts.push({ level: 'breaking', reason: 'param-added', names: required.map((p) => p.name) });
  else if (added.length) verdicts.push({ level: 'additive', reason: 'param-added-optional', names: added.map((p) => p.name) });
  if (old.length > now.length) verdicts.push({ level: 'breaking', reason: 'param-removed', names: old.slice(shared).map((p) => p.name) });
  // What comes after the parameters: the return type, `=>`, `throws`, `const`.
  const tail = (text: string) => squeeze(text).replace(/(=>|\{)$/, '').trim();
  if (tail(a.after) !== tail(b.after)) verdicts.push({ level: 'unknown', reason: 'return-changed' });
  // Modifiers, decorators and generics before the parameters. A method that stops or starts being static breaks how it is called.
  const head = (text: string) => squeeze(text).replace(/^export\s+(default\s+)?/, '');
  const isStatic = (text: string) => /(^|\s)static\s/.test(text);
  if (isStatic(a.before) !== isStatic(b.before)) verdicts.push({ level: 'breaking', reason: 'static-changed' });
  else if (head(a.before) !== head(b.before)) verdicts.push({ level: 'unknown', reason: 'other' });
  if (!verdicts.length) return { level: 'compatible', reason: 'same-signature' };
  const verdict = worst(verdicts);
  return verdict.level === 'compatible' ? (verdicts.find((v) => v.reason !== 'same-signature') ?? verdict) : verdict;
}

interface Member {
  name: string;
  optional: boolean;
  value: string;
}

function membersOf(kind: SymbolKind, inner: string): Member[] {
  const parts = splitTop(inner, kind === 'enum' ? ',;' : ';,');
  return parts.flatMap((part) => {
    const text = part.replace(/^(?:(?:readonly|public|private|protected|static|pub)\s+)+/, '').trim();
    const match = /^(['"]?[\w$-]+['"]?)\s*(\?)?\s*([:(=<]|$)/.exec(text);
    if (!match) return [{ name: squeeze(text), optional: false, value: squeeze(text) }];
    return [{ name: match[1]!.replace(/^['"]|['"]$/g, ''), optional: Boolean(match[2]), value: squeeze(text.slice(match[0].length - match[3]!.length)) }];
  });
}

/** A type's members before and after, for the shapes declared with braces. */
function compareShape(kind: SymbolKind, name: string, before: string, after: string): ApiVerdict {
  const a = enclosed(before, '{', Math.max(0, nameAt(before, name)));
  const b = enclosed(after, '{', Math.max(0, nameAt(after, name)));
  if (!a || !b || squeeze(a.before) !== squeeze(b.before) || squeeze(a.after) !== squeeze(b.after)) return { level: 'unknown', reason: 'other' };
  return compareMembers(kind, a.inner, b.inner);
}

function compareMembers(kind: SymbolKind, before: string, after: string): ApiVerdict {
  const old = new Map(membersOf(kind, before).map((m) => [m.name, m]));
  const now = new Map(membersOf(kind, after).map((m) => [m.name, m]));
  const verdicts: ApiVerdict[] = [];
  const removed = [...old.keys()].filter((n) => !now.has(n));
  if (removed.length) verdicts.push({ level: 'breaking', reason: 'member-removed', names: removed });
  const added = [...now.values()].filter((m) => !old.has(m.name));
  // Enum members and optional members only add; a required one must be given by whoever builds or implements the type.
  const required = kind === 'enum' ? [] : added.filter((m) => !m.optional);
  if (required.length) verdicts.push({ level: 'breaking', reason: 'member-added', names: required.map((m) => m.name) });
  else if (added.length) verdicts.push({ level: 'additive', reason: 'member-added-optional', names: added.map((m) => m.name) });
  const nowRequired: string[] = [];
  const changed: string[] = [];
  for (const [n, was] of old) {
    const is = now.get(n);
    if (!is) continue;
    if (was.optional && !is.optional && was.value === is.value) nowRequired.push(n);
    else if (was.value !== is.value || was.optional !== is.optional) changed.push(n);
  }
  if (nowRequired.length) verdicts.push({ level: 'breaking', reason: 'member-required', names: nowRequired });
  if (changed.length) verdicts.push({ level: 'unknown', reason: 'member-changed', names: changed });
  return verdicts.length ? worst(verdicts) : { level: 'compatible', reason: 'same-signature' };
}

/**
 * How an exported definition's change affects code that uses it, or undefined when it is not
 * part of the API or did not change its declaration.
 */
export function apiVerdict(symbol: TourSymbol, language: SyntaxLanguage | undefined): ApiVerdict | undefined {
  if (!symbol.exported || symbol.movedTo) return undefined;
  if (symbol.movedFrom) return { level: 'unknown', reason: 'moved' };
  if (symbol.change === 'removed') return { level: 'breaking', reason: 'removed' };
  if (symbol.change === 'added') return { level: 'additive', reason: 'added' };
  const declared = symbol.change === 'declaration' || symbol.change === 'moved-edited';
  if (!declared || symbol.before === undefined || symbol.after === undefined || symbol.before === symbol.after) return undefined;
  if (!language) return { level: 'unknown', reason: 'other' };
  if (squeeze(symbol.before) === squeeze(symbol.after)) return { level: 'compatible', reason: 'same-signature' };
  if (FUNCTIONS.has(symbol.kind)) return compareFunction(language, symbol.name, symbol.before, symbol.after);
  if (SHAPES.has(symbol.kind)) return compareShape(symbol.kind, symbol.name, symbol.before, symbol.after);
  return { level: 'unknown', reason: 'other' };
}

const REASON_WORDS: Record<ApiReason, string> = {
  removed: 'removed',
  added: 'new',
  moved: 'moved from another file; importers of the old path break unless it re-exports it',
  'param-added': 'new required parameter',
  'param-added-optional': 'new optional parameter',
  'param-removed': 'parameter removed',
  'param-required': 'parameter now required',
  'param-changed': 'parameter type or name changed',
  'param-widened': 'parameter accepts more than before',
  'static-changed': 'static changed, so it is called another way',
  'return-changed': 'return type or modifiers changed',
  'member-added': 'new required member',
  'member-added-optional': 'new optional member',
  'member-removed': 'member removed',
  'member-required': 'member now required',
  'member-changed': 'member type changed',
  'same-signature': 'same signature',
  other: 'declaration changed in a way PullSo cannot judge',
};

/** "breaking: new required parameter `region`", for the narrator. */
export function describeVerdict(verdict: ApiVerdict): string {
  const names = verdict.names?.length ? ` ${verdict.names.map((n) => `\`${n}\``).join(', ')}` : '';
  return `${verdict.level}: ${REASON_WORDS[verdict.reason]}${names}`;
}
