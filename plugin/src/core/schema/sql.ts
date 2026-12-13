/**
 * SQL migrations, read statement by statement: tables, columns, indexes, constraints and
 * Postgres enums created, changed or dropped, and rows the migration writes itself. Written
 * for what migration tools and people write for PostgreSQL, MySQL and SQLite; a statement it
 * does not understand is listed by its first words instead of guessed at.
 */
import type { Column, Key, Operation } from './model.ts';

interface Token {
  kind: 'word' | 'name' | 'string' | 'number' | 'symbol';
  /** The token as written. */
  text: string;
  /** A word in capitals, a quoted name without its quotes, a string without its quotes. */
  value: string;
  start: number;
  end: number;
}

/** Splits SQL into tokens, leaving out comments and whitespace. */
export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (kind: Token['kind'], start: number, end: number, value: string) => tokens.push({ kind, text: sql.slice(start, end), value, start, end });
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      // A `[` is a quoted name only where a name can start (SQL Server); elsewhere it is an array.
      if (c === '[' && !/^[\w\s.$-]+\]/.test(sql.slice(i + 1, i + 130))) {
        push('symbol', i, i + 1, c);
        i++;
        continue;
      }
      let j = i + 1;
      let value = '';
      while (j < sql.length) {
        if (sql[j] === close && sql[j + 1] === close && c !== '[') {
          value += close;
          j += 2;
        } else if (sql[j] === '\\' && c === "'") {
          value += sql[j + 1] ?? '';
          j += 2;
        } else if (sql[j] === close) break;
        else value += sql[j++];
      }
      push(c === "'" ? 'string' : 'name', i, Math.min(j + 1, sql.length), value);
      i = j + 1;
      continue;
    }
    if (c === '$') {
      // Postgres dollar quoting: $$ … $$ or $tag$ … $tag$.
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end < 0 ? sql.length : end + tag.length;
        push('string', i, stop, sql.slice(i + tag.length, end < 0 ? sql.length : end));
        i = stop;
        continue;
      }
    }
    const word = /^[A-Za-z_\u0080-￿][\w$\u0080-￿]*/.exec(sql.slice(i, i + 200))?.[0];
    if (word) {
      push('word', i, i + word.length, word.toUpperCase());
      i += word.length;
      continue;
    }
    const number = /^\d+(\.\d+)?/.exec(sql.slice(i, i + 50))?.[0];
    if (number) {
      push('number', i, i + number.length, number);
      i += number.length;
      continue;
    }
    const symbol = /^(::|<>|<=|>=|!=|\|\||=>|->>|->|#>>|#>)/.exec(sql.slice(i, i + 3))?.[0] ?? c;
    push('symbol', i, i + symbol.length, symbol);
    i += symbol.length;
  }
  return tokens;
}

