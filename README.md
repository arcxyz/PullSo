# PullSo

Guided tours for reviewing large GitHub pull requests.

A big pull request is hard to read line by line. PullSo turns it into a short tour that you read chapter by chapter, with the risky changes first. Claude writes the explanations in your own Claude Code session, and PullSo checks every claim against the diff.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
  <img src="docs/images/hero-light.webp" alt="PullSo's overview of a pull request in twentyhq/twenty. Of 5,798 changed lines, 1,426 are worth reading, in five chapters with the two that need care first. Below come the API changes, why the pull request exists, what behaves differently, and what could break outside the diff.">
</picture>

<sub>The tour of <a href="https://github.com/twentyhq/twenty/pull/31248">twentyhq/twenty#31248</a>, a real pull request. Every screenshot in this README comes from it.</sub>

## What you get

- **Chapters of 200 to 400 lines** in a sensible reading order, with the risky changes first.
- **Noise out of the way.** Generated files, lockfiles, moved code and comment-only changes are folded. Nothing is hidden: every change is in exactly one chapter.
- **Explanations you can check.** Each point cites the changes it is about. PullSo rejects quotes and code that are not in the diff.
- **Tests apart.** Each chapter shows its code first and its tests below, with what each test really checks.
- **Risks found by code, not by the AI**: migrations, deleted data, auth and money code, skipped tests, suppressed checks, files that steer AI agents, invisible characters.
- **Review tracking.** Mark files as seen. After new commits, only the changes you have not seen show as new.
- **Your language.** The tour and its page can be in any language Claude writes.

You do not need an API key. Claude runs in your Claude Code session, on your plan.

## Quick start

You need:

