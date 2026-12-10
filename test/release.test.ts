import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fragmentProblems, readFragments, release } from '../scripts/changelog.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('release', () => {
  it('keeps one version in the plugin manifest, its package files and the changelog', () => {
    const { version } = JSON.parse(read('../plugin/.claude-plugin/plugin.json')) as { version: string };
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect((JSON.parse(read('../plugin/package.json')) as { version: string }).version).toBe(version);
    const lock = JSON.parse(read('../plugin/package-lock.json')) as { version: string; packages: Record<string, { version?: string }> };
    expect([lock.version, lock.packages['']?.version]).toEqual([version, version]);
    expect(read('../CHANGELOG.md')).toMatch(new RegExp(`^## ${version.replaceAll('.', '\\.')} `, 'm'));
  });

  it('lets Claude Code take the version from plugin.json alone', () => {
    // A version in the marketplace entry too would be ignored without a warning.
    const marketplace = JSON.parse(read('../.claude-plugin/marketplace.json')) as { plugins: Record<string, unknown>[] };
    for (const plugin of marketplace.plugins) expect(plugin).not.toHaveProperty('version');
  });

  it('keeps the notes of the next release in changelog.d, as one-line list items', () => {
    expect(readFragments(fileURLToPath(new URL('..', import.meta.url))).problems).toEqual([]);
    expect(read('../CHANGELOG.md')).not.toMatch(/^## Unreleased/im);
  });

  it('says what is wrong with a fragment', () => {
    expect(fragmentProblems('drizzle-migrations.md', '- One change.\n- Another one.\n')).toEqual([]);
    expect(fragmentProblems('Drizzle_Migrations.md', '- One change.')).toEqual([expect.stringContaining('lowercase words')]);
    expect(fragmentProblems('empty.md', '\n')).toEqual([expect.stringContaining('empty')]);
    expect(fragmentProblems('wrapped.md', '- A long change\n  that wraps.\n## Fixes\n')).toHaveLength(2);
  });

  it('moves the fragments into a new section of CHANGELOG.md, in the order they were committed', () => {
    const root = mkdtempSync(join(tmpdir(), 'pullso-changelog-'));
    const git = (args: string[], date = '2026-12-01T10:00:00Z') =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
        cwd: root,
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
    git(['init', '-q']);
    mkdirSync(join(root, 'changelog.d'));
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\nWhat changes.\n\n## 0.2.0 (2026-11-27)\n\n- Old.\n');
    writeFileSync(join(root, 'changelog.d', 'README.md'), '# Changelog fragments\n');
    const tourFormat = '- Tours made by an earlier version are built again.';
    writeFileSync(join(root, 'changelog.d', 'zebra.md'), `- Zebra.\n${tourFormat}\n`);
    git(['add', '.']);
    git(['commit', '-q', '-m', 'Zebra'], '2026-12-01T10:00:00Z');
    writeFileSync(join(root, 'changelog.d', 'apple.md'), `- Apple.\n${tourFormat}\n`);
    git(['add', '.']);
    git(['commit', '-q', '-m', 'Apple'], '2026-12-02T10:00:00Z');
    writeFileSync(join(root, 'changelog.d', 'mango.md'), '- Mango, not committed yet.\n');

    expect(release(root, '0.3.0', '2026-12-11')).toBe(`- Zebra.\n${tourFormat}\n- Apple.\n- Mango, not committed yet.`);
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toBe(
      `# Changelog\n\nWhat changes.\n\n## 0.3.0 (2026-12-11)\n\n- Zebra.\n${tourFormat}\n- Apple.\n- Mango, not committed yet.\n\n## 0.2.0 (2026-11-27)\n\n- Old.\n`,
    );
    expect(readdirSync(join(root, 'changelog.d'))).toEqual(['README.md']);
    expect(() => release(root, '0.3.1', '2026-12-11')).toThrow(/nothing/);
    expect(() => release(root, 'next', '2026-12-11')).toThrow(/not a version/);
  });
});
