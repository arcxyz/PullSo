// What a changed CI workflow or agent configuration lets run, use or reach, before and after the
// PR: triggers, token permissions, secrets, third-party actions and risky steps of GitHub
// Actions; permission rules, hooks and MCP servers of Claude Code; the tools a skill or agent
// may use. Found by code, so the reviewer sees the change in power and not only the YAML.
import { parseJsonc } from './dependencies.ts';
import { fileVersions } from './patch.ts';
import type { SyntaxEngine } from './syntax/engine.ts';
import type { CapabilityAspect, CapabilityChange, CapabilityKind, CapabilityReport, CapabilityRisk, FileChange, Tour } from './types.ts';
import { parseYaml, type YamlValue } from './yaml.ts';

const KINDS: Array<[RegExp, CapabilityKind]> = [
  [/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/, 'workflow'],
  [/(^|\/)action\.ya?ml$/, 'action'],
  [/(^|\/)\.claude\/settings(\.local)?\.json$/, 'agent-settings'],
  [/(^|\/)(\.mcp|\.vscode\/mcp)\.json$/, 'mcp'],
  [/(^|\/)\.claude-plugin\/plugin\.json$/, 'plugin'],
  [/(^|\/)hooks\/hooks\.json$/, 'hooks'],
  [/(^|\/)(SKILL\.md|(agents|commands)\/[^/]+\.md)$/, 'agent-tools'],
];

export function capabilityKind(path: string): CapabilityKind | undefined {
  return KINDS.find(([re]) => re.test(path))?.[1];
}

/** Files PullSo compares, at most, and the biggest one it reads. */
export const MAX_CAPABILITY_FILES = 20;
export const MAX_CAPABILITY_BYTES = 1_000_000;

/** The changed files whose capabilities PullSo compares, in file order. */
export function capabilityFilesOf(tour: Pick<Tour, 'files'>): FileChange[] {
  return tour.files.filter((f) => !f.binary && capabilityKind(f.path) !== undefined).slice(0, MAX_CAPABILITY_FILES);
}

/** Whether a kind is read as YAML, so the caller loads that grammar. */
export const readsYaml = (kind: CapabilityKind) => kind === 'workflow' || kind === 'action' || kind === 'agent-tools';

/** One capability as a file has it: `key` says which it is, `value` what it is set to. */
interface Item {
  aspect: CapabilityAspect;
  key: string;
  name: string;
  value?: string;
  where?: string;
  risk?: CapabilityRisk;
}

type Doc = { [key: string]: YamlValue } | Record<string, unknown>;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);

/** Every string inside a value, with the path of keys that leads to it. */
function* strings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const v of value) yield* strings(v);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) yield* [k, ...strings(v)];
}

// --- GitHub Actions ------------------------------------------------------------------------------

