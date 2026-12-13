# PullSo: notes for agents

PullSo is a Claude Code plugin that turns a large GitHub pull request into a guided tour. Read `README.md` for what it does, and `CONTRIBUTING.md` for how the repository is laid out and how a tour is made.

## Rules

- Everything in this repository is in English: code, comments, UI texts, commit messages, branch names, PR text and docs.
- There is no build. Do not add a bundler, a compile step, committed build output or a frontend framework. Node 26 runs the TypeScript in `plugin/src` directly, so use only erasable syntax (no `enum`, `namespace` or constructor parameter properties) and import local files with their `.ts` extension.
- `plugin/` is exactly what Claude Code installs. Only files the plugin needs at runtime go there; tests, fixtures and scripts stay outside it.
- `plugin/src/mcp/start.ts` and `packages.ts` run before the plugin's packages may exist: they import only `node:` modules. Keep it that way.
- Question every new dependency and prefer what Node and the browser already do. Runtime packages go in `plugin/package.json` with exact versions (`npm install --save-exact --prefix plugin <package>`); commit `plugin/package-lock.json` with it. Claude Code installs them with `--ignore-scripts`, so a runtime package must not need an install script. Development tools go in the root `package.json`.
- Do not change the plugin's version in a pull request: users get a new PullSo only when a release changes it (see "Release a version" in `CONTRIBUTING.md`). Do not edit `CHANGELOG.md` either: for each change users will notice, add a one-line list item to a new file `changelog.d/<branch>.md` (see `changelog.d/README.md`). A release moves them into `CHANGELOG.md`.

## Pages

- The server renders every page (`plugin/src/views`, with `html` from `hono/html`). Interpolated values are escaped. `raw()` is only for HTML our own code builds from escaped parts (see `rich` and `keys` in `views/html.ts`); never pass PR text, file contents or narration to it. The two exceptions are rendered on purpose and go into a shadow root: diffs from `renderPatch` (`views/diff.ts`), and Markdown from `views/prose.ts`, which sanitizes with GitHub's schema. Anything new that renders file contents goes through that sanitizer too, and must show what rendering hides (comments, invisible characters, removed HTML).
- Pages carry a Content Security Policy (`PAGE_CSP` in `server/index.ts`): only our own scripts, styles and images, plus `data:` images. No inline scripts, no `hx-on` (it needs `eval`), and nothing loaded from another origin; repository images go through the `raw` route, which serves only image types, with a sandbox policy.
- Interface texts live in `UI_STRINGS` (`plugin/src/core/ui-strings.ts`), in English. Views read them through `texts.t()`; do not hard-code interface text in a view. Claude translates them at runtime for other languages.
- Every page must work with JavaScript turned off: plain links, and forms with `method` and `action` that answer with a 303 redirect. htmx only improves that, by swapping `#shell` in place (`inPlace` in `views/html.ts`).
- The browser runs htmx 4, not htmx 2, and many htmx 2 habits are wrong in it (for example, attributes are no longer inherited unless marked `:inherited`). Read `plugin/node_modules/htmx.org/dist/skills/htmx-guidance.md` before writing htmx attributes, and run `node plugin/node_modules/htmx.org/dist/scripts/upgrade-check.js plugin/src plugin/static` after.
- In-place updates morph the new HTML into the page, matching elements by `id`. Keep ids stable for elements that hold state. A diff's id includes a hash of its content, so a changed diff is replaced and an unchanged one keeps its shadow root.
- `plugin/static/app.js` is the only script we write for the browser. Keep it small, plain JavaScript with JSDoc types; `npm run typecheck` checks it.
- The server answers only on `127.0.0.1`, `localhost` and `[::1]`, and form posts need a same-origin `Origin` header (`hono/csrf`). Tests that post forms must send one.

## Checking your work

- `npm test` runs the core, MCP, server and page tests in a few seconds, with no browser. Page tests validate the HTML with html-validate.
- `npm run test:e2e` runs the browser tests (Playwright). Set `PULLSO_CHROMIUM` to a Chromium binary if Playwright's own is not installed.
- `test/e2e/checks.test.ts` opens every page of every fixture tour and fails on anything axe-core finds against WCAG 2.2 AA (light, dark and phone), sideways scrolling at 390, 748 or 1280 px, text cut off, or a keyboard stop without a visible focus. Save a new fixture there too, so its pages are checked.
- `npm run typecheck` must pass.
- After changing the analysis (classification, hunks, chapters, the syntax analysis, uses, calls, tests), run `npm run bench`. It builds the tours of 18 public pull requests in many languages (`bench/prs.json`) with git, no GitHub API, and compares them with `bench/results.json`: say in the pull request what changed and why. When the change is intended, run `npm run bench -- --update` and commit `bench/results.json` with it. It needs network access the first time; later runs use the cache in `~/.cache/pullso-bench`.
- Add a page test for new markup and a browser test for new behavior in the page. `test/fixtures/demo-tour.ts` has a small tour with code, tests, comments, a lockfile and narration; `test/fixtures/docs-tour.ts` has one with Markdown, agent instructions, images and a lockfile whose packages change; `test/fixtures/symbols-tour.ts` has one read with the syntax analysis (async: it loads the grammars), with changed declarations, uses and calls across chapters, moves, a file that is not parsed, and a narration whose sequence follows those calls (`narrateApiChapter`); `test/fixtures/parts-tour.ts` has one too big to draw chapter by chapter, which the overview splits into three parts; `test/fixtures/schema-tour.ts` has one that changes a Prisma schema and adds its migration, with every risky kind of change; `test/fixtures/drizzle-tour.ts` (async, like the schema tour) has one that changes Drizzle tables and adds the migration and snapshot drizzle-kit generates for them; `test/fixtures/ci-tour.ts` has one that changes a workflow, Claude Code settings, an MCP server list and a skill (async: it loads the YAML grammar).
- After changing a page, look at it: `npm run demo` serves the sample tour on `http://127.0.0.1:4410`; take screenshots in light and dark mode and at phone width.
