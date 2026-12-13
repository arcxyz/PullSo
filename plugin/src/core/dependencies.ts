/**
 * Which packages a PR adds, removes or moves to another version, read from its lockfiles.
 * Lockfile diffs are long and folded away; this turns them into a short list the reviewer
 * and the narrator can read. Each format is parsed by hand from its stable parts (package
 * names, versions, where a package comes from), so no YAML or TOML library is needed.
 */

import { fileVersions } from './patch.ts';
import type { DependencyChange, DependencyChangeKind, DependencyReport, Tour } from './types.ts';

/** One package as a lockfile pins it. */
export interface LockedPackage {
  versions: Set<string>;
  /** Listed by the project itself (a manifest or workspace), not only pulled in by another package. */
  direct?: boolean;
  /** Every copy is a development dependency. */
  dev?: boolean;
  /** Runs a script when installed (npm's `hasInstallScript`, pnpm's `requiresBuild`). */
  installScript?: boolean;
  /** Where it comes from when that is not the ecosystem's registry: a git URL, a tarball, a path. */
  source?: string;
}

type Packages = Map<string, LockedPackage>;

const add = (packages: Packages, name: string, version: string, extra: Omit<LockedPackage, 'versions'> = {}) => {
  if (!name || !version) return;
  const known = packages.get(name);
  if (!known) {
    packages.set(name, { versions: new Set([version]), ...extra });
    return;
  }
  known.versions.add(version);
  // A package is a development dependency only when every copy of it is one.
  known.dev = Boolean(known.dev && extra.dev);
  known.installScript ||= extra.installScript;
  known.source ??= extra.source;
};

const markDirect = (packages: Packages, names: Iterable<string>) => {
  for (const name of names) {
    const known = packages.get(name);
    if (known) known.direct = true;
  }
};