/** Events whose runs get the base repository's secrets and a write token, even for a fork's PR. */
const PRIVILEGED = new Set(['pull_request_target', 'workflow_run']);
/** Owners whose actions GitHub maintains. */
const FIRST_PARTY = new Set(['actions', 'github']);
const SHA = /^[0-9a-f]{40}$/;
/** A script fetched and piped into a shell, or run from a process substitution. */
const DOWNLOAD_RUN = /\b(?:curl|wget)\b[^\n|;]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\b(?:ba)?sh\s+<\(\s*(?:curl|wget)\b|\b(?:iex|Invoke-Expression)\b[^\n]*\b(?:irm|iwr|Invoke-WebRequest|Invoke-RestMethod)\b/i;
/** Expressions whose text an outsider writes: PR and issue titles and bodies, branch names, commit messages. */
const UNTRUSTED = /\$\{\{\s*(github\.head_ref|github\.event\.[\w.*[\]'"-]*?\b(?:title|body|message|name|email|label|ref|head_branch|page_name)\b[\w.]*)\s*\}\}/g;
/** Parts of the event that the repository's own people write: its name, the base branch, manual inputs, releases. */
const TRUSTED_EVENT = /^github\.event\.(repository|inputs|release|organization|enterprise)\b|\.base\./;
/** A checkout `ref` that points at the PR's own code. */
const PR_REF = /github\.event\.(?:pull_request\.head|workflow_run\.head)|github\.head_ref|refs\/pull\//;

function triggerItems(on: unknown): Item[] {
  const events = typeof on === 'string' ? [[on, undefined] as const] : Array.isArray(on) ? on.flatMap((e) => (typeof e === 'string' ? [[e, undefined] as const] : [])) : isObject(on) ? Object.entries(on) : [];
  return events.map(([event, config]) => {
    const types = isObject(config) ? list(config.types).map(str).filter(Boolean) : [];
    return {
      aspect: 'trigger',
      key: `trigger:${event}`,
      name: event,
      ...(types.length ? { value: types.join(', ') } : {}),
      ...(PRIVILEGED.has(event) ? { risk: 'privileged-trigger' as const } : {}),
    };
  });
}

function permissionItems(permissions: unknown, where: string | undefined): Item[] {
  const scope = where ?? '';
  if (typeof permissions === 'string') {
    return [{ aspect: 'permission', key: `permission:${scope}:*`, name: '*', value: permissions, ...(where ? { where } : {}), ...(permissions === 'write-all' ? { risk: 'write' as const } : {}) }];
  }
  if (!isObject(permissions)) return [];
  const entries = Object.entries(permissions);
  if (!entries.length) return [{ aspect: 'permission', key: `permission:${scope}:*`, name: '*', value: 'none', ...(where ? { where } : {}) }];
  return entries.map(([name, level]) => {
    const value = str(level) ?? '';
    return { aspect: 'permission', key: `permission:${scope}:${name}`, name, value, ...(where ? { where } : {}), ...(value === 'write' ? { risk: 'write' as const } : {}) };
  });
}

/** `owner/repo/path` and its ref, for a `uses:` that is not in this repository. */
function actionRef(uses: string): { name: string; ref: string; thirdParty: boolean } | undefined {
  if (uses.startsWith('./') || uses.startsWith('../')) return undefined;
  if (uses.startsWith('docker://')) {
    const [image = uses, digest] = uses.slice('docker://'.length).split('@');
    const colon = image.lastIndexOf(':');
    const name = colon > image.lastIndexOf('/') ? image.slice(0, colon) : image;
    const ref = digest ?? (colon > image.lastIndexOf('/') ? image.slice(colon + 1) : 'latest');
    return { name: `docker://${name}`, ref: digest ? `@${digest}` : ref, thirdParty: true };
  }
  const at = uses.lastIndexOf('@');
  if (at < 0) return { name: uses, ref: '', thirdParty: true };
  const name = uses.slice(0, at);
  return { name, ref: uses.slice(at + 1), thirdParty: !FIRST_PARTY.has(name.split('/')[0]!.toLowerCase()) };
}

const pinned = (ref: string) => SHA.test(ref) || ref.startsWith('@sha256:');

function stepItems(steps: unknown, job: string, privileged: boolean, uses: Map<string, { refs: Set<string>; where: Set<string>; thirdParty: boolean }>): Item[] {
  const items: Item[] = [];
  list(steps).forEach((step, i) => {
    if (!isObject(step)) return;
    const label = str(step.name) ?? str(step.uses) ?? `step ${i + 1}`;
    const where = `${job} › ${label}`;
    const action = str(step.uses);
    if (action) {
      const ref = actionRef(action);
      if (ref) {
        const entry = uses.get(ref.name) ?? { refs: new Set(), where: new Set(), thirdParty: ref.thirdParty };
        entry.refs.add(ref.ref);
        entry.where.add(job);
        uses.set(ref.name, entry);
      }
      const checkoutRef = isObject(step.with) ? str(step.with.ref) : undefined;
      if (privileged && /^actions\/checkout@/.test(action) && checkoutRef && PR_REF.test(checkoutRef)) {
        items.push({ aspect: 'pr-checkout', key: `pr-checkout:${where}`, name: checkoutRef, where, risk: 'pr-code' });
      }
    }
    const run = str(step.run);
    if (run) {
      const download = run.split('\n').find((line) => DOWNLOAD_RUN.test(line));
      if (download) items.push({ aspect: 'download-run', key: `download:${where}:${download.trim()}`, name: download.trim().slice(0, 120), where, risk: 'download-run' });
      for (const match of run.matchAll(UNTRUSTED)) {
        if (TRUSTED_EVENT.test(match[1]!)) continue;
        items.push({ aspect: 'untrusted-input', key: `input:${where}:${match[1]}`, name: match[1]!, where, risk: 'untrusted-input' });
      }
    }
    const ignored = str(step['continue-on-error']);
    if (ignored && ignored !== 'false') items.push({ aspect: 'ignored-failure', key: `ignored:${where}`, name: label, ...(ignored !== 'true' ? { value: ignored } : {}), where: job, risk: 'ignores-failure' });
  });
  return items;
}

function actionItems(uses: Map<string, { refs: Set<string>; where: Set<string>; thirdParty: boolean }>): Item[] {
  return [...uses].map(([name, { refs, where, thirdParty }]) => {
    const values = [...refs].sort();
    return {
      aspect: 'action',
      key: `action:${name}`,
      name,
      value: values.join(', '),
      ...(where.size === 1 ? { where: [...where][0]! } : {}),
      ...(thirdParty && values.some((ref) => !pinned(ref)) ? { risk: 'unpinned' as const } : {}),
    };
  });
}

function secretItems(doc: Doc): Item[] {
  const names = new Set<string>();
  for (const text of strings(doc)) for (const match of text.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)|\bsecrets\[\s*['"]([^'"]+)['"]\s*\]/g)) names.add(match[1] ?? match[2]!);
  return [...names].sort().map((name) => ({ aspect: 'secret', key: `secret:${name}`, name }));
}

function workflowItems(doc: Doc): Item[] {
  // Old YAML readers turn the key `on` into true; this reader keeps it, but a file can still say `true:`.
  const triggers = triggerItems(doc.on ?? doc.true);
  const privileged = triggers.some((t) => t.risk === 'privileged-trigger');
  const items: Item[] = [...triggers, ...permissionItems(doc.permissions, undefined), ...secretItems(doc)];
  const uses = new Map<string, { refs: Set<string>; where: Set<string>; thirdParty: boolean }>();
  for (const [id, job] of Object.entries(isObject(doc.jobs) ? doc.jobs : {})) {
    if (!isObject(job)) continue;
    items.push(...permissionItems(job.permissions, id));
    const reusable = str(job.uses);
    if (reusable) {
      const ref = actionRef(reusable);
      if (ref) uses.set(ref.name, { refs: new Set([ref.ref]), where: new Set([id]), thirdParty: ref.thirdParty });
      // Passing every secret to a workflow of this repository is common; to another repository's, it is not.
      if (str(job.secrets) === 'inherit') items.push({ aspect: 'secret', key: `secret-inherit:${id}`, name: 'inherit', where: id, ...(ref ? { risk: 'all-secrets' as const } : {}) });
    }
    const ignored = str(job['continue-on-error']);
    if (ignored && ignored !== 'false') items.push({ aspect: 'ignored-failure', key: `ignored:${id}`, name: id, ...(ignored !== 'true' ? { value: ignored } : {}), risk: 'ignores-failure' });
    items.push(...stepItems(job.steps, id, privileged, uses));
  }
  return [...items, ...actionItems(uses)];
}

function compositeActionItems(doc: Doc): Item[] {
  const runs = isObject(doc.runs) ? doc.runs : {};
  const uses = new Map<string, { refs: Set<string>; where: Set<string>; thirdParty: boolean }>();
  const image = str(runs.image);
  if (image?.startsWith('docker://')) {
    const ref = actionRef(image)!;
    uses.set(ref.name, { refs: new Set([ref.ref]), where: new Set(['runs']), thirdParty: true });
  }
  return [...secretItems(doc), ...stepItems(runs.steps, 'runs', false, uses), ...actionItems(uses)];
}

// --- Claude Code and MCP -------------------------------------------------------------------------

/** A rule that allows a whole tool that runs commands, fetches pages or writes files. */
const BROAD = /^(Bash|PowerShell|WebFetch|Write|Edit|MultiEdit|NotebookEdit)(\((\*|:\*)?\))?$/;

function ruleItems(rules: unknown, aspect: 'allow' | 'ask' | 'deny'): Item[] {
  return list(rules).flatMap((rule) => {
    const name = str(rule);
    if (!name) return [];
    return [{ aspect, key: `${aspect}:${name}`, name, ...(aspect === 'allow' && BROAD.test(name.trim()) ? { risk: 'broad-rule' as const } : {}) }];
  });
}

function hookItems(hooks: unknown): Item[] {
  if (!isObject(hooks)) return [];
  return Object.entries(hooks).flatMap(([event, groups]) =>
    list(groups).flatMap((group) => {
      if (!isObject(group)) return [];
      const matcher = str(group.matcher);
      const where = matcher ? `${event} (${matcher})` : event;
      return list(group.hooks).flatMap((hook) => {
        if (!isObject(hook)) return [];
        const command = str(hook.command) ?? str(hook.url) ?? str(hook.prompt);
        if (!command) return [];
        return [{ aspect: 'hook' as const, key: `hook:${where}:${command}`, name: command, where, ...(hook.type === undefined || hook.type === 'command' ? { risk: 'runs-command' as const } : {}) }];
      });
    }),
  );
}

function serverItems(servers: unknown): Item[] {
  if (!isObject(servers)) return [];
  return Object.entries(servers).flatMap(([name, server]) => {
    if (!isObject(server)) return [];
    const value = str(server.url) ?? [str(server.command), ...list(server.args).map(str)].filter(Boolean).join(' ');
    return [{ aspect: 'mcp-server' as const, key: `mcp:${name}`, name, value, risk: 'new-server' as const }];
  });
}

const COMMAND_SETTINGS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];

function settingsItems(doc: Doc): Item[] {
  const permissions = isObject(doc.permissions) ? doc.permissions : {};
  const mode = str(permissions.defaultMode);
  const items: Item[] = [
    ...ruleItems(permissions.allow, 'allow'),
    ...ruleItems(permissions.ask, 'ask'),
    ...ruleItems(permissions.deny, 'deny'),
    ...(mode ? [{ aspect: 'mode' as const, key: 'mode', name: mode, ...(mode === 'bypassPermissions' ? { risk: 'bypass' as const } : {}) }] : []),
    ...list(permissions.additionalDirectories).flatMap((dir) => (str(dir) ? [{ aspect: 'directory' as const, key: `directory:${str(dir)}`, name: str(dir)! }] : [])),
    ...hookItems(doc.hooks),
    ...(isObject(doc.env) ? Object.entries(doc.env).map(([name, value]) => ({ aspect: 'env' as const, key: `env:${name}`, name, value: str(value) ?? '' })) : []),
    ...COMMAND_SETTINGS.flatMap((key) => (str(doc[key]) ? [{ aspect: 'command' as const, key: `command:${key}`, name: key, value: str(doc[key])!, risk: 'runs-command' as const }] : [])),
    ...(isObject(doc.statusLine) && str(doc.statusLine.command) ? [{ aspect: 'command' as const, key: 'command:statusLine', name: 'statusLine', value: str(doc.statusLine.command)!, risk: 'runs-command' as const }] : []),
    ...(doc.enableAllProjectMcpServers === true ? [{ aspect: 'mcp-server' as const, key: 'mcp:*', name: '*', risk: 'new-server' as const }] : []),
    ...list(doc.enabledMcpjsonServers).flatMap((name) => (str(name) ? [{ aspect: 'mcp-server' as const, key: `mcp:${str(name)}`, name: str(name)!, risk: 'new-server' as const }] : [])),
  ];
  return items;
}

function pluginItems(doc: Doc): Item[] {
  return [...serverItems(doc.mcpServers), ...hookItems(isObject(doc.hooks) ? (isObject(doc.hooks.hooks) ? doc.hooks.hooks : doc.hooks) : undefined)];
}

/** The YAML between the `---` lines at the top of a Markdown file. */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/;

/** Tool names from `allowed-tools` or `tools`: a list, or one string split at commas outside parentheses. */
function toolNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => (str(v) ? [str(v)!.trim()] : []));
  const text = str(value);
  if (!text) return [];
  const names: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      names.push(current.trim());
      current = '';
    } else current += ch;
  }
  names.push(current.trim());
  return names.filter(Boolean);
}