- [Claude Code](https://claude.com/claude-code).
- Node.js 26 or later.
- Access to the pull request on GitHub. The easiest way is the GitHub CLI: run `gh auth login`. PullSo also uses `GH_TOKEN` or `GITHUB_TOKEN` if you set one. Private repositories work if your account can read them.
- `git`, for very large pull requests.

Install the plugin in Claude Code:

```text
/plugin marketplace add arcxyz/pullso
/plugin install pullso@pullso
```

Start a tour:

```text
/pullso:tour https://github.com/owner/repo/pull/123
```

In a few seconds, PullSo gives you a local link, like `http://127.0.0.1:4317/owner/repo/pull/123`. You can read the chapters right away. Titles and explanations appear while Claude writes them.

In the Claude desktop app, Claude also opens the tour in the Browser pane, next to the conversation. Press Cmd+Shift+B (Ctrl+Shift+B on Windows) if the pane is hidden.

### Update

Claude Code does not update PullSo on its own. To get the latest version:

```text
/plugin marketplace update pullso
```

Then start a new session, or run `/reload-plugins`. To get new versions without asking, run `/plugin`, select pullso in the **Marketplaces** tab and choose **Enable auto-update**. [CHANGELOG.md](CHANGELOG.md) lists what each version changes.

### Choose a language

PullSo writes the tour in the language Claude answers you in. That is the `language` in your Claude Code settings, or else the language you write in.

To use one language for every tour, set **Tour language** in the plugin's options: run `/plugin`, select PullSo in the **Installed** tab and choose **Configure**.

For one pull request, add a language code or name after the URL:

```text
/pullso:tour https://github.com/owner/repo/pull/123 es
```

A tour keeps its language, also after new commits. The page's own texts are translated too, the first time you use a language.

### Chapters by folder

PullSo puts files that define and use each other in the same chapter, even from different folders. To group a pull request by folder instead, say so after the URL:

```text
/pullso:tour https://github.com/owner/repo/pull/123 by folder
```

The tour keeps that choice. Ask for `by code` to go back.

## Read the tour

Each chapter starts with one sentence: what changes and why it matters. Then come the places to look at carefully, and a few short points. Open "How it works" under a point for the details.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chapter-dark.webp">
  <img src="docs/images/chapter-light.webp" alt="A chapter of the tour, marked Read carefully. One sentence says what changes and why it matters. A list shows each function and type the chapter changes, with the changed code that uses it, and a box names the two places to look at carefully.">
</picture>

- Click a chip like `H12` to jump to the change it cites.
- Mark each file as **Seen**. A chapter is reviewed when all its files are seen.
- **More context** shows 20 more lines around a change.
- Write **notes** for yourself on any change. Ask Claude to draft review comments from them.
- Ask Claude about the change you are reading, like "why does this retry twice?", without naming it: PullSo tells Claude which page and which change you have open.
- **All files** lists every file in the pull request. Filter it by path, or by the name of a function, class or rule a file changes.
- At the end, a **summary** collects what to check and your notes.

| Key | Action |
| --- | --- |
| `j` / `k` | Next / previous chapter |
| `r` | Mark the chapter reviewed and go to the next one |
| `u` | Go to the next chapter you have not reviewed |
| `n` / `p` | Next / previous change |
| `N` / `P` | Next / previous file |
| `v` | Mark the file at the top as seen |
| `?` | Show all shortcuts |

Run the command again on the same pull request to open its tour. After new commits, PullSo builds a new tour. It keeps your marks on everything the new commits did not touch. Chapters whose changes are the same keep their explanations. Claude corrects the others from what it wrote before, and the tour marks what is new since then.

The same tour on a phone:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phones-dark.webp">
  <img src="docs/images/phones-light.webp" alt="Two phones: the overview of the tour, and a chapter with its places to look at carefully and a sequence of calls.">
</picture>

## What PullSo shows

### What each change is, and who uses it

In the languages PullSo parses (see [How it works](#how-it-works)):

- Each change says which function, class, component or rule it is in, and how that changed: new, removed, a new declaration, only its body, only spacing or comments, or moved.
- Each chapter starts with a list of what it changes. A changed declaration shows what was removed and added in it. Under each item is the changed code in the pull request that uses it, with a link to that change and its chapter.
- A change's header can open the list of what it uses and what uses it, like CodeLens in an editor. One line says which other chapters' changes the chapter builds on.
- Code moved to another file shows only the edits made on the way. The whole move is folded below.
- A change that only re-indents or rewrites comments of a definition goes into the folded chapter.
- Files in other languages are read line by line, and say so. Their exported declarations get their own list in the chapter.

### Tests

- The code comes first and its tests below. A link switches the order.
- A table lists each test that the pull request adds, changes or removes, with what its assertions check. Claude writes this from the assertions, not from the test's name.
- PullSo flags tests that are focused or skipped, have no or weak assertions, only compare snapshots, or expect a different value than before.
- The overview lists changed code that no test in the pull request mentions. PullSo reads the tests. It does not run them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tests-dark.webp">
  <img src="docs/images/tests-light.webp" alt="The tests of a chapter in a table: what each added or removed test checks, with a concern that one test passes on any error.">
</picture>

### Comments

- Changes that only touch comments go into a folded chapter.
- Comments that change behavior, like `@ts-ignore` or `eslint-disable`, count as code and get a flag.
- A switch hides comment lines in the diffs. It is off by default.

### Documents, images and packages

- A changed Markdown file shows as the rendered document, with the changes marked inside it.
- It also shows what the rendered page hides from you but not from an AI agent: HTML comments, invisible characters and removed HTML.
- A changed image shows before and after.
- A changed lockfile gets a list of the packages it adds, removes, upgrades and downgrades. New major versions, install scripts and packages from outside the registry come first.
- A change to the database shows as the tables and enums it adds, removes or changes, with each column, relation, index or value that changes, and marks what puts the rows already stored at risk: a dropped table or column, a new required column without a default, a column that becomes required, a changed or redefined type, a new unique rule, check or foreign key, a removed enum value, or rows the migration deletes. PullSo compares a Prisma schema, or Drizzle's snapshots, before and after; it reads SQL, Laravel and Kysely migrations statement by statement, and says when an existing migration was edited. A schema and its migration share a chapter.

### CI and agents

- A changed GitHub Actions workflow or action gets a list of what it can do now that it could not before, and the reverse: the events it runs on, its token permissions, the secrets and third-party actions it uses. PullSo marks what needs a careful look, such as `pull_request_target`, write permissions, an action not pinned to a commit, a script downloaded and run, or text from the PR in a shell command.
- Claude Code settings, MCP server lists, plugin hooks and the tools of skills and subagents get the same list: rules that allow or deny, hooks that run commands by themselves, new servers, and a subagent that gets every tool.
- PullSo finds all of this by reading the files, not Claude, and the overview lists every such file with how many changes need a look.

### Diagrams

- The overview shows how the chapters connect: which to read first because most of the others use what they define, and which chapter calls into which. PullSo works it out from the code, not Claude, and draws it when it is small enough to help. Links that only share types are listed, not drawn.
- A pull request too big to draw chapter by chapter is split into a few parts by what its chapters use of each other, and the overview shows how the parts connect. Claude names the parts.
- A table shows which tests of the pull request reach each chapter.
- The overview lists the API changes of the whole pull request: exported definitions removed, moved or declared differently. A removed one that changed code still uses comes first.
- Each API change says what it does to code that uses it, worked out from the declarations before and after: **breaking** (removed, a new required parameter or member, a changed parameter), **only adds** (a new optional parameter or member), **compatible** (same signature, or accepts more than before) or **cannot judge** (a changed return type, a move to another file). The chapter outline shows the same mark next to each changed definition.
- Claude can add one diagram or table to a chapter when it explains better than text, for example a sequence of calls. Each step cites the code. In a sequence, PullSo checks the steps against the calls it finds in the code: it marks each step as new, changed, removed or already there, links each function or class to its definition, and marks a step it cannot find in the code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sequence-dark.webp">
  <img src="docs/images/sequence-light.webp" alt="A sequence diagram in a chapter: how Google stores a new repeating event, in five calls. Each step cites its change, and steps the pull request adds or changes are marked new or changes.">
</picture>

## How it works

1. **Fetch.** PullSo reads the pull request and its diff from the GitHub API. For very large pull requests, it uses `git`.
2. **Analyze.** Code, not the AI, splits the diff into changes, classifies the files, and finds moved code, tests and risks. In TypeScript, JavaScript (with React), Svelte, Vue, Python, PHP, Go, Rust, Java, C#, Ruby, C, C++, PowerShell, CSS, JSON, YAML, TOML, Terraform and shell scripts, it parses both versions of each changed file. So it knows which function, class or rule each change is in, and which changes use what other changes define.
3. **Group.** Code groups the changes into chapters: files that define and use each other go together, and the rest by folder. Risky chapters come first and tests sit next to their code.
4. **Narrate.** Claude names and explains each chapter through the plugin's tools. It never decides what is in the pull request.
5. **Check.** PullSo checks every citation, quote and piece of code against the diff. It sends rejected text back to Claude with the problems to fix.
6. **Show.** A small server on your computer shows the tour. The page updates while Claude writes, and it also works without JavaScript.

PullSo only reads from GitHub: it never posts anything. It keeps your tours, marks and notes on your computer, and the page and change you last looked at in each tour.

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) explains how the repository is laid out, how to run PullSo from a checkout and how to run the tests.

To report a vulnerability, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Not yet

- A standalone command-line tool that uses an Anthropic API key.
- Parsing more languages. Kotlin, Swift, SCSS and SQL are still read line by line, with regular expressions.

## License

[MIT](LICENSE) © 2026 Alejandro Rodríguez
