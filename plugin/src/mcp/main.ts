import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TourService } from '../core/index.ts';
import { startServer, type RunningServer } from '../server/index.ts';
import { registerTools } from './tools.ts';

/** The plugin's version, as Claude Code sees it: users get a new PullSo only when it changes. */
const VERSION = (JSON.parse(readFileSync(new URL('../../.claude-plugin/plugin.json', import.meta.url), 'utf8')) as { version: string }).version;

/** stdout carries the MCP protocol, so every log line goes to stderr. */
const log = (message: string) => process.stderr.write(`[pullso] ${message}\n`);

const service = new TourService({ narrator: 'claude-code', narratorVersion: VERSION, log });

let server: Promise<RunningServer> | undefined;
/** The web server starts with the first tour, not with every Claude Code session. */
function baseUrl(): Promise<string> {
  server ??= startServer({
    store: service.store,
    version: VERSION,
    headFile: (tour, path) => service.headFile(tour, path),
    fileBytes: (tour, side, path) => service.fileBytes(tour, side, path),
  }).then((running) => {
    log(`web app at ${running.url}${running.owned ? '' : ' (shared with another PullSo process)'}`);
    return running;
  });
  return server.then((running) => running.url);
}

const mcp = new McpServer({ name: 'pullso', version: VERSION });
registerTools(mcp, service, baseUrl);
await mcp.connect(new StdioServerTransport());
log(`MCP server ready (store in ${service.cacheDir})`);

const shutdown = async () => {
  if (server) await (await server).close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);