/** The tools a skill, command or subagent may use; undefined when the file is not one. */
function agentToolItems(engine: SyntaxEngine, path: string, text: string): Item[] | undefined {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  const doc = parseYaml(engine, match[1]!);
  if (!isObject(doc)) return undefined;
  const subagent = /(^|\/)agents\/[^/]+\.md$/.test(path);
  const field = subagent ? 'tools' : 'allowed-tools';
  // A subagent without `tools` gets every tool; a skill or command without `allowed-tools` asks first.
  if (!(field in doc)) return subagent && 'description' in doc ? [{ aspect: 'tool', key: 'tool:*', name: '*', risk: 'all-tools' }] : undefined;
  return toolNames(doc[field]).map((name) => ({ aspect: 'tool', key: `tool:${name}`, name, ...(BROAD.test(name) ? { risk: 'broad-rule' as const } : {}) }));
}

// --- Comparing -----------------------------------------------------------------------------------

/** The capabilities of one version of a file, or undefined when it is not a file of that kind. */
export function capabilitiesOf(engine: SyntaxEngine | undefined, kind: CapabilityKind, path: string, text: string): Item[] | undefined {
  if (kind === 'agent-tools') return engine ? agentToolItems(engine, path, text) : undefined;
  let doc: unknown;
  if (readsYaml(kind)) {
    if (!engine) throw new Error('the YAML parser could not be loaded');
    doc = parseYaml(engine, text);
    if (doc === undefined) throw new Error('it is not valid YAML');
  } else {
    doc = text.trim() ? parseJsonc(text) : {};
  }
  if (!isObject(doc)) return [];
  switch (kind) {
    case 'workflow':
      return workflowItems(doc);
    case 'action':
      return compositeActionItems(doc);
    case 'agent-settings':
      return settingsItems(doc);
    case 'mcp':
      return serverItems(doc.mcpServers ?? doc.servers);
    case 'plugin':
      return pluginItems(doc);
    case 'hooks':
      return hookItems(doc.hooks);
  }
}

