import type { PrRef } from './types.ts';

const URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const SHORT_RE = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

/**
 * Accepts "https://github.com/owner/repo/pull/123" (with or without a trailing
 * "/files", query or hash) and the short form "owner/repo#123".
 */
export function parsePrRef(input: string): PrRef {
  const text = input.trim().replace(/^<|>$/g, '');
  const match = URL_RE.exec(text) ?? SHORT_RE.exec(text);
  if (!match) {
    throw new Error(
      `Not a GitHub pull request: "${input}". Use https://github.com/owner/repo/pull/123 or owner/repo#123.`,
    );
  }
  const [, owner, repo, number] = match as unknown as [string, string, string, string];
  return { owner, repo: repo.replace(/\.git$/, ''), number: Number(number) };
}

export function prKey(ref: PrRef): string {
  return `${ref.owner}/${ref.repo}/${ref.number}`;
}

export function tourId(ref: PrRef, headSha: string): string {
  return `${prKey(ref)}/${headSha.slice(0, 12)}`;
}

export function parseTourId(id: string): PrRef & { sha: string } {
  const parts = id.split('/');
  if (parts.length !== 4 || !/^\d+$/.test(parts[2] ?? '') || !/^[0-9a-f]{7,40}$/.test(parts[3] ?? '')) {
    throw new Error(`Not a tour id: "${id}". Expected owner/repo/number/sha.`);
  }
  const [owner, repo, number, sha] = parts as [string, string, string, string];
  return { owner, repo, number: Number(number), sha };
}
