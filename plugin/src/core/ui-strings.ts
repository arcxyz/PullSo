/**
 * Every text the tour UI shows, plus the deterministic texts the core writes (chapter titles
 * and reasons, fact details). English is the only language in this repository: for any
 * other tour language, Claude translates this catalog once and PullSo stores the result.
 *
 * Syntax: `{name}` inserts a value and `{count, plural, one {# file} other {# files}}`
 * picks a form by number (`#` is the number; categories follow Intl.PluralRules, `=0` matches
 * exactly). Text between backticks is shown as code and is never translated.
 */
export const UI_STRINGS = {
  'app.tagline': 'Guided tours for reviewing large pull requests. Start one in Claude Code with `/pullso:tour <PR URL>`.',
  'app.loading': 'Loading…',
  'app.skip': 'Skip to content',
  'home.empty': 'No tours yet.',
  'home.recent': 'Recent tours',
  'tour.loading': 'Loading the tour…',
  'tour.missing.title': 'No tour yet',
  'tour.missing.body': 'There is no tour for this PR yet. Run `/pullso:tour {url}` in Claude Code; this page shows the tour as soon as it is ready.',
  'tour.missing.home': 'All tours',
  'tour.error': 'Could not load the tour: {message}',

  'status.prepared': 'Prepared',
  'status.narrating': 'Being written',
  'status.ready': 'Ready',
  'sidebar.writing': 'Writing · {done}/{total}',
  'sidebar.writing.hint': 'Claude is writing the narration; this page updates by itself',
  'sidebar.ready': 'Tour ready',
  'sidebar.budget': 'Lines by attention',
  'sidebar.careful': '{count} careful',
  'sidebar.read': '{count} read',
  'sidebar.skim': '{count} skim',
  'sidebar.folded': '{count} folded',
  'sidebar.careful.hint': '{count, plural, one {# line} other {# lines}} to read carefully',
  'sidebar.read.hint': '{count, plural, one {# line} other {# lines}} to read',
  'sidebar.skim.hint': '{count, plural, one {# line} other {# lines}} to skim',
  'sidebar.folded.hint': '{count, plural, one {# folded line} other {# folded lines}}',
  'sidebar.progress': 'Reviewed {done} of {total, plural, one {# chapter} other {# chapters}} · {doneLines} of {totalLines} lines',
  'sidebar.chapters': 'Chapters',
  'sidebar.overview': 'Overview',
  'sidebar.foldedSection': 'Folded',
  'sidebar.reviewed': 'Reviewed',
  'sidebar.notReviewed': 'Not reviewed',
  'sidebar.keys': '`j` `k` next / previous · `r` reviewed · `?` all shortcuts',
  'sidebar.partly': 'Partly reviewed',
  'sidebar.summary': 'Summary',
  'sidebar.files': 'All files',
  'sidebar.changed': 'Changed since you reviewed it',
  'keys.title': 'Keyboard shortcuts',
  'keys.chapters': '`j` `k` next / previous chapter',
  'keys.reviewed': '`r` mark the chapter reviewed and go on',
  'keys.unreviewed': '`u` next chapter not reviewed yet',
  'keys.hunks': '`n` `p` next / previous change',
  'keys.files': '`N` `P` next / previous file',
  'keys.seen': '`v` mark the file at the top as seen',
  'keys.help': '`?` show or hide these shortcuts',
  'sidebar.lines': 'Lines',
  'sidebar.lineCount': '{count, plural, one {# line} other {# lines}}',

  'risk.high': 'High risk',
  'risk.medium': 'Medium risk',
  'risk.normal': 'Normal',
  'risk.low': 'Low risk',
  'attention.careful': 'Read carefully',
  'attention.normal': 'Read',
  'attention.skim': 'Skim',
  'attention.folded': 'Folded',

  'overview.by': 'by {author}',
  'pr.open': 'open',
  'pr.closed': 'closed',
  'pr.merged': 'merged',
  'overview.draft': '{state} (draft)',
  'overview.narratedIn': 'Narrated in {language}',
  'overview.budget': 'Attention budget',
  'overview.headline': 'Of **{changed}** changed lines, **{review}** are worth reading, and **{risk}** of those sit in chapters that need care.',
  'overview.folded': '{noise, plural, one {# line is} other {# lines are}} in generated, lock, vendored or binary files and {mechanical, plural, one {# is} other {# are}} moved, whitespace-only or comment-only; PullSo folds them but nothing is hidden.',
  'overview.testShare': '{tests} of the lines worth reading are tests.',
  'overview.intent': 'Why this PR exists',
  'overview.behavior': 'What behaves differently',
  'overview.mayBreak': 'What could break outside the diff',
  'overview.notVerified': 'Not verified',
  'overview.pending': 'Claude is writing the tour: {done} of {total, plural, one {# chapter} other {# chapters}} explained so far. The chapters and their diffs are ready to read now.',
  'overview.description': 'Description from the PR',
  'overview.description.hint': 'Written by the author or their agent; the tour checks it against the code',
  'overview.description.empty': 'Empty.',
  'overview.checks': 'What PullSo checked',
  'overview.check.coverage': 'Every one of the {hunks} hunks is in exactly one of {chapters} chapters (verified).',
  'overview.check.coverageMismatch': 'Only {covered} of the {hunks} hunks are in a chapter. This is a PullSo bug.',
  'overview.check.citations': 'Every citation in the narration points to a real hunk; quotes and `code` mentions were matched against the diff text.',
  'overview.check.noise': 'Generated, lock, vendored and binary files were detected from file names, headers and .gitattributes, not by the LLM.',
  'overview.check.moved': 'Moved code was detected by matching changed lines across the PR, ignoring whitespace.',
  'overview.check.tests': 'Test cases, their assertions and their warnings were found by reading the test code, not by running it.',
  'overview.check.comments': 'Comment-only changes were folded. Comments that change behavior, such as `@ts-ignore` or `//go:build`, count as code.',
  'overview.check.syntax': 'What each change defines, and which other changes use it, was found by parsing {parsed} of {total, plural, one {# changed code file} other {# changed code files}}. A use matched by name alone links nothing.',
  'overview.check.limits': 'It did not run the tests or build the code, and it read whole files only for the code it parses and the test files, Markdown files, lockfiles, schema files, migrations, CI workflows and agent settings the PR changes. The narration says what it could not verify instead of saying “all good”.',
  'overview.tests': 'What the tests cover',
  'overview.tests.counts': 'Tests in this PR: added {added}, changed {changed}, removed {removed}.',
  'overview.tests.none': 'This PR adds, changes or removes no tests.',
  'overview.tests.warnings': '{count, plural, one {# test has a warning} other {# tests have warnings}}; see their chapters.',
  'overview.tests.untested': 'No test in this PR mentions, imports or sits next to these changed files:',
  'overview.tests.allMentioned': 'Every changed code file is mentioned, imported or paired by at least one test in this PR.',
  'overview.tests.caveat': 'Mentioned is not covered: PullSo reads the tests, it does not run them.',
  'overview.start': 'Start with the first chapter',
  'overview.careful': 'Read these carefully',
  'overview.careful.none': 'No chapter is marked to read carefully.',
  'overview.api': 'API changes',
  'overview.api.intro': 'Exported definitions this PR removes, moves or declares differently.',
  'overview.api.stillUsed': 'still used in {count, plural, one {# file} other {# files}}',
  'api.level.breaking': 'Can break callers:',
  'api.level.additive': 'Adds:',
  'api.level.compatible': 'Compatible:',
  'api.level.unknown': 'Cannot tell:',
  'api.count.breaking': '{count, plural, one {# can break code that uses it} other {# can break code that uses them}}',
  'api.count.unknown': '{count, plural, one {# PullSo cannot judge} other {# PullSo cannot judge}}',
  'api.count.additive': '{count, plural, one {# only adds} other {# only add}}',
  'api.count.compatible': '{count, plural, one {# keeps its signature} other {# keep their signature}}',
  'api.reason.removed': 'removed',
  'api.reason.added': 'new',
  'api.reason.moved': 'moved from another file, so importers of the old path break unless it re-exports it',
  'api.reason.param-added': '{count, plural, one {new required parameter} other {new required parameters}} {names}',
  'api.reason.param-added-optional': '{count, plural, one {new optional parameter} other {new optional parameters}} {names}',
  'api.reason.param-removed': '{count, plural, one {parameter} other {parameters}} {names} removed',
  'api.reason.param-required': 'parameter {names} is now required',
  'api.reason.param-changed': 'parameter {names} changed type or name',
  'api.reason.param-widened': 'parameter {names} accepts more than before',
  'api.reason.static-changed': 'it is now called another way (static changed)',
  'api.reason.return-changed': 'what it returns, or its modifiers, changed',
  'api.reason.member-added': '{count, plural, one {new required member} other {new required members}} {names}',
  'api.reason.member-added-optional': '{count, plural, one {new optional member} other {new optional members}} {names}',
  'api.reason.member-removed': '{count, plural, one {member} other {members}} {names} removed',
  'api.reason.member-required': '{count, plural, one {member} other {members}} {names} now required',
  'api.reason.member-changed': '{count, plural, one {member} other {members}} {names} changed type',
  'api.reason.same-signature': 'same signature; only names or layout changed',
  'api.reason.other': 'the declaration changed in a way PullSo cannot judge',
  'overview.api.more': '{count, plural, one {# more} other {# more}}',
  'overview.news': 'Since the previous tour, at commit `{commit}`, Claude wrote new explanations for {count, plural, one {# chapter} other {# chapters}}. What is new is marked:',
  'news.badge': 'Updated',
  'news.since': 'New or reworded since commit {commit}',
  'news.chapter': 'New since {commit}',
  'news.updated': 'Updated since {commit}',
  'overview.changed': 'New commits changed {count, plural, one {# file} other {# files}} you had already seen. Their new changes show as not reviewed:',

  'chapter.size': '{lines, plural, one {# line} other {# lines}} · {files, plural, one {# file} other {# files}}',
  'chapter.testLines': '{count, plural, one {# line of tests} other {# lines of tests}}',
  'chapter.code': 'Code',
  'chapter.tests': 'Tests',
  'chapter.testsFirst': 'Show tests first',
  'chapter.codeFirst': 'Show code first',
  'chapter.hideComments': 'Hide comment lines',
  'chapter.split': 'Side by side',
  'chapter.hiddenComments': '{count, plural, one {# comment line hidden} other {# comment lines hidden}}',
  'chapter.onlyComments': 'Only comment lines here; they are hidden.',
  'test.added': 'added',
  'test.changed': 'changed',
  'test.removed': 'removed',
  'test.pending': 'Claude is writing what this test checks.',
  'test.concern': 'Concern',
  'test.removedNote': 'Removed from the PR; it no longer runs.',
  'test.partial': 'Part of this test is outside what PullSo could read.',
  'test.table.test': 'Test',
  'test.table.checks': 'What it verifies',
  'test.table.more': 'Show {count, plural, one {# more test} other {# more tests}}',
  'test.warning.no-assertions': 'No assertion in the test body (it may check in a helper)',
  'test.warning.weak-assertions': 'Only checks that something exists or is truthy',
  'test.warning.snapshot-only': 'Only compares against a snapshot',
  'test.warning.snapshot-updated': 'Its snapshot file changed in this PR',
  'test.warning.focused': 'Focused: other tests may not run',
  'test.warning.skipped': 'Skipped',
  'test.warning.expectation-changed': 'Expected value changed',
  'chapter.pending': "Claude is writing this chapter's explanation. The diff below is already complete.",
  'chapter.groupedBy': 'Why these files are together: {reason}.',
  'chapter.facts': 'What PullSo found in this chapter',
  'chapter.focus': 'Look carefully',
  'chapter.points': 'What changes',
  'point.detail': 'How it works',
  'visual.to': 'to',
  'visual.cites': 'Changes',
  'sequence.participants': 'Participants',
  'sequence.new': 'new',
  'sequence.changed': 'changes',
  'sequence.removed': 'removed',
  'sequence.same': 'already there',
  'sequence.legend.new': 'the PR adds this step',
  'sequence.legend.changed': 'the step was there; what it does changes',
  'sequence.legend.removed': 'the PR takes this step out',
  'sequence.legend.same': 'the step was there and does not change',
  'sequence.unseen': 'not seen in the code',
  'sequence.unseenHint': 'PullSo found no call between these two in the code; it may go through code this PR does not change',
  'map.title': 'How the chapters connect',
  'map.uses': 'uses names from',
  'structure.factBase': 'Read first',
  'structure.base': '{count, plural, one {Chapter {chapters}: {users} of the other {others} chapters use what it defines.} other {Chapters {chapters}: {users} of the other {others} chapters use what they define.}}',
  'structure.baseAll': '{count, plural, one {Chapter {chapters}: every other chapter uses what it defines.} other {Chapters {chapters}: every other chapter uses what they define.}}',
  'structure.factLinks': 'Links',
  'structure.uses': '{user} uses {definers}',
  'structure.moreLinks': 'and {count, plural, one {# more link} other {# more links}}.',
  'structure.mutual': '{a} and {b} use each other.',
  'structure.independent': '{chapters} do not call one another: read them in any order.',
  'structure.tangle': '{chapters} use one another in a loop, so no reading order puts each after what it uses. Every link is in the list.',
  'structure.large': '{count} chapters, with too many links between them to draw. Every link is in the list.',
  'structure.factTypes': 'Types only',
  'structure.typesOnly': '{count, plural, one {# link shares} other {# links share}} only types or imports: the list has {count, plural, one {it} other {them}}, a drawing leaves {count, plural, one {it} other {them}} out.',
  'structure.typesTag': 'types only',
  'structure.factUnlinked': 'No links',
  'structure.allLinks': '{count, plural, one {The one link, with its names} other {All # links, with their names}}',
  'structure.baseBand': 'Read first',
  'structure.usedByAll': 'used by every chapter below',
  'structure.usedBy': 'used by {chapters}',
  'structure.caption': 'An arrow goes from the chapter that defines a function or class to the one that calls or uses it. PullSo finds them in the code; Claude does not draw this.',
  'structure.arrow': '{user} uses from {definer}: {names}',
  'structure.factParts': 'Parts',
  'structure.parts': 'The {chapters} chapters with links make {count} parts, grouped by what they use of each other: chapters use each other a lot within a part, and little across parts.',
  'structure.partsBase': '{count, plural, one {{chapters}: {users} of the other {others} parts use what it defines.} other {{chapters}: {users} of the other {others} parts use what they define.}}',
  'structure.partsBaseAll': '{count, plural, one {{chapters}: every other part uses what it defines.} other {{chapters}: every other part uses what they define.}}',
  'structure.part': 'Part {n}',
  'structure.usedByAllParts': 'used by every part below',
  'structure.partCareful': '{count} to read carefully',
  'structure.partSize': '{chapters, plural, one {# chapter} other {# chapters}}, {lines, plural, one {# line} other {# lines}}',
  'structure.partWhere': '{chapters, plural, one {# chapter} other {# chapters}}, {lines, plural, one {# line} other {# lines}}, most of them in {folder}.',
  'structure.partNames': 'Other parts use its {names}.',
  'structure.partUses': 'It uses {parts}.',
  'coverage.caption': 'Which tests of this PR name the code that each chapter changes',
  'coverage.chapter': 'Chapter',
  'coverage.tests': 'Tests',
  'coverage.none': 'No test in this PR names it',
  'api.title': 'API changes',
  'api.unparsed': 'From files PullSo read line by line, so it cannot say what uses them.',
  'api.more': 'Show {count, plural, one {# more} other {# more}}',
  'outline.title': 'What changes in this chapter',
  'outline.buildsOn': 'Uses what other chapters change:',
  'symbol.usedBy': 'used by',
  'hunk.usedBy': 'used by {count}',
  'hunk.uses': 'uses {count}',
  'outline.inFiles': 'in {count} files',
  'outline.more': 'Show {count, plural, one {# more} other {# more}}',
  'symbol.exported': 'exported',
  'symbol.exported.hint': 'Part of the file’s public surface: exported, public, or a component’s props',
  'symbol.members': '{count, plural, one {with # member} other {with # members}}',
  'symbol.change.added': 'new',
  'symbol.change.removed': 'removed',
  'symbol.change.declaration': 'declaration changed',
  'symbol.change.body': 'body changed',
  'symbol.change.layout': 'only spacing or comments',
  'symbol.change.moved': 'moved within the file',
  'symbol.change.moved-edited': 'moved within the file and edited',
  'symbol.movedFrom': 'moved from {file}',
  'symbol.movedFrom.edited': 'moved from {file} and edited',
  'symbol.movedTo': 'moved to {file}',
  'symbol.movedTo.edited': 'moved to {file} and edited',
  'symbol.kind.function': '{count, plural, one {function} other {functions}}',
  'symbol.kind.component': '{count, plural, one {component} other {components}}',
  'symbol.kind.method': '{count, plural, one {method} other {methods}}',
  'symbol.kind.class': '{count, plural, one {class} other {classes}}',
  'symbol.kind.struct': '{count, plural, one {struct} other {structs}}',
  'symbol.kind.interface': '{count, plural, one {interface} other {interfaces}}',
  'symbol.kind.type': '{count, plural, one {type} other {types}}',
  'symbol.kind.enum': '{count, plural, one {enum} other {enums}}',
  'symbol.kind.variable': '{count, plural, one {variable} other {variables}}',
  'symbol.kind.field': '{count, plural, one {field} other {fields}}',
  'symbol.kind.namespace': '{count, plural, one {namespace} other {namespaces}}',
  'symbol.kind.module': '{count, plural, one {module} other {modules}}',
  'symbol.kind.trait': '{count, plural, one {trait} other {traits}}',
  'symbol.kind.impl': '{count, plural, one {impl block} other {impl blocks}}',
  'symbol.kind.macro': '{count, plural, one {macro} other {macros}}',
  'symbol.kind.props': '{count, plural, one {props} other {props}}',
  'symbol.kind.rule': '{count, plural, one {CSS rule} other {CSS rules}}',
  'symbol.kind.key': '{count, plural, one {key} other {keys}}',
  'symbol.kind.resource': '{count, plural, one {resource} other {resources}}',
  'symbol.kind.output': '{count, plural, one {output} other {outputs}}',
  'chapter.diffError': 'Could not load the diff: {message}',
  'chapter.tooBig': 'Too big to show at once; {count, plural, one {# hunk} other {# hunks}} not loaded.',
  'chapter.showDiff': 'Show diff',
  'chapter.hideDiff': 'Hide',
  'chapter.onGitHub': 'On GitHub',
  'chapter.noTextDiff': 'No text diff.',
  'chapter.next': 'Next chapter',
  'bar.position': 'Chapter {n} of {total}',
  'bar.folded': 'Folded chapter',
  'bar.previous': 'Previous',
  'bar.next': 'Next',
  'bar.filesSeen': '{seen} of {total, plural, one {# file} other {# files}} seen',
  'bar.markReviewed': 'Mark reviewed',
  'bar.nextUnreviewed': 'Next not reviewed',
  'bar.reviewed': 'Reviewed',
  'chapter.markReviewed': 'Mark reviewed and continue',
  'chapter.markNotReviewed': 'Mark as not reviewed',
  'chapter.jumpToHunk': 'Jump to hunk {id}',
  'diff.renderError': 'Could not render this diff ({message}); showing the raw patch.',

  'file.added': 'added',
  'file.seen': 'Seen',
  'file.seen.hint': 'Mark this file as seen and fold it',
  'file.show': 'Show again',
  'file.continues': 'This file continues in {chapter}',
  'file.continuedFrom': 'The part before is in {chapter}',
  'file.removed': 'deleted',
  'file.renamedFrom': 'renamed from {path}',
  'file.category.generated': 'generated',
  'file.category.lockfile': 'lockfile',
  'file.category.vendored': 'vendored',
  'file.category.binary': 'binary',
  'file.changed': 'Changed since you saw it',
  'file.linesOnly': 'read line by line',
  'file.linesOnly.hint': 'PullSo did not parse this file, so it does not say which definitions change or who uses them.',
  'hunk.moved': 'moved',
  'hunk.whitespace': 'whitespace only',
  'hunk.comments': 'comments only',
  'hunk.movedLines': '{count, plural, one {# moved line} other {# moved lines}}',
  'hunk.more': 'More context',
  'hunk.more.hint': 'Show {count} more unchanged lines above and below',
  'hunk.line': 'L{start}',
  'hunk.range': 'L{start}–{end}',
  'hunk.others': 'and {count} more',
  'hunk.othersOfKind': 'and {count} more {kinds}',
  'hunk.scope.imports': 'imports',
  'hunk.scope.top-level': 'top-level code',
  'hunk.uncertain': 'partly unparsed',
  'hunk.uncertain.hint': 'The parser could not read some of these lines, so what PullSo says about them may be wrong.',
  'move.edits': 'Edits made while moving',
  'move.whole': 'Show all {count, plural, one {# moved line} other {# moved lines}}',
  'note.add': 'Add a note',
  'note.edit': 'Edit note',
  'note.label': 'Your note',
  'note.field': 'Note on {hunk}',
  'note.hint': 'Only you and Claude read it. PullSo posts nothing to GitHub.',
  'note.save': 'Save note',
  'note.delete': 'Delete note',
  'files.title': 'All files',
  'files.filter': 'Filter by path or name',
  'files.apply': 'Filter',
  'files.count': '{shown} of {total, plural, one {# file} other {# files}}',
  'files.none': 'No file path or changed name contains “{q}”.',
  'files.seen': 'Seen',
  'chapter.renderDocs': 'Rendered Markdown',
  'prose.before': 'Before',
  'prose.after': 'After',
  'prose.diagram': 'Mermaid diagram',
  'prose.diagramSource': 'Diagram source',
  'prose.comment': 'HTML comment: readers of the rendered document do not see it',
  'prose.invisible': 'Invisible character',
  'prose.removedHtml': 'GitHub removes this HTML when it renders the document:',
  'prose.remoteImage': 'Image from {host}, not loaded: {alt}',
  'prose.unavailable': 'Shown as source: PullSo could not read this file at the PR head, or it is too big to render.',
  'image.before': 'Before',
  'image.after': 'After',
  'image.alt.before': '{path} before the PR',
  'image.alt.after': '{path} after the PR',
  'deps.title': 'Packages in {path}',
  'deps.added': '{count} added',
  'deps.removed': '{count} removed',
  'deps.upgraded': '{count} upgraded',
  'deps.downgraded': '{count} downgraded',
  'deps.changed': '{count} from another source',
  'deps.majors': '{count} to a new major version',
  'deps.risky': '{count, plural, one {# runs an install script or comes from outside the registry} other {# run an install script or come from outside the registry}}',
  'deps.none': 'No locked package version changes.',
  'deps.error': 'PullSo could not compare the packages: {message}',
  'deps.more': '{count, plural, one {Show # more package} other {Show # more packages}}',
  'deps.kind.added': 'added',
  'deps.kind.removed': 'removed',
  'deps.kind.upgraded': 'upgraded',
  'deps.kind.downgraded': 'downgraded',
  'deps.kind.changed': 'changed',
  'deps.direct': 'direct',
  'deps.dev': 'dev only',
  'deps.major': 'new major',
  'deps.installScript': 'runs an install script',
  'deps.source': 'not from the registry',
  'overview.dependencies': 'Packages',
  'cap.title.workflow': 'What this workflow can do',
  'cap.title.action': 'What this action can do',
  'cap.title.agent-settings': 'What Claude Code may do in this repository',
  'cap.title.mcp': 'MCP servers for agents',
  'cap.title.plugin': 'What this plugin adds',
  'cap.title.hooks': 'Commands that run by themselves',
  'cap.title.agent-tools': 'Tools it may use',
  'cap.added': '{count} new',
  'cap.removed': '{count} removed',
  'cap.changed': '{count} changed',
  'cap.none': 'No change in what it can do.',
  'cap.risky': '{count, plural, one {# change to look at carefully} other {# changes to look at carefully}}',
  'cap.error': 'PullSo could not compare this file: {message}',
  'cap.more': '{count, plural, one {Show # more change} other {Show # more changes}}',
  'cap.where': 'in {where}',
  'cap.default': 'default',
  'cap.all.scopes': 'all scopes',
  'cap.all.servers': 'every server in .mcp.json',
  'cap.all.tools': 'every tool',
  'cap.change.added': 'new',
  'cap.change.removed': 'removed',
  'cap.change.changed': 'changed',
  'cap.aspect.trigger': 'Runs on',
  'cap.aspect.permission': 'Token permission',
  'cap.aspect.secret': 'Secret',
  'cap.aspect.action': 'Action',
  'cap.aspect.ignored-failure': 'Failure ignored',
  'cap.aspect.download-run': 'Downloads and runs',
  'cap.aspect.untrusted-input': 'Outside text in a command',
  'cap.aspect.pr-checkout': "Checks out the PR's code",
  'cap.aspect.allow': 'Allowed without asking',
  'cap.aspect.ask': 'Asks first',
  'cap.aspect.deny': 'Denied',
  'cap.aspect.mode': 'Permission mode',
  'cap.aspect.directory': 'Extra folder',
  'cap.aspect.hook': 'Hook',
  'cap.aspect.env': 'Environment variable',
  'cap.aspect.mcp-server': 'MCP server',
  'cap.aspect.tool': 'Tool',
  'cap.aspect.command': 'Runs a command',
  'cap.risk.privileged-trigger': "Runs with the repository's secrets and a write token, also for PRs from forks",
  'cap.risk.write': 'Can write',
  'cap.risk.all-secrets': 'Passes on every secret',
  'cap.risk.unpinned': 'Not pinned to a commit',
  'cap.risk.ignores-failure': 'A failure no longer fails the run',
  'cap.risk.download-run': 'Runs a script downloaded at run time',
  'cap.risk.untrusted-input': 'Text an outsider writes goes into a shell command',
  'cap.risk.pr-code': "Runs the PR's code with the repository's secrets",
  'cap.risk.broad-rule': 'Allows the whole tool without asking',
  'cap.risk.deny-removed': 'No longer denied',
  'cap.risk.bypass': 'Skips every permission prompt',
  'cap.risk.runs-command': 'Runs by itself',
  'cap.risk.new-server': 'Agents can call it',
  'cap.risk.all-tools': 'Gets every tool',
  'overview.capabilities': 'CI and agents',

  'schema.title': 'Data model',
  'overview.schemas': 'Data model',
  'schema.tables.added': '{count, plural, one {# new table} other {# new tables}}',
  'schema.tables.removed': '{count, plural, one {# table removed} other {# tables removed}}',
  'schema.tables.changed': '{count, plural, one {# table changed} other {# tables changed}}',
  'schema.enums.added': '{count, plural, one {# new enum} other {# new enums}}',
  'schema.enums.removed': '{count, plural, one {# enum removed} other {# enums removed}}',
  'schema.enums.changed': '{count, plural, one {# enum changed} other {# enums changed}}',
  'schema.none': 'No change to tables, columns or enums.',
  'schema.error': 'PullSo could not compare the schema: {message}',
  'schema.risky': '{count, plural, one {# change needs a careful look for the rows already stored} other {# changes need a careful look for the rows already stored}}',
  'schema.migrations': '{count, plural, one {Migration added:} other {Migrations added:}}',
  'schema.noMigration': 'The pull request adds no migration next to this schema.',
  'schema.basis.drizzle': '{count, plural, one {Compared from Drizzle’s snapshots before and after the migration} other {Compared from Drizzle’s snapshots before and after the migrations}}',
  'schema.basis.statements': 'Read from the migration’s statements alone: PullSo takes every table it does not create to hold rows already.',
  'schema.edited': 'This migration already existed: a database that already ran it will not get these changes.',
  'schema.skipped': 'Not read by PullSo:',
  'schema.skippedMore': 'and {count} more',
  'schema.noTable': 'Dropped by name',
  'schema.rebuilt': 'table rebuilt from a copy',
  'schema.recreated': 'table dropped and created again',
  'schema.view.added': 'new view',
  'schema.view.removed': 'view removed',
  'schema.unchanged': '{count, plural, one {# field unchanged} other {# fields unchanged}}',
  'schema.more': '{count, plural, one {Show # more table} other {Show # more tables}}',
  'schema.model.added': 'new table',
  'schema.model.removed': 'table removed',
  'schema.model.changed': 'table changed',
  'schema.enum.added': 'new enum',
  'schema.enum.removed': 'enum removed',
  'schema.enum.changed': 'enum changed',
  'schema.renamed': 'renamed from {from}',
  'schema.change.added': 'new',
  'schema.change.removed': 'removed',
  'schema.change.changed': 'changed',
  'schema.aspect.relation': 'relation',
  'schema.aspect.index': 'index',
  'schema.aspect.enum-value': 'value',
  'schema.aspect.data': 'rows written',
  'schema.risk.drops-data': 'drops stored data',
  'schema.risk.required-no-default': 'required, no default',
  'schema.risk.now-required': 'now required',
  'schema.risk.type-changed': 'type changed',
  'schema.risk.redefined': 'redefined',
  'schema.risk.new-rule': 'new rule',
  'schema.risk.new-unique': 'new unique rule',
  'schema.risk.enum-value-removed': 'value may be in use',

  'flag.migration': 'Migration',
  'flag.data-deletion': 'Deletes data',
  'flag.security': 'Auth, permissions or secrets',
  'flag.money': 'Money, billing or quotas',
  'flag.test-removed': 'Test removed',
  'flag.test-skipped': 'Test skipped',
  'flag.assertions-removed': 'Assertions removed',
  'flag.api-change': 'Exported API changed',
  'flag.dependency': 'Dependency change',
  'flag.ci': 'CI workflow',
  'flag.config': 'Configuration',
  'flag.concurrency': 'Concurrency, retries or timing',
  'flag.error-handling': 'Error handling removed',
  'flag.test-focused': 'Focused test (others may not run)',
  'flag.expectation-changed': 'Expected value changed',
  'flag.check-suppressed': 'Check suppressed',
  'flag.commented-out-code': 'Commented-out code',
  'flag.agent-config': 'Instructions or permissions for AI agents',
  'flag.hidden-characters': 'Invisible characters',
  'flag.still-used': 'Removed but still used',
  'fact.commentedOut': '{count, plural, one {# added comment line looks like code} other {# added comment lines look like code}}',
  'fact.migrationFile': 'migration file {file}',
  'fact.schemaFile': 'database schema {file}',
  'fact.path': 'path {path}',
  'fact.hiddenCharacters': 'added lines hold {codes}',
  'fact.mentions': 'mentions {items}',
  'fact.uses': 'uses {items}',
  'fact.errorLines': '{removed} catch/throw lines removed, {added} added',
  'fact.apiChanged': '{items} changed',
  'fact.apiRemoved': '{items} removed',
  'fact.apiRemovedChanged': '{removed} removed; {changed} changed',
  'fact.stillUsed': '{items} removed, still used in {files}',
  'fact.testFileDeleted': 'test file deleted',
  'fact.testsRemoved': '{count, plural, one {# test case removed} other {# test cases removed}}',
  'fact.assertionsRemoved': '{count, plural, one {# more assertion removed than added} other {# more assertions removed than added}}',

  'title.files': '{dir} ({count, plural, one {# file} other {# files}})',
  'title.repoRoot': 'repo root ({count, plural, one {# file} other {# files}})',
  'title.filePart': '{path} (part)',
  'title.part': '{name}, part {part} of {parts}',
  'title.moved': 'Moved code',
  'title.whitespace': 'Whitespace-only changes',
  'title.comments': 'Comment-only changes',
  'title.generated': 'Generated files',
  'title.lockfile': 'Lockfiles',
  'title.vendored': 'Vendored code',
  'title.binary': 'Binary files',
  'reason.sameFolder': 'Same folder: {path}',
  'reason.sameRoot': 'Same folder: repo root',
  'reason.oneFile': 'One file',
  'reason.largeFile': 'Large file {path}, part {part} of {parts}',
  'reason.smallRelated': 'Small related changes under {path}',
  'reason.smallRelatedRoot': 'Small related changes under the repo root',
  'reason.symbols': 'They define and use the same code: {names}',
  'reason.dataModel': 'The tables and the migration that applies them: one change of the data model',
  'reason.testsPaired': 'tests sit next to the code they test',
  'reason.moved': 'Lines that appear unchanged elsewhere in this PR (moved, not rewritten)',
  'reason.whitespace': 'Same lines once spaces and line breaks are ignored',
  'reason.comments': 'Only comments change; comments that change behavior, such as `@ts-ignore`, count as code',
  'reason.folded': 'Folded: produced by tools or copied from elsewhere, like GitHub folds them',
  'reason.regrouped': 'Regrouped by the narrator',

  'summary.title': 'Review summary',
  'summary.allDone': 'You reviewed every chapter.',
  'summary.progress': 'You reviewed {done} of {total, plural, one {# chapter} other {# chapters}}.',
  'summary.pending': 'Claude is still writing the tour; this page fills in as chapters are explained.',
  'summary.left': 'Not reviewed yet',
  'summary.focus': 'What the tour asked you to look at carefully',
  'summary.focus.none': 'The narration flagged nothing to look at closely.',
  'summary.github': 'Leave your review on GitHub',
  'summary.back': 'Back to the overview',
  'summary.notes': 'Your notes',
  'summary.notes.hint': 'Claude can read them: ask it to draft review comments from your PullSo notes.',
  'summary.notes.stale': 'On changes that later commits replaced',
} as const satisfies Record<string, string>;

