import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PrInfo, PrRef } from './types.ts';

const run = promisify(execFile);
const API = 'https://api.github.com';

export interface GitHubAuth {
  token?: string;
  /** Where the token came from, shown to the user ("GH_TOKEN", "gh auth token" or "none"). */
  source: string;
}

/**
 * Uses the same credentials as the GitHub CLI: GH_TOKEN or GITHUB_TOKEN when set,
 * otherwise `gh auth token`. Without a token only public repos work (60 requests/hour).
 */
export async function resolveGitHubAuth(env: NodeJS.ProcessEnv = process.env): Promise<GitHubAuth> {
  if (env.GH_TOKEN) return { token: env.GH_TOKEN, source: 'GH_TOKEN' };
  if (env.GITHUB_TOKEN) return { token: env.GITHUB_TOKEN, source: 'GITHUB_TOKEN' };
  try {
    const { stdout } = await run('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000 });
    const token = stdout.trim();
    if (token) return { token, source: 'gh auth token' };
  } catch {
    // gh is not installed or not logged in: fall through to anonymous access.
  }
  return { source: 'none' };
}

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export class GitHubClient {
  readonly auth: GitHubAuth;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: GitHubAuth, fetchImpl: typeof fetch = fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  private async request(path: string, accept = 'application/vnd.github+json'): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pullso',
    };
    if (this.auth.token) headers.Authorization = `Bearer ${this.auth.token}`;
    const response = await this.fetchImpl(`${API}${path}`, { headers });
    if (response.ok) return response;

    const body = await response.text().catch(() => '');
    let message = body;
    try {
      message = (JSON.parse(body) as { message?: string }).message ?? body;
    } catch {
      // not JSON
    }
    if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(response.headers.get('x-ratelimit-reset') ?? 0) * 1000;
      throw new GitHubError(403, `GitHub rate limit reached; it resets at ${new Date(reset).toISOString()}.`);
    }
    if (response.status === 404 || response.status === 401) {
      const hint =
        this.auth.source === 'none'
          ? ' No GitHub token found: run `gh auth login` (private repos need it).'
          : ` The token from ${this.auth.source} may not have access to this repo.`;
      throw new GitHubError(response.status, `GitHub ${response.status} for ${path}: ${message}.${hint}`);
    }
    throw new GitHubError(response.status, `GitHub ${response.status} for ${path}: ${message}`);
  }

  /** One GraphQL query. GitHub only answers GraphQL with a token. */
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    if (!this.auth.token) throw new GitHubError(401, 'GitHub GraphQL needs a token');
    const response = await this.fetchImpl(`${API}/graphql`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.auth.token}`, 'Content-Type': 'application/json', 'User-Agent': 'pullso' },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message?: string }>; message?: string };
    if (!response.ok) throw new GitHubError(response.status, `GitHub GraphQL ${response.status}: ${body.message ?? response.statusText}`);
    // Some fields may fail (a path that does not exist is null, not an error); data still holds the rest.
    if (!body.data) throw new GitHubError(500, `GitHub GraphQL: ${body.errors?.map((e) => e.message).join('; ') ?? 'no data'}`);
    return body.data;
  }

  /**
   * Text of many files at given commits, in a few GraphQL queries: first their sizes, then the
   * contents of those up to `maxChars`, in batches. Binary, missing and bigger files are left
   * out; a file GraphQL truncates is read with the contents API instead. Keys are "sha:path".
   */
  async getFileTexts(ref: PrRef, wanted: ReadonlyArray<{ sha: string; path: string }>, maxChars: number): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const keys = [...new Set(wanted.map((w) => `${w.sha}:${w.path}`))];
    type Blob = { byteSize?: number; isBinary?: boolean; text?: string | null; isTruncated?: boolean } | null;
    const ask = async (batch: string[], fields: string) => {
      const vars = batch.map((_, i) => `$e${i}: String!`).join(', ');
      const objects = batch.map((_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { ${fields} } }`).join('\n');
      const query = `query($owner: String!, $name: String!, ${vars}) { repository(owner: $owner, name: $name) { ${objects} } }`;
      const variables: Record<string, unknown> = { owner: ref.owner, name: ref.repo };
      batch.forEach((key, i) => (variables[`e${i}`] = key));
      const data = await this.graphql<{ repository: Record<string, Blob> | null }>(query, variables);
      return batch.map((_, i) => data.repository?.[`f${i}`] ?? null);
    };
    // Sizes first, so a big file is never downloaded only to be dropped.
    const fitting: Array<{ key: string; size: number }> = [];
    for (let i = 0; i < keys.length; i += 100) {
      const batch = keys.slice(i, i + 100);
      const blobs = await ask(batch, 'byteSize isBinary');
      blobs.forEach((blob, j) => {
        if (blob?.byteSize !== undefined && !blob.isBinary && blob.byteSize <= maxChars * 4) fitting.push({ key: batch[j]!, size: blob.byteSize });
      });
    }
    // Then contents, about 4 MB and at most 40 files per query.
    const batches: string[][] = [];
    let current: string[] = [];
    let bytes = 0;
    for (const { key, size } of fitting) {
      if (current.length && (current.length >= 40 || bytes + size > 4_000_000)) {
        batches.push(current);
        current = [];
        bytes = 0;
      }
      current.push(key);
      bytes += size;
    }
    if (current.length) batches.push(current);
    const truncated: string[] = [];
    for (const batch of batches) {
      const blobs = await ask(batch, 'text isTruncated');
      blobs.forEach((blob, j) => {
        if (blob?.isTruncated) truncated.push(batch[j]!);
        else if (typeof blob?.text === 'string' && blob.text.length <= maxChars) result.set(batch[j]!, blob.text);
      });
    }
    for (const key of truncated) {
      const at = key.indexOf(':');
      const text = await this.getFileText(ref, key.slice(at + 1), key.slice(0, at)).catch(() => undefined);
      if (text !== undefined && text.length <= maxChars) result.set(key, text);
    }
    return result;
  }

  async getPullRequest(ref: PrRef): Promise<PrInfo> {
    const response = await this.request(`/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`);
    const pr = (await response.json()) as GitHubPull;
    return {
      ...ref,
      url: pr.html_url,
      title: pr.title,
      body: pr.body ?? '',
      author: pr.user?.login ?? 'unknown',
      state: pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
      draft: Boolean(pr.draft),
      baseRef: pr.base.ref,
      baseSha: pr.base.sha,
      headRef: pr.head.ref,
      headSha: pr.head.sha,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changed_files,
      commits: pr.commits,
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
    };
  }

  /**
   * The whole PR as a unified diff. GitHub refuses big ones (HTTP 406 "too_large",
   * around 300 files or 20,000 lines); callers fall back to local git.
   */
  async getPullRequestDiff(ref: PrRef): Promise<string> {
    const response = await this.request(
      `/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`,
      'application/vnd.github.diff',
    );
    return response.text();
  }

  /** Merge base GitHub uses for the PR diff ("base...head"). */
  async getMergeBase(ref: PrRef, baseSha: string, headSha: string): Promise<string> {
    const response = await this.request(
      `/repos/${ref.owner}/${ref.repo}/compare/${baseSha}...${headSha}?per_page=1`,
    );
    const compare = (await response.json()) as { merge_base_commit?: { sha?: string } };
    const sha = compare.merge_base_commit?.sha;
    if (!sha) throw new GitHubError(500, 'GitHub compare returned no merge base');
    return sha;
  }

  /** A file's bytes at a commit (images), or undefined when it does not exist or is bigger than `maxBytes`. */
  async getFileBytes(ref: PrRef, path: string, sha: string, maxBytes: number): Promise<Uint8Array | undefined> {
    try {
      const response = await this.request(
        `/repos/${ref.owner}/${ref.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`,
        'application/vnd.github.raw+json',
      );
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes) return undefined;
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.length <= maxBytes ? bytes : undefined;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }

  /** Raw file contents at a commit, or undefined when the file does not exist. */
  async getFileText(ref: PrRef, path: string, sha: string): Promise<string | undefined> {
    try {
      const response = await this.request(
        `/repos/${ref.owner}/${ref.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`,
        'application/vnd.github.raw+json',
      );
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }
}

interface GitHubPull {
  html_url: string;
  title: string;
  body: string | null;
  user?: { login: string };
  state: 'open' | 'closed';
  merged_at: string | null;
  draft?: boolean;
  base: { ref: string; sha: string };
  head: { ref: string; sha: string };
  additions: number;
  deletions: number;
  changed_files: number;
  commits: number;
  created_at: string;
  updated_at: string;
}
