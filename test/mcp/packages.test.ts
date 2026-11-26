import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensurePackages, installLock, missingPackages, olderNode } from '../../plugin/src/mcp/packages.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A plugin folder whose lockfile pins a@1.0.0, b@2.0.0 (nested under a) and an optional c. */
function plugin(): string {
  const root = mkdtempSync(join(tmpdir(), 'pullso-packages-'));
  dirs.push(root);
  const packages = {
    '': { name: 'p', dependencies: { a: '1.0.0' } },
    'node_modules/a': { version: '1.0.0' },
    'node_modules/a/node_modules/b': { version: '2.0.0' },
    'node_modules/c': { version: '3.0.0', optional: true },
  };
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  return root;
}

function put(root: string, path: string, version: string) {
  mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, path, 'package.json'), JSON.stringify({ version }));
}

/** Installs what the lockfile pins, as npm ci would. */
const fakeCi = (root: string) => {
  put(root, 'node_modules/a', '1.0.0');
  put(root, 'node_modules/a/node_modules/b', '2.0.0');
};

describe('plugin packages', () => {
  it('names the Node.js version the plugin needs when the running one is older', () => {
    const root = plugin();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ engines: { node: '>=26.13.0' } }));
    expect(olderNode(root, '24.11.1')).toBe('26.13.0');
    expect(olderNode(root, '26.12.9')).toBe('26.13.0');
    expect(olderNode(root, '26.13.0')).toBeUndefined();
    expect(olderNode(root, '26.13.1')).toBeUndefined();
    expect(olderNode(root, '27.0.0')).toBeUndefined();
    // The real plugin asks for the Node.js these tests run on, or an older one.
    expect(olderNode(new URL('../../plugin/', import.meta.url).pathname)).toBeUndefined();
  });

  it('lists packages that are missing or at another version, and skips optional ones', () => {
    const root = plugin();
    expect(missingPackages(root)).toEqual(['a', 'b']);
    put(root, 'node_modules/a', '0.9.0');
    put(root, 'node_modules/a/node_modules/b', '2.0.0');
    expect(missingPackages(root)).toEqual(['a']);
    put(root, 'node_modules/a', '1.0.0');
    expect(missingPackages(root)).toEqual([]);
  });

  it('installs only when something is missing', async () => {
    const root = plugin();
    let runs = 0;
    const install = (dir: string) => {
      runs += 1;
      fakeCi(dir);
    };
    expect(await ensurePackages(root, { install })).toBe('installed');
    expect(await ensurePackages(root, { install })).toBe('ready');
    expect(runs).toBe(1);
  });

  it('waits for another PullSo process that is installing, instead of installing again', async () => {
    const root = plugin();
    const lock = installLock(root);
    mkdirSync(lock);
    setTimeout(() => {
      fakeCi(root);
      rmSync(lock, { recursive: true });
    }, 300);
    let runs = 0;
    expect(await ensurePackages(root, { install: () => (runs += 1) })).toBe('ready');
    expect(runs).toBe(0);
  });

  it('fails clearly when the install does not provide every package', async () => {
    const root = plugin();
    await expect(ensurePackages(root, { install: () => {} })).rejects.toThrow('still missing after npm ci: a, b');
  });
});
