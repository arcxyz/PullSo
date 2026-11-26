// Lockfiles read into packages, and two versions compared: each package manager's format,
// what counts as direct, risky or a new major version, and a lockfile whose base comes from
// its head and the diff.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { TourService } from '../../plugin/src/core/service.ts';
import { compareLockfiles, compareVersions, dependencyReports, describeDependencies, lockfileManager, pnpmKey, readLockfile } from '../../plugin/src/core/dependencies.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

const versions = (path: string, text: string) => Object.fromEntries([...readLockfile(path, text)].map(([name, p]) => [name, [...p.versions].join(',')]));
const pick = (path: string, text: string, name: string) => readLockfile(path, text).get(name);

const npm = (packages: Record<string, Record<string, unknown>>) => JSON.stringify({ name: 'shop', lockfileVersion: 3, packages });
const registry = (name: string, version: string) => `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`;

describe('npm', () => {
  const lock = npm({
    '': { name: 'shop', dependencies: { 'left-pad': '^1.3.0', fork: 'github:acme/fork' }, devDependencies: { vitest: '^2.0.0' } },
    'packages/web': { name: 'web', dependencies: { react: '^19.0.0' } },
    'node_modules/web': { resolved: 'packages/web', link: true },
    'node_modules/left-pad': { version: '1.3.0', resolved: registry('left-pad', '1.3.0') },
    'node_modules/fork': { version: '2.0.0', resolved: 'git+ssh://git@github.com/acme/fork.git#4f2c1e9' },
    'node_modules/react': { version: '19.0.0', resolved: registry('react', '19.0.0') },
    'node_modules/vitest': { version: '2.1.0', resolved: registry('vitest', '2.1.0'), dev: true },
    'node_modules/esbuild': { version: '0.24.0', resolved: registry('esbuild', '0.24.0'), dev: true, hasInstallScript: true },
    'node_modules/vitest/node_modules/esbuild': { version: '0.21.5', resolved: registry('esbuild', '0.21.5'), dev: true, hasInstallScript: true },
    'node_modules/@scope/tool': { version: '1.0.0', resolved: 'https://example.com/tool-1.0.0.tgz' },
  });

  it('reads every copy of a package, and what the project and its workspaces list as direct', () => {
    expect(versions('package-lock.json', lock)).toEqual({
      'left-pad': '1.3.0',
      fork: '2.0.0',
      react: '19.0.0',
      vitest: '2.1.0',
      esbuild: '0.24.0,0.21.5',
      '@scope/tool': '1.0.0',
    });
    expect(pick('package-lock.json', lock, 'react')).toMatchObject({ direct: true });
    expect(pick('package-lock.json', lock, 'vitest')).toMatchObject({ direct: true, dev: true });
    expect(pick('package-lock.json', lock, 'esbuild')).toMatchObject({ dev: true, installScript: true });
    expect(pick('package-lock.json', lock, 'esbuild')?.direct).toBeUndefined();
  });

  it('notes packages from outside the registry', () => {
    expect(pick('package-lock.json', lock, 'fork')?.source).toBe('git+ssh://git@github.com/acme/fork.git#4f2c1e9');
    expect(pick('package-lock.json', lock, '@scope/tool')?.source).toBe('https://example.com/tool-1.0.0.tgz');
    expect(pick('package-lock.json', lock, 'left-pad')?.source).toBeUndefined();
  });

  it('reads lockfile version 1, nested dependencies included', () => {
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: {
        'left-pad': { version: '1.3.0', resolved: registry('left-pad', '1.3.0') },
        fork: { version: 'github:acme/fork#4f2c1e9', from: 'github:acme/fork' },
        jest: { version: '29.0.0', dev: true, dependencies: { chalk: { version: '4.1.2', dev: true } } },
      },
    });
    expect(versions('npm-shrinkwrap.json', v1)).toEqual({ 'left-pad': '1.3.0', fork: 'github:acme/fork#4f2c1e9', jest: '29.0.0', chalk: '4.1.2' });
    expect(pick('npm-shrinkwrap.json', v1, 'fork')?.source).toBe('github:acme/fork#4f2c1e9');
  });
});