const ASPECT_ORDER: CapabilityAspect[] = ['trigger', 'permission', 'pr-checkout', 'untrusted-input', 'download-run', 'secret', 'action', 'ignored-failure', 'mode', 'allow', 'deny', 'ask', 'directory', 'hook', 'command', 'mcp-server', 'tool', 'env'];

/** What changed between two versions' capabilities: risky changes first, then by aspect. */
export function compareCapabilities(before: readonly Item[], after: readonly Item[]): CapabilityChange[] {
  const old = new Map(before.map((item) => [item.key, item]));
  const now = new Map(after.map((item) => [item.key, item]));
  const changes: CapabilityChange[] = [];
  const base = (item: Item) => ({ aspect: item.aspect, name: item.name, ...(item.where ? { where: item.where } : {}) });
  for (const item of after) {
    const was = old.get(item.key);
    if (!was) changes.push({ ...base(item), change: 'added', ...(item.value !== undefined ? { to: item.value } : {}), ...(item.risk ? { risk: item.risk } : {}) });
    else if ((was.value ?? '') !== (item.value ?? '')) {
      changes.push({ ...base(item), change: 'changed', from: was.value ?? '', to: item.value ?? '', ...(item.risk ? { risk: item.risk } : {}) });
    }
  }
  for (const item of before) {
    if (now.has(item.key)) continue;
    // Taking a deny rule away lets the agent do what it could not.
    changes.push({ ...base(item), change: 'removed', ...(item.value !== undefined ? { from: item.value } : {}), ...(item.aspect === 'deny' ? { risk: 'deny-removed' as const } : {}) });
  }
  const order = (c: CapabilityChange) => (c.risk ? 0 : 1) * 100 + ASPECT_ORDER.indexOf(c.aspect);
  return changes.map((c, i) => [c, i] as const).sort(([a, i], [b, j]) => order(a) - order(b) || i - j).map(([c]) => c);
}