/** Splits tokens into statements at `;`, keeping a trigger's `BEGIN … END;` body whole. */
function statements(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let current: Token[] = [];
  let blocks = 0;
  for (const token of tokens) {
    if (token.kind === 'word' && token.value === 'BEGIN' && current.some((t) => t.kind === 'word' && t.value === 'TRIGGER')) blocks++;
    if (token.kind === 'word' && token.value === 'END' && blocks > 0) blocks--;
    if (token.kind === 'symbol' && token.value === ';' && blocks === 0) {
      if (current.length) out.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length) out.push(current);
  return out;
}

/** A cursor over one statement's tokens. */
class Reader {
  private readonly tokens: Token[];
  private readonly sql: string;
  at = 0;

  constructor(tokens: Token[], sql: string) {
    this.tokens = tokens;
    this.sql = sql;
  }

  get done() {
    return this.at >= this.tokens.length;
  }

  /** A reader over some of the same statement's tokens. */
  sub(tokens: Token[]): Reader {
    return new Reader(tokens, this.sql);
  }

  peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset];
  }

  /** Whether the next tokens are these words (or symbols), in order. */
  is(...words: string[]): boolean {
    return words.every((word, i) => {
      const token = this.peek(i);
      return token !== undefined && (token.kind === 'word' || token.kind === 'symbol') && token.value === word;
    });
  }

  /** Takes these words if they come next. */
  accept(...words: string[]): boolean {
    if (!this.is(...words)) return false;
    this.at += words.length;
    return true;
  }

  next(): Token | undefined {
    return this.tokens[this.at++];
  }

  /** A possibly qualified name: `users`, `"public"."users"`, `` `db`.`users` ``. The `public` schema is left out. */
  name(): string | undefined {
    const token = this.peek();
    if (!token || (token.kind !== 'word' && token.kind !== 'name')) return undefined;
    const parts = [this.next()!.kind === 'name' ? token.value : token.text];
    while (this.is('.') && (this.peek(1)?.kind === 'word' || this.peek(1)?.kind === 'name')) {
      this.at++;
      const part = this.next()!;
      parts.push(part.kind === 'name' ? part.value : part.text);
    }
    if (parts.length > 1 && parts[0]!.toLowerCase() === 'public') parts.shift();
    return parts.join('.');
  }

  /** Tokens up to the matching `)`, when the next token is `(`; the cursor ends after it. */
  group(): Token[] | undefined {
    if (!this.is('(')) return undefined;
    const start = this.at;
    let depth = 0;
    while (!this.done) {
      const token = this.next()!;
      if (token.value === '(') depth++;
      else if (token.value === ')' && --depth === 0) return this.tokens.slice(start + 1, this.at - 1);
    }
    return this.tokens.slice(start + 1);
  }

  /** The tokens from here up to (not including) the first of these words at the top level. */
  until(stop: (reader: Reader) => boolean): Token[] {
    const start = this.at;
    let depth = 0;
    while (!this.done) {
      const token = this.peek()!;
      if (depth === 0 && stop(this)) break;
      if (token.value === '(' || token.value === '[') depth++;
      else if (token.value === ')' || token.value === ']') depth--;
      this.at++;
    }
    return this.tokens.slice(start, this.at);
  }

  rest(): Token[] {
    const out = this.tokens.slice(this.at);
    this.at = this.tokens.length;
    return out;
  }

  /** Tokens as written, with their spacing squeezed. */
  text(tokens: readonly Token[]): string {
    if (!tokens.length) return '';
    return this.sql.slice(tokens[0]!.start, tokens.at(-1)!.end).replace(/\s+/g, ' ').trim();
  }
}

/** Splits tokens at top-level commas. */
function commaSplit(tokens: readonly Token[]): Token[][] {
  const out: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.value === '(' || token.value === '[') depth++;
    else if (token.value === ')' || token.value === ']') depth--;
    if (depth === 0 && token.kind === 'symbol' && token.value === ',') out.push([]);
    else out.at(-1)!.push(token);
  }
  return out.filter((part) => part.length);
}

/** Plain column names in a list: `("a", b DESC)` gives a, b. Expressions give their text. */
const columnList = (reader: Reader, tokens: readonly Token[]) =>
  commaSplit(tokens).map((part) => (part.length && (part[0]!.kind === 'name' || part[0]!.kind === 'word') && (part.length === 1 || /^(ASC|DESC|NULLS|COLLATE)$/.test(part[1]!.value)) ? (part[0]!.kind === 'name' ? part[0]!.value : part[0]!.text) : reader.text(part)));

/** Words that end a column's type and start its constraints. */
const CONSTRAINT_WORDS = new Set([
  'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'REFERENCES', 'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'CHECK', 'COLLATE',
  'CONSTRAINT', 'COMMENT', 'IDENTITY', 'AS', 'ON', 'CHARSET', 'VIRTUAL', 'STORED', 'FIRST', 'AFTER', 'USING', 'INVISIBLE', 'VISIBLE',
]);

const SERIAL = /^(small|big)?serial[248]?$/i;

