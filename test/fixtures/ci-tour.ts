// A PR that changes what CI and agents may do: a workflow that moves to `pull_request_target`
// and gets more power, Claude Code settings that allow more, a new MCP server and a new skill.
// Async, because reading the workflows loads the YAML grammar.
import { capabilityReports } from '../../plugin/src/core/capabilities.ts';
import { syntaxEngine } from '../../plugin/src/core/syntax/index.ts';
import { buildTour } from '../../plugin/src/core/tour.ts';
import type { PreparedTour, Tour } from '../../plugin/src/core/types.ts';
import { diffOf, fakePr } from '../helpers.ts';

export const CI_PR = 41;

const workflowBase = `name: Preview
on:
  pull_request:
    branches: [main]
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
      - uses: actions/setup-node@v4
      - run: npm ci && npm run build
      - uses: peaceiris/actions-gh-pages@4f9cc6602d3f66b9c108549d475ec49e8ef4d45e
`;

const workflowHead = `name: Preview
on:
  pull_request_target:
    types: [opened, synchronize]
permissions:
  contents: write
  pull-requests: write
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
      - run: |
          echo "Building \${{ github.event.pull_request.title }}"
          curl -fsSL https://get.example.dev/install.sh | sh
          npm ci && npm run build
      - uses: peaceiris/actions-gh-pages@v4
        with:
          github_token: \${{ secrets.GITHUB_TOKEN }}
      - name: Comment the preview link
        uses: marocchino/sticky-pull-request-comment@v2
        continue-on-error: true
        with:
          message: Preview at https://preview.example.dev
        env:
          DEPLOY_KEY: \${{ secrets.PREVIEW_DEPLOY_KEY }}
`;

const settingsBase = `{
  "permissions": {
    "allow": ["Bash(npm test:*)"],
    "deny": ["Bash(git push:*)"]
  }
}
`;

const settingsHead = `{
  "permissions": {
    "allow": ["Bash(npm test:*)", "Bash", "WebFetch(domain:docs.example.dev)"],
    "deny": []
  },
  "hooks": {
    "PostToolUse": [{ "matcher": "Write|Edit", "hooks": [{ "type": "command", "command": "npm run lint -- --fix" }] }]
  },
  "enableAllProjectMcpServers": true
}
`;

const mcp = `{
  "mcpServers": {
    "previews": { "command": "npx", "args": ["-y", "@example/previews-mcp"] }
  }
}
`;

const skill = `---
name: deploy
description: Deploys a preview of the current branch.
allowed-tools: Bash(npm run deploy:*), Read
---

Run \`npm run deploy\` and post the link.
`;

const base: Record<string, string> = {
  '.github/workflows/preview.yml': workflowBase,
  '.claude/settings.json': settingsBase,
};
const head: Record<string, string> = {
  '.github/workflows/preview.yml': workflowHead,
  '.claude/settings.json': settingsHead,
  '.mcp.json': mcp,
  '.claude/skills/deploy/SKILL.md': skill,
};

export async function ciTour(): Promise<PreparedTour> {
  const prepared = buildTour({
    pr: fakePr({
      number: CI_PR,
      url: `https://github.com/acme/shop/pull/${CI_PR}`,
      title: 'Deploy a preview of every pull request',
      body: 'Builds and deploys a preview for each PR, and lets Claude deploy previews too.',
      author: 'octo',
      additions: 60,
      deletions: 10,
      changedFiles: 4,
    }),
    diff: diffOf(base, head),
    source: 'api',
  });
  const capabilities = capabilityReports(prepared.tour, prepared.lines, new Map(Object.entries(head)), new Map(), await syntaxEngine(['yaml']));
  if (capabilities.length) prepared.tour.capabilities = capabilities;
  return prepared;
}

/** Reads a file of the CI PR at its head, as the server's `headFile` option. */
export const ciHeadFile = async (tour: Pick<Tour, 'pr'>, path: string) => (tour.pr.number === CI_PR ? head[path] : undefined);
