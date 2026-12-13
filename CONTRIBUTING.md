# Contributing to PullSo

This page explains how PullSo is built and how to work on it. [README.md](README.md) explains what it does.

## Set up

You need Node.js 26 (see `.node-version`) and npm.

```sh
npm install         # dev tools, then plugin/'s runtime packages
npm test            # core, MCP, server and page tests, no browser
npm run test:e2e    # browser tests with Playwright's Chromium, and checks of every page (axe-core, widths, focus)
npm run typecheck   # the Node code, the browser tests and plugin/static/app.js
npm run demo        # sample tours on http://127.0.0.1:4410
npm run bench       # tours of 18 public pull requests, compared with the last accepted run
```

`npm run test:e2e` needs Chromium. Run `npx playwright install chromium` once, or set `PULLSO_CHROMIUM` to a Chromium binary.

Try the plugin from a checkout without installing it:

```sh
claude --plugin-dir plugin
```

Environment variables:

- `PULLSO_HOME`: where the store and the git cache live. The default is your OS cache folder.
- `PULLSO_PORT`: the server port. The default is 4317. Every PullSo process reads the same store, so a session reuses the server another one started, but only when it runs the same code (`/api/health` answers a hash of it). A session started before you changed or updated the plugin keeps its old server, so a newer one takes the next free port. Close old sessions to get 4317 back.

[CLAUDE.md](CLAUDE.md) holds the rules for agents that work on the code. They apply to people too.

## Pull requests

Work happens on branches, with a pull request to `main`. GitHub Actions runs the type check, `npm test` and the browser tests on every pull request (`.github/workflows/test.yml`).

A pull request changes neither the version nor CHANGELOG.md. If users will notice the change, add a file named after the branch to [changelog.d](changelog.d/README.md), with one list item for each change. Pull requests that are open at the same time then never conflict over the changelog.

## Release a version

Claude Code gives users a new PullSo only when the version in `plugin/.claude-plugin/plugin.json` changes. Until then they keep the copy they have, so `main` can hold work that is not released yet.

1. Choose the next version. While PullSo is 0.x, raise the middle number for new features and for changes users must act on, and the last number for fixes.
2. Set it in the plugin's package files and in `plugin.json`:

   ```sh
   npm version <version> --prefix plugin --no-git-tag-version
   ```

   Then change `version` in `plugin/.claude-plugin/plugin.json` by hand.
3. Move the notes into CHANGELOG.md. `npm run changelog` checks the fragments in `changelog.d` and prints the notes; `npm run changelog -- <version>` writes them under `## <version> (<date>)`, in the order the fragments were committed, and deletes the fragments. Reorder or reword the lines in CHANGELOG.md if the release needs it.
4. Check: `npm run typecheck`, `npm test`, `npm run test:e2e`, `claude plugin validate --strict .` and `claude plugin validate --strict plugin`.
5. Merge to `main`. Tag the merge commit and push the tag: `git tag v<version> && git push origin v<version>`.
6. On GitHub, create a release from the tag, with that version's CHANGELOG section as its notes.

`npm test` checks that `plugin.json`, the package files and CHANGELOG.md agree on the version, and that every fragment is a list of one-line items. The version stays only in `plugin.json`, not in `.claude-plugin/marketplace.json`.

## Repository layout

| Path | What it holds |
| --- | --- |
| `plugin/` | Everything Claude Code installs, and nothing else. |
| `plugin/src/core` | Diff parsing, file classes, risks, chapters, the narration schemas and validator, the store, and `TourService`. No LLM code. |
| `plugin/src/core/syntax` | The syntax analysis: tree-sitter grammars, what each language defines and uses, and how definitions changed. |
| `plugin/src/server` | The Hono app: pages, forms, live updates, static files and a JSON API under `/api`. |
| `plugin/src/views` | The pages, as `html` templates from `hono/html`. They escape values by default. |
| `plugin/src/mcp` | The MCP server and the tools that the skill and the narrator call. |
| `plugin/skills`, `plugin/agents` | The `/pullso:tour` skill and the `pullso:narrator` agent. |
| `plugin/static` | CSS, the icon, and `app.js`, the only script we write for the browser. |
| `test/` | Unit, server and page tests. Browser tests are in `test/e2e`. |
| `.github/workflows` | The tests that GitHub Actions runs on every pull request. |
| `docs/images` | The screenshots in `README.md`, from a tour of a public pull request. |
| `scripts/` | `postinstall.ts`, which installs `plugin/`'s packages, `demo.ts`, which serves the sample tours, `changelog.ts`, which gathers the release notes, and `bench.ts`, which builds the tours of the pull requests in `bench/`. |
| `changelog.d/` | What users will notice in the next release, one file per pull request. |
| `bench/` | The public pull requests `npm run bench` builds (`prs.json`) and what the analysis found in them last time (`results.json`). |
| `.claude-plugin/marketplace.json` | Makes this repository a plugin marketplace. |