/** `ON DELETE CASCADE ON UPDATE SET NULL`, as written, after a foreign key's target. */
function referentialActions(r: Reader): string {
  const taken: Token[] = [];
  while (r.is('ON', 'DELETE') || r.is('ON', 'UPDATE') || r.is('MATCH') || r.is('DEFERRABLE') || r.is('NOT', 'DEFERRABLE') || r.is('INITIALLY')) {
    taken.push(r.next()!, r.next()!);
    while (r.is('CASCADE') || r.is('RESTRICT') || r.is('NO') || r.is('ACTION') || r.is('SET') || r.is('NULL') || r.is('DEFAULT') || r.is('FULL') || r.is('SIMPLE') || r.is('PARTIAL') || r.is('IMMEDIATE') || r.is('DEFERRED'))
      taken.push(r.next()!);
  }
  return r.text(taken);
}

/** One column as declared, plus the foreign key it declares inline, if any. */
function columnDefinition(outer: Reader, tokens: Token[]): Column[] {
  const r = outer.sub(tokens);
  const first = r.next()!;
  const name = first.kind === 'name' ? first.value : first.text;
  const typeTokens = r.until((x) => x.peek()!.kind === 'word' && CONSTRAINT_WORDS.has(x.peek()!.value));
  // `varchar(40) CHARACTER SET utf8mb4`: the character set is not part of the type.
  const characterSet = typeTokens.findIndex((t, i) => t.value === 'CHARACTER' && typeTokens[i + 1]?.value === 'SET');
  const type = r.text(characterSet >= 0 ? typeTokens.slice(0, characterSet) : typeTokens);
  let notNull = false;
  let primary = false;
  let unique = false;
  let filled = SERIAL.test(type);
  let reference: Column | undefined;
  while (!r.done) {
    if (r.accept('NOT', 'NULL')) notNull = true;
    else if (r.accept('PRIMARY', 'KEY')) primary = true;
    else if (r.accept('UNIQUE')) {
      unique = true;
      r.accept('KEY');
    } else if (r.is('DEFAULT') || r.is('GENERATED') || r.is('AUTO_INCREMENT') || r.is('AUTOINCREMENT') || r.is('IDENTITY') || r.is('AS')) {
      filled = true;
      r.next();
    } else if (r.accept('REFERENCES')) {
      const table = r.name() ?? '';
      const to = r.group();
      reference = relation(`${table}${to ? `(${columnList(r, to).join(', ')})` : ''}`, [name], undefined, referentialActions(r));
    } else r.next();
  }
  const column: Column = {
    name,
    key: name,
    type: type.toLowerCase(),
    optional: !notNull && !primary,
    filled,
    unique: unique || primary,
    declaration: r.text(tokens.slice(1)),
  };
  return reference ? [column, reference] : [column];
}

/** A foreign key, as a link from these columns to another table. */
function relation(target: string, columns: string[], name: string | undefined, on: string): Column {
  return {
    name: columns.join(', '),
    key: `relation:${name ?? columns.join(',')}`,
    type: '',
    optional: true,
    filled: false,
    unique: false,
    relation: true,
    columns,
    declaration: `${target}${on ? ` ${on}` : ''}`,
  };
}

/**
 * A table constraint: `CONSTRAINT x PRIMARY KEY (a)`, `UNIQUE (a, b)`, `FOREIGN KEY (a)
 * REFERENCES t (id)`, `CHECK (…)`, or MySQL's `KEY x (a)` and `INDEX x (a)`. Undefined when
 * the tokens are a column instead.
 */
