import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  ArrangementSchema,
  ChapterNarrationSchema,
  OverviewSchema,
  chaptersToNarrate,
  languageLabel,
  needsTranslation,
  UI_STRINGS,
  type LanguageSource,
  type Tour,
  type TourService,
  type Validation,
} from '../core/index.ts';
import { tourUrl } from '../server/index.ts';

type Text = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

const text = (value: string, isError = false): Text => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError } : {}) });

function verdict<T>(result: Validation<T>, ok: (value: T) => string): Text {
  if (!result.ok) {
    return text(
      [`REJECTED: fix these ${result.errors.length} problem(s) and call the tool again with the whole input.`, ...result.errors.map((e) => `- ${e}`)].join('\n'),
      true,
    );
  }
  const warnings = result.warnings.length ? `\nWarnings (accepted anyway):\n${result.warnings.map((w) => `- ${w}`).join('\n')}` : '';
  return text(ok(result.value) + warnings);
}

async function guarded(run: () => Promise<Text> | Text): Promise<Text> {
  try {
    return await run();
  } catch (error) {
    return text(`Error: ${(error as Error).message}`, true);
  }
}

/** One line on the tests PullSo found, and its warnings, for the skill's final reply. */
function testsLine(tour: Tour): string {
  const tests = tour.tests ?? [];
  if (!tests.length) return '';
  const count = (status: string) => tests.filter((t) => t.status === status).length;
  const warnings = new Map<string, number>();
  for (const test of tests) for (const w of test.warnings) warnings.set(w.kind, (warnings.get(w.kind) ?? 0) + 1);
  const listed = [...warnings].map(([kind, n]) => `${n} ${kind}`).join(', ');
  const untested = tour.untested?.length ? `; ${tour.untested.length} changed code files no test in the PR mentions` : '';
  return `Tests: ${count('added')} added, ${count('changed')} changed, ${count('removed')} removed${listed ? `; warnings: ${listed}` : ''}${untested}.`;
}

const tourId = z.string().describe('Tour id returned by prepare_tour, like "owner/repo/123/abcdef123456".');

const SOURCES: Record<LanguageSource, string> = {
  argument: ', as the user asked',
  tour: ", the language of this PR's tour",
  setting: ", from the user's PullSo setting",
  reply: ', the language you reply to the user in',
};

const sourceNote = (source: LanguageSource | undefined) => (source ? SOURCES[source] : '');

/** Tells the skill about a language setting it cannot use, or that the user has none yet. */
function settingLine(invalid: string | undefined, hint: boolean | undefined): string {
  const where = '/plugin, PullSo in the Installed tab, Configure';
  if (invalid) return `Setting: the PullSo language setting "${invalid}" is not a language PullSo knows, so it was ignored. Tell the user in one line, and that they can fix it in ${where}.`;
  if (hint) return `Setting: the user has no PullSo language setting. Tell them once, in one line, that they can set a language for every tour in ${where}.`;
  return '';
}

/**
 * MCP tools the skill and the narrator subagent call. Claude in the user's session plays
 * the LLM: it reads the deterministic tour, writes the narration, and the core validator
 * accepts or rejects every piece.
 */
