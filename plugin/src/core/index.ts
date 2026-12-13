export * from './types.ts';
export { parsePrRef, prKey, tourId, parseTourId } from './pr-ref.ts';
export { GitHubClient, GitHubError, resolveGitHubAuth, type GitHubAuth } from './github.ts';
export { gitDiff, type GitDiffInput, type GitDiffResult } from './git.ts';
export { parseUnifiedDiff, type ParsedFile, type ParsedHunk } from './diff-parse.ts';
export { classifyFile, parseGitAttributes, isTestPath, languageOf } from './classify.ts';
export { FLAG_LABEL, FLAG_RISK, changedExpectation, detectMovedLines, hunkFlags } from './facts.ts';
export { commentsKnown, hunkComments, isCommentOnly, type HunkComments } from './comments.ts';
export { chapterTests, findTests, scanTestFile, testsKnown } from './tests.ts';
export { buildHunks, segmentHunk, SEGMENT_MAX } from './hunks.ts';
export { buildChapters, CHAPTER_MAX, CHAPTER_MIN } from './chapters.ts';
export {
  ArrangementSchema,
  ChapterNarrationSchema,
  OverviewSchema,
  PointSchema,
  VisualSchema,
  applyArrangement,
  buildDiffIndex,
  validateChapterNarration,
  validateOverview,
  type ArrangementInput,
  type ChapterNarrationInput,
  type OverviewInput,
  type Validation,
} from './narration.ts';
export { WORD_BUDGET, chapterStyleWarnings, overviewStyleWarnings, wordCount } from './style.ts';
export { languageLabel, resolveLanguage, tryResolveLanguage, type Language } from './language.ts';
export { renderChapter, renderChecks, renderHunks, renderIndex, renderPrHeader } from './render.ts';
export { TourStore, defaultCacheDir, type Marks, type Note, type Notes, type ReaderView, type TourSummary } from './store.ts';
export { buildTour, chaptersToNarrate, fetchPrDiff, narrationBatches, refreshStats, type FetchedDiff } from './tour.ts';
export { TourService, readUiTranslation, uiTranslationUpdatedAt, type LanguageSource, type PrepareOptions, type PrepareResult, type TourServiceOptions, type TourStatus, type UiTranslation } from './service.ts';
export {
  UI_STRINGS,
  checkUiTranslation,
  formatLabel,
  formatText,
  label,
  needsTranslation,
  placeholders,
  type Label,
  type UiKey,
  type UiStrings,
} from './ui-strings.ts';
export { foldPatchLines, hunkPatch, nearestShown, type FoldedPatch } from './patch.ts';
export { chapterMap, codeChapters, mapWorthDrawing, signatureChanges, testCoverage, type ChapterMap, type Coverage, type MapEdge, type SignatureChange } from './visuals.ts';
