/**
 * The release notes, gathered from the fragments in `changelog.d/`.
 *
 *   npm run changelog              checks every fragment and prints the notes of the next release
 *   npm run changelog -- 0.3.0     writes them into CHANGELOG.md as `## 0.3.0 (<today>)` and deletes the fragments
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FRAGMENTS = 'changelog.d';
/** A fragment is named after its branch: lowercase words joined by hyphens. */
const FRAGMENT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const VERSION = /^\d+\.\d+\.\d+$/;

export interface Fragment {
  name: string;
  items: string[];
}

/** What is wrong with one fragment, as sentences that name it; empty when nothing is. */
export function fragmentProblems(name: string, text: string): string[] {
  const problems: string[] = [];
  if (!FRAGMENT_NAME.test(name)) problems.push(`${name}: name it after the branch, in lowercase words joined by hyphens, like drizzle-migrations.md.`);
  const lines = text.split('\n').filter((line) => line.trim());
  if (!lines.length) problems.push(`${name}: it is empty. A change users will not notice needs no fragment.`);
  for (const line of lines) {
    if (!/^- \S/.test(line)) problems.push(`${name}: “${line.trim().slice(0, 50)}” is not a list item. Write each change as one line that starts with “- ”.`);
  }
  return problems;
}

/** When git first saw each fragment on this branch, so the notes follow the order the changes landed in. */
function addedAt(root: string, names: string[]): Map<string, number> {
  const added = new Map<string, number>();
  let log = '';
  try {
    log = execFileSync('git', ['log', '--reverse', '--diff-filter=A', '--name-only', '--format=%x00%ct', '--', FRAGMENTS], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return added; // not a git checkout: name order
  }
  for (const entry of log.split('\0').slice(1)) {
    const [time, ...paths] = entry.trim().split('\n');
    for (const path of paths) {
      const name = path.slice(FRAGMENTS.length + 1);
      if (names.includes(name) && !added.has(name)) added.set(name, Number(time));
    }
  }
  return added;
}

/** Every fragment, in the order it was committed (uncommitted ones last), or the problems that stop a release. */
export function readFragments(root: string): { fragments: Fragment[]; problems: string[] } {
  const dir = join(root, FRAGMENTS);
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => name !== 'README.md').sort() : [];
  const problems: string[] = [];
  const fragments: Fragment[] = [];
  for (const name of names) {
    const text = readFileSync(join(dir, name), 'utf8');
    const found = fragmentProblems(name, text);
    problems.push(...found);
    if (!found.length) fragments.push({ name, items: text.split('\n').filter((line) => line.trim()).map((line) => line.trimEnd()) });
  }
  const added = addedAt(root, names);
  const when = (fragment: Fragment) => added.get(fragment.name) ?? Number.POSITIVE_INFINITY;
  fragments.sort((a, b) => when(a) - when(b) || a.name.localeCompare(b.name));
  return { fragments, problems };
}

/** The notes of the next release: each item once, even when two branches added the same line. */
export function releaseNotes(fragments: Fragment[]): string {
  return [...new Set(fragments.flatMap((fragment) => fragment.items))].join('\n');
}

/** Writes the notes into CHANGELOG.md above the newest version, deletes the fragments, and returns the notes. */
export function release(root: string, version: string, date: string): string {
  if (!VERSION.test(version)) throw new Error(`${version} is not a version like 0.3.0.`);
  const { fragments, problems } = readFragments(root);
  if (problems.length) throw new Error(problems.join('\n'));
  if (!fragments.length) throw new Error(`There is nothing in ${FRAGMENTS}/ to release.`);
  const path = join(root, 'CHANGELOG.md');
  const changelog = readFileSync(path, 'utf8');
  if (changelog.includes(`\n## ${version} `)) throw new Error(`CHANGELOG.md already has ${version}.`);
  const notes = releaseNotes(fragments);
  const section = `## ${version} (${date})\n\n${notes}\n\n`;
  const newest = changelog.indexOf('\n## ');
  writeFileSync(path, newest < 0 ? `${changelog.trimEnd()}\n\n${section.trimEnd()}\n` : changelog.slice(0, newest + 1) + section + changelog.slice(newest + 1));
  for (const fragment of fragments) rmSync(join(root, FRAGMENTS, fragment.name));
  return notes;
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const version = process.argv[2];
  try {
    if (version) {
      const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
      const notes = release(root, version, today);
      console.log(`CHANGELOG.md has ${version} now, and its fragments are deleted. The notes for the GitHub release:\n\n${notes}`);
    } else {
      const { fragments, problems } = readFragments(root);
      if (problems.length) throw new Error(problems.join('\n'));
      console.log(fragments.length ? releaseNotes(fragments) : 'No changes since the last release.');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
