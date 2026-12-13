import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GitHubClient } from '../../plugin/src/core/github.ts';
import { TourService } from '../../plugin/src/core/service.ts';
import { capabilitiesOf, capabilityKind, capabilityReports, compareCapabilities, describeCapabilities } from '../../plugin/src/core/capabilities.ts';
import { syntaxEngine, type SyntaxEngine } from '../../plugin/src/core/syntax/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { CapabilityKind } from '../../plugin/src/core/types.ts';
import { parseYaml } from '../../plugin/src/core/yaml.ts';
import { ciTour } from '../fixtures/ci-tour.ts';
import { diffOf, fakePr } from '../helpers.ts';

let engine: SyntaxEngine;
beforeAll(async () => {
  engine = await syntaxEngine(['yaml']);
});

const compare = (kind: CapabilityKind, path: string, before: string, after: string) =>
  compareCapabilities(capabilitiesOf(engine, kind, path, before) ?? [], capabilitiesOf(engine, kind, path, after) ?? []);

describe('parseYaml', () => {
  it('reads mappings, lists, quoted and block scalars, anchors and merge keys, and keeps scalars as text', () => {
    const doc = parseYaml(engine, 'on: [push]\nbase: &b\n  x: 1\nmerged:\n  <<: *b\n  y: "a\\nb"\nrun: |\n  one\n  two\nfold: >\n  one\n  two\nempty:\n');
    expect(doc).toEqual({ on: ['push'], base: { x: '1' }, merged: { x: '1', y: 'a\nb' }, run: 'one\ntwo', fold: 'one two', empty: null });
  });

  it('gives up on text that is not valid YAML', () => {
    expect(parseYaml(engine, 'a: [\n')).toBeUndefined();
  });
});

describe('capabilityKind', () => {
  it('knows workflows, actions, Claude Code settings, MCP, plugins, hooks, skills and subagents', () => {
    expect(capabilityKind('.github/workflows/ci.yml')).toBe('workflow');
    expect(capabilityKind('.github/actions/setup/action.yaml')).toBe('action');
    expect(capabilityKind('.claude/settings.local.json')).toBe('agent-settings');
    expect(capabilityKind('.vscode/mcp.json')).toBe('mcp');
    expect(capabilityKind('plugin/.claude-plugin/plugin.json')).toBe('plugin');
    expect(capabilityKind('plugin/hooks/hooks.json')).toBe('hooks');
    expect(capabilityKind('.claude/skills/x/SKILL.md')).toBe('agent-tools');
    expect(capabilityKind('plugin/agents/narrator.md')).toBe('agent-tools');
    expect(capabilityKind('.github/dependabot.yml')).toBeUndefined();
  });
});

