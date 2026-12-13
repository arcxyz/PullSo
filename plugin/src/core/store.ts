import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PreparedTour, Tour } from './types.ts';

/** PULLSO_HOME, or the OS cache folder. Shared by the plugin and the future CLI. */
export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PULLSO_HOME) return env.PULLSO_HOME;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'pullso');
  if (process.platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'pullso');
  return join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'pullso');
}

export interface TourSummary {
  id: string;
  prKey: string;
  title: string;
  status: Tour['status'];
  createdAt: string;
  updatedAt: string;
}

/**
 * Local cache of tours in node:sqlite (built into Node 26). Tour metadata is one JSON
 * row; diff lines live in their own table so huge generated files are read only on demand.
 */
export class TourStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(join(path, '..'), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS tours (
        id TEXT PRIMARY KEY,
        pr_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        meta TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tours_pr ON tours (pr_key, created_at);
      CREATE TABLE IF NOT EXISTS hunk_lines (
        tour_id TEXT NOT NULL,
        hunk_id TEXT NOT NULL,
        lines TEXT NOT NULL,
        PRIMARY KEY (tour_id, hunk_id)
      );
      CREATE TABLE IF NOT EXISTS progress (
        tour_id TEXT NOT NULL,
        chapter_id TEXT NOT NULL,
        reviewed_at TEXT NOT NULL,
        PRIMARY KEY (tour_id, chapter_id)
      );
      CREATE TABLE IF NOT EXISTS sources (
        tour_id TEXT NOT NULL,
        path TEXT NOT NULL,
        content TEXT NOT NULL,
        PRIMARY KEY (tour_id, path)
      );
      CREATE TABLE IF NOT EXISTS hunk_marks (
        pr_key TEXT NOT NULL,
        hash TEXT NOT NULL,
        path TEXT NOT NULL,
        marked_at TEXT NOT NULL,
        PRIMARY KEY (pr_key, hash)
      );
      CREATE TABLE IF NOT EXISTS notes (
        pr_key TEXT NOT NULL,
        hash TEXT NOT NULL,
        path TEXT NOT NULL,
        header TEXT NOT NULL,
        text TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (pr_key, hash)
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS views (
        pr_key TEXT PRIMARY KEY,
        tour_id TEXT NOT NULL,
        page TEXT NOT NULL,
        hunk_id TEXT,
        seen_at TEXT NOT NULL
      );
    `);
    this.migrate();
  }

  /** Values that outlive a tour: the user's narration language, UI translations. */
  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  /** When a setting last changed, so the UI can notice a translation arriving. */
  settingUpdatedAt(key: string): string | undefined {
    const row = this.db.prepare('SELECT updated_at FROM settings WHERE key = ?').get(key) as { updated_at: string } | undefined;
    return row?.updated_at;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      )
      .run(key, value, new Date().toISOString());
  }

  /** Adds columns that newer versions expect to a database an older version created. */
  private migrate(): void {
    const columns = this.db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'updated_at')) {
      this.db.exec("ALTER TABLE settings ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
    }
    const lineColumns = this.db.prepare('PRAGMA table_info(hunk_lines)').all() as Array<{ name: string }>;
    if (!lineColumns.some((c) => c.name === 'hash')) this.db.exec('ALTER TABLE hunk_lines ADD COLUMN hash TEXT');
  }

  static open(cacheDir: string): TourStore {
    return new TourStore(join(cacheDir, 'pullso.db'));
  }

  close(): void {
    this.db.close();
  }

  save(prepared: PreparedTour): void {
    const { tour, lines } = prepared;
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM hunk_lines WHERE tour_id = ?').run(tour.id);
      this.db.prepare('DELETE FROM sources WHERE tour_id = ?').run(tour.id);
      this.db
        .prepare('INSERT OR REPLACE INTO tours (id, pr_key, created_at, updated_at, meta) VALUES (?, ?, ?, ?, ?)')
        .run(tour.id, prKeyOf(tour), tour.createdAt, now, JSON.stringify(tour));
      const insert = this.db.prepare('INSERT INTO hunk_lines (tour_id, hunk_id, lines, hash) VALUES (?, ?, ?, ?)');
      const paths = new Map(tour.hunks.map((h) => [h.id, h.path]));
      for (const [hunkId, hunkLines] of lines) {
        const text = hunkLines.join('\n');
        insert.run(tour.id, hunkId, text, hunkHash(paths.get(hunkId) ?? '', text));
      }
      const source = this.db.prepare('INSERT INTO sources (tour_id, path, content) VALUES (?, ?, ?)');
      for (const [path, content] of prepared.sources ?? []) source.run(tour.id, path, content);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  update(tour: Tour): void {
    this.db
      .prepare('UPDATE tours SET meta = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(tour), new Date().toISOString(), tour.id);
  }

  get(id: string): Tour | undefined {
    const row = this.db.prepare('SELECT meta FROM tours WHERE id = ?').get(id) as { meta: string } | undefined;
    return row ? (JSON.parse(row.meta) as Tour) : undefined;
  }

  /** Last write to a tour, for cheap change polling across processes. */
  updatedAt(id: string): string | undefined {
    const row = this.db.prepare('SELECT updated_at FROM tours WHERE id = ?').get(id) as { updated_at: string } | undefined;
    return row?.updated_at;
  }

  /** Tours of "owner/repo/number", newest first. */
  history(prKey: string, limit = 10): Tour[] {
    const rows = this.db
      .prepare('SELECT meta FROM tours WHERE pr_key = ? ORDER BY created_at DESC LIMIT ?')
      .all(prKey, limit) as Array<{ meta: string }>;
    return rows.map((row) => JSON.parse(row.meta) as Tour);
  }

  /** Newest tour for "owner/repo/number", whatever its head commit. */
  latest(prKey: string): Tour | undefined {
    const row = this.db
      .prepare('SELECT meta FROM tours WHERE pr_key = ? ORDER BY created_at DESC LIMIT 1')
      .get(prKey) as { meta: string } | undefined;
    return row ? (JSON.parse(row.meta) as Tour) : undefined;
  }

  list(limit = 50): TourSummary[] {
    const rows = this.db
      .prepare('SELECT id, pr_key, created_at, updated_at, meta FROM tours ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as Array<{ id: string; pr_key: string; created_at: string; updated_at: string; meta: string }>;
    return rows.map((row) => {
      const tour = JSON.parse(row.meta) as Tour;
      return { id: row.id, prKey: row.pr_key, title: tour.pr.title, status: tour.status, createdAt: row.created_at, updatedAt: row.updated_at };
    });
  }

  lines(tourId: string, hunkIds: string[]): Map<string, string[]> {
    const result = new Map<string, string[]>();
    const select = this.db.prepare('SELECT lines FROM hunk_lines WHERE tour_id = ? AND hunk_id = ?');
    for (const id of hunkIds) {
      const row = select.get(tourId, id) as { lines: string } | undefined;
      if (row) result.set(id, row.lines === '' ? [] : row.lines.split('\n'));
    }
    return result;
  }

  allLines(tourId: string, options: { skipNoise?: Tour } = {}): Map<string, string[]> {
    const skip = new Set(options.skipNoise?.hunks.filter((h) => h.kind === 'noise').map((h) => h.id) ?? []);
    const rows = this.db.prepare('SELECT hunk_id, lines FROM hunk_lines WHERE tour_id = ?').all(tourId) as Array<{ hunk_id: string; lines: string }>;
    const result = new Map<string, string[]>();
    for (const row of rows) if (!skip.has(row.hunk_id)) result.set(row.hunk_id, row.lines === '' ? [] : row.lines.split('\n'));
    return result;
  }

  /** Head contents of a changed test file, when PullSo read it. */
  source(tourId: string, path: string): string | undefined {
    const row = this.db.prepare('SELECT content FROM sources WHERE tour_id = ? AND path = ?').get(tourId, path) as { content: string } | undefined;
    return row?.content;
  }

  sources(tourId: string): Map<string, string> {
    const rows = this.db.prepare('SELECT path, content FROM sources WHERE tour_id = ?').all(tourId) as Array<{ path: string; content: string }>;
    return new Map(rows.map((r) => [r.path, r.content]));
  }

  /**
   * A fingerprint of each hunk's content: its path and lines, not its position, so a hunk
   * that only moved down because code above it changed keeps its fingerprint.
   */
  hunkHashes(tour: Tour): Map<string, string> {
    const rows = this.db.prepare('SELECT hunk_id, hash FROM hunk_lines WHERE tour_id = ?').all(tour.id) as Array<{ hunk_id: string; hash: string | null }>;
    const result = new Map<string, string>();
    const missing = rows.filter((r) => !r.hash).map((r) => r.hunk_id);
    for (const row of rows) if (row.hash) result.set(row.hunk_id, row.hash);
    if (missing.length) {
      // Tours stored before fingerprints existed get theirs now, once.
      const paths = new Map(tour.hunks.map((h) => [h.id, h.path]));
      const update = this.db.prepare('UPDATE hunk_lines SET hash = ? WHERE tour_id = ? AND hunk_id = ?');
      for (const [hunkId, lines] of this.lines(tour.id, missing)) {
        const hash = hunkHash(paths.get(hunkId) ?? '', lines.join('\n'));
        update.run(hash, tour.id, hunkId);
        result.set(hunkId, hash);
      }
    }
    return result;
  }

  /**
   * What the reader marked in this PR, kept by hunk content so it survives new commits: a
   * hunk stays marked in a newer tour while its content is the same.
   */
  marks(tour: Tour): Marks {
    this.migrateProgress(tour);
    const hashes = this.hunkHashes(tour);
    const rows = this.db.prepare('SELECT hash, path, marked_at FROM hunk_marks WHERE pr_key = ?').all(prKeyOf(tour)) as Array<{
      hash: string;
      path: string;
      marked_at: string;
    }>;
    const byHash = new Map(rows.map((r) => [r.hash, r]));
    const current = new Set(hashes.values());
    const hunks = new Map<string, string>();
    for (const [hunkId, hash] of hashes) {
      const row = byHash.get(hash);
      if (row) hunks.set(hunkId, row.marked_at);
    }
    // A path with marks on content that is no longer in the PR was reviewed in an older version.
    const changed = new Set(rows.filter((r) => !current.has(r.hash)).map((r) => r.path));
    return { hunks, changed };
  }

  /** Marks hunks as read (a file seen, a chapter reviewed), or clears them. */
  markHunks(tour: Tour, hunkIds: readonly string[], marked: boolean): void {
    const hashes = this.hunkHashes(tour);
    const paths = new Map(tour.hunks.map((h) => [h.id, h.path]));
    const now = new Date().toISOString();
    const prKey = prKeyOf(tour);
    this.db.exec('BEGIN');
    try {
      const ids = new Set(hunkIds);
      const insert = this.db.prepare('INSERT OR REPLACE INTO hunk_marks (pr_key, hash, path, marked_at) VALUES (?, ?, ?, ?)');
      const remove = this.db.prepare('DELETE FROM hunk_marks WHERE pr_key = ? AND hash = ?');
      for (const id of ids) {
        const hash = hashes.get(id);
        if (!hash) continue;
        if (marked) insert.run(prKey, hash, paths.get(id) ?? '', now);
        else remove.run(prKey, hash);
      }
      // Once a file is marked again, its marks from older versions no longer mean "changed".
      if (marked) {
        const current = new Set(hashes.values());
        const touched = new Set([...ids].map((id) => paths.get(id)).filter((p) => p !== undefined));
        const stale = this.db.prepare('SELECT hash, path FROM hunk_marks WHERE pr_key = ?').all(prKey) as Array<{ hash: string; path: string }>;
        for (const row of stale) if (touched.has(row.path) && !current.has(row.hash)) remove.run(prKey, row.hash);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  setReviewed(tour: Tour, chapterId: string, reviewed: boolean): void {
    const chapter = tour.chapters.find((c) => c.id === chapterId);
    if (chapter) this.markHunks(tour, chapter.hunkIds, reviewed);
  }

  /** Chapters whose every hunk is marked, with when the last one was. */
  progress(tour: Tour, marks: Marks = this.marks(tour)): Record<string, string> {
    const result: Record<string, string> = {};
    for (const chapter of tour.chapters) {
      const times = chapter.hunkIds.map((id) => marks.hunks.get(id));
      if (times.length && times.every((t) => t !== undefined)) result[chapter.id] = times.sort().at(-1)!;
    }
    return result;
  }

  /** Chapters marked reviewed by an older PullSo, per tour, become hunk marks. */
  /**
   * The reader's own notes on hunks, kept for the whole PR by hunk content like the marks.
   * Notes on content that new commits replaced come back apart, so none is lost.
   */
  notes(tour: Tour): Notes {
    const hashes = this.hunkHashes(tour);
    const byHash = new Map([...hashes].map(([hunkId, hash]) => [hash, hunkId]));
    const rows = this.db.prepare('SELECT hash, path, header, text, updated_at FROM notes WHERE pr_key = ? ORDER BY path, updated_at').all(prKeyOf(tour)) as Array<{
      hash: string;
      path: string;
      header: string;
      text: string;
      updated_at: string;
    }>;
    const byHunk = new Map<string, Note>();
    const stale: Note[] = [];
    for (const row of rows) {
      const note = { path: row.path, header: row.header, text: row.text, updatedAt: row.updated_at };
      const hunkId = byHash.get(row.hash);
      if (hunkId) byHunk.set(hunkId, note);
      else stale.push(note);
    }
    return { byHunk, stale };
  }

  /** Saves the note on a hunk; empty text deletes it. */
  setNote(tour: Tour, hunkId: string, text: string): void {
    const hash = this.hunkHashes(tour).get(hunkId);
    const hunk = tour.hunks.find((h) => h.id === hunkId);
    if (!hash || !hunk) return;
    const trimmed = text.trim();
    if (!trimmed) {
      this.db.prepare('DELETE FROM notes WHERE pr_key = ? AND hash = ?').run(prKeyOf(tour), hash);
      return;
    }
    this.db
      .prepare('INSERT OR REPLACE INTO notes (pr_key, hash, path, header, text, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(prKeyOf(tour), hash, hunk.path, hunk.header, trimmed, new Date().toISOString());
  }

  /**
   * Records the page of a PR's tour the reader opened: "overview", "files", "summary" or a
   * chapter id. The change they were at stays known while they stay on the same page, so a
   * live refresh of the page does not forget it.
   */
  viewPage(tour: Tour, page: string): void {
    this.db
      .prepare(
        `INSERT INTO views (pr_key, tour_id, page, hunk_id, seen_at) VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT (pr_key) DO UPDATE SET
           hunk_id = CASE WHEN views.tour_id = excluded.tour_id AND views.page = excluded.page THEN views.hunk_id END,
           tour_id = excluded.tour_id, page = excluded.page, seen_at = excluded.seen_at`,
      )
      .run(prKeyOf(tour), tour.id, page, new Date().toISOString());
  }

  /** Records the change at the top of the reader's window on a chapter page. */
  viewHunk(tour: Tour, chapterId: string, hunkId: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO views (pr_key, tour_id, page, hunk_id, seen_at) VALUES (?, ?, ?, ?, ?)')
      .run(prKeyOf(tour), tour.id, chapterId, hunkId, new Date().toISOString());
  }

  /** What the reader last looked at in a PR's tour, or in any tour when no PR is given. */
  view(prKey?: string): ReaderView | undefined {
    const row = (
      prKey
        ? this.db.prepare('SELECT * FROM views WHERE pr_key = ?').get(prKey)
        : this.db.prepare('SELECT * FROM views ORDER BY seen_at DESC LIMIT 1').get()
    ) as { pr_key: string; tour_id: string; page: string; hunk_id: string | null; seen_at: string } | undefined;
    if (!row) return undefined;
    return { prKey: row.pr_key, tourId: row.tour_id, page: row.page, ...(row.hunk_id ? { hunkId: row.hunk_id } : {}), seenAt: row.seen_at };
  }

  private migrateProgress(tour: Tour): void {
    const rows = this.db.prepare('SELECT chapter_id FROM progress WHERE tour_id = ?').all(tour.id) as Array<{ chapter_id: string }>;
    if (!rows.length) return;
    this.db.prepare('DELETE FROM progress WHERE tour_id = ?').run(tour.id);
    const ids = tour.chapters.filter((c) => rows.some((r) => r.chapter_id === c.id)).flatMap((c) => c.hunkIds);
    this.markHunks(tour, ids, true);
  }
}

/** The page of a tour the reader last looked at, and on a chapter the change at the top of their window. */
export interface ReaderView {
  prKey: string;
  tourId: string;
  /** "overview", "files", "summary" or a chapter id. */
  page: string;
  hunkId?: string;
  seenAt: string;
}

/** A note the reader wrote on a hunk. */
export interface Note {
  path: string;
  /** The hunk's `@@` line when the note was written. */
  header: string;
  text: string;
  updatedAt: string;
}

export interface Notes {
  /** Notes on hunks of this version of the PR, by hunk id. */
  byHunk: Map<string, Note>;
  /** Notes on hunks that new commits changed or removed. */
  stale: Note[];
}

/** Hunks the reader marked, by hunk id, and paths they marked in an older version of the PR. */
export interface Marks {
  hunks: Map<string, string>;
  changed: Set<string>;
}

function hunkHash(path: string, lines: string): string {
  return createHash('sha256').update(path).update('\0').update(lines).digest('base64url').slice(0, 22);
}

function prKeyOf(tour: Tour): string {
  return `${tour.pr.owner}/${tour.pr.repo}/${tour.pr.number}`;
}