describe('pnpm', () => {
  it('reads version 9: importers give the direct dependencies, packages the versions', () => {
    const lock = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      react:
        specifier: ^18.2.0
        version: 18.2.0
    devDependencies:
      '@types/react':
        specifier: ^18.0.0
        version: 18.3.3

  packages/web:
    dependencies:
      fork:
        specifier: github:acme/fork
        version: https://codeload.github.com/acme/fork/tar.gz/4f2c1e9

packages:

  '@types/react@18.3.3':
    resolution: {integrity: sha512-abc}

  fork@https://codeload.github.com/acme/fork/tar.gz/4f2c1e9:
    resolution: {tarball: https://codeload.github.com/acme/fork/tar.gz/4f2c1e9}
    version: 2.0.0

  js-tokens@4.0.0:
    resolution: {integrity: sha512-def}

  react@18.2.0:
    resolution: {integrity: sha512-ghi}
    engines: {node: '>=0.10.0'}

snapshots:

  react@18.2.0:
    dependencies:
      js-tokens: 4.0.0
`;
    expect(versions('pnpm-lock.yaml', lock)).toEqual({
      '@types/react': '18.3.3',
      fork: 'https://codeload.github.com/acme/fork/tar.gz/4f2c1e9',
      'js-tokens': '4.0.0',
      react: '18.2.0',
    });
    expect(pick('pnpm-lock.yaml', lock, 'react')?.direct).toBe(true);
    expect(pick('pnpm-lock.yaml', lock, '@types/react')?.direct).toBe(true);
    expect(pick('pnpm-lock.yaml', lock, 'fork')).toMatchObject({ direct: true, source: 'https://codeload.github.com/acme/fork/tar.gz/4f2c1e9' });
    expect(pick('pnpm-lock.yaml', lock, 'js-tokens')?.direct).toBeUndefined();
  });

  it('reads the package keys of versions 5 and 6, peers and scopes included', () => {
    expect(pnpmKey('/react/18.2.0')).toEqual({ name: 'react', version: '18.2.0' });
    expect(pnpmKey('/@vitejs/plugin-react/4.3.1_vite@5.3.1')).toEqual({ name: '@vitejs/plugin-react', version: '4.3.1' });
    expect(pnpmKey('/@babel/core@7.24.0')).toEqual({ name: '@babel/core', version: '7.24.0' });
    expect(pnpmKey("'/@vitejs/plugin-react@4.3.1(vite@5.3.1)'")).toEqual({ name: '@vitejs/plugin-react', version: '4.3.1' });
    expect(pnpmKey('link:../shared')).toBeUndefined();
  });

  it('notes packages that run a build when installed (pnpm 8 and older)', () => {
    const lock = `lockfileVersion: '6.0'

dependencies:
  esbuild:
    specifier: ^0.21.0
    version: 0.21.5

packages:

  /esbuild@0.21.5:
    resolution: {integrity: sha512-abc}
    requiresBuild: true
    dev: false
`;
    expect(pick('pnpm-lock.yaml', lock, 'esbuild')).toMatchObject({ direct: true, installScript: true });
  });
});

describe('yarn', () => {
  it('reads yarn 1, with several descriptors on one entry', () => {
    const lock = `# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.
# yarn lockfile v1


"@babel/code-frame@^7.0.0", "@babel/code-frame@^7.10.4":
  version "7.12.13"
  resolved "https://registry.yarnpkg.com/@babel/code-frame/-/code-frame-7.12.13.tgz#dcfc826b"
  integrity sha512-abc
  dependencies:
    "@babel/highlight" "^7.12.13"

fork@github:acme/fork:
  version "2.0.0"
  resolved "https://codeload.github.com/acme/fork/tar.gz/4f2c1e9"

left-pad@^1.0.0:
  version "1.3.0"
  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#5b8a3a7"
`;
    expect(versions('yarn.lock', lock)).toEqual({ '@babel/code-frame': '7.12.13', fork: '2.0.0', 'left-pad': '1.3.0' });
    expect(pick('yarn.lock', lock, 'fork')?.source).toBe('https://codeload.github.com/acme/fork/tar.gz/4f2c1e9');
    expect(pick('yarn.lock', lock, 'left-pad')?.source).toBeUndefined();
  });

  it('reads yarn 2 and later: the workspace entry lists the direct dependencies', () => {
    const lock = `__metadata:
  version: 8
  cacheKey: 10c0

"fork@https://github.com/acme/fork.git#commit=4f2c1e9":
  version: 2.0.0
  resolution: "fork@https://github.com/acme/fork.git#commit=4f2c1e9"
  languageName: node
  linkType: hard

"left-pad@npm:^1.0.0, left-pad@npm:^1.3.0":
  version: 1.3.0
  resolution: "left-pad@npm:1.3.0"
  checksum: 10c0/abc
  languageName: node
  linkType: hard

"shop@workspace:.":
  version: 0.0.0-use.local
  resolution: "shop@workspace:."
  dependencies:
    fork: "https://github.com/acme/fork.git"
    left-pad: "npm:^1.3.0"
  languageName: unknown
  linkType: soft
`;
    expect(versions('yarn.lock', lock)).toEqual({ fork: '2.0.0', 'left-pad': '1.3.0' });
    expect(pick('yarn.lock', lock, 'left-pad')).toMatchObject({ direct: true });
    expect(pick('yarn.lock', lock, 'left-pad')?.source).toBeUndefined();
    expect(pick('yarn.lock', lock, 'fork')).toMatchObject({ direct: true, source: 'fork@https://github.com/acme/fork.git#commit=4f2c1e9' });
  });
});

describe('bun, cargo, uv, poetry, go, composer and bundler', () => {
  it('reads bun.lock, trailing commas and all', () => {
    const lock = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "shop",
      "dependencies": {
        "left-pad": "^1.3.0",
      },
    },
  },
  "packages": {
    "@types/node": ["@types/node@22.0.0", "", {}, "sha512-abc"],
    "fork": ["fork@github:acme/fork#4f2c1e9", {}, "acme-fork-4f2c1e9"],
    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-def"],
  }
}`;
    expect(versions('bun.lock', lock)).toEqual({ '@types/node': '22.0.0', fork: 'github:acme/fork#4f2c1e9', 'left-pad': '1.3.0' });
    expect(pick('bun.lock', lock, 'left-pad')?.direct).toBe(true);
    expect(pick('bun.lock', lock, 'fork')?.source).toBe('github:acme/fork#4f2c1e9');
  });

  it('reads Cargo.lock: crates of the workspace itself are not packages, their dependencies are direct', () => {
    const lock = `# This file is automatically @generated by Cargo.
version = 3

[[package]]
name = "anyhow"
version = "1.0.86"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc"

[[package]]
name = "mylib"
version = "0.2.0"
source = "git+https://github.com/acme/mylib?branch=main#4f2c1e9"

[[package]]
name = "shop"
version = "0.1.0"
dependencies = [
 "anyhow",
 "mylib",
]
`;
    expect(versions('Cargo.lock', lock)).toEqual({ anyhow: '1.0.86', mylib: '0.2.0' });
    expect(pick('Cargo.lock', lock, 'anyhow')).toMatchObject({ direct: true });
    expect(pick('Cargo.lock', lock, 'mylib')?.source).toBe('git+https://github.com/acme/mylib?branch=main#4f2c1e9');
  });

  it('reads uv.lock: the editable project lists its dependencies, development ones too', () => {
    const lock = `version = 1
requires-python = ">=3.12"

[[package]]
name = "httpx"
version = "0.27.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "anyio" },
]

[[package]]
name = "anyio"
version = "4.4.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "pytest"
version = "8.2.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "shop"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "httpx" },
]

[package.dev-dependencies]
dev = [
    { name = "pytest" },
]

[[package]]
name = "tool"
version = "1.0.0"
source = { git = "https://github.com/acme/tool?rev=v1#4f2c1e9" }
`;
    expect(versions('uv.lock', lock)).toEqual({ httpx: '0.27.0', anyio: '4.4.0', pytest: '8.2.0', tool: '1.0.0' });
    expect(pick('uv.lock', lock, 'httpx')?.direct).toBe(true);
    expect(pick('uv.lock', lock, 'pytest')?.direct).toBe(true);
    expect(pick('uv.lock', lock, 'anyio')?.direct).toBeUndefined();
    expect(pick('uv.lock', lock, 'tool')?.source).toBe('https://github.com/acme/tool?rev=v1#4f2c1e9');
  });

  it('reads poetry.lock, with the source in its own table', () => {
    const lock = `[[package]]
name = "requests"
version = "2.31.0"
description = "Python HTTP for Humans."
optional = false
python-versions = ">=3.7"
files = [
    {file = "requests-2.31.0-py3-none-any.whl", hash = "sha256:abc"},
]

[package.dependencies]
certifi = ">=2017.4.17"

[[package]]
name = "tool"
version = "1.0.0"
description = ""
optional = false
python-versions = "*"
files = []

[package.source]
type = "git"
url = "https://github.com/acme/tool.git"
reference = "main"
resolved_reference = "4f2c1e9"

[metadata]
lock-version = "2.0"
`;
    expect(versions('poetry.lock', lock)).toEqual({ requests: '2.31.0', tool: '1.0.0' });
    expect(pick('poetry.lock', lock, 'tool')?.source).toBe('https://github.com/acme/tool.git');
    expect(pick('poetry.lock', lock, 'requests')?.source).toBeUndefined();
  });

  it('reads go.sum, composer.lock and Gemfile.lock', () => {
    const sum = `github.com/pkg/errors v0.9.1 h1:abc=
github.com/pkg/errors v0.9.1/go.mod h1:def=
golang.org/x/net v0.20.0/go.mod h1:ghi=
golang.org/x/net v0.25.0 h1:jkl=
golang.org/x/net v0.25.0/go.mod h1:mno=
`;
    expect(versions('go.sum', sum)).toEqual({ 'github.com/pkg/errors': 'v0.9.1', 'golang.org/x/net': 'v0.20.0,v0.25.0' });

    const composer = JSON.stringify({ packages: [{ name: 'monolog/monolog', version: '3.6.0' }], 'packages-dev': [{ name: 'phpunit/phpunit', version: '11.1.0' }] });
    expect(versions('composer.lock', composer)).toEqual({ 'monolog/monolog': '3.6.0', 'phpunit/phpunit': '11.1.0' });
    expect(pick('composer.lock', composer, 'phpunit/phpunit')?.dev).toBe(true);

    const gems = `GIT
  remote: https://github.com/acme/mygem.git
  revision: 4f2c1e9
  specs:
    mygem (0.1.0)

GEM
  remote: https://rubygems.org/
  specs:
    nokogiri (1.16.2-x86_64-linux)
      racc (~> 1.4)
    racc (1.8.0)
    rack (3.0.9)

PLATFORMS
  x86_64-linux

DEPENDENCIES
  mygem!
  nokogiri (~> 1.16)

BUNDLED WITH
   2.5.6
`;
    expect(versions('Gemfile.lock', gems)).toEqual({ mygem: '0.1.0', nokogiri: '1.16.2-x86_64-linux', racc: '1.8.0', rack: '3.0.9' });
    expect(pick('Gemfile.lock', gems, 'mygem')).toMatchObject({ direct: true, source: 'https://github.com/acme/mygem.git' });
    expect(pick('Gemfile.lock', gems, 'nokogiri')?.direct).toBe(true);
    expect(pick('Gemfile.lock', gems, 'racc')?.direct).toBeUndefined();
  });

  it('knows which files it reads', () => {
    expect(lockfileManager('web/package-lock.json')).toBe('npm');
    expect(lockfileManager('uv.lock')).toBe('uv');
    expect(lockfileManager('poetry.lock')).toBe('poetry');
    expect(lockfileManager('bun.lockb')).toBeUndefined();
    expect(lockfileManager('Pipfile.lock')).toBeUndefined();
  });
});

describe('compareLockfiles', () => {
  it('orders versions number by number, pre-releases before their release', () => {
    expect(compareVersions('1.10.0', '1.9.2')).toBe(1);
    expect(compareVersions('v0.25.0', 'v0.20.0')).toBe(1);
    expect(compareVersions('2.0.0-rc.1', '2.0.0')).toBe(-1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('finds added, removed, upgraded and downgraded packages, risky and direct ones first', () => {
    const base = npm({
      '': { dependencies: { 'left-pad': '^1.0.0', lodash: '^4.0.0', zod: '^3.0.0' } },
      'node_modules/left-pad': { version: '1.0.0' },
      'node_modules/lodash': { version: '4.17.20' },
      'node_modules/zod': { version: '3.23.0' },
      'node_modules/tinypool': { version: '0.8.4' },
      'node_modules/ms': { version: '2.1.3' },
    });
    const head = npm({
      '': { dependencies: { 'left-pad': '^1.3.0', zod: '^4.0.0', fork: 'github:acme/fork' } },
      'node_modules/left-pad': { version: '1.3.0' },
      'node_modules/zod': { version: '4.1.0' },
      'node_modules/tinypool': { version: '1.0.1' },
      'node_modules/ms': { version: '2.1.2' },
      'node_modules/fork': { version: '2.0.0', resolved: 'git+https://github.com/acme/fork.git#4f2c1e9', hasInstallScript: true },
    });
    const changes = compareLockfiles('package-lock.json', base, head);
    expect(changes.map((c) => `${c.name} ${c.kind}${c.major ? ' major' : ''}`)).toEqual([
      'fork added',
      'zod upgraded major',
      'left-pad upgraded',
      'lodash removed',
      'tinypool upgraded major',
      'ms downgraded',
    ]);
    expect(changes[0]).toMatchObject({ direct: true, installScript: true, source: 'git+https://github.com/acme/fork.git#4f2c1e9', to: ['2.0.0'] });
  });

  it('reports a package that starts running an install script without changing version', () => {
    const base = npm({ 'node_modules/sharp': { version: '0.33.5' } });
    const head = npm({ 'node_modules/sharp': { version: '0.33.5', hasInstallScript: true } });
    expect(compareLockfiles('package-lock.json', base, head)).toEqual([{ name: 'sharp', kind: 'changed', from: ['0.33.5'], to: ['0.33.5'], installScript: true }]);
  });

  it('ignores old versions that go.sum keeps next to the new one', () => {
    const base = 'golang.org/x/net v0.20.0 h1:a=\n';
    const head = 'golang.org/x/net v0.20.0 h1:a=\ngolang.org/x/net v0.18.0/go.mod h1:b=\n';
    expect(compareLockfiles('go.sum', base, head)).toEqual([]);
    expect(compareLockfiles('go.sum', base, `${head}golang.org/x/net v0.25.0 h1:c=\n`)).toMatchObject([{ name: 'golang.org/x/net', kind: 'upgraded' }]);
  });

  it('describes a report for the narrator in a few lines', () => {
    const lines = describeDependencies({
      fileId: 'F1',
      path: 'package-lock.json',
      manager: 'npm',
      changes: [{ name: 'fork', kind: 'added', from: [], to: ['2.0.0'], direct: true, installScript: true, source: 'github:acme/fork' }],
    });
    expect(lines.join('\n')).toBe(
      '- package-lock.json (npm): 1 added, 0 removed, 0 upgraded (0 to a new major), 0 downgraded, 1 direct\n  - fork 2.0.0 (added, direct, runs an install script, from github:acme/fork)',
    );
  });
});

describe('dependencyReports', () => {
  const lock = (version: string) => `${npm({ '': { dependencies: { 'left-pad': '^1.0.0' } }, 'node_modules/left-pad': { version } })}\n`;
  const prepared = buildTour({ pr: fakePr(), diff: diffOf({ 'package-lock.json': lock('1.0.0') }, { 'package-lock.json': lock('1.3.0') }), source: 'api' });

  it('rebuilds the base from the head and the diff, so only the head is read', () => {
    const [report] = dependencyReports(prepared.tour, prepared.lines, new Map([['package-lock.json', lock('1.3.0')]]));
    expect(report).toMatchObject({ path: 'package-lock.json', manager: 'npm', changes: [{ name: 'left-pad', kind: 'upgraded', from: ['1.0.0'], to: ['1.3.0'], direct: true }] });
  });

  it('says so when the head does not fit the diff and no base was read', () => {
    const [report] = dependencyReports(prepared.tour, prepared.lines, new Map([['package-lock.json', lock('2.0.0')]]));
    expect(report).toMatchObject({ changes: [], error: 'the file could not be read' });
    const [read] = dependencyReports(prepared.tour, prepared.lines, new Map([['package-lock.json', lock('2.0.0')]]), new Map([['package-lock.json', lock('1.0.0')]]));
    expect(read?.changes).toMatchObject([{ name: 'left-pad', kind: 'upgraded', major: true }]);
  });
});

describe('TourService', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const lock = (version: string) => `${npm({ '': { dependencies: { 'left-pad': '^1.0.0' } }, 'node_modules/left-pad': { version } })}\n`;

  /** A service whose GitHub answers with `files` at the head and `bases` at the merge base. */
  function service(head: Record<string, string>, bases: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'pullso-deps-'));
    dirs.push(dir);
    const pr = fakePr({ changedFiles: 2, additions: 4, deletions: 2 });
    const diff = diffOf({ 'package-lock.json': lock('1.0.0'), 'docs/logo.svg': '<svg/>\n' }, { 'package-lock.json': lock('1.3.0'), 'docs/logo.svg': '<svg></svg>\n' });
    const asked: string[] = [];
    const client = {
      auth: { source: 'test' },
      getPullRequest: async () => pr,
      getPullRequestDiff: async () => diff,
      getFileText: async (_ref: unknown, path: string, sha: string) => {
        asked.push(`${path}@${sha.slice(0, 1)}`);
        return sha === pr.headSha ? head[path] : bases[path];
      },
      getFileBytes: async (_ref: unknown, path: string, sha: string) => {
        asked.push(`bytes ${path}@${sha.slice(0, 1)}`);
        return new TextEncoder().encode(sha);
      },
      getMergeBase: async () => {
        asked.push('merge base');
        return 'c'.repeat(40);
      },
    } as unknown as GitHubClient;
    return { svc: new TourService({ cacheDir: dir, client }), asked };
  }

  it('compares the lockfiles at prepare, reading only their head', async () => {
    const { svc, asked } = service({ 'package-lock.json': lock('1.3.0') });
    const { tour } = await svc.prepare('acme/shop#7');
    expect(asked.filter((p) => !p.startsWith('.gitattributes'))).toEqual(['package-lock.json@b']);
    expect(tour.dependencies).toMatchObject([{ path: 'package-lock.json', changes: [{ name: 'left-pad', kind: 'upgraded' }] }]);
    svc.store.close();
  });

  it('reads the base at the merge base when the head does not fit the diff', async () => {
    const { svc, asked } = service({ 'package-lock.json': lock('9.9.9') }, { 'package-lock.json': lock('1.0.0') });
    const { tour } = await svc.prepare('acme/shop#7');
    expect(asked.filter((p) => !p.startsWith('.gitattributes'))).toEqual(['package-lock.json@b', 'merge base', 'package-lock.json@c']);
    expect(tour.dependencies?.[0]?.changes).toMatchObject([{ name: 'left-pad', from: ['1.0.0'], to: ['9.9.9'], major: true }]);
    svc.store.close();
  });

  it('reads images at the merge base or the head, once', async () => {
    const { svc, asked } = service({ 'package-lock.json': lock('1.3.0') });
    const { tour } = await svc.prepare('acme/shop#7');
    asked.length = 0;
    const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes).slice(0, 1);
    expect(decode(await svc.fileBytes(tour, 'base', 'docs/logo.svg'))).toBe('c');
    expect(decode(await svc.fileBytes(tour, 'head', 'docs/logo.svg'))).toBe('b');
    expect(decode(await svc.fileBytes(tour, 'base', 'docs/logo.svg'))).toBe('c');
    expect(asked).toEqual(['merge base', 'bytes docs/logo.svg@c', 'bytes docs/logo.svg@b']);
    svc.store.close();
  });
});