/**
 * Compares every changed CI workflow and agent configuration file. Like lockfiles, an added
 * file's head and a removed one's base are in the diff, and a modified one's base is rebuilt
 * from its head and the diff, or taken from `bases` when the diff does not fit the head.
 * Markdown files that are not skills, commands or subagents are left out.
 */
export function capabilityReports(
  tour: Pick<Tour, 'files' | 'hunks'>,
  lines: ReadonlyMap<string, readonly string[]>,
  heads: ReadonlyMap<string, string>,
  bases: ReadonlyMap<string, string> = new Map(),
  engine?: SyntaxEngine,
): CapabilityReport[] {
  return capabilityFilesOf(tour).flatMap((file): CapabilityReport[] => {
    const kind = capabilityKind(file.path)!;
    const report = { fileId: file.id, path: file.path, kind };
    const hunks = tour.hunks.filter((h) => h.fileId === file.id).map((h) => ({ range: h, lines: lines.get(h.id) ?? [] }));
    const head = heads.get(file.path);
    const versions = fileVersions(file, hunks, head);
    const base = file.status === 'added' ? '' : (bases.get(file.oldPath ?? file.path) ?? versions?.base);
    const after = file.status === 'removed' ? '' : (head ?? versions?.head);
    if (base === undefined || after === undefined) return kind === 'agent-tools' ? [] : [{ ...report, changes: [], error: 'the file could not be read' }];
    try {
      const before = base ? capabilitiesOf(engine, kind, file.oldPath ?? file.path, base) : [];
      const now = after ? capabilitiesOf(engine, kind, file.path, after) : [];
      if (!before && !now) return [];
      return [{ ...report, changes: compareCapabilities(before ?? [], now ?? []) }];
    } catch (error) {
      return [{ ...report, changes: [], error: (error as Error).message.slice(0, 200) }];
    }
  });
}