const unquote = (text: string) => text.trim().replace(/^(['"])(.*)\1$/, '$2');

/** An npm-style URL from outside the registry: git, a local path, or a tarball not served by a registry. */
function npmSource(resolved: unknown): string | undefined {
  if (typeof resolved !== 'string' || !resolved) return undefined;
  if (/^(git\+|git:|github:|gitlab:|bitbucket:|file:|link:)/.test(resolved)) return resolved;
  // Registries serve tarballs at ".../-/name-1.2.3.tgz".
  if (/^https?:/.test(resolved) && !resolved.includes('/-/')) return resolved;
  return undefined;
}

// npm: package-lock.json and npm-shrinkwrap.json, lockfile versions 1 to 3.
function parseNpm(text: string): Packages {
  const json = JSON.parse(text) as {
    packages?: Record<string, Record<string, unknown>>;
    dependencies?: Record<string, Record<string, unknown>>;
  };
  const packages: Packages = new Map();
  if (json.packages) {
    const direct = new Set<string>();
    for (const [key, entry] of Object.entries(json.packages)) {
      const at = key.lastIndexOf('node_modules/');
      if (at < 0) {
        // The project or one of its workspaces: what it lists is a direct dependency.
        for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
          for (const name of Object.keys((entry[field] as Record<string, string> | undefined) ?? {})) direct.add(name);
        }
        continue;
      }
      if (entry.link || typeof entry.version !== 'string') continue;
      const name = typeof entry.name === 'string' ? entry.name : key.slice(at + 'node_modules/'.length);
      const source = npmSource(entry.resolved);
      add(packages, name, entry.version, {
        dev: entry.dev === true,
        ...(entry.hasInstallScript === true ? { installScript: true } : {}),
        ...(source ? { source } : {}),
      });
    }
    markDirect(packages, direct);
  } else if (json.dependencies) {
    const walk = (dependencies: Record<string, Record<string, unknown>>) => {
      for (const [name, entry] of Object.entries(dependencies)) {
        if (typeof entry.version === 'string') {
          const source = npmSource(entry.resolved) ?? (/^(git|github|file):|^git\+/.test(entry.version) ? entry.version : undefined);
          add(packages, name, entry.version, { dev: entry.dev === true, ...(source ? { source } : {}) });
        }
        if (entry.dependencies) walk(entry.dependencies as Record<string, Record<string, unknown>>);
      }
    };
    walk(json.dependencies);
  }
  return packages;
}

/** "name@1.2.3", "/name@1.2.3(peer@1.0.0)", "/@scope/name/1.2.3_peer@1.0.0": the name and version of a pnpm package key. */
export function pnpmKey(key: string): { name: string; version: string } | undefined {
  const text = unquote(key).replace(/^\//, '').replace(/\(.*$/, '');
  if (/^(file|link|workspace):/.test(text)) return undefined;
  // pnpm 5: "name/1.2.3" or "@scope/name/1.2.3", with peers after "_".
  const old = /^((?:@[^/]+\/)?[^/@]+)\/(\d[^_/]*)(?:_.*)?$/.exec(text);
  if (old) return { name: old[1]!, version: old[2]! };
  const at = text.indexOf('@', 1);
  return at > 0 ? { name: text.slice(0, at), version: text.slice(at + 1) } : undefined;
}

// pnpm: pnpm-lock.yaml, versions 5 to 9, read by indentation.
function parsePnpm(text: string): Packages {
  const packages: Packages = new Map();
  const direct = new Set<string>();
  let section = '';
  let field = '';
  let current: LockedPackage | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    const key = line.endsWith(':') ? line.slice(0, -1) : line.replace(/:\s.*$/, '');
    if (indent === 0) {
      section = key;
      field = '';
      current = undefined;
      continue;
    }
    if (section === 'importers') {
      // importers: <path>: dependencies: <name>: { specifier, version }
      if (indent === 4) field = key;
      else if (indent === 6 && /^(dev|optional|peer)?[dD]ependencies$/.test(field)) direct.add(unquote(key));
    } else if (/^(dev|optional)?[dD]ependencies$/.test(section)) {
      // pnpm 5 and 6 for a single project: dependencies: <name>: <version>
      if (indent === 2) direct.add(unquote(key));
    } else if (section === 'packages') {
      if (indent === 2) {
        const parsed = pnpmKey(key);
        current = undefined;
        if (parsed) {
          add(packages, parsed.name, parsed.version);
          current = packages.get(parsed.name);
        }
      } else if (indent === 4 && current) {
        if (/^requiresBuild:\s*true/.test(line)) current.installScript = true;
        const tarball = /tarball:\s*['"]?([^'",}\s]+)/.exec(line)?.[1];
        const repo = /repo:\s*['"]?([^'",}\s]+)/.exec(line)?.[1];
        if (/^resolution:/.test(line) && (repo || (tarball && !tarball.includes('/-/')))) current.source ??= repo ?? tarball;
      }
    }
  }
  markDirect(packages, direct);
  return packages;
}

/** The package name of a yarn descriptor such as `"@scope/name@^1.0.0"` or `name@npm:^1.0.0`. */
const yarnName = (descriptor: string) => {
  const text = descriptor.replace(/"/g, '').trim();
  const at = text.indexOf('@', 1);
  return at > 0 ? text.slice(0, at) : text;
};

// yarn: yarn.lock, classic (v1) and Berry (v2 and later).
function parseYarn(text: string): Packages {
  const packages: Packages = new Map();
  const direct = new Set<string>();
  let current: { name: string; workspace: boolean } | undefined;
  let field = '';
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      const header = raw.replace(/:\s*$/, '').replace(/"/g, '');
      const first = header.split(/,\s*/)[0] ?? '';
      current = header === '__metadata' ? undefined : { name: yarnName(first), workspace: /@workspace:/.test(first) };
      field = '';
      continue;
    }
    if (!current) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 2) field = line.replace(/:?\s.*$|:$/, '');
    if (current.workspace) {
      // Berry lists the workspace's own dependencies under it: those are direct.
      if (indent === 4 && /^(dependencies|devDependencies|peerDependencies|optionalDependencies)$/.test(field)) direct.add(unquote(line.replace(/:?\s.*$/, '')));
      continue;
    }
    const version = /^version:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    if (indent === 2 && version) add(packages, current.name, version);
    const resolved = /^resolved:?\s+"?([^"\s]+)"?/.exec(line)?.[1];
    const resolution = /^resolution:\s+"?([^"\s]+)"?/.exec(line)?.[1];
    const known = packages.get(current.name);
    if (indent === 2 && known) {
      const source = resolved ? npmSource(resolved) : resolution && !/@(npm|patch):/.test(resolution) ? resolution : undefined;
      if (source) known.source ??= source;
    }
  }
  markDirect(packages, direct);
  return packages;
}