## No build

Nothing is built or bundled:

- Claude Code installs the plugin by copying `plugin/`. Because it holds a `package-lock.json`, Claude Code also installs its packages with npm.
- Node runs the TypeScript sources directly.
- The browser gets plain CSS, one script and htmx from `node_modules`.

Claude Code does not install packages for a plugin it loads in place (`--plugin-dir`, or a marketplace added from a local folder). So the MCP server starts from `plugin/src/mcp/start.ts`, which uses only Node's own modules. It runs `npm ci` in `plugin/` when a package is missing or at another version, and then loads the server.

Runtime packages go in `plugin/package.json`, at exact versions:

```sh
npm install --save-exact --prefix plugin <package>
```

Commit `plugin/package.json` and `plugin/package-lock.json` together. Development tools go in the root `package.json`.

## How a tour is made

1. **Fetch.** The pull request and its diff come from the GitHub REST API. Above 300 files or 20,000 lines, the API refuses the diff. PullSo then fetches the base and head commits into a cached bare repository and runs `git diff` from their merge base.
2. **Analyze.** The diff becomes hunks. Each file gets a class (code, test, docs, config, generated, lockfile, vendored or binary) from its path, its header and the repository's `.gitattributes`. PullSo finds:
   - moved code and changes that only touch whitespace or comments;
   - risks, such as migrations, deleted data, auth or money code, skipped or focused tests, suppressed checks, exported API changes, dependency and CI changes, files that steer AI agents and invisible characters;
   - the packages in each changed lockfile;
   - the test cases in test files (JavaScript, TypeScript, Python, Go, Ruby, Java, Kotlin, C#, Rust, Swift, PHP and Elixir), with their assertions and warnings;
   - the definitions each change is in, for the parsed languages (see [Syntax analysis](#syntax-analysis)). Other files are read line by line, with regular expressions.
3. **Group.** Hunks become chapters of up to 400 lines: in parsed code, files that define and use each other go together (see [Syntax analysis](#syntax-analysis)); the rest follow the folder tree. Risky chapters come first, tests sit next to the code they test, and definitions come before their uses; when two chapters use each other, the one that leaves fewer uses ahead of their definition goes first. A chapter under 80 lines joins the closest one by folder with the same risk, and between two as close, the one in the same language stack (web front end, PHP, Python…). Generated files, lockfiles, vendored and binary files, and moved code go into folded chapters at the end.

   The overview shows how the chapters connect (`core/structure.ts`): the chapters most of the others use go first as a base, and links that call into another chapter are drawn, laid out by ELK on the server. When more than 12 chapters have links, they are grouped into parts by what they use of each other (`core/parts.ts`, Louvain communities, not folders), and the same is shown for the parts. The index lists the parts, and the narrator names them in the overview.

   The analysis also records the calls between changed definitions, on any line of the caller and on both sides of the PR (`calls` on the tour). The narrator gets those of its chapter to build a sequence from, and `core/sequence.ts` reads a sequence against them: the definition each participant names, whether each step is new, changed, removed or already there, and which step no call backs.
4. **Narrate.** The `/pullso:tour` skill hands the tour to `pullso:narrator` subagents (Sonnet) through the plugin's MCP tools. For a large pull request, one narrator fixes the grouping first. Then several narrate batches of chapters in parallel, and a last one writes the overview.
5. **Validate.** Every submission goes through the validator in `plugin/src/core`:
   - cited hunks must exist and belong to the chapter;
   - quotes must appear in the cited hunks;
   - code in backticks must be in the diff, or for a test note, in that test's file;
   - every added or changed test needs a note.

   The validator returns rejected submissions to Claude with the exact problems. Style problems, and a sequence step between two changed definitions with no call between them, only get warnings; the page marks such a step as not seen in the code.
6. **Serve.** A Hono server on `127.0.0.1` renders every page as HTML over a local SQLite store. Diffs and Markdown are rendered on the server too, into declarative shadow DOM. In the browser, htmx 4 updates the page in place when the narration changes. Every link and form also works without JavaScript.

## How the narration is written

The narration is read in layers. A chapter opens with one sentence on what changes and why it matters. Then come the places to look at carefully and a few short points. The details of a point fold under "How it works".

The narrator follows plain-language rules that work in any language:

- one idea per sentence;
- 20 words or fewer per sentence, and never more than 30;
- at most two identifiers in a sentence;
- no retelling of the diff.

Each chapter also has a word budget: about 60, 140 and 180 words for chapters to skim, read, and read carefully. PullSo counts words with `Intl.Segmenter` and warns the narrator when a chapter goes over. It never rejects a chapter for its style.

## Languages

PullSo chooses the language of a tour in this order:

1. a language named in the command;
2. the language that the pull request's tour already has;
3. the **Tour language** option (`userConfig` in `plugin/.claude-plugin/plugin.json`);
4. the language Claude replies in.

The skill gets the option as `${user_config.language}` and passes it to `prepare_tour`. When the option is not set, Claude Code leaves the placeholder as it is, and PullSo ignores it. The option does not go through `.mcp.json`, because Claude Code does not load an MCP server config that uses an option that is not set.

All interface texts are in English, in `plugin/src/core/ui-strings.ts`. The first time someone uses another language, the narrator translates them with the `read_ui_strings` and `submit_ui_strings` tools. PullSo checks that each translation keeps its placeholders, plural forms and code, and stores it with the tours. When an English text changes, only that text is translated again.

## Syntax analysis

For TypeScript, TSX, JavaScript (JSX too), Svelte, Vue, Python, PHP, Go, Rust, Java, C#, Ruby, C, C++, PowerShell, CSS, JSON, YAML, TOML, Terraform (and other HCL) and shell scripts, PullSo parses both versions of each changed file:

1. **Read.** `TourService` reads the base (the merge base) and head of each changed file up to 1 MB, for at most 400 files: a few GraphQL queries (sizes first, then contents in batches), or one `git cat-file --batch` when the diff came from local git. Without a token it reads only small pull requests, one request per file.
2. **Parse.** `web-tree-sitter` runs the grammars as WebAssembly: TypeScript, TSX, JavaScript, Python, PHP, Go, Rust, Java, C#, Ruby, C++, PowerShell, CSS and Bash from `@vscode/tree-sitter-wasm`, plus the Svelte, HTML, JSON, YAML, TOML and HCL grammars. Nothing is compiled at install. `plugin/package.json` pins the native `tree-sitter` package that some grammars name as an optional peer (`overrides`), so npm installs them side by side; PullSo never loads it. Vue files are split with the HTML grammar, and their script, template expressions and style are parsed as TypeScript and CSS. C files and headers are parsed as C++, except a `.h` file with Objective-C in it. The grammar does not expand macros, so when a C or C++ file has errors it is parsed again with the macros that stand for keywords or attributes blanked out (`FMT_CONSTEXPR inline int f()`, `int g() const LIFETIMEBOUND;`), and the parse that reads more lines is kept.
3. **Extract** (`syntax/extract.ts`, `syntax/components.ts`, and a file per language for the others: `syntax/go.ts`, `rust.ts`, `java.ts`, `csharp.ts`, `ruby.ts`, `cpp.ts`, `powershell.ts`). Definitions are what a reviewer looks things up by: top-level declarations, class and namespace members, struct fields, `impl` blocks, Go methods by their receiver type, C++ methods defined outside their class, macros, a component and its props, CSS rules and custom properties, JSON, YAML and TOML keys three levels deep (in a file of several YAML documents, each key starts with its document's Kubernetes `kind/name`), and Terraform's variables, locals, outputs, modules, resources and data sources. Nothing inside a function body. A YAML file the parser cannot read that has `{{` or `{%` tags is a Helm or Jinja template: it is read line by line. Each one gets its declaration without the body, and hashes of its text with and without comments and spacing, and without its members. Imports and the names that added lines use are read too.
4. **Compare** (`syntax/compare.ts`). Definitions of both versions are paired by kind and qualified name. Each changed one is added, removed, has a new declaration, only a new body, only new spacing or comments, or moved (in the file, or to another file), with or without edits.
5. **Link** (`syntax/links.ts`). Hunks are cut between definitions in modified files, so each piece names what it changes (`hunk.symbols`). A use is followed through its import, the enclosing class or the same file to the symbol another hunk changes (`tour.uses`); in the languages that have them, also through Go packages, Rust module paths, Java packages and C# namespaces, Ruby constants, and the files that `#include`, `require` and dot-sourcing bring in. A C function declared in an unchanged header is found in its source file. In Terraform, a module is the files of one folder: `var.region` and `aws_vpc.main` name blocks of that folder, a `module` block's arguments set the variables of the folder its local `source` names, and `module.vpc.id` reads that folder's output. A match by name alone is kept only for distinctive names, and is marked `doubtful`: it never orders chapters or draws map arrows.

The symbols replace the regular expressions for these files: exported API changes, a removed definition the pull request still imports, the order of chapters, the chapter map and the names tests mention. Where the parser stumbles, the hunk is marked `uncertain`. A hunk whose definitions only changed spacing or comments folds like a comment-only change, unless a changed comment is a directive (`@ts-ignore`, `eslint-disable` and the like). A definition moved with edits keeps just the edits (`symbol.edits`), as a small diff with the line numbers of the files.

The pages show this in one place per question (`views/symbols.ts`): each hunk's head names its outermost definition, with closed "uses" and "used by" lists; each chapter opens with an outline of what it changes, where a row holds the changed declaration and the changed code that uses it; the overview lists the API changes of the whole pull request; and **All files** finds a file by a definition's name. Declarations from files that were not parsed keep their own list, since what uses them is unknown. `test/fixtures/symbols-tour.ts` is a tour read this way, and `npm run demo` serves it.

**Chapters by symbol.** In parsed pull requests, chapters are cut by what the changes define and use (`symbolGroups` in `chapters.ts`): files whose changes define and use each other share a chapter, whatever their folders, after ClusterChanges (Barnett et al., 2015). Each link is weighed by how a change uses a definition (inheritance, call, type, reference, import) and damped for definitions many files use; links join files strongest first while the chapter stays under `CHAPTER_MAX`, and high-risk files only join each other. Files no link joins are packed by folder. On 22 pull requests with several chapters, it kept 63 % instead of 41 % of the links between files inside one chapter (36 % instead of 21 % on larger private ones), with the same number and size of chapters; uses read before their definition went from 15 to 1, and arrows between chapters from 11 to 5 (219 to 170). On the private ones, uses read before their definition rose from 68 to 80: risky chapters go first even when they use code from a calmer one, and chapters joined by symbol can use each other. A user who wants chapters by folder only asks for it (`/pullso:tour <url> by folder`); the skill passes `grouping: "folders"` to `prepare_tour`, which builds the chapters again and records it on the tour (`tour.grouping`), so the PR's tour keeps it after new commits too.

To add a language: add its `.wasm` grammar package (no install script), an extractor with its tree shapes, its extension in `syntax/index.ts`, and fixtures in `test/core/syntax.test.ts`. Then try it on a few real pull requests of a public repository in that language.

## Security

- The server answers only on `127.0.0.1`, `localhost` and `[::1]`, and form posts must come from the same origin.
- Every page has a Content Security Policy. It only allows PullSo's own scripts, styles and images.
- Markdown is sanitized with GitHub's rules. Remote images do not load.
- Repository images and the diagrams of Markdown files are served as inert files or `data:` images, so an SVG cannot run scripts. PullSo's own diagrams are HTML built from escaped text.