describe('workflows', () => {
  it('finds a stronger trigger, wider permissions, risky steps and unpinned actions', async () => {
    const { tour } = await ciTour();
    const report = tour.capabilities!.find((r) => r.kind === 'workflow')!;
    const find = (aspect: string, name: string) => report.changes.find((c) => c.aspect === aspect && c.name === name);
    expect(find('trigger', 'pull_request_target')).toMatchObject({ change: 'added', to: 'opened, synchronize', risk: 'privileged-trigger' });
    expect(find('trigger', 'pull_request')).toMatchObject({ change: 'removed' });
    expect(find('permission', 'contents')).toMatchObject({ change: 'changed', from: 'read', to: 'write', risk: 'write' });
    expect(find('pr-checkout', '${{ github.event.pull_request.head.sha }}')).toMatchObject({ risk: 'pr-code', where: 'build › actions/checkout@v4' });
    expect(find('untrusted-input', 'github.event.pull_request.title')).toMatchObject({ risk: 'untrusted-input' });
    expect(find('download-run', 'curl -fsSL https://get.example.dev/install.sh | sh')).toMatchObject({ risk: 'download-run' });
    // A third-party action that went from a commit to a tag; GitHub's own are not flagged.
    expect(find('action', 'peaceiris/actions-gh-pages')).toMatchObject({ change: 'changed', to: 'v4', risk: 'unpinned' });
    expect(find('action', 'actions/checkout')?.risk).toBeUndefined();
    expect(find('ignored-failure', 'Comment the preview link')).toMatchObject({ change: 'added', risk: 'ignores-failure' });
    expect(find('secret', 'PREVIEW_DEPLOY_KEY')).toMatchObject({ change: 'added' });
    // Risky changes come first.
    const firstSafe = report.changes.findIndex((c) => !c.risk);
    expect(report.changes.slice(firstSafe).every((c) => !c.risk)).toBe(true);
  });

  it('says so when a workflow changes and what it can do does not', () => {
    const before = 'on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n';
    expect(compare('workflow', '.github/workflows/ci.yml', before, before.replace('npm test', 'npm test -- --reporter dot'))).toEqual([]);
  });

  it('flags text an outsider writes in a command, but not what the repository writes', () => {
    const run = (line: string) => `on: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "${line}"\n`;
    const names = (line: string) => compare('workflow', '.github/workflows/ci.yml', run(''), run(line)).map((c) => c.name);
    expect(names('${{ github.head_ref }}')).toEqual(['github.head_ref']);
    expect(names('${{ github.event.pull_request.head.ref }}')).toEqual(['github.event.pull_request.head.ref']);
    expect(names('${{ github.event.comment.body }}')).toEqual(['github.event.comment.body']);
    expect(names('${{ github.event.pull_request.base.ref }} ${{ github.event.repository.name }} ${{ github.event.inputs.name }} ${{ github.event.pull_request.number }}')).toEqual([]);
  });

  it('shows a trigger that goes back to its default types', () => {
    const changes = compare('workflow', '.github/workflows/ci.yml', 'on:\n  pull_request:\n    types: [opened]\n', 'on:\n  pull_request:\n');
    expect(changes).toEqual([{ aspect: 'trigger', change: 'changed', name: 'pull_request', from: 'opened', to: '' }]);
  });

  it('reads `secrets: inherit`, a job that ignores failures and write-all', () => {
    const after =
      'on: push\npermissions: write-all\njobs:\n  call:\n    uses: acme/shared/.github/workflows/release.yml@main\n    secrets: inherit\n  local:\n    uses: ./.github/workflows/build.yml\n    secrets: inherit\n  lint:\n    continue-on-error: true\n    runs-on: ubuntu-latest\n';
    const changes = compare('workflow', '.github/workflows/ci.yml', 'on: push\njobs: {}\n', after);
    expect(changes.map((c) => [c.aspect, c.name, c.risk])).toEqual(
      expect.arrayContaining([
        ['permission', '*', 'write'],
        ['secret', 'inherit', 'all-secrets'],
        ['ignored-failure', 'lint', 'ignores-failure'],
        ['action', 'acme/shared/.github/workflows/release.yml', 'unpinned'],
        ['secret', 'inherit', undefined],
      ]),
    );
  });
});

describe('Claude Code and MCP', () => {
  it('finds broad rules, removed denials, hooks and servers', async () => {
    const { tour } = await ciTour();
    const settings = tour.capabilities!.find((r) => r.kind === 'agent-settings')!;
    expect(settings.changes.map((c) => [c.aspect, c.change, c.name, c.risk])).toEqual([
      ['allow', 'added', 'Bash', 'broad-rule'],
      ['deny', 'removed', 'Bash(git push:*)', 'deny-removed'],
      ['hook', 'added', 'npm run lint -- --fix', 'runs-command'],
      ['mcp-server', 'added', '*', 'new-server'],
      ['allow', 'added', 'WebFetch(domain:docs.example.dev)', undefined],
    ]);
    const mcp = tour.capabilities!.find((r) => r.kind === 'mcp')!;
    expect(mcp.changes).toEqual([{ aspect: 'mcp-server', change: 'added', name: 'previews', to: 'npx -y @example/previews-mcp', risk: 'new-server' }]);
  });

  it('reads settings with comments, and a bypass mode', () => {
    const changes = compare('agent-settings', '.claude/settings.json', '{}', '{\n  // Trust everything\n  "permissions": { "defaultMode": "bypassPermissions" },\n}\n');
    expect(changes).toEqual([{ aspect: 'mode', change: 'added', name: 'bypassPermissions', risk: 'bypass' }]);
  });

  it('gives a subagent that loses its tools list every tool, and leaves other Markdown out', () => {
    const agent = (tools: string) => `---\nname: reviewer\ndescription: Reviews code.\n${tools}---\n\nReview.\n`;
    expect(compare('agent-tools', 'agents/reviewer.md', agent('tools: Read, Grep\n'), agent(''))).toEqual([
      { aspect: 'tool', change: 'added', name: '*', risk: 'all-tools' },
      { aspect: 'tool', change: 'removed', name: 'Read' },
      { aspect: 'tool', change: 'removed', name: 'Grep' },
    ]);
    expect(capabilitiesOf(engine, 'agent-tools', 'docs/agents/overview.md', '# Agents\n')).toBeUndefined();
    expect(toolsOf('allowed-tools: Bash(git add:*), Bash(git commit:*), Read')).toEqual(['Bash(git add:*)', 'Bash(git commit:*)', 'Read']);
    expect(toolsOf('allowed-tools:\n  - Bash\n  - Read')).toEqual(['Bash', 'Read']);
  });
});

