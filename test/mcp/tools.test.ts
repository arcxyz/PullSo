import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildTour, TourService, type ChapterNarration, type GitHubClient } from '../../plugin/src/core/index.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeLines, diffOf, fakePr } from '../helpers.ts';
import { registerTools } from '../../plugin/src/mcp/tools.ts';

const PREFIX = 'mcp__plugin_pullso_pullso__';
const dir = mkdtempSync(join(tmpdir(), 'pullso-plugin-'));
const TEST_BASE = "import { a0 } from './cart';\n\ntest('a0 doubles', () => {\n  expect(a0(1)).toBe(1);\n});\n";
const TEST_HEAD = "import { b0 } from './cart';\n\ntest('b0 doubles', () => {\n  expect(b0(2)).toBe(2);\n});\n";
const pr = fakePr({ changedFiles: 2, additions: 25, deletions: 25 });
const diff = diffOf({ 'src/cart.ts': codeLines('a', 20), 'src/cart.test.ts': TEST_BASE }, { 'src/cart.ts': codeLines('b', 20), 'src/cart.test.ts': TEST_HEAD });
const github = {
  auth: { source: 'test' },
  getPullRequest: async () => pr,
  getPullRequestDiff: async () => diff,
  getFileText: async (_ref: unknown, path: string) => (path === 'src/cart.test.ts' ? TEST_HEAD : undefined),
  getMergeBase: async () => pr.baseSha,
} as unknown as GitHubClient;
const service = new TourService({ cacheDir: dir, narrator: 'test', client: github });
const prepared = buildTour({ pr, diff, source: 'api' }, new Map([['src/cart.test.ts', TEST_HEAD]]));
service.store.save(prepared);
const tourId = prepared.tour.id;
const client = new Client({ name: 'test', version: '0' });

type Result = { content: Array<{ type: string; text: string }>; isError?: boolean };
const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;

