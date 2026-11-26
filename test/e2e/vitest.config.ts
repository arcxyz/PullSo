import { defineConfig } from 'vitest/config';

// Browser tests: a real Chromium against a real PullSo server. `npm run test:e2e`.
// Playwright's own Chromium is used unless PULLSO_CHROMIUM points at another binary.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
