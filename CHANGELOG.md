# Changelog

What changes for users in each version of PullSo. Claude Code gives you a new version only when this number changes: see [Update](README.md#update).

## Unreleased

- A changed CI workflow or agent configuration gets a card with what it can do now that it could not before: the events it runs on, token permissions, secrets and third-party actions of GitHub Actions; permission rules, hooks and MCP servers of Claude Code; the tools of skills and subagents. Risky changes, such as `pull_request_target` or an action not pinned to a commit, come first.

## 0.2.0 (2026-11-27)

- PullSo now parses Go, Rust, Java, C#, Ruby, C, C++ and PowerShell too. Each change names the function, method, struct or class it is in, and uses are followed through packages, modules, namespaces, `use` and `using`, includes and `require`, so files that define and use each other share a chapter.
- PullSo now parses YAML, TOML and Terraform files too: changes name the key, variable, module or resource they are in, and Terraform changes link to the variables, outputs and modules they use. Helm templates are still read line by line.
- On a phone, a chapter with long function or class names no longer scrolls sideways: the names in its list of changes wrap between words.
- A tour made by PullSo 0.1.0 is built again the first time you open it, so Claude writes its explanations again. Your marks and notes stay.

## 0.1.0 (2026-11-26)

The first public version.

- `/pullso:tour` turns a GitHub pull request into a guided tour on a local web page: chapters of 200 to 400 lines, with the risky changes first.
- Claude writes the explanations in your Claude Code session. PullSo checks every citation, quote and piece of code against the diff.
- In TypeScript, JavaScript, Svelte, Vue, Python, PHP, CSS, JSON and shell scripts, PullSo parses the changed files. Files that define and use each other share a chapter, and the overview shows how the chapters connect.
- Tests sit below the code they test, with what each test checks and warnings for focused, skipped or weak tests.
- Generated files, lockfiles, moved code and comment-only changes are folded. Markdown shows rendered, images before and after, and each lockfile lists the packages it changes.
- Mark files as seen, write notes on any change, and keep your marks after new commits.
- Tours in any language, with a **Tour language** option.
