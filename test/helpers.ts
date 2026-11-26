import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PrInfo } from '../plugin/src/core/types.ts';

/** Builds a real `git diff` between two trees described as { path: contents } (null deletes). */
export function diffOf(base: Record<string, string | Uint8Array>, head: Record<string, string | Uint8Array | null>): string {
  const dir = mkdtempSync(join(tmpdir(), 'pullso-test-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', ...args], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '--quiet');
    const write = (files: Record<string, string | Uint8Array | null>) => {
      for (const [path, contents] of Object.entries(files)) {
        const full = join(dir, path);
        if (contents === null) rmSync(full, { force: true });
        else {
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, contents);
        }
      }
    };
    write(base);
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', 'base');
    write(head);
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', 'head');
    return git('diff', '--no-color', '--find-renames', 'HEAD~1', 'HEAD');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function fakePr(overrides: Partial<PrInfo> = {}): PrInfo {
  return {
    owner: 'acme',
    repo: 'shop',
    number: 7,
    url: 'https://github.com/acme/shop/pull/7',
    title: 'Test PR',
    body: '',
    author: 'someone',
    state: 'open',
    draft: false,
    baseRef: 'main',
    baseSha: 'a'.repeat(40),
    headRef: 'feature',
    headSha: 'b'.repeat(40),
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    commits: 1,
    createdAt: '2026-11-25T00:00:00Z',
    updatedAt: '2026-11-25T00:00:00Z',
    ...overrides,
  };
}

/** n lines of distinct, realistic-looking code. */
export function codeLines(prefix: string, n: number): string {
  return Array.from({ length: n }, (_, i) => `export function ${prefix}${i}(value: number) { return value * ${i} + ${prefix.length}; }`).join('\n') + '\n';
}