beforeAll(async () => {
  const server = new McpServer({ name: 'pullso', version: '0.0.0' });
  registerTools(server, service, async () => 'http://127.0.0.1:4317');
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

afterAll(async () => {
  await client.close();
  service.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('MCP tools', () => {
  it('registers every tool the skill and the narrator agent are allowed to call', async () => {
    const registered = new Set((await client.listTools()).tools.map((t) => PREFIX + t.name));
    const frontmatter = (path: string, key: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8').match(new RegExp(`^${key}: (.+)$`, 'm'))![1]!.split(/[ ,]+/).filter(Boolean);
    const allowed = [...frontmatter('../../plugin/agents/narrator.md', 'tools'), ...frontmatter('../../plugin/skills/tour/SKILL.md', 'allowed-tools')];
    expect(allowed.length).toBeGreaterThan(5);
    for (const tool of allowed) expect(registered).toContain(tool);
  });

  it("reads the reviewer's notes for a PR", async () => {
    expect((await call('read_notes', { pr: 'acme/shop#7' })).content[0]!.text).toContain('No notes on');
    const hunk = prepared.tour.hunks[0]!;
    service.store.setNote(prepared.tour, hunk.id, 'Ask why this changed.');
    const notes = (await call('read_notes', { pr: 'https://github.com/acme/shop/pull/7' })).content[0]!.text;
    expect(notes).toContain(`## ${hunk.id} (`);
    expect(notes).toContain(hunk.path);
    expect(notes).toContain('Ask why this changed.');
    service.store.setNote(prepared.tour, hunk.id, '');
  });

  it('tells Claude what the reader has open in the tour', async () => {
    const said = async (args: Record<string, unknown> = {}) => (await call('current_view', args)).content[0]!.text;
    expect(await said()).toBe('The reader has not opened a PullSo tour page yet.');
    const tour = prepared.tour;
    service.store.viewPage(tour, 'overview');
    expect(await said({ pr: 'acme/shop#7' })).toContain('Page: the overview');
    expect(await said()).toContain(`tour ${tour.id}. Last seen less than a minute ago.`);

    const chapter = tour.chapters[0]!;
    service.store.viewPage(tour, chapter.id);
    expect(await said()).toContain('PullSo does not know which change');
    const hunk = tour.hunks.find((h) => h.id === chapter.hunkIds[0])!;
    service.store.viewHunk(tour, chapter.id, hunk.id);
    service.store.setNote(tour, hunk.id, 'Why twice?');
    const view = await said();
    expect(view).toContain(`Page: chapter ${chapter.id}, `);
    expect(view).toContain(`At the top of their window: ${hunk.id}, ${hunk.path}, lines ${hunk.newStart}-`);
    expect(view).toContain('Their note on it: Why twice?');
    expect(view).toMatch(/\+\s+1 \| /);
    service.store.setNote(tour, hunk.id, '');

    // What the narration says about that change comes along.
    const point = { text: 'Renames every helper of the cart.', cites: [hunk.id] };
    const narration: ChapterNarration = { title: 'Rename the cart helpers', summary: 'Renames them.', points: [point], reviewFocus: [], attention: 'skim', narratedAt: '' };
    service.store.update({ ...tour, narrations: { [chapter.id]: narration } });
    expect(await said()).toContain(`Page: chapter ${chapter.id} "Rename the cart helpers", `);
    expect(await said()).toContain('What the tour says about it:\n- Renames every helper of the cart.');
    service.store.update(tour);

    // Long ago, the page may be closed.
    expect(service.currentView(undefined, new Date(Date.now() + 45 * 60_000))).toContain('45 minutes ago.\nThat was a while ago');
  });

  it('reads the index and a chapter of a stored tour', async () => {
    const index = await call('read_index', { tourId });
    expect(index.isError).toBeFalsy();
    expect(index.content[0]!.text).toContain('## Chapters');
    const chapter = await call('read_chapter', { tourId, chapterId: prepared.tour.chapters[0]!.id });
    expect(chapter.content[0]!.text).toMatch(/\+\s+1 \| /);
  });

  it('reads a changed test file in full, and only test files', async () => {
    const file = await call('read_test_file', { tourId, path: 'src/cart.test.ts', startLine: 3, endLine: 4 });
    expect(file.content[0]!.text).toBe("src/cart.test.ts at the PR head (6 lines)\n3 | test('b0 doubles', () => {\n4 |   expect(b0(2)).toBe(2);\n[Lines 3-4 of 6; call again with startLine=5 for more]");
    const code = await call('read_test_file', { tourId, path: 'src/cart.ts' });
    expect(code.isError).toBe(true);
    expect(code.content[0]!.text).toMatch(/not a test file this PR changes/);
  });

  it('rejects a narration that cites a hunk that does not exist, then accepts the fix', async () => {
    const chapterId = prepared.tour.chapters.find((c) => c.hunkIds.some((h) => prepared.tour.hunks.find((x) => x.id === h)!.path === 'src/cart.ts'))!.id;
    const hunk = prepared.tour.chapters.find((c) => c.id === chapterId)!.hunkIds[0]!;
    const narration = {
      tourId,
      chapterId,
      title: 'Rename the cart values',
      summary: 'Every value in the cart module is renamed.',
      attention: 'skim',
      tests: [{ test: 'T1', checks: 'Checks that `b0(2)` is 2.' }],
    };
    const bad = await call('submit_chapter', { ...narration, points: [{ text: 'Values are renamed.', cites: ['H99'] }] });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/^REJECTED: .*\n- points\.0\.cites: H99 is not a hunk/);
    const good = await call('submit_chapter', { ...narration, points: [{ text: 'Values are renamed.', cites: [hunk] }] });
    expect(good.isError).toBeFalsy();
    const status = await call('tour_status', { tourId });
    expect(status.content[0]!.text).toContain(chapterId);
  });

  it('says a narrated tour still needs its interface translated instead of calling it complete', async () => {
    const first = await call('prepare_tour', { pr: 'acme/shop#7', language: 'es' });
    expect(first.content[0]!.text).toMatch(/^Tests: 1 added, 0 changed, 1 removed\.$/m);
    expect(first.content[0]!.text).toMatch(/^Language: Spanish \(es, español\), as the user asked\. /m);
    expect(first.content[0]!.text).toMatch(/^Setting: the user has no PullSo language setting\. Tell them once/m);
    const id = /^Tour (\S+)/.exec(first.content[0]!.text)![1]!;
    const tour = service.get(id);
    for (const chapter of tour.chapters.filter((c) => c.kind !== 'noise' && c.kind !== 'mechanical')) {
      const tests = (tour.tests ?? []).filter((t) => t.status !== 'removed' && chapter.hunkIds.includes(t.hunkIds[0]!));
      const result = service.submitChapter(id, chapter.id, {
        title: 'Rename the cart values',
        summary: 'Every value in the cart module is renamed.',
        points: [{ text: 'Values are renamed.', cites: [chapter.hunkIds[0]] }],
        attention: 'skim',
        tests: tests.map((t) => ({ test: t.id, checks: 'Checks that b0 of 2 is 2.' })),
      });
      expect(result.ok).toBe(true);
    }
    const hunk = tour.hunks[0]!.id;
    expect(service.finish(id, { intent: 'Renames every value in the cart.', behaviorChanges: [{ text: 'Values are renamed.', cites: [hunk] }], notVerified: ['Tests were not run.'] }).ok).toBe(true);

    const again = (await call('prepare_tour', { pr: 'acme/shop#7' })).content[0]!.text;
    expect(again).toMatch(/^Interface: \d+ of \d+ interface texts are not translated into Spanish/m);
    expect(again).toContain('only the interface translation is missing');
    expect(again).not.toContain('The tour is already complete');
    // The hint about the setting is given once.
    expect(again).not.toMatch(/^Setting:/m);
  });

  it('keeps the tour language over the setting, and warns about a setting it cannot use', async () => {
    const result = (await call('prepare_tour', { pr: 'acme/shop#7', configuredLanguage: 'Elvish', fallbackLanguage: 'en' })).content[0]!.text;
    expect(result).toMatch(/^Language: Spanish \(es, español\), the language of this PR's tour\. /m);
    expect(result).toMatch(/^Setting: the PullSo language setting "Elvish" is not a language PullSo knows, so it was ignored\./m);
    const unset = (await call('prepare_tour', { pr: 'acme/shop#7', configuredLanguage: '${user_config.language}' })).content[0]!.text;
    expect(unset).not.toMatch(/^Setting:/m);
  });

  it('passes the language option that the plugin declares to prepare_tour', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const manifest = JSON.parse(read('../../plugin/.claude-plugin/plugin.json')) as { userConfig: Record<string, { type: string }> };
    expect(manifest.userConfig).toMatchObject({ language: { type: 'string' } });
    expect(read('../../plugin/skills/tour/SKILL.md')).toContain('`configuredLanguage`: exactly `${user_config.language}`.');
  });

  it("has the skill open the tour in the Claude app's Browser pane by URL, without a launch configuration", () => {
    const skill = readFileSync(new URL('../../plugin/skills/tour/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toContain('call `preview_start` with `url` set to it');
    expect(skill).toContain('do not create or edit `.claude/launch.json`');
  });
});