function constraint(outer: Reader, tokens: Token[]): Key | Column | undefined {
  const inner = outer.sub(tokens);
  let name: string | undefined;
  if (inner.accept('CONSTRAINT')) name = inner.name();
  if (inner.accept('PRIMARY', 'KEY')) {
    const columns = columnList(inner, inner.group() ?? []);
    return { id: name ?? 'primary', unique: true, columns, text: `PRIMARY KEY (${columns.join(', ')})` };
  }
  if (inner.accept('FOREIGN', 'KEY')) {
    if (!inner.is('(')) inner.name();
    const columns = columnList(inner, inner.group() ?? []);
    inner.accept('REFERENCES');
    const table = inner.name() ?? '';
    const to = inner.group();
    return relation(`${table}${to ? `(${columnList(inner, to).join(', ')})` : ''}`, columns, name, referentialActions(inner));
  }
  if (inner.accept('CHECK')) {
    const body = inner.group() ?? [];
    return { id: name ?? `check:${inner.text(body)}`, unique: false, rule: true, text: `CHECK${name ? ` ${name}` : ''} (${inner.text(body)})` };
  }
  const unique = inner.accept('UNIQUE');
  if ((unique || inner.is('PRIMARY')) && inner.is('USING', 'INDEX')) {
    // Postgres makes a constraint of an index that already exists: its rule is already in force.
    inner.accept('USING', 'INDEX');
    const index = inner.name() ?? '';
    return { id: name ?? index, unique: false, text: `${unique ? 'UNIQUE' : 'PRIMARY KEY'}${name ? ` ${name}` : ''} USING INDEX ${index}` };
  }
  if (unique || inner.is('KEY') || inner.is('INDEX') || inner.is('FULLTEXT') || inner.is('SPATIAL')) {
    inner.accept('FULLTEXT');
    inner.accept('SPATIAL');
    if (!inner.accept('KEY')) inner.accept('INDEX');
    if (!inner.is('(')) name = inner.name() ?? name;
    inner.accept('USING');
    if (!inner.is('(')) inner.next();
    const columns = columnList(inner, inner.group() ?? []);
    return { id: name ?? columns.join(','), unique, columns, text: `${unique ? 'UNIQUE' : 'INDEX'}${name ? ` ${name}` : ''} (${columns.join(', ')})` };
  }
  if (inner.is('EXCLUDE')) return { id: name ?? inner.text(tokens), unique: false, rule: true, text: inner.text(tokens) };
  return undefined;
}