export type UiKey = keyof typeof UI_STRINGS;
export type UiStrings = Record<UiKey, string>;
export type LabelParams = Record<string, string | number>;

/** A deterministic text as a catalog key, so the UI can show it in the tour's language. */
export interface Label {
  key: UiKey;
  params?: LabelParams;
}

export const label = (key: UiKey, params?: LabelParams): Label => (params ? { key, params } : { key });

/** Finds the `}` that closes the `{` at `start`. */
function closing(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

const PLURAL = /^\s*(\w+)\s*,\s*plural\s*,/;
const OPTION = /^\s*(=\d+|zero|one|two|few|many|other)\s*\{/;

function pluralOptions(body: string): Map<string, string> | undefined {
  const options = new Map<string, string>();
  let rest = body;
  while (rest.trim()) {
    const match = OPTION.exec(rest);
    if (!match) return undefined;
    const open = match[0].length - 1;
    const end = closing(rest, open);
    if (end < 0) return undefined;
    options.set(match[1]!, rest.slice(open + 1, end));
    rest = rest.slice(end + 1);
  }
  return options.has('other') ? options : undefined;
}

/** Formats a catalog template with its values, picking plural forms for `locale`. */
export function formatText(template: string, params: LabelParams = {}, locale = 'en'): string {
  const number = new Intl.NumberFormat(locale);
  const value = (v: string | number) => (typeof v === 'number' ? number.format(v) : v);
  let out = '';
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open < 0) break;
    const end = closing(template, open);
    if (end < 0) break;
    out += template.slice(i, open);
    const inner = template.slice(open + 1, end);
    const plural = PLURAL.exec(inner);
    if (plural) {
      const n = Number(params[plural[1]!] ?? 0);
      const options = pluralOptions(inner.slice(plural[0].length));
      const form = options?.get(`=${n}`) ?? options?.get(new Intl.PluralRules(locale).select(n)) ?? options?.get('other');
      out += form === undefined ? `{${inner}}` : formatText(form.replaceAll('#', number.format(n)), params, locale);
    } else {
      const name = inner.trim();
      out += name in params ? value(params[name]!) : `{${inner}}`;
    }
    i = end + 1;
  }
  return out + template.slice(i);
}