/** bun.lock is JSON with trailing commas: drop them (outside strings) and parse. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue;
    out += ch;
  }
  return JSON.parse(out);
}

// bun: bun.lock (the text format; the binary bun.lockb cannot be read).
function parseBun(text: string): Packages {
  const json = parseJsonc(text) as {
    workspaces?: Record<string, Record<string, Record<string, string> | undefined>>;
    packages?: Record<string, unknown[]>;
  };
  const packages: Packages = new Map();
  for (const value of Object.values(json.packages ?? {})) {
    const id = typeof value[0] === 'string' ? value[0] : '';
    const at = id.indexOf('@', 1);
    if (at <= 0) continue;
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    if (version.startsWith('workspace:')) continue;
    const source = /^(github:|git\+|git:|file:|link:|https?:)/.test(version) ? version : undefined;
    add(packages, name, version, source ? { source } : {});
  }
  const direct = new Set<string>();
  for (const workspace of Object.values(json.workspaces ?? {})) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const name of Object.keys(workspace[field] ?? {})) direct.add(name);
    }
  }
  markDirect(packages, direct);
  return packages;
}

/**
 * The `[[package]]` tables of a TOML lockfile: each one's own keys (`main`), and the whole
 * table with its sub-tables such as `[package.source]` (`full`).
 */