function toolsOf(frontmatter: string): string[] {
  return (capabilitiesOf(engine, 'agent-tools', 'SKILL.md', `---\n${frontmatter}\n---\n`) ?? []).map((item) => item.name);
}

describe('capabilityReports', () => {
  it('rebuilds the base of a modified file from its head and the diff, and reports a file it cannot read', () => {
    const before = { '.claude/settings.json': '{\n  "permissions": { "allow": [] }\n}\n', 'docs/agents/notes.md': 'Notes\n' };
    const after = { '.claude/settings.json': '{\n  "permissions": { "allow": ["Bash"] }\n}\n', 'docs/agents/notes.md': 'More notes\n' };
    const { tour, lines } = buildTour({ pr: fakePr({ number: 3 }), diff: diffOf(before, after), source: 'api' });
    const reports = capabilityReports(tour, lines, new Map(Object.entries(after)), new Map(), engine);
    // The notes are not a skill or subagent, so they have no report.
    expect(reports.map((r) => r.path)).toEqual(['.claude/settings.json']);
    expect(reports[0]!.changes).toEqual([{ aspect: 'allow', change: 'added', name: 'Bash', risk: 'broad-rule' }]);
    expect(capabilityReports(tour, lines, new Map(), new Map(), engine)[0]).toMatchObject({ error: 'the file could not be read' });
  });

  it('describes each report for the narrator, with what to look at', async () => {
    const { tour } = await ciTour();
    const text = tour.capabilities!.flatMap((r) => describeCapabilities(r)).join('\n');
    expect(text).toContain('- .mcp.json (mcp): 1 change, 1 to look at');
    expect(text).toContain("runs on: pull_request_target = opened, synchronize (added, LOOK: runs with the base repository's secrets and write token, also for forks)");
  });
});

describe('preparing a tour', () => {
  it('compares what changed workflows can do, reading their heads', async () => {
    const before = { '.github/workflows/ci.yml': 'on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n' };
    const after = { '.github/workflows/ci.yml': 'on: [push, workflow_run]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n' };
    const pr = fakePr({ number: 5, changedFiles: 1 });
    const dir = mkdtempSync(join(tmpdir(), 'pullso-caps-'));
    try {
      const client = {
        auth: { source: 'test' },
        getPullRequest: async () => pr,
        getPullRequestDiff: async () => diffOf(before, after),
        getFileText: async (_ref: unknown, path: string, sha: string) => (sha === pr.headSha ? after[path as keyof typeof after] : undefined),
        getFileTexts: async () => new Map(),
        getMergeBase: async () => pr.baseSha,
      } as unknown as GitHubClient;
      const { tour } = await new TourService({ cacheDir: dir, client }).prepare('acme/shop#5', { language: 'en' });
      expect(tour.capabilities).toEqual([
        {
          fileId: tour.files[0]!.id,
          path: '.github/workflows/ci.yml',
          kind: 'workflow',
          changes: [{ aspect: 'trigger', change: 'added', name: 'workflow_run', risk: 'privileged-trigger' }],
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