export function formatLabel(value: Label, strings: Partial<Record<string, string>> = UI_STRINGS, locale = 'en'): string {
  // A key another version of PullSo wrote and this one does not know shows as itself.
  return formatText(strings[value.key] ?? (Object.hasOwn(UI_STRINGS, value.key) ? UI_STRINGS[value.key] : value.key), value.params, locale);
}

/** The value names a template uses, plural arguments included. */
export function placeholders(template: string): Set<string> {
  const names = new Set<string>();
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open < 0) break;
    const end = closing(template, open);
    if (end < 0) break;
    const inner = template.slice(open + 1, end);
    const plural = PLURAL.exec(inner);
    if (plural) {
      names.add(plural[1]!);
      for (const form of pluralOptions(inner.slice(plural[0].length))?.values() ?? []) for (const name of placeholders(form)) names.add(name);
    } else {
      names.add(inner.trim());
    }
    i = end + 1;
  }
  return names;
}

const codeSpans = (text: string) => (text.match(/`[^`]+`/g) ?? []).sort();

/**
 * Checks a translation of `keys` against the English catalog: every key present, the same
 * values and code spans, valid plural syntax. Returns one message per problem.
 */
export function checkUiTranslation(keys: readonly UiKey[], input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const key of keys) {
    const english = UI_STRINGS[key];
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${key}: missing (English: "${english}")`);
      continue;
    }
    const want = [...placeholders(english)].sort().join(', ');
    const got = [...placeholders(value)].sort().join(', ');
    if (want !== got) errors.push(`${key}: must use exactly the values {${want}}, found {${got}}`);
    if (codeSpans(english).join() !== codeSpans(value).join()) errors.push(`${key}: keep the text between backticks unchanged: ${codeSpans(english).join(' ')}`);
    if (english.includes('**') && (value.match(/\*\*/g) ?? []).length !== (english.match(/\*\*/g) ?? []).length) {
      errors.push(`${key}: keep the **bold** markers around the same values`);
    }
    if (/plural/.test(english) && !/\{\s*\w+\s*,\s*plural\s*,[^]*other\s*\{/.test(value)) errors.push(`${key}: keep the plural form with an "other" case`);
  }
  for (const key of Object.keys(input)) if (!(key in UI_STRINGS)) errors.push(`${key}: not a PullSo string`);
  return errors;
}

/** Whether a language needs a translated UI (English variants use the catalog as is). */
export const needsTranslation = (language: string | undefined) => !!language && new Intl.Locale(language).language !== 'en';