function packageTables(text: string): Array<{ main: string; full: string }> {
  return text
    .split(/^\[\[package\]\]\s*$/m)
    .slice(1)
    .map((full) => ({ main: full.split(/^\[/m)[0]!, full }));
}

/** The keys of one sub-table, such as `[package.source]`, of a `[[package]]` table. */
const subTable = (full: string, name: string) => new RegExp(`^\\[package\\.${name}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(full)?.[1] ?? '';

const tomlString = (table: string, key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(table)?.[1];

/** Names in a TOML array of dependencies: `["a", "b 1.0.0"]` or `[{ name = "a" }]`. */
function tomlDependencyNames(table: string, key = 'dependencies'): string[] {
  const list = new RegExp(`^${key}\\s*=\\s*\\[([\\s\\S]*?)^\\]|^${key}\\s*=\\s*\\[(.*)\\]\\s*$`, 'm').exec(table);
  const body = list?.[1] ?? list?.[2] ?? '';
  const names = [...body.matchAll(/name\s*=\s*"([^"]+)"/g)].map((m) => m[1]!);
  if (names.length) return names;
  return [...body.matchAll(/"([^"\s]+)[^"]*"/g)].map((m) => m[1]!);
}

// Cargo.lock: crates from the registry or git; members of the project's own workspace have no source.
function parseCargo(text: string): Packages {
  const packages: Packages = new Map();
  const direct = new Set<string>();
  for (const { main: table } of packageTables(text)) {
    const name = tomlString(table, 'name');
    const version = tomlString(table, 'version');
    const source = tomlString(table, 'source');
    if (!name || !version) continue;
    if (!source) {
      for (const dependency of tomlDependencyNames(table)) direct.add(dependency);
      continue;
    }
    add(packages, name, version, source.startsWith('registry+') ? {} : { source });
  }
  markDirect(packages, direct);
  return packages;
}

// uv.lock and poetry.lock: Python packages. uv marks the project itself as editable or
// virtual and lists its dependencies; poetry puts a package's origin in [package.source].
function parsePython(text: string): Packages {
  const packages: Packages = new Map();
  const direct = new Set<string>();
  for (const { main: table, full } of packageTables(text)) {
    const name = tomlString(table, 'name');
    const version = tomlString(table, 'version');
    if (!name || !version) continue;
    const source = /^source\s*=\s*\{([^}]*)\}/m.exec(table)?.[1] ?? '';
    if (/\b(editable|virtual)\s*=/.test(source)) {
      for (const dependency of tomlDependencyNames(table)) direct.add(dependency);
      for (const dependency of subTable(full, 'dev-dependencies').matchAll(/name\s*=\s*"([^"]+)"/g)) direct.add(dependency[1]!);
      continue;
    }
    const poetry = subTable(full, 'source');
    const kind = tomlString(poetry, 'type');
    const outside =
      /\b(git|path|directory|url)\s*=\s*"([^"]+)"/.exec(source)?.[2] ?? (kind && kind !== 'legacy' ? tomlString(poetry, 'url') : undefined);
    add(packages, name, version, { ...(tomlString(table, 'category') === 'dev' ? { dev: true } : {}), ...(outside ? { source: outside } : {}) });
  }
  markDirect(packages, direct);
  return packages;
}

// go.sum: "module version[/go.mod] hash" lines.
function parseGoSum(text: string): Packages {
  const packages: Packages = new Map();
  for (const line of text.split('\n')) {
    const [module, version] = line.trim().split(/\s+/);
    if (module && version) add(packages, module, version.replace(/\/go\.mod$/, ''));
  }
  return packages;
}

// composer.lock: PHP packages, with packages-dev for development ones.
function parseComposer(text: string): Packages {
  const json = JSON.parse(text) as Record<string, Array<{ name?: string; version?: string }> | undefined>;
  const packages: Packages = new Map();
  for (const [field, dev] of [['packages', false], ['packages-dev', true]] as const) {
    for (const entry of json[field] ?? []) if (entry.name && entry.version) add(packages, entry.name, entry.version, { dev });
  }
  return packages;
}

// Gemfile.lock: gems under GEM and GIT specs; DEPENDENCIES lists the direct ones.
function parseGemfile(text: string): Packages {
  const packages: Packages = new Map();
  const direct = new Set<string>();
  let section = '';
  let remote = '';
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    if (!/^\s/.test(raw)) {
      section = raw.trim();
      remote = '';
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 2 && line.startsWith('remote:')) remote = line.slice('remote:'.length).trim();
    if ((section === 'GEM' || section === 'GIT') && indent === 4) {
      const match = /^(\S+) \(([^)]+)\)$/.exec(line);
      if (match) add(packages, match[1]!, match[2]!, section === 'GIT' ? { source: remote } : {});
    }
    if (section === 'DEPENDENCIES' && indent === 2) direct.add(line.replace(/[!\s].*$/, ''));
  }
  markDirect(packages, direct);
  return packages;
}

const MANAGERS: Array<[RegExp, string, (text: string) => Packages]> = [
  [/(^|\/)(package-lock|npm-shrinkwrap)\.json$/, 'npm', parseNpm],
  [/(^|\/)pnpm-lock\.yaml$/, 'pnpm', parsePnpm],
  [/(^|\/)yarn\.lock$/, 'yarn', parseYarn],
  [/(^|\/)bun\.lock$/, 'bun', parseBun],
  [/(^|\/)Cargo\.lock$/, 'cargo', parseCargo],
  [/(^|\/)(uv|poetry)\.lock$/, 'python', parsePython],
  [/(^|\/)go\.sum$/, 'go', parseGoSum],
  [/(^|\/)composer\.lock$/, 'composer', parseComposer],
  [/(^|\/)Gemfile\.lock$/, 'bundler', parseGemfile],
];

/** The package manager of a lockfile PullSo can read, or undefined. */
export function lockfileManager(path: string): string | undefined {
  const found = MANAGERS.find(([re]) => re.test(path));
  if (!found) return undefined;
  return found[1] === 'python' ? (path.endsWith('uv.lock') ? 'uv' : 'poetry') : found[1];
}

/** The packages a lockfile pins, by name. Throws when the file cannot be read. */
export function readLockfile(path: string, text: string): Packages {
  const found = MANAGERS.find(([re]) => re.test(path));
  if (!found) throw new Error(`${path} is not a lockfile PullSo reads`);
  return found[2](text);
}

const parts = (version: string) => version.replace(/^v/, '').split(/[.+-]/);

/** Orders versions number by number ("1.10.0" after "1.9.2"); a pre-release comes before its release. */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const [x, y] = [pa[i], pb[i]];
    if (x === undefined) return /-/.test(b) ? 1 : -1;
    if (y === undefined) return /-/.test(a) ? -1 : 1;
    const [nx, ny] = [Number(x), Number(y)];
    const diff = Number.isNaN(nx) || Number.isNaN(ny) ? x.localeCompare(y) : nx - ny;
    if (diff) return Math.sign(diff);
  }
  return 0;
}

/** The part of a version that breaks callers when it changes: the major, or the minor below 1.0. */
const majorOf = (version: string) => {
  const [major = '', minor = ''] = parts(version);
  return major === '0' ? `0.${minor}` : major;
};

const sorted = (versions: Iterable<string>) => [...versions].sort(compareVersions);

/**
 * What changed between the base and the head of one lockfile: packages added, removed, or
 * at another version. Direct dependencies and risky changes (install scripts, sources
 * outside the registry, new major versions) come first.
 */
export function compareLockfiles(path: string, base: string | undefined, head: string | undefined): DependencyChange[] {
  const before = base ? readLockfile(path, base) : new Map<string, LockedPackage>();
  const after = head ? readLockfile(path, head) : new Map<string, LockedPackage>();
  const changes: DependencyChange[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(name);
    const now = after.get(name);
    const from = sorted(was?.versions ?? []);
    const to = sorted(now?.versions ?? []);
    const info = now ?? was!;
    const common = {
      name,
      from,
      to,
      ...(info.direct ? { direct: true } : {}),
      ...(info.dev ? { dev: true } : {}),
      ...(now?.installScript && !was?.installScript ? { installScript: true } : {}),
      ...(now?.source && now.source !== was?.source ? { source: now.source } : {}),
    };
    if (!was) changes.push({ ...common, kind: 'added' });
    else if (!now) changes.push({ ...common, kind: 'removed' });
    else if (from.join() !== to.join()) {
      const order = compareVersions(from.at(-1)!, to.at(-1)!);
      // go.sum keeps old versions next to new ones; only a new highest version is a change there.
      if (order === 0 && lockfileManager(path) === 'go') continue;
      const kind: DependencyChangeKind = order < 0 ? 'upgraded' : order > 0 ? 'downgraded' : 'changed';
      changes.push({ ...common, kind, ...(majorOf(from.at(-1)!) !== majorOf(to.at(-1)!) ? { major: true } : {}) });
    } else if (common.installScript || common.source) changes.push({ ...common, kind: 'changed' });
  }
  const weight = (c: DependencyChange) => (c.installScript || c.source ? 0 : 4) + (c.direct ? 0 : 2) + (c.major || c.kind === 'added' ? 0 : 1);
  return changes.sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name));
}

/** Counts by kind, for a one-line summary. */
export function dependencyCounts(changes: readonly DependencyChange[]): Record<DependencyChangeKind | 'major' | 'direct' | 'risky', number> {
  const counts = { added: 0, removed: 0, upgraded: 0, downgraded: 0, changed: 0, major: 0, direct: 0, risky: 0 };
  for (const change of changes) {
    counts[change.kind]++;
    if (change.major) counts.major++;
    if (change.direct) counts.direct++;
    if (change.installScript || change.source) counts.risky++;
  }
  return counts;
}

/** The report in a few plain lines, for the narrator. */
export function describeDependencies(report: DependencyReport, max = 15): string[] {
  if (report.error) return [`- ${report.path} (${report.manager}): could not be compared (${report.error})`];
  const c = dependencyCounts(report.changes);
  const head = `- ${report.path} (${report.manager}): ${c.added} added, ${c.removed} removed, ${c.upgraded} upgraded (${c.major} to a new major), ${c.downgraded} downgraded, ${c.direct} direct`;
  const lines = report.changes.slice(0, max).map((change) => {
    const versions = change.kind === 'added' ? change.to.join(', ') : change.kind === 'removed' ? change.from.join(', ') : `${change.from.join(', ')} → ${change.to.join(', ')}`;
    const marks = [
      change.kind,
      change.direct ? 'direct' : '',
      change.dev ? 'dev' : '',
      change.major ? 'major' : '',
      change.installScript ? 'runs an install script' : '',
      change.source ? `from ${change.source}` : '',
    ].filter(Boolean);
    return `  - ${change.name} ${versions} (${marks.join(', ')})`;
  });
  const more = report.changes.length > max ? [`  - … ${report.changes.length - max} more`] : [];
  return [head, ...lines, ...more];
}

/** Lockfiles PullSo compares, at most, and the biggest one it reads. */
export const MAX_LOCKFILES = 8;
export const MAX_LOCKFILE_BYTES = 20_000_000;

/** The changed lockfiles PullSo can read, in file order. */
export function lockfilesOf(tour: Pick<Tour, 'files'>) {
  return tour.files.filter((f) => !f.binary && lockfileManager(f.path) !== undefined).slice(0, MAX_LOCKFILES);
}

/**
 * Compares every changed lockfile. An added lockfile's head and a removed one's base are in
 * the diff; a modified one's base is rebuilt from its head (`heads`, by path) and the diff,
 * or taken from `bases` (by the path at the base) when the diff does not fit the head.
 */
export function dependencyReports(
  tour: Pick<Tour, 'files' | 'hunks'>,
  lines: ReadonlyMap<string, readonly string[]>,
  heads: ReadonlyMap<string, string>,
  bases: ReadonlyMap<string, string> = new Map(),
): DependencyReport[] {
  return lockfilesOf(tour).map((file) => {
    const manager = lockfileManager(file.path)!;
    const report = { fileId: file.id, path: file.path, manager };
    const hunks = tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: lines.get(h.id) ?? [] }));
    const head = heads.get(file.path);
    const versions = fileVersions(file, hunks, head);
    const base = bases.get(file.oldPath ?? file.path) ?? versions?.base;
    const after = head ?? versions?.head;
    if ((file.status !== 'added' && base === undefined) || (file.status !== 'removed' && after === undefined)) {
      return { ...report, changes: [], error: 'the file could not be read' };
    }
    try {
      return { ...report, changes: compareLockfiles(file.path, file.status === 'added' ? undefined : base, file.status === 'removed' ? undefined : after) };
    } catch (error) {
      return { ...report, changes: [], error: (error as Error).message.slice(0, 200) };
    }
  });
}
