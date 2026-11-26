import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export interface GitDiffInput {
  /** Folder that holds one bare repo per GitHub repo. */
  cacheDir: string;
  owner: string;
  repo: string;
  number: number;
  token?: string;
  baseSha: string;
  headSha: string;
  /** Known merge base (from the GitHub compare API); computed locally when missing. */
  mergeBaseSha?: string;
  log?: (message: string) => void;
}

export interface GitDiffResult {
  diff: string;
  mergeBaseSha: string;
}

const MAX_DIFF_BYTES = 2 * 1024 * 1024 * 1024;

function git(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
        maxBuffer: MAX_DIFF_BYTES,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`git ${args.slice(0, 2).join(' ')} failed: ${stderr.trim() || error.message}`));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

/** Passes the token as an HTTP header through git's environment config, never on the command line. */
function authEnv(token: string | undefined): NodeJS.ProcessEnv {
  if (!token) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

async function hasCommit(dir: string, sha: string): Promise<boolean> {
  try {
    await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: dir });
    return true;
  } catch {
    return false;
  }
}

/**
 * Plan B for PRs the GitHub API will not diff: a shallow fetch of only the two
 * commits that matter into a cached bare repo, then `git diff merge-base head`,
 * which is the same diff GitHub shows.
 */
export async function gitDiff(input: GitDiffInput): Promise<GitDiffResult> {
  const log = input.log ?? (() => {});
  const dir = join(input.cacheDir, 'git', input.owner, `${input.repo}.git`);
  const remote = `https://github.com/${input.owner}/${input.repo}.git`;
  const env = authEnv(input.token);

  if (!existsSync(join(dir, 'HEAD'))) {
    await mkdir(dir, { recursive: true });
    await git(['init', '--bare', '--quiet', dir]);
  }

  const fetch = async (refs: string[], extra: string[] = []) => {
    log(`git fetch ${extra.join(' ')} ${refs.map((r) => r.slice(0, 12)).join(' ')}`.trim());
    await git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', ...extra, remote, ...refs], { cwd: dir, env });
  };

  let mergeBaseSha = input.mergeBaseSha;
  if (mergeBaseSha) {
    const missing = [mergeBaseSha, input.headSha].filter((sha) => sha);
    const wanted: string[] = [];
    for (const sha of missing) if (!(await hasCommit(dir, sha))) wanted.push(sha);
    if (wanted.length > 0) {
      try {
        await fetch(wanted, ['--depth=1']);
      } catch (error) {
        // Some servers refuse to fetch by SHA; the PR head ref always exists on GitHub.
        log(`fetch by SHA failed (${(error as Error).message}); trying refs/pull/${input.number}/head`);
        await fetch([`+refs/pull/${input.number}/head:refs/pullso/pr-${input.number}`], ['--depth=50']);
        if (!(await hasCommit(dir, mergeBaseSha))) await fetch([mergeBaseSha], ['--depth=1']);
      }
    }
  } else {
    // No compare API: fetch some history of both sides and deepen until they meet.
    const refs = [input.baseSha, input.headSha];
    await fetch(refs, ['--depth=100']);
    for (let attempt = 0; attempt < 5 && !mergeBaseSha; attempt += 1) {
      try {
        mergeBaseSha = (await git(['merge-base', input.baseSha, input.headSha], { cwd: dir })).trim();
      } catch {
        if (attempt === 3) await fetch(refs, ['--unshallow']);
        else await fetch(refs, ['--deepen=400']);
      }
    }
    if (!mergeBaseSha) throw new Error('Could not find the merge base of the PR with local git.');
  }

  log(`git diff ${mergeBaseSha.slice(0, 12)} ${input.headSha.slice(0, 12)}`);
  const diff = await git(
    ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--find-renames', mergeBaseSha, input.headSha],
    { cwd: dir },
  );
  return { diff, mergeBaseSha };
}

/** A file's bytes at a commit in the cached bare repository (images), or undefined. */
export function gitShowBytes(cacheDir: string, owner: string, repo: string, sha: string, path: string, maxBytes: number): Promise<Uint8Array | undefined> {
  const dir = join(cacheDir, 'git', owner, `${repo}.git`);
  if (!existsSync(dir)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      'git',
      ['show', `${sha}:${path}`],
      { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: maxBytes, encoding: 'buffer' },
      (error, stdout) => resolve(error ? undefined : new Uint8Array(stdout)),
    );
  });
}

/** Reads a file at a commit from the cached bare repo, if git has it. */
export async function gitShow(cacheDir: string, owner: string, repo: string, sha: string, path: string): Promise<string | undefined> {
  const dir = join(cacheDir, 'git', owner, `${repo}.git`);
  if (!existsSync(dir)) return undefined;
  try {
    return await git(['show', `${sha}:${path}`], { cwd: dir });
  } catch {
    return undefined;
  }
}

/**
 * Many files at given commits from the cached bare repo, with one `git cat-file --batch`.
 * Missing, binary and bigger files are left out. Keys are "sha:path".
 */
export async function gitShowMany(cacheDir: string, owner: string, repo: string, wanted: ReadonlyArray<{ sha: string; path: string }>, maxChars: number): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const dir = join(cacheDir, 'git', owner, `${repo}.git`);
  // The batch protocol is one request per line, so a path with a line break cannot be asked for.
  const keys = [...new Set(wanted.filter((w) => !/[\r\n]/.test(w.path)).map((w) => `${w.sha}:${w.path}`))];
  if (!existsSync(dir) || !keys.length) return result;
  const output = await new Promise<Buffer | undefined>((resolve) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', () => resolve(undefined));
    child.on('close', (code) => resolve(code === 0 ? Buffer.concat(chunks) : undefined));
    child.stdin.end(`${keys.join('\n')}\n`);
  });
  if (!output) return result;
  let at = 0;
  for (const key of keys) {
    const end = output.indexOf(10, at);
    if (end < 0) break;
    const header = output.subarray(at, end).toString('utf8');
    at = end + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!match) continue;
    const size = Number(match[2]);
    const body = output.subarray(at, at + size);
    at += size + 1;
    if (match[1] !== 'blob' || body.includes(0)) continue;
    const text = body.toString('utf8');
    if (text.length <= maxChars) result.set(key, text);
  }
  return result;
}
