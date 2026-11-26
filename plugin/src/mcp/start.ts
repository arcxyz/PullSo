// Entry point of the MCP server (see .mcp.json). It installs the plugin's npm packages when
// they are missing or stale, then starts the server. Only Node's own modules are imported
// statically: the server and its packages load after the check.
import { fileURLToPath } from 'node:url';
import { ensurePackages, olderNode } from './packages.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const log = (message: string) => process.stderr.write(`[pullso] ${message}\n`);

const needed = olderNode(root);
if (needed) {
  log(`PullSo needs Node.js ${needed} or later, but \`node\` is Node.js ${process.versions.node} (${process.execPath}).`);
  log('Install Node.js 26 or later, make it the `node` on your PATH, then restart Claude Code or reconnect PullSo with /mcp.');
  process.exit(1);
}

try {
  if ((await ensurePackages(root, { log })) === 'installed') log('npm packages installed');
} catch (error) {
  log(`could not install the plugin's npm packages: ${(error as Error).message}`);
  log(`run \`npm ci\` in ${root}, then reconnect PullSo with /mcp`);
  process.exit(1);
}

await import('./main.ts');
