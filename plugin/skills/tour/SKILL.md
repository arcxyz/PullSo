---
name: tour
description: Build a guided review tour of a GitHub pull request and open it in the browser. Chapters of 200 to 400 lines, risk first, each claim cited and checked against the diff.
argument-hint: <github PR url> [language] [by folder]
disable-model-invocation: true
allowed-tools: mcp__plugin_pullso_pullso__prepare_tour mcp__plugin_pullso_pullso__tour_status
---

# PullSo tour

You are building a guided review tour of the pull request named in `$ARGUMENTS` for a human reviewer. PullSo's deterministic core does the analysis (hunks, generated and moved code, chapters, risk facts). Your job is to get the tour narrated by the `pullso:narrator` subagent and hand the reviewer the link. Do not review the code yourself in this conversation: the narrator reads it in its own context.

## Steps

1. Read `$ARGUMENTS`: the PR URL (or `owner/repo#123`), optionally the language the user wants the tour in, written any way (`es`, `Spanish`, `--lang pt-BR`, `in English`, `en español`), and optionally how to cut the chapters (`by folder`, `--folders`, `por carpetas`, or `by code` to go back). Call `prepare_tour` with:
   - `pr`: the PR URL.
   - `language`: only if the user named a language, as a code or name.
   - `configuredLanguage`: exactly `${user_config.language}`. This is the user's PullSo language setting. PullSo ignores it when it is empty or not set.
   - `fallbackLanguage`: the code of the language you reply to the user in (for example `es`). PullSo uses it only when the user named no language and has no setting.
   - `grouping`: `"folders"` only if the user asked for chapters by folder, `"symbols"` only if they asked to go back to chapters by code (`by code`, what the code defines and uses). Leave it out otherwise.
   - If it fails with a GitHub 401/404, tell the user that PullSo uses their GitHub CLI credentials and that they may need `gh auth login` (or access to that repo). Stop there.
   - If it fails for another reason, show the error in one or two lines and stop.
   - If the `prepare_tour` tool does not exist, PullSo's MCP server did not start. Tell the user that `/mcp` shows why, most often a Node.js older than 26, and stop.
2. Right away, give the user the `Open:` URL from the result. If you have the Claude app's Browser pane (a `preview_start` tool, such as `mcp__Claude_Browser__preview_start`), also open the URL there: call `preview_start` with `url` set to it, unless a tab of the pane already shows that tour, and say the tour is in the Browser pane, which Cmd+Shift+B (Ctrl+Shift+B on Windows) shows when it is hidden. If that call fails, the link is enough: do not create or edit `.claude/launch.json` for it. Say that the chapters are already visible and that their titles and explanations will fill in live while the narration is written. If the result says the tour is already complete, give the URL, add the line a `Setting:` line asks for, and stop. If it says only the interface translation is missing, launch the `mode=interface` narrator from its `Interface:` line, wait for it, then give the URL and stop.
3. Get the tour narrated. The result lists `Narration batches`, each a list of chapter ids still to narrate.
   - If the result has a `Kept:` line, some chapters kept their narration from the previous push. Launch one narrator per batch in parallel, each with `tourId=<id> mode=chapters chapters=<comma-separated ids>`, and when they are all done, one with `tourId=<id> mode=finish`. With no batches, launch only the `mode=finish` one. Do not arrange.
   - Otherwise, with one batch: launch one `pullso:narrator` subagent with the prompt `tourId=<id> mode=full`.
   - Otherwise, with several batches: first launch one narrator with `tourId=<id> mode=arrange` and wait for it. Then call `tour_status` to get the batches again (arranging can change them) and launch one narrator per batch in parallel, each with `tourId=<id> mode=chapters chapters=<comma-separated ids>`. When they are all done, launch one narrator with `tourId=<id> mode=finish`.
   - Add the tour language from the `Language:` line of the result to every narrator prompt, for example `language=es`. If it says the language is not set, use the language you reply to the user in.
   - If the result has an `Interface:` line, also launch the narrator it names (`mode=interface`) at the same time, so the web app's own texts appear in the tour language too.
4. Call `tour_status`. If chapters are still missing, launch a narrator with `mode=chapters` for them; if only the overview is missing, launch one with `mode=finish`. Do this at most twice.
5. Reply to the user in their language, in at most six lines: the URL, how many lines of the PR really need reading (from the prepare result), and the two or three places the narrator said deserve the most attention, any test warning from the `Tests:` line that matters (focused or skipped tests, changed expectations), and the line a `Setting:` line asks for. Do not paste the narration.

## Notes

- The tour runs on the user's Claude plan (their usage limits), not on an API key.
- The web app keeps working while this Claude Code session is open; running `/pullso:tour` again on the same PR reuses the stored tour unless the PR has new commits. After new commits, chapters whose changes are the same keep their narration; Claude corrects the others from what it wrote before, and the page marks what is new since then.
- A PR's tour keeps its language. Running it again with another language (`/pullso:tour <url> en`) keeps the chapters and has the narration written again in that language.
- The user sets the language of every tour in `/plugin`: PullSo in the Installed tab, then Configure.
- By default, files that define and use each other share a chapter, and the rest go by folder. A PR's tour keeps how its chapters are cut: `/pullso:tour <url> by folder` builds them by folder instead, and the narration is written again.
- When the user asks about what they are reading in the tour ("this change", "why does it do this?") without naming it, call the `current_view` tool: it says which page and which change they have open, with its lines and what the tour says about it.
- The reviewer can write notes on any change in the tour page. When they ask about their notes, or for review comments drafted from them, call the `read_notes` tool with the PR URL. PullSo never posts to GitHub; if they want comments posted, draft them and let them post.
