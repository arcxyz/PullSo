# Security policy

## Report a vulnerability

Please do not open a public issue. Report it privately on GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Only you and the maintainer see the report, so it can be discussed and fixed there before it is made public.

Say which version of PullSo you use (`/plugin` shows it), what an attacker can do, and how to reproduce it.

## Supported versions

Only the latest release gets fixes. [Update](README.md#update) to get them.

## What to look at

PullSo runs on your computer, with your GitHub credentials, and shows text that anyone who can open a pull request wrote. These parts matter most:

- **The local server.** It answers only on `127.0.0.1`, `localhost` and `[::1]`, and its forms need a same-origin `Origin` header. Another website or another user of your computer should not be able to read your tours or change your marks.
- **Pull request content on the page.** Diffs, file contents, Markdown, pull request text and Claude's narration are escaped or sanitized, and pages carry a strict Content Security Policy. Content that runs a script, loads something from another origin or hides text from you is a vulnerability.
- **Your GitHub token.** PullSo takes it from `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`, and only reads from GitHub. It should never post anything, write the token to disk or send it anywhere but the GitHub API.
- **The narration checks.** PullSo checks every citation, quote and piece of code that Claude writes against the diff. A way to make the tour show code that is not in the pull request counts too.
