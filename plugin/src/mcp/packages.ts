// Makes sure the plugin's npm packages are installed before the MCP server loads them.
// Uses only Node's own modules, because it runs when those packages may be missing.
//
// Claude Code installs the packages when it copies the plugin into its cache. It does not
// for a plugin it loads in place: `claude --plugin-dir plugin`, or a marketplace added from a
// local folder. A checkout can also hold the packages of another branch.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

interface LockEntry {
  version?: string;
  optional?: boolean;
  dev?: boolean;
  link?: boolean;
}

/**
 * The Node.js version the plugin needs, from `engines.node` in its package.json (a `>=` range),
 * when the running Node.js is older; otherwise undefined.
 */
export function olderNode(root: string, current: string = process.versions.node): string | undefined {
  const range = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { engines?: { node?: string } }).engines?.node;
  const wanted = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(range?.trim() ?? '');
  if (!wanted) return undefined;
  const have = current.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const need = Number(wanted[i + 1]);
    const got = have[i] ?? 0;
    if (got !== need) return got < need ? `${wanted[1]}.${wanted[2]}.${wanted[3]}` : undefined;
  }
  return undefined;
}

/** Packages that package-lock.json pins but node_modules lacks or holds at another version. */
export function missingPackages(root: string): string[] {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, LockEntry> };
  const missing: string[] = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    // "" is the plugin itself. Optional packages may be absent on this platform.
    if (!path || entry.optional || entry.dev || entry.link) continue;
    let version: string | undefined;
    try {
      version = (JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as { version?: string }).version;
    } catch {
      // Not installed.
    }
    if (version !== entry.version) missing.push(path.replace(/^.*node_modules\//, ''));
  }
  return missing;
}

/** The npm that came with the running Node, so the versions match; else whichever is on PATH. */
function npm(): { command: string; args: string[]; shell: boolean } {
  const bin = dirname(process.execPath);
  for (const cli of [join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js')]) {
    if (existsSync(cli)) return { command: process.execPath, args: [cli], shell: false };
  }
  return { command: 'npm', args: [], shell: process.platform === 'win32' };
}

/** Longer than npm ci may run (see its timeout below). */
const STALE_LOCK_MS = 200_000;

/** `npm ci` with the same limits Claude Code uses: exact versions, no install scripts. */
export function npmCi(root: string): void {
  const { command, args, shell } = npm();
  const result = spawnSync(command, [...args, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--update-notifier=false', '--loglevel=error'], {
    cwd: root,
    // stdout carries the MCP protocol: npm's output goes to stderr.
    stdio: ['ignore', 2, 2],
    shell,
    timeout: 180_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ci exited with ${result.status ?? result.signal}`);
}

/** A folder that exists while a PullSo process installs packages into `root`. */
export function installLock(root: string): string {
  return join(tmpdir(), `pullso-install-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`);
}

export interface EnsureOptions {
  install?: (root: string) => void;
  log?: (message: string) => void;
  /** How long to wait for another PullSo process that is installing the same folder. */
  waitMs?: number;
}

/**
 * Installs the packages when any is missing or stale. Two Claude Code sessions can start
 * PullSo at once, so a lock in the temp folder lets only one of them install; the other waits
 * for it and then checks again.
 */
export async function ensurePackages(root: string, options: EnsureOptions = {}): Promise<'ready' | 'installed'> {
  const { install = npmCi, log = () => {}, waitMs = 240_000 } = options;
  if (!missingPackages(root).length) return 'ready';
  const lock = installLock(root);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    // A lock older than any install is left from a process that died: take it over.
    const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > STALE_LOCK_MS) rmSync(lock, { recursive: true, force: true });
    else if (Date.now() > deadline) throw new Error(`another PullSo process has been installing packages in ${root} for too long`);
    else await sleep(250);
  }
  try {
    const missing = missingPackages(root);
    if (!missing.length) return 'ready';
    log(`installing ${missing.length} npm packages in ${root} (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''})`);
    install(root);
    const still = missingPackages(root);
    if (still.length) throw new Error(`still missing after npm ci: ${still.slice(0, 5).join(', ')}`);
    return 'installed';
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