const ASPECT_WORDS: Record<CapabilityAspect, string> = {
  trigger: 'runs on',
  permission: 'token permission',
  secret: 'secret',
  action: 'action',
  'ignored-failure': 'failure ignored',
  'download-run': 'downloads and runs',
  'untrusted-input': 'outside text in a shell command',
  'pr-checkout': "checks out the PR's code",
  allow: 'allowed without asking',
  ask: 'asks first',
  deny: 'denied',
  mode: 'permission mode',
  directory: 'extra folder',
  hook: 'hook',
  env: 'environment variable',
  'mcp-server': 'MCP server',
  tool: 'tool',
  command: 'runs a command',
};

const RISK_WORDS: Record<CapabilityRisk, string> = {
  'privileged-trigger': "runs with the base repository's secrets and write token, also for forks",
  write: 'can write',
  'all-secrets': 'passes every secret on',
  unpinned: 'third-party action not pinned to a commit',
  'ignores-failure': 'a failure no longer fails the run',
  'download-run': 'runs a script downloaded at run time',
  'untrusted-input': 'text an outsider writes goes into a shell command',
  'pr-code': "runs the PR's code with the repository's secrets",
  'broad-rule': 'allows a whole tool without asking',
  'deny-removed': 'no longer denied',
  bypass: 'skips every permission prompt',
  'runs-command': 'runs a command by itself',
  'new-server': 'a server agents can call',
  'all-tools': 'every tool',
};

/** The report in a few plain lines, for the narrator. */
export function describeCapabilities(report: CapabilityReport, max = 15): string[] {
  if (report.error) return [`- ${report.path} (${report.kind}): could not be compared (${report.error})`];
  if (!report.changes.length) return [`- ${report.path} (${report.kind}): no change in what it can do`];
  const risky = report.changes.filter((c) => c.risk).length;
  const lines = report.changes.slice(0, max).map((c) => {
    const values = c.change === 'changed' ? ` ${c.from || '(default)'} → ${c.to || '(default)'}` : c.to ?? c.from ? ` = ${c.to ?? c.from}` : '';
    const marks = [c.change, c.where ? `in ${c.where}` : '', c.risk ? `LOOK: ${RISK_WORDS[c.risk]}` : ''].filter(Boolean);
    return `  - ${ASPECT_WORDS[c.aspect]}: ${c.name}${values} (${marks.join(', ')})`;
  });
  const more = report.changes.length > max ? [`  - … ${report.changes.length - max} more`] : [];
  const n = report.changes.length;
  return [`- ${report.path} (${report.kind}): ${n} change${n === 1 ? '' : 's'}, ${risky} to look at`, ...lines, ...more];
}