export function registerTools(server: McpServer, service: TourService, baseUrl: () => Promise<string>): void {
  server.registerTool(
    'prepare_tour',
    {
      title: 'Prepare a PullSo tour',
      description:
        'Fetches a GitHub pull request with the user\'s gh credentials, splits it into hunks, folds generated and moved code, groups the rest into chapters of 200 to 400 lines (files that define and use each other together, the rest by folder; risk first) and starts the local web app. Returns the tour id, the URL to open, the narration language and how to split the narration work. Reuses the stored tour when the PR head has not changed. A PR\'s tour keeps its language; asking for another one clears the narration so it can be written again.',
      inputSchema: {
        pr: z.string().describe('PR URL like https://github.com/owner/repo/pull/123, or owner/repo#123.'),
        refresh: z.boolean().optional().describe('Rebuild the tour even if one exists for this head commit (drops its narration).'),
        language: z
          .string()
          .optional()
          .describe('Only when the user named a language for the tour: a code like "es" or "pt-BR", or a name like "Spanish". It applies to this PR\'s tour only.'),
        configuredLanguage: z
          .string()
          .optional()
          .describe("The user's PullSo language setting, exactly as the skill shows it. Empty or a ${user_config...} placeholder means it is not set."),
        fallbackLanguage: z
          .string()
          .optional()
          .describe('Code of the language you reply to the user in. Used when they named no language and have no setting.'),
        grouping: z
          .enum(['folders', 'symbols'])
          .optional()
          .describe(
            'Only when the user asks how to cut the chapters: "folders" for chapters by folder, "symbols" to go back to the default, where files that define and use each other share a chapter. The PR\'s tour keeps it; changing it builds the chapters again and drops the narration.',
          ),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    ({ pr, refresh, language, configuredLanguage, fallbackLanguage, grouping }) =>
      guarded(async () => {
        const result = await service.prepare(pr, {
          refresh: refresh ?? false,
          ...(language ? { language } : {}),
          ...(configuredLanguage ? { configuredLanguage } : {}),
          ...(fallbackLanguage ? { fallbackLanguage } : {}),
          ...(grouping ? { grouping } : {}),
        });
        const { tour, reused, languageChanged, rebuilt, regrouped, carried } = result;
        const url = tourUrl(await baseUrl(), tour);
        const status = service.status(tour.id);
        const s = tour.stats;
        const ui = interfaceLine(tour.id, tour.language);
        const changed = languageChanged
          ? languageChanged.from
            ? ` The stored narration was in ${languageLabel(languageChanged.from)}, so it was cleared and must be written again.`
            : ' The stored narration was written before PullSo recorded its language, so it was cleared and must be written again.'
          : '';
        const complete = status.missing.length === 0 && tour.overview;
        return text(
          [
            `Tour ${tour.id} ${reused ? '(reused: same head commit)' : rebuilt ? '(built again: the stored one came from an older PullSo, so its narration is gone)' : regrouped ? `(built again with chapters by ${regrouped === 'folders' ? 'folder' : 'symbol'}, as the user asked, so its narration is gone)` : '(new)'}`,
            `Open: ${url}`,
            `PR: ${tour.pr.title} (${tour.pr.state}) by ${tour.pr.author}`,
            tour.language
              ? `Language: ${languageLabel(tour.language)}${sourceNote(result.languageSource)}. Every narrator must write in it.${changed}`
              : 'Language: not set. Narrators write in the language you reply to the user in.',
            settingLine(result.invalidSetting, result.settingHint),
            `Diff source: ${tour.source === 'git' ? 'local git (PR too big for the GitHub diff API)' : 'GitHub API'}`,
            `${s.files} files, ${s.changedLines} changed lines: ${s.reviewLines} to review${s.testLines ? ` (${s.testLines} of them tests)` : ''}, ${s.mechanicalLines} moved, whitespace-only or comment-only, ${s.noiseLines} generated/lock/vendored; ${s.riskLines} lines in high or medium risk chapters.`,
            testsLine(tour),
            `${tour.chapters.length} chapters, ${chaptersToNarrate(tour).length} need narration. Status: ${status.status}; narrated ${status.narrated.length}, missing ${status.missing.length}.`,
            carried
              ? `Kept: ${carried.chapters.length} chapters have the same changes as in the previous push, so they kept its narration (${carried.chapters.join(', ')}). Narrate only the chapters in the batches below, each batch with mode=chapters, then mode=finish. Do not arrange.`
              : '',
            `Narration batches (chapter ids): ${JSON.stringify(status.batches)}`,
            ui,
            complete && ui
              ? 'The narration is already complete; only the interface translation is missing. Launch the interface narrator named above, then give the user the URL.'
              : complete
                ? 'The tour is already complete; just give the user the URL.'
                : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }),
  );

  server.registerTool(
    'read_index',
    {
      title: 'Read the tour index',
      description:
        'The PR title, description and stats, then every chapter with its risk, why it was grouped, deterministic facts (migrations, deleted tests, auth, money…) and one line per file listing its hunk ids. Long indexes come in pages.',
      inputSchema: { tourId, page: z.number().int().min(1).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id, page }) => guarded(() => text(service.index(id, page ?? 1).text)),
  );

  server.registerTool(
    'read_chapter',
    {
      title: 'Read one chapter\'s diff',
      description:
        'The hunks of one chapter with their ids and line numbers ("+ 12 | code" added, "- 12 | code" removed, "  12 | code" context). The first page also lists the chapter\'s tests and the calls between the definitions the PR changes. Large chapters come in pages.',
      inputSchema: { tourId, chapterId: z.string().describe('Chapter id like "C3".'), page: z.number().int().min(1).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id, chapterId, page }) =>
      guarded(() => {
        const result = service.chapter(id, chapterId, page ?? 1);
        return text(result.pages > 1 && result.page < result.pages ? `${result.text}\n\n[Page ${result.page} of ${result.pages}; read page ${result.page + 1} next]` : result.text);
      }),
  );

  server.registerTool(
    'read_hunks',
    {
      title: 'Read specific hunks',
      description: 'Any hunks of the PR by id (up to 40), to follow a definition or a caller into another chapter.',
      inputSchema: { tourId, hunkIds: z.array(z.string()).min(1).max(40) },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id, hunkIds }) => guarded(() => text(service.hunks(id, hunkIds))),
  );

  server.registerTool(
    'read_test_file',
    {
      title: 'Read a changed test file in full',
      description:
        'The head version of a test file this PR changes, numbered, up to 400 lines per call. Use it when a test card needs setup, fixtures or helpers that are outside the diff. Only test files can be read.',
      inputSchema: {
        tourId,
        path: z.string().describe('Path of a changed test file, as the index lists it.'),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id, path, startLine, endLine }) => guarded(() => text(service.testFile(id, path, startLine ?? 1, endLine))),
  );

  server.registerTool(
    'arrange_tour',
    {
      title: 'Fix the chapter grouping',
      description:
        'Optional second pass over the deterministic grouping, before narrating: move hunks that belong with another chapter, create new chapters ("new:<key>") and set the reading order. Every hunk stays in exactly one chapter; the validator rejects anything else. Chapters whose hunks change lose their narration.',
      inputSchema: { tourId, ...ArrangementSchema.shape },
    },
    ({ tourId: id, ...input }) =>
      guarded(() =>
        verdict(service.arrange(id, input), ({ tour, invalidated }) =>
          [
            `Arranged. Chapters now: ${tour.chapters.map((c) => `${c.id} (${c.lines} lines)`).join(', ')}.`,
            invalidated.length ? `Narration dropped for ${invalidated.join(', ')}; narrate them again.` : '',
            `Batches: ${JSON.stringify(service.status(id).batches)}`,
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ),
  );

  server.registerTool(
    'submit_chapter',
    {
      title: 'Submit one chapter\'s narration',
      description:
        'Saves the title, one-sentence summary, cited points (with optional folded detail), review focus, test notes and optional visual (a call sequence or a table of cases, each step or row cited) of one chapter. The validator checks that every cited hunk exists, that at least one belongs to this chapter, that quotes appear literally in the cited hunks and that `code` in backticks exists in the diff. On REJECTED, fix the listed problems and resubmit. Style warnings (sentences over 30 words, more than two identifiers in a sentence, over the word budget for the attention) do not reject: fix them and resubmit once. The web app updates live.',
      inputSchema: { tourId, chapterId: z.string().describe('Chapter id like "C3".'), ...ChapterNarrationSchema.shape },
    },
    ({ tourId: id, chapterId, ...input }) =>
      guarded(() => {
        const result = service.submitChapter(id, chapterId, input);
        return verdict(result, () => {
          const status = service.status(id);
          return `Accepted ${chapterId}. Narrated ${status.narrated.length} of ${status.narrated.length + status.missing.length}.${status.missing.length ? ` Still missing: ${status.missing.join(', ')}.` : ' All chapters narrated: call finish_tour.'}`;
        });
      }),
  );

  server.registerTool(
    'finish_tour',
    {
      title: 'Finish the tour with an overview',
      description:
        'Writes the overview that opens the tour: why the PR exists, what behaves differently, what could break outside the diff and what you could not verify. Fails while any chapter still lacks narration. Style warnings (long sentences, more than two identifiers in a sentence) do not reject: fix them and resubmit once.',
      inputSchema: { tourId, ...OverviewSchema.shape },
    },
    ({ tourId: id, ...input }) =>
      guarded(async () => {
        const result = service.finish(id, input);
        const url = result.ok ? tourUrl(await baseUrl(), result.value) : '';
        return verdict(result, () => `Tour complete. Open: ${url}`);
      }),
  );

  server.registerTool(
    'tour_status',
    {
      title: 'Tour status',
      description: 'Which chapters are narrated, which are missing, the narration batches and the URL.',
      inputSchema: { tourId },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id }) =>
      guarded(async () => {
        const status = service.status(id);
        const tour = service.get(id);
        return text(
          [
            `Status: ${status.status}`,
            `Open: ${tourUrl(await baseUrl(), tour)}`,
            `Narrated: ${status.narrated.join(', ') || 'none'}`,
            `Missing: ${status.missing.join(', ') || 'none'}`,
            `Overview: ${tour.overview ? 'written' : 'missing'}`,
            `Batches: ${JSON.stringify(status.batches)}`,
            interfaceLine(tour.id, tour.language),
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }),
  );

  server.registerTool(
    'read_ui_strings',
    {
      title: 'Read the interface texts to translate',
      description:
        "The tour web app's own texts (buttons, headings, labels) that are not yet translated into the tour's language, as JSON of key to English text, with the rules a translation must follow.",
      inputSchema: { tourId },
      annotations: { readOnlyHint: true },
    },
    ({ tourId: id }) =>
      guarded(() => {
        const language = service.get(id).language;
        if (!language || !needsTranslation(language)) return text(`Nothing to translate: the tour language is ${language ? languageLabel(language) : 'not set'}.`);
        const { missing } = service.uiTranslation(language);
        if (!missing.length) return text(`The interface is already translated into ${languageLabel(language)}.`);
        const source = Object.fromEntries(missing.map((key) => [key, UI_STRINGS[key]]));
        return text(
          [
            `Translate these ${missing.length} interface texts into ${languageLabel(language)}, then call submit_ui_strings with the same keys.`,
            'Rules:',
            '- Short, natural UI wording, as a native speaker would expect in a code review tool. Keep the product name PullSo, and PR and diff if that is what developers say in this language.',
            '- Keep every {name} placeholder as is: do not translate or rename what is inside the braces.',
            `- Plural forms like {count, plural, one {# file} other {# files}}: keep the structure and the value name, translate the text inside each form, and use this language's plural categories (zero, one, two, few, many, other; "other" is required). # is the number.`,
            '- Keep text between backticks exactly as it is, and keep **bold** markers around the same values.',
            '',
            JSON.stringify(source, null, 1),
          ].join('\n'),
        );
      }),
  );

  server.registerTool(
    'submit_ui_strings',
    {
      title: 'Submit the interface translation',
      description:
        'Stores the translation of the texts read_ui_strings returned. Rejected with a list of problems if a key is missing or a placeholder, plural form or code span does not match the English text.',
      inputSchema: {
        tourId,
        strings: z.record(z.string(), z.string()).describe('Key to translated text, for every key read_ui_strings returned.'),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tourId: id, strings }) =>
      guarded(() =>
        verdict(service.submitUiTranslation(id, strings), ({ language, missing }) =>
          missing.length
            ? `Saved. ${missing.length} texts are still not translated into ${languageLabel(language)}; call read_ui_strings again.`
            : `Saved. The interface is now shown in ${languageLabel(language)}.`,
        ),
      ),
  );

  server.registerTool(
    'read_notes',
    {
      title: "Read the reviewer's notes",
      description:
        'The notes the user wrote on changes in the PullSo tour page ("Add a note" under each change), with the hunk, file and lines each one is about. Use it when the user asks about their notes, or to draft review comments from them. PullSo never posts anything to GitHub.',
      inputSchema: { pr: z.string().describe('PR URL like https://github.com/owner/repo/pull/123, or owner/repo#123.') },
      annotations: { readOnlyHint: true },
    },
    ({ pr }) => guarded(() => text(service.notes(pr))),
  );

  server.registerTool(
    'current_view',
    {
      title: 'What the user is reading in the tour',
      description:
        'The PullSo tour page the user has open: the PR, the page and, on a chapter, the change at the top of their window, with its lines, what the tour says about it and their note on it. Call it when the user asks about "this", "here" or the change they are reading without naming it. Without `pr`, the tour page they looked at last.',
      inputSchema: { pr: z.string().optional().describe('Only to ask about one PR: its URL like https://github.com/owner/repo/pull/123, or owner/repo#123.') },
      annotations: { readOnlyHint: true },
    },
    ({ pr }) => guarded(() => text(service.currentView(pr))),
  );

  /** Tells the skill when the tour's language still needs an interface translation. */
  function interfaceLine(id: string, language: string | undefined): string {
    if (!language || !needsTranslation(language)) return '';
    const { missing } = service.uiTranslation(language);
    if (!missing.length) return '';
    return `Interface: ${missing.length} of ${Object.keys(UI_STRINGS).length} interface texts are not translated into ${languageLabel(language)} yet. Launch one narrator with \`tourId=${id} mode=interface\` at the same time as the others.`;
  }
}
