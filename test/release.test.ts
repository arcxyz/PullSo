import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
});