/** The first words of a statement, to list it when it is not read: `CREATE FUNCTION set_updated_at`. */
function head(reader: Reader, tokens: readonly Token[]): string {
  const cut = tokens.findIndex((t, i) => i > 0 && (t.value === '(' || t.kind === 'string'));
  const text = reader.text(tokens.slice(0, Math.min(cut < 0 ? tokens.length : cut, 5)));
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

const IGNORED = /^(BEGIN|COMMIT|ROLLBACK|START|END|SET|PRAGMA|USE|SAVEPOINT|RELEASE|ANALYZE|VACUUM|LOCK|DELIMITER)$/;

/** The steps of one `ALTER TABLE`. */
function alterTable(reader: Reader, table: string, actions: Token[][], out: Operation[], statement: readonly Token[]) {
  for (const action of actions) {
    const r = reader.sub(action);
    if (r.accept('ADD')) {
      if (r.is('CONSTRAINT') || r.is('PRIMARY') || r.is('UNIQUE') || r.is('FOREIGN') || r.is('CHECK') || r.is('INDEX') || r.is('KEY') || r.is('FULLTEXT') || r.is('SPATIAL') || r.is('EXCLUDE')) {
        const found = constraint(reader, r.rest());
        if (found && 'relation' in found) out.push({ op: 'add-column', table, column: found });
        else if (found) out.push({ op: 'add-key', table, key: found as Key });
        else out.push({ op: 'skipped', text: head(reader, statement) });
        continue;
      }
      r.accept('COLUMN');
      r.accept('IF', 'NOT', 'EXISTS');
      const rest = r.rest();
      for (const column of columnDefinition(reader, rest)) out.push({ op: 'add-column', table, column });
      continue;
    }
    if (r.accept('DROP')) {
      if (r.accept('CONSTRAINT') || r.accept('INDEX') || r.accept('KEY') || r.accept('FOREIGN', 'KEY') || r.accept('CHECK')) {
        r.accept('IF', 'EXISTS');
        out.push({ op: 'drop-key', table, name: r.name() ?? '' });
        continue;
      }
      if (r.accept('PRIMARY', 'KEY')) {
        out.push({ op: 'drop-key', table, name: 'primary' });
        continue;
      }
      r.accept('COLUMN');
      r.accept('IF', 'EXISTS');
      const name = r.name();
      if (name) out.push({ op: 'drop-column', table, name });
      continue;
    }
    if (r.accept('RENAME')) {
      if (r.accept('CONSTRAINT') || r.accept('INDEX') || r.accept('KEY')) continue;
      if (r.accept('TO') || r.accept('AS') || r.peek(1) === undefined) {
        const to = r.name();
        if (to) out.push({ op: 'rename-table', table, to });
        continue;
      }
      r.accept('COLUMN');
      const name = r.name();
      r.accept('TO');
      const to = r.name();
      if (name && to) out.push({ op: 'rename-column', table, name, to });
      continue;
    }
    if (r.accept('ALTER')) {
      r.accept('COLUMN');
      const name = r.name();
      if (!name) continue;
      if (r.accept('SET', 'DATA', 'TYPE') || r.accept('TYPE')) {
        out.push({ op: 'alter-column', table, name, type: r.text(r.until((x) => x.is('USING') || x.is('COLLATE'))).toLowerCase() });
      } else if (r.accept('SET', 'NOT', 'NULL')) out.push({ op: 'alter-column', table, name, required: true });
      else if (r.accept('DROP', 'NOT', 'NULL')) out.push({ op: 'alter-column', table, name, required: false });
      else if (r.accept('SET', 'DEFAULT')) out.push({ op: 'alter-column', table, name, default: r.text(r.rest()) });
      else if (r.accept('DROP', 'DEFAULT')) out.push({ op: 'alter-column', table, name, default: null });
      // Storage, statistics, identity options: nothing a reviewer reads as a change of data.
      continue;
    }
    if (r.accept('MODIFY')) {
      r.accept('COLUMN');
      const [column] = columnDefinition(reader, r.rest());
      if (column) out.push({ op: 'alter-column', table, name: column.name, redefined: column.declaration });
      continue;
    }
    if (r.accept('CHANGE')) {
      r.accept('COLUMN');
      const name = r.name();
      const [column] = columnDefinition(reader, r.rest());
      if (!name || !column) continue;
      if (column.name !== name) out.push({ op: 'rename-column', table, name, to: column.name });
      out.push({ op: 'alter-column', table, name: column.name, redefined: column.declaration });
      continue;
    }
    // Row level security, owners, triggers, partitions: listed, not read.
    out.push({ op: 'skipped', text: `ALTER TABLE ${table} ${head(reader, action)}` });
  }
}

/** The steps of a SQL migration, in order. */
export function sqlOperations(sql: string): Operation[] {
  const out: Operation[] = [];
  for (const tokens of statements(tokenize(sql))) {
    const r = new Reader(tokens, sql);
    const first = r.peek()!;
    if (first.kind === 'word' && IGNORED.test(first.value) && !(first.value === 'BEGIN' && tokens.length > 2)) continue;
    const before = out.length;
    try {
      readStatement(r, tokens, out);
    } catch {
      out.length = before;
      out.push({ op: 'skipped', text: head(r, tokens) });
    }
  }
  return out;
}

/** Statements a PL/pgSQL block runs, once its control words are taken off. */
const RUNS = new Set(['CREATE', 'ALTER', 'DROP', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'RENAME']);

/**
 * The steps inside `DO $$ … $$`: migrations wrap statements in a block to run them only once
 * (`IF NOT EXISTS (…) THEN ALTER TABLE …`) or to ignore an error (`EXCEPTION WHEN
 * duplicate_object THEN null`). Undefined when the block runs nothing PullSo reads.
 */
function plpgsqlOperations(body: string): Operation[] | undefined {
  const out: Operation[] = [];
  let read = false;
  for (const tokens of commaFree(tokenize(body))) {
    let at = 0;
    // Take off BEGIN, DECLARE …, IF … THEN, ELSIF … THEN, ELSE, EXCEPTION WHEN … THEN, FOR … LOOP.
    for (;;) {
      const word = tokens[at]?.kind === 'word' ? tokens[at]!.value : '';
      if (word === 'BEGIN' || word === 'ELSE') at++;
      else if (word === 'IF' || word === 'ELSIF' || word === 'EXCEPTION' || word === 'FOR' || word === 'WHILE' || word === 'DECLARE') {
        const stop = word === 'FOR' || word === 'WHILE' ? 'LOOP' : word === 'DECLARE' ? 'BEGIN' : 'THEN';
        let depth = 0;
        let found = -1;
        for (let i = at + 1; i < tokens.length; i++) {
          const token = tokens[i]!;
          if (token.value === '(') depth++;
          else if (token.value === ')') depth--;
          else if (depth === 0 && token.kind === 'word' && token.value === stop) {
            found = i;
            break;
          }
        }
        if (found < 0) break;
        at = found + 1;
      } else break;
    }
    const rest = tokens.slice(at);
    if (!rest.length || rest[0]!.kind !== 'word' || !RUNS.has(rest[0]!.value)) continue;
    read = true;
    readStatement(new Reader(rest, body), rest, out);
  }
  return read ? out : undefined;
}

/** A PL/pgSQL body's statements, split at `;`. */
function commaFree(tokens: Token[]): Token[][] {
  const out: Token[][] = [[]];
  for (const token of tokens) {
    if (token.kind === 'symbol' && token.value === ';') out.push([]);
    else out.at(-1)!.push(token);
  }
  return out.filter((part) => part.length);
}

function readStatement(r: Reader, tokens: Token[], out: Operation[]) {
  const skip = () => out.push({ op: 'skipped', text: head(r, tokens) });
  if (r.accept('DO')) {
    const body = tokens.find((t) => t.kind === 'string');
    const inner = body ? plpgsqlOperations(body.value) : undefined;
    if (inner) out.push(...inner);
    else skip();
    return;
  }
  if (r.accept('CREATE')) {
    r.accept('OR', 'REPLACE');
    if (!r.accept('GLOBAL')) r.accept('LOCAL');
    if (!r.accept('TEMPORARY') && !r.accept('TEMP')) r.accept('UNLOGGED');
    if (r.accept('TABLE')) {
      r.accept('IF', 'NOT', 'EXISTS');
      const table = r.name();
      const body = r.group();
      if (!table || !body) return skip();
      const columns: Column[] = [];
      const keys: Key[] = [];
      for (const item of commaSplit(body)) {
        const found = constraint(r, item);
        if (found && 'relation' in found) columns.push(found);
        else if (found) keys.push(found as Key);
        else columns.push(...columnDefinition(r, item));
      }
      out.push({ op: 'create-table', table, columns, keys });
      return;
    }
    const materialized = r.accept('MATERIALIZED');
    if (r.accept('VIEW')) {
      r.accept('IF', 'NOT', 'EXISTS');
      const name = r.name();
      if (name) out.push({ op: 'create-view', name });
      else skip();
      return;
    }
    if (materialized) return skip();
    const unique = r.accept('UNIQUE');
    if (r.accept('INDEX')) {
      r.accept('CONCURRENTLY');
      r.accept('IF', 'NOT', 'EXISTS');
      const name = r.is('ON') ? undefined : r.name();
      if (!r.accept('ON')) return skip();
      r.accept('ONLY');
      const table = r.name();
      if (r.accept('USING')) r.next();
      const columns = columnList(r, r.group() ?? []);
      const where = r.accept('WHERE') ? ` WHERE ${r.text(r.rest())}` : '';
      if (!table) return skip();
      out.push({ op: 'add-key', table, key: { id: name ?? columns.join(','), unique, columns, text: `${unique ? 'UNIQUE' : 'INDEX'}${name ? ` ${name}` : ''} (${columns.join(', ')})${where}` } });
      return;
    }
    if (r.accept('TYPE')) {
      const name = r.name();
      if (name && r.accept('AS', 'ENUM')) {
        out.push({ op: 'create-enum', name, values: (r.group() ?? []).filter((t) => t.kind === 'string').map((t) => t.value) });
        return;
      }
      return skip();
    }
    return skip();
  }
  if (r.accept('ALTER', 'TABLE')) {
    r.accept('IF', 'EXISTS');
    r.accept('ONLY');
    const table = r.name();
    r.accept('*');
    if (!table) return skip();
    alterTable(r, table, commaSplit(r.rest()), out, tokens);
    return;
  }
  if (r.accept('ALTER', 'TYPE')) {
    const name = r.name();
    if (!name) return skip();
    if (r.accept('ADD', 'VALUE')) {
      r.accept('IF', 'NOT', 'EXISTS');
      const value = r.next();
      if (value?.kind === 'string') out.push({ op: 'add-enum-value', name, value: value.value });
      return;
    }
    if (r.accept('RENAME', 'VALUE')) {
      const value = r.next();
      r.accept('TO');
      const to = r.next();
      if (value?.kind === 'string' && to?.kind === 'string') out.push({ op: 'rename-enum-value', name, value: value.value, to: to.value });
      return;
    }
    return skip();
  }
  if (r.accept('DROP', 'TABLE')) {
    r.accept('IF', 'EXISTS');
    for (const part of commaSplit(r.until((x) => x.is('CASCADE') || x.is('RESTRICT')))) {
      const table = r.sub(part).name();
      if (table) out.push({ op: 'drop-table', table });
    }
    return;
  }
  if (r.accept('DROP', 'VIEW') || r.accept('DROP', 'MATERIALIZED', 'VIEW')) {
    r.accept('IF', 'EXISTS');
    for (const part of commaSplit(r.until((x) => x.is('CASCADE') || x.is('RESTRICT')))) {
      const name = r.sub(part).name();
      if (name) out.push({ op: 'drop-view', name });
    }
    return;
  }
  // Renamed indexes, statistics, ownership: nothing a reviewer reads as a change of data.
  if (r.is('ALTER', 'INDEX') || r.is('ALTER', 'SEQUENCE') || r.is('COMMENT', 'ON')) return;
  if (r.accept('DROP', 'INDEX')) {
    r.accept('CONCURRENTLY');
    r.accept('IF', 'EXISTS');
    const name = r.name();
    const table = r.accept('ON') ? r.name() : undefined;
    if (name) out.push({ op: 'drop-key', name, ...(table ? { table } : {}) });
    return;
  }
  if (r.accept('DROP', 'TYPE')) {
    r.accept('IF', 'EXISTS');
    const name = r.name();
    if (name) out.push({ op: 'drop-enum', name });
    return;
  }
  if (r.accept('RENAME', 'TABLE')) {
    for (const part of commaSplit(r.rest())) {
      const pair = r.sub(part);
      const table = pair.name();
      pair.accept('TO');
      const to = pair.name();
      if (table && to) out.push({ op: 'rename-table', table, to });
    }
    return;
  }
  if (r.accept('INSERT')) {
    r.accept('IGNORE');
    if (!r.accept('OR', 'REPLACE')) r.accept('OR', 'IGNORE');
    r.accept('INTO');
    const table = r.name();
    if (!table) return skip();
    const columns = r.is('(') ? columnList(r, r.group() ?? []) : [];
    out.push({ op: 'data', table, verb: 'INSERT', ...(columns.length ? { columns } : {}) });
    return;
  }
  if (r.accept('UPDATE')) {
    r.accept('ONLY');
    const table = r.name();
    r.until((x) => x.is('SET'));
    if (!table || !r.accept('SET')) return skip();
    const assignments = r.until((x) => x.is('WHERE') || x.is('FROM') || x.is('RETURNING'));
    const columns = commaSplit(assignments).flatMap((part) => (part[0] && (part[0].kind === 'name' || part[0].kind === 'word') && part[1]?.value === '=' ? [part[0].kind === 'name' ? part[0].value : part[0].text] : []));
    out.push({ op: 'data', table, verb: 'UPDATE', columns });
    return;
  }
  if (r.accept('DELETE')) {
    r.accept('FROM');
    const table = r.name();
    if (table) out.push({ op: 'data', table, verb: 'DELETE' });
    else skip();
    return;
  }
  if (r.accept('TRUNCATE')) {
    r.accept('TABLE');
    for (const part of commaSplit(r.until((x) => x.is('RESTART') || x.is('CONTINUE') || x.is('CASCADE') || x.is('RESTRICT')))) {
      const one = r.sub(part);
      one.accept('ONLY');
      const table = one.name();
      if (table) out.push({ op: 'data', table, verb: 'TRUNCATE' });
    }
    return;
  }
  skip();
}
